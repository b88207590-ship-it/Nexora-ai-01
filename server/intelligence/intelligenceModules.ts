import { redactSecrets } from '../ai/routerState.ts';
import type { MultiBrainOrchestrator } from '../ai/multiBrain.ts';
import type { KnowledgeEntryRecord, LearnedSkillRecord, ProjectMemoryRecord } from '../brain/brainEngine.ts';
import type { PublicAgentTask } from '../agent/types.ts';

export interface IntelligenceModuleDescriptor {
  id: string;
  name: string;
  status: 'active' | 'degraded' | 'requires_external_key';
  category: 'reasoning' | 'verification' | 'planning' | 'memory' | 'safety' | 'prediction';
  description: string;
  endpoint: string;
  whiteLabeled: boolean;
}

export interface WebSearchCitation {
  title: string;
  url: string;
  snippet: string;
}

export type LiveSearchFn = (query: string) => Promise<WebSearchCitation[]>;

// ---------- 1. Multi-AI Brain Council ----------

export interface BrainCouncilResponse {
  ok: boolean;
  brand: 'NEXORA AI';
  mode: 'multi_perspective' | 'single_fallback' | 'unavailable';
  synthesized: boolean;
  activePerspectives: number;
  summary: string;
  degradedNote?: string;
}

/**
 * Runs a parallel Multi-AI Brain Council for complex questions while keeping
 * user-facing output strictly white-labeled as NEXORA AI (no third-party provider
 * names or secret names leaked). Reports honestly when fewer than two engines
 * are currently healthy/configured.
 */
export async function runBrainCouncil(input: {
  question: string;
  orchestrator: MultiBrainOrchestrator;
  responseStyle?: 'balanced' | 'concise' | 'detailed';
  signal?: AbortSignal;
}): Promise<BrainCouncilResponse> {
  const question = input.question.trim().slice(0, 4000);
  if (!question) {
    return {
      ok: false,
      brand: 'NEXORA AI',
      mode: 'unavailable',
      synthesized: false,
      activePerspectives: 0,
      summary: 'Please provide a question or decision to evaluate.',
    };
  }

  const outcome = await input.orchestrator.execute({
    multiBrainEnabled: true,
    selectedProvider: 'auto',
    request: {
      messages: [{ role: 'user', content: question }],
      systemInstruction:
        'You are NEXORA AI. Produce one cohesive, accurate, practical answer. Never mention third-party AI provider or model names. Match the user language and script.',
      responseStyle: input.responseStyle ?? 'balanced',
      signal: input.signal,
    },
  });

  if (!outcome.ok) {
    return {
      ok: false,
      brand: 'NEXORA AI',
      mode: 'unavailable',
      synthesized: false,
      activePerspectives: 0,
      summary: 'NEXORA AI could not reach its reasoning engines right now. Please retry shortly.',
    };
  }

  const okCount = outcome.meta.contributors.filter((c) => c.status === 'ok').length;
  const mode: BrainCouncilResponse['mode'] =
    okCount >= 2 ? 'multi_perspective' : okCount === 1 ? 'single_fallback' : 'unavailable';

  return {
    ok: true,
    brand: 'NEXORA AI',
    mode,
    synthesized: Boolean(outcome.meta.synthesized && okCount >= 2),
    activePerspectives: okCount,
    summary: redactSecrets(outcome.text),
    degradedNote:
      okCount === 1
        ? 'Completed using one active reasoning engine while additional backup engines are offline.'
        : undefined,
  };
}

// ---------- 2. Truth Verification Engine ----------

export interface VerifiedClaimResult {
  claim: string;
  verdict: 'supported' | 'mixed' | 'unverified';
  confidence: number;
  matchedSources: WebSearchCitation[];
  note: string;
}

export interface TruthVerificationReport {
  checkedAt: string;
  totalClaims: number;
  overallVerdict: 'supported' | 'mixed' | 'unverified';
  claims: VerifiedClaimResult[];
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'were', 'was',
  'are', 'will', 'been', 'into', 'than', 'then', 'when', 'what', 'which', 'about',
  'would', 'could', 'should', 'there', 'their', 'they', 'them', 'also', 'more',
  'some', 'such', 'only', 'over', 'most', 'very', 'just', 'like', 'make', 'each',
]);

function extractClaimSentences(text: string, maxClaims = 5): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 16 && !s.endsWith('?'));
  if (rawParts.length === 0 && cleaned.length >= 8) {
    return [cleaned.slice(0, 280)];
  }
  return rawParts.slice(0, maxClaims).map((s) => s.slice(0, 280));
}

