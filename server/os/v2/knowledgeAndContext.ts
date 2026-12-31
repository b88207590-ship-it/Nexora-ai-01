import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMemoryRecord } from '../../brain/brainEngine.ts';
import { inspectUrlSecurity } from '../securityGuardian.ts';

function ensureSafePath(dirPath: string, fileName: string): string {
  const base = path.resolve(dirPath);
  const full = path.resolve(base, fileName);
  if (!full.startsWith(base + path.sep)) throw new Error('Invalid store path.');
  return full;
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.trim() ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(dirPath: string, filePath: string, data: unknown): void {
  fs.mkdirSync(dirPath, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function tokenize(text: string): Set<string> {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9\u0C00-\u0C7F]+/)
      .filter((t) => t.length >= 3),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hits = 0;
  for (const t of a) if (b.has(t)) hits += 1;
  return hits / (a.size + b.size - hits);
}

// =============================================================================
// 1. ADAPTIVE INTELLIGENCE ENGINE
// Feedback-driven preference & strategy optimization (NEVER modifies model weights)
// =============================================================================

export interface PreferenceProfileVersion {
  version: number;
  responseFormat: 'concise' | 'balanced' | 'detailed' | 'structured_bullets';
  preferredLanguage: 'auto' | 'en' | 'te' | 'hi';
  tone: 'direct' | 'warm' | 'technical';
  approvedPreferences: string[];
  updatedAt: string;
  note: string;
}

export interface StrategyOutcomeRecord {
  id: string;
  ownerKey: string;
  strategyKey: string;
  succeeded: boolean;
  rating: number | null; // 1..5
  feedbackNote: string | null;
  createdAt: string;
}

interface AdaptiveStoreData {
  profiles: Record<string, PreferenceProfileVersion[]>;
  outcomes: StrategyOutcomeRecord[];
}

export class AdaptiveIntelligenceEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private data: AdaptiveStoreData;

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'v2_adaptive.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.data = readJson<AdaptiveStoreData>(this.filePath, { profiles: {}, outcomes: [] });
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.data);
  }

  getActiveProfile(ownerKey: string): PreferenceProfileVersion {
    const versions = this.data.profiles[ownerKey];
    if (versions && versions.length > 0) {
      return structuredClone(versions[versions.length - 1]);
    }
    return {
      version: 1,
      responseFormat: 'balanced',
      preferredLanguage: 'auto',
      tone: 'warm',
      approvedPreferences: [],
      updatedAt: new Date().toISOString(),
      note: 'Default baseline profile (no model weights modified).',
    };
  }

  getProfileHistory(ownerKey: string): PreferenceProfileVersion[] {
    return (this.data.profiles[ownerKey] || []).map((v) => structuredClone(v));
  }

  updateApprovedProfile(
    ownerKey: string,
    patch: Partial<Omit<PreferenceProfileVersion, 'version' | 'updatedAt'>>,
  ): PreferenceProfileVersion {
    const current = this.getActiveProfile(ownerKey);
    const next: PreferenceProfileVersion = {
      version: current.version + 1,
      responseFormat: patch.responseFormat || current.responseFormat,
      preferredLanguage: patch.preferredLanguage || current.preferredLanguage,
      tone: patch.tone || current.tone,
      approvedPreferences: Array.isArray(patch.approvedPreferences)
        ? patch.approvedPreferences.map((p) => String(p).trim().slice(0, 140)).filter(Boolean).slice(0, 20)
        : current.approvedPreferences,
      updatedAt: new Date().toISOString(),
      note: String(patch.note || 'Updated user-approved preference profile.').slice(0, 220),
    };
    const list = this.data.profiles[ownerKey] || [];
    list.push(next);
    if (list.length > 20) list.splice(0, list.length - 20);
    this.data.profiles[ownerKey] = list;
    this.save();
    return structuredClone(next);
  }

  recordFeedback(
    ownerKey: string,
    input: {
      strategyKey: string;
      succeeded: boolean;
      rating?: number;
      feedbackNote?: string;
    },
  ): StrategyOutcomeRecord {
    const rec: StrategyOutcomeRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      strategyKey: String(input.strategyKey || 'general').trim().slice(0, 80),
      succeeded: Boolean(input.succeeded),
      rating:
        typeof input.rating === 'number' && Number.isFinite(input.rating)
          ? Math.max(1, Math.min(5, Math.round(input.rating)))
          : null,
      feedbackNote: input.feedbackNote ? String(input.feedbackNote).trim().slice(0, 300) : null,
      createdAt: new Date().toISOString(),
    };
    this.data.outcomes.unshift(rec);
    if (this.data.outcomes.length > 500) this.data.outcomes.length = 500;
    this.save();
    return structuredClone(rec);
  }

  getStrategyStats(ownerKey: string): Array<{
    strategyKey: string;
    attempts: number;
    successRate: number;
    avgRating: number | null;
    recommendation: 'prefer' | 'neutral' | 'review';
  }> {
    const byKey = new Map<string, StrategyOutcomeRecord[]>();
    for (const o of this.data.outcomes) {
      if (o.ownerKey !== ownerKey) continue;
      const arr = byKey.get(o.strategyKey) || [];
      arr.push(o);
      byKey.set(o.strategyKey, arr);
    }
    return [...byKey.entries()].map(([strategyKey, items]) => {
      const ok = items.filter((i) => i.succeeded).length;
      const successRate = Number((ok / items.length).toFixed(2));
      const rated = items.filter((i) => i.rating !== null);
      const avgRating =
        rated.length > 0
          ? Number((rated.reduce((s, r) => s + (r.rating || 0), 0) / rated.length).toFixed(2))
          : null;
      const recommendation =
        successRate >= 0.75 && (avgRating === null || avgRating >= 3.8)
          ? 'prefer'
          : successRate < 0.5 || (avgRating !== null && avgRating <= 2.4)
            ? 'review'
            : 'neutral';
      return { strategyKey, attempts: items.length, successRate, avgRating, recommendation };
    });
  }

  buildPromptAdaptationHint(ownerKey: string): string {
    const profile = this.getActiveProfile(ownerKey);
    const lines = [
      `Response format preference: ${profile.responseFormat}; tone: ${profile.tone}; language: ${profile.preferredLanguage}.`,
    ];
    if (profile.approvedPreferences.length > 0) {
      lines.push(`User-approved preferences: ${profile.approvedPreferences.join('; ')}.`);
    }
    return lines.join(' ');
  }
}

