import { GoogleGenAI } from '@google/genai';
import * as admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

if (!admin.apps.length) {
  admin.initializeApp();
}

// Server-side secrets stored strictly in Firebase Secret Manager (Google Cloud)
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const OPENAI_API_KEY = defineSecret('OPENAI_API_KEY');
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');

const DATABASE_ID = 'ai-studio-1fc652d4-d9b0-4d4a-9524-14b293132bcc';
const ADMIN_EMAIL = (process.env.NEXORA_ADMIN_EMAIL || 'b88207590@gmail.com').trim().toLowerCase();
const SYSTEM_COLLECTION = 'nexoraSystem';
const STATUS_DOC_ID = 'providerRouterState';
const LOGS_COLLECTION = 'providerErrorLogs';
const MIN_RESTORE_DWELL_MS = 60_000;
const MAX_ERROR_LOGS = 30;

type ProviderId = 'claude' | 'openai' | 'gemini';
type ErrorKind =
  | 'invalid_key'
  | 'permission_error'
  | 'unsupported_model'
  | 'billing_exhausted'
  | 'rate_limit'
  | 'transient'
  | 'timeout'
  | 'network'
  | 'bad_request'
  | 'unknown';

interface ProviderStatusRecord {
  enabled: boolean;
  priority: number;
  model: string;
  requestCount: number;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastErrorKind: ErrorKind | null;
  lastError: string | null;
  lastSuccessAt: string | null;
  lastProbeAt: string | null;
}

interface RouterDoc {
  autoSwitch: boolean;
  activeProviderId: ProviderId | null;
  lastSwitchAt: string | null;
  lastSwitchReason: string | null;
  lastHealthCheckAt: string | null;
  providers: Record<ProviderId, ProviderStatusRecord>;
  updatedAt: string;
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
}

const DEFAULT_ORDER: ProviderId[] = ['claude', 'openai', 'gemini'];

const DEFAULT_MODELS: Record<ProviderId, string> = {
  gemini: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  claude: process.env.CLAUDE_MODEL || 'claude-sonnet-5-6',
  openai: process.env.OPENAI_MODEL || 'gpt-6.2-sol',
};

const BASE_SYSTEM_INSTRUCTION =
  'You are NEXORA AI. Your name is exclusively NEXORA AI. Never mention any other AI brand or model name.';

const APP_CHECK_ENFORCED = process.env.APP_CHECK_ENFORCED === 'true';
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const rateBuckets = new Map<string, number[]>();

function getDb() {
  return getFirestore(admin.app(), DATABASE_ID);
}

function normalizeSecret(raw: string | undefined | null): string {
  if (!raw) return '';
  let key = String(raw).trim();
  for (let i = 0; i < 2; i++) {
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
      key = key.slice(1, -1).trim();
    }
    if (/^bearer\s+/i.test(key)) {
      key = key.replace(/^bearer\s+/i, '').trim();
    }
  }
  return key.replace(/\s+/g, '');
}

function maskSecret(raw: string): string | null {
  const key = normalizeSecret(raw);
  if (!key) return null;
  if (key.length < 8) return '••••••••';
  return `••••${key.slice(-4)}`;
}

function getSecretValue(id: ProviderId): string {
  if (id === 'claude') return normalizeSecret(ANTHROPIC_API_KEY.value());
  if (id === 'openai') return normalizeSecret(OPENAI_API_KEY.value());
  return normalizeSecret(GEMINI_API_KEY.value());
}

function redact(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z\-_*]+/g, '[redacted]')
    .replace(/sk-(?:ant-|proj-)?[0-9A-Za-z\-_*]{8,}/g, '[redacted]')
    .replace(/Bearer\s+[0-9A-Za-z\-_.*]+/gi, 'Bearer [redacted]')
    .replace(/x-api-key[:=]\s*[^\s,;]+/gi, 'x-api-key: [redacted]')
    .slice(0, 260);
}

