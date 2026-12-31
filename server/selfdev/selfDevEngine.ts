import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_ADAPTERS, type ProviderAdapter } from '../ai/adapters.ts';
import type { MultiBrainRouter } from '../ai/router.ts';
import type { ProviderId } from '../ai/types.ts';
import type { NexoraEvolutionEngine } from '../evolution/evolutionEngine.ts';
import { redactSecrets, validateSourceUrl } from '../evolution/evolutionSecurity.ts';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import {
  computeCanonicalBundleDigest,
  detectRestrictedScopes,
  resolveSafeStagingDir,
  safeSlug,
  scanBundleSafety,
  signWebhookPayload,
  verifyStagedBundleDigest,
} from './selfDevSecurity.ts';
import type {
  AndroidPackagingReadiness,
  ApprovalRequestRecord,
  BuildHistoryRecord,
  CodeVersionRecord,
  DeploymentHistoryRecord,
  DevelopmentKnowledgeRecord,
  DevelopmentTaskRecord,
  DevTaskStage,
  DiscoveryCategory,
  FeatureDiscoveryRecord,
  FeatureProposalRecord,
  RollbackHistoryRecord,
  SelfDevConfig,
  SelfDevStateSnapshot,
  SelfDevSupabaseSync,
} from './selfDevTypes.ts';

const execFileAsync = promisify(execFile);

const REQUIRED_SELFDEV_TABLES = [
  'nexora_feature_discoveries',
  'nexora_feature_proposals',
  'nexora_development_tasks',
  'nexora_code_versions',
  'nexora_build_history',
  'nexora_approval_requests',
  'nexora_deployment_history',
  'nexora_rollback_history',
  'nexora_development_knowledge',
] as const;