// =============================================================================
// 2. CONTEXT OPTIMIZATION ENGINE
// Compresses long conversations while preserving instructions, decisions & projects
// =============================================================================

export interface ContextMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface OptimizedContextResult {
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  tokensSaved: number;
  compressionRatio: number;
  preservedDecisions: string[];
  relevantProjects: Array<{ id: string; title: string; nextStep: string | null }>;
  compressedSummary: string;
  recentMessages: ContextMessage[];
}

export function estimateTokens(text: string): number {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  // Conservative cross-script heuristic (~4 chars/token English, denser for Indic scripts)
  const indicChars = (clean.match(/[\u0900-\u0DFF]/g) || []).length;
  const otherChars = clean.length - indicChars;
  return Math.max(1, Math.ceil(otherChars / 4 + indicChars / 1.8));
}

export class ContextOptimizationEngine {
  optimize(input: {
    messages: ContextMessage[];
    query: string;
    projects?: ProjectMemoryRecord[];
    maxTokenBudget?: number;
    keepRecentCount?: number;
  }): OptimizedContextResult {
    const maxBudget = Math.max(200, input.maxTokenBudget ?? 2400);
    const keepRecent = Math.max(2, Math.min(12, input.keepRecentCount ?? 6));
    const allMessages = Array.isArray(input.messages) ? input.messages : [];
    const tokensBefore = allMessages.reduce((sum, m) => sum + estimateTokens(m.content), 0);

    const decisionRe = /\b(decided|decision|must|always|never|prefer|requirement|deadline|approved|remember|నిర్ణయం|తప్పనిసరి)\b/i;
    const preservedDecisions: string[] = [];

    const older = allMessages.length > keepRecent ? allMessages.slice(0, -keepRecent) : [];
    let recent = allMessages.length > keepRecent ? allMessages.slice(-keepRecent) : [...allMessages];

    for (const msg of older) {
      const sentences = msg.content.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim());
      for (const s of sentences) {
        if (s.length >= 12 && decisionRe.test(s) && preservedDecisions.length < 10) {
          preservedDecisions.push(s.slice(0, 180));
        }
      }
    }

