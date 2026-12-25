import { needsRealtimeLocalData } from './liveQuery';

export const DEFAULT_SUPABASE_URL = 'https://jhvjozhlbglduqwvfpbv.supabase.co';
export const SUPABASE_AI_ROUTER_PATH = '/functions/v1/ai-router';
export const SUPABASE_PROVIDER_FALLBACK_ORDER = ['openai', 'claude', 'gemini'] as const;

const SUPABASE_REQUEST_TIMEOUT_MS = 2_000;
const SUPABASE_COOLDOWN_MS = 5 * 60_000;

let supabaseCooldownUntilMs = 0;

export function resetSupabaseRouterCooldown(): void {
  supabaseCooldownUntilMs = 0;
}

export function isSupabaseInCooldown(nowMs = Date.now()): boolean {
  return supabaseCooldownUntilMs > nowMs;
}

export interface SupabaseRouterMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{
    name: string;
    mimeType: string;
    data: string;
  }>;
}

export interface SupabaseRouterConfig {
  supabaseUrl?: string;
  publishableKey?: string;
  timeoutMs?: number;
}

export interface ParsedRouterEvent {
  delta?: string;
  error?: string;
  done?: boolean;
}

export function resolveSupabaseUrl(raw?: string): string {
  const value = (raw || '').trim();
  const base = value || DEFAULT_SUPABASE_URL;
  return base
    .replace(/\/+$/, '')
    .replace(/\/functions\/v1\/ai-router$/i, '')
    .replace(/\/functions\/v1$/i, '')
    .replace(/\/+$/, '');
}

export function getSupabaseAiRouterUrl(rawSupabaseUrl?: string): string {
  return `${resolveSupabaseUrl(rawSupabaseUrl)}${SUPABASE_AI_ROUTER_PATH}`;
}

export function getRuntimeSupabaseConfig(): {
  supabaseUrl: string;
  publishableKey: string;
  aiRouterUrl: string;
  configured: boolean;
} {
  const env = (typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env
    : {}) as { VITE_SUPABASE_URL?: string; VITE_SUPABASE_PUBLISHABLE_KEY?: string };
  const supabaseUrl = resolveSupabaseUrl(env.VITE_SUPABASE_URL);
  const publishableKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  return {
    supabaseUrl,
    publishableKey,
    aiRouterUrl: getSupabaseAiRouterUrl(supabaseUrl),
    configured: Boolean(supabaseUrl && publishableKey),
  };
}

