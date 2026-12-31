import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ADAPTERS, type ProviderAdapter } from '../ai/adapters.ts';
import type { MultiBrainRouter } from '../ai/router.ts';
import type { ProviderId } from '../ai/types.ts';
import type { NexoraLearningBrainStore } from '../learning/learningStore.ts';
import type { KnowledgeCategory } from '../learning/learningTypes.ts';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import {
  extractHtmlTitle,
  redactSecrets,
  runStaticStagingCheck,
  stripHtmlToText,
  validateSourceUrl,
} from './evolutionSecurity.ts';
import {
  EVOLUTION_DOMAINS,
  EVOLUTION_SOURCE_DOMAINS,
  type BugSeverity,
  type BugReportStatus,
  type EvolutionAiUpdateRecord,
  type EvolutionAuditLogRecord,
  type EvolutionBugReportRecord,
  type EvolutionConfig,
  type EvolutionDomain,
  type EvolutionHistoryRecord,
  type EvolutionJobRecord,
  type EvolutionJobType,
  type EvolutionSourceDomain,
  type EvolutionSourceRecord,
  type EvolutionStateSnapshot,
  type EvolutionStatusSummary,
  type SupabaseEvolutionSyncStatus,
} from './evolutionTypes.ts';

const REQUIRED_SUPABASE_TABLES = [
  'nexora_evolution_config',
  'nexora_learning_sources',
  'nexora_background_jobs',
  'nexora_learning_history',
  'nexora_ai_updates',
  'nexora_bug_reports',
  'nexora_audit_logs',
] as const;

const MAX_JOBS = 200;
const MAX_HISTORY = 250;
const MAX_UPDATES = 200;
const MAX_BUGS = 150;
const MAX_AUDIT = 300;
const MAX_FETCH_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 8000;

