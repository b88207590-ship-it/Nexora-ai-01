import dns from 'node:dns/promises';
import net from 'node:net';

export type HermesConnectionState =
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'NEEDS CONFIGURATION';

export interface HermesRuntimeStatus {
  state: HermesConnectionState;
  configured: boolean;
  endpointDisplay: string | null;
  authConfigured: boolean;
  latencyMs: number | null;
  models: string[];
  checkedAt: string;
  detail: string;
  freeFirstNote: string;
}

export interface HermesDelegateInput {
  prompt: string;
  systemContext?: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface HermesDelegateResult {
  ok: boolean;
  state: HermesConnectionState | 'FAILED';
  content: string;
  model: string | null;
  latencyMs: number;
  error?: string;
}

function getRawRuntimeUrl(): string {
  return (process.env.HERMES_RUNTIME_URL || '').trim().replace(/\/+$/, '');
}

function getRuntimeApiKey(): string {
  return (process.env.HERMES_API_KEY || '').trim();
}

function isMetadataOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === '169.254.169.254' || lower === 'metadata.google.internal') return true;
  if (net.isIP(lower)) {
    if (lower.startsWith('169.254.')) return true;
    if (lower === '0.0.0.0' || lower === '::') return true;
  }
  return false;
}

export function validateHermesRuntimeUrl(rawUrl: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return { valid: false, normalized: '', error: 'HERMES_RUNTIME_URL is not configured.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'HERMES_RUNTIME_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, normalized: '', error: 'HERMES_RUNTIME_URL must use http:// or https://.' };
  }
  if (isMetadataOrBlockedHost(parsed.hostname)) {
    return { valid: false, normalized: '', error: 'Blocked metadata or unspecified host.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalized: '', error: 'Do not embed credentials in HERMES_RUNTIME_URL.' };
  }
  return { valid: true, normalized: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
}

function maskEndpoint(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return 'configured-endpoint';
  }
}

async function resolveSafeEndpoint(urlStr: string): Promise<{ ok: boolean; error?: string }> {
  const check = validateHermesRuntimeUrl(urlStr);
  if (!check.valid) return { ok: false, error: check.error };
  const parsed = new URL(check.normalized);
  if (parsed.hostname.toLowerCase() === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1') {
    // Allow explicit operator-configured local Hermes sidecar ONLY via server env var
    return { ok: true };
  }
  try {
    const records = await dns.lookup(parsed.hostname, { all: true });
    if (records.some((r) => isMetadataOrBlockedHost(r.address))) {
      return { ok: false, error: 'Host resolved to a blocked address.' };
    }
  } catch {
    // Let fetch report the concrete DNS error honestly
  }
  return { ok: true };
}

/**
 * Probes an externally hosted official NousResearch/hermes-agent OpenAI-compatible
 * API server (`GET /v1/models`). Never fakes CONNECTED status.
 */