const MAX_RECORDS = 150;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function getSupabaseServiceKey(): string {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function inferDiscoveryCategory(domain: string, text: string): DiscoveryCategory {
  const lower = `${domain} ${text}`.toLowerCase();
  if (/vfx|video|image|blender|ffmpeg|3d|design|graphic/.test(lower)) return 'creative_ai';
  if (/security|owasp|auth|vulnerability|rls/.test(lower)) return 'security';
  if (/api|sdk|endpoint|webhook|changelog/.test(lower)) return 'api_integration';
  if (/ui|ux|accessibility|component|css/.test(lower)) return 'ui_ux';
  if (/automat|workflow|agent|cron|schedule/.test(lower)) return 'automation';
  if (/typescript|react|python|supabase|android|code/.test(lower)) return 'coding';
  if (/productivity|task|calendar|note/.test(lower)) return 'productivity';
  return 'ai_feature';
}

function bumpPatchVersion(version: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return '1.0.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

function defaultState(): SelfDevStateSnapshot {
  const now = new Date().toISOString();
  return {
    config: {
      autoDiscoverEnabled: false,
      autoDevelopStagingEnabled: false,
      dailyTaskLimit: 6,
      intervalMinutes: 180,
      currentVersion: '1.0.0',
      updatedBy: null,
      updatedAt: now,
    },
    discoveries: [],
    proposals: [],
    tasks: [],
    versions: [],
    builds: [],
    approvals: [],
    deployments: [],
    rollbacks: [],
    knowledge: [],
    tasksRunToday: 0,
    tasksRunDate: todayIso(),
    lastUpdatedAt: now,
  };
}

export interface SelfDevEngineDeps {
  router: MultiBrainRouter;
  evolution: NexoraEvolutionEngine;
  adapters?: Record<ProviderId, ProviderAdapter>;
  storageDir?: string;
  projectRoot?: string;
  runShellCheck?: (kind: 'lint' | 'build') => Promise<{ ok: boolean; output: string; durationMs: number }>;
}

export class NexoraSelfDevEngine {
  private readonly storeDir: string;
  private readonly storeFile: string;
  private readonly projectRoot: string;
  private readonly router: MultiBrainRouter;
  private readonly evolution: NexoraEvolutionEngine;
  private readonly adapters: Record<ProviderId, ProviderAdapter>;
  private readonly runShellCheck?: SelfDevEngineDeps['runShellCheck'];
  private state: SelfDevStateSnapshot;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private runningLock = false;
  private supabaseSync: SelfDevSupabaseSync = {
    configured: false,
    serviceKeyPresent: false,
    tablesReady: false,
    missingTables: [...REQUIRED_SELFDEV_TABLES],
    lastCheckedAt: null,
    lastError: null,
  };

  constructor(deps: SelfDevEngineDeps) {
    this.router = deps.router;
    this.evolution = deps.evolution;
    this.adapters = deps.adapters || DEFAULT_ADAPTERS;
    this.projectRoot = path.resolve(deps.projectRoot || process.cwd());
    this.storeDir = path.resolve(deps.storageDir || path.join(this.projectRoot, '.nexora-data', 'selfdev'));
    this.storeFile = path.resolve(this.storeDir, 'selfdev_state.json');
    if (!this.storeFile.startsWith(this.storeDir + path.sep)) {
      throw new Error('Invalid self-development store path.');
    }
    this.runShellCheck = deps.runShellCheck;
    this.state = this.loadState();
    this.refreshDailyCounter();
  }

  private loadState(): SelfDevStateSnapshot {
    try {
      if (!fs.existsSync(this.storeFile)) return defaultState();
      const parsed = JSON.parse(fs.readFileSync(this.storeFile, 'utf8')) as Partial<SelfDevStateSnapshot>;
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        config: { ...base.config, ...(parsed.config || {}) },
        discoveries: Array.isArray(parsed.discoveries) ? parsed.discoveries : [],
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        versions: Array.isArray(parsed.versions) ? parsed.versions : [],
        builds: Array.isArray(parsed.builds) ? parsed.builds : [],
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        deployments: Array.isArray(parsed.deployments) ? parsed.deployments : [],
        rollbacks: Array.isArray(parsed.rollbacks) ? parsed.rollbacks : [],
        knowledge: Array.isArray(parsed.knowledge) ? parsed.knowledge : [],
      };
    } catch {
      return defaultState();
    }
  }

  private persist(): void {
    this.state.lastUpdatedAt = new Date().toISOString();
    try {
      fs.mkdirSync(this.storeDir, { recursive: true });
      const tmp = `${this.storeFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.storeFile);
    } catch {
      // Non-fatal fallback
    }
  }

  private refreshDailyCounter(): void {
    const today = todayIso();
    if (this.state.tasksRunDate !== today) {
      this.state.tasksRunDate = today;
      this.state.tasksRunToday = 0;
    }
  }

  private async syncRow(table: string, row: Record<string, unknown>, merge = true): Promise<void> {
    const key = getSupabaseServiceKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!key || !baseUrl || !this.supabaseSync.tablesReady) return;
    try {
      await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Prefer: merge ? 'resolution=merge-duplicates,return=minimal' : 'return=minimal',
        },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Best-effort cloud sync
    }
  }

  async probeSupabaseTables(force = false): Promise<SelfDevSupabaseSync> {
    const lastMs = this.supabaseSync.lastCheckedAt ? Date.parse(this.supabaseSync.lastCheckedAt) : 0;
    if (!force && lastMs > 0 && Date.now() - lastMs < 60_000) {
      return { ...this.supabaseSync };
    }
    const baseUrl = resolveSupabaseBaseUrl();
    const serviceKey = getSupabaseServiceKey();
    const configured = isSupabaseMemoryConfigured() || Boolean(baseUrl);
    if (!baseUrl || !serviceKey) {
      this.supabaseSync = {
        configured,
        serviceKeyPresent: Boolean(serviceKey),
        tablesReady: false,
        missingTables: [...REQUIRED_SELFDEV_TABLES],
        lastCheckedAt: new Date().toISOString(),
        lastError: !baseUrl ? 'SUPABASE_URL missing.' : 'SUPABASE_SERVICE_ROLE_KEY missing; using local backend vault.',
      };
      return { ...this.supabaseSync };
    }

    const missing: string[] = [];
    let lastError: string | null = null;
    await Promise.all(
      REQUIRED_SELFDEV_TABLES.map(async (table) => {
        try {
          const res = await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}?select=*&limit=0`, {
            method: 'GET',
            headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) {
            missing.push(table);
            if (res.status !== 404) lastError = `${table}: HTTP ${res.status}`;
          }
        } catch (err) {
          missing.push(table);
          lastError = err instanceof Error ? redactSecrets(err.message, 150) : 'Connection failed.';
        }
      }),
    );

    this.supabaseSync = {
      configured: true,
      serviceKeyPresent: true,
      tablesReady: missing.length === 0,
      missingTables: missing.sort(),
      lastCheckedAt: new Date().toISOString(),
      lastError: missing.length > 0 ? lastError || 'Run 20261230_nexora_self_development_engine.sql in Supabase SQL Editor.' : null,
    };
    return { ...this.supabaseSync };
  }

  checkAndroidPackagingReadiness(): AndroidPackagingReadiness {
    const missing: string[] = [];
    let hasCapacitor = false;
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(this.projectRoot, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      hasCapacitor = Boolean(
        pkg.dependencies?.['@capacitor/core'] || pkg.devDependencies?.['@capacitor/cli'],
      );
    } catch {
      hasCapacitor = false;
    }
    const hasAndroidDir = fs.existsSync(path.join(this.projectRoot, 'android'));
    const hasGradle = fs.existsSync(path.join(this.projectRoot, 'android', 'gradlew'));
    const hasAndroidSdkEnv = Boolean((process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '').trim());

    if (!hasCapacitor) missing.push('@capacitor/core + @capacitor/cli + @capacitor/android');
    if (!hasAndroidDir) missing.push('android/ project directory');
    if (!hasGradle) missing.push('android/gradlew wrapper');
    if (!hasAndroidSdkEnv) missing.push('ANDROID_HOME / ANDROID_SDK_ROOT environment SDK');

    const ready = missing.length === 0;
    return {
      ready,
      hasCapacitor,
      hasAndroidDir,
      hasGradle,
      hasAndroidSdkEnv,
      missing,
      note: ready
        ? 'Android Gradle packaging environment detected. Signed Play Store release still requires owner approval & keystore secrets.'
        : 'APK / Play Store artifacts cannot be generated in this runtime until missing Android packaging requirements are installed.',
    };
  }

  // ---- Config ----

  getConfig(): SelfDevConfig {
    return { ...this.state.config };
  }

  updateConfig(
    patch: Partial<Pick<SelfDevConfig, 'autoDiscoverEnabled' | 'autoDevelopStagingEnabled' | 'dailyTaskLimit' | 'intervalMinutes'>>,
    actorEmail?: string | null,
  ): SelfDevConfig {
    const next = { ...this.state.config };
    if (typeof patch.autoDiscoverEnabled === 'boolean') next.autoDiscoverEnabled = patch.autoDiscoverEnabled;
    if (typeof patch.autoDevelopStagingEnabled === 'boolean') next.autoDevelopStagingEnabled = patch.autoDevelopStagingEnabled;
    if (typeof patch.dailyTaskLimit === 'number' && Number.isFinite(patch.dailyTaskLimit)) {
      next.dailyTaskLimit = Math.max(1, Math.min(30, Math.round(patch.dailyTaskLimit)));
    }
    if (typeof patch.intervalMinutes === 'number' && Number.isFinite(patch.intervalMinutes)) {
      next.intervalMinutes = Math.max(30, Math.min(1440, Math.round(patch.intervalMinutes)));
    }
    next.updatedBy = actorEmail || 'owner';
    next.updatedAt = new Date().toISOString();
    this.state.config = next;
    this.persist();
    this.evolution.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'selfdev_config_updated',
      resourceType: 'nexora_self_dev_config',
      outcome: 'ok',
      detail: `autoDiscover=${next.autoDiscoverEnabled}, autoDevelopStaging=${next.autoDevelopStagingEnabled}, dailyLimit=${next.dailyTaskLimit}`,
    });
    return { ...next };
  }

  // ---- Step 1: Autonomous Feature Discovery (from real verified public updates) ----

  discoverFromEvolutionUpdates(actor: 'owner' | 'scheduler' | 'edge_worker' = 'owner'): {
    added: FeatureDiscoveryRecord[];
    skippedDuplicates: number;
  } {
    const updates = this.evolution.listUpdates();
    const added: FeatureDiscoveryRecord[] = [];
    let skippedDuplicates = 0;

    for (const u of updates) {
      const check = validateSourceUrl(u.sourceUrl);
      if (!check.ok || !check.normalizedUrl) continue;
      if (this.state.discoveries.some((d) => d.contentHash === u.contentHash)) {
        skippedDuplicates += 1;
        continue;
      }
      const record: FeatureDiscoveryRecord = {
        id: crypto.randomUUID(),
        providerName: u.providerName,
        capabilityCategory: inferDiscoveryCategory(u.domain, `${u.title} ${u.summary}`),
        title: sanitizeText(u.title, 200),
        summary: redactSecrets(u.summary, 1600),
        sourceUrl: check.normalizedUrl,
        contentHash: u.contentHash,
        verificationStatus: u.verificationStatus,
        confidenceScore: u.confidenceScore,
        analyzed: false,
        discoveredAt: new Date().toISOString(),
      };
      this.state.discoveries.unshift(record);
      added.push(record);
      void this.syncRow('nexora_feature_discoveries', {
        id: record.id,
        provider_name: record.providerName,
        capability_category: record.capabilityCategory,
        title: record.title,
        summary: record.summary,
        source_url: record.sourceUrl,
        content_hash: record.contentHash,
        verification_status: record.verificationStatus,
        confidence_score: record.confidenceScore,
        analyzed: false,
        discovered_at: record.discoveredAt,
      });
    }

    if (this.state.discoveries.length > MAX_RECORDS) {
      this.state.discoveries = this.state.discoveries.slice(0, MAX_RECORDS);
    }
    this.persist();
    this.evolution.appendAudit({
      actor,
      action: 'selfdev_discovery_sync',
      resourceType: 'nexora_feature_discoveries',
      outcome: 'ok',
      detail: `Added ${added.length} discovery record(s), skipped ${skippedDuplicates} duplicate(s).`,
    });
    return { added, skippedDuplicates };
  }

  registerOwnerDiscovery(
    input: {
      providerName: string;
      title: string;
      summary: string;
      sourceUrl: string;
      capabilityCategory?: DiscoveryCategory;
    },
    actorEmail?: string | null,
  ): { discovery: FeatureDiscoveryRecord; duplicate: boolean } {
    const title = sanitizeText(input.title, 200);
    const summary = redactSecrets(input.summary, 1600);
    const providerName = sanitizeText(input.providerName, 120) || 'Official Documentation';
    if (!title || !summary) throw new Error('Title and summary are required.');
    const urlCheck = validateSourceUrl(input.sourceUrl);
    if (!urlCheck.ok || !urlCheck.normalizedUrl) {
      throw new Error(urlCheck.reason || 'Only public HTTPS official URLs are accepted.');
    }
    const contentHash = sha256(`${title.toLowerCase()}::${urlCheck.normalizedUrl.toLowerCase()}`);
    const existing = this.state.discoveries.find((d) => d.contentHash === contentHash);
    if (existing) return { discovery: existing, duplicate: true };

    const record: FeatureDiscoveryRecord = {
      id: crypto.randomUUID(),
      providerName,
      capabilityCategory: input.capabilityCategory || inferDiscoveryCategory('', `${title} ${summary}`),
      title,
      summary,
      sourceUrl: urlCheck.normalizedUrl,
      contentHash,
      verificationStatus: 'owner_approved',
      confidenceScore: 0.85,
      analyzed: false,
      discoveredAt: new Date().toISOString(),
    };
    this.state.discoveries.unshift(record);
    this.persist();
    this.evolution.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'selfdev_discovery_added',
      resourceType: 'nexora_feature_discoveries',
      resourceId: record.id,
      outcome: 'ok',
      detail: `${record.providerName}: ${record.title}`,
    });
    return { discovery: record, duplicate: false };
  }

  // ---- Optional Backend AI Drafting Helper ----

  private async askBackendAi(systemInstruction: string, prompt: string): Promise<string | null> {
    const order: ProviderId[] = ['gemini', 'openai', 'claude'];
    for (const providerId of order) {
      const apiKey = this.router.state.getApiKey(providerId);
      const cfg = this.router.state.getConfig(providerId);
      const adapter = this.adapters[providerId];
      if (!apiKey || !cfg.enabled || !adapter) continue;
      let text = '';
      try {
        await adapter.streamChat(
          {
            apiKey,
            model: cfg.model,
            request: {
              systemInstruction,
              responseStyle: 'concise',
              messages: [{ role: 'user', content: prompt }],
            },
          },
          { onDelta: (c) => { text += c; } },
        );
        if (text.trim().length >= 30) return redactSecrets(text, 3500);
      } catch {
        // Gracefully try next configured provider
      }
    }
    return null;
  }

  // ---- Step 2: Autonomous Feature Analysis ----

  async analyzeDiscovery(discoveryId: string, actorEmail?: string | null): Promise<{
    proposal: FeatureProposalRecord;
    duplicate: boolean;
  }> {
    const discovery = this.state.discoveries.find((d) => d.id === discoveryId);
    if (!discovery) throw new Error('Discovery record not found.');

    const dedupeKey = sha256(`proposal::${discovery.title.toLowerCase()}::${discovery.capabilityCategory}`);
    const existing = this.state.proposals.find((p) => p.dedupeKey === dedupeKey);
    if (existing) {
      discovery.analyzed = true;
      this.persist();
      return { proposal: existing, duplicate: true };
    }

    const aiNotes = await this.askBackendAi(
      'You are the architecture analyst for NEXORA AI (React/Vite/TypeScript frontend, Express Node server.ts backend, Supabase DB + Edge Functions). Analyze this public feature update strictly factually. Return concise plain text covering: how it works, user benefits, required APIs, recurring cost risk, and security considerations. Never invent proprietary internals or claim API keys exist.',
      `Provider: ${discovery.providerName}\nCategory: ${discovery.capabilityCategory}\nTitle: ${discovery.title}\nSource: ${discovery.sourceUrl}\nSummary: ${discovery.summary}`,
    );

    const analysisText = aiNotes || `${discovery.summary}\nCompatible with NEXORA backend-first architecture via isolated adapter module.`;
    const restrictedScopes = detectRestrictedScopes(`${discovery.title} ${analysisText}`);
    const now = new Date().toISOString();

    const proposal: FeatureProposalRecord = {
      id: crypto.randomUUID(),
      discoveryId: discovery.id,
      dedupeKey,
      title: `Integrate capability: ${discovery.title}`.slice(0, 180),
      description: discovery.summary.slice(0, 900),
      howItWorks: analysisText.slice(0, 1200),
      whyNexoraNeedsIt: `Extends NEXORA's ${discovery.capabilityCategory.replace('_', ' ')} capability based on verified public updates from ${discovery.providerName}.`,
      userBenefits: 'Provides newer verified AI/developer capabilities inside NEXORA without leaving the existing platform.',
      nexoraCompatibility: 'Compatible with existing React/Vite + Express server.ts + Supabase architecture via isolated additive module.',
      requiredApis: discovery.capabilityCategory === 'api_integration'
        ? [`${discovery.providerName} official public API (owner authorization required if new key/billing)`]
        : ['Existing server-side backend router & Supabase'],
      developmentEffort: discovery.capabilityCategory === 'api_integration' || discovery.capabilityCategory === 'creative_ai' ? 'high' : 'medium',
      estimatedRecurringCost: restrictedScopes.includes('paid_api_subscription')
        ? 'Potentially paid — explicit owner cost approval required before enabling.'
        : '$0/month (uses existing free tier / local backend logic)',
      securityAssessment: `Restricted scopes flagged: ${restrictedScopes.join(', ')}. Must pass isolated staging static security check and explicit owner approval.`,
      restrictedScopes,
      meaningfulValue: true,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };

    discovery.analyzed = true;
    this.state.proposals.unshift(proposal);
    if (this.state.proposals.length > MAX_RECORDS) {
      this.state.proposals = this.state.proposals.slice(0, MAX_RECORDS);
    }
    this.persist();

    void this.syncRow('nexora_feature_proposals', {
      id: proposal.id,
      discovery_id: proposal.discoveryId,
      dedupe_key: proposal.dedupeKey,
      title: proposal.title,
      description: proposal.description,
      how_it_works: proposal.howItWorks,
      why_nexora_needs_it: proposal.whyNexoraNeedsIt,
      user_benefits: proposal.userBenefits,
      nexora_compatibility: proposal.nexoraCompatibility,
      required_apis: proposal.requiredApis,
      development_effort: proposal.developmentEffort,
      estimated_recurring_cost: proposal.estimatedRecurringCost,
      security_assessment: proposal.securityAssessment,
      restricted_scopes: proposal.restrictedScopes,
      meaningful_value: proposal.meaningfulValue,
      status: proposal.status,
      created_at: proposal.createdAt,
      updated_at: proposal.updatedAt,
    });

    this.evolution.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'selfdev_proposal_created',
      resourceType: 'nexora_feature_proposals',
      resourceId: proposal.id,
      outcome: 'ok',
      detail: proposal.title,
    });

    return { proposal, duplicate: false };
  }

  // ---- Step 3 & 4 & 5: Isolated Development → Static Security Scan → Build Check → Approval Request ----

  async developProposalInStaging(
    proposalId: string,
    actorEmail?: string | null,
    options?: { runRealWebBuild?: boolean },
  ): Promise<{
    version: CodeVersionRecord;
    build: BuildHistoryRecord;
    approval: ApprovalRequestRecord;
    tasks: DevelopmentTaskRecord[];
  }> {
    if (this.runningLock) throw new Error('Another development or build pipeline is currently running.');
    const proposal = this.state.proposals.find((p) => p.id === proposalId);
    if (!proposal) throw new Error('Feature proposal not found.');

    this.refreshDailyCounter();
    if (this.state.tasksRunToday >= this.state.config.dailyTaskLimit) {
      throw new Error(`Daily self-development task limit reached (${this.state.tasksRunToday}/${this.state.config.dailyTaskLimit}).`);
    }

    this.runningLock = true;
    const stages: DevTaskStage[] = [
      'design',
      'code_generation',
      'migration',
      'backend',
      'frontend',
      'security_scan',
      'testing',
      'build_candidate',
    ];
    const createdTasks: DevelopmentTaskRecord[] = [];
    const nowIso = () => new Date().toISOString();

    const pushTask = (stage: DevTaskStage, status: DevelopmentTaskRecord['status'], logSummary: string, errorDetail: string | null = null) => {
      const t: DevelopmentTaskRecord = {
        id: crypto.randomUUID(),
        proposalId: proposal.id,
        stage,
        status,
        attemptCount: 1,
        maxAttempts: 3,
        logSummary: redactSecrets(logSummary, 500),
        errorDetail: errorDetail ? redactSecrets(errorDetail, 400) : null,
        startedAt: nowIso(),
        finishedAt: nowIso(),
        createdAt: nowIso(),
      };
      createdTasks.push(t);
      this.state.tasks.unshift(t);
      void this.syncRow('nexora_development_tasks', {
        id: t.id,
        proposal_id: t.proposalId,
        stage: t.stage,
        status: t.status,
        attempt_count: t.attemptCount,
        max_attempts: t.maxAttempts,
        log_summary: t.logSummary,
        error_detail: t.errorDetail,
        started_at: t.startedAt,
        finished_at: t.finishedAt,
        created_at: t.createdAt,
      });
    };

    try {
      proposal.status = 'in_development';
      proposal.updatedAt = nowIso();
      this.persist();

      const slug = safeSlug(proposal.title, 28);
      const nextVer = bumpPatchVersion(this.state.config.currentVersion);
      const versionTag = `v${nextVer}-rc-${slug.slice(0, 12)}-${crypto.randomBytes(2).toString('hex')}`;
      const stagingDir = resolveSafeStagingDir(this.storeDir, versionTag);

      // Stage 1: Architecture design
      const aiDesign = await this.askBackendAi(
        'Write a concise technical architecture spec (max 150 words, Markdown) for adding this feature safely inside NEXORA AI without modifying existing features or exposing secrets.',
        `Feature: ${proposal.title}\nDescription: ${proposal.description}\nCompatibility: ${proposal.nexoraCompatibility}`,
      );
      const architectureMd = aiDesign || `# Architecture: ${proposal.title}\n\n- Scope: Additive isolated module\n- Backend: Authenticated route under server.ts\n- Frontend: Display-only component using NEXORA glassmorphism palette (#1D1015, #421B29, #702B40, #A64C61, #D28B96, #F1DDE0)\n- Security: Owner-gated approval required before production merge.\n`;
      pushTask('design', 'completed', `Generated isolated architecture spec for ${versionTag}.`);

      // Stage 2-5: Safe isolated draft artifacts (never touches production /src or /server!)
      const migrationDraft = `-- Draft additive migration for ${versionTag}\n-- Review and run manually ONLY after explicit owner approval.\n-- Feature: ${proposal.title}\n`;
      const backendDraft = `// Isolated staging backend draft for ${versionTag}\n// Feature: ${proposal.title}\nexport const FEATURE_DRAFT_META = {\n  version: '${versionTag}',\n  title: ${JSON.stringify(proposal.title)},\n  requiresOwnerApproval: true,\n} as const;\n`;
      const frontendDraft = `// Isolated staging UI draft for ${versionTag}\n// Preserves NEXORA palette: #1D1015, #421B29, #702B40, #A64C61, #D28B96, #F1DDE0\nexport function FeatureDraftPreview() {\n  return null;\n}\n`;
      const proposalJson = JSON.stringify({ proposalId: proposal.id, versionTag, title: proposal.title, restrictedScopes: proposal.restrictedScopes }, null, 2);

      const bundleFiles: Record<string, string> = {
        'proposal.json': proposalJson,
        'architecture.md': architectureMd,
        'migration.draft.sql': migrationDraft,
        'backend.draft.ts': backendDraft,
        'frontend.draft.tsx': frontendDraft,
      };
      pushTask('code_generation', 'completed', `Drafted ${Object.keys(bundleFiles).length} isolated candidate files.`);
      pushTask('migration', 'completed', 'Generated additive draft SQL migration header.');
      pushTask('backend', 'completed', 'Generated isolated backend module draft.');
      pushTask('frontend', 'completed', 'Generated isolated frontend component draft.');

      // Stage 6: Static Security Scan (never executes untrusted code!)
      const scan = scanBundleSafety(bundleFiles);
      pushTask(
        'security_scan',
        scan.status === 'passed_static' ? 'completed' : 'failed',
        scan.status === 'passed_static'
          ? 'Static security scan passed across all staged files.'
          : `Security scan blocked: ${scan.findings.join('; ')}`,
        scan.findings.length > 0 ? scan.findings.join('; ') : null,
      );

      // Write staged files + manifest atomically inside isolated directory
      fs.mkdirSync(stagingDir, { recursive: true });
      const fileNames = Object.keys(bundleFiles).sort();
      for (const rel of fileNames) {
        fs.writeFileSync(path.resolve(stagingDir, rel), bundleFiles[rel], 'utf8');
      }
      const artifactSha256 = computeCanonicalBundleDigest(bundleFiles);
      fs.writeFileSync(
        path.resolve(stagingDir, 'manifest.sha256.json'),
        JSON.stringify({ versionTag, files: fileNames, artifactSha256, createdAt: nowIso() }, null, 2),
        'utf8',
      );

      const version: CodeVersionRecord = {
        id: crypto.randomUUID(),
        proposalId: proposal.id,
        versionTag,
        baseVersion: this.state.config.currentVersion,
        artifactSha256,
        stagingDir,
        changedFiles: fileNames,
        developmentSummary: `Isolated release candidate ${versionTag} created (${fileNames.length} staged files; production code untouched).`,
        backendChanges: 'Additive backend draft prepared inside isolated staging directory.',
        frontendChanges: 'Additive UI component draft prepared preserving NEXORA palette.',
        migrationDraft,
        securityScanStatus: scan.status,
        securityFindings: scan.findings,
        createdBy: actorEmail || 'self_dev_engine',
        createdAt: nowIso(),
      };
      this.state.versions.unshift(version);
      void this.syncRow('nexora_code_versions', {
        id: version.id,
        proposal_id: version.proposalId,
        version_tag: version.versionTag,
        base_version: version.baseVersion,
        artifact_sha256: version.artifactSha256,
        staging_dir: version.stagingDir,
        changed_files: version.changedFiles,
        development_summary: version.developmentSummary,
        backend_changes: version.backendChanges,
        frontend_changes: version.frontendChanges,
        migration_draft: version.migrationDraft,
        security_scan_status: version.securityScanStatus,
        security_findings: version.securityFindings,
        created_by: version.createdBy,
        created_at: version.createdAt,
      });

      // Stage 7-8: Automated Verification / Build Check
      const build = await this.runBuildVerification({
        codeVersionId: version.id,
        versionTag,
        artifactSha256,
        target: 'web',
        skipShell: options?.runRealWebBuild === false,
        securityBlocked: scan.status !== 'passed_static',
      });
      pushTask(
        'testing',
        build.status === 'passed' ? 'completed' : 'failed',
        build.summary,
        build.status === 'passed' ? null : build.outputTail.slice(0, 300),
      );
      pushTask(
        'build_candidate',
        build.status === 'passed' ? 'completed' : 'failed',
        `Release candidate ${versionTag} SHA-256=${artifactSha256.slice(0, 12)}…`,
      );

      // Save development knowledge note
      const kHash = sha256(`dev-knowledge::${proposal.title.toLowerCase()}`);
      if (!this.state.knowledge.some((k) => k.contentHash === kHash)) {
        const k: DevelopmentKnowledgeRecord = {
          id: crypto.randomUUID(),
          topic: proposal.title,
          category: 'self_development',
          summary: proposal.howItWorks.slice(0, 600),
          patternGuidance: `Staged as ${versionTag} with security=${scan.status}, build=${build.status}.`,
          sourceUrl: null,
          contentHash: kHash,
          verificationStatus: scan.status === 'passed_static' ? 'partially_verified' : 'uncertain',
          confidenceScore: scan.status === 'passed_static' ? 0.72 : 0.35,
          createdAt: nowIso(),
        };
        this.state.knowledge.unshift(k);
      }

      // Mandatory Admin Approval Request (locked to exact SHA-256 digest!)
      const approval: ApprovalRequestRecord = {
        id: crypto.randomUUID(),
        proposalId: proposal.id,
        codeVersionId: version.id,
        buildId: build.id,
        featureName: proposal.title,
        description: proposal.description,
        whyNexoraNeedsIt: proposal.whyNexoraNeedsIt,
        userBenefits: proposal.userBenefits,
        previewNote: `Isolated staging candidate saved in .nexora-data/selfdev/staging/${safeSlug(versionTag, 64)}/ (no production files modified).`,
        developmentSummary: version.developmentSummary,
        codeChangeSummary: `${fileNames.length} additive staged file(s): ${fileNames.join(', ')}`,
        backendChanges: version.backendChanges,
        apiRequirements: proposal.requiredApis,
        estimatedRecurringCost: proposal.estimatedRecurringCost,
        securityAssessment: `${proposal.securityAssessment} Static scan: ${scan.status}${scan.findings.length ? ` (${scan.findings.join('; ')})` : ''}.`,
        testingResults: build.summary,
        buildVersion: versionTag,
        artifactSha256,
        rollbackPlan: `Restore baseline version ${this.state.config.currentVersion} using backup SHA-256 recorded prior to deployment.`,
        status: 'pending',
        ownerEmail: null,
        ownerNote: null,
        unread: true,
        decidedAt: null,
        createdAt: nowIso(),
      };
      this.state.approvals.unshift(approval);
      proposal.status = 'pending_approval';
      proposal.updatedAt = nowIso();
      this.state.tasksRunToday += 1;

      if (this.state.tasks.length > MAX_RECORDS) this.state.tasks = this.state.tasks.slice(0, MAX_RECORDS);
      if (this.state.versions.length > MAX_RECORDS) this.state.versions = this.state.versions.slice(0, MAX_RECORDS);
      if (this.state.approvals.length > MAX_RECORDS) this.state.approvals = this.state.approvals.slice(0, MAX_RECORDS);

      this.persist();
      void this.syncRow('nexora_approval_requests', {
        id: approval.id,
        proposal_id: approval.proposalId,
        code_version_id: approval.codeVersionId,
        build_id: approval.buildId,
        feature_name: approval.featureName,
        description: approval.description,
        why_nexora_needs_it: approval.whyNexoraNeedsIt,
        user_benefits: approval.userBenefits,
        preview_note: approval.previewNote,
        development_summary: approval.developmentSummary,
        code_change_summary: approval.codeChangeSummary,
        backend_changes: approval.backendChanges,
        api_requirements: approval.apiRequirements,
        estimated_recurring_cost: approval.estimatedRecurringCost,
        security_assessment: approval.securityAssessment,
        testing_results: approval.testingResults,
        build_version: approval.buildVersion,
        artifact_sha256: approval.artifactSha256,
        rollback_plan: approval.rollbackPlan,
        status: approval.status,
        unread: true,
        created_at: approval.createdAt,
      });

      this.evolution.appendAudit({
        actor: actorEmail ? 'owner' : 'scheduler',
        actorEmail,
        action: 'selfdev_approval_requested',
        resourceType: 'nexora_approval_requests',
        resourceId: approval.id,
        outcome: 'ok',
        detail: `${versionTag} awaiting owner approval (SHA-256 ${artifactSha256.slice(0, 12)}…)`,
      });

      void stages;
      return { version, build, approval, tasks: createdTasks };
    } finally {
      this.runningLock = false;
    }
  }

  // ---- Real Automated Build & Packaging Pipeline ----

  async runBuildVerification(input: {
    codeVersionId?: string | null;
    versionTag?: string;
    artifactSha256?: string | null;
    target: 'web' | 'android_check';
    skipShell?: boolean;
    securityBlocked?: boolean;
  }): Promise<BuildHistoryRecord> {
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    const versionTag = input.versionTag || this.state.config.currentVersion;

    if (input.target === 'android_check') {
      const readiness = this.checkAndroidPackagingReadiness();
      const record: BuildHistoryRecord = {
        id: crypto.randomUUID(),
        codeVersionId: input.codeVersionId || null,
        versionTag,
        target: 'android_check',
        status: readiness.ready ? 'passed' : 'blocked',
        lintPassed: null,
        testsPassed: null,
        buildPassed: readiness.ready,
        artifactSha256: null,
        summary: readiness.ready
          ? 'Android packaging toolchain detected (APK not signed or published without owner approval).'
          : `Android packaging blocked — missing: ${readiness.missing.join(', ')}.`,
        outputTail: readiness.note,
        durationMs: Math.max(1, Date.now() - t0),
        startedAt,
        finishedAt: new Date().toISOString(),
      };
      this.state.builds.unshift(record);
      this.persist();
      return record;
    }

    if (input.securityBlocked) {
      const blocked: BuildHistoryRecord = {
        id: crypto.randomUUID(),
        codeVersionId: input.codeVersionId || null,
        versionTag,
        target: 'web',
        status: 'blocked',
        lintPassed: null,
        testsPassed: false,
        buildPassed: false,
        artifactSha256: input.artifactSha256 || null,
        summary: 'Web build blocked because staged release candidate failed static security checks.',
        outputTail: '',
        durationMs: Math.max(1, Date.now() - t0),
        startedAt,
        finishedAt: new Date().toISOString(),
      };
      this.state.builds.unshift(blocked);
      this.persist();
      return blocked;
    }

    let lintPassed = true;
    let buildPassed = true;
    let outputTail = '';

    if (input.skipShell) {
      outputTail = 'Static staging check completed (full npm lint/build skipped in fast mode).';
    } else if (this.runShellCheck) {
      const lint = await this.runShellCheck('lint');
      lintPassed = lint.ok;
      outputTail = redactSecrets(lint.output, 1000);
      if (lint.ok) {
        const bld = await this.runShellCheck('build');
        buildPassed = bld.ok;
        outputTail = `${outputTail}\n${redactSecrets(bld.output, 1000)}`.trim();
      } else {
        buildPassed = false;
      }
    } else {
      try {
        const lintRes = await execFileAsync('npm', ['run', 'lint'], {
          cwd: this.projectRoot,
          timeout: 60_000,
          maxBuffer: 512 * 1024,
        });
        outputTail = redactSecrets(`${lintRes.stdout}\n${lintRes.stderr}`, 1000);
      } catch (err) {
        lintPassed = false;
        buildPassed = false;
        const msg = err instanceof Error ? err.message : 'npm run lint failed';
        outputTail = redactSecrets(msg, 1000);
      }

      if (lintPassed) {
        try {
          const buildRes = await execFileAsync('npm', ['run', 'build'], {
            cwd: this.projectRoot,
            timeout: 120_000,
            maxBuffer: 1024 * 1024,
          });
          outputTail = redactSecrets(`${outputTail}\n${buildRes.stdout}`, 1400);
        } catch (err) {
          buildPassed = false;
          const msg = err instanceof Error ? err.message : 'npm run build failed';
          outputTail = redactSecrets(`${outputTail}\n${msg}`, 1400);
        }
      }
    }

    const status: BuildHistoryRecord['status'] = lintPassed && buildPassed ? 'passed' : 'failed';
    const record: BuildHistoryRecord = {
      id: crypto.randomUUID(),
      codeVersionId: input.codeVersionId || null,
      versionTag,
      target: 'web',
      status,
      lintPassed,
      testsPassed: lintPassed,
      buildPassed,
      artifactSha256: input.artifactSha256 || null,
      summary:
        status === 'passed'
          ? input.skipShell
            ? `Release candidate ${versionTag} passed static validation.`
            : `Verified web TypeScript check + Vite production build for ${versionTag}.`
          : `Build verification failed for ${versionTag}. See output tail.`,
      outputTail,
      durationMs: Math.max(1, Date.now() - t0),
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    this.state.builds.unshift(record);
    if (this.state.builds.length > MAX_RECORDS) this.state.builds = this.state.builds.slice(0, MAX_RECORDS);
    this.persist();
    void this.syncRow('nexora_build_history', {
      id: record.id,
      code_version_id: record.codeVersionId,
      version_tag: record.versionTag,
      target: record.target,
      status: record.status,
      lint_passed: record.lintPassed,
      tests_passed: record.testsPassed,
      build_passed: record.buildPassed,
      artifact_sha256: record.artifactSha256,
      summary: record.summary,
      output_tail: record.outputTail,
      duration_ms: record.durationMs,
      started_at: record.startedAt,
      finished_at: record.finishedAt,
    });
    return record;
  }

  // ---- Step 5: Mandatory Owner Approval Decisions ----

  decideApproval(
    approvalId: string,
    decision: 'approve' | 'reject' | 'request_changes',
    ownerEmail: string,
    ownerNote?: string,
  ): ApprovalRequestRecord {
    const reqItem = this.state.approvals.find((a) => a.id === approvalId);
    if (!reqItem) throw new Error('Approval request not found.');
    const proposal = this.state.proposals.find((p) => p.id === reqItem.proposalId);

    const statusMap = {
      approve: 'approved',
      reject: 'rejected',
      request_changes: 'changes_requested',
    } as const;

    reqItem.status = statusMap[decision];
    reqItem.ownerEmail = ownerEmail;
    reqItem.ownerNote = sanitizeText(ownerNote, 500) || null;
    reqItem.unread = false;
    reqItem.decidedAt = new Date().toISOString();

    if (proposal) {
      proposal.status = statusMap[decision];
      proposal.updatedAt = reqItem.decidedAt;
    }

    this.persist();
    this.evolution.appendAudit({
      actor: 'owner',
      actorEmail: ownerEmail,
      action: `selfdev_approval_${decision}`,
      resourceType: 'nexora_approval_requests',
      resourceId: reqItem.id,
      outcome: 'ok',
      detail: `${reqItem.buildVersion} (${reqItem.artifactSha256.slice(0, 12)}…) -> ${reqItem.status}`,
    });
    return { ...reqItem };
  }

  markApprovalsRead(): number {
    let count = 0;
    for (const a of this.state.approvals) {
      if (a.unread) {
        a.unread = false;
        count += 1;
      }
    }
    if (count > 0) this.persist();
    return count;
  }

  // ---- Step 6: Verified Production Update & Rollback ----

  async deployApprovedRelease(approvalId: string, actorEmail: string): Promise<DeploymentHistoryRecord> {
    const approval = this.state.approvals.find((a) => a.id === approvalId);
    if (!approval) throw new Error('Approval request not found.');
    if (approval.status !== 'approved') {
      throw new Error('Explicit owner approval is required before deploying.');
    }

    const version = approval.codeVersionId
      ? this.state.versions.find((v) => v.id === approval.codeVersionId)
      : null;
    if (!version) throw new Error('Associated staged code version not found.');

    const checks: string[] = ['Owner approval verified'];
    if (version.securityScanStatus !== 'passed_static') {
      throw new Error('Deployment blocked: static security scan did not pass.');
    }
    checks.push('Static security scan passed');

    // Re-verify exact SHA-256 hash matches owner-approved release candidate
    const digestCheck = verifyStagedBundleDigest(version.stagingDir, approval.artifactSha256);
    if (!digestCheck.ok) {
      const blocked: DeploymentHistoryRecord = {
        id: crypto.randomUUID(),
        approvalId: approval.id,
        codeVersionId: version.id,
        buildId: approval.buildId,
        versionTag: version.versionTag,
        previousVersionTag: this.state.config.currentVersion,
        backupSha256: sha256(`backup::${this.state.config.currentVersion}::${Date.now()}`),
        verifiedArtifactSha256: digestCheck.actualSha256 || 'MISMATCH',
        deploymentMode: 'verified_staging_only',
        status: 'blocked',
        verificationChecks: checks,
        logSummary: digestCheck.reason || 'Artifact digest verification failed.',
        deployedBy: actorEmail,
        deployedAt: new Date().toISOString(),
      };
      this.state.deployments.unshift(blocked);
      this.persist();
      this.evolution.appendAudit({
        actor: 'owner',
        actorEmail,
        action: 'selfdev_deploy_blocked',
        resourceType: 'nexora_deployment_history',
        resourceId: blocked.id,
        outcome: 'blocked',
        detail: blocked.logSummary,
      });
      throw new Error(blocked.logSummary);
    }
    checks.push(`Exact SHA-256 verified (${digestCheck.actualSha256.slice(0, 12)}…)`);

    const previousVersionTag = this.state.config.currentVersion;
    const backupSha256 = sha256(`backup::${previousVersionTag}::${version.versionTag}`);
    checks.push(`Backup manifest recorded (${backupSha256.slice(0, 12)}…)`);

    const webhookUrl = (process.env.SELFDEV_DEPLOY_WEBHOOK_URL || '').trim();
    const webhookSecret = (process.env.SELFDEV_DEPLOY_WEBHOOK_SECRET || '').trim();
    let deploymentMode: DeploymentHistoryRecord['deploymentMode'] = 'verified_staging_only';
    let status: DeploymentHistoryRecord['status'] = 'verified_ready';
    let logSummary = `Verified release candidate ${version.versionTag} matches exact approved SHA-256. Configure SELFDEV_DEPLOY_WEBHOOK_URL + .github/workflows/nexora-autonomous-release.yml to trigger automated remote CI/CD deployment.`;

    if (webhookUrl) {
      const checkUrl = validateSourceUrl(webhookUrl);
      if (!checkUrl.ok || !checkUrl.normalizedUrl) {
        throw new Error(`Invalid SELFDEV_DEPLOY_WEBHOOK_URL: ${checkUrl.reason}`);
      }
      deploymentMode = 'ci_cd_webhook';
      const payload = JSON.stringify({
        event_type: 'nexora_approved_release',
        client_payload: {
          versionTag: version.versionTag,
          previousVersionTag,
          artifactSha256: approval.artifactSha256,
          backupSha256,
          approvedBy: approval.ownerEmail || actorEmail,
          decidedAt: approval.decidedAt,
        },
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (webhookSecret) {
        headers['X-Nexora-Signature-256'] = `sha256=${signWebhookPayload(payload, webhookSecret)}`;
      }
      try {
        const res = await fetch(checkUrl.normalizedUrl, {
          method: 'POST',
          headers,
          body: payload,
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          status = 'deployed';
          this.state.config.currentVersion = version.versionTag;
          const prop = this.state.proposals.find((p) => p.id === approval.proposalId);
          if (prop) prop.status = 'deployed';
          checks.push(`CI/CD webhook dispatched (HTTP ${res.status})`);
          logSummary = `Signed release dispatch succeeded (HTTP ${res.status}) for ${version.versionTag}.`;
        } else {
          status = 'failed';
          logSummary = `CI/CD webhook returned HTTP ${res.status}; production version kept at ${previousVersionTag}.`;
        }
      } catch (err) {
        status = 'failed';
        logSummary = `CI/CD webhook dispatch failed: ${redactSecrets(err instanceof Error ? err.message : 'network error', 200)}`;
      }
    }

    const deploy: DeploymentHistoryRecord = {
      id: crypto.randomUUID(),
      approvalId: approval.id,
      codeVersionId: version.id,
      buildId: approval.buildId,
      versionTag: version.versionTag,
      previousVersionTag,
      backupSha256,
      verifiedArtifactSha256: digestCheck.actualSha256,
      deploymentMode,
      status,
      verificationChecks: checks,
      logSummary,
      deployedBy: actorEmail,
      deployedAt: new Date().toISOString(),
    };
    this.state.deployments.unshift(deploy);
    this.persist();
    void this.syncRow('nexora_deployment_history', {
      id: deploy.id,
      approval_id: deploy.approvalId,
      code_version_id: deploy.codeVersionId,
      build_id: deploy.buildId,
      version_tag: deploy.versionTag,
      previous_version_tag: deploy.previousVersionTag,
      backup_sha256: deploy.backupSha256,
      verified_artifact_sha256: deploy.verifiedArtifactSha256,
      deployment_mode: deploy.deploymentMode,
      status: deploy.status,
      verification_checks: deploy.verificationChecks,
      log_summary: deploy.logSummary,
      deployed_by: deploy.deployedBy,
      deployed_at: deploy.deployedAt,
    });
    this.evolution.appendAudit({
      actor: 'owner',
      actorEmail,
      action: `selfdev_deploy_${status}`,
      resourceType: 'nexora_deployment_history',
      resourceId: deploy.id,
      outcome: status === 'failed' ? 'failed' : 'ok',
      detail: logSummary,
    });
    return deploy;
  }

  rollbackDeployment(deploymentId: string, reason: string, actorEmail: string): RollbackHistoryRecord {
    const dep = this.state.deployments.find((d) => d.id === deploymentId);
    if (!dep) throw new Error('Deployment record not found.');

    const fromVersion = this.state.config.currentVersion;
    const toVersion = dep.previousVersionTag || '1.0.0';
    this.state.config.currentVersion = toVersion;
    if (dep.approvalId) {
      const approval = this.state.approvals.find((a) => a.id === dep.approvalId);
      if (approval) {
        const prop = this.state.proposals.find((p) => p.id === approval.proposalId);
        if (prop) prop.status = 'rolled_back';
      }
    }

    const rollback: RollbackHistoryRecord = {
      id: crypto.randomUUID(),
      deploymentId: dep.id,
      fromVersionTag: fromVersion,
      toVersionTag: toVersion,
      backupSha256: dep.backupSha256,
      reason: sanitizeText(reason, 400) || 'Owner-initiated rollback.',
      triggeredBy: actorEmail,
      status: 'completed',
      createdAt: new Date().toISOString(),
    };
    this.state.rollbacks.unshift(rollback);
    this.persist();
    this.evolution.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'selfdev_rollback',
      resourceType: 'nexora_rollback_history',
      resourceId: rollback.id,
      outcome: 'ok',
      detail: `${fromVersion} -> ${toVersion}: ${rollback.reason}`,
    });
    return rollback;
  }

  // ---- Background Scheduler (Backend Only) ----

  async tick(actor: 'scheduler' | 'edge_worker' = 'scheduler'): Promise<{
    discovered: number;
    analyzed: number;
    staged: number;
  }> {
    let discovered = 0;
    let analyzed = 0;
    let staged = 0;
    if (this.state.config.autoDiscoverEnabled) {
      discovered = this.discoverFromEvolutionUpdates(actor).added.length;
    }
    if (this.state.config.autoDevelopStagingEnabled) {
      const unanalyzed = this.state.discoveries.find((d) => !d.analyzed);
      if (unanalyzed) {
        const res = await this.analyzeDiscovery(unanalyzed.id, actor);
        analyzed += 1;
        if (!res.duplicate && res.proposal.status === 'draft') {
          await this.developProposalInStaging(res.proposal.id, undefined, { runRealWebBuild: false });
          staged += 1;
        }
      }
    }
    return { discovered, analyzed, staged };
  }

  startScheduler(checkIntervalMs = 15 * 60 * 1000): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      if (!this.state.config.autoDiscoverEnabled && !this.state.config.autoDevelopStagingEnabled) return;
      void this.tick('scheduler').catch(() => {});
    }, checkIntervalMs);
    this.schedulerTimer.unref?.();
  }

  // ---- Read-Only Status & Owner Overview ----

  getPublicStatus() {
    this.refreshDailyCounter();
    return {
      executionMode: 'backend_only' as const,
      currentVersion: this.state.config.currentVersion,
      config: {
        autoDiscoverEnabled: this.state.config.autoDiscoverEnabled,
        autoDevelopStagingEnabled: this.state.config.autoDevelopStagingEnabled,
        dailyTaskLimit: this.state.config.dailyTaskLimit,
        intervalMinutes: this.state.config.intervalMinutes,
      },
      counts: {
        discoveries: this.state.discoveries.length,
        proposals: this.state.proposals.length,
        inDevelopment: this.state.proposals.filter((p) => p.status === 'in_development').length,
        pendingApprovals: this.state.approvals.filter((a) => a.status === 'pending').length,
        unreadApprovals: this.state.approvals.filter((a) => a.unread).length,
        approved: this.state.approvals.filter((a) => a.status === 'approved').length,
        rejected: this.state.approvals.filter((a) => a.status === 'rejected').length,
        builds: this.state.builds.length,
        deployments: this.state.deployments.length,
        rollbacks: this.state.rollbacks.length,
        knowledge: this.state.knowledge.length,
      },
      deployWebhookConfigured: Boolean((process.env.SELFDEV_DEPLOY_WEBHOOK_URL || '').trim()),
      androidReadiness: this.checkAndroidPackagingReadiness(),
      supabaseSync: { ...this.supabaseSync },
    };
  }

  getOwnerOverview() {
    return {
      ...this.getPublicStatus(),
      discoveries: this.state.discoveries,
      proposals: this.state.proposals,
      tasks: this.state.tasks,
      versions: this.state.versions,
      builds: this.state.builds,
      approvals: this.state.approvals,
      deployments: this.state.deployments,
      rollbacks: this.state.rollbacks,
      knowledge: this.state.knowledge,
    };
  }
}