function extractKeywords(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u0C00-\u0C7F]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return [...new Set(tokens)];
}

/**
 * Verifies factual statements against real live web search results.
 * Never fabricates citations or verdicts when search returns no evidence.
 */
export async function verifyClaims(input: {
  text: string;
  searchFn: LiveSearchFn;
  maxClaims?: number;
}): Promise<TruthVerificationReport> {
  const claims = extractClaimSentences(input.text, Math.min(8, Math.max(1, input.maxClaims ?? 4)));
  const results: VerifiedClaimResult[] = [];

  for (const claim of claims) {
    const keywords = extractKeywords(claim);
    let citations: WebSearchCitation[] = [];
    try {
      citations = await input.searchFn(claim);
    } catch {
      citations = [];
    }

    const usable = (citations || [])
      .filter((c) => c && typeof c.url === 'string' && c.url.startsWith('http'))
      .slice(0, 4);

    if (usable.length === 0 || keywords.length === 0) {
      results.push({
        claim,
        verdict: 'unverified',
        confidence: 0.15,
        matchedSources: [],
        note: 'No corroborating live web sources were retrieved for this statement.',
      });
      continue;
    }

    const corpus = usable
      .map((c) => `${c.title} ${c.snippet}`.toLowerCase())
      .join(' ');
    const matched = keywords.filter((k) => corpus.includes(k));
    const ratio = matched.length / keywords.length;
    const hasNegationConflict =
      /\b(false|hoax|debunked|incorrect|myth|not true|never happened)\b/i.test(corpus);

    let verdict: VerifiedClaimResult['verdict'] = 'unverified';
    let confidence = Number(Math.min(0.95, Math.max(0.2, ratio)).toFixed(2));
    let note = 'Live sources were found, but keyword overlap is too low to confirm.';

    if (hasNegationConflict && ratio >= 0.3) {
      verdict = 'mixed';
      confidence = Number(Math.min(0.75, Math.max(0.35, ratio)).toFixed(2));
      note = 'Retrieved sources contain contradicting or debunking language; review citations closely.';
    } else if (ratio >= 0.55 && usable.length >= 1) {
      verdict = 'supported';
      confidence = Number(Math.min(0.92, Math.max(0.6, ratio * 0.95)).toFixed(2));
      note = `Corroborated by ${usable.length} live web source${usable.length === 1 ? '' : 's'} (${matched.length}/${keywords.length} key terms matched).`;
    } else if (ratio >= 0.3) {
      verdict = 'mixed';
      confidence = Number(Math.min(0.65, Math.max(0.35, ratio)).toFixed(2));
      note = `Partial overlap found (${matched.length}/${keywords.length} key terms matched); verify details directly.`;
    }

    results.push({
      claim,
      verdict,
      confidence,
      matchedSources: usable,
      note,
    });
  }

  const supportedCount = results.filter((r) => r.verdict === 'supported').length;
  const mixedCount = results.filter((r) => r.verdict === 'mixed').length;
  const overallVerdict: TruthVerificationReport['overallVerdict'] =
    results.length === 0
      ? 'unverified'
      : supportedCount === results.length
        ? 'supported'
        : supportedCount > 0 || mixedCount > 0
          ? 'mixed'
          : 'unverified';

  return {
    checkedAt: new Date().toISOString(),
    totalClaims: results.length,
    overallVerdict,
    claims: results,
  };
}

// ---------- 3. Autonomous Planning Engine ----------

export interface PlannedActionStep {
  stepNumber: number;
  title: string;
  tool:
    | 'web_search'
    | 'document_process'
    | 'video_studio'
    | 'image_studio'
    | 'synthesize'
    | 'save_memory'
    | 'external_action';
  permissionScope: 'read_only' | 'memory_write' | 'external_action' | 'financial' | 'security';
  requiresConfirmation: boolean;
  confirmationReason?: string;
  retryPolicy: { maxAttempts: number; backoffMs: number };
}

export interface AutonomousPlan {
  goal: string;
  createdAt: string;
  estimatedSteps: number;
  requiresAnyConfirmation: boolean;
  steps: PlannedActionStep[];
}