export function buildSupabaseRouterHeaders(publishableKey: string): Record<string, string> {
  const key = publishableKey.trim();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${key}`,
    apikey: key,
  };
}

export function scrubRouterErrorText(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z\-_]+/g, '[redacted]')
    .replace(/sk-(?:ant-|proj-)?[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/sb_[a-z]+_[0-9A-Za-z\-_]+/g, '[redacted]')
    .replace(
      /\b(openai|chatgpt|gpt-?\d[\w.\-]*|anthropic|claude[\w.\-]*|gemini[\w.\-]*|google\s*ai|vertex)\b/gi,
      'NEXORA AI',
    )
    .slice(0, 260);
}

/**
 * Extracts text delta, error, or completion signal from SSE/JSON payloads
 * emitted by the existing Supabase `ai-router` Edge Function or local `/api/chat`.
 */
export function extractTextFromRouterPayload(payload: unknown): ParsedRouterEvent {
  if (!payload || typeof payload !== 'object') return {};
  const obj = payload as Record<string, unknown>;

  if (obj.type === 'done') return { done: true };
  if (obj.type === 'error' || typeof obj.error === 'string') {
    const rawErr =
      typeof obj.error === 'string'
        ? obj.error
        : typeof obj.message === 'string'
          ? obj.message
          : 'NEXORA AI encountered an error.';
    return { error: scrubRouterErrorText(rawErr) };
  }
  if (obj.error && typeof obj.error === 'object') {
    const nested = obj.error as { message?: unknown };
    if (typeof nested.message === 'string' && nested.message.trim()) {
      return { error: scrubRouterErrorText(nested.message) };
    }
  }

  if (obj.type === 'delta' && typeof obj.text === 'string' && obj.text) {
    return { delta: obj.text };
  }

  if (obj.type === 'content_block_delta' && obj.delta && typeof obj.delta === 'object') {
    const deltaObj = obj.delta as { text?: unknown };
    if (typeof deltaObj.text === 'string' && deltaObj.text) {
      return { delta: deltaObj.text };
    }
  }

  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const choice = obj.choices[0] as {
      delta?: { content?: unknown };
      message?: { content?: unknown };
      text?: unknown;
    };
    if (typeof choice.delta?.content === 'string' && choice.delta.content) {
      return { delta: choice.delta.content };
    }
    if (typeof choice.message?.content === 'string' && choice.message.content) {
      return { delta: choice.message.content, done: true };
    }
    if (typeof choice.text === 'string' && choice.text) {
      return { delta: choice.text };
    }
  }

  if (Array.isArray(obj.content)) {
    const combined = obj.content
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      )
      .join('');
    if (combined) return { delta: combined, done: true };
  }

  for (const key of ['reply', 'response', 'output', 'output_text', 'text', 'content', 'message', 'delta']) {
    const val = obj[key];
    if (typeof val === 'string' && val) {
      return { delta: val, done: key !== 'delta' };
    }
  }

  return {};
}

export interface SendSupabaseChatParams {
  messages: SupabaseRouterMessage[];
  userName?: string;
  customInstructions?: string;
  responseStyle: 'balanced' | 'concise' | 'detailed';
  signal?: AbortSignal;
  onDelta: (chunk: string) => void;
  config?: SupabaseRouterConfig;
  /** When true, falls back to local /api/chat if ai-router is unavailable before emitting text. */
  enableLocalFallback?: boolean;
  /** When true, grounds the reply with live web search citations. */
  webSearchEnabled?: boolean;
  /** Optional conversation identifier for permanent Supabase memory persistence. */
  conversationId?: string;
  /** Optional Supabase user session JWT for RLS-protected memory retrieval & saving. */
  supabaseAccessToken?: string;
  /** When false, disables automatic memory retrieval/saving for this turn. */
  memoryEnabled?: boolean;
}

function createTimeoutSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

async function consumeStreamOrJson(
  response: Response,
  onDelta: (chunk: string) => void,
): Promise<{ text: string; error: string | null }> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('application/json')) {
    const json = (await response.json()) as unknown;
    const parsed = extractTextFromRouterPayload(json);
    if (parsed.error) return { text: '', error: parsed.error };
    if (parsed.delta) {
      onDelta(parsed.delta);
      return { text: parsed.delta, error: null };
    }
    return { text: '', error: 'NEXORA AI received an empty response from the server.' };
  }

  if (contentType.includes('text/event-stream') && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';
    let streamError: string | null = null;

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const jsonText = line.slice(5).trim();
      if (!jsonText || jsonText === '[DONE]') return;
      try {
        const payload = JSON.parse(jsonText) as unknown;
        const parsed = extractTextFromRouterPayload(payload);
        if (parsed.delta) {
          accumulated += parsed.delta;
          onDelta(parsed.delta);
        } else if (parsed.error) {
          streamError = parsed.error;
        }
      } catch {
        // Skip partial or comment SSE frame
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        for (const rawLine of block.split(/\r?\n/)) {
          processLine(rawLine);
        }
      }
    }

    if (buffer.trim()) {
      for (const rawLine of buffer.split(/\r?\n/)) {
        processLine(rawLine);
      }
    }

    return { text: accumulated, error: streamError };
  }

  const fallbackText = (await response.text()).trim();
  if (fallbackText) {
    onDelta(fallbackText);
    return { text: fallbackText, error: null };
  }
  return { text: '', error: 'NEXORA AI received an empty response.' };
}

async function sendToLocalApiChat(
  params: SendSupabaseChatParams,
): Promise<{ text: string; error: string | null }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.supabaseAccessToken?.trim()) {
    headers.Authorization = `Bearer ${params.supabaseAccessToken.trim()}`;
  }
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers,
    signal: params.signal,
    body: JSON.stringify({
      messages: params.messages,
      userName: params.userName || '',
      customInstructions: params.customInstructions || '',
      responseStyle: params.responseStyle,
      webSearchEnabled: Boolean(params.webSearchEnabled),
      conversationId: params.conversationId || undefined,
      memoryEnabled: params.memoryEnabled !== false,
    }),
  });

  if (!response.ok) {
    const errJson = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error || 'NEXORA AI could not respond right now.');
  }

  return consumeStreamOrJson(response, params.onDelta);
}

export async function sendChatToSupabaseRouter(
  params: SendSupabaseChatParams,
): Promise<{ text: string; error: string | null }> {
  const runtime = getRuntimeSupabaseConfig();
  const supabaseUrl = resolveSupabaseUrl(params.config?.supabaseUrl || runtime.supabaseUrl);
  const publishableKey = (params.config?.publishableKey ?? runtime.publishableKey).trim();
  const routerUrl = getSupabaseAiRouterUrl(supabaseUrl);
  const allowFallback = Boolean(params.enableLocalFallback);

  if (!publishableKey) {
    if (allowFallback) {
      return sendToLocalApiChat(params);
    }
    throw new Error(
      'Supabase publishable key is not configured. Set VITE_SUPABASE_PUBLISHABLE_KEY in your environment variables to connect to the ai-router Edge Function.',
    );
  }

  const lastUserContent =
    [...params.messages].reverse().find((m) => m.role === 'user')?.content || '';
  if (allowFallback && (params.webSearchEnabled || needsRealtimeLocalData(lastUserContent))) {
    return sendToLocalApiChat(params);
  }

  // Anti-stall cooldown: if Supabase ai-router recently returned an upstream outage,
  // route immediately via the live backup server so replies stay fast (~1s), then
  // re-probe Supabase automatically after 60 seconds.
  if (allowFallback && isSupabaseInCooldown()) {
    return sendToLocalApiChat(params);
  }

  let emittedAny = false;
  const wrappedOnDelta = (chunk: string) => {
    emittedAny = true;
    params.onDelta(chunk);
  };

  const timeoutMs = params.config?.timeoutMs ?? SUPABASE_REQUEST_TIMEOUT_MS;
  const { signal, cleanup, didTimeout } = createTimeoutSignal(params.signal, timeoutMs);

  try {
    const headers = buildSupabaseRouterHeaders(publishableKey);
    if (params.supabaseAccessToken?.trim()) {
      headers.Authorization = `Bearer ${params.supabaseAccessToken.trim()}`;
    }
    const response = await fetch(routerUrl, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        messages: params.messages,
        userName: params.userName || '',
        customInstructions: params.customInstructions || '',
        responseStyle: params.responseStyle,
        conversationId: params.conversationId || undefined,
        memoryEnabled: params.memoryEnabled !== false,
        stream: true,
        providerOrder: [...SUPABASE_PROVIDER_FALLBACK_ORDER],
      }),
    });

    if (!response.ok) {
      const rawBody = await response.text().catch(() => '');
      let message = '';
      if (rawBody) {
        try {
          const parsed = JSON.parse(rawBody) as { error?: string; message?: string };
          message = parsed.error || parsed.message || '';
        } catch {
          message = rawBody.slice(0, 220);
        }
      }

      if (allowFallback && !params.signal?.aborted) {
        supabaseCooldownUntilMs = Date.now() + SUPABASE_COOLDOWN_MS;
        return sendToLocalApiChat(params);
      }

      if (response.status === 401 || response.status === 403) {
        throw new Error(
          message
            ? `NEXORA AI authentication error: ${scrubRouterErrorText(message)}`
            : 'Supabase rejected the request (401/403). Verify VITE_SUPABASE_PUBLISHABLE_KEY matches your Supabase project.',
        );
      }
      throw new Error(
        message
          ? scrubRouterErrorText(message)
          : `NEXORA AI could not respond right now (HTTP ${response.status}).`,
      );
    }

    const result = await consumeStreamOrJson(response, wrappedOnDelta);
    if (result.error && !emittedAny && allowFallback && !params.signal?.aborted) {
      supabaseCooldownUntilMs = Date.now() + SUPABASE_COOLDOWN_MS;
      return sendToLocalApiChat(params);
    }
    if (!result.error && result.text) {
      // Confirmed healthy — clear cooldown so Supabase stays primary
      supabaseCooldownUntilMs = 0;
    }
    return result;
  } catch (err) {
    if (params.signal?.aborted) {
      throw err;
    }
    if (allowFallback && !emittedAny) {
      supabaseCooldownUntilMs = Date.now() + SUPABASE_COOLDOWN_MS;
      return sendToLocalApiChat(params);
    }
    if (didTimeout()) {
      throw new Error('NEXORA AI response timed out. Please try again.');
    }
    throw err;
  } finally {
    cleanup();
  }
}