export async function probeHermesRuntime(): Promise<HermesRuntimeStatus> {
  const checkedAt = new Date().toISOString();
  const rawUrl = getRawRuntimeUrl();
  const apiKey = getRuntimeApiKey();
  const freeFirstNote =
    'Official Hermes Agent (NousResearch/hermes-agent) is free open-source software. Deploy it separately on your own PC, free Oracle VM, or Docker host and set HERMES_RUNTIME_URL + HERMES_API_KEY in server secrets.';

  if (!rawUrl) {
    return {
      state: 'NEEDS CONFIGURATION',
      configured: false,
      endpointDisplay: null,
      authConfigured: Boolean(apiKey),
      latencyMs: null,
      models: [],
      checkedAt,
      detail:
        'External Hermes Agent runtime is not configured yet (set HERMES_RUNTIME_URL in server environment secrets). NEXORA built-in backend engines remain active.',
      freeFirstNote,
    };
  }

  const safety = await resolveSafeEndpoint(rawUrl);
  if (!safety.ok) {
    return {
      state: 'DISCONNECTED',
      configured: true,
      endpointDisplay: maskEndpoint(rawUrl),
      authConfigured: Boolean(apiKey),
      latencyMs: null,
      models: [],
      checkedAt,
      detail: safety.error || 'Invalid Hermes runtime URL.',
      freeFirstNote,
    };
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const started = Date.now();
  try {
    const res = await fetch(`${rawUrl}/v1/models`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    const latencyMs = Date.now() - started;

    if (!res.ok) {
      return {
        state: 'DISCONNECTED',
        configured: true,
        endpointDisplay: maskEndpoint(rawUrl),
        authConfigured: Boolean(apiKey),
        latencyMs,
        models: [],
        checkedAt,
        detail:
          res.status === 401 || res.status === 403
            ? `Hermes runtime reachable but rejected credentials (HTTP ${res.status}). Check HERMES_API_KEY.`
            : `Hermes runtime returned HTTP ${res.status}.`,
        freeFirstNote,
      };
    }

    const json = (await res.json().catch(() => ({}))) as {
      data?: Array<{ id?: string }>;
    };
    const models = Array.isArray(json.data)
      ? json.data
          .map((m) => (typeof m?.id === 'string' ? m.id.trim() : ''))
          .filter(Boolean)
          .slice(0, 20)
      : [];

    return {
      state: 'CONNECTED',
      configured: true,
      endpointDisplay: maskEndpoint(rawUrl),
      authConfigured: Boolean(apiKey),
      latencyMs,
      models,
      checkedAt,
      detail: `Connected to Hermes Agent runtime (${latencyMs}ms)${models.length ? ` · ${models.length} model(s) discovered` : ''}.`,
      freeFirstNote,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return {
      state: 'DISCONNECTED',
      configured: true,
      endpointDisplay: maskEndpoint(rawUrl),
      authConfigured: Boolean(apiKey),
      latencyMs: Date.now() - started,
      models: [],
      checkedAt,
      detail: `Could not reach Hermes runtime: ${msg.slice(0, 180)}.`,
      freeFirstNote,
    };
  }
}

/**
 * Delegates a prompt to the official Hermes Agent OpenAI-compatible `/v1/chat/completions` endpoint.
 */
export async function delegateToHermesRuntime(
  input: HermesDelegateInput,
): Promise<HermesDelegateResult> {
  const rawUrl = getRawRuntimeUrl();
  const apiKey = getRuntimeApiKey();
  const started = Date.now();

  if (!rawUrl) {
    return {
      ok: false,
      state: 'NEEDS CONFIGURATION',
      content: '',
      model: null,
      latencyMs: 0,
      error: 'HERMES_RUNTIME_URL is not configured.',
    };
  }

  const safety = await resolveSafeEndpoint(rawUrl);
  if (!safety.ok) {
    return {
      ok: false,
      state: 'DISCONNECTED',
      content: '',
      model: null,
      latencyMs: 0,
      error: safety.error || 'Invalid HERMES_RUNTIME_URL.',
    };
  }

  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (input.systemContext?.trim()) {
    messages.push({ role: 'system', content: input.systemContext.trim().slice(0, 6000) });
  }
  messages.push({ role: 'user', content: input.prompt.trim().slice(0, 8000) });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const timeoutSignal = AbortSignal.timeout(Math.min(Math.max(input.timeoutMs ?? 25_000, 3_000), 60_000));
  const combinedSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal;

  try {
    const res = await fetch(`${rawUrl}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: input.model || 'hermes-agent',
        messages,
        stream: false,
      }),
      signal: combinedSignal,
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        ok: false,
        state: 'FAILED',
        content: '',
        model: null,
        latencyMs,
        error: `Hermes runtime responded HTTP ${res.status}.`,
      };
    }
    const json = (await res.json().catch(() => ({}))) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content?.trim() || '';
    if (!content) {
      return {
        ok: false,
        state: 'FAILED',
        content: '',
        model: json.model || null,
        latencyMs,
        error: 'Hermes runtime returned an empty response.',
      };
    }
    return {
      ok: true,
      state: 'CONNECTED',
      content,
      model: json.model || input.model || 'hermes-agent',
      latencyMs,
    };
  } catch (err) {
    return {
      ok: false,
      state: 'DISCONNECTED',
      content: '',
      model: null,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'Hermes delegation failed.',
    };
  }
}