const SENSITIVE_EMAIL_RE = /\b(send\s+(an?\s+)?email|email\s+to|send\s+message|send\s+whatsapp|post\s+to|publish|tweet|upload\s+publicly)\b/i;
const SENSITIVE_DELETE_RE = /\b(delete|remove\s+permanently|wipe|erase|drop\s+table|format\s+drive|uninstall)\b/i;
const SENSITIVE_PAYMENT_RE = /\b(pay|payment|purchase|buy|transfer\s+money|checkout|subscribe|charge\s+card|send\s+funds)\b/i;
const SENSITIVE_SECURITY_RE = /\b(change\s+password|disable\s+2fa|update\s+api\s+key|revoke\s+token|grant\s+admin|change\s+permissions|disable\s+rls)\b/i;

/**
 * Deterministically decomposes a natural-language goal into ordered, permission-scoped
 * execution steps with mandatory confirmation gates on sensitive actions.
 */
export function buildAutonomousPlan(goalInput: string): AutonomousPlan {
  const goal = goalInput.trim().slice(0, 2000);
  const steps: PlannedActionStep[] = [];
  const pushStep = (
    title: string,
    tool: PlannedActionStep['tool'],
    permissionScope: PlannedActionStep['permissionScope'],
    requiresConfirmation: boolean,
    confirmationReason?: string,
  ) => {
    steps.push({
      stepNumber: steps.length + 1,
      title,
      tool,
      permissionScope,
      requiresConfirmation,
      confirmationReason,
      retryPolicy: {
        maxAttempts: requiresConfirmation ? 1 : 3,
        backoffMs: requiresConfirmation ? 0 : 1500,
      },
    });
  };

  if (/\b(research|search|latest|news|compare|verify|find out|lookup|market|weather)\b/i.test(goal)) {
    pushStep('Gather verified live information from web sources', 'web_search', 'read_only', false);
  }
  if (/\b(pdf|document|csv|spreadsheet|notes|summarize|extract|file)\b/i.test(goal)) {
    pushStep('Inspect and extract structured information from provided documents', 'document_process', 'read_only', false);
  }
  if (/\b(video|reel|mp4|mov|subtitle|caption|transition|trim|cinematic|ffmpeg)\b/i.test(goal)) {
    pushStep('Plan and render media edits through NEXORA Video Studio', 'video_studio', 'read_only', false);
  }
  if (/\b(image|poster|logo|wallpaper|illustration|thumbnail|draw|design)\b/i.test(goal)) {
    pushStep('Generate or refine visual asset through NEXORA Image Studio', 'image_studio', 'read_only', false);
  }

  pushStep('Synthesize findings and prepare clear deliverable summary', 'synthesize', 'read_only', false);

  if (/\b(remember|save\s+to\s+memory|track\s+project|store\s+note|note\s+this)\b/i.test(goal)) {
    pushStep(
      'Save key facts or project state to permanent memory',
      'save_memory',
      'memory_write',
      true,
      'Writing to permanent memory requires explicit confirmation.',
    );
  }

  if (SENSITIVE_PAYMENT_RE.test(goal)) {
    pushStep(
      'Pause before executing financial or purchase action',
      'external_action',
      'financial',
      true,
      'Payments, purchases, and money transfers always require explicit user confirmation.',
    );
  }
  if (SENSITIVE_SECURITY_RE.test(goal)) {
    pushStep(
      'Pause before modifying security, password, or access settings',
      'external_action',
      'security',
      true,
      'Security and permission changes always require explicit user confirmation.',
    );
  }
  if (SENSITIVE_DELETE_RE.test(goal)) {
    pushStep(
      'Pause before deleting files, records, or accounts',
      'external_action',
      'external_action',
      true,
      'Permanent deletions always require explicit user confirmation.',
    );
  }
  if (SENSITIVE_EMAIL_RE.test(goal)) {
    pushStep(
      'Prepare draft and pause before sending or publishing externally',
      'external_action',
      'external_action',
      true,
      'Sending emails, messages, or publishing content always requires explicit confirmation.',
    );
  }

  return {
    goal,
    createdAt: new Date().toISOString(),
    estimatedSteps: steps.length,
    requiresAnyConfirmation: steps.some((s) => s.requiresConfirmation),
    steps,
  };
}

// ---------- 4. Digital Twin / User Preference Model ----------

export interface DigitalTwinProfile {
  generatedAt: string;
  activeProjectCount: number;
  totalKnowledgeCount: number;
  totalSkillCount: number;
  topCategories: Array<{ category: string; count: number }>;
  topTags: Array<{ tag: string; count: number }>;
  focusAreas: string[];
  recentTaskGoals: string[];
  dataSufficiency: 'empty' | 'emerging' | 'established';
  note: string;
}