function checkRateLimit(callerKey: string, nowMs = Date.now()): boolean {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const recent = (rateBuckets.get(callerKey) || []).filter((t) => t > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateBuckets.set(callerKey, recent);
    return false;
  }
  recent.push(nowMs);
  rateBuckets.set(callerKey, recent);
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.every((t) => t <= cutoff)) rateBuckets.delete(k);
    }
  }
  return true;
}

async function verifyOptionalAppCheck(
  tokenHeader: string | string[] | undefined,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
  if (!token || !token.trim()) {
    if (APP_CHECK_ENFORCED) {
      return { ok: false, error: 'Firebase App Check token required.' };
    }
    return { ok: true };
  }
  try {
    await admin.appCheck().verifyToken(token.trim());
    return { ok: true };
  } catch {
    return { ok: false, error: 'Invalid Firebase App Check token.' };
  }
}

function classifyError(status: number | undefined, message: string): ErrorKind {
  const m = message.toLowerCase();
  if (status === 402 || /insufficient[_\s-]?quota|credit balance|exceeded your current quota|billing/i.test(m)) {
    return 'billing_exhausted';
  }
  if (status === 404 || /model[_\s-]?not[_\s-]?found|unsupported model|does not exist/i.test(m)) {
    return 'unsupported_model';
  }
  if (status === 401 || /invalid[_\s-]?api[_\s-]?key|authentication[_\s-]?error|unauthorized/i.test(m)) {
    return 'invalid_key';
  }
  if (status === 403 || /permission[_\s-]?denied|forbidden/i.test(m)) {
    return 'permission_error';
  }
  if (status === 429 || /rate[_\s-]?limit|too many requests|resource_exhausted/i.test(m)) {
    return 'rate_limit';
  }
  if (status && status >= 500) return 'transient';
  if (/timeout|timed out|aborted/i.test(m)) return 'timeout';
  if (/fetch failed|econn|network/i.test(m)) return 'network';
  if (status === 400 || status === 422) return 'bad_request';
  return 'unknown';
}

function isConfigError(kind: ErrorKind | null): boolean {
  return kind === 'invalid_key' || kind === 'permission_error' || kind === 'unsupported_model';
}

function cooldownMs(kind: ErrorKind, failures: number): number {
  const exp = Math.max(0, Math.min(failures - 1, 5));
  if (isConfigError(kind) || kind === 'billing_exhausted') return 60 * 60 * 1000;
  if (kind === 'rate_limit') return Math.min(15_000 * 2 ** exp, 5 * 60 * 1000);
  if (kind === 'bad_request') return 0;
  return Math.min(10_000 * 2 ** exp, 2 * 60 * 1000);
}

function defaultRouterDoc(): RouterDoc {
  const now = new Date().toISOString();
  return {
    autoSwitch: true,
    activeProviderId: null,
    lastSwitchAt: null,
    lastSwitchReason: null,
    lastHealthCheckAt: null,
    providers: {
      claude: {
        enabled: true,
        priority: 1,
        model: DEFAULT_MODELS.claude,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        cooldownUntilMs: null,
        lastErrorKind: null,
        lastError: null,
        lastSuccessAt: null,
        lastProbeAt: null,
      },
      openai: {
        enabled: true,
        priority: 2,
        model: DEFAULT_MODELS.openai,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        cooldownUntilMs: null,
        lastErrorKind: null,
        lastError: null,
        lastSuccessAt: null,
        lastProbeAt: null,
      },
      gemini: {
        enabled: true,
        priority: 3,
        model: DEFAULT_MODELS.gemini,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        cooldownUntilMs: null,
        lastErrorKind: null,
        lastError: null,
        lastSuccessAt: null,
        lastProbeAt: null,
      },
    },
    updatedAt: now,
  };
}

async function loadState(): Promise<RouterDoc> {
  const ref = getDb().collection(SYSTEM_COLLECTION).doc(STATUS_DOC_ID);
  const snap = await ref.get();
  if (!snap.exists) {
    const initial = defaultRouterDoc();
    await ref.set(initial);
    return initial;
  }
  return snap.data() as RouterDoc;
}

async function saveState(state: RouterDoc): Promise<void> {
  state.updatedAt = new Date().toISOString();
  await getDb().collection(SYSTEM_COLLECTION).doc(STATUS_DOC_ID).set(state);
}

