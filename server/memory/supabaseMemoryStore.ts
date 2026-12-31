import crypto from 'node:crypto';
import type { GoogleGenAI } from '@google/genai';
import {
  analyzeMemoryQuery,
  buildFallbackSummary,
  computeMemoryDedupeHash,
  decideMemoryUpsertAction,
  extractHeuristicMemories,
  isValidMemoryType,
  normalizeMemoryText,
  rankMemoriesHybrid,
  sanitizeCategory,
  sanitizeMemoryKey,
  scrubSensitiveMemoryText,
} from './memoryEngine.ts';
import { isProtectedPlatformIdentityFact } from '../brain/platformIdentity.ts';
import type {
  ConversationHistoryRecord,
  ConversationMessageRecord,
  ConversationModality,
  ConversationSummaryRecord,
  MemoryCandidate,
  MemoryModality,
  MemorySearchParams,
  MemoryStatus,
  MemoryType,
  UserMemoryRecord,
  VerifiedSupabaseUser,
  WorkingMemoryBundle,
} from './types.ts';

export const EMBEDDING_MODEL = 'gemini-embedding-2';
export const EMBEDDING_DIMENSIONS = 768;
export const MEMORY_TABLES = [
  'user_memories',
  'conversation_history',
  'conversation_messages',
  'conversation_summaries',
  'memory_embeddings',
];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_CONV_ID_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

export function isValidConversationId(value: string): boolean {
  return SAFE_CONV_ID_REGEX.test(value.trim());
}

export function resolveSupabaseBaseUrl(): string {
  const raw = (
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    ''
  ).trim();
  if (!raw) return '';
  return raw
    .replace(/\/+$/, '')
    .replace(/\/functions\/v1\/ai-router$/i, '')
    .replace(/\/functions\/v1$/i, '')
    .replace(/\/+$/, '');
}