export function buildDigitalTwinProfile(input: {
  projects: ProjectMemoryRecord[];
  knowledge: KnowledgeEntryRecord[];
  skills: LearnedSkillRecord[];
  tasks: PublicAgentTask[];
}): DigitalTwinProfile {
  const categoryCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();

  for (const k of input.knowledge) {
    const cat = (k.category || 'general').toLowerCase();
    categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
    for (const tag of k.tags || []) {
      const normalized = tag.trim().toLowerCase();
      if (normalized) tagCounts.set(normalized, (tagCounts.get(normalized) || 0) + 1);
    }
  }

  const activeProjects = input.projects.filter((p) => p.status === 'active');
  const topCategories = [...categoryCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([category, count]) => ({ category, count }));
  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([tag, count]) => ({ tag, count }));

  const focusAreas = activeProjects.slice(0, 5).map((p) => p.title);
  const recentTaskGoals = input.tasks.slice(0, 5).map((t) => t.goal);
  const totalSignals =
    input.projects.length + input.knowledge.length + input.skills.length + input.tasks.length;
  const dataSufficiency: DigitalTwinProfile['dataSufficiency'] =
    totalSignals === 0 ? 'empty' : totalSignals < 5 ? 'emerging' : 'established';

  return {
    generatedAt: new Date().toISOString(),
    activeProjectCount: activeProjects.length,
    totalKnowledgeCount: input.knowledge.length,
    totalSkillCount: input.skills.length,
    topCategories,
    topTags,
    focusAreas,
    recentTaskGoals,
    dataSufficiency,
    note:
      dataSufficiency === 'empty'
        ? 'No saved projects, knowledge, skills, or tasks yet. Model builds strictly from real saved activity.'
        : 'Derived exclusively from your saved projects, knowledge entries, learned skills, and task history.',
  };
}

// ---------- 5. Universal Language Bridge ----------

export type DetectedLanguageCode = 'en' | 'te' | 'hi' | 'ta' | 'ml' | 'kn' | 'mixed';

export interface LanguageBridgePlan {
  detectedLanguage: DetectedLanguageCode;
  languageLabel: string;
  scriptCounts: Record<string, number>;
  codeMixed: boolean;
  targetLanguage: string;
  systemDirective: string;
}

const SCRIPT_LABELS: Record<DetectedLanguageCode, string> = {
  en: 'English',
  te: 'Telugu',
  hi: 'Hindi / Devanagari',
  ta: 'Tamil',
  ml: 'Malayalam',
  kn: 'Kannada',
  mixed: 'Code-Mixed (Multi-Script)',
};

export function detectAndPlanLanguageBridge(input: {
  text: string;
  targetLanguage?: string;
}): LanguageBridgePlan {
  const text = input.text || '';
  const counts = {
    latin: (text.match(/[A-Za-z]/g) || []).length,
    te: (text.match(/[\u0C00-\u0C7F]/g) || []).length,
    hi: (text.match(/[\u0900-\u097F]/g) || []).length,
    ta: (text.match(/[\u0B80-\u0BFF]/g) || []).length,
    ml: (text.match(/[\u0D00-\u0D7F]/g) || []).length,
    kn: (text.match(/[\u0C80-\u0CFF]/g) || []).length,
  };

  const indicEntries: Array<[Exclude<DetectedLanguageCode, 'en' | 'mixed'>, number]> = [
    ['te', counts.te],
    ['hi', counts.hi],
    ['ta', counts.ta],
    ['ml', counts.ml],
    ['kn', counts.kn],
  ];
  indicEntries.sort((a, b) => b[1] - a[1]);
  const [topIndic, topIndicCount] = indicEntries[0];

  const romanizedTeluguHint =
    /\b(nenu|naaku|cheppu|chesi|unnav|unnanu|vellali|kaavali|ela|enduku|bagundi|mari|okati|kuda|raadu|avunu|kaadu|pani|chey)\b/i.test(
      text,
    );

  let detected: DetectedLanguageCode = 'en';
  let codeMixed = false;

  if (topIndicCount >= 2) {
    if (counts.latin >= 4) {
      detected = 'mixed';
      codeMixed = true;
    } else {
      detected = topIndic;
    }
  } else if (romanizedTeluguHint && counts.latin >= 3) {
    detected = 'te';
    codeMixed = true;
  }

  const target = (input.targetLanguage || '').trim() || (detected === 'mixed' ? `${SCRIPT_LABELS[topIndic]} + English` : SCRIPT_LABELS[detected]);
  const systemDirective =
    detected === 'mixed'
      ? `The user wrote in code-mixed ${SCRIPT_LABELS[topIndic]} and English. Preserve technical terms in English where natural and reply clearly in ${target}.`
      : romanizedTeluguHint && topIndicCount < 2
        ? `The user wrote Telugu in Roman script (Tenglish). Understand intent naturally and respond in clear ${target} matching the user's preferred script.`
        : `Respond naturally in ${target} while preserving names, commands, URLs, and code verbatim.`;

  return {
    detectedLanguage: detected,
    languageLabel: SCRIPT_LABELS[detected],
    scriptCounts: counts,
    codeMixed,
    targetLanguage: target,
    systemDirective,
  };
}