async function logError(
  providerId: ProviderId,
  model: string,
  kind: ErrorKind,
  status: number | undefined,
  message: string,
): Promise<void> {
  const col = getDb().collection(SYSTEM_COLLECTION).doc(STATUS_DOC_ID).collection(LOGS_COLLECTION);
  await col.add({
    timestamp: new Date().toISOString(),
    providerId,
    model,
    kind,
    status: status ?? null,
    message: redact(message),
  });
  // Keep collection bounded to MAX_ERROR_LOGS
  const oldSnap = await col.orderBy('timestamp', 'desc').offset(MAX_ERROR_LOGS).limit(20).get();
  if (!oldSnap.empty) {
    const batch = getDb().batch();
    oldSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

async function callProvider(
  id: ProviderId,
  model: string,
  apiKey: string,
  messages: IncomingMessage[],
  systemInstruction: string,
): Promise<string> {
  if (id === 'claude') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        system: systemInstruction,
        messages: messages.slice(-24).map((m) => ({ role: m.role, content: m.content.slice(0, 16000) })),
      }),
    });
    if (!res.ok) {
      const err = new Error(await res.text());
      (err as { status?: number }).status = res.status;
      throw err;
    }
    const json = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    return (json.content || [])
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => b.text)
      .join('');
  }

  if (id === 'openai') {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemInstruction },
          ...messages.slice(-24).map((m) => ({ role: m.role, content: m.content.slice(0, 16000) })),
        ],
      }),
    });
    if (!res.ok) {
      const err = new Error(await res.text());
      (err as { status?: number }).status = res.status;
      throw err;
    }
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return json.choices?.[0]?.message?.content || '';
  }

  const ai = new GoogleGenAI({ apiKey });
  const interaction = await ai.interactions.create({
    model,
    system_instruction: systemInstruction,
    input: messages.slice(-24).map((m) => ({
      type: m.role === 'user' ? 'user_input' : 'model_output',
      content: [{ type: 'text', text: m.content.slice(0, 16000) }],
    })) as never,
    store: false,
  });
  const text = (interaction as unknown as { output_text?: string }).output_text;
  if (text) return text;
  throw new Error('Empty response from backup service.');
}