function getSupabasePublicKey(): string {
  return (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

function getSupabaseServiceRoleKey(): string {
  // Strictly server-side only — never read from VITE_* or exposed to clients
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

function getSupabaseApiKeyHeader(): string {
  return getSupabasePublicKey() || getSupabaseServiceRoleKey();
}

export function isSupabaseMemoryConfigured(): boolean {
  return Boolean(resolveSupabaseBaseUrl() && getSupabaseApiKeyHeader());
}

export function getMemorySystemStatus(embeddingsAvailable: boolean): MemoryStatus {
  const supabaseUrl = resolveSupabaseBaseUrl();
  const hasPublishableKey = Boolean(getSupabasePublicKey());
  const hasServiceRoleKey = Boolean(getSupabaseServiceRoleKey());
  const configured = Boolean(supabaseUrl && (hasPublishableKey || hasServiceRoleKey));

  if (!configured) {
    return {
      configured: false,
      supabaseUrl,
      hasPublishableKey,
      hasServiceRoleKey,
      embeddingsConfigured: embeddingsAvailable,
      embeddingModel: EMBEDDING_MODEL,
      embeddingDimensions: EMBEDDING_DIMENSIONS,
      mode: 'not_configured',
      tables: MEMORY_TABLES,
      message:
        'Supabase keys are not configured yet. Set VITE_SUPABASE_PUBLISHABLE_KEY (and optional server-side SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) in Settings > Secrets, and run supabase/migrations/20261223_nexora_memory_system.sql in your Supabase SQL Editor.',
    };
  }

  return {
    configured: true,
    supabaseUrl,
    hasPublishableKey,
    hasServiceRoleKey,
    embeddingsConfigured: embeddingsAvailable,
    embeddingModel: EMBEDDING_MODEL,
    embeddingDimensions: EMBEDDING_DIMENSIONS,
    mode: embeddingsAvailable ? 'supabase_pgvector' : 'supabase_fts_only',
    tables: MEMORY_TABLES,
    message: embeddingsAvailable
      ? 'Permanent memory is ready with Supabase pgvector semantic search and full-text fallback.'
      : 'Permanent memory is ready with Supabase full-text search (add GEMINI_API_KEY for semantic embeddings).',
  };
}

function extractBearerToken(headerOrToken: string | undefined | null): string {
  if (!headerOrToken || typeof headerOrToken !== 'string') return '';
  const trimmed = headerOrToken.trim();
  if (!trimmed) return '';
  if (/^Bearer\s+/i.test(trimmed)) {
    return trimmed.replace(/^Bearer\s+/i, '').trim();
  }
  return trimmed;
}

/**
 * Verifies a Supabase user JWT directly against `${SUPABASE_URL}/auth/v1/user`.
 * Never trusts client-provided user_id values.
 */
export async function verifySupabaseUserToken(
  authHeaderOrToken: string | undefined | null,
): Promise<VerifiedSupabaseUser | null> {
  const token = extractBearerToken(authHeaderOrToken);
  if (!token || token.length < 20) return null;

  const apiKey = getSupabaseApiKeyHeader();
  if (!apiKey) return null;

  // Reject anon/publishable key itself masquerading as a user session token
  if (token === getSupabasePublicKey() || token === getSupabaseServiceRoleKey()) {
    return null;
  }

  const baseUrl = resolveSupabaseBaseUrl();
  if (!baseUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${baseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { id?: unknown; email?: unknown };
    if (typeof json.id !== 'string' || !isValidUuid(json.id)) return null;
    return {
      userId: json.id,
      email: typeof json.email === 'string' ? json.email : '',
      token,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface PostgrestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  prefer?: string;
  timeoutMs?: number;
}

async function supabaseUserFetch<T>(
  user: VerifiedSupabaseUser,
  pathWithQuery: string,
  opts: PostgrestOptions = {},
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  const apiKey = getSupabaseApiKeyHeader();
  if (!apiKey) {
    return { ok: false, status: 503, error: 'Supabase memory backend is not configured.' };
  }
  const baseUrl = resolveSupabaseBaseUrl();
  if (!baseUrl) {
    return { ok: false, status: 503, error: 'Supabase URL is not configured (set SUPABASE_URL or VITE_SUPABASE_URL).' };
  }
  const headers: Record<string, string> = {
    apikey: apiKey,
    // Always forward the verified user JWT so PostgreSQL RLS enforces auth.uid() = user_id
    Authorization: `Bearer ${user.token}`,
    Accept: 'application/json',
  };
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (opts.prefer) {
    headers.Prefer = opts.prefer;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await fetch(`${baseUrl}${pathWithQuery}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        error: errText.slice(0, 240) || `Supabase request failed (HTTP ${res.status}).`,
      };
    }

    if (res.status === 204) {
      return { ok: true, data: null as T };
    }
    const text = await res.text();
    if (!text) {
      return { ok: true, data: null as T };
    }
    return { ok: true, data: JSON.parse(text) as T };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error && err.name === 'AbortError'
        ? 'Supabase memory request timed out.'
        : 'Could not reach Supabase memory backend.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateMemoryEmbedding(
  aiClient: GoogleGenAI | null,
  text: string,
): Promise<number[] | null> {
  if (!aiClient) return null;
  const cleaned = scrubSensitiveMemoryText(text).slice(0, 2000);
  if (!cleaned || cleaned.length < 3) return null;
  try {
    const result = await aiClient.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: cleaned,
      config: { outputDimensionality: EMBEDDING_DIMENSIONS },
    });
    const values = result?.embeddings?.[0]?.values;
    if (!Array.isArray(values) || values.length !== EMBEDDING_DIMENSIONS) {
      return null;
    }
    return values.map((v) => (Number.isFinite(v) ? Number(v) : 0));
  } catch {
    return null;
  }
}

async function upsertMemoryEmbedding(
  user: VerifiedSupabaseUser,
  aiClient: GoogleGenAI | null,
  target: { memoryId?: string; messageId?: string; summaryId?: string },
  content: string,
): Promise<boolean> {
  const vector = await generateMemoryEmbedding(aiClient, content);
  if (!vector) return false;
  const vectorLiteral = `[${vector.join(',')}]`;

  const row: Record<string, unknown> = {
    user_id: user.userId,
    content_preview: scrubSensitiveMemoryText(content).slice(0, 240),
    embedding_model: EMBEDDING_MODEL,
    embedding: vectorLiteral,
  };
  let onConflict = 'memory_id';
  if (target.memoryId) {
    row.memory_id = target.memoryId;
    onConflict = 'memory_id';
  } else if (target.messageId) {
    row.message_id = target.messageId;
    onConflict = 'message_id';
  } else if (target.summaryId) {
    row.summary_id = target.summaryId;
    onConflict = 'summary_id';
  } else {
    return false;
  }

  const res = await supabaseUserFetch<unknown>(
    user,
    `/rest/v1/memory_embeddings?on_conflict=${encodeURIComponent(onConflict)}`,
    {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: row,
    },
  );
  return res.ok;
}

export async function listMemories(
  user: VerifiedSupabaseUser,
  opts: {
    memoryType?: MemoryType;
    category?: string;
    fromDate?: string;
    toDate?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: UserMemoryRecord[]; error?: string }> {
  const params = new URLSearchParams();
  params.set(
    'select',
    'id,memory_type,category,memory_key,content,importance,confidence,source_modality,source_provider,source_conversation_id,event_date,created_at,updated_at',
  );
  params.set('order', 'importance.desc,updated_at.desc');
  const limit = Math.min(Math.max(Number(opts.limit) || 25, 1), 100);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  params.set('limit', String(limit));
  params.set('offset', String(offset));

  if (opts.memoryType && isValidMemoryType(opts.memoryType)) {
    params.set('memory_type', `eq.${opts.memoryType}`);
  }
  if (opts.category) {
    params.set('category', `eq.${sanitizeCategory(opts.category)}`);
  }
  if (opts.fromDate && !Number.isNaN(Date.parse(opts.fromDate))) {
    params.set('updated_at', `gte.${new Date(opts.fromDate).toISOString()}`);
  }
  if (opts.toDate && !Number.isNaN(Date.parse(opts.toDate))) {
    params.append('updated_at', `lte.${new Date(opts.toDate).toISOString()}`);
  }

  const res = await supabaseUserFetch<UserMemoryRecord[]>(
    user,
    `/rest/v1/user_memories?${params.toString()}`,
  );
  if (!res.ok) return { items: [], error: res.error };
  return { items: Array.isArray(res.data) ? res.data : [] };
}

export async function saveMemory(
  user: VerifiedSupabaseUser,
  candidate: MemoryCandidate,
  aiClient: GoogleGenAI | null,
): Promise<{ item: UserMemoryRecord | null; action: 'inserted' | 'updated' | 'skipped'; error?: string }> {
  const cleanContent = scrubSensitiveMemoryText(candidate.content).slice(0, 4000);
  if (!cleanContent || cleanContent.length < 3) {
    return { item: null, action: 'skipped' };
  }
  const safeType: MemoryType = isValidMemoryType(candidate.memoryType)
    ? candidate.memoryType
    : 'long_term';
  const safeCat = sanitizeCategory(candidate.category);
  const safeKey = sanitizeMemoryKey(candidate.memoryKey);
  const safeImportance = Math.min(10, Math.max(1, Math.round(candidate.importance || 5)));
  const safeConfidence = Math.min(1, Math.max(0.1, Number(candidate.confidence) || 0.85));
  const safeModality: MemoryModality =
    candidate.sourceModality === 'voice' || candidate.sourceModality === 'system'
      ? candidate.sourceModality
      : 'text';
  const safeEventDate =
    candidate.eventDate && !Number.isNaN(Date.parse(candidate.eventDate))
      ? new Date(candidate.eventDate).toISOString()
      : null;

  // Fetch recent memories in same category for deduplication / conflict updates
  const existingRes = await listMemories(user, { category: safeCat, limit: 30 });
  const normalizedCandidate: MemoryCandidate = {
    ...candidate,
    memoryType: safeType,
    category: safeCat,
    memoryKey: safeKey,
    content: cleanContent,
    importance: safeImportance,
    confidence: safeConfidence,
    sourceModality: safeModality,
    eventDate: safeEventDate,
  };

  const decision = decideMemoryUpsertAction(existingRes.items, normalizedCandidate);
  if (decision.action === 'skip') {
    return { item: null, action: 'skipped' };
  }

  if (decision.action === 'update') {
    const patchRes = await supabaseUserFetch<UserMemoryRecord[]>(
      user,
      `/rest/v1/user_memories?id=eq.${encodeURIComponent(decision.targetId)}`,
      {
        method: 'PATCH',
        prefer: 'return=representation',
        body: {
          content: cleanContent,
          memory_type: safeType,
          importance: decision.mergedImportance,
          confidence: decision.mergedConfidence,
          source_modality: safeModality,
          source_provider: candidate.sourceProvider?.slice(0, 40) || null,
          source_conversation_id:
            candidate.sourceConversationId && isValidConversationId(candidate.sourceConversationId)
              ? candidate.sourceConversationId
              : null,
          event_date: safeEventDate,
          metadata: candidate.metadata || {},
        },
      },
    );
    if (!patchRes.ok) return { item: null, action: 'skipped', error: patchRes.error };
    const updated = Array.isArray(patchRes.data) ? patchRes.data[0] || null : null;
    if (updated?.id) {
      void upsertMemoryEmbedding(user, aiClient, { memoryId: updated.id }, cleanContent);
    }
    return { item: updated, action: 'updated' };
  }

  const dedupeHash = computeMemoryDedupeHash(user.userId, safeCat, safeKey, cleanContent);
  const insertRes = await supabaseUserFetch<UserMemoryRecord[]>(
    user,
    '/rest/v1/user_memories?on_conflict=user_id,dedupe_hash',
    {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        user_id: user.userId,
        memory_type: safeType,
        category: safeCat,
        memory_key: safeKey,
        content: cleanContent,
        importance: safeImportance,
        confidence: safeConfidence,
        source_modality: safeModality,
        source_provider: candidate.sourceProvider?.slice(0, 40) || null,
        source_conversation_id:
          candidate.sourceConversationId && isValidConversationId(candidate.sourceConversationId)
            ? candidate.sourceConversationId
            : null,
        event_date: safeEventDate,
        dedupe_hash: dedupeHash,
        metadata: candidate.metadata || {},
      },
    },
  );
  if (!insertRes.ok) return { item: null, action: 'skipped', error: insertRes.error };
  const created = Array.isArray(insertRes.data) ? insertRes.data[0] || null : null;
  if (created?.id) {
    void upsertMemoryEmbedding(user, aiClient, { memoryId: created.id }, cleanContent);
  }
  return { item: created, action: 'inserted' };
}

export async function updateMemory(
  user: VerifiedSupabaseUser,
  id: string,
  patch: {
    content?: string;
    memoryType?: MemoryType;
    category?: string;
    importance?: number;
  },
  aiClient: GoogleGenAI | null,
): Promise<{ item: UserMemoryRecord | null; error?: string }> {
  if (!isValidUuid(id)) {
    return { item: null, error: 'Invalid memory ID.' };
  }
  const body: Record<string, unknown> = {};
  let newContent: string | null = null;
  if (typeof patch.content === 'string') {
    newContent = scrubSensitiveMemoryText(patch.content).slice(0, 4000);
    if (!newContent) return { item: null, error: 'Memory content cannot be empty.' };
    body.content = newContent;
  }
  if (patch.memoryType && isValidMemoryType(patch.memoryType)) {
    body.memory_type = patch.memoryType;
  }
  if (typeof patch.category === 'string') {
    body.category = sanitizeCategory(patch.category);
  }
  if (typeof patch.importance === 'number' && Number.isFinite(patch.importance)) {
    body.importance = Math.min(10, Math.max(1, Math.round(patch.importance)));
  }
  if (Object.keys(body).length === 0) {
    return { item: null, error: 'No valid update fields provided.' };
  }

  const res = await supabaseUserFetch<UserMemoryRecord[]>(
    user,
    `/rest/v1/user_memories?id=eq.${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      prefer: 'return=representation',
      body,
    },
  );
  if (!res.ok) return { item: null, error: res.error };
  const updated = Array.isArray(res.data) ? res.data[0] || null : null;
  if (updated?.id && newContent) {
    void upsertMemoryEmbedding(user, aiClient, { memoryId: updated.id }, newContent);
  }
  return { item: updated };
}

export async function deleteMemory(
  user: VerifiedSupabaseUser,
  id: string,
): Promise<{ deleted: boolean; error?: string }> {
  if (!isValidUuid(id)) {
    return { deleted: false, error: 'Invalid memory ID.' };
  }
  const res = await supabaseUserFetch<unknown>(
    user,
    `/rest/v1/user_memories?id=eq.${encodeURIComponent(id)}`,
    { method: 'DELETE', prefer: 'return=minimal' },
  );
  if (!res.ok) return { deleted: false, error: res.error };
  return { deleted: true };
}

export async function searchMemories(
  user: VerifiedSupabaseUser,
  params: MemorySearchParams,
  aiClient: GoogleGenAI | null,
): Promise<{
  items: UserMemoryRecord[];
  searchMode: 'hybrid' | 'fts' | 'none';
  error?: string;
}> {
  const analysis = analyzeMemoryQuery(params.query || '');
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 30);
  const filterType = params.memoryType && isValidMemoryType(params.memoryType)
    ? params.memoryType
    : null;
  const fromDate = params.fromDate || analysis.fromDate;
  const toDate = params.toDate || analysis.toDate;
  const searchQuery = analysis.cleanQuery || (params.query || '').trim().slice(0, 120);

  // Run vector search (if query exists & embedding succeeds) + FTS in parallel
  const ftsPromise = supabaseUserFetch<UserMemoryRecord[]>(
    user,
    '/rest/v1/rpc/search_user_memories_fts',
    {
      method: 'POST',
      body: {
        search_query: searchQuery,
        match_count: limit,
        filter_type: filterType,
        from_date: fromDate,
        to_date: toDate,
      },
    },
  );

  const vecPromise =
    searchQuery && aiClient && !fromDate && !toDate
      ? generateMemoryEmbedding(aiClient, params.query || searchQuery).then((vec) => {
          if (!vec) return null;
          return supabaseUserFetch<UserMemoryRecord[]>(
            user,
            '/rest/v1/rpc/match_user_memories',
            {
              method: 'POST',
              body: {
                query_embedding: `[${vec.join(',')}]`,
                match_count: limit,
                min_similarity: 0.35,
                filter_type: filterType,
              },
            },
          );
        })
      : Promise.resolve(null);

  const [ftsRes, vecRes] = await Promise.all([ftsPromise, vecPromise]);
  const ftsHits = ftsRes.ok && Array.isArray(ftsRes.data) ? ftsRes.data : [];
  const vecHits = vecRes && vecRes.ok && Array.isArray(vecRes.data) ? vecRes.data : [];

  if (!ftsRes.ok && (!vecRes || !vecRes.ok)) {
    return { items: [], searchMode: 'none', error: ftsRes.error };
  }

  const ranked = rankMemoriesHybrid(vecHits, ftsHits, new Date(), limit);
  return {
    items: ranked,
    searchMode: vecHits.length > 0 ? 'hybrid' : 'fts',
  };
}

export async function upsertConversation(
  user: VerifiedSupabaseUser,
  conv: {
    id: string;
    title?: string;
    lastMessagePreview?: string;
    sourceModality?: ConversationModality;
  },
): Promise<{ ok: boolean; error?: string }> {
  if (!isValidConversationId(conv.id)) {
    return { ok: false, error: 'Invalid conversation ID.' };
  }
  const res = await supabaseUserFetch<unknown>(
    user,
    '/rest/v1/conversation_history?on_conflict=id',
    {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: {
        id: conv.id,
        user_id: user.userId,
        title: scrubSensitiveMemoryText(conv.title || 'New conversation').slice(0, 140),
        last_message_preview: scrubSensitiveMemoryText(conv.lastMessagePreview || '').slice(0, 220),
        source_modality:
          conv.sourceModality === 'voice' || conv.sourceModality === 'mixed'
            ? conv.sourceModality
            : 'text',
      },
    },
  );
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export async function saveMessage(
  user: VerifiedSupabaseUser,
  msg: {
    id?: string;
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    modality: 'text' | 'voice';
    provider?: string | null;
  },
): Promise<{ id: string | null; ok: boolean; error?: string }> {
  if (!isValidConversationId(msg.conversationId)) {
    return { id: null, ok: false, error: 'Invalid conversation ID.' };
  }
  const safeContent = scrubSensitiveMemoryText(msg.content).slice(0, 32000);
  if (!safeContent) return { id: null, ok: false };

  const msgId = msg.id && isValidConversationId(msg.id) ? msg.id : `msg_${crypto.randomUUID()}`;
  const res = await supabaseUserFetch<unknown>(
    user,
    '/rest/v1/conversation_messages?on_conflict=id',
    {
      method: 'POST',
      prefer: 'resolution=ignore-duplicates,return=minimal',
      body: {
        id: msgId,
        conversation_id: msg.conversationId,
        user_id: user.userId,
        role: msg.role,
        content: safeContent,
        modality: msg.modality === 'voice' ? 'voice' : 'text',
        provider: msg.provider ? msg.provider.slice(0, 40) : null,
      },
    },
  );
  return res.ok ? { id: msgId, ok: true } : { id: null, ok: false, error: res.error };
}

export async function listConversationsPaginated(
  user: VerifiedSupabaseUser,
  limit = 25,
  offset = 0,
): Promise<{ items: ConversationHistoryRecord[]; error?: string }> {
  const params = new URLSearchParams({
    select: 'id,title,last_message_preview,message_count,source_modality,created_at,updated_at',
    order: 'updated_at.desc',
    limit: String(Math.min(Math.max(limit, 1), 100)),
    offset: String(Math.max(offset, 0)),
  });
  const res = await supabaseUserFetch<ConversationHistoryRecord[]>(
    user,
    `/rest/v1/conversation_history?${params.toString()}`,
  );
  if (!res.ok) return { items: [], error: res.error };
  return { items: Array.isArray(res.data) ? res.data : [] };
}

export async function renameConversation(
  user: VerifiedSupabaseUser,
  conversationId: string,
  title: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!isValidConversationId(conversationId)) {
    return { ok: false, error: 'Invalid conversation ID.' };
  }
  const safeTitle = title.trim().slice(0, 140);
  if (!safeTitle) return { ok: false, error: 'Title is required.' };
  const res = await supabaseUserFetch(
    user,
    `/rest/v1/conversation_history?id=eq.${encodeURIComponent(conversationId)}&user_id=eq.${encodeURIComponent(user.userId)}`,
    {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { title: safeTitle, updated_at: new Date().toISOString() },
    },
  );
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export async function deleteConversation(
  user: VerifiedSupabaseUser,
  conversationId: string,
): Promise<{ deleted: boolean; error?: string }> {
  if (!isValidConversationId(conversationId)) {
    return { deleted: false, error: 'Invalid conversation ID.' };
  }
  const res = await supabaseUserFetch(
    user,
    `/rest/v1/conversation_history?id=eq.${encodeURIComponent(conversationId)}&user_id=eq.${encodeURIComponent(user.userId)}`,
    { method: 'DELETE' },
  );
  return res.ok ? { deleted: true } : { deleted: false, error: res.error };
}

export async function getConversationMessagesPaginated(
  user: VerifiedSupabaseUser,
  conversationId: string,
  limit = 50,
  offset = 0,
): Promise<{ items: ConversationMessageRecord[]; error?: string }> {
  if (!isValidConversationId(conversationId)) {
    return { items: [], error: 'Invalid conversation ID.' };
  }
  const params = new URLSearchParams({
    select: 'id,conversation_id,role,content,modality,provider,created_at',
    conversation_id: `eq.${conversationId}`,
    order: 'created_at.asc',
    limit: String(Math.min(Math.max(limit, 1), 200)),
    offset: String(Math.max(offset, 0)),
  });
  const res = await supabaseUserFetch<ConversationMessageRecord[]>(
    user,
    `/rest/v1/conversation_messages?${params.toString()}`,
  );
  if (!res.ok) return { items: [], error: res.error };
  return { items: Array.isArray(res.data) ? res.data : [] };
}

export async function generateAndSaveSummary(
  user: VerifiedSupabaseUser,
  conversationId: string,
  aiClient: GoogleGenAI | null,
): Promise<{ summary: ConversationSummaryRecord | null; error?: string }> {
  if (!isValidConversationId(conversationId)) {
    return { summary: null, error: 'Invalid conversation ID.' };
  }
  const msgsRes = await getConversationMessagesPaginated(user, conversationId, 60, 0);
  if (msgsRes.error) return { summary: null, error: msgsRes.error };
  if (msgsRes.items.length === 0) return { summary: null, error: 'No messages found to summarize.' };

  let summaryData = buildFallbackSummary(msgsRes.items);

  if (aiClient) {
    try {
      const transcript = msgsRes.items
        .slice(-30)
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 400)}`)
        .join('\n');
      const interaction = await aiClient.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input:
          'Summarize this conversation into compact JSON with keys: ' +
          '{"summary": string (max 450 chars), "keyFacts": string[], "decisions": string[], "openTasks": string[]}. ' +
          'Never include API keys, tokens, or passwords. Return ONLY valid JSON.\n\n' +
          transcript,
        store: false,
      });
      const text = (interaction as unknown as {
        output_text?: string;
        outputs?: Array<{ text?: string }>;
      }).output_text ||
        (interaction as unknown as { outputs?: Array<{ text?: string }> }).outputs
          ?.map((o) => o.text || '')
          .join('') ||
        '';
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as {
          summary?: unknown;
          keyFacts?: unknown;
          decisions?: unknown;
          openTasks?: unknown;
        };
        if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
          summaryData = {
            summary: scrubSensitiveMemoryText(parsed.summary).slice(0, 1200),
            keyFacts: Array.isArray(parsed.keyFacts)
              ? parsed.keyFacts.map((x) => scrubSensitiveMemoryText(String(x)).slice(0, 200)).filter(Boolean).slice(0, 6)
              : summaryData.keyFacts,
            decisions: Array.isArray(parsed.decisions)
              ? parsed.decisions.map((x) => scrubSensitiveMemoryText(String(x)).slice(0, 200)).filter(Boolean).slice(0, 6)
              : summaryData.decisions,
            openTasks: Array.isArray(parsed.openTasks)
              ? parsed.openTasks.map((x) => scrubSensitiveMemoryText(String(x)).slice(0, 200)).filter(Boolean).slice(0, 6)
              : summaryData.openTasks,
          };
        }
      }
    } catch {
      // Keep deterministic fallback summary cleanly
    }
  }

  const res = await supabaseUserFetch<ConversationSummaryRecord[]>(
    user,
    '/rest/v1/conversation_summaries?on_conflict=user_id,conversation_id',
    {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        user_id: user.userId,
        conversation_id: conversationId,
        summary: summaryData.summary,
        key_facts: summaryData.keyFacts,
        decisions: summaryData.decisions,
        open_tasks: summaryData.openTasks,
        period_start: msgsRes.items[0]?.created_at || null,
        period_end: msgsRes.items[msgsRes.items.length - 1]?.created_at || null,
      },
    },
  );
  if (!res.ok) return { summary: null, error: res.error };
  const saved = Array.isArray(res.data) ? res.data[0] || null : null;
  if (saved?.id) {
    void upsertMemoryEmbedding(user, aiClient, { summaryId: saved.id }, summaryData.summary);
  }
  return { summary: saved };
}

/**
 * Retrieves unified Working Memory before generating a text or voice response.
 * Combines Long-Term profile/preferences, Semantic/FTS matched facts,
 * Episodic conversation summaries, and dated historical messages.
 */
export async function retrieveWorkingMemory(
  user: VerifiedSupabaseUser,
  query: string,
  aiClient: GoogleGenAI | null,
): Promise<WorkingMemoryBundle> {
  const analysis = analyzeMemoryQuery(query);
  const searchTerm = analysis.cleanQuery || query.trim().slice(0, 120);

  const [longTermRes, searchRes, summariesRes, messagesRes] = await Promise.all([
    // Always fetch top long-term profile/preferences/instructions
    listMemories(user, { memoryType: 'long_term', limit: 8 }),
    // Hybrid semantic + FTS search for the current turn
    searchTerm || analysis.fromDate
      ? searchMemories(
          user,
          {
            query: searchTerm,
            fromDate: analysis.fromDate || undefined,
            toDate: analysis.toDate || undefined,
            limit: 10,
          },
          aiClient,
        )
      : Promise.resolve({ items: [] as UserMemoryRecord[], searchMode: 'none' as const }),
    // Relevant or recent episodic summaries
    supabaseUserFetch<ConversationSummaryRecord[]>(
      user,
      '/rest/v1/rpc/search_conversation_summaries_fts',
      {
        method: 'POST',
        body: {
          search_query: analysis.isMemoryRecallQuestion ? searchTerm : '',
          match_count: 3,
          from_date: analysis.fromDate,
          to_date: analysis.toDate,
        },
      },
    ),
    // Historical messages (fetched especially when user asks about past/dated conversations)
    analysis.isMemoryRecallQuestion || analysis.fromDate
      ? supabaseUserFetch<ConversationMessageRecord[]>(
          user,
          '/rest/v1/rpc/search_conversation_messages_fts',
          {
            method: 'POST',
            body: {
              search_query: searchTerm,
              match_count: 5,
              from_date: analysis.fromDate,
              to_date: analysis.toDate,
            },
          },
        )
      : Promise.resolve({ ok: true as const, data: [] as ConversationMessageRecord[] }),
  ]);

  const longTermMap = new Map<string, UserMemoryRecord>();
  for (const m of longTermRes.items) longTermMap.set(m.id, m);

  const episodic: UserMemoryRecord[] = [];
  const shortTerm: UserMemoryRecord[] = [];

  for (const hit of searchRes.items) {
    if (hit.memory_type === 'long_term') {
      if (!longTermMap.has(hit.id)) longTermMap.set(hit.id, hit);
    } else if (hit.memory_type === 'episodic') {
      episodic.push(hit);
    } else {
      shortTerm.push(hit);
    }
  }

  const longTerm = Array.from(longTermMap.values()).slice(0, 8);
  const summaries = summariesRes.ok && Array.isArray(summariesRes.data) ? summariesRes.data : [];
  const historicalMessages = messagesRes.ok && Array.isArray(messagesRes.data) ? messagesRes.data : [];

  return {
    query,
    searchMode: searchRes.searchMode,
    longTerm,
    episodic: episodic.slice(0, 6),
    shortTerm: shortTerm.slice(0, 4),
    summaries: summaries.slice(0, 3),
    historicalMessages: historicalMessages.slice(0, 4),
    totalItems:
      longTerm.length +
      episodic.length +
      shortTerm.length +
      summaries.length +
      historicalMessages.length,
  };
}

/**
 * Extracts important facts from a completed text or voice turn using fast AI
 * structured output merged with deterministic English/Telugu heuristics.
 */
export async function extractAndSaveTurnMemories(
  user: VerifiedSupabaseUser,
  aiClient: GoogleGenAI | null,
  params: {
    conversationId: string;
    userText: string;
    assistantText: string;
    modality: 'text' | 'voice';
    provider?: string | null;
  },
): Promise<{ saved: number; updated: number }> {
  const heuristic = extractHeuristicMemories(
    params.userText,
    params.assistantText,
    params.modality,
    { conversationId: params.conversationId, provider: params.provider },
  );

  const aiCandidates: MemoryCandidate[] = [];
  const cleanUser = scrubSensitiveMemoryText(params.userText).slice(0, 1200);
  if (aiClient && cleanUser.length >= 12) {
    try {
      const prompt =
        'Extract durable, useful facts worth remembering permanently from this user turn. ' +
        'Focus on: user name/profile, preferences, instructions, ongoing projects, tech/API decisions, goals, dated events, and unfinished tasks. ' +
        'Ignore trivial greetings or ephemeral questions (weather/time/news queries). ' +
        'Never include passwords, API keys, or tokens. ' +
        'Return ONLY a JSON array (empty [] if nothing durable) of objects with keys: ' +
        '{"memoryType":"long_term"|"episodic"|"short_term","category":string,"memoryKey":string|null,"content":string,"importance":1-10}.\n\n' +
        `User (${params.modality}): ${cleanUser}`;

      const interaction = await aiClient.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: prompt,
        store: false,
      });
      const text = (interaction as unknown as {
        output_text?: string;
        outputs?: Array<{ text?: string }>;
      }).output_text ||
        (interaction as unknown as { outputs?: Array<{ text?: string }> }).outputs
          ?.map((o) => o.text || '')
          .join('') ||
        '';
      const arrMatch = text.match(/\[[\s\S]*\]/);
      if (arrMatch) {
        const parsed = JSON.parse(arrMatch[0]) as Array<Record<string, unknown>>;
        if (Array.isArray(parsed)) {
          for (const raw of parsed.slice(0, 5)) {
            if (!raw || typeof raw.content !== 'string') continue;
            aiCandidates.push({
              memoryType: isValidMemoryType(raw.memoryType) ? raw.memoryType : 'long_term',
              category: sanitizeCategory(typeof raw.category === 'string' ? raw.category : 'general'),
              memoryKey: typeof raw.memoryKey === 'string' ? sanitizeMemoryKey(raw.memoryKey) : null,
              content: scrubSensitiveMemoryText(raw.content).slice(0, 500),
              importance: typeof raw.importance === 'number' ? raw.importance : 6,
              confidence: 0.88,
              sourceModality: params.modality,
              sourceProvider: params.provider || null,
              sourceConversationId: params.conversationId,
            });
          }
        }
      }
    } catch {
      // Heuristic extraction remains active
    }
  }

  // Merge AI + heuristic candidates, preferring AI phrasing when content matches closely
  const seen = new Set<string>();
  const merged: MemoryCandidate[] = [];
  for (const c of [...aiCandidates, ...heuristic]) {
    const key = `${c.category}|${c.memoryKey || ''}|${normalizeMemoryText(c.content)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(c);
  }

  let saved = 0;
  let updated = 0;
  for (const candidate of merged.slice(0, 6)) {
    if (isProtectedPlatformIdentityFact(candidate.content)) continue;
    const res = await saveMemory(user, candidate, aiClient);
    if (res.action === 'inserted') saved++;
    if (res.action === 'updated') updated++;
  }
  return { saved, updated };
}
