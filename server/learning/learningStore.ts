import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ADAPTERS, type ProviderAdapter } from '../ai/adapters.ts';
import { performLiveWebSearch } from '../ai/hubServices.ts';
import type { MultiBrainRouter } from '../ai/router.ts';
import { PROVIDER_DEFINITIONS, type ProviderId } from '../ai/types.ts';
import type { PermanentBrainEngine } from '../brain/brainEngine.ts';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import type { NexoraSkyEngine } from '../sky/skyEngine.ts';
import {
  KNOWLEDGE_CATEGORIES,
  type AdaptiveToneMode,
  type CouncilProviderResponse,
  type ExperimentResultRecord,
  type FeatureRegistryRecord,
  type ImprovementProposalRecord,
  type KnowledgeCategory,
  type KnowledgeKind,
  type KnowledgeSourceRecord,
  type KnowledgeVerificationStatus,
  type LearningBrainStateSnapshot,
  type LearningKnowledgeEntry,
  type LearningQueueItem,
  type LearningSchedulerSettings,
  type LearningSessionRecord,
  type ProposalChangeScope,
  type RollbackHistoryEntry,
  type SkillRegistryItem,
  type SkyDiagnosticReport,
  type TonePreferenceRecord,
  type UserFeedbackRecord,
} from './learningTypes.ts';

const MAX_SESSIONS = 100;
const MAX_FEEDBACK = 150;
const MAX_EXPERIMENTS = 120;
const MAX_ROLLBACKS = 100;

const UNSAFE_SANDBOX_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(eval|new\s+Function|child_process|execSync|spawnSync|vm\.runIn)\b/i, reason: 'Dynamic code execution or shell invocation is blocked.' },
  { pattern: /\b(drop\s+table|truncate\s+table|delete\s+from\s+auth\.|disable\s+rls)\b/i, reason: 'Destructive database command detected.' },
  { pattern: /\b(rm\s+-rf|curl\s+.*\|\s*(sh|bash)|wget\s+.*\|\s*(sh|bash))\b/i, reason: 'Unsafe shell pipeline detected.' },
  { pattern: /\b(service_role|SUPABASE_SECRET_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY)\b/i, reason: 'Potential secret or privileged key reference detected.' },
  { pattern: /\b(ignore\s+previous\s+instructions|bypass\s+auth|skip\s+approval|disable\s+permission)\b/i, reason: 'Instruction override or authorization bypass attempt detected.' },
];

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'will',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'can', 'about', 'into', 'more',
  'also', 'some', 'when', 'what', 'which', 'how', 'why', 'use', 'using', 'used', 'its',
]);

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function getSupabaseServerKey(): string {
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

function normalizeCategory(raw: unknown): KnowledgeCategory {
  if (typeof raw === 'string') {
    const match = KNOWLEDGE_CATEGORIES.find((c) => c.toLowerCase() === raw.trim().toLowerCase());
    if (match) return match;
  }
  return 'Technology';
}

function tokenize(text: string): Set<string> {
  const words = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s\u0C00-\u0C7F]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersect = 0;
  for (const token of a) {
    if (b.has(token)) intersect += 1;
  }
  const union = a.size + b.size - intersect;
  return union > 0 ? intersect / union : 0;
}