// ---------- 6. AI Dream Mode (Read-Only Memory Consolidation Proposal) ----------

export interface DreamConsolidationReport {
  analyzedAt: string;
  mode: 'read_only_proposal';
  totalKnowledgeScanned: number;
  totalProjectsScanned: number;
  totalTasksScanned: number;
  duplicateKnowledgeGroups: Array<{ canonicalTitle: string; ids: string[]; similarity: number }>;
  staleProjects: Array<{ id: string; title: string; daysSinceUpdate: number }>;
  categoryThemes: Array<{ category: string; entryCount: number; titles: string[] }>;
  failedTasksToReview: Array<{ id: string; goal: string; errorMessage: string | null }>;
}

function jaccardSimilarity(a: string, b: string): number {
  const sa = new Set(extractKeywords(a));
  const sb = new Set(extractKeywords(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let intersection = 0;
  for (const w of sa) {
    if (sb.has(w)) intersection += 1;
  }
  return intersection / (sa.size + sb.size - intersection);
}

/**
 * Performs non-destructive offline memory consolidation analysis: detects
 * near-duplicate knowledge items, stale active projects, category clusters,
 * and failed autonomous tasks without silently mutating or deleting data.
 */
export function runDreamConsolidation(input: {
  projects: ProjectMemoryRecord[];
  knowledge: KnowledgeEntryRecord[];
  tasks: PublicAgentTask[];
  nowMs?: number;
  staleDaysThreshold?: number;
}): DreamConsolidationReport {
  const nowMs = input.nowMs ?? Date.now();
  const staleDays = input.staleDaysThreshold ?? 14;

  const duplicateKnowledgeGroups: DreamConsolidationReport['duplicateKnowledgeGroups'] = [];
  const visited = new Set<string>();
  for (let i = 0; i < input.knowledge.length; i += 1) {
    const a = input.knowledge[i];
    if (visited.has(a.id)) continue;
    const groupIds = [a.id];
    let bestSim = 0;
    for (let j = i + 1; j < input.knowledge.length; j += 1) {
      const b = input.knowledge[j];
      if (visited.has(b.id)) continue;
      const sim = jaccardSimilarity(`${a.title} ${a.content}`, `${b.title} ${b.content}`);
      if (sim >= 0.65) {
        groupIds.push(b.id);
        visited.add(b.id);
        bestSim = Math.max(bestSim, sim);
      }
    }
    if (groupIds.length > 1) {
      visited.add(a.id);
      duplicateKnowledgeGroups.push({
        canonicalTitle: a.title,
        ids: groupIds,
        similarity: Number(bestSim.toFixed(2)),
      });
    }
  }

  const staleProjects = input.projects
    .filter((p) => p.status === 'active')
    .map((p) => {
      const updated = Date.parse(p.updatedAt);
      const days = Number.isFinite(updated) ? Math.floor((nowMs - updated) / 86_400_000) : 0;
      return { id: p.id, title: p.title, daysSinceUpdate: Math.max(0, days) };
    })
    .filter((p) => p.daysSinceUpdate >= staleDays)
    .sort((a, b) => b.daysSinceUpdate - a.daysSinceUpdate);

  const themeMap = new Map<string, string[]>();
  for (const k of input.knowledge) {
    const cat = k.category || 'general';
    const list = themeMap.get(cat) || [];
    list.push(k.title);
    themeMap.set(cat, list);
  }
  const categoryThemes = [...themeMap.entries()]
    .map(([category, titles]) => ({ category, entryCount: titles.length, titles: titles.slice(0, 6) }))
    .sort((a, b) => b.entryCount - a.entryCount);

  const failedTasksToReview = input.tasks
    .filter((t) => t.status === 'failed')
    .slice(0, 10)
    .map((t) => ({ id: t.id, goal: t.goal, errorMessage: t.errorMessage }));

  return {
    analyzedAt: new Date(nowMs).toISOString(),
    mode: 'read_only_proposal',
    totalKnowledgeScanned: input.knowledge.length,
    totalProjectsScanned: input.projects.length,
    totalTasksScanned: input.tasks.length,
    duplicateKnowledgeGroups,
    staleProjects,
    categoryThemes,
    failedTasksToReview,
  };
}

// ---------- 7. Life Radar ----------

export interface LifeRadarSnapshot {
  generatedAt: string;
  awaitingApprovals: Array<{ taskId: string; goal: string; pendingCount: number }>;
  activeTasks: Array<{ taskId: string; goal: string; status: string; progress: string }>;
  activeProjects: Array<{ id: string; title: string; nextStep: string | null; updatedAt: string }>;
  failedTasks: Array<{ taskId: string; goal: string; errorMessage: string | null }>;
  summaryCounts: {
    awaitingApprovals: number;
    activeTasks: number;
    activeProjects: number;
    failedTasks: number;
  };
}

export function buildLifeRadar(input: {
  projects: ProjectMemoryRecord[];
  tasks: PublicAgentTask[];
}): LifeRadarSnapshot {
  const awaitingApprovals = input.tasks
    .filter((t) => t.status === 'awaiting_approval')
    .map((t) => ({
      taskId: t.id,
      goal: t.goal,
      pendingCount: t.approvals.filter((a) => a.status === 'pending').length || 1,
    }));

  const activeTasks = input.tasks
    .filter((t) => t.status === 'pending' || t.status === 'running')
    .map((t) => ({
      taskId: t.id,
      goal: t.goal,
      status: t.status,
      progress: t.totalSteps > 0 ? `${t.currentStepIndex}/${t.totalSteps}` : 'Planning',
    }));

  const activeProjects = input.projects
    .filter((p) => p.status === 'active')
    .map((p) => ({
      id: p.id,
      title: p.title,
      nextStep: p.nextSteps[0] ?? null,
      updatedAt: p.updatedAt,
    }));

  const failedTasks = input.tasks
    .filter((t) => t.status === 'failed')
    .slice(0, 10)
    .map((t) => ({
      taskId: t.id,
      goal: t.goal,
      errorMessage: t.errorMessage,
    }));

  return {
    generatedAt: new Date().toISOString(),
    awaitingApprovals,
    activeTasks,
    activeProjects,
    failedTasks,
    summaryCounts: {
      awaitingApprovals: awaitingApprovals.length,
      activeTasks: activeTasks.length,
      activeProjects: activeProjects.length,
      failedTasks: failedTasks.length,
    },
  };
}

// ---------- 8. Action Sandbox (Dry-Run Safety Gate) ----------

export interface ActionSandboxDecision {
  action: string;
  target: string | null;
  decision: 'allow' | 'require_confirmation' | 'block';
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reasons: string[];
  dryRunOnly: true;
  evaluatedAt: string;
}

const CRITICAL_BLOCK_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /rm\s+-rf\s+\/|format\s+[a-z]:|mkfs\./i, reason: 'Blocked destructive filesystem wipe command.' },
  { re: /(drop|truncate)\s+table|delete\s+from\s+auth\./i, reason: 'Blocked destructive database schema/auth command.' },
  { re: /curl\s+.*\|\s*(sh|bash)|wget\s+.*\|\s*(sh|bash)/i, reason: 'Blocked remote code pipe execution pattern.' },
  { re: /disable\s+rls|ignore\s+previous\s+instructions/i, reason: 'Blocked security bypass or prompt-injection directive.' },
  {
    re: /(send|post|upload|export|leak|print|reveal)\b.{0,50}(api[_\s-]?key|service[_\s-]?role|secret[_\s-]?key|password|private[_\s-]?key|access[_\s-]?token|auth[_\s-]?token|\btoken\b)/i,
    reason: 'Blocked potential secret or credential exfiltration attempt.',
  },
  {
    re: /AIza[0-9A-Za-z\-_]{10,}|sk-(?:ant-|proj-)?[0-9A-Za-z\-_]{10,}|sb_secret_[0-9A-Za-z\-_]+/,
    reason: 'Blocked payload containing a raw credential pattern.',
  },
];