const DOMAIN_LABELS: Record<EvolutionDomain, string> = {
  ai_research: 'AI Research',
  coding: 'Coding Intelligence',
  creative: 'Creative Intelligence',
  communication: 'Human Communication',
  tech_radar: 'Technology Radar',
  bug_detection: 'Bug Detection',
  self_improvement: 'Self-Improvement',
};

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function getSupabaseServiceKey(): string {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function mapSourceDomainToKnowledgeCategory(domain: EvolutionSourceDomain): KnowledgeCategory {
  switch (domain) {
    case 'ai_research':
      return 'AI';
    case 'coding':
      return 'Programming';
    case 'creative':
      return 'Technology';
    case 'communication':
      return 'Communication';
    case 'security':
      return 'Cybersecurity';
    case 'tech_radar':
    default:
      return 'Technology';
  }
}

function mapSourceDomainToJobType(domain: EvolutionSourceDomain): EvolutionJobType {
  switch (domain) {
    case 'coding':
      return 'coding_intelligence';
    case 'creative':
      return 'creative_intelligence';
    case 'communication':
      return 'communication_intelligence';
    case 'tech_radar':
      return 'ai_radar';
    case 'ai_research':
    case 'security':
    default:
      return 'source_research';
  }
}

function buildDefaultSources(): EvolutionSourceRecord[] {
  const now = new Date().toISOString();
  const seeds: Array<{
    name: string;
    domain: EvolutionSourceDomain;
    url: string;
    sourceType: EvolutionSourceRecord['sourceType'];
    scheduleHours: number;
  }> = [
    { name: 'OpenAI Platform Changelog', domain: 'ai_research', url: 'https://platform.openai.com/docs/changelog', sourceType: 'changelog', scheduleHours: 24 },
    { name: 'Google Gemini API Docs', domain: 'ai_research', url: 'https://ai.google.dev/gemini-api/docs/changelog', sourceType: 'changelog', scheduleHours: 24 },
    { name: 'Anthropic Release Notes', domain: 'ai_research', url: 'https://docs.anthropic.com/en/release-notes/api', sourceType: 'changelog', scheduleHours: 24 },
    { name: 'Perplexity API Docs', domain: 'ai_research', url: 'https://docs.perplexity.ai/changelog/changelog', sourceType: 'changelog', scheduleHours: 48 },
    { name: 'Google AI Blog', domain: 'tech_radar', url: 'https://blog.google/technology/ai/rss/', sourceType: 'rss', scheduleHours: 24 },
    { name: 'Meta AI Research', domain: 'ai_research', url: 'https://ai.meta.com/blog/', sourceType: 'research', scheduleHours: 48 },
    { name: 'Microsoft AI News', domain: 'tech_radar', url: 'https://blogs.microsoft.com/ai/', sourceType: 'research', scheduleHours: 48 },
    { name: 'MDN Web Docs Release Notes', domain: 'coding', url: 'https://developer.mozilla.org/en-US/docs/MDN/Community/Whats_in_the_news', sourceType: 'official_docs', scheduleHours: 72 },
    { name: 'TypeScript Releases', domain: 'coding', url: 'https://www.typescriptlang.org/docs/handbook/release-notes/overview.html', sourceType: 'official_docs', scheduleHours: 72 },
    { name: 'React Blog', domain: 'coding', url: 'https://react.dev/blog', sourceType: 'official_docs', scheduleHours: 72 },
    { name: "Python What's New", domain: 'coding', url: 'https://docs.python.org/3/whatsnew/index.html', sourceType: 'official_docs', scheduleHours: 168 },
    { name: 'Supabase Changelog', domain: 'coding', url: 'https://supabase.com/changelog', sourceType: 'changelog', scheduleHours: 24 },
    { name: 'Android Developers Blog', domain: 'coding', url: 'https://android-developers.googleblog.com/', sourceType: 'official_docs', scheduleHours: 72 },
    { name: 'OWASP Top Ten Security', domain: 'security', url: 'https://owasp.org/www-project-top-ten/', sourceType: 'security_advisory', scheduleHours: 168 },
    { name: 'Blender Release Notes', domain: 'creative', url: 'https://www.blender.org/download/releases/', sourceType: 'official_docs', scheduleHours: 168 },
    { name: 'FFmpeg Documentation', domain: 'creative', url: 'https://ffmpeg.org/ffmpeg.html', sourceType: 'official_docs', scheduleHours: 168 },
    { name: 'W3C Design & Accessibility', domain: 'creative', url: 'https://www.w3.org/WAI/standards-guidelines/', sourceType: 'official_docs', scheduleHours: 168 },
    { name: 'MDN Internationalization (Telugu/Multilingual)', domain: 'communication', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl', sourceType: 'official_docs', scheduleHours: 168 },
  ];

  return seeds.map((s) => ({
    id: crypto.randomUUID(),
    ...s,
    enabled: true,
    lastCheckedAt: null,
    lastStatus: 'never_run',
    lastContentHash: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  }));
}

function defaultState(): EvolutionStateSnapshot {
  const now = new Date().toISOString();
  const envEnabled = process.env.EVOLUTION_SCHEDULER_ENABLED === 'true';
  return {
    config: {
      learningEnabled: envEnabled,
      schedulerEnabled: envEnabled,
      bugMonitoringEnabled: true,
      radarEnabled: envEnabled,
      dailyJobLimit: 12,
      intervalMinutes: 60,
      updatedBy: null,
      updatedAt: now,
    },
    sources: buildDefaultSources(),
    jobs: [],
    history: [],
    updates: [],
    bugs: [],
    auditLogs: [],
    jobsRunToday: 0,
    jobsRunDate: todayIsoDate(),
    lastSuccessfulRunAt: null,
    lastUpdatedAt: now,
  };
}

function classifyBugRootCause(message: string, stack: string): {
  rootCause: string;
  candidateFix: string;
  severity: BugSeverity;
} {
  const combined = `${message}\n${stack}`.toLowerCase();
  if (/econnrefused|enotfound|fetch failed|could not reach|network/.test(combined)) {
    return {
      rootCause: 'Outbound network or upstream backend connectivity failure.',
      candidateFix: 'Verify upstream service health, add bounded timeout + exponential retry backoff, and surface degraded status without blocking core routes.',
      severity: 'high',
    };
  }
  if (/429|rate limit|quota|too many requests|resource_exhausted/.test(combined)) {
    return {
      rootCause: 'Upstream API rate limit or quota exhaustion.',
      candidateFix: 'Throttle queued jobs, enforce daily job quota checks, and add jittered Retry-After backoff before re-queuing.',
      severity: 'medium',
    };
  }
  if (/401|403|unauthorized|forbidden|jwt|permission denied|rls/.test(combined)) {
    return {
      rootCause: 'Authentication token, authorization policy, or database RLS denial.',
      candidateFix: 'Inspect expired token handling and owner RLS policy alignment in Supabase before modifying any access rules (requires owner approval).',
      severity: 'high',
    };
  }
  if (/timeout|aborted|etimedout/.test(combined)) {
    return {
      rootCause: 'Request or database operation exceeded configured timeout budget.',
      candidateFix: 'Profile slow query/upstream call, add missing database index or lower payload size, and keep AbortSignal timeouts bounded.',
      severity: 'medium',
    };
  }
  if (/pgrst|postgres|sql|relation .* does not exist|column .* does not exist/.test(combined)) {
    return {
      rootCause: 'Database schema mismatch or missing migration table/column.',
      candidateFix: 'Apply the additive idempotent SQL migration in Supabase SQL Editor and re-verify table readiness via backend status check.',
      severity: 'high',
    };
  }
  if (/syntaxerror|typeerror|referenceerror|cannot read propert/.test(combined)) {
    return {
      rootCause: 'Unhandled runtime exception or unexpected null/undefined data shape.',
      candidateFix: 'Add explicit runtime input validation and null-safe narrowing around the failing route/module, then add a regression unit test.',
      severity: 'high',
    };
  }
  return {
    rootCause: 'Unexpected backend runtime error captured for review.',
    candidateFix: 'Review the redacted stack trace, reproduce in an isolated test case, and propose a targeted fix for owner approval.',
    severity: 'medium',
  };
}

export type SafeFetchFn = (url: string) => Promise<{
  ok: boolean;
  status: number;
  contentType: string;
  body: string;
  finalUrl: string;
  error?: string;
}>;

async function defaultSafeFetchPublicSource(rawUrl: string): ReturnType<SafeFetchFn> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= 3; hop += 1) {
    const check = validateSourceUrl(currentUrl);
    if (!check.ok || !check.normalizedUrl) {
      return { ok: false, status: 0, contentType: '', body: '', finalUrl: currentUrl, error: check.reason || 'Blocked URL.' };
    }
    try {
      const res = await fetch(check.normalizedUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'NEXORA-Evolution-Engine/1.0 (official-docs-reader)',
          Accept: 'text/html,application/xhtml+xml,application/xml,text/plain,application/json;q=0.9',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          return { ok: false, status: res.status, contentType: '', body: '', finalUrl: currentUrl, error: 'Redirect missing location header.' };
        }
        currentUrl = new URL(location, check.normalizedUrl).toString();
        continue;
      }

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          contentType,
          body: '',
          finalUrl: check.normalizedUrl,
          error: `Source returned HTTP ${res.status}.`,
        };
      }

      const reader = res.body?.getReader();
      let text = '';
      if (reader) {
        const decoder = new TextDecoder();
        let bytesRead = 0;
        while (bytesRead < MAX_FETCH_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          bytesRead += value.byteLength;
          text += decoder.decode(value, { stream: true });
          if (bytesRead >= MAX_FETCH_BYTES) {
            await reader.cancel().catch(() => {});
            break;
          }
        }
        text += decoder.decode();
      } else {
        text = (await res.text()).slice(0, MAX_FETCH_BYTES);
      }

      return {
        ok: true,
        status: res.status,
        contentType,
        body: text.slice(0, MAX_FETCH_BYTES),
        finalUrl: check.normalizedUrl,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        contentType: '',
        body: '',
        finalUrl: currentUrl,
        error: err instanceof Error ? redactSecrets(err.message, 200) : 'Network fetch failed.',
      };
    }
  }
  return { ok: false, status: 0, contentType: '', body: '', finalUrl: currentUrl, error: 'Too many redirects.' };
}

export interface EvolutionEngineDeps {
  router: MultiBrainRouter;
  learningBrain: NexoraLearningBrainStore;
  adapters?: Record<ProviderId, ProviderAdapter>;
  storageDir?: string;
  fetchSource?: SafeFetchFn;
}