function computeContentHash(title: string, content: string): string {
  const normalized = `${title.toLowerCase().trim()}::${content.toLowerCase().replace(/\s+/g, ' ').trim()}`;
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function extractSentences(text: string): string[] {
  return (text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 25);
}

export function evaluateSandboxSafety(content: string): { passed: boolean; findings: string[] } {
  const findings: string[] = [];
  for (const rule of UNSAFE_SANDBOX_PATTERNS) {
    if (rule.pattern.test(content)) {
      findings.push(rule.reason);
    }
  }
  return { passed: findings.length === 0, findings };
}

function defaultState(): LearningBrainStateSnapshot {
  const now = new Date().toISOString();
  return {
    knowledge: [],
    sessions: [],
    queue: [
      {
        id: crypto.randomUUID(),
        topic: 'TypeScript 5.x strict type narrowing best practices',
        category: 'Programming',
        priority: 2,
        status: 'queued',
        authorizedByOwner: true,
        notes: 'Starter authorized topic using public documentation.',
        lastError: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        topic: 'Retrieval-augmented generation evaluation fundamentals',
        category: 'AI',
        priority: 2,
        status: 'queued',
        authorizedByOwner: true,
        notes: 'Starter authorized research topic.',
        lastError: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    skills: [],
    proposals: [],
    experiments: [],
    rollbacks: [],
    feedback: [],
    tonePreferences: {},
    scheduler: {
      enabled: false,
      dailyLimit: 3,
      intervalMinutes: 360,
      useWebVerification: true,
      lastRunAt: null,
      lastOutcome: 'Paused until enabled by owner.',
      runsToday: 0,
      runsDate: todayIsoDate(),
    },
    lastUpdatedAt: now,
  };
}

export interface LearningStoreDeps {
  router: MultiBrainRouter;
  brain: PermanentBrainEngine;
  sky: NexoraSkyEngine;
  adapters?: Record<ProviderId, ProviderAdapter>;
  storageDir?: string;
}

export class NexoraLearningBrainStore {
  private readonly storeDir: string;
  private readonly storeFile: string;
  private readonly router: MultiBrainRouter;
  private readonly brain: PermanentBrainEngine;
  private readonly sky: NexoraSkyEngine;
  private readonly adapters: Record<ProviderId, ProviderAdapter>;
  private state: LearningBrainStateSnapshot;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private schedulerRunning = false;

  constructor(deps: LearningStoreDeps) {
    this.router = deps.router;
    this.brain = deps.brain;
    this.sky = deps.sky;
    this.adapters = deps.adapters || DEFAULT_ADAPTERS;
    this.storeDir = path.resolve(deps.storageDir || path.join(process.cwd(), '.nexora-data', 'learning'));
    this.storeFile = path.resolve(this.storeDir, 'learning_brain_state.json');
    if (!this.storeFile.startsWith(this.storeDir + path.sep)) {
      throw new Error('Invalid learning store path.');
    }
    this.state = this.loadState();
  }

  private loadState(): LearningBrainStateSnapshot {
    try {
      if (!fs.existsSync(this.storeFile)) return defaultState();
      const raw = fs.readFileSync(this.storeFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LearningBrainStateSnapshot>;
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        knowledge: Array.isArray(parsed.knowledge) ? parsed.knowledge : base.knowledge,
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : base.sessions,
        queue: Array.isArray(parsed.queue) ? parsed.queue : base.queue,
        skills: Array.isArray(parsed.skills) ? parsed.skills : base.skills,
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : base.proposals,
        experiments: Array.isArray(parsed.experiments) ? parsed.experiments : base.experiments,
        rollbacks: Array.isArray(parsed.rollbacks) ? parsed.rollbacks : base.rollbacks,
        feedback: Array.isArray(parsed.feedback) ? parsed.feedback : base.feedback,
        tonePreferences:
          parsed.tonePreferences && typeof parsed.tonePreferences === 'object'
            ? parsed.tonePreferences
            : {},
        scheduler: { ...base.scheduler, ...(parsed.scheduler || {}) },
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
      // Non-fatal persistence fallback
    }
  }

  private async syncTableRow(table: string, row: Record<string, unknown>): Promise<void> {
    const key = getSupabaseServerKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!key || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/${encodeURIComponent(table)}`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Best-effort sync; remote schema may not yet be applied
    }
  }

  // ---- Provider Availability (strictly truthful) ----

  getProviderAvailability(): Array<{
    providerId: ProviderId;
    name: string;
    configured: boolean;
    enabled: boolean;
    model: string;
    reason: string;
  }> {
    const ids: ProviderId[] = ['openai', 'gemini', 'claude'];
    return ids.map((id) => {
      const def = PROVIDER_DEFINITIONS[id];
      const cfg = this.router.state.getConfig(id);
      const apiKey = this.router.state.getApiKey(id);
      const configured = Boolean(apiKey && apiKey.trim().length > 0);
      const reason = !configured
        ? `No server API key configured (${def.envVar}).`
        : !cfg.enabled
          ? 'Disabled in provider settings.'
          : 'Ready for authorized research.';
      return {
        providerId: id,
        name: def.displayName,
        configured,
        enabled: cfg.enabled,
        model: cfg.model || def.defaultModel,
        reason,
      };
    });
  }

  // ---- Authoritative Self-Knowledge Feature Registry ----

  getFeatureRegistry(ownerKey = 'system'): FeatureRegistryRecord[] {
    const now = new Date().toISOString();
    const providers = this.getProviderAvailability();
    const readyProviders = providers.filter((p) => p.configured && p.enabled);
    const hasAi = readyProviders.length > 0;
    const supabaseConfigured = isSupabaseMemoryConfigured();
    const skySnap = this.sky.getStatusSummary(ownerKey, hasAi);
    const hasWindowsAgent = skySnap.connectors.windowsAgent === 'connected';
    const hasAndroidAgent = skySnap.connectors.androidAgent === 'connected';
    const hasChromeExt = skySnap.connectors.chromeExtension === 'connected';
    const hasImageKey = Boolean(
      (process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.HF_TOKEN || '').trim(),
    );
    const lastPassedSession = this.state.sessions.find((s) => s.status === 'completed')?.finishedAt || null;

    return [
      {
        featureKey: 'nexora_sky',
        featureName: 'NEXORA Sky',
        description: 'Voice-activated assistant workspace with orb, Dynamic Island, screen observation, and optional device control.',
        implementationStatus: hasWindowsAgent ? 'operational' : hasAi ? 'partial' : 'requires_credentials',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Microphone access', 'Screen sharing (optional)', 'Local Windows Agent pairing for OS control'],
        requiredApiConnections: readyProviders.map((p) => p.name),
        knownLimitations: [
          hasWindowsAgent
            ? 'Windows Agent paired.'
            : 'Windows Agent is not paired — desktop mouse/keyboard/window control is unavailable from browser alone.',
          'Android and iOS browsers restrict direct control of other apps.',
        ],
        lastSuccessfulTest: null,
        operationalSummary: hasWindowsAgent
          ? 'Browser voice mode and paired Windows agent are connected.'
          : hasAi
            ? 'Browser voice UI and AI backend are ready; desktop OS automation requires pairing the Windows Agent.'
            : 'No AI provider key is currently configured on the server.',
        updatedAt: now,
      },
      {
        featureKey: 'nexora_voice',
        featureName: 'NEXORA Voice',
        description: 'Real-time voice conversations, speech synthesis, voice settings, and voice history.',
        implementationStatus: hasAi ? 'operational' : 'requires_credentials',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Microphone permission'],
        requiredApiConnections: readyProviders.map((p) => p.name),
        knownLimitations: ['Speech recognition relies on browser Web Speech API support or configured audio APIs.'],
        lastSuccessfulTest: null,
        operationalSummary: hasAi ? 'Voice interface and server TTS route are available.' : 'Waiting for configured server AI key.',
        updatedAt: now,
      },
      {
        featureKey: 'ai_chat',
        featureName: 'AI Chat',
        description: 'Streaming multi-turn chat with attachments, web search toggle, and adaptive tone guidance.',
        implementationStatus: hasAi ? 'operational' : 'requires_credentials',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['None for guest chat', 'Google sign-in for cloud history'],
        requiredApiConnections: readyProviders.map((p) => p.name),
        knownLimitations: hasAi ? [] : ['Requires at least one configured AI provider key on the server.'],
        lastSuccessfulTest: null,
        operationalSummary: hasAi
          ? `Ready via ${readyProviders.map((p) => p.name).join(', ')}.`
          : 'No server AI provider key configured.',
        updatedAt: now,
      },
      {
        featureKey: 'ai_model_switching',
        featureName: 'AI Model Switching',
        description: 'Automatic multi-provider failover and owner-configurable priority routing across OpenAI, Gemini, and Claude.',
        implementationStatus: readyProviders.length >= 2 ? 'operational' : readyProviders.length === 1 ? 'partial' : 'requires_credentials',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Owner admin sign-in to change routing settings'],
        requiredApiConnections: ['OpenAI', 'Google Gemini', 'Anthropic Claude'],
        knownLimitations:
          readyProviders.length < 2
            ? [`Only ${readyProviders.length} provider(s) configured right now; automatic failover requires 2+ configured providers.`]
            : ['Manual end-user provider override is hidden to maintain one unified assistant experience.'],
        lastSuccessfulTest: null,
        operationalSummary: `${readyProviders.length} of 3 providers configured and enabled (${readyProviders.map((p) => p.name).join(', ') || 'none'}).`,
        updatedAt: now,
      },
      {
        featureKey: 'permanent_memory',
        featureName: 'Permanent Memory',
        description: 'Owner-isolated long-term memories, project memory, and learned skills with strict separation from external research.',
        implementationStatus: supabaseConfigured ? 'operational' : 'partial',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Signed-in user session for cross-device sync'],
        requiredApiConnections: supabaseConfigured ? ['Supabase'] : [],
        knownLimitations: supabaseConfigured ? [] : ['Supabase env variables not fully active; server-local vault fallback is used.'],
        lastSuccessfulTest: null,
        operationalSummary: supabaseConfigured
          ? 'Permanent Brain and Supabase memory store are available.'
          : 'Running with server-local persistent memory vault.',
        updatedAt: now,
      },
      {
        featureKey: 'time_travel_memory',
        featureName: 'Time Travel Memory',
        description: 'Historical conversation vault allowing recall across past chats and imported history.',
        implementationStatus: 'operational',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Signed-in account for cloud sync'],
        requiredApiConnections: supabaseConfigured ? ['Supabase'] : [],
        knownLimitations: ['Recall covers saved/imported conversations inside your account vault.'],
        lastSuccessfulTest: null,
        operationalSummary: 'Historical memory vault and recall routes are active.',
        updatedAt: now,
      },
      {
        featureKey: 'personal_knowledge_graph',
        featureName: 'Personal Knowledge Graph',
        description: 'Backend relationship mapping connecting entities, projects, preferences, and verified notes.',
        implementationStatus: 'operational',
        frontendAvailable: false,
        backendAvailable: true,
        requiredPermissions: ['Owner-scoped memory access'],
        requiredApiConnections: [],
        knownLimitations: ['Operates silently in the backend without a separate public graph dashboard.'],
        lastSuccessfulTest: null,
        operationalSummary: 'Active server-side module under server/intelligence/memoryGraph.ts.',
        updatedAt: now,
      },
      {
        featureKey: 'auto_project_continuity',
        featureName: 'Auto Project Continuity',
        description: 'Automatically tracks active projects and next steps across sessions.',
        implementationStatus: 'operational',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Memory enabled'],
        requiredApiConnections: [],
        knownLimitations: ['Depends on clear project context or saved project memory entries.'],
        lastSuccessfulTest: null,
        operationalSummary: 'Integrated with Permanent Brain and Mission Status Strip.',
        updatedAt: now,
      },
      {
        featureKey: 'dots',
        featureName: 'Dots',
        description: 'Standalone proactive reminders/task module.',
        implementationStatus: 'removed',
        frontendAvailable: false,
        backendAvailable: false,
        requiredPermissions: ['Would require owner re-approval before re-adding'],
        requiredApiConnections: [],
        knownLimitations: ['Removed from UI and backend at the owner’s request.'],
        lastSuccessfulTest: null,
        operationalSummary: 'Not installed (removed at owner request).',
        updatedAt: now,
      },
      {
        featureKey: 'project_space',
        featureName: 'Project Space',
        description: 'Standalone dedicated folder/file workspace module.',
        implementationStatus: 'removed',
        frontendAvailable: false,
        backendAvailable: false,
        requiredPermissions: ['Would require owner re-approval before re-adding'],
        requiredApiConnections: [],
        knownLimitations: ['Removed from UI and backend at the owner’s request.'],
        lastSuccessfulTest: null,
        operationalSummary: 'Not installed (removed at owner request).',
        updatedAt: now,
      },
      {
        featureKey: 'image_generation',
        featureName: 'Image Generation',
        description: 'Multi-provider image generation, editing, and free public-archive reference photo fallback.',
        implementationStatus: hasImageKey ? 'operational' : 'partial',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['None'],
        requiredApiConnections: hasImageKey ? ['Configured image provider'] : ['Free public photo archive fallback'],
        knownLimitations: hasImageKey ? [] : ['No AI image generation API key configured; falls back to public reference photos.'],
        lastSuccessfulTest: null,
        operationalSummary: hasImageKey
          ? 'Image job queue and generation providers are available.'
          : 'Public reference photo search works; AI image generation requires a configured key.',
        updatedAt: now,
      },
      {
        featureKey: 'connections',
        featureName: 'Connections',
        description: 'External OAuth connections (Google Drive, Gmail, Calendar, GitHub, Slack, Microsoft 365).',
        implementationStatus: 'removed',
        frontendAvailable: false,
        backendAvailable: false,
        requiredPermissions: ['OAuth client IDs and secrets for each service'],
        requiredApiConnections: ['Google OAuth', 'GitHub', 'Slack', 'Microsoft 365'],
        knownLimitations: [
          'The Ecosystem Connections hub was removed at the owner’s request.',
          'SKY Gmail Assistant remains available only when Google OAuth scope is granted in-session.',
        ],
        lastSuccessfulTest: null,
        operationalSummary: 'Standalone Connections hub is not installed.',
        updatedAt: now,
      },
      {
        featureKey: 'autonomous_ai',
        featureName: 'Autonomous AI',
        description: 'Background autonomous agent engine plus permission-controlled Learning Brain with owner approval gate.',
        implementationStatus: hasAi ? 'operational' : 'partial',
        frontendAvailable: true,
        backendAvailable: true,
        requiredPermissions: ['Explicit owner approval required for production code, schema, auth, provider, or spending changes'],
        requiredApiConnections: readyProviders.map((p) => p.name),
        knownLimitations: [
          this.state.scheduler.enabled
            ? `Scheduled learning enabled (limit ${this.state.scheduler.dailyLimit}/day).`
            : 'Scheduled background learning is currently paused until enabled by the owner.',
          'Browser extension status: ' + (hasChromeExt ? 'connected' : 'not connected') + '; Android agent: ' + (hasAndroidAgent ? 'connected' : 'not paired') + '.',
        ],
        lastSuccessfulTest: lastPassedSession,
        operationalSummary: hasAi
          ? 'Autonomous Learning Brain and approval workflow are active for the owner.'
          : 'Approval dashboard works, but AI research requires a configured provider key.',
        updatedAt: now,
      },
    ];
  }

  diagnoseSky(ownerKey: string): SkyDiagnosticReport {
    const providers = this.getProviderAvailability();
    const aiProviderReady = providers.some((p) => p.configured && p.enabled);
    const diag = this.sky.getDiagnostics(ownerKey, aiProviderReady);
    const windowsAgentConnected = diag.connectors.windowsAgent === 'connected';
    const androidAgentConnected = diag.connectors.androidAgent === 'connected';
    const chromeExtensionConnected = diag.connectors.chromeExtension === 'connected';

    const workingItems: string[] = ['NEXORA Sky frontend interface and Dynamic Island are loaded.'];
    const failingItems: string[] = [];

    if (aiProviderReady) {
      workingItems.push(`AI backend ready (${providers.filter((p) => p.configured && p.enabled).map((p) => p.name).join(', ')}).`);
    } else {
      failingItems.push('No AI provider API key is configured on the server.');
    }
    if (windowsAgentConnected) {
      workingItems.push('Windows local companion agent is connected.');
    } else {
      failingItems.push('Windows local companion agent is NOT connected — desktop OS control cannot execute mouse/keyboard actions.');
    }
    if (chromeExtensionConnected) {
      workingItems.push('Browser extension companion is connected.');
    } else {
      failingItems.push('Chrome/browser extension companion is not connected.');
    }
    if (androidAgentConnected) {
      workingItems.push('Android companion agent is connected.');
    } else {
      failingItems.push('Android companion agent is not paired.');
    }

    const rootCause = !aiProviderReady
      ? 'No configured AI provider key was found on the server.'
      : !windowsAgentConnected
        ? 'The Sky web interface works, but the local Windows companion agent is not paired/connected for real desktop control.'
        : 'All primary SKY connections report connected. Check browser microphone or screen-share permissions if commands do not trigger.';

    const repairSuggestion = !aiProviderReady
      ? 'Configure at least one server API key (OPENAI_API_KEY, GEMINI_API_KEY, or ANTHROPIC_API_KEY) in server environment secrets.'
      : !windowsAgentConnected
        ? 'Open NEXORA Sky Settings → Connected Devices to pair the local Windows agent, and verify microphone permission is allowed in your browser.'
        : 'Run a voice command test with microphone unmuted and confirm browser popup/screen-share permissions.';

    return {
      operational: aiProviderReady && windowsAgentConnected,
      windowsAgentConnected,
      androidAgentConnected,
      chromeExtensionConnected,
      aiProviderReady,
      workingItems,
      failingItems,
      rootCause,
      repairSuggestion,
      requiresApprovalFor: ['Enabling new computer-control permissions', 'Installing local companion agents', 'Changing API providers'],
      checkedAt: new Date().toISOString(),
    };
  }

  buildSelfKnowledgePromptBlock(query: string, ownerKey: string): string | null {
    const q = (query || '').toLowerCase();
    const isFeatureQuestion =
      /\b(what features|which features|your features|your capabilities|what can you do|do you have|is .* working|why is .* not working|sky not working|status of|feature registry)\b/.test(
        q,
      ) && /\b(nexora|sky|dots|space|voice|memory|connection|feature|capabilit|working|you)\b/.test(q);
    if (!isFeatureQuestion) return null;

    const features = this.getFeatureRegistry(ownerKey);
    const lines = [
      'AUTHORITATIVE NEXORA SELF-KNOWLEDGE FEATURE REGISTRY (Never claim a removed or unavailable feature is operational):',
      ...features.map(
        (f) =>
          `- ${f.featureName}: status=${f.implementationStatus} (UI:${f.frontendAvailable ? 'yes' : 'no'}, Backend:${f.backendAvailable ? 'yes' : 'no'}). ${f.operationalSummary}${f.knownLimitations[0] ? ` Limitation: ${f.knownLimitations[0]}` : ''}`,
      ),
    ];

    if (/\bsky\b/.test(q) && /\b(not working|broken|issue|error|why|problem|fix)\b/.test(q)) {
      const diag = this.diagnoseSky(ownerKey);
      lines.push(
        '\nLIVE NEXORA SKY DIAGNOSTIC:',
        `- Working: ${diag.workingItems.join(' ')}`,
        `- Not working / missing: ${diag.failingItems.join(' ') || 'None'}`,
        `- Root cause: ${diag.rootCause}`,
        `- Suggested repair: ${diag.repairSuggestion}`,
        `- Ask owner approval before: ${diag.requiresApprovalFor.join(', ')}.`,
      );
    }

    return lines.join('\n');
  }

  // ---- Knowledge Brain Storage, Dedup & Semantic Retrieval ----

  private findDuplicateEntry(title: string, content: string): LearningKnowledgeEntry | null {
    const hash = computeContentHash(title, content);
    const exact = this.state.knowledge.find((k) => k.contentHash === hash);
    if (exact) return exact;
    const candidateTokens = tokenize(`${title} ${content}`);
    for (const entry of this.state.knowledge) {
      const existingTokens = tokenize(`${entry.title} ${entry.content}`);
      if (jaccardSimilarity(candidateTokens, existingTokens) >= 0.78) {
        return entry;
      }
    }
    return null;
  }

  saveKnowledgeEntry(input: {
    title: string;
    content: string;
    category: KnowledgeCategory;
    knowledgeKind?: KnowledgeKind;
    verificationStatus?: KnowledgeVerificationStatus;
    confidenceScore?: number;
    providersConsulted?: ProviderId[];
    disagreements?: string[];
    sources?: Array<{
      sourceTitle: string;
      sourceUrl?: string | null;
      providerId?: ProviderId | 'web_search' | 'owner' | null;
      sourceType?: 'ai_provider' | 'documentation' | 'web_search' | 'owner_input';
    }>;
    tags?: string[];
  }): { entry: LearningKnowledgeEntry; duplicate: boolean } {
    const title = sanitizeText(input.title, 200);
    const content = sanitizeText(input.content, 8000);
    if (!title || !content) {
      throw new Error('Title and content are required.');
    }

    // Strict boundary: external research can never overwrite personal_memory records.
    const kind: KnowledgeKind =
      input.knowledgeKind === 'personal_memory' ? 'general_knowledge' : input.knowledgeKind || 'verified_technical';

    const existing = this.findDuplicateEntry(title, content);
    if (existing) {
      return { entry: existing, duplicate: true };
    }

    const now = new Date().toISOString();
    const sources: KnowledgeSourceRecord[] = (input.sources || []).slice(0, 10).map((s) => ({
      id: crypto.randomUUID(),
      sourceTitle: sanitizeText(s.sourceTitle, 180) || 'Verified Source',
      sourceUrl:
        typeof s.sourceUrl === 'string' && /^https?:\/\//i.test(s.sourceUrl.trim())
          ? s.sourceUrl.trim().slice(0, 500)
          : null,
      providerId: s.providerId || null,
      sourceType: s.sourceType || 'documentation',
      verifiedAt: now,
    }));

    const entry: LearningKnowledgeEntry = {
      id: crypto.randomUUID(),
      title,
      content,
      category: normalizeCategory(input.category),
      knowledgeKind: kind,
      verificationStatus: input.verificationStatus || 'uncertain',
      confidenceScore: Math.max(0, Math.min(1, Number(input.confidenceScore ?? 0.5))),
      providersConsulted: input.providersConsulted || [],
      disagreements: (input.disagreements || []).slice(0, 8).map((d) => sanitizeText(d, 260)).filter(Boolean),
      sources,
      contentHash: computeContentHash(title, content),
      tags: (input.tags || []).slice(0, 8).map((t) => sanitizeText(t, 40)).filter(Boolean),
      createdAt: now,
      updatedAt: now,
    };

    this.state.knowledge.unshift(entry);
    this.persist();
    void this.syncTableRow('nexora_knowledge', {
      id: entry.id,
      title: entry.title,
      content: entry.content,
      category: entry.category,
      knowledge_kind: entry.knowledgeKind,
      verification_status: entry.verificationStatus,
      confidence_score: entry.confidenceScore,
      providers_consulted: entry.providersConsulted,
      disagreements: entry.disagreements,
      content_hash: entry.contentHash,
      tags: entry.tags,
      created_at: entry.createdAt,
      updated_at: entry.updatedAt,
    });
    return { entry, duplicate: false };
  }

  deleteKnowledgeEntry(id: string): boolean {
    const before = this.state.knowledge.length;
    this.state.knowledge = this.state.knowledge.filter((k) => k.id !== id);
    if (this.state.knowledge.length === before) return false;
    this.persist();
    return true;
  }

  listKnowledge(filters?: { category?: string; query?: string; kind?: string }): LearningKnowledgeEntry[] {
    let items = [...this.state.knowledge];
    if (filters?.category && filters.category !== 'all') {
      items = items.filter((k) => k.category.toLowerCase() === filters.category!.toLowerCase());
    }
    if (filters?.kind && filters.kind !== 'all') {
      items = items.filter((k) => k.knowledgeKind === filters.kind);
    }
    const q = (filters?.query || '').trim();
    if (q) {
      const qTokens = tokenize(q);
      const qLower = q.toLowerCase();
      items = items
        .map((entry) => {
          const entryTokens = tokenize(`${entry.title} ${entry.content} ${entry.tags.join(' ')}`);
          const sim = jaccardSimilarity(qTokens, entryTokens);
          const substrBoost =
            entry.title.toLowerCase().includes(qLower) || entry.content.toLowerCase().includes(qLower) ? 0.35 : 0;
          return { entry, score: sim + substrBoost };
        })
        .filter((item) => item.score > 0.05)
        .sort((a, b) => b.score - a.score)
        .map((item) => item.entry);
    }
    return items;
  }

  buildVerifiedKnowledgePromptBlock(query: string): string | null {
    const eligible = this.state.knowledge.filter(
      (k) =>
        (k.verificationStatus === 'verified' ||
          k.verificationStatus === 'partially_verified' ||
          k.verificationStatus === 'owner_approved') &&
        (k.knowledgeKind === 'general_knowledge' || k.knowledgeKind === 'verified_technical'),
    );
    if (eligible.length === 0) return null;
    const qTokens = tokenize(query);
    if (qTokens.size === 0) return null;
    const ranked = eligible
      .map((entry) => ({
        entry,
        score: jaccardSimilarity(qTokens, tokenize(`${entry.title} ${entry.content} ${entry.tags.join(' ')}`)),
      }))
      .filter((x) => x.score >= 0.14)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    if (ranked.length === 0) return null;
    return [
      'VERIFIED GENERAL & TECHNICAL KNOWLEDGE (Separate from personal memories; never overwrite personal memories with this):',
      ...ranked.map(
        ({ entry }) =>
          `- [${entry.category} · ${entry.verificationStatus} · confidence ${Math.round(entry.confidenceScore * 100)}%] ${entry.title}: ${entry.content.slice(0, 420)}`,
      ),
    ].join('\n');
  }

  // ---- Multi-AI Knowledge Council ----

  async consultKnowledgeCouncil(input: {
    topic: string;
    category: KnowledgeCategory;
    triggerMode?: 'manual' | 'scheduled' | 'council';
    useWebVerification?: boolean;
  }): Promise<LearningSessionRecord> {
    const topic = sanitizeText(input.topic, 300);
    const category = normalizeCategory(input.category);
    if (!topic) throw new Error('Research topic is required.');

    const startedAt = new Date().toISOString();
    const availability = this.getProviderAvailability();
    const availableProviders = availability.filter((p) => p.configured && p.enabled);
    const unavailableProviders = availability
      .filter((p) => !p.configured || !p.enabled)
      .map((p) => ({ providerId: p.providerId, reason: p.reason }));

    const webSources: Array<{ title: string; url: string; snippet: string; source: string }> = [];
    if (input.useWebVerification !== false) {
      try {
        const search = await performLiveWebSearch(topic);
        for (const r of search.results.slice(0, 4)) {
          if (r.url && /^https?:\/\//i.test(r.url)) {
            webSources.push({ title: r.title, url: r.url, snippet: r.snippet, source: r.source });
          }
        }
      } catch {
        // Proceed transparently without web sources
      }
    }

    const webContext =
      webSources.length > 0
        ? `\n\nPublic references retrieved:\n${webSources.map((s) => `- ${s.title} (${s.url}): ${s.snippet}`).join('\n')}`
        : '';

    const responses: CouncilProviderResponse[] = [];
    await Promise.all(
      availableProviders.map(async (prov) => {
        const apiKey = this.router.state.getApiKey(prov.providerId);
        const adapter = this.adapters[prov.providerId];
        if (!apiKey || !adapter) return;
        const t0 = Date.now();
        let buffer = '';
        try {
          await adapter.streamChat(
            {
              apiKey,
              model: prov.model,
              request: {
                systemInstruction:
                  'You are a research member of the NEXORA Knowledge Council. Give a concise, factual, well-grounded summary (max 180 words). Clearly flag any uncertainty or area where facts depend on version/context. Never invent URLs or proprietary claims.',
                responseStyle: 'concise',
                messages: [
                  {
                    role: 'user',
                    content: `Topic (${category}): ${topic}${webContext}\n\nProvide 3-5 accurate key takeaways and flag any caveats.`,
                  },
                ],
              },
            },
            {
              onDelta: (chunk) => {
                buffer += chunk;
              },
            },
          );
          responses.push({
            providerId: prov.providerId,
            providerName: prov.name,
            model: prov.model,
            consulted: true,
            answer: buffer.trim().slice(0, 2400),
            latencyMs: Date.now() - t0,
          });
        } catch (err) {
          responses.push({
            providerId: prov.providerId,
            providerName: prov.name,
            model: prov.model,
            consulted: false,
            answer: '',
            error: err instanceof Error ? err.message.slice(0, 180) : 'Provider request failed.',
            latencyMs: Date.now() - t0,
          });
        }
      }),
    );

    const consultedOk = responses.filter((r) => r.consulted && r.answer.length > 0);
    const consultedIds = consultedOk.map((r) => r.providerId);

    // Compute real disagreement signals by comparing token sets across provider answers
    const disagreements: string[] = [];
    let agreementAvg = consultedOk.length >= 2 ? 0 : consultedOk.length === 1 ? 0.55 : 0;
    if (consultedOk.length >= 2) {
      let pairs = 0;
      let sum = 0;
      for (let i = 0; i < consultedOk.length; i++) {
        for (let j = i + 1; j < consultedOk.length; j++) {
          const sim = jaccardSimilarity(tokenize(consultedOk[i].answer), tokenize(consultedOk[j].answer));
          sum += sim;
          pairs += 1;
          if (sim < 0.22) {
            disagreements.push(
              `${consultedOk[i].providerName} and ${consultedOk[j].providerName} emphasized noticeably different details (overlap ${Math.round(sim * 100)}%). Review manually.`,
            );
          }
        }
      }
      agreementAvg = pairs > 0 ? sum / pairs : 0.5;
    }

    const webBoost = webSources.length >= 2 ? 0.16 : webSources.length === 1 ? 0.08 : 0;
    const providerBase = consultedOk.length >= 3 ? 0.72 : consultedOk.length === 2 ? 0.62 : consultedOk.length === 1 ? 0.44 : 0;
    const rawConfidence =
      consultedOk.length === 0
        ? webSources.length > 0
          ? 0.32
          : 0
        : Math.min(0.95, Math.max(0.25, providerBase + agreementAvg * 0.2 + webBoost - disagreements.length * 0.1));
    const confidenceScore = Number(rawConfidence.toFixed(3));

    const verificationStatus: KnowledgeVerificationStatus =
      consultedOk.length >= 2 && webSources.length >= 1 && disagreements.length === 0
        ? 'verified'
        : consultedOk.length >= 1 || webSources.length >= 1
          ? 'partially_verified'
          : 'uncertain';

    let synthesized = '';
    if (consultedOk.length > 0) {
      const topLines: string[] = [];
      for (const r of consultedOk) {
        const picked = extractSentences(r.answer).slice(0, 2);
        if (picked.length > 0) topLines.push(`${r.providerName}: ${picked.join(' ')}`);
      }
      synthesized = topLines.join('\n\n') || consultedOk[0].answer;
    } else if (webSources.length > 0) {
      synthesized = webSources.map((s) => `${s.title}: ${s.snippet}`).join('\n');
    }

    let entriesSaved = 0;
    let duplicatesSkipped = 0;
    if (synthesized.trim()) {
      const sources: Array<{
        sourceTitle: string;
        sourceUrl?: string | null;
        providerId?: ProviderId | 'web_search' | 'owner' | null;
        sourceType?: 'ai_provider' | 'documentation' | 'web_search' | 'owner_input';
      }> = [
        ...consultedOk.map((r) => ({
          sourceTitle: `${r.providerName} (${r.model})`,
          sourceUrl: null,
          providerId: r.providerId,
          sourceType: 'ai_provider' as const,
        })),
        ...webSources.map((w) => ({
          sourceTitle: `${w.title} — ${w.source}`,
          sourceUrl: w.url,
          providerId: 'web_search' as const,
          sourceType: 'web_search' as const,
        })),
      ];
      const saveResult = this.saveKnowledgeEntry({
        title: topic,
        content: synthesized,
        category,
        knowledgeKind: consultedOk.length >= 1 ? 'verified_technical' : 'temporary_research',
        verificationStatus,
        confidenceScore,
        providersConsulted: consultedIds,
        disagreements,
        sources,
        tags: [category.toLowerCase(), 'council'],
      });
      if (saveResult.duplicate) duplicatesSkipped += 1;
      else entriesSaved += 1;
    }

    const finishedAt = new Date().toISOString();
    const sessionStatus: LearningSessionRecord['status'] =
      consultedOk.length === 0 && webSources.length === 0 ? 'failed' : 'completed';

    const session: LearningSessionRecord = {
      id: crypto.randomUUID(),
      topic,
      category,
      triggerMode: input.triggerMode || 'council',
      status: sessionStatus,
      providersConsulted: consultedIds,
      providersUnavailable: [
        ...unavailableProviders,
        ...responses
          .filter((r) => !r.consulted)
          .map((r) => ({ providerId: r.providerId, reason: r.error || 'Failed to respond.' })),
      ],
      providerResponses: responses,
      disagreements,
      entriesSaved,
      duplicatesSkipped,
      confidenceScore,
      summary:
        sessionStatus === 'failed'
          ? 'No configured AI provider or web reference returned usable material.'
          : `Consulted ${consultedOk.length} provider(s)${unavailableProviders.length ? ` (${unavailableProviders.length} unavailable)` : ''} with ${webSources.length} web reference(s). Saved ${entriesSaved}, skipped ${duplicatesSkipped} duplicate(s).`,
      errorDetail: sessionStatus === 'failed' ? 'Configure at least one AI provider key to run full council research.' : null,
      startedAt,
      finishedAt,
    };

    this.state.sessions.unshift(session);
    if (this.state.sessions.length > MAX_SESSIONS) {
      this.state.sessions = this.state.sessions.slice(0, MAX_SESSIONS);
    }
    this.persist();
    void this.syncTableRow('nexora_learning_sessions', {
      id: session.id,
      topic: session.topic,
      category: session.category,
      trigger_mode: session.triggerMode,
      status: session.status,
      providers_consulted: session.providersConsulted,
      providers_unavailable: session.providersUnavailable,
      entries_saved: session.entriesSaved,
      duplicates_skipped: session.duplicatesSkipped,
      confidence_score: session.confidenceScore,
      summary: session.summary,
      error_detail: session.errorDetail,
      started_at: session.startedAt,
      finished_at: session.finishedAt,
    });
    return session;
  }

  // ---- Learning Queue & Background Scheduler ----

  listQueue(): LearningQueueItem[] {
    return [...this.state.queue].sort((a, b) => a.priority - b.priority);
  }

  addQueueItem(input: {
    topic: string;
    category: KnowledgeCategory;
    priority?: number;
    notes?: string;
    authorizedByOwner: boolean;
  }): LearningQueueItem {
    const topic = sanitizeText(input.topic, 260);
    if (!topic) throw new Error('Topic is required.');
    const now = new Date().toISOString();
    const item: LearningQueueItem = {
      id: crypto.randomUUID(),
      topic,
      category: normalizeCategory(input.category),
      priority: Math.max(1, Math.min(5, Number(input.priority || 2))),
      status: 'queued',
      authorizedByOwner: Boolean(input.authorizedByOwner),
      notes: sanitizeText(input.notes, 400),
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.queue.unshift(item);
    this.persist();
    return item;
  }

  updateQueueItem(id: string, patch: Partial<Pick<LearningQueueItem, 'status' | 'priority' | 'authorizedByOwner' | 'notes'>>): LearningQueueItem | null {
    const found = this.state.queue.find((q) => q.id === id);
    if (!found) return null;
    if (patch.status && ['queued', 'paused', 'completed', 'failed'].includes(patch.status)) {
      found.status = patch.status;
    }
    if (typeof patch.priority === 'number') {
      found.priority = Math.max(1, Math.min(5, Math.round(patch.priority)));
    }
    if (typeof patch.authorizedByOwner === 'boolean') {
      found.authorizedByOwner = patch.authorizedByOwner;
    }
    if (typeof patch.notes === 'string') {
      found.notes = sanitizeText(patch.notes, 400);
    }
    found.updatedAt = new Date().toISOString();
    this.persist();
    return found;
  }

  deleteQueueItem(id: string): boolean {
    const before = this.state.queue.length;
    this.state.queue = this.state.queue.filter((q) => q.id !== id);
    if (this.state.queue.length === before) return false;
    this.persist();
    return true;
  }

  getSchedulerStatus(): LearningSchedulerSettings & { timerActive: boolean } {
    if (this.state.scheduler.runsDate !== todayIsoDate()) {
      this.state.scheduler.runsDate = todayIsoDate();
      this.state.scheduler.runsToday = 0;
    }
    return {
      ...this.state.scheduler,
      timerActive: Boolean(this.schedulerTimer && this.state.scheduler.enabled),
    };
  }

  updateSchedulerSettings(patch: Partial<Pick<LearningSchedulerSettings, 'enabled' | 'dailyLimit' | 'intervalMinutes' | 'useWebVerification'>>): LearningSchedulerSettings & { timerActive: boolean } {
    if (typeof patch.enabled === 'boolean') {
      this.state.scheduler.enabled = patch.enabled;
    }
    if (typeof patch.dailyLimit === 'number' && Number.isFinite(patch.dailyLimit)) {
      this.state.scheduler.dailyLimit = Math.max(1, Math.min(20, Math.round(patch.dailyLimit)));
    }
    if (typeof patch.intervalMinutes === 'number' && Number.isFinite(patch.intervalMinutes)) {
      this.state.scheduler.intervalMinutes = Math.max(15, Math.min(1440, Math.round(patch.intervalMinutes)));
    }
    if (typeof patch.useWebVerification === 'boolean') {
      this.state.scheduler.useWebVerification = patch.useWebVerification;
    }
    this.state.scheduler.lastOutcome = this.state.scheduler.enabled
      ? 'Automatic background learning enabled within daily quota.'
      : 'Paused by owner.';
    this.persist();
    return this.getSchedulerStatus();
  }

  async runNextLearningCycle(triggerMode: 'manual' | 'scheduled' = 'manual'): Promise<{
    ran: boolean;
    reason: string;
    session?: LearningSessionRecord;
  }> {
    if (this.schedulerRunning) {
      return { ran: false, reason: 'A learning cycle is already running.' };
    }
    const status = this.getSchedulerStatus();
    if (status.runsToday >= status.dailyLimit) {
      return { ran: false, reason: `Daily learning limit reached (${status.runsToday}/${status.dailyLimit}).` };
    }
    const nextItem = this.state.queue
      .filter((q) => q.status === 'queued' && q.authorizedByOwner)
      .sort((a, b) => a.priority - b.priority)[0];
    if (!nextItem) {
      return { ran: false, reason: 'No owner-authorized queued topics are waiting.' };
    }

    this.schedulerRunning = true;
    nextItem.status = 'in_progress';
    nextItem.updatedAt = new Date().toISOString();
    this.persist();

    try {
      const session = await this.consultKnowledgeCouncil({
        topic: nextItem.topic,
        category: nextItem.category,
        triggerMode,
        useWebVerification: this.state.scheduler.useWebVerification,
      });
      nextItem.status = session.status === 'completed' ? 'completed' : 'failed';
      nextItem.lastError = session.errorDetail;
      nextItem.updatedAt = new Date().toISOString();
      this.state.scheduler.runsDate = todayIsoDate();
      this.state.scheduler.runsToday += 1;
      this.state.scheduler.lastRunAt = new Date().toISOString();
      this.state.scheduler.lastOutcome = session.summary;
      this.persist();
      return { ran: true, reason: session.summary, session };
    } catch (err) {
      nextItem.status = 'failed';
      nextItem.lastError = err instanceof Error ? err.message.slice(0, 200) : 'Learning cycle failed.';
      nextItem.updatedAt = new Date().toISOString();
      this.state.scheduler.lastOutcome = nextItem.lastError;
      this.persist();
      return { ran: false, reason: nextItem.lastError };
    } finally {
      this.schedulerRunning = false;
    }
  }

  startScheduler(checkIntervalMs = 5 * 60 * 1000): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      if (!this.state.scheduler.enabled) return;
      const lastMs = this.state.scheduler.lastRunAt ? Date.parse(this.state.scheduler.lastRunAt) : 0;
      const intervalMs = this.state.scheduler.intervalMinutes * 60 * 1000;
      if (Date.now() - lastMs < intervalMs) return;
      void this.runNextLearningCycle('scheduled').catch(() => {});
    }, checkIntervalMs);
    this.schedulerTimer.unref?.();
  }

  // ---- Safe Sandbox Experimentation (never executes untrusted code) ----

  runSandboxExperiment(input: {
    title: string;
    experimentType: ExperimentResultRecord['experimentType'];
    candidateContent: string;
    proposalId?: string | null;
  }): ExperimentResultRecord {
    const title = sanitizeText(input.title, 180);
    const candidateContent = sanitizeText(input.candidateContent, 6000);
    if (!title || !candidateContent) throw new Error('Experiment title and content are required.');

    const safety = evaluateSandboxSafety(candidateContent);
    const len = candidateContent.length;
    const hasStructure = /(\n|- |\d+\.|must|should|verify|example)/i.test(candidateContent);
    const baselineScore = 0.55;
    const candidateScore = safety.passed
      ? Number(Math.min(0.95, 0.52 + (hasStructure ? 0.18 : 0) + (len >= 60 && len <= 1800 ? 0.12 : 0.04)).toFixed(3))
      : 0.1;

    const priorVersions = this.state.experiments.filter((e) => e.title.toLowerCase() === title.toLowerCase());
    const record: ExperimentResultRecord = {
      id: crypto.randomUUID(),
      proposalId: input.proposalId || null,
      title,
      experimentType: input.experimentType,
      candidateContent,
      baselineScore,
      candidateScore,
      safetyPassed: safety.passed,
      safetyFindings: safety.findings,
      summary: !safety.passed
        ? `Blocked by sandbox safety checks: ${safety.findings.join(' ')}`
        : `Static sandbox validation passed (no unsafe execution attempted). Estimated quality ${Math.round(candidateScore * 100)}% vs baseline ${Math.round(baselineScore * 100)}%.`,
      version: priorVersions.length + 1,
      status: !safety.passed ? 'blocked' : candidateScore >= baselineScore ? 'passed' : 'failed',
      createdAt: new Date().toISOString(),
    };

    this.state.experiments.unshift(record);
    if (this.state.experiments.length > MAX_EXPERIMENTS) {
      this.state.experiments = this.state.experiments.slice(0, MAX_EXPERIMENTS);
    }

    if (input.proposalId) {
      const prop = this.state.proposals.find((p) => p.id === input.proposalId);
      if (prop) {
        prop.testResults = `Sandbox v${record.version}: ${record.status.toUpperCase()} — ${record.summary}`;
        prop.updatedAt = new Date().toISOString();
      }
    }

    this.persist();
    return record;
  }

  // ---- Self-Improvement Engine & Owner Approval System ----

  analyzeAndGenerateProposals(ownerKey: string): ImprovementProposalRecord[] {
    const created: ImprovementProposalRecord[] = [];
    const features = this.getFeatureRegistry(ownerKey);
    const existingTitles = new Set(this.state.proposals.map((p) => p.title.toLowerCase()));

    const pushIfNew = (draft: {
      title: string;
      changeScope: ProposalChangeScope;
      problemIdentified: string;
      proposedSolution: string;
      expectedBenefits: string;
      risks: string;
      requiredResources: string;
      estimatedCost: string;
      implementationPlan: string[];
      testResults: string;
    }) => {
      if (existingTitles.has(draft.title.toLowerCase())) return;
      const now = new Date().toISOString();
      const rec: ImprovementProposalRecord = {
        id: crypto.randomUUID(),
        ...draft,
        status: 'pending',
        ownerNote: null,
        previousSnapshot: null,
        decidedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.state.proposals.unshift(rec);
      existingTitles.add(draft.title.toLowerCase());
      created.push(rec);
    };

    const providersReady = this.getProviderAvailability().filter((p) => p.configured && p.enabled);
    if (providersReady.length < 2) {
      pushIfNew({
        title: 'Add a second authorized AI provider for Council cross-verification',
        changeScope: 'api_provider',
        problemIdentified: `Only ${providersReady.length} AI provider(s) are currently active, reducing Multi-AI Knowledge Council cross-checking and automatic failover resilience.`,
        proposedSolution: 'Configure a second free-tier or existing provider key (OpenAI, Gemini, or Claude) in server environment secrets.',
        expectedBenefits: 'Higher factual confidence, genuine disagreement detection, and uninterrupted chat failover.',
        risks: 'Potential API quota usage if limits are not configured.',
        requiredResources: 'Existing provider API key in server environment variables.',
        estimatedCost: '$0 on free tiers (or existing account quota)',
        implementationPlan: [
          'Obtain authorized API key for a second provider.',
          'Add key in server environment secrets (never frontend).',
          'Re-run a Knowledge Council research topic and verify both providers respond.',
        ],
        testResults: `Current check: ${providersReady.length}/3 providers ready.`,
      });
    }

    const sky = features.find((f) => f.featureKey === 'nexora_sky');
    if (sky && sky.implementationStatus !== 'operational') {
      pushIfNew({
        title: 'Pair local Windows companion agent for NEXORA Sky desktop control',
        changeScope: 'computer_control',
        problemIdentified: 'NEXORA Sky browser mode works, but desktop OS mouse/keyboard/window control is unavailable without a paired Windows companion agent.',
        proposedSolution: 'Review and authorize pairing a verified local Windows companion agent when desktop control is desired.',
        expectedBenefits: 'Enables authorized desktop automation while keeping explicit Emergency Stop protection.',
        risks: 'Desktop control grants elevated local permissions; must remain strictly user-approved.',
        requiredResources: 'Local Windows machine and owner-approved pairing token.',
        estimatedCost: '$0 (open-source local runtime)',
        implementationPlan: [
          'Approve computer-control permission scope.',
          'Pair Windows companion agent from NEXORA Sky Settings.',
          'Run read-only diagnostic check before enabling actions.',
        ],
        testResults: sky.operationalSummary,
      });
    }

    const negativeFeedback = this.state.feedback.filter(
      (f) => f.category === 'incorrect_answer' || f.category === 'failed_task' || f.category === 'missing_capability',
    );
    if (negativeFeedback.length >= 2) {
      pushIfNew({
        title: `Review ${negativeFeedback.length} reported response/task issues`,
        changeScope: 'prompt_or_skill',
        problemIdentified: `${negativeFeedback.length} feedback items flagged incorrect answers, failed tasks, or missing capabilities.`,
        proposedSolution: 'Draft an updated instruction prompt or safe skill revision in the sandbox and test against reported cases before approval.',
        expectedBenefits: 'Reduces recurring answer mistakes and improves user trust.',
        risks: 'Prompt edits could alter tone or verbosity if untested.',
        requiredResources: 'Owner review in the Sandbox Experiments tab.',
        estimatedCost: '$0',
        implementationPlan: [
          'Group feedback items by topic.',
          'Run sandbox validation on candidate prompt adjustments.',
          'Approve only candidates scoring above baseline.',
        ],
        testResults: `Triggered by ${negativeFeedback.length} logged feedback item(s).`,
      });
    }

    const failedSessions = this.state.sessions.filter((s) => s.status === 'failed');
    if (failedSessions.length >= 1) {
      pushIfNew({
        title: 'Resolve failed background learning session errors',
        changeScope: 'external_integration',
        problemIdentified: `${failedSessions.length} learning session(s) could not retrieve provider or public web responses.`,
        proposedSolution: 'Verify configured provider credentials and adjust retry/backoff or queue priority before re-enabling scheduler.',
        expectedBenefits: 'Ensures scheduled background learning completes reliably within daily quotas.',
        risks: 'None when keeping automatic retries capped.',
        requiredResources: 'Server environment check and queue review.',
        estimatedCost: '$0',
        implementationPlan: [
          'Inspect latest failed session summary.',
          'Confirm at least one provider is healthy.',
          'Re-queue affected topic manually.',
        ],
        testResults: `${failedSessions.length} failed session(s) observed.`,
      });
    }

    if (created.length > 0) this.persist();
    return created;
  }

  decideProposal(id: string, decision: 'approve' | 'reject' | 'rollback', ownerNote?: string): ImprovementProposalRecord | null {
    const prop = this.state.proposals.find((p) => p.id === id);
    if (!prop) return null;

    const prevStatus = prop.status;
    prop.previousSnapshot = {
      status: prevStatus,
      title: prop.title,
      proposedSolution: prop.proposedSolution,
    };

    const now = new Date().toISOString();
    if (decision === 'approve') {
      prop.status = 'approved';
    } else if (decision === 'reject') {
      prop.status = 'rejected';
    } else {
      prop.status = 'rolled_back';
    }
    prop.ownerNote = sanitizeText(ownerNote, 400) || null;
    prop.decidedAt = now;
    prop.updatedAt = now;

    if (decision === 'rollback' || prevStatus === 'approved') {
      this.state.rollbacks.unshift({
        id: crypto.randomUUID(),
        proposalId: prop.id,
        proposalTitle: prop.title,
        fromStatus: prevStatus,
        toStatus: prop.status,
        note: prop.ownerNote || `Owner transitioned proposal from ${prevStatus} to ${prop.status}.`,
        at: now,
      });
      if (this.state.rollbacks.length > MAX_ROLLBACKS) {
        this.state.rollbacks = this.state.rollbacks.slice(0, MAX_ROLLBACKS);
      }
    }

    this.persist();
    return prop;
  }

  // ---- User Feedback & Adaptive Tone Preferences ----

  recordFeedback(input: {
    ownerKey: string;
    category: UserFeedbackRecord['category'];
    message: string;
    relatedFeature?: string | null;
    rating?: number | null;
  }): UserFeedbackRecord {
    const msg = sanitizeText(input.message, 800);
    if (!msg) throw new Error('Feedback message is required.');
    const rec: UserFeedbackRecord = {
      id: crypto.randomUUID(),
      ownerKey: input.ownerKey,
      category: input.category,
      message: msg,
      relatedFeature: sanitizeText(input.relatedFeature, 80) || null,
      rating: typeof input.rating === 'number' ? Math.max(1, Math.min(5, Math.round(input.rating))) : null,
      createdAt: new Date().toISOString(),
    };
    this.state.feedback.unshift(rec);
    if (this.state.feedback.length > MAX_FEEDBACK) {
      this.state.feedback = this.state.feedback.slice(0, MAX_FEEDBACK);
    }
    this.persist();
    return rec;
  }

  getTonePreference(ownerKey: string): TonePreferenceRecord {
    const existing = this.state.tonePreferences[ownerKey];
    if (existing) return existing;
    return {
      ownerKey,
      overrideMode: 'auto',
      allowPreferenceLearning: false,
      learnedNotes: [],
      updatedAt: new Date().toISOString(),
    };
  }

  updateTonePreference(ownerKey: string, patch: {
    overrideMode?: AdaptiveToneMode;
    allowPreferenceLearning?: boolean;
    learnedNotes?: string[];
  }): TonePreferenceRecord {
    const validModes: AdaptiveToneMode[] = [
      'auto', 'happy', 'friendly', 'professional', 'serious', 'supportive', 'calm', 'excited', 'educational', 'technical',
    ];
    const current = this.getTonePreference(ownerKey);
    const next: TonePreferenceRecord = {
      ownerKey,
      overrideMode:
        patch.overrideMode && validModes.includes(patch.overrideMode)
          ? patch.overrideMode
          : current.overrideMode,
      allowPreferenceLearning:
        typeof patch.allowPreferenceLearning === 'boolean'
          ? patch.allowPreferenceLearning
          : current.allowPreferenceLearning,
      learnedNotes: Array.isArray(patch.learnedNotes)
        ? patch.learnedNotes.slice(0, 6).map((n) => sanitizeText(n, 160)).filter(Boolean)
        : current.learnedNotes,
      updatedAt: new Date().toISOString(),
    };
    if (!next.allowPreferenceLearning) {
      next.learnedNotes = [];
    }
    this.state.tonePreferences[ownerKey] = next;
    this.persist();
    return next;
  }

  // ---- Dashboard Overview Snapshot ----

  getOwnerOverview(ownerKey: string) {
    const verifiedCount = this.state.knowledge.filter(
      (k) => k.verificationStatus === 'verified' || k.verificationStatus === 'owner_approved',
    ).length;
    const avgConfidence =
      this.state.knowledge.length > 0
        ? Number(
            (
              this.state.knowledge.reduce((acc, k) => acc + k.confidenceScore, 0) /
              this.state.knowledge.length
            ).toFixed(3),
          )
        : 0;
    const lastSuccess = this.state.sessions.find((s) => s.status === 'completed')?.finishedAt || null;
    const consultedSet = new Set<string>();
    for (const s of this.state.sessions) {
      for (const p of s.providersConsulted) consultedSet.add(p);
    }

    return {
      metrics: {
        topicsLearned: new Set(this.state.knowledge.map((k) => k.title.toLowerCase())).size,
        totalVerifiedEntries: verifiedCount,
        totalKnowledgeEntries: this.state.knowledge.length,
        learningSessions: this.state.sessions.length,
        providersConsulted: [...consultedSet],
        pendingImprovements: this.state.proposals.filter((p) => p.status === 'pending').length,
        approvedImprovements: this.state.proposals.filter((p) => p.status === 'approved').length,
        rejectedImprovements: this.state.proposals.filter((p) => p.status === 'rejected').length,
        failedExperiments: this.state.experiments.filter((e) => e.status === 'failed' || e.status === 'blocked').length,
        averageConfidence: avgConfidence,
        lastSuccessfulSession: lastSuccess,
      },
      providers: this.getProviderAvailability(),
      scheduler: this.getSchedulerStatus(),
      features: this.getFeatureRegistry(ownerKey),
      skyDiagnostic: this.diagnoseSky(ownerKey),
      supabaseConfigured: isSupabaseMemoryConfigured(),
      personalBrainCounts: {
        projects: this.brain.listProjects(ownerKey).length,
        personalKnowledge: this.brain.listKnowledge(ownerKey).length,
        skills: this.brain.listSkills(ownerKey).length,
      },
    };
  }

  getSessions(): LearningSessionRecord[] {
    return this.state.sessions;
  }

  getProposals(): ImprovementProposalRecord[] {
    return this.state.proposals;
  }

  getExperiments(): ExperimentResultRecord[] {
    return this.state.experiments;
  }

  getRollbacks(): RollbackHistoryEntry[] {
    return this.state.rollbacks;
  }

  getFeedback(): UserFeedbackRecord[] {
    return this.state.feedback;
  }

  getSkills(): SkillRegistryItem[] {
    return this.state.skills;
  }
}