    const qTokens = tokenize(input.query);
    const relevantProjects = (input.projects || [])
      .map((p) => ({
        project: p,
        score: jaccard(qTokens, tokenize(`${p.title} ${p.summary} ${p.nextSteps.join(' ')}`)),
      }))
      .filter((x) => x.score > 0 || x.project.status === 'active')
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((x) => ({
        id: x.project.id,
        title: x.project.title,
        nextStep: x.project.nextSteps[0] || null,
      }));

    // Compress older messages into a tight semantic synopsis
    const olderKeySnippets = older
      .slice(-8)
      .map((m) => `${m.role}: ${m.content.replace(/\s+/g, ' ').trim().slice(0, 110)}`);
    let compressedSummary = olderKeySnippets.join(' | ');
    if (compressedSummary.length > 900) {
      compressedSummary = `${compressedSummary.slice(0, 897)}...`;
    }

    // Trim oldest recent messages only if still above token budget
    const calcAfter = () =>
      estimateTokens(compressedSummary) +
      estimateTokens(preservedDecisions.join('\n')) +
      recent.reduce((sum, m) => sum + estimateTokens(m.content), 0);

    while (calcAfter() > maxBudget && recent.length > 2) {
      recent = recent.slice(1);
    }

    const tokensAfter = calcAfter();
    const tokensSaved = Math.max(0, tokensBefore - tokensAfter);
    const compressionRatio =
      tokensBefore > 0 ? Number((tokensAfter / tokensBefore).toFixed(2)) : 1;

    return {
      estimatedTokensBefore: tokensBefore,
      estimatedTokensAfter: tokensAfter,
      tokensSaved,
      compressionRatio,
      preservedDecisions,
      relevantProjects,
      compressedSummary,
      recentMessages: recent,
    };
  }
}

// =============================================================================
// 3. KNOWLEDGE ACQUISITION ENGINE
// Authorized imports, structured extraction, deduplication, semantic search & freshness
// =============================================================================

export interface KnowledgeDocumentRecord {
  id: string;
  ownerKey: string;
  title: string;
  sourceLabel: string;
  sourceUrl: string | null;
  contentHash: string;
  contentPreview: string;
  tokens: string[];
  structuredFacts: string[];
  freshnessDays: number;
  importedAt: string;
  updatedAt: string;
}

export class KnowledgeAcquisitionEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private docs: KnowledgeDocumentRecord[];

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'v2_knowledge.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.docs = readJson<KnowledgeDocumentRecord[]>(this.filePath, []);
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.docs);
  }

  importAuthorizedDocument(
    ownerKey: string,
    input: {
      title: string;
      content: string;
      sourceLabel: string;
      sourceUrl?: string | null;
      freshnessDays?: number;
    },
  ): { status: 'imported' | 'duplicate' | 'blocked'; doc?: KnowledgeDocumentRecord; duplicateOfId?: string; reason?: string } {
    const title = String(input.title || '').trim().slice(0, 160);
    const content = String(input.content || '').trim().slice(0, 50_000);
    if (!title || !content) {
      return { status: 'blocked', reason: 'Title and content are required.' };
    }
    if (input.sourceUrl) {
      const check = inspectUrlSecurity(input.sourceUrl);
      if (!check.safe) {
        return { status: 'blocked', reason: check.reasons[0] || 'Source URL failed safety check.' };
      }
    }

    const hash = crypto.createHash('sha256').update(content).digest('hex');
    const exactDup = this.docs.find((d) => d.ownerKey === ownerKey && d.contentHash === hash);
    if (exactDup) {
      return {
        status: 'duplicate',
        duplicateOfId: exactDup.id,
        reason: `Identical content already indexed under "${exactDup.title}".`,
      };
    }

    const tokens = [...tokenize(`${title} ${content}`)].slice(0, 200);
    const tokenSet = new Set(tokens);
    const nearDup = this.docs.find(
      (d) => d.ownerKey === ownerKey && jaccard(tokenSet, new Set(d.tokens)) >= 0.85,
    );
    if (nearDup) {
      return {
        status: 'duplicate',
        duplicateOfId: nearDup.id,
        reason: `Near-duplicate content already exists under "${nearDup.title}".`,
      };
    }

    const structuredFacts = content
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 20 && s.length <= 240)
      .slice(0, 8);

    const now = new Date().toISOString();
    const doc: KnowledgeDocumentRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      title,
      sourceLabel: String(input.sourceLabel || 'User uploaded').trim().slice(0, 120),
      sourceUrl: input.sourceUrl ? String(input.sourceUrl).trim() : null,
      contentHash: hash,
      contentPreview: content.slice(0, 3000),
      tokens,
      structuredFacts,
      freshnessDays: Math.min(365, Math.max(1, Number(input.freshnessDays ?? 30))),
      importedAt: now,
      updatedAt: now,
    };
    this.docs.unshift(doc);
    if (this.docs.length > 300) this.docs.length = 300;
    this.save();
    return { status: 'imported', doc: structuredClone(doc) };
  }

  searchSemantic(ownerKey: string, query: string, limit = 5): Array<{
    doc: KnowledgeDocumentRecord;
    score: number;
    stale: boolean;
  }> {
    const qTokens = tokenize(query);
    const nowMs = Date.now();
    return this.docs
      .filter((d) => d.ownerKey === ownerKey)
      .map((d) => {
        const score = Number(jaccard(qTokens, new Set(d.tokens)).toFixed(3));
        const ageDays = (nowMs - Date.parse(d.updatedAt)) / 86_400_000;
        return { doc: structuredClone(d), score, stale: ageDays > d.freshnessDays };
      })
      .filter((x) => x.score > 0 || !query.trim())
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(20, Math.max(1, limit)));
  }

  listOutdated(ownerKey: string): KnowledgeDocumentRecord[] {
    const nowMs = Date.now();
    return this.docs
      .filter((d) => d.ownerKey === ownerKey && (nowMs - Date.parse(d.updatedAt)) / 86_400_000 > d.freshnessDays)
      .map((d) => structuredClone(d));
  }

  listDocuments(ownerKey: string): KnowledgeDocumentRecord[] {
    return this.docs.filter((d) => d.ownerKey === ownerKey).map((d) => structuredClone(d));
  }
}

// =============================================================================
// 4. SOURCE INTELLIGENCE ENGINE
// Provenance, reliability scoring, freshness, conflict detection & facts vs assumptions
// =============================================================================

export interface SourceReference {
  id: string;
  url: string | null;
  title: string;
  claim: string;
  kind: 'verified_fact' | 'reported_claim' | 'assumption';
  reliabilityScore: number; // 0..1
  freshness: 'fresh' | 'aging' | 'stale' | 'unknown';
  retrievedAt: string;
}

export interface SourceEvaluationReport {
  evaluatedAt: string;
  sources: SourceReference[];
  conflictsDetected: Array<{ topic: string; sourceA: string; sourceB: string; note: string }>;
  factCount: number;
  assumptionCount: number;
  averageReliability: number;
}