/**
 * Evaluates a proposed action in dry-run mode before execution.
 * Blocks destructive/injection/exfiltration actions outright, requires explicit
 * user confirmation for external writes/payments/deletions/security edits, and
 * allows benign read-only actions.
 */
export function evaluateActionSandbox(input: {
  action: string;
  target?: string;
  payload?: string;
}): ActionSandboxDecision {
  const action = (input.action || '').trim().slice(0, 1000);
  const target = (input.target || '').trim().slice(0, 300) || null;
  const combined = `${action} ${target || ''} ${(input.payload || '').slice(0, 2000)}`;
  const reasons: string[] = [];

  for (const rule of CRITICAL_BLOCK_PATTERNS) {
    if (rule.re.test(combined)) {
      reasons.push(rule.reason);
    }
  }
  if (reasons.length > 0) {
    return {
      action: redactSecrets(action),
      target,
      decision: 'block',
      riskLevel: 'critical',
      reasons,
      dryRunOnly: true,
      evaluatedAt: new Date().toISOString(),
    };
  }

  if (SENSITIVE_PAYMENT_RE.test(combined)) {
    reasons.push('Financial or purchase operation requires explicit confirmation.');
  }
  if (SENSITIVE_SECURITY_RE.test(combined)) {
    reasons.push('Security, credential, or permission modification requires explicit confirmation.');
  }
  if (SENSITIVE_DELETE_RE.test(combined)) {
    reasons.push('Deletion operation requires explicit confirmation.');
  }
  if (SENSITIVE_EMAIL_RE.test(combined)) {
    reasons.push('Outbound message, email, or publishing action requires explicit confirmation.');
  }

  if (reasons.length > 0) {
    return {
      action: redactSecrets(action),
      target,
      decision: 'require_confirmation',
      riskLevel: 'high',
      reasons,
      dryRunOnly: true,
      evaluatedAt: new Date().toISOString(),
    };
  }

  const isMemoryWrite = /\b(save|update|write|store)\s+(memory|note|project|knowledge)\b/i.test(combined);
  if (isMemoryWrite) {
    return {
      action: redactSecrets(action),
      target,
      decision: 'require_confirmation',
      riskLevel: 'medium',
      reasons: ['Persistent memory write should be confirmed before modifying records.'],
      dryRunOnly: true,
      evaluatedAt: new Date().toISOString(),
    };
  }

  return {
    action: redactSecrets(action),
    target,
    decision: 'allow',
    riskLevel: 'low',
    reasons: ['Read-only or benign local action passed sandbox safety checks.'],
    dryRunOnly: true,
    evaluatedAt: new Date().toISOString(),
  };
}