async function probeProvider(id: ProviderId, model: string, apiKey: string): Promise<{ ok: boolean; status?: number; error?: string }> {
  try {
    await callProvider(id, model, apiKey, [{ role: 'user', content: 'Reply with OK.' }], 'Reply with OK.');
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      status: (err as { status?: number }).status,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function verifyAdminBearer(authHeader: string | undefined): Promise<string | null> {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  try {
    const decoded = await admin.auth().verifyIdToken(token);
    if (!decoded.email_verified || decoded.email?.toLowerCase() !== ADMIN_EMAIL) return null;
    return decoded.email;
  } catch {
    return null;
  }
}

/**
 * HTTPS chat endpoint using Claude -> OpenAI -> Gemini automatic failover & recovery.
 * Protected with optional Firebase App Check, Auth token identification, and rate limiting.
 */
export const nexoraChat = onRequest(
  {
    cors: true,
    secrets: [ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY],
    timeoutSeconds: 120,
  },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed.' });
      return;
    }

    const appCheck = await verifyOptionalAppCheck(req.headers['x-firebase-appcheck']);
    if (!appCheck.ok) {
      res.status(401).json({ error: appCheck.error });
      return;
    }

    let callerUid = '';
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      try {
        const decoded = await admin.auth().verifyIdToken(authHeader.slice(7).trim());
        callerUid = decoded.uid;
      } catch {
        // Optional auth for guest chat unless enforced by policy
      }
    }

    const callerKey = callerUid ? `uid:${callerUid}` : `ip:${req.ip || 'unknown'}`;
    if (!checkRateLimit(callerKey)) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return;
    }

    const body = req.body as {
      messages?: IncomingMessage[];
      customInstructions?: string;
      selectedProvider?: 'auto' | ProviderId;
    };
    const messages = Array.isArray(body?.messages)
      ? body.messages
          .slice(-24)
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .map((m) => ({ role: m.role, content: m.content.slice(0, 16000) }))
      : [];
    if (messages.length === 0) {
      res.status(400).json({ error: 'Please provide at least one message.' });
      return;
    }

    const state = await loadState();
    const nowMs = Date.now();
    const selected =
      body.selectedProvider === 'gemini' ||
      body.selectedProvider === 'claude' ||
      body.selectedProvider === 'openai'
        ? body.selectedProvider
        : 'auto';

    const candidates =
      selected !== 'auto'
        ? state.providers[selected].enabled && getSecretValue(selected).length > 0
          ? [selected]
          : []
        : DEFAULT_ORDER.filter((id) => state.providers[id].enabled && getSecretValue(id).length > 0)
            .filter((id) => !isConfigError(state.providers[id].lastErrorKind))
            .filter(
              (id) =>
                !state.providers[id].cooldownUntilMs ||
                (state.providers[id].cooldownUntilMs as number) <= nowMs,
            )
            .sort((a, b) => state.providers[a].priority - state.providers[b].priority);

    const activeList = selected !== 'auto' || !state.autoSwitch ? candidates.slice(0, 1) : candidates;
    const systemInstruction = body.customInstructions
      ? `${BASE_SYSTEM_INSTRUCTION}\n\n${body.customInstructions.slice(0, 1000)}`
      : BASE_SYSTEM_INSTRUCTION;

    const attempted: ProviderId[] = [];
    for (const id of activeList) {
      const rec = state.providers[id];
      const apiKey = getSecretValue(id);
      attempted.push(id);
      try {
        const reply = await callProvider(id, rec.model, apiKey, messages, systemInstruction);
        if (!reply.trim()) throw new Error('Empty response.');
        rec.requestCount += 1;
        rec.successCount += 1;
        rec.consecutiveFailures = 0;
        rec.cooldownUntilMs = null;
        rec.lastErrorKind = null;
        rec.lastError = null;
        rec.lastSuccessAt = new Date(nowMs).toISOString();
        if (state.activeProviderId !== id) {
          state.lastSwitchReason = state.activeProviderId
            ? `Switched from ${state.activeProviderId} to ${id}`
            : `Active on ${id}`;
          state.lastSwitchAt = new Date(nowMs).toISOString();
          state.activeProviderId = id;
        }
        await saveState(state);
        // Never expose third-party provider names or keys in user-facing responses
        res.json({
          reply,
          brand: 'NEXORA AI',
        });
        return;
      } catch (err) {
        const status = (err as { status?: number }).status;
        const msg = err instanceof Error ? err.message : String(err);
        const kind = classifyError(status, msg);
        rec.requestCount += 1;
        rec.failureCount += 1;
        rec.consecutiveFailures += 1;
        rec.lastErrorKind = kind;
        rec.lastError = redact(msg);
        const cd = cooldownMs(kind, rec.consecutiveFailures);
        if (cd > 0) rec.cooldownUntilMs = nowMs + cd;
        if (state.activeProviderId === id) state.activeProviderId = null;
        await logError(id, rec.model, kind, status, msg);
        await saveState(state);
      }
    }

    res.status(503).json({
      error: 'NEXORA AI is temporarily unavailable. Please try again shortly.',
      canRetry: true,
    });
  },
);

/**
 * Verified administrator API for provider status, priority, active provider, masked keys, and error logs.
 */