const HIGH_TRUST_DOMAIN_RE = /\.(gov|edu|ac\.uk|who\.int|ietf\.org|w3\.org)$/i;
const REPUTABLE_DOMAIN_RE = /(wikipedia\.org|reuters\.com|apnews\.com|bbc\.com|bbc\.co\.uk|docs\.|developer\.mozilla\.org|github\.com|arxiv\.org|nature\.com|supabase\.com)/i;

export function scoreSourceReliability(url: string | null, hasCorroboration: boolean): number {
  let score = 0.45;
  if (!url) return hasCorroboration ? 0.6 : 0.35;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (HIGH_TRUST_DOMAIN_RE.test(host)) score = 0.92;
    else if (REPUTABLE_DOMAIN_RE.test(host)) score = 0.8;
    else if (url.startsWith('https://')) score = 0.62;
    else score = 0.42;
  } catch {
    score = 0.3;
  }
  if (hasCorroboration) score = Math.min(0.98, score + 0.08);
  return Number(score.toFixed(2));
}

export class SourceIntelligenceEngine {
  evaluateSources(
    inputs: Array<{
      url?: string | null;
      title: string;
      claim: string;
      retrievedAt?: string;
      kind?: SourceReference['kind'];
    }>,
    nowMs = Date.now(),
  ): SourceEvaluationReport {
    const sources: SourceReference[] = inputs.map((item) => {
      const url = item.url ? String(item.url).trim() : null;
      const retrievedAt = item.retrievedAt || new Date(nowMs).toISOString();
      const ageDays = (nowMs - Date.parse(retrievedAt)) / 86_400_000;
      const freshness: SourceReference['freshness'] = !Number.isFinite(ageDays)
        ? 'unknown'
        : ageDays <= 7
          ? 'fresh'
          : ageDays <= 30
            ? 'aging'
            : 'stale';
      const reliabilityScore = scoreSourceReliability(url, false);
      const kind: SourceReference['kind'] =
        item.kind ||
        (!url
          ? 'assumption'
          : reliabilityScore >= 0.75
            ? 'verified_fact'
            : 'reported_claim');
      return {
        id: crypto.randomUUID(),
        url,
        title: String(item.title || 'Unnamed source').slice(0, 140),
        claim: String(item.claim || '').slice(0, 400),
        kind,
        reliabilityScore,
        freshness,
        retrievedAt,
      };
    });

    // Detect negation conflicts across sources sharing >= 2 topic tokens
    const conflictsDetected: SourceEvaluationReport['conflictsDetected'] = [];
    const negRe = /\b(not|never|false|denied|canceled|delayed|no longer|failed|impossible|unlikely)\b/i;
    for (let i = 0; i < sources.length; i += 1) {
      const aTokens = tokenize(sources[i].claim);
      for (let j = i + 1; j < sources.length; j += 1) {
        const bTokens = tokenize(sources[j].claim);
        let shared = 0;
        for (const t of aTokens) if (bTokens.has(t)) shared += 1;
        if (shared >= 2 && negRe.test(sources[i].claim) !== negRe.test(sources[j].claim)) {
          conflictsDetected.push({
            topic: sources[i].title,
            sourceA: sources[i].title,
            sourceB: sources[j].title,
            note: 'These sources make potentially contradicting statements on the same topic; verify primary documentation.',
          });
        }
      }
    }

    const avgRel =
      sources.length > 0
        ? Number((sources.reduce((s, x) => s + x.reliabilityScore, 0) / sources.length).toFixed(2))
        : 0;

    return {
      evaluatedAt: new Date(nowMs).toISOString(),
      sources,
      conflictsDetected,
      factCount: sources.filter((s) => s.kind === 'verified_fact').length,
      assumptionCount: sources.filter((s) => s.kind === 'assumption').length,
      averageReliability: avgRel,
    };
  }
}