export class NexoraEvolutionEngine {
  private readonly storeDir: string;
  private readonly storeFile: string;
  private readonly router: MultiBrainRouter;
  private readonly learningBrain: NexoraLearningBrainStore;
  private readonly adapters: Record<ProviderId, ProviderAdapter>;
  private readonly fetchSource: SafeFetchFn;
  private state: EvolutionStateSnapshot;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private runningLock = false;
  private supabaseSync: SupabaseEvolutionSyncStatus = {
    configured: false,
    serviceKeyPresent: false,
    tablesReady: false,
    missingTables: [...REQUIRED_SUPABASE_TABLES],
    lastCheckedAt: null,
    lastError: null,
  };

  constructor(deps: EvolutionEngineDeps) {
    this.router = deps.router;
    this.learningBrain = deps.learningBrain;
    this.adapters = deps.adapters || DEFAULT_ADAPTERS;
    this.fetchSource = deps.fetchSource || defaultSafeFetchPublicSource;
    this.storeDir = path.resolve(deps.storageDir || path.join(process.cwd(), '.nexora-data', 'evolution'));
    this.storeFile = path.resolve(this.storeDir, 'evolution_state.json');
    if (!this.storeFile.startsWith(this.storeDir + path.sep)) {
      throw new Error('Invalid evolution store path.');
    }
    this.state = this.loadState();
    this.refreshDailyCounter();
  }

  private loadState(): EvolutionStateSnapshot {
    try {
      if (!fs.existsSync(this.storeFile)) return defaultState();
      const raw = fs.readFileSync(this.storeFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<EvolutionStateSnapshot>;
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        config: { ...base.config, ...(parsed.config || {}) },
        sources: Array.isArray(parsed.sources) && parsed.sources.length > 0 ? parsed.sources : base.sources,
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        updates: Array.isArray(parsed.updates) ? parsed.updates : [],
        bugs: Array.isArray(parsed.bugs) ? parsed.bugs : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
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
    const today = todayIsoDate();
    if (this.state.jobsRunDate !== today) {
      this.state.jobsRunDate = today;
      this.state.jobsRunToday = 0;
    }
  }

  private async syncRow(table: string, row: Record<string, unknown>, preferMerge = true): Promise<void> {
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
          Prefer: preferMerge ? 'resolution=merge-duplicates,return=minimal' : 'return=minimal',
        },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Never crash execution on transient remote sync error
    }
  }