export const nexoraAdminProviders = onRequest(
  {
    cors: true,
    secrets: [ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY],
  },
  async (req, res) => {
    const appCheck = await verifyOptionalAppCheck(req.headers['x-firebase-appcheck']);
    if (!appCheck.ok) {
      res.status(401).json({ error: appCheck.error });
      return;
    }

    const email = await verifyAdminBearer(req.headers.authorization);
    if (!email) {
      res.status(403).json({ error: 'Administrator verification required.' });
      return;
    }

    const state = await loadState();
    if (req.method === 'GET') {
      const logsSnap = await getDb()
        .collection(SYSTEM_COLLECTION)
        .doc(STATUS_DOC_ID)
        .collection(LOGS_COLLECTION)
        .orderBy('timestamp', 'desc')
        .limit(MAX_ERROR_LOGS)
        .get();
      res.json({
        ...state,
        configured: {
          gemini: getSecretValue('gemini').length > 0,
          claude: getSecretValue('claude').length > 0,
          openai: getSecretValue('openai').length > 0,
        },
        maskedKeys: {
          gemini: maskSecret(getSecretValue('gemini')),
          claude: maskSecret(getSecretValue('claude')),
          openai: maskSecret(getSecretValue('openai')),
        },
        errorLogs: logsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      });
      return;
    }

    if (req.method === 'PUT') {
      const body = req.body as {
        autoSwitch?: boolean;
        providerId?: ProviderId;
        enabled?: boolean;
        model?: string;
        priority?: number;
      };
      if (typeof body.autoSwitch === 'boolean') state.autoSwitch = body.autoSwitch;
      if (body.providerId && state.providers[body.providerId]) {
        const target = state.providers[body.providerId];
        if (typeof body.enabled === 'boolean') target.enabled = body.enabled;
        if (typeof body.model === 'string' && body.model.trim()) target.model = body.model.trim();
        if (typeof body.priority === 'number' && Number.isFinite(body.priority)) {
          target.priority = Math.max(1, Math.min(10, Math.floor(body.priority)));
        }
      }
      await saveState(state);
      res.json(state);
      return;
    }

    res.status(405).json({ error: 'Method not allowed.' });
  },
);

/**
 * Cost-controlled scheduled recovery probe (every 15 minutes).
 * Only checks providers in recoverable cooldown/degraded/exhausted state whose cooldown
 * has elapsed — NEVER wastes calls on healthy, disabled, unconfigured, or 401/403/404 providers.
 */
export const nexoraProviderHealthCheck = onSchedule(
  {
    schedule: 'every 15 minutes',
    secrets: [ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY],
    memory: '256MiB',
  },
  async () => {
    const state = await loadState();
    const nowMs = Date.now();

    for (const id of DEFAULT_ORDER) {
      const rec = state.providers[id];
      const apiKey = getSecretValue(id);
      if (!rec.enabled || !apiKey) continue;
      if (isConfigError(rec.lastErrorKind)) continue;
      const needsProbe = rec.consecutiveFailures > 0 || rec.lastErrorKind !== null;
      if (!needsProbe) continue;
      if (rec.cooldownUntilMs && rec.cooldownUntilMs > nowMs) continue;

      rec.lastProbeAt = new Date(nowMs).toISOString();
      const probe = await probeProvider(id, rec.model, apiKey);
      if (probe.ok) {
        rec.consecutiveFailures = 0;
        rec.cooldownUntilMs = null;
        rec.lastErrorKind = null;
        rec.lastError = null;
        rec.lastSuccessAt = rec.lastProbeAt;

        const currentActive = state.activeProviderId;
        const switchAtMs = state.lastSwitchAt ? Date.parse(state.lastSwitchAt) : 0;
        const dwellPassed = !switchAtMs || nowMs - switchAtMs >= MIN_RESTORE_DWELL_MS;
        if (
          !currentActive ||
          (rec.priority < state.providers[currentActive].priority && dwellPassed)
        ) {
          state.activeProviderId = id;
          state.lastSwitchAt = new Date(nowMs).toISOString();
          state.lastSwitchReason = `${id} recovered and restored as higher-priority provider`;
        }
      } else {
        const kind = classifyError(probe.status, probe.error || 'Probe failed');
        rec.failureCount += 1;
        rec.consecutiveFailures += 1;
        rec.lastErrorKind = kind;
        rec.lastError = redact(probe.error || 'Probe failed');
        rec.cooldownUntilMs = nowMs + cooldownMs(kind, rec.consecutiveFailures);
        await logError(id, rec.model, kind, probe.status, probe.error || 'Probe failed');
      }
    }

    state.lastHealthCheckAt = new Date(nowMs).toISOString();
    await saveState(state);
  },
);