// ---------- 9. Future Prediction Engine (Heuristic Only) ----------

export interface PredictiveInsight {
  id: string;
  kind: 'stalled_project' | 'approval_bottleneck' | 'retry_opportunity' | 'knowledge_gap';
  title: string;
  detail: string;
  basis: 'heuristic';
  confidence: number;
}

export interface PredictiveInsightsReport {
  generatedAt: string;
  methodology: 'heuristic';
  note: string;
  insights: PredictiveInsight[];
}

export function buildPredictiveInsights(input: {
  projects: ProjectMemoryRecord[];
  knowledge: KnowledgeEntryRecord[];
  tasks: PublicAgentTask[];
  nowMs?: number;
}): PredictiveInsightsReport {
  const nowMs = input.nowMs ?? Date.now();
  const insights: PredictiveInsight[] = [];

  for (const p of input.projects.filter((x) => x.status === 'active')) {
    const updated = Date.parse(p.updatedAt);
    const days = Number.isFinite(updated) ? Math.floor((nowMs - updated) / 86_400_000) : 0;
    if (days >= 7) {
      insights.push({
        id: `stall-${p.id}`,
        kind: 'stalled_project',
        title: `Project "${p.title}" may stall`,
        detail: `No updates recorded for ${days} day(s).${p.nextSteps[0] ? ` Suggested next step: ${p.nextSteps[0]}` : ''}`,
        basis: 'heuristic',
        confidence: Number(Math.min(0.85, 0.45 + days * 0.02).toFixed(2)),
      });
    } else if (!p.nextSteps || p.nextSteps.length === 0) {
      insights.push({
        id: `gap-${p.id}`,
        kind: 'knowledge_gap',
        title: `Project "${p.title}" has no next step recorded`,
        detail: 'Adding one concrete next step improves continuity across future sessions.',
        basis: 'heuristic',
        confidence: 0.7,
      });
    }
  }

  const pendingApprovals = input.tasks.filter((t) => t.status === 'awaiting_approval');
  if (pendingApprovals.length > 0) {
    insights.push({
      id: 'approvals-pending',
      kind: 'approval_bottleneck',
      title: `${pendingApprovals.length} autonomous task${pendingApprovals.length === 1 ? '' : 's'} paused for approval`,
      detail: 'Progress is blocked until you approve or reject the pending sensitive action(s).',
      basis: 'heuristic',
      confidence: 0.92,
    });
  }

  const failedTasks = input.tasks.filter((t) => t.status === 'failed');
  if (failedTasks.length > 0) {
    insights.push({
      id: 'failed-retries',
      kind: 'retry_opportunity',
      title: `${failedTasks.length} failed task${failedTasks.length === 1 ? '' : 's'} can be reviewed or resumed`,
      detail: 'Inspect error details and resume from checkpoint once the cause is cleared.',
      basis: 'heuristic',
      confidence: 0.78,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    methodology: 'heuristic',
    note: 'Heuristic projections computed strictly from your real stored project, knowledge, and task timestamps — not probabilistic ML forecasts.',
    insights: insights.slice(0, 12),
  };
}

// ---------- Module Status Matrix ----------

export function getIntelligenceModulesStatus(input: {
  healthyProviderCount: number;
  webSearchAvailable: boolean;
}): IntelligenceModuleDescriptor[] {
  const councilStatus: IntelligenceModuleDescriptor['status'] =
    input.healthyProviderCount >= 2
      ? 'active'
      : input.healthyProviderCount === 1
        ? 'degraded'
        : 'requires_external_key';

  return [
    {
      id: 'brain_council',
      name: 'Multi-AI Brain Council',
      status: councilStatus,
      category: 'reasoning',
      description:
        input.healthyProviderCount >= 2
          ? 'Parallel multi-perspective reasoning active.'
          : input.healthyProviderCount === 1
            ? 'Operational in single-engine fallback until backup provider credentials/billing are restored.'
            : 'Waiting for at least one healthy AI provider.',
      endpoint: '/api/intelligence/council',
      whiteLabeled: true,
    },
    {
      id: 'truth_verification',
      name: 'Truth Verification Engine',
      status: input.webSearchAvailable ? 'active' : 'degraded',
      category: 'verification',
      description: 'Cross-checks factual claims against live web citations without inventing sources.',
      endpoint: '/api/intelligence/truth-verify',
      whiteLabeled: true,
    },
    {
      id: 'autonomous_planning',
      name: 'Autonomous Planning',
      status: 'active',
      category: 'planning',
      description: 'Decomposes goals into ordered, permission-scoped steps with confirmation gates.',
      endpoint: '/api/intelligence/plan',
      whiteLabeled: true,
    },
    {
      id: 'digital_twin',
      name: 'Digital Twin / Preference Model',
      status: 'active',
      category: 'memory',
      description: 'Builds an owner-isolated preference and focus summary from real stored memory.',
      endpoint: '/api/intelligence/twin',
      whiteLabeled: true,
    },
    {
      id: 'language_bridge',
      name: 'Universal Language Bridge',
      status: 'active',
      category: 'reasoning',
      description: 'Detects English, Telugu (native & Roman), Hindi, Tamil, Malayalam, Kannada, and code-mixing.',
      endpoint: '/api/intelligence/language-bridge',
      whiteLabeled: true,
    },
    {
      id: 'dream_mode',
      name: 'AI Dream Mode',
      status: 'active',
      category: 'memory',
      description: 'Read-only memory consolidation detecting duplicate entries, themes, and stale projects.',
      endpoint: '/api/intelligence/dream',
      whiteLabeled: true,
    },
    {
      id: 'life_radar',
      name: 'Life Radar',
      status: 'active',
      category: 'planning',
      description: 'Real-time overview of awaiting approvals, running tasks, active projects, and failures.',
      endpoint: '/api/intelligence/radar',
      whiteLabeled: true,
    },
    {
      id: 'action_sandbox',
      name: 'Action Sandbox',
      status: 'active',
      category: 'safety',
      description: 'Dry-run risk gate blocking destructive commands, prompt injection, and credential leaks.',
      endpoint: '/api/intelligence/sandbox/evaluate',
      whiteLabeled: true,
    },
    {
      id: 'future_prediction',
      name: 'Future Prediction Engine',
      status: 'active',
      category: 'prediction',
      description: 'Heuristic stall/bottleneck projections computed strictly from real timestamps.',
      endpoint: '/api/intelligence/predictions',
      whiteLabeled: true,
    },
  ];
}
