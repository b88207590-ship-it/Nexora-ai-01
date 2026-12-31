import crypto from 'node:crypto';
import type {
  ConversationMessageRecord,
  ConversationSummaryRecord,
  MemoryCandidate,
  MemoryModality,
  MemoryType,
  QueryAnalysis,
  UserMemoryRecord,
  WorkingMemoryBundle,
} from './types.ts';

const VALID_MEMORY_TYPES = new Set<MemoryType>(['short_term', 'long_term', 'episodic', 'working']);

export function isValidMemoryType(value: unknown): value is MemoryType {
  return typeof value === 'string' && VALID_MEMORY_TYPES.has(value as MemoryType);
}

/**
 * Redacts API keys, JWTs, bearer tokens, passwords, and private credentials
 * before any text is stored in permanent memory or embedded.
 */
export function scrubSensitiveMemoryText(raw: string): string {
  if (!raw) return '';
  return raw
    // JWT tokens (header.payload.signature)
    .replace(/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/g, '[redacted-token]')
    // Google / Gemini keys
    .replace(/\bAIza[0-9A-Za-z\-_]{16,}\b/g, '[redacted-key]')
    // OpenAI / Anthropic / similar secret keys
    .replace(/\bsk-(?:ant-|proj-|live-|test-)?[0-9A-Za-z\-_]{12,}\b/g, '[redacted-key]')
    // Supabase keys
    .replace(/\bsb_(?:secret|publishable)_[0-9A-Za-z\-_]{8,}\b/g, '[redacted-key]')
    // GitHub / Stripe / Slack / generic tokens
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|xoxb|xoxp|xoxa)_[0-9A-Za-z\-_]{12,}\b/g, '[redacted-token]')
    // Authorization Bearer headers
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, '$1[redacted-token]')
    // Inline credential assignments (password=..., api_key: ..., secret=...)
    .replace(
      /\b(password|passwd|pwd|api[_\s-]?key|secret[_\s-]?key|access[_\s-]?token|service[_\s-]?role[_\s-]?key|private[_\s-]?key)\b(\s*[:=]\s*)(["']?)[^\s"',;]{4,}\3/gi,
      '$1$2[redacted]',
    )
    // Basic card-number-like sequences (13-19 digits with optional spaces/dashes)
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 ? '[redacted-number]' : match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeMemoryText(raw: string): string {
  return scrubSensitiveMemoryText(raw)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s:.\-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeMemoryKey(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_.\-:]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 64);
  return cleaned || null;
}

export function sanitizeCategory(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return 'general';
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  return cleaned || 'general';
}

export function computeMemoryDedupeHash(
  userId: string,
  category: string,
  memoryKey: string | null | undefined,
  content: string,
): string {
  const safeCat = sanitizeCategory(category);
  const safeKey = sanitizeMemoryKey(memoryKey);
  // Keyed memories dedupe on (userId, category, memoryKey) so updates replace old values cleanly
  const basis = safeKey
    ? `${userId}|key|${safeCat}|${safeKey}`
    : `${userId}|text|${safeCat}|${normalizeMemoryText(content)}`;
  return crypto.createHash('sha256').update(basis, 'utf8').digest('hex');
}

export type MemoryUpsertAction =
  | { action: 'insert' }
  | { action: 'skip'; reason: string }
  | { action: 'update'; targetId: string; mergedImportance: number; mergedConfidence: number };

function tokenJaccardSimilarity(a: string, b: string): number {
  const tokensA = new Set(normalizeMemoryText(a).split(' ').filter((t) => t.length >= 2));
  const tokensB = new Set(normalizeMemoryText(b).split(' ').filter((t) => t.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function decideMemoryUpsertAction(
  existingList: UserMemoryRecord[],
  candidate: MemoryCandidate,
): MemoryUpsertAction {
  const candNorm = normalizeMemoryText(candidate.content);
  const candKey = sanitizeMemoryKey(candidate.memoryKey);
  const candCat = sanitizeCategory(candidate.category);

  for (const existing of existingList) {
    const existKey = sanitizeMemoryKey(existing.memory_key);
    const existCat = sanitizeCategory(existing.category);
    const existNorm = normalizeMemoryText(existing.content);

    // Exact same content already stored
    if (existNorm === candNorm && existCat === candCat) {
      return { action: 'skip', reason: 'duplicate_content' };
    }

    // Same stable slot key (e.g., user.name, preference.language) — update if value changed
    if (candKey && existKey && candKey === existKey && existCat === candCat) {
      return {
        action: 'update',
        targetId: existing.id,
        mergedImportance: Math.max(existing.importance || 5, candidate.importance),
        mergedConfidence: Math.max(existing.confidence || 0.7, candidate.confidence),
      };
    }

    // Near-duplicate phrasing in same category & type
    if (existCat === candCat && existing.memory_type === candidate.memoryType) {
      const sim = tokenJaccardSimilarity(existNorm, candNorm);
      if (sim >= 0.85) {
        if (candidate.content.length > existing.content.length + 10 || candidate.importance > existing.importance) {
          return {
            action: 'update',
            targetId: existing.id,
            mergedImportance: Math.max(existing.importance || 5, candidate.importance),
            mergedConfidence: Math.max(existing.confidence || 0.7, candidate.confidence),
          };
        }
        return { action: 'skip', reason: 'near_duplicate' };
      }
    }
  }

  return { action: 'insert' };
}

/**
 * Fast, deterministic memory extraction supporting both English and Telugu.
 * Used immediately as a fallback or merged with LLM-based extraction so key facts
 * are captured even when an extraction model call is unavailable.
 */
export function extractHeuristicMemories(
  userText: string,
  assistantText: string,
  modality: MemoryModality = 'text',
  options?: { conversationId?: string | null; provider?: string | null; now?: Date },
): MemoryCandidate[] {
  const safeUser = scrubSensitiveMemoryText(userText || '');
  const nowIso = (options?.now || new Date()).toISOString();
  if (!safeUser || safeUser.length < 4) return [];

  const candidates: MemoryCandidate[] = [];
  const push = (
    memoryType: MemoryType,
    category: string,
    content: string,
    importance: number,
    confidence: number,
    memoryKey?: string | null,
    eventDate?: string | null,
  ) => {
    const cleaned = scrubSensitiveMemoryText(content).slice(0, 600);
    if (!cleaned || cleaned.length < 4) return;
    candidates.push({
      memoryType,
      category,
      memoryKey: memoryKey || null,
      content: cleaned,
      importance: Math.min(10, Math.max(1, Math.round(importance))),
      confidence: Math.min(1, Math.max(0.1, confidence)),
      sourceModality: modality,
      sourceProvider: options?.provider || null,
      sourceConversationId: options?.conversationId || null,
      eventDate: eventDate || null,
    });
  };

  // 1. User identity / name (English + Telugu)
  const nameMatchEn = safeUser.match(
    /\b(?:my name is|call me|i am named|i'm named)\s+([A-Za-z][A-Za-z .'-]{1,40})/i,
  );
  if (nameMatchEn) {
    const name = nameMatchEn[1].replace(/[.,!?]+$/, '').trim();
    if (name && !/^(here|looking|asking|trying|building|a|the)$/i.test(name)) {
      push('long_term', 'profile', `User's name is ${name}.`, 10, 0.96, 'user_name');
    }
  }
  const nameMatchTe = safeUser.match(/నా పేరు\s+([^\s,.!?]{2,35})/);
  if (nameMatchTe) {
    push('long_term', 'profile', `User's name is ${nameMatchTe[1].trim()}.`, 10, 0.95, 'user_name');
  }

  // 2. Explicit "remember this" instructions (English + Telugu)
  if (/\b(?:remember (?:this|that)|don't forget|never forget|keep in mind|always remember|note that)\b/i.test(safeUser)) {
    const fact = safeUser
      .replace(/^(?:please\s+)?(?:remember (?:this|that)|don't forget|never forget|keep in mind|always remember|note that)[:\s,-]*/i, '')
      .trim();
    push('long_term', 'instruction', fact || safeUser, 9, 0.92);
  }
  if (/(గుర్తుంచుకో|మర్చిపోకు|మరచిపోవద్దు|నోట్ చేసుకో)/.test(safeUser)) {
    push('long_term', 'instruction', safeUser, 9, 0.92);
  }

  // 3. Language, style & design preferences (English + Telugu)
  const prefPatterns = [
    /\b(?:i prefer|always reply in|respond in|speak in|use telugu|use english|use hindi|keep responses? (?:short|concise|detailed))\b/i,
    /(తెలుగులో చెప్పు|తెలుగులో మాట్లాడు|షార్ట్ గా చెప్పు|వివరంగా చెప్పు|నాకు .* ఇష్టం)/,
  ];
  for (const pat of prefPatterns) {
    if (pat.test(safeUser)) {
      const isLang = /telugu|english|hindi|తెలుగులో/i.test(safeUser);
      push(
        'long_term',
        'preference',
        `User preference: ${safeUser}`,
        8,
        0.88,
        isLang ? 'language_preference' : null,
      );
      break;
    }
  }

  // 3b. Design settings & UI branding preferences
  if (
    /\b(?:color palette|colour palette|dark mode|light mode|glassmorphism|theme|font|branding|palette|#[0-9a-f]{6})\b/i.test(
      safeUser,
    )
  ) {
    push('long_term', 'design_setting', safeUser, 7, 0.82);
  }

  // 4. Ongoing projects, tech stack, relationships & API decisions
  if (
    /\b(?:my project|i am building|i'm building|we are building|we decided|i decided|using supabase|using postgres|using react|using python|using node|api endpoint|database schema|nexora ai|nexora sky|pgvector|rls|firebase|migration)\b/i.test(
      safeUser,
    )
  ) {
    const isDecision = /\b(?:decided|switch to|use instead|do not use|don't use)\b/i.test(safeUser);
    const isTechConfig = /\b(?:api endpoint|database schema|pgvector|rls|migration|env var|endpoint|table|port\s+\d+)\b/i.test(safeUser);
    const category = isDecision ? 'decision' : isTechConfig ? 'tech_config' : 'project';
    push(
      isDecision ? 'episodic' : 'long_term',
      category,
      safeUser,
      isDecision || isTechConfig ? 8 : 7,
      0.84,
      null,
      isDecision ? nowIso : null,
    );
  }

  // 4b. Feature requests
  if (
    /\b(?:add feature|new feature|please add|upgrade my|transform into|implement|i want .* feature|support for)\b/i.test(
      safeUser,
    ) &&
    safeUser.length >= 16
  ) {
    push('episodic', 'feature_request', safeUser, 7, 0.78, null, nowIso);
  }

  // 4c. Corrections & explicit change requests
  if (
    /\b(?:don't show|do not show|never display|should not|change from|replace .* with|stop showing|fix the|actually i meant|correction:|instead of)\b/i.test(
      safeUser,
    ) &&
    safeUser.length >= 16
  ) {
    push('long_term', 'correction', safeUser, 8, 0.83, null, nowIso);
  }

  // 4d. Project relationships / architecture links
  if (
    /\b(?:connected to|integrates with|depends on|part of|linked to|powered by|synced with|belongs to)\b/i.test(
      safeUser,
    ) &&
    safeUser.length >= 16
  ) {
    push('long_term', 'relationship', safeUser, 7, 0.79);
  }

  // 5. Goals & personal plans
  if (/\b(?:my goal is|i want to learn|i'm working on|i plan to|i'm preparing for|daily workout|fitness goal|weight loss goal|future plan)\b/i.test(safeUser)) {
    push('long_term', 'goal', safeUser, 8, 0.85);
  }

  // 6. Unfinished tasks / reminders / todos
  if (/\b(?:todo|to-do|unfinished|still need to|pending task|later i need to|remind me|next step is|yet to)\b/i.test(safeUser)) {
    push('episodic', 'task', safeUser, 7, 0.82, null, nowIso);
  }

  // 7. Dated events (explicit dates or temporal milestones)
  const isoDateMatch = safeUser.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoDateMatch) {
    const parsed = new Date(`${isoDateMatch[1]}T00:00:00.000Z`);
    const eventIso = Number.isNaN(parsed.getTime()) ? nowIso : parsed.toISOString();
    push('episodic', 'event', safeUser, 7, 0.84, null, eventIso);
  } else if (/\b(?:today we|yesterday we|last week|completed|launched|deployed|fixed)\b/i.test(safeUser) && safeUser.length >= 20) {
    push('episodic', 'event', safeUser, 6, 0.72, null, nowIso);
  }

  // 8. If assistant confirmed an action/decision with substantial substance on a memory-worthy user turn
  const safeAssistant = scrubSensitiveMemoryText(assistantText || '');
  if (candidates.length === 0 && modality === 'voice' && safeUser.length >= 24 && safeAssistant.length >= 24) {
    if (/\b(?:my|i am|i'm|we|remember|prefer|project|goal|plan)\b/i.test(safeUser)) {
      push('short_term', 'context', `Voice note: ${safeUser}`, 5, 0.65, null, nowIso);
    }
  }

  // Deduplicate within batch
  const seen = new Set<string>();
  return candidates.filter((c) => {
    const k = `${c.category}|${c.memoryKey || ''}|${normalizeMemoryText(c.content)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 8);
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'do', 'does', 'did', 'you', 'me',
  'my', 'i', 'we', 'our', 'about', 'what', 'when', 'where', 'which', 'who', 'how',
  'tell', 'give', 'show', 'can', 'could', 'would', 'should', 'please', 'have', 'had',
  'has', 'for', 'and', 'but', 'with', 'from', 'that', 'this', 'those', 'these', 'to',
  'of', 'in', 'on', 'at', 'by', 'it', 'its', 'be', 'been', 'will', 'just', 'any',
]);

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/**
 * Analyzes a user query before searching memory: detects temporal windows
 * (English & Telugu), extracts clean FTS keywords, and identifies memory type hints.
 */
export function analyzeMemoryQuery(query: string, now: Date = new Date()): QueryAnalysis {
  const originalQuery = (query || '').trim();
  const lower = originalQuery.toLowerCase();
  const todayStart = startOfUtcDay(now);

  let fromDate: string | null = null;
  let toDate: string | null = null;

  const isoRange = originalQuery.match(/\b(20\d{2}-\d{2}-\d{2})\b/g);
  if (isoRange && isoRange.length >= 1) {
    const d1 = new Date(`${isoRange[0]}T00:00:00.000Z`);
    if (!Number.isNaN(d1.getTime())) {
      fromDate = d1.toISOString();
      const d2 = isoRange[1]
        ? new Date(`${isoRange[1]}T23:59:59.999Z`)
        : new Date(d1.getTime() + 24 * 60 * 60 * 1000 - 1);
      if (!Number.isNaN(d2.getTime())) toDate = d2.toISOString();
    }
  } else if (/\b(yesterday)\b/.test(lower) || originalQuery.includes('నిన్న')) {
    const yStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);
    const yEnd = new Date(todayStart.getTime() - 1);
    fromDate = yStart.toISOString();
    toDate = yEnd.toISOString();
  } else if (/\b(today)\b/.test(lower) || originalQuery.includes('ఈరోజు')) {
    fromDate = todayStart.toISOString();
    toDate = now.toISOString();
  } else if (/\b(last week|past week|this week|past 7 days)\b/.test(lower) || originalQuery.includes('గత వారం')) {
    fromDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    toDate = now.toISOString();
  } else if (/\b(last month|past month|past 30 days)\b/.test(lower) || originalQuery.includes('గత నెల')) {
    fromDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    toDate = now.toISOString();
  } else if (/\b(earlier|previously|before|last time|old chat|previous conversation)\b/.test(lower) || /(ముందు|ఇంతకు ముందు)/.test(originalQuery)) {
    fromDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
    toDate = now.toISOString();
  }

  let memoryTypeHint: MemoryType | null = null;
  if (/\b(prefer|preference|name|goal|always|instruction|about me)\b/.test(lower)) {
    memoryTypeHint = 'long_term';
  } else if (/\b(yesterday|last week|last month|earlier|decided|decision|todo|unfinished|previous chat)\b/.test(lower) || /(నిన్న|గత వారం|గత నెల)/.test(originalQuery)) {
    memoryTypeHint = 'episodic';
  }

  const isMemoryRecallQuestion =
    Boolean(fromDate) ||
    /\b(remember|recall|what did (?:i|we)|my name|my goal|my preference|my project|told you|asked you|earlier|last time|previous|unfinished|pending)\b/.test(lower) ||
    /(గుర్తుందా|గుర్తుంచుకున్నావా|నా పేరు|నేను ఏం చెప్పా|నిన్న|గత వారం)/.test(originalQuery);

  // Strip temporal & stop words for sharper FTS query
  const cleanedTokens = originalQuery
    .toLowerCase()
    .replace(/\b(?:20\d{2}-\d{2}-\d{2}|yesterday|today|last\s+week|last\s+month|past\s+week|past\s+month|earlier|previously|remember|recall)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));

  const uniqueKeywords = Array.from(new Set(cleanedTokens)).slice(0, 8);
  const cleanQuery = uniqueKeywords.join(' ');

  return {
    originalQuery,
    cleanQuery,
    keywords: uniqueKeywords,
    fromDate,
    toDate,
    memoryTypeHint,
    isMemoryRecallQuestion,
  };
}

/**
 * Merges and ranks semantic (pgvector) hits with keyword/FTS hits, weighting
 * similarity, FTS rank, importance, and recency while deduplicating by memory ID.
 */
export function rankMemoriesHybrid(
  vectorHits: UserMemoryRecord[],
  ftsHits: UserMemoryRecord[],
  now: Date = new Date(),
  limit = 10,
): UserMemoryRecord[] {
  const byId = new Map<string, UserMemoryRecord & { vecSim: number; ftsScore: number }>();

  const touch = (item: UserMemoryRecord, vecSim: number, ftsScore: number) => {
    const existing = byId.get(item.id);
    if (existing) {
      existing.vecSim = Math.max(existing.vecSim, vecSim);
      existing.ftsScore = Math.max(existing.ftsScore, ftsScore);
      return;
    }
    byId.set(item.id, { ...item, vecSim, ftsScore });
  };

  for (const hit of vectorHits) {
    const sim = typeof hit.similarity === 'number' && Number.isFinite(hit.similarity)
      ? Math.max(0, Math.min(1, hit.similarity))
      : 0;
    touch(hit, sim, 0);
  }

  const maxFts = ftsHits.reduce(
    (max, h) => Math.max(max, typeof h.rank === 'number' ? h.rank : 0),
    0.001,
  );
  for (const hit of ftsHits) {
    const rawRank = typeof hit.rank === 'number' && Number.isFinite(hit.rank) ? hit.rank : 0;
    const normFts = Math.max(0, Math.min(1, rawRank / maxFts));
    touch(hit, 0, normFts);
  }

  const nowMs = now.getTime();
  const scored: UserMemoryRecord[] = [];
  for (const item of byId.values()) {
    const importanceNorm = Math.max(0.1, Math.min(1, (item.importance || 5) / 10));
    const ts = Date.parse(item.event_date || item.updated_at || item.created_at || '');
    const ageDays = Number.isFinite(ts) ? Math.max(0, (nowMs - ts) / (24 * 60 * 60 * 1000)) : 30;
    const recencyBoost = 1 / (1 + ageDays / 14);
    const dualMatchBonus = item.vecSim > 0 && item.ftsScore > 0 ? 0.12 : 0;

    const score =
      item.vecSim * 0.48 +
      item.ftsScore * 0.28 +
      importanceNorm * 0.14 +
      recencyBoost * 0.1 +
      dualMatchBonus;

    scored.push({
      ...item,
      score: Number(score.toFixed(4)),
    });
  }

  scored.sort((a, b) => (b.score || 0) - (a.score || 0));
  return scored.slice(0, Math.max(1, limit));
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/**
 * Formats retrieved permanent memory into a compact, token-budgeted Working Memory
 * prompt block injected identically across OpenAI, Claude, Gemini, Meta, and Voice.
 */
export function buildWorkingMemoryPromptBlock(
  bundle: WorkingMemoryBundle,
  maxChars = 3200,
): string {
  if (
    bundle.longTerm.length === 0 &&
    bundle.episodic.length === 0 &&
    bundle.shortTerm.length === 0 &&
    bundle.summaries.length === 0 &&
    bundle.historicalMessages.length === 0
  ) {
    return '';
  }

  const lines: string[] = [
    'PERMANENT USER MEMORY (verified personal context from this user’s prior conversations — shared across text & voice; use naturally without saying "according to my database"):',
  ];

  const appendSection = (heading: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push(`\n${heading}:`);
    for (const item of items) {
      const candidate = lines.join('\n') + `\n- ${item}`;
      if (candidate.length > maxChars) break;
      lines.push(`- ${item}`);
    }
  };

  appendSection(
    'Long-Term Profile, Preferences & Instructions',
    bundle.longTerm.slice(0, 8).map((m) => {
      const tag = m.category && m.category !== 'general' ? `[${m.category}] ` : '';
      return `${tag}${scrubSensitiveMemoryText(m.content).slice(0, 260)}`;
    }),
  );

  appendSection(
    'Episodic Decisions, Events & Open Tasks',
    bundle.episodic.slice(0, 6).map((m) => {
      const dt = formatShortDate(m.event_date || m.updated_at);
      return `${dt ? `[${dt}] ` : ''}${scrubSensitiveMemoryText(m.content).slice(0, 240)}`;
    }),
  );

  appendSection(
    'Previous Conversation Summaries',
    bundle.summaries.slice(0, 3).map((s: ConversationSummaryRecord) => {
      const dt = formatShortDate(s.updated_at);
      const tasks = Array.isArray(s.open_tasks) && s.open_tasks.length > 0
        ? ` | Open tasks: ${s.open_tasks.slice(0, 2).join('; ')}`
        : '';
      return `${dt ? `[${dt}] ` : ''}${scrubSensitiveMemoryText(s.summary).slice(0, 280)}${tasks}`;
    }),
  );

  appendSection(
    'Recent Short-Term & Voice Context',
    bundle.shortTerm.slice(0, 4).map((m) => {
      const mod = m.source_modality === 'voice' ? '[voice] ' : '';
      return `${mod}${scrubSensitiveMemoryText(m.content).slice(0, 200)}`;
    }),
  );

  appendSection(
    'Relevant Past Messages',
    bundle.historicalMessages.slice(0, 4).map((msg: ConversationMessageRecord) => {
      const dt = formatShortDate(msg.created_at);
      const speaker = msg.role === 'user' ? 'User' : 'NEXORA AI';
      const mod = msg.modality === 'voice' ? ' (voice)' : '';
      return `${dt ? `[${dt}] ` : ''}${speaker}${mod}: ${scrubSensitiveMemoryText(msg.content).slice(0, 180)}`;
    }),
  );

  const output = lines.join('\n').trim();
  return output.length > maxChars ? output.slice(0, maxChars) : output;
}

/**
 * Generates a lightweight deterministic conversation summary fallback when an LLM
 * summary call is unavailable or rate-limited.
 */
export function buildFallbackSummary(
  messages: Array<{ role: string; content: string; created_at?: string }>,
): {
  summary: string;
  keyFacts: string[];
  decisions: string[];
  openTasks: string[];
} {
  const userMsgs = messages.filter((m) => m.role === 'user' && m.content.trim());
  const firstTopic = scrubSensitiveMemoryText(userMsgs[0]?.content || '').slice(0, 160);
  const lastTopic = scrubSensitiveMemoryText(userMsgs[userMsgs.length - 1]?.content || '').slice(0, 160);

  const decisions: string[] = [];
  const openTasks: string[] = [];
  const keyFacts: string[] = [];

  for (const m of userMsgs.slice(-12)) {
    const clean = scrubSensitiveMemoryText(m.content).slice(0, 180);
    if (/\b(?:decided|switch to|use supabase|configured|we will use)\b/i.test(clean)) {
      decisions.push(clean);
    }
    if (/\b(?:todo|unfinished|still need|remind me|pending|later)\b/i.test(clean)) {
      openTasks.push(clean);
    }
    if (/\b(?:my name|i prefer|my goal|my project|remember)\b/i.test(clean)) {
      keyFacts.push(clean);
    }
  }

  const summary =
    userMsgs.length === 0
      ? 'Brief conversation with no recorded user messages.'
      : userMsgs.length === 1
        ? `User discussed: ${firstTopic}.`
        : `Conversation covered ${firstTopic} and later focused on ${lastTopic} (${messages.length} messages).`;

  return {
    summary: summary.slice(0, 600),
    keyFacts: Array.from(new Set(keyFacts)).slice(0, 5),
    decisions: Array.from(new Set(decisions)).slice(0, 5),
    openTasks: Array.from(new Set(openTasks)).slice(0, 5),
  };
}