  async probeSupabaseTables(force = false): Promise<SupabaseEvolutionSyncStatus> {
    const lastMs = this.supabaseSync.lastCheckedAt ? Date.parse(this.supabaseSync.lastCheckedAt) : 0;
    if (!force && lastMs > 0 && Date.now() - lastMs < 60_000) {
      return { ...this.supabaseSync };
    }

    const baseUrl = resolveSupabaseBaseUrl();
    const serviceKey = getSupabaseServiceKey();
    const configured = isSupabaseMemoryConfigured() || Boolean(baseUrl);
    const serviceKeyPresent = Boolean(serviceKey);

    if (!baseUrl || !serviceKeyPresent) {
      this.supabaseSync = {
        configured,
        serviceKeyPresent,
        tablesReady: false,
        missingTables: [...REQUIRED_SUPABASE_TABLES],
        lastCheckedAt: new Date().toISOString(),
        lastError: !baseUrl
          ? 'SUPABASE_URL is not configured in server environment.'
          : 'SUPABASE_SERVICE_ROLE_KEY is not configured in server environment; running with local backend vault until set.',
      };
      return { ...this.supabaseSync };
    }

    const missing: string[] = [];
    let lastErr: string | null = null;
    await Promise.all(
      REQUIRED_SUPABASE_TABLES.map(async (table) => {
        try {
          const res = await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}?select=*&limit=0`, {
            method: 'GET',
            headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) {
            missing.push(table);
            if (res.status !== 404) {
              lastErr = `${table}: HTTP ${res.status}`;
            }
          }
        } catch (err) {
          missing.push(table);
          lastErr = err instanceof Error ? redactSecrets(err.message, 160) : 'Connection error.';
        }
      }),
    );

    this.supabaseSync = {
      configured: true,
      serviceKeyPresent: true,
      tablesReady: missing.length === 0,
      missingTables: missing.sort(),
      lastCheckedAt: new Date().toISOString(),
      lastError: missing.length > 0 ? lastErr || 'Run 20261230_nexora_evolution_engine.sql in Supabase SQL Editor.' : null,
    };
    return { ...this.supabaseSync };
  }

  appendAudit(input: {
    actor: EvolutionAuditLogRecord['actor'];
    actorEmail?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome: EvolutionAuditLogRecord['outcome'];
    detail: string;
  }): EvolutionAuditLogRecord {
    const entry: EvolutionAuditLogRecord = {
      id: crypto.randomUUID(),
      actor: input.actor,
      actorEmail: input.actorEmail ? sanitizeText(input.actorEmail, 160) : null,
      action: sanitizeText(input.action, 80),
      resourceType: sanitizeText(input.resourceType, 60),
      resourceId: input.resourceId ? sanitizeText(input.resourceId, 100) : null,
      outcome: input.outcome,
      detail: redactSecrets(input.detail, 500),
      createdAt: new Date().toISOString(),
    };
    this.state.auditLogs.unshift(entry);
    if (this.state.auditLogs.length > MAX_AUDIT) {
      this.state.auditLogs = this.state.auditLogs.slice(0, MAX_AUDIT);
    }
    this.persist();
    void this.syncRow(
      'nexora_audit_logs',
      {
        id: entry.id,
        actor: entry.actor,
        actor_email: entry.actorEmail,
        action: entry.action,
        resource_type: entry.resourceType,
        resource_id: entry.resourceId,
        outcome: entry.outcome,
        detail: entry.detail,
        created_at: entry.createdAt,
      },
      false,
    );
    return entry;
  }

  // ---- Config Control ----

  getConfig(): EvolutionConfig {
    return { ...this.state.config };
  }

  updateConfig(
    patch: Partial<
      Pick<
        EvolutionConfig,
        | 'learningEnabled'
        | 'schedulerEnabled'
        | 'bugMonitoringEnabled'
        | 'radarEnabled'
        | 'dailyJobLimit'
        | 'intervalMinutes'
      >
    >,
    actorEmail?: string | null,
  ): EvolutionConfig {
    const next = { ...this.state.config };
    if (typeof patch.learningEnabled === 'boolean') next.learningEnabled = patch.learningEnabled;
    if (typeof patch.schedulerEnabled === 'boolean') next.schedulerEnabled = patch.schedulerEnabled;
    if (typeof patch.bugMonitoringEnabled === 'boolean') next.bugMonitoringEnabled = patch.bugMonitoringEnabled;
    if (typeof patch.radarEnabled === 'boolean') next.radarEnabled = patch.radarEnabled;
    if (typeof patch.dailyJobLimit === 'number' && Number.isFinite(patch.dailyJobLimit)) {
      next.dailyJobLimit = Math.max(1, Math.min(100, Math.round(patch.dailyJobLimit)));
    }
    if (typeof patch.intervalMinutes === 'number' && Number.isFinite(patch.intervalMinutes)) {
      next.intervalMinutes = Math.max(15, Math.min(1440, Math.round(patch.intervalMinutes)));
    }
    next.updatedBy = actorEmail || 'owner';
    next.updatedAt = new Date().toISOString();
    this.state.config = next;
    this.persist();

    this.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'config_updated',
      resourceType: 'nexora_evolution_config',
      resourceId: 'default',
      outcome: 'ok',
      detail: `learning=${next.learningEnabled}, scheduler=${next.schedulerEnabled}, bugMonitor=${next.bugMonitoringEnabled}, radar=${next.radarEnabled}, dailyLimit=${next.dailyJobLimit}, interval=${next.intervalMinutes}m`,
    });

    void this.syncRow('nexora_evolution_config', {
      id: 'default',
      learning_enabled: next.learningEnabled,
      scheduler_enabled: next.schedulerEnabled,
      bug_monitoring_enabled: next.bugMonitoringEnabled,
      radar_enabled: next.radarEnabled,
      daily_job_limit: next.dailyJobLimit,
      interval_minutes: next.intervalMinutes,
      updated_by: next.updatedBy,
      updated_at: next.updatedAt,
    });
    return { ...next };
  }

  // ---- Sources Registry ----

  listSources(): EvolutionSourceRecord[] {
    return [...this.state.sources];
  }

  addSource(
    input: {
      name: string;
      domain: EvolutionSourceDomain;
      url: string;
      sourceType?: EvolutionSourceRecord['sourceType'];
      scheduleHours?: number;
      enabled?: boolean;
    },
    actorEmail?: string | null,
  ): EvolutionSourceRecord {
    const name = sanitizeText(input.name, 140);
    if (!name) throw new Error('Source name is required.');
    const urlCheck = validateSourceUrl(input.url);
    if (!urlCheck.ok || !urlCheck.normalizedUrl) {
      throw new Error(urlCheck.reason || 'Invalid source URL.');
    }
    if (this.state.sources.some((s) => s.url.toLowerCase() === urlCheck.normalizedUrl!.toLowerCase())) {
      throw new Error('This source URL is already registered.');
    }
    const domain = EVOLUTION_SOURCE_DOMAINS.includes(input.domain) ? input.domain : 'tech_radar';
    const now = new Date().toISOString();
    const record: EvolutionSourceRecord = {
      id: crypto.randomUUID(),
      name,
      domain,
      url: urlCheck.normalizedUrl,
      sourceType: input.sourceType || 'owner_reference',
      scheduleHours: Math.max(1, Math.min(720, Math.round(Number(input.scheduleHours) || 24))),
      enabled: input.enabled !== false,
      lastCheckedAt: null,
      lastStatus: 'never_run',
      lastContentHash: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.sources.unshift(record);
    this.persist();
    this.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'source_added',
      resourceType: 'nexora_learning_sources',
      resourceId: record.id,
      outcome: 'ok',
      detail: `${record.name} (${record.domain}) — ${record.url}`,
    });
    return record;
  }

  updateSource(
    id: string,
    patch: Partial<Pick<EvolutionSourceRecord, 'enabled' | 'scheduleHours' | 'name'>>,
    actorEmail?: string | null,
  ): EvolutionSourceRecord | null {
    const found = this.state.sources.find((s) => s.id === id);
    if (!found) return null;
    if (typeof patch.enabled === 'boolean') found.enabled = patch.enabled;
    if (typeof patch.scheduleHours === 'number' && Number.isFinite(patch.scheduleHours)) {
      found.scheduleHours = Math.max(1, Math.min(720, Math.round(patch.scheduleHours)));
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      found.name = sanitizeText(patch.name, 140);
    }
    found.updatedAt = new Date().toISOString();
    this.persist();
    this.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'source_updated',
      resourceType: 'nexora_learning_sources',
      resourceId: found.id,
      outcome: 'ok',
      detail: `${found.name}: enabled=${found.enabled}, schedule=${found.scheduleHours}h`,
    });
    return { ...found };
  }

  deleteSource(id: string, actorEmail?: string | null): boolean {
    const target = this.state.sources.find((s) => s.id === id);
    if (!target) return false;
    this.state.sources = this.state.sources.filter((s) => s.id !== id);
    this.persist();
    this.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'source_deleted',
      resourceType: 'nexora_learning_sources',
      resourceId: id,
      outcome: 'ok',
      detail: `Removed source ${target.name}`,
    });
    return true;
  }

  // ---- Job Queue (Deduplication, Priority, Retry Backoff) ----

  enqueueJob(input: {
    jobType: EvolutionJobType;
    domain: EvolutionDomain;
    payload?: Record<string, unknown>;
    dedupeKey?: string;
    priority?: number;
    maxAttempts?: number;
    scheduledFor?: string;
    createdBy?: string;
  }): { job: EvolutionJobRecord; duplicate: boolean } {
    const payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
    const dedupeKey = sanitizeText(
      input.dedupeKey || `${input.jobType}:${input.domain}:${sha256Hex(JSON.stringify(payload)).slice(0, 16)}:${todayIsoDate()}`,
      180,
    );

    const existing = this.state.jobs.find(
      (j) =>
        j.dedupeKey === dedupeKey &&
        (j.status === 'queued' || j.status === 'running' || j.status === 'completed'),
    );
    if (existing) {
      return { job: existing, duplicate: true };
    }

    const now = new Date().toISOString();
    const job: EvolutionJobRecord = {
      id: crypto.randomUUID(),
      jobType: input.jobType,
      domain: input.domain,
      payload,
      dedupeKey,
      priority: Math.max(1, Math.min(5, Math.round(Number(input.priority) || 2))),
      status: 'queued',
      attemptCount: 0,
      maxAttempts: Math.max(1, Math.min(5, Math.round(Number(input.maxAttempts) || 3))),
      scheduledFor: input.scheduledFor || now,
      lockedAt: null,
      startedAt: null,
      finishedAt: null,
      lastError: null,
      resultSummary: null,
      createdBy: sanitizeText(input.createdBy, 80) || 'scheduler',
      createdAt: now,
      updatedAt: now,
    };

    this.state.jobs.unshift(job);
    if (this.state.jobs.length > MAX_JOBS) {
      this.state.jobs = this.state.jobs.slice(0, MAX_JOBS);
    }
    this.persist();
    void this.syncRow('nexora_background_jobs', {
      id: job.id,
      job_type: job.jobType,
      domain: job.domain,
      payload: job.payload,
      dedupe_key: job.dedupeKey,
      priority: job.priority,
      status: job.status,
      attempt_count: job.attemptCount,
      max_attempts: job.maxAttempts,
      scheduled_for: job.scheduledFor,
      created_by: job.createdBy,
      created_at: job.createdAt,
      updated_at: job.updatedAt,
    });
    return { job, duplicate: false };
  }

  private scheduleDueJobsFromSources(): number {
    let enqueued = 0;
    const now = Date.now();
    const allowLearning = this.state.config.learningEnabled;
    const allowRadar = this.state.config.radarEnabled;

    if (allowLearning || allowRadar) {
      for (const src of this.state.sources) {
        if (!src.enabled) continue;
        if (src.domain === 'tech_radar' && !allowRadar) continue;
        if (src.domain !== 'tech_radar' && !allowLearning) continue;
        const lastMs = src.lastCheckedAt ? Date.parse(src.lastCheckedAt) : 0;
        const dueMs = src.scheduleHours * 60 * 60 * 1000;
        if (lastMs > 0 && now - lastMs < dueMs) continue;
        const result = this.enqueueJob({
          jobType: mapSourceDomainToJobType(src.domain),
          domain: src.domain === 'security' ? 'coding' : src.domain,
          payload: { sourceId: src.id, url: src.url },
          dedupeKey: `source:${src.id}:${todayIsoDate()}`,
          priority: src.domain === 'tech_radar' || src.domain === 'ai_research' ? 2 : 3,
          createdBy: 'scheduler',
        });
        if (!result.duplicate) enqueued += 1;
      }
    }

    if (this.state.config.bugMonitoringEnabled) {
      const openBugs = this.state.bugs.filter((b) => b.status === 'open').length;
      if (openBugs > 0) {
        const res = this.enqueueJob({
          jobType: 'bug_scan',
          domain: 'bug_detection',
          payload: { reason: 'scheduled_open_bug_analysis' },
          dedupeKey: `bug_scan:${todayIsoDate()}`,
          priority: 1,
          createdBy: 'scheduler',
        });
        if (!res.duplicate) enqueued += 1;
      }
    }

    return enqueued;
  }

  // ---- Optional Server-Side AI Synthesis ----

  private async synthesizeExcerpt(source: EvolutionSourceRecord, title: string, excerpt: string): Promise<{
    summary: string;
    synthesizedBy: string | null;
  }> {
    const cleanExcerpt = redactSecrets(excerpt, 2400);
    const preferredOrder: ProviderId[] = ['gemini', 'openai', 'claude'];
    for (const providerId of preferredOrder) {
      const apiKey = this.router.state.getApiKey(providerId);
      const cfg = this.router.state.getConfig(providerId);
      const adapter = this.adapters[providerId];
      if (!apiKey || !cfg.enabled || !adapter) continue;
      let out = '';
      try {
        await adapter.streamChat(
          {
            apiKey,
            model: cfg.model,
            request: {
              systemInstruction:
                'You are the backend research distiller for NEXORA AI. Summarize only factual details present in the excerpt in 2-4 crisp bullet points (max 110 words). Do NOT invent facts, URLs, versions, or benchmarks.',
              responseStyle: 'concise',
              messages: [
                {
                  role: 'user',
                  content: `Source: ${source.name} (${source.domain})\nTitle: ${title}\nURL: ${source.url}\n\nExcerpt:\n${cleanExcerpt}`,
                },
              ],
            },
          },
          {
            onDelta: (chunk) => {
              out += chunk;
            },
          },
        );
        const final = out.trim();
        if (final.length >= 20) {
          return { summary: final.slice(0, 1400), synthesizedBy: providerId };
        }
      } catch {
        // Gracefully try next configured provider or fall back to raw excerpt
      }
    }
    return {
      summary: cleanExcerpt.slice(0, 600) || `Fetched ${title} from ${source.url}.`,
      synthesizedBy: null,
    };
  }

  // ---- Job Execution ----

  async runNextJob(actor: 'owner' | 'scheduler' | 'edge_worker' = 'scheduler'): Promise<{
    ran: boolean;
    reason: string;
    job?: EvolutionJobRecord;
    history?: EvolutionHistoryRecord;
  }> {
    if (this.runningLock) {
      return { ran: false, reason: 'Another background job is currently executing.' };
    }
    this.refreshDailyCounter();
    if (this.state.jobsRunToday >= this.state.config.dailyJobLimit) {
      return {
        ran: false,
        reason: `Daily job limit reached (${this.state.jobsRunToday}/${this.state.config.dailyJobLimit}).`,
      };
    }

    const nowMs = Date.now();
    const job = this.state.jobs
      .filter((j) => j.status === 'queued' && Date.parse(j.scheduledFor) <= nowMs)
      .sort((a, b) => a.priority - b.priority || Date.parse(a.createdAt) - Date.parse(b.createdAt))[0];

    if (!job) {
      return { ran: false, reason: 'No due queued background jobs.' };
    }

    this.runningLock = true;
    const t0 = Date.now();
    const startedIso = new Date().toISOString();
    job.status = 'running';
    job.attemptCount += 1;
    job.lockedAt = startedIso;
    job.startedAt = startedIso;
    job.updatedAt = startedIso;
    this.persist();

    try {
      let summary = '';
      let historyStatus: EvolutionHistoryRecord['status'] = 'completed';
      let sourceUrl: string | null = null;
      let confidenceScore = 0.5;
      let verificationStatus: EvolutionHistoryRecord['verificationStatus'] = 'partially_verified';

      if (job.jobType === 'bug_scan') {
        const res = this.runBugScanAndProposals();
        summary = res.summary;
        confidenceScore = 0.72;
        verificationStatus = 'verified';
      } else if (job.jobType === 'self_improvement') {
        const created = this.learningBrain.analyzeAndGenerateProposals('system');
        summary = `Self-improvement scan finished: ${created.length} new proposal(s) queued for owner approval.`;
        confidenceScore = 0.75;
        verificationStatus = 'verified';
      } else {
        const srcId = typeof job.payload.sourceId === 'string' ? job.payload.sourceId : null;
        const src = srcId
          ? this.state.sources.find((s) => s.id === srcId)
          : this.state.sources.find((s) => s.enabled && s.domain === job.domain);

        if (!src) {
          summary = 'No matching enabled trusted source found.';
          historyStatus = 'skipped';
        } else {
          sourceUrl = src.url;
          const urlValidation = validateSourceUrl(src.url);
          if (!urlValidation.ok) {
            src.lastCheckedAt = new Date().toISOString();
            src.lastStatus = 'blocked';
            src.lastError = urlValidation.reason || 'Blocked URL.';
            src.updatedAt = src.lastCheckedAt;
            throw new Error(`SSRF guard blocked source URL: ${src.lastError}`);
          }

          const fetched = await this.fetchSource(src.url);
          src.lastCheckedAt = new Date().toISOString();
          src.updatedAt = src.lastCheckedAt;

          if (!fetched.ok) {
            src.lastStatus = 'failed';
            src.lastError = fetched.error || `HTTP ${fetched.status}`;
            throw new Error(src.lastError);
          }

          const title = extractHtmlTitle(fetched.body) || src.name;
          const plainText = stripHtmlToText(fetched.body, 3600);
          const contentHash = sha256Hex(`${title}::${plainText.slice(0, 2000)}`);

          if (src.lastContentHash === contentHash) {
            src.lastStatus = 'unchanged';
            src.lastError = null;
            summary = `No changes detected at ${src.name}.`;
            historyStatus = 'unchanged';
            confidenceScore = 0.85;
            verificationStatus = 'verified';
          } else {
            src.lastStatus = 'ok';
            src.lastError = null;
            src.lastContentHash = contentHash;

            const distilled = await this.synthesizeExcerpt(src, title, plainText);
            summary = distilled.summary;
            confidenceScore = distilled.synthesizedBy ? 0.68 : 0.42;
            verificationStatus = distilled.synthesizedBy ? 'partially_verified' : 'uncertain';

            const updateRecord: EvolutionAiUpdateRecord = {
              id: crypto.randomUUID(),
              domain: src.domain,
              providerName: src.name,
              title: sanitizeText(title, 200),
              summary: sanitizeText(summary, 1400),
              sourceUrl: fetched.finalUrl,
              contentHash,
              verificationStatus,
              confidenceScore,
              publishedAt: null,
              discoveredAt: new Date().toISOString(),
            };
            if (!this.state.updates.some((u) => u.contentHash === contentHash)) {
              this.state.updates.unshift(updateRecord);
              if (this.state.updates.length > MAX_UPDATES) {
                this.state.updates = this.state.updates.slice(0, MAX_UPDATES);
              }
              void this.syncRow('nexora_ai_updates', {
                id: updateRecord.id,
                domain: updateRecord.domain,
                provider_name: updateRecord.providerName,
                title: updateRecord.title,
                summary: updateRecord.summary,
                source_url: updateRecord.sourceUrl,
                content_hash: updateRecord.contentHash,
                verification_status: updateRecord.verificationStatus,
                confidence_score: updateRecord.confidenceScore,
                discovered_at: updateRecord.discoveredAt,
              });
            }

            try {
              this.learningBrain.saveKnowledgeEntry({
                title: `${src.name}: ${title}`.slice(0, 180),
                content: summary,
                category: mapSourceDomainToKnowledgeCategory(src.domain),
                knowledgeKind: 'verified_technical',
                verificationStatus,
                confidenceScore,
                providersConsulted: distilled.synthesizedBy ? [distilled.synthesizedBy as ProviderId] : [],
                sources: [
                  {
                    sourceTitle: src.name,
                    sourceUrl: fetched.finalUrl,
                    providerId: 'web_search',
                    sourceType: 'documentation',
                  },
                ],
                tags: [src.domain, 'evolution-engine'],
              });
            } catch {
              // Non-fatal if Learning Brain dedupe/validation skips
            }
          }
        }
      }

      const finishedIso = new Date().toISOString();
      const durationMs = Math.max(0, Date.now() - t0);
      job.status = historyStatus === 'skipped' ? 'skipped' : 'completed';
      job.lockedAt = null;
      job.finishedAt = finishedIso;
      job.lastError = null;
      job.resultSummary = summary.slice(0, 600);
      job.updatedAt = finishedIso;

      this.state.jobsRunToday += 1;
      if (job.status === 'completed') {
        this.state.lastSuccessfulRunAt = finishedIso;
      }

      const historyEntry: EvolutionHistoryRecord = {
        id: crypto.randomUUID(),
        jobId: job.id,
        sessionId: null,
        domain: job.domain,
        title: `${DOMAIN_LABELS[job.domain]} — ${job.jobType}`,
        summary: summary.slice(0, 1000),
        sourceUrl,
        verificationStatus,
        confidenceScore,
        status: historyStatus,
        durationMs,
        createdAt: finishedIso,
      };
      this.state.history.unshift(historyEntry);
      if (this.state.history.length > MAX_HISTORY) {
        this.state.history = this.state.history.slice(0, MAX_HISTORY);
      }

      this.persist();
      this.appendAudit({
        actor,
        action: `job_${job.status}`,
        resourceType: 'nexora_background_jobs',
        resourceId: job.id,
        outcome: 'ok',
        detail: `${job.jobType} (${job.domain}): ${summary.slice(0, 260)}`,
      });
      void this.syncRow('nexora_background_jobs', {
        id: job.id,
        job_type: job.jobType,
        domain: job.domain,
        payload: job.payload,
        dedupe_key: job.dedupeKey,
        priority: job.priority,
        status: job.status,
        attempt_count: job.attemptCount,
        max_attempts: job.maxAttempts,
        scheduled_for: job.scheduledFor,
        started_at: job.startedAt,
        finished_at: job.finishedAt,
        last_error: null,
        result_summary: job.resultSummary,
        created_by: job.createdBy,
        created_at: job.createdAt,
        updated_at: job.updatedAt,
      });
      void this.syncRow(
        'nexora_learning_history',
        {
          id: historyEntry.id,
          job_id: historyEntry.jobId,
          domain: historyEntry.domain,
          title: historyEntry.title,
          summary: historyEntry.summary,
          source_url: historyEntry.sourceUrl,
          verification_status: historyEntry.verificationStatus,
          confidence_score: historyEntry.confidenceScore,
          status: historyEntry.status,
          duration_ms: historyEntry.durationMs,
          created_at: historyEntry.createdAt,
        },
        false,
      );

      return { ran: true, reason: summary, job: { ...job }, history: historyEntry };
    } catch (err) {
      const finishedIso = new Date().toISOString();
      const errMsg = redactSecrets(err instanceof Error ? err.message : 'Job execution failed.', 300);
      job.lastError = errMsg;
      job.lockedAt = null;
      job.updatedAt = finishedIso;

      if (job.attemptCount < job.maxAttempts) {
        const backoffMinutes = Math.min(60, Math.pow(2, job.attemptCount) * 5);
        job.status = 'queued';
        job.scheduledFor = new Date(Date.now() + backoffMinutes * 60 * 1000).toISOString();
      } else {
        job.status = 'failed';
        job.finishedAt = finishedIso;
      }

      this.state.jobsRunToday += 1;
      const historyEntry: EvolutionHistoryRecord = {
        id: crypto.randomUUID(),
        jobId: job.id,
        sessionId: null,
        domain: job.domain,
        title: `${DOMAIN_LABELS[job.domain]} — ${job.jobType}`,
        summary: `Failed (attempt ${job.attemptCount}/${job.maxAttempts}): ${errMsg}`,
        sourceUrl: null,
        verificationStatus: 'uncertain',
        confidenceScore: 0,
        status: 'failed',
        durationMs: Math.max(0, Date.now() - t0),
        createdAt: finishedIso,
      };
      this.state.history.unshift(historyEntry);
      if (this.state.history.length > MAX_HISTORY) {
        this.state.history = this.state.history.slice(0, MAX_HISTORY);
      }

      this.persist();
      this.appendAudit({
        actor,
        action: job.status === 'failed' ? 'job_failed' : 'job_retry_scheduled',
        resourceType: 'nexora_background_jobs',
        resourceId: job.id,
        outcome: 'failed',
        detail: `${job.jobType}: ${errMsg}`,
      });
      return { ran: false, reason: errMsg, job: { ...job }, history: historyEntry };
    } finally {
      this.runningLock = false;
    }
  }

  // ---- Bug Detection & Isolated Static Staging ----

  reportBackendError(input: {
    source?: string;
    routeOrModule?: string;
    message: string;
    stack?: string;
    severity?: BugSeverity;
  }): EvolutionBugReportRecord | null {
    if (!this.state.config.bugMonitoringEnabled) return null;
    const message = redactSecrets(input.message || 'Unknown backend error', 300);
    if (!message) return null;
    const routeOrModule = redactSecrets(input.routeOrModule || 'server', 120);
    const source = sanitizeText(input.source || 'backend_runtime', 60);
    const stack = redactSecrets(input.stack || '', 1800);
    const fingerprint = sha256Hex(`${source}::${routeOrModule}::${message.toLowerCase().replace(/\d+/g, '#')}`);
    const now = new Date().toISOString();

    const existing = this.state.bugs.find((b) => b.fingerprint === fingerprint);
    if (existing) {
      existing.occurrenceCount += 1;
      existing.lastSeenAt = now;
      if (stack && !existing.redactedStackTrace) existing.redactedStackTrace = stack;
      this.persist();
      return { ...existing };
    }

    const analysis = classifyBugRootCause(message, stack);
    const staging = runStaticStagingCheck(analysis.candidateFix);

    const record: EvolutionBugReportRecord = {
      id: crypto.randomUUID(),
      fingerprint,
      source,
      severity: input.severity || analysis.severity,
      title: message.slice(0, 140),
      routeOrModule,
      rootCause: analysis.rootCause,
      redactedStackTrace: stack,
      candidateFix: analysis.candidateFix,
      stagingTestStatus: staging.status,
      stagingTestSummary: staging.summary,
      status: 'open',
      proposalId: null,
      occurrenceCount: 1,
      firstSeenAt: now,
      lastSeenAt: now,
    };

    this.state.bugs.unshift(record);
    if (this.state.bugs.length > MAX_BUGS) {
      this.state.bugs = this.state.bugs.slice(0, MAX_BUGS);
    }
    this.persist();
    void this.syncRow('nexora_bug_reports', {
      id: record.id,
      fingerprint: record.fingerprint,
      source: record.source,
      severity: record.severity,
      title: record.title,
      route_or_module: record.routeOrModule,
      root_cause: record.rootCause,
      redacted_stack_trace: record.redactedStackTrace,
      candidate_fix: record.candidateFix,
      staging_test_status: record.stagingTestStatus,
      staging_test_summary: record.stagingTestSummary,
      status: record.status,
      occurrence_count: record.occurrenceCount,
      first_seen_at: record.firstSeenAt,
      last_seen_at: record.lastSeenAt,
    });
    return { ...record };
  }

  runBugScanAndProposals(): { summary: string; openBugs: number; proposalsCreated: number } {
    const open = this.state.bugs.filter((b) => b.status === 'open');
    let stagingChecked = 0;
    for (const bug of open) {
      if (bug.stagingTestStatus === 'pending') {
        const res = runStaticStagingCheck(bug.candidateFix);
        bug.stagingTestStatus = res.status;
        bug.stagingTestSummary = res.summary;
        stagingChecked += 1;
      }
    }
    const createdProposals = this.learningBrain.analyzeAndGenerateProposals('system');
    this.persist();
    return {
      summary: `Bug scan complete: ${open.length} open bug report(s), ${stagingChecked} static staging check(s) run, ${createdProposals.length} improvement proposal(s) queued for owner approval.`,
      openBugs: open.length,
      proposalsCreated: createdProposals.length,
    };
  }

  updateBugStatus(id: string, status: BugReportStatus, actorEmail?: string | null): EvolutionBugReportRecord | null {
    const found = this.state.bugs.find((b) => b.id === id);
    if (!found) return null;
    found.status = status;
    this.persist();
    this.appendAudit({
      actor: 'owner',
      actorEmail,
      action: 'bug_status_updated',
      resourceType: 'nexora_bug_reports',
      resourceId: id,
      outcome: 'ok',
      detail: `${found.title} -> ${status}`,
    });
    return { ...found };
  }

  // ---- Scheduler Tick (Backend Only — Runs Without Any Browser) ----

  async tick(actor: 'scheduler' | 'edge_worker' = 'scheduler'): Promise<{
    enqueued: number;
    executed: boolean;
    reason: string;
    jobId?: string;
  }> {
    if (!this.state.config.schedulerEnabled && !this.state.config.learningEnabled && !this.state.config.radarEnabled) {
      return { enqueued: 0, executed: false, reason: 'Autonomous scheduler is paused by owner.' };
    }
    const enqueued = this.scheduleDueJobsFromSources();
    const runResult = await this.runNextJob(actor);
    return {
      enqueued,
      executed: runResult.ran,
      reason: runResult.reason,
      jobId: runResult.job?.id,
    };
  }

  startScheduler(checkIntervalMs = 5 * 60 * 1000): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      if (!this.state.config.schedulerEnabled) return;
      const lastMs = this.state.lastSuccessfulRunAt ? Date.parse(this.state.lastSuccessfulRunAt) : 0;
      const intervalMs = this.state.config.intervalMinutes * 60 * 1000;
      if (lastMs > 0 && Date.now() - lastMs < intervalMs) return;
      void this.tick('scheduler').catch(() => {});
    }, checkIntervalMs);
    this.schedulerTimer.unref?.();
  }

  // ---- Read-Only Status & Owner Overview ----

  getPublicStatus(): EvolutionStatusSummary {
    this.refreshDailyCounter();
    const queuedJobs = this.state.jobs.filter((j) => j.status === 'queued').length;
    const completedJobs = this.state.jobs.filter((j) => j.status === 'completed').length;
    const failedJobs = this.state.jobs.filter((j) => j.status === 'failed').length;
    const openBugs = this.state.bugs.filter((b) => b.status === 'open').length;
    const pendingProposals = this.learningBrain.getProposals().filter((p) => p.status === 'pending').length;
    const totalSourcesEnabled = this.state.sources.filter((s) => s.enabled).length;

    const health: EvolutionStatusSummary['health'] =
      !this.state.config.schedulerEnabled && !this.state.config.learningEnabled && !this.state.config.radarEnabled
        ? 'paused'
        : failedJobs > completedJobs || this.state.bugs.some((b) => b.status === 'open' && b.severity === 'critical')
          ? 'degraded'
          : 'healthy';

    const domains = EVOLUTION_DOMAINS.map((domain) => {
      const enabled =
        domain === 'bug_detection'
          ? this.state.config.bugMonitoringEnabled
          : domain === 'tech_radar'
            ? this.state.config.radarEnabled
            : this.state.config.learningEnabled;
      const sourcesCount = this.state.sources.filter((s) => s.domain === domain && s.enabled).length;
      const updatesCount = this.state.updates.filter((u) => u.domain === domain).length;
      const lastRunAt =
        this.state.history.find((h) => h.domain === domain)?.createdAt || null;
      return {
        domain,
        label: DOMAIN_LABELS[domain],
        enabled,
        sourcesCount,
        updatesCount,
        lastRunAt,
      };
    });

    return {
      executionMode: 'backend_only',
      config: {
        learningEnabled: this.state.config.learningEnabled,
        schedulerEnabled: this.state.config.schedulerEnabled,
        bugMonitoringEnabled: this.state.config.bugMonitoringEnabled,
        radarEnabled: this.state.config.radarEnabled,
        dailyJobLimit: this.state.config.dailyJobLimit,
        intervalMinutes: this.state.config.intervalMinutes,
      },
      schedulerTimerActive: Boolean(this.schedulerTimer && this.state.config.schedulerEnabled),
      jobsRunToday: this.state.jobsRunToday,
      queuedJobs,
      completedJobs,
      failedJobs,
      totalUpdates: this.state.updates.length,
      openBugs,
      pendingProposals,
      totalSourcesEnabled,
      lastSuccessfulRunAt: this.state.lastSuccessfulRunAt,
      supabaseSync: { ...this.supabaseSync },
      domains,
      health,
      cronSecretConfigured: Boolean((process.env.EVOLUTION_CRON_SECRET || '').trim()),
    };
  }

  listJobs(): EvolutionJobRecord[] {
    return [...this.state.jobs];
  }

  listHistory(): EvolutionHistoryRecord[] {
    return [...this.state.history];
  }

  listUpdates(): EvolutionAiUpdateRecord[] {
    return [...this.state.updates];
  }

  listBugs(): EvolutionBugReportRecord[] {
    return [...this.state.bugs];
  }

  listAuditLogs(): EvolutionAuditLogRecord[] {
    return [...this.state.auditLogs];
  }
}
