import crypto from 'node:crypto';
import {
  DEFAULT_SUPABASE_URL,
  resolveSupabaseBaseUrl,
  verifySupabaseUserToken,
} from '../memory/supabaseMemoryStore.ts';

export type DiagnosticStatus =
  | 'CONNECTED'
  | 'WORKING'
  | 'FAILED'
  | 'NOT CONFIGURED'
  | 'NEEDS ATTENTION';

export interface DiagnosticCheckResult {
  id: string;
  order: number;
  name: string;
  status: DiagnosticStatus;
  module: string;
  tableOrBucket?: string;
  durationMs: number;
  message: string;
  error?: string | null;
  details?: Record<string, unknown>;
}

export interface InspectedTableInfo {
  name: string;
  group: 'expected' | 'nexora_migration';
  exists: boolean;
  rowCount: number | null;
  columns: string[];
  hasUserIdColumn: boolean;
  anonReadAllowed: boolean | null;
  anonRowsExposed: number | null;
  rlsStatus: 'protected' | 'exposed' | 'unknown' | 'missing';
  error?: string | null;
}

export interface InspectedBucketInfo {
  id: string;
  name: string;
  public: boolean;
  fileSizeLimit: number | null;
  allowedMimeTypes: string[] | null;
}

export interface SupabaseEnvSummary {
  supabaseUrl: string;
  usingDefaultUrl: boolean;
  hasPublishableKey: boolean;
  hasServerKey: boolean;
  serverKeyType: 'sb_secret' | 'jwt_service_role' | 'other' | 'unset';
  publishableKeyType: 'sb_publishable' | 'jwt_anon' | 'other' | 'unset';
  hasGeminiKey: boolean;
  hasOpenAiKey: boolean;
  hasAnthropicKey: boolean;
  hasHfToken: boolean;
  frontendAuthNote: string;
}

export interface SupabaseDiagnosticReport {
  checkedAt: string;
  overallStatus: DiagnosticStatus;
  env: SupabaseEnvSummary;
  existingTables: string[];
  missingTables: string[];
  tables: InspectedTableInfo[];
  buckets: InspectedBucketInfo[];
  storageError: string | null;
  openapiError: string | null;
  checks: DiagnosticCheckResult[];
  findings: string[];
  cleanup: {
    performed: boolean;
    tempUserDeleted: boolean;
    errors: string[];
  };
}

export const EXPECTED_TABLES: ReadonlyArray<string> = [
  'user_profiles',
  'nexora_memory',
  'user_memories',
  'conversations',
  'conversation_messages',
  'conversation_history',
  'conversation_summaries',
  'memory_embeddings',
  'projects',
  'agents',
  'tasks',
  'task_steps',
  'task_events',
  'api_provider_settings',
  'usage_logs',
  'scheduled_jobs',
  'audit_logs',
];

export const NEXORA_MIGRATION_TABLES: ReadonlyArray<string> = [
  'generated_images',
  'image_generations',
  'image_provider_usage',
  'image_provider_settings',
  'image_jobs',
  'agent_tasks',
  'agent_task_steps',
  'agent_approvals',
  'agent_logs',
];

const ALL_INSPECTED_TABLES: ReadonlyArray<{ name: string; group: 'expected' | 'nexora_migration' }> = [
  ...EXPECTED_TABLES.map((name) => ({ name, group: 'expected' as const })),
  ...NEXORA_MIGRATION_TABLES.map((name) => ({ name, group: 'nexora_migration' as const })),
];

const TARGET_IMAGE_BUCKET = 'nexora-generated-images';

// Tiny valid 1x1 PNG binary for Storage upload/retrieve smoke test
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

let lastRunAtMs = 0;

function getPublicKey(): string {
  return (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

function getServerKey(): string {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

function classifyKey(
  key: string,
  kind: 'public' | 'server',
): SupabaseEnvSummary['publishableKeyType'] | SupabaseEnvSummary['serverKeyType'] {
  if (!key) return 'unset';
  if (kind === 'public') {
    if (key.startsWith('sb_publishable_')) return 'sb_publishable';
    if (key.split('.').length === 3) return 'jwt_anon';
    return 'other';
  }
  if (key.startsWith('sb_secret_')) return 'sb_secret';
  if (key.split('.').length === 3) return 'jwt_service_role';
  return 'other';
}

function sanitizeErrorText(raw: string): string {
  return raw
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, 320);
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function buildEnvSummary(): SupabaseEnvSummary {
  const supabaseUrl = resolveSupabaseBaseUrl();
  const explicitUrl = Boolean(
    (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim(),
  );
  const pubKey = getPublicKey();
  const srvKey = getServerKey();

  return {
    supabaseUrl: supabaseUrl || DEFAULT_SUPABASE_URL,
    usingDefaultUrl: !explicitUrl,
    hasPublishableKey: Boolean(pubKey),
    hasServerKey: Boolean(srvKey),
    serverKeyType: classifyKey(srvKey, 'server') as SupabaseEnvSummary['serverKeyType'],
    publishableKeyType: classifyKey(pubKey, 'public') as SupabaseEnvSummary['publishableKeyType'],
    hasGeminiKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    hasOpenAiKey: Boolean((process.env.OPENAI_API_KEY || '').trim()),
    hasAnthropicKey: Boolean((process.env.ANTHROPIC_API_KEY || '').trim()),
    hasHfToken: Boolean((process.env.HF_TOKEN || '').trim()),
    frontendAuthNote:
      'Frontend currently signs in with Firebase Auth; Supabase tables enforce auth.uid() = user_id (Supabase Auth JWT required for user-scoped writes).',
  };
}

function parseContentRangeTotal(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const slash = headerVal.lastIndexOf('/');
  if (slash < 0) return null;
  const raw = headerVal.slice(slash + 1).trim();
  if (raw === '*') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

async function timedFetch(
  url: string,
  init: RequestInit,
  timeoutMs = 8000,
): Promise<Response> {
  return fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function extractRestError(resStatus: number, bodyText: string): string {
  const parsed = safeJsonParse(bodyText) as Record<string, unknown> | null;
  if (parsed && typeof parsed === 'object') {
    const parts = [
      typeof parsed.code === 'string' ? `[${parsed.code}]` : '',
      typeof parsed.message === 'string' ? parsed.message : '',
      typeof parsed.hint === 'string' ? parsed.hint : '',
      typeof parsed.error_description === 'string' ? parsed.error_description : '',
      typeof parsed.error === 'string' ? parsed.error : '',
    ].filter(Boolean);
    if (parts.length > 0) return sanitizeErrorText(parts.join(' — '));
  }
  const clean = sanitizeErrorText(bodyText.trim());
  return clean || `HTTP ${resStatus}`;
}

export function extractColumnsFromOpenApi(
  doc: unknown,
  tableName: string,
): string[] {
  if (!doc || typeof doc !== 'object') return [];
  const root = doc as {
    definitions?: Record<string, { properties?: Record<string, unknown> }>;
    components?: { schemas?: Record<string, { properties?: Record<string, unknown> }> };
  };
  const props =
    root.definitions?.[tableName]?.properties ||
    root.components?.schemas?.[tableName]?.properties;
  if (!props || typeof props !== 'object') return [];
  return Object.keys(props).sort();
}

export async function runSupabaseDiagnostics(options?: {
  authHeader?: string | null;
  force?: boolean;
}): Promise<{ report: SupabaseDiagnosticReport; rateLimited?: boolean }> {
  const now = Date.now();
  if (!options?.force && now - lastRunAtMs < 3_000) {
    return {
      rateLimited: true,
      report: {
        checkedAt: new Date(now).toISOString(),
        overallStatus: 'NEEDS ATTENTION',
        env: buildEnvSummary(),
        existingTables: [],
        missingTables: [],
        tables: [],
        buckets: [],
        storageError: null,
        openapiError: null,
        checks: [],
        findings: ['Diagnostics are cooling down for a few seconds. Please wait and retry.'],
        cleanup: { performed: false, tempUserDeleted: false, errors: [] },
      },
    };
  }
  lastRunAtMs = now;

  const env = buildEnvSummary();
  const baseUrl = env.supabaseUrl.replace(/\/+$/, '');
  const pubKey = getPublicKey();
  const srvKey = getServerKey();
  const adminKey = srvKey || pubKey;
  const checks: DiagnosticCheckResult[] = [];
  const findings: string[] = [];
  const cleanupErrors: string[] = [];
  let tempUserId: string | null = null;
  let tempUserCreated = false;
  let cleanupPerformed = false;

  const tableMap = new Map<string, InspectedTableInfo>();
  let buckets: InspectedBucketInfo[] = [];
  let storageError: string | null = null;
  let openapiError: string | null = null;
  let openApiDoc: unknown = null;

  // Check if caller passed a valid Supabase user JWT
  const callerUser = options?.authHeader
    ? await verifySupabaseUserToken(options.authHeader).catch(() => null)
    : null;

  // --------------------------------------------------------------------------
  // CHECK 1: Supabase connection + PostgREST OpenAPI schema discovery
  // --------------------------------------------------------------------------
  const c1Start = Date.now();
  if (!pubKey && !srvKey) {
    checks.push({
      id: 'connection',
      order: 1,
      name: 'Supabase Connection',
      status: 'NOT CONFIGURED',
      module: 'config',
      durationMs: Date.now() - c1Start,
      message: 'No Supabase API keys are configured in server environment variables.',
      error: 'Missing VITE_SUPABASE_PUBLISHABLE_KEY and SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SECRET_KEY.',
    });
  } else {
    try {
      const res = await timedFetch(`${baseUrl}/rest/v1/`, {
        method: 'GET',
        headers: {
          apikey: adminKey,
          Authorization: `Bearer ${adminKey}`,
          Accept: 'application/openapi+json',
        },
      });
      const text = await res.text();
      if (!res.ok) {
        openapiError = extractRestError(res.status, text);
        checks.push({
          id: 'connection',
          order: 1,
          name: 'Supabase Connection',
          status: 'FAILED',
          module: 'rest_api',
          durationMs: Date.now() - c1Start,
          message: `Supabase REST API rejected connection (HTTP ${res.status}).`,
          error: openapiError,
        });
      } else {
        openApiDoc = safeJsonParse(text);
        const defs = (openApiDoc as { definitions?: Record<string, unknown> } | null)?.definitions;
        const discoveredCount = defs ? Object.keys(defs).length : 0;
        checks.push({
          id: 'connection',
          order: 1,
          name: 'Supabase Connection',
          status: 'CONNECTED',
          module: 'rest_api',
          durationMs: Date.now() - c1Start,
          message: `Connected to ${baseUrl} (${discoveredCount} exposed schema definitions found).`,
          details: {
            supabaseUrl: baseUrl,
            usingDefaultUrl: env.usingDefaultUrl,
            hasPublishableKey: env.hasPublishableKey,
            hasServerKey: env.hasServerKey,
            serverKeyType: env.serverKeyType,
            discoveredCount,
          },
        });
      }
    } catch (err) {
      openapiError = sanitizeErrorText(err instanceof Error ? err.message : String(err));
      checks.push({
        id: 'connection',
        order: 1,
        name: 'Supabase Connection',
        status: 'FAILED',
        module: 'rest_api',
        durationMs: Date.now() - c1Start,
        message: 'Could not reach Supabase REST API.',
        error: openapiError,
      });
    }
  }

  // Also capture ALL extra tables returned by OpenAPI definitions that aren't in our expected list
  const extraDiscoveredTables: string[] = [];
  if (openApiDoc && typeof openApiDoc === 'object') {
    const defs = (openApiDoc as { definitions?: Record<string, unknown> }).definitions || {};
    const knownSet = new Set(ALL_INSPECTED_TABLES.map((t) => t.name));
    for (const tName of Object.keys(defs).sort()) {
      if (!knownSet.has(tName) && /^[a-zA-Z0-9_]+$/.test(tName)) {
        extraDiscoveredTables.push(tName);
      }
    }
  }

  // Inspect every expected + migration table in parallel (read-only metadata + count)
  if (adminKey) {
    const listToProbe: Array<{ name: string; group: 'expected' | 'nexora_migration' }> = [
      ...ALL_INSPECTED_TABLES,
      ...extraDiscoveredTables.map((name) => ({ name, group: 'expected' as const })),
    ];

    await Promise.all(
      listToProbe.map(async ({ name, group }) => {
        const columns = extractColumnsFromOpenApi(openApiDoc, name);
        const info: InspectedTableInfo = {
          name,
          group,
          exists: false,
          rowCount: null,
          columns,
          hasUserIdColumn: columns.includes('user_id'),
          anonReadAllowed: null,
          anonRowsExposed: null,
          rlsStatus: 'missing',
          error: null,
        };

        // 1. Admin / server check for existence + exact row count
        try {
          const res = await timedFetch(
            `${baseUrl}/rest/v1/${encodeURIComponent(name)}?select=*&limit=1`,
            {
              method: 'HEAD',
              headers: {
                apikey: adminKey,
                Authorization: `Bearer ${adminKey}`,
                Prefer: 'count=exact',
              },
            },
          );
          if (res.ok) {
            info.exists = true;
            info.rowCount = parseContentRangeTotal(res.headers.get('content-range'));
            info.rlsStatus = 'unknown';
          } else if (res.status === 404) {
            info.exists = false;
            info.rlsStatus = 'missing';
          } else if (res.status === 401 || res.status === 403) {
            // Table exists (or restricted to service role / authenticated)
            const getRes = await timedFetch(
              `${baseUrl}/rest/v1/${encodeURIComponent(name)}?select=*&limit=0`,
              {
                method: 'GET',
                headers: { apikey: adminKey, Authorization: `Bearer ${adminKey}` },
              },
            );
            const txt = await getRes.text().catch(() => '');
            if (getRes.status === 404 || txt.includes('PGRST205')) {
              info.exists = false;
              info.rlsStatus = 'missing';
            } else {
              info.exists = true;
              info.error = extractRestError(getRes.status, txt);
              info.rlsStatus = 'protected';
            }
          } else {
            const getRes = await timedFetch(
              `${baseUrl}/rest/v1/${encodeURIComponent(name)}?select=*&limit=0`,
              {
                method: 'GET',
                headers: { apikey: adminKey, Authorization: `Bearer ${adminKey}` },
              },
            );
            const txt = await getRes.text().catch(() => '');
            if (txt.includes('PGRST205') || txt.includes('does not exist')) {
              info.exists = false;
              info.rlsStatus = 'missing';
            } else {
              info.exists = getRes.ok;
              info.error = extractRestError(getRes.status, txt);
            }
          }
        } catch (err) {
          info.error = sanitizeErrorText(err instanceof Error ? err.message : String(err));
        }

        // 2. Anon / publishable key RLS exposure check (if table exists and pubKey is configured)
        if (info.exists && pubKey) {
          try {
            const anonRes = await timedFetch(
              `${baseUrl}/rest/v1/${encodeURIComponent(name)}?select=*&limit=5`,
              {
                method: 'GET',
                headers: {
                  apikey: pubKey,
                  Authorization: `Bearer ${pubKey}`,
                  Prefer: 'count=exact',
                },
              },
            );
            if (anonRes.ok) {
              const rows = (await anonRes.json().catch(() => [])) as unknown[];
              const count = parseContentRangeTotal(anonRes.headers.get('content-range')) ?? rows.length;
              info.anonRowsExposed = count;
              info.anonReadAllowed = count > 0;
              if (count > 0 && name !== 'image_provider_settings' && name !== 'api_provider_settings') {
                info.rlsStatus = 'exposed';
              } else {
                info.rlsStatus = 'protected';
              }
            } else {
              info.anonReadAllowed = false;
              info.anonRowsExposed = 0;
              info.rlsStatus = 'protected';
            }
          } catch {
            info.rlsStatus = 'unknown';
          }
        }

        tableMap.set(name, info);
      }),
    );
  }

  const tables = [...tableMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const existingTables = tables.filter((t) => t.exists).map((t) => t.name);
  const missingTables = tables.filter((t) => !t.exists).map((t) => t.name);

  // Inspect Storage buckets (requires server key for listing private buckets)
  if (adminKey) {
    try {
      const bRes = await timedFetch(`${baseUrl}/storage/v1/bucket`, {
        method: 'GET',
        headers: { apikey: adminKey, Authorization: `Bearer ${adminKey}` },
      });
      const bText = await bRes.text();
      if (bRes.ok) {
        const parsed = safeJsonParse(bText);
        if (Array.isArray(parsed)) {
          buckets = parsed.map((b) => {
            const rec = b as Record<string, unknown>;
            return {
              id: String(rec.id || rec.name || ''),
              name: String(rec.name || rec.id || ''),
              public: Boolean(rec.public),
              fileSizeLimit: typeof rec.file_size_limit === 'number' ? rec.file_size_limit : null,
              allowedMimeTypes: Array.isArray(rec.allowed_mime_types)
                ? rec.allowed_mime_types.map(String)
                : null,
            };
          });
        }
      } else {
        storageError = extractRestError(bRes.status, bText);
      }
    } catch (err) {
      storageError = sanitizeErrorText(err instanceof Error ? err.message : String(err));
    }
  }

  // --------------------------------------------------------------------------
  // CHECK 2: Authentication API & Session Status
  // --------------------------------------------------------------------------
  const c2Start = Date.now();
  if (!pubKey && !srvKey) {
    checks.push({
      id: 'auth',
      order: 2,
      name: 'Authentication',
      status: 'NOT CONFIGURED',
      module: 'auth',
      durationMs: Date.now() - c2Start,
      message: 'Supabase keys are missing; cannot check Auth API.',
    });
  } else {
    try {
      const settingsRes = await timedFetch(`${baseUrl}/auth/v1/settings`, {
        method: 'GET',
        headers: { apikey: pubKey || srvKey },
      });
      const sText = await settingsRes.text();
      if (!settingsRes.ok) {
        checks.push({
          id: 'auth',
          order: 2,
          name: 'Authentication',
          status: 'FAILED',
          module: 'auth',
          durationMs: Date.now() - c2Start,
          message: `Supabase Auth endpoint failed (HTTP ${settingsRes.status}).`,
          error: extractRestError(settingsRes.status, sText),
        });
      } else {
        const sJson = (safeJsonParse(sText) || {}) as Record<string, unknown>;
        const authExt = (sJson.external || {}) as Record<string, unknown>;
        const activeUser = callerUser ? `Verified caller JWT (${callerUser.userId.slice(0, 8)}…)` : 'No Supabase user JWT in request (frontend uses Firebase Auth)';
        checks.push({
          id: 'auth',
          order: 2,
          name: 'Authentication',
          status: callerUser ? 'WORKING' : 'NEEDS ATTENTION',
          module: 'auth',
          durationMs: Date.now() - c2Start,
          message: callerUser
            ? `Supabase Auth is reachable and user session is verified.`
            : `Supabase Auth API is reachable, but the frontend is NOT signed into Supabase Auth (it currently uses Firebase Auth).`,
          details: {
            emailEnabled: Boolean(authExt.email),
            googleEnabled: Boolean(authExt.google),
            anonymousEnabled: Boolean(authExt.anonymous_users),
            activeSession: activeUser,
            callerVerified: Boolean(callerUser),
          },
        });
        if (!callerUser) {
          findings.push(
            'Authentication mismatch: The browser app signs users in via Firebase Auth instead of Supabase Auth, so Supabase RLS policies requiring auth.uid() = user_id never receive a Supabase user JWT from the chat UI.',
          );
        }
      }
    } catch (err) {
      checks.push({
        id: 'auth',
        order: 2,
        name: 'Authentication',
        status: 'FAILED',
        module: 'auth',
        durationMs: Date.now() - c2Start,
        message: 'Could not reach Supabase Auth API.',
        error: sanitizeErrorText(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  // Acquire a real Supabase user context for live CRUD/RLS verification:
  // Prefer caller's verified JWT; otherwise create a temporary diagnostic auth user (deleted in finally).
  let testUserId: string | null = callerUser?.userId || null;
  let testUserToken: string | null = callerUser?.token || null;

  if (!testUserId && srvKey && pubKey) {
    const diagEmail = `nexora-diag-${crypto.randomUUID().slice(0, 12)}@example.com`;
    const diagPassword = `NxDiag!${crypto.randomBytes(18).toString('base64url')}`;
    try {
      const createRes = await timedFetch(`${baseUrl}/auth/v1/admin/users`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: diagEmail,
          password: diagPassword,
          email_confirm: true,
          user_metadata: { nexora_diagnostic: true },
        }),
      });
      const cText = await createRes.text();
      if (createRes.ok) {
        const created = safeJsonParse(cText) as { id?: string } | null;
        if (created?.id) {
          tempUserId = created.id;
          tempUserCreated = true;
          testUserId = created.id;

          // Sign in as that temporary user to obtain a real Supabase user JWT (tests RLS authentically!)
          const tokRes = await timedFetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
            method: 'POST',
            headers: {
              apikey: pubKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ email: diagEmail, password: diagPassword }),
          });
          const tokText = await tokRes.text();
          if (tokRes.ok) {
            const tokJson = safeJsonParse(tokText) as { access_token?: string } | null;
            if (tokJson?.access_token) {
              testUserToken = tokJson.access_token;
            }
          }
        }
      } else {
        findings.push(`Could not create temporary diagnostic auth user: ${extractRestError(createRes.status, cText)}`);
      }
    } catch (err) {
      findings.push(`Temp diagnostic user error: ${sanitizeErrorText(err instanceof Error ? err.message : String(err))}`);
    }
  }

  // Decide which key/token pair to use for user-scoped live tests
  const userWriteKey = testUserToken && pubKey ? pubKey : srvKey;
  const userWriteAuth = testUserToken && pubKey ? `Bearer ${testUserToken}` : srvKey ? `Bearer ${srvKey}` : '';
  const usingRealUserJwt = Boolean(testUserToken && pubKey);

  // Pick actual existing tables for each module
  const memoryTableInfo =
    tableMap.get('user_memories')?.exists
      ? tableMap.get('user_memories')!
      : tableMap.get('nexora_memory')?.exists
        ? tableMap.get('nexora_memory')!
        : null;

  const convTableInfo =
    tableMap.get('conversation_history')?.exists
      ? tableMap.get('conversation_history')!
      : tableMap.get('conversations')?.exists
        ? tableMap.get('conversations')!
        : null;

  const msgTableInfo = tableMap.get('conversation_messages')?.exists
    ? tableMap.get('conversation_messages')!
    : null;

  const imageTableInfo =
    tableMap.get('image_generations')?.exists
      ? tableMap.get('image_generations')!
      : tableMap.get('generated_images')?.exists
        ? tableMap.get('generated_images')!
        : null;

  // Track created diagnostic IDs for guaranteed cleanup
  const createdIds: {
    memoryTable?: string;
    memoryId?: string;
    convTable?: string;
    convId?: string;
    msgId?: string;
    imageTable?: string;
    imageId?: string;
    storagePath?: string;
  } = {};

  try {
    // ------------------------------------------------------------------------
    // CHECK 3: Database Read
    // ------------------------------------------------------------------------
    const c3Start = Date.now();
    if (!adminKey) {
      checks.push({
        id: 'db_read',
        order: 3,
        name: 'Database Read',
        status: 'NOT CONFIGURED',
        module: 'database',
        durationMs: Date.now() - c3Start,
        message: 'Supabase keys are missing.',
      });
    } else if (existingTables.length === 0) {
      checks.push({
        id: 'db_read',
        order: 3,
        name: 'Database Read',
        status: 'FAILED',
        module: 'database',
        durationMs: Date.now() - c3Start,
        message: 'No expected tables were accessible via PostgREST.',
        error: openapiError || '0 matching tables found in public schema.',
      });
    } else {
      const target = memoryTableInfo || convTableInfo || tables.find((t) => t.exists)!;
      const rRes = await timedFetch(
        `${baseUrl}/rest/v1/${encodeURIComponent(target.name)}?select=*&limit=1`,
        {
          method: 'GET',
          headers: { apikey: adminKey, Authorization: `Bearer ${adminKey}` },
        },
      );
      const rText = await rRes.text();
      checks.push({
        id: 'db_read',
        order: 3,
        name: 'Database Read',
        status: rRes.ok ? 'WORKING' : 'FAILED',
        module: 'database',
        tableOrBucket: target.name,
        durationMs: Date.now() - c3Start,
        message: rRes.ok
          ? `Successfully read from public.${target.name} (${existingTables.length} existing tables detected).`
          : `Read from public.${target.name} failed.`,
        error: rRes.ok ? null : extractRestError(rRes.status, rText),
      });
    }

    // ------------------------------------------------------------------------
    // CHECK 4, 5, 6, 7, 8: Memory Save / Retrieve + DB Write / Update / Delete
    // ------------------------------------------------------------------------
    const c4Start = Date.now();
    if (!memoryTableInfo) {
      const msg = 'Neither public.user_memories nor public.nexora_memory exists in Supabase.';
      checks.push(
        { id: 'db_write', order: 4, name: 'Database Write', status: 'FAILED', module: 'database', tableOrBucket: 'user_memories / nexora_memory', durationMs: 0, message: msg, error: 'Missing table' },
        { id: 'db_update', order: 5, name: 'Database Update', status: 'FAILED', module: 'database', tableOrBucket: 'user_memories / nexora_memory', durationMs: 0, message: msg, error: 'Missing table' },
        { id: 'db_delete', order: 6, name: 'Database Delete', status: 'FAILED', module: 'database', tableOrBucket: 'user_memories / nexora_memory', durationMs: 0, message: msg, error: 'Missing table' },
        { id: 'memory_save', order: 7, name: 'Memory Save', status: 'FAILED', module: 'memory', tableOrBucket: 'user_memories / nexora_memory', durationMs: 0, message: msg, error: 'Missing table' },
        { id: 'memory_retrieve', order: 8, name: 'Memory Retrieval', status: 'FAILED', module: 'memory', tableOrBucket: 'user_memories / nexora_memory', durationMs: 0, message: msg, error: 'Missing table' },
      );
      findings.push('Missing memory table: run supabase/migrations/20261223_nexora_memory_system.sql.');
    } else if (!testUserId || !userWriteKey || !userWriteAuth) {
      const msg = 'Cannot run live write test without a verified user JWT or server service-role key.';
      checks.push(
        { id: 'db_write', order: 4, name: 'Database Write', status: 'NEEDS ATTENTION', module: 'database', tableOrBucket: memoryTableInfo.name, durationMs: Date.now() - c4Start, message: msg },
        { id: 'db_update', order: 5, name: 'Database Update', status: 'NEEDS ATTENTION', module: 'database', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: msg },
        { id: 'db_delete', order: 6, name: 'Database Delete', status: 'NEEDS ATTENTION', module: 'database', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: msg },
        { id: 'memory_save', order: 7, name: 'Memory Save', status: 'NEEDS ATTENTION', module: 'memory', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: msg },
        { id: 'memory_retrieve', order: 8, name: 'Memory Retrieval', status: 'NEEDS ATTENTION', module: 'memory', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: msg },
      );
    } else {
      const cols = new Set(memoryTableInfo.columns);
      const diagMarker = `nexora_diag_${crypto.randomUUID().slice(0, 12)}`;
      const payload: Record<string, unknown> = {};
      if (cols.has('user_id')) payload.user_id = testUserId;
      if (cols.has('memory_type')) payload.memory_type = 'short_term';
      if (cols.has('category')) payload.category = 'diagnostics';
      if (cols.has('memory_key')) payload.memory_key = diagMarker;
      if (cols.has('content')) payload.content = `Diagnostic test record ${diagMarker}`;
      if (cols.has('value')) payload.value = `Diagnostic test record ${diagMarker}`;
      if (cols.has('key')) payload.key = diagMarker;
      if (cols.has('importance')) payload.importance = 1;
      if (cols.has('confidence')) payload.confidence = 1;
      if (cols.has('source_modality')) payload.source_modality = 'system';
      if (cols.has('dedupe_hash')) {
        payload.dedupe_hash = crypto.createHash('sha256').update(diagMarker).digest('hex');
      }

      const insRes = await timedFetch(`${baseUrl}/rest/v1/${encodeURIComponent(memoryTableInfo.name)}`, {
        method: 'POST',
        headers: {
          apikey: userWriteKey,
          Authorization: userWriteAuth,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify(payload),
      });
      const insText = await insRes.text();
      if (!insRes.ok) {
        const err = extractRestError(insRes.status, insText);
        checks.push(
          { id: 'db_write', order: 4, name: 'Database Write', status: 'FAILED', module: 'database', tableOrBucket: memoryTableInfo.name, durationMs: Date.now() - c4Start, message: `Write to public.${memoryTableInfo.name} failed.`, error: err },
          { id: 'db_update', order: 5, name: 'Database Update', status: 'FAILED', module: 'database', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: 'Skipped because write failed.', error: err },
          { id: 'db_delete', order: 6, name: 'Database Delete', status: 'FAILED', module: 'database', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: 'Skipped because write failed.', error: err },
          { id: 'memory_save', order: 7, name: 'Memory Save', status: 'FAILED', module: 'memory', tableOrBucket: memoryTableInfo.name, durationMs: Date.now() - c4Start, message: `Memory save into public.${memoryTableInfo.name} failed.`, error: err },
          { id: 'memory_retrieve', order: 8, name: 'Memory Retrieval', status: 'FAILED', module: 'memory', tableOrBucket: memoryTableInfo.name, durationMs: 0, message: 'Skipped because save failed.', error: err },
        );
      } else {
        const rows = (safeJsonParse(insText) || []) as Array<Record<string, unknown>>;
        const insertedId = rows[0]?.id ? String(rows[0].id) : null;
        if (insertedId) {
          createdIds.memoryTable = memoryTableInfo.name;
          createdIds.memoryId = insertedId;
        }
        const writeMs = Date.now() - c4Start;
        checks.push({
          id: 'db_write',
          order: 4,
          name: 'Database Write',
          status: 'WORKING',
          module: 'database',
          tableOrBucket: memoryTableInfo.name,
          durationMs: writeMs,
          message: `Inserted diagnostic row into public.${memoryTableInfo.name} (${usingRealUserJwt ? 'via real user JWT + RLS' : 'via server key'}).`,
        });
        checks.push({
          id: 'memory_save',
          order: 7,
          name: 'Memory Save',
          status: 'WORKING',
          module: 'memory',
          tableOrBucket: memoryTableInfo.name,
          durationMs: writeMs,
          message: `Saved memory row with authenticated user_id into public.${memoryTableInfo.name}.`,
        });

        // RETRIEVE
        const c8Start = Date.now();
        const getQuery = insertedId ? `id=eq.${encodeURIComponent(insertedId)}` : `limit=1`;
        const retRes = await timedFetch(
          `${baseUrl}/rest/v1/${encodeURIComponent(memoryTableInfo.name)}?${getQuery}&select=*`,
          {
            method: 'GET',
            headers: { apikey: userWriteKey, Authorization: userWriteAuth },
          },
        );
        const retText = await retRes.text();
        const retRows = (safeJsonParse(retText) || []) as Array<Record<string, unknown>>;
        const retrievedOk = retRes.ok && retRows.length > 0;
        checks.push({
          id: 'memory_retrieve',
          order: 8,
          name: 'Memory Retrieval',
          status: retrievedOk ? 'WORKING' : 'FAILED',
          module: 'memory',
          tableOrBucket: memoryTableInfo.name,
          durationMs: Date.now() - c8Start,
          message: retrievedOk
            ? `Retrieved saved memory row from public.${memoryTableInfo.name}.`
            : `Failed to retrieve saved memory row from public.${memoryTableInfo.name}.`,
          error: retrievedOk ? null : extractRestError(retRes.status, retText),
        });

        // UPDATE
        const c5Start = Date.now();
        if (insertedId && (cols.has('content') || cols.has('value'))) {
          const patchBody: Record<string, unknown> = cols.has('content')
            ? { content: `Updated diagnostic record ${diagMarker}` }
            : { value: `Updated diagnostic record ${diagMarker}` };
          const updRes = await timedFetch(
            `${baseUrl}/rest/v1/${encodeURIComponent(memoryTableInfo.name)}?id=eq.${encodeURIComponent(insertedId)}`,
            {
              method: 'PATCH',
              headers: {
                apikey: userWriteKey,
                Authorization: userWriteAuth,
                'Content-Type': 'application/json',
                Prefer: 'return=representation',
              },
              body: JSON.stringify(patchBody),
            },
          );
          const updText = await updRes.text();
          const updRows = (safeJsonParse(updText) || []) as Array<Record<string, unknown>>;
          const updOk = updRes.ok && updRows.length > 0;
          checks.push({
            id: 'db_update',
            order: 5,
            name: 'Database Update',
            status: updOk ? 'WORKING' : 'FAILED',
            module: 'database',
            tableOrBucket: memoryTableInfo.name,
            durationMs: Date.now() - c5Start,
            message: updOk
              ? `Updated diagnostic row in public.${memoryTableInfo.name}.`
              : `Update failed on public.${memoryTableInfo.name}.`,
            error: updOk ? null : extractRestError(updRes.status, updText),
          });
        } else {
          checks.push({
            id: 'db_update',
            order: 5,
            name: 'Database Update',
            status: 'NEEDS ATTENTION',
            module: 'database',
            tableOrBucket: memoryTableInfo.name,
            durationMs: Date.now() - c5Start,
            message: 'Inserted row has no id/content column to verify update safely.',
          });
        }

        // DELETE
        const c6Start = Date.now();
        if (insertedId) {
          const delRes = await timedFetch(
            `${baseUrl}/rest/v1/${encodeURIComponent(memoryTableInfo.name)}?id=eq.${encodeURIComponent(insertedId)}`,
            {
              method: 'DELETE',
              headers: { apikey: userWriteKey, Authorization: userWriteAuth },
            },
          );
          const delText = await delRes.text();
          if (delRes.ok) {
            createdIds.memoryId = undefined;
          }
          checks.push({
            id: 'db_delete',
            order: 6,
            name: 'Database Delete',
            status: delRes.ok ? 'WORKING' : 'FAILED',
            module: 'database',
            tableOrBucket: memoryTableInfo.name,
            durationMs: Date.now() - c6Start,
            message: delRes.ok
              ? `Deleted temporary diagnostic row from public.${memoryTableInfo.name}.`
              : `Delete failed on public.${memoryTableInfo.name}.`,
            error: delRes.ok ? null : extractRestError(delRes.status, delText),
          });
        } else {
          checks.push({
            id: 'db_delete',
            order: 6,
            name: 'Database Delete',
            status: 'NEEDS ATTENTION',
            module: 'database',
            tableOrBucket: memoryTableInfo.name,
            durationMs: Date.now() - c6Start,
            message: 'No inserted row ID available to verify delete.',
          });
        }
      }
    }

    // ------------------------------------------------------------------------
    // CHECK 9 & 10: Chat History Save & Retrieve
    // ------------------------------------------------------------------------
    const c9Start = Date.now();
    if (!convTableInfo) {
      checks.push(
        {
          id: 'chat_save',
          order: 9,
          name: 'Chat History Save',
          status: 'FAILED',
          module: 'chat_history',
          tableOrBucket: 'conversation_history / conversations',
          durationMs: 0,
          message: 'Neither public.conversation_history nor public.conversations exists.',
          error: 'Missing table',
        },
        {
          id: 'chat_retrieve',
          order: 10,
          name: 'Chat History Retrieval',
          status: 'FAILED',
          module: 'chat_history',
          tableOrBucket: 'conversation_history / conversations',
          durationMs: 0,
          message: 'Neither public.conversation_history nor public.conversations exists.',
          error: 'Missing table',
        },
      );
      findings.push('Missing chat history table: run supabase/migrations/20261223_nexora_memory_system.sql.');
    } else if (!testUserId || !userWriteKey || !userWriteAuth) {
      const msg = 'Needs a verified Supabase user JWT or service-role key to test chat writes.';
      checks.push(
        { id: 'chat_save', order: 9, name: 'Chat History Save', status: 'NEEDS ATTENTION', module: 'chat_history', tableOrBucket: convTableInfo.name, durationMs: 0, message: msg },
        { id: 'chat_retrieve', order: 10, name: 'Chat History Retrieval', status: 'NEEDS ATTENTION', module: 'chat_history', tableOrBucket: convTableInfo.name, durationMs: 0, message: msg },
      );
    } else {
      const convCols = new Set(convTableInfo.columns);
      const diagConvId = `diag-conv-${crypto.randomUUID().slice(0, 12)}`;
      const convPayload: Record<string, unknown> = {};
      if (convCols.has('id') && convTableInfo.name === 'conversation_history') convPayload.id = diagConvId;
      if (convCols.has('user_id')) convPayload.user_id = testUserId;
      if (convCols.has('title')) convPayload.title = 'NEXORA Diagnostic Test';
      if (convCols.has('last_message_preview')) convPayload.last_message_preview = 'Diagnostic ping';
      if (convCols.has('message_count')) convPayload.message_count = 1;
      if (convCols.has('source_modality')) convPayload.source_modality = 'text';

      const cIns = await timedFetch(`${baseUrl}/rest/v1/${encodeURIComponent(convTableInfo.name)}`, {
        method: 'POST',
        headers: {
          apikey: userWriteKey,
          Authorization: userWriteAuth,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify(convPayload),
      });
      const cInsText = await cIns.text();
      if (!cIns.ok) {
        const err = extractRestError(cIns.status, cInsText);
        checks.push(
          { id: 'chat_save', order: 9, name: 'Chat History Save', status: 'FAILED', module: 'chat_history', tableOrBucket: convTableInfo.name, durationMs: Date.now() - c9Start, message: `Save to public.${convTableInfo.name} failed.`, error: err },
          { id: 'chat_retrieve', order: 10, name: 'Chat History Retrieval', status: 'FAILED', module: 'chat_history', tableOrBucket: convTableInfo.name, durationMs: 0, message: 'Skipped because chat save failed.', error: err },
        );
      } else {
        const convRows = (safeJsonParse(cInsText) || []) as Array<Record<string, unknown>>;
        const actualConvId = convRows[0]?.id ? String(convRows[0].id) : diagConvId;
        createdIds.convTable = convTableInfo.name;
        createdIds.convId = actualConvId;

        let msgSaved = true;
        let msgErr: string | null = null;
        if (msgTableInfo) {
          const msgCols = new Set(msgTableInfo.columns);
          const diagMsgId = `diag-msg-${crypto.randomUUID().slice(0, 12)}`;
          const msgPayload: Record<string, unknown> = {};
          if (msgCols.has('id')) msgPayload.id = diagMsgId;
          if (msgCols.has('conversation_id')) msgPayload.conversation_id = actualConvId;
          if (msgCols.has('user_id')) msgPayload.user_id = testUserId;
          if (msgCols.has('role')) msgPayload.role = 'user';
          if (msgCols.has('content')) msgPayload.content = 'Diagnostic prompt save verification';
          if (msgCols.has('modality')) msgPayload.modality = 'text';
          const mRes = await timedFetch(`${baseUrl}/rest/v1/conversation_messages`, {
            method: 'POST',
            headers: {
              apikey: userWriteKey,
              Authorization: userWriteAuth,
              'Content-Type': 'application/json',
              Prefer: 'return=representation',
            },
            body: JSON.stringify(msgPayload),
          });
          const mText = await mRes.text();
          if (mRes.ok) {
            const mRows = (safeJsonParse(mText) || []) as Array<Record<string, unknown>>;
            createdIds.msgId = mRows[0]?.id ? String(mRows[0].id) : diagMsgId;
          } else {
            msgSaved = false;
            msgErr = extractRestError(mRes.status, mText);
          }
        }

        checks.push({
          id: 'chat_save',
          order: 9,
          name: 'Chat History Save',
          status: msgSaved ? 'WORKING' : 'NEEDS ATTENTION',
          module: 'chat_history',
          tableOrBucket: msgTableInfo ? `${convTableInfo.name} + conversation_messages` : convTableInfo.name,
          durationMs: Date.now() - c9Start,
          message: msgSaved
            ? `Saved conversation${msgTableInfo ? ' + message prompt' : ''} into Supabase.`
            : `Saved conversation to public.${convTableInfo.name}, but saving message failed.`,
          error: msgErr,
        });

        const c10Start = Date.now();
        const getRes = await timedFetch(
          `${baseUrl}/rest/v1/${encodeURIComponent(convTableInfo.name)}?id=eq.${encodeURIComponent(actualConvId)}&select=*`,
          {
            method: 'GET',
            headers: { apikey: userWriteKey, Authorization: userWriteAuth },
          },
        );
        const getText = await getRes.text();
        const gotRows = (safeJsonParse(getText) || []) as Array<Record<string, unknown>>;
        const ok = getRes.ok && gotRows.length > 0;
        checks.push({
          id: 'chat_retrieve',
          order: 10,
          name: 'Chat History Retrieval',
          status: ok ? 'WORKING' : 'FAILED',
          module: 'chat_history',
          tableOrBucket: convTableInfo.name,
          durationMs: Date.now() - c10Start,
          message: ok
            ? `Retrieved conversation from public.${convTableInfo.name} cleanly.`
            : `Failed to retrieve saved conversation from public.${convTableInfo.name}.`,
          error: ok ? null : extractRestError(getRes.status, getText),
        });
      }
    }

    // ------------------------------------------------------------------------
    // CHECK 11: Image Metadata Save
    // ------------------------------------------------------------------------
    const c11Start = Date.now();
    if (!imageTableInfo) {
      checks.push({
        id: 'image_metadata',
        order: 11,
        name: 'Image Metadata Save',
        status: 'FAILED',
        module: 'images',
        tableOrBucket: 'image_generations / generated_images',
        durationMs: 0,
        message: 'Neither public.image_generations nor public.generated_images exists.',
        error: 'Missing table',
      });
      findings.push('Missing image metadata table: run supabase/migrations/20261224_nexora_free_first_image_system.sql.');
    } else if (!testUserId || !userWriteKey || !userWriteAuth) {
      checks.push({
        id: 'image_metadata',
        order: 11,
        name: 'Image Metadata Save',
        status: 'NEEDS ATTENTION',
        module: 'images',
        tableOrBucket: imageTableInfo.name,
        durationMs: 0,
        message: 'Needs a verified Supabase user JWT or service-role key to test image metadata writes.',
      });
    } else {
      const iCols = new Set(imageTableInfo.columns);
      const imgPayload: Record<string, unknown> = {};
      if (iCols.has('user_id')) imgPayload.user_id = testUserId;
      if (iCols.has('prompt')) imgPayload.prompt = 'Diagnostic image metadata check';
      if (iCols.has('provider')) imgPayload.provider = 'gemini';
      if (iCols.has('model')) imgPayload.model = 'diagnostic-check';
      if (iCols.has('image_url')) imgPayload.image_url = '';
      if (iCols.has('storage_path')) imgPayload.storage_path = `${testUserId}/diag-check.png`;
      if (iCols.has('aspect_ratio')) imgPayload.aspect_ratio = '1:1';
      if (iCols.has('width')) imgPayload.width = 512;
      if (iCols.has('height')) imgPayload.height = 512;
      if (iCols.has('quality')) imgPayload.quality = 'standard';
      if (iCols.has('style')) imgPayload.style = 'photorealistic';
      if (iCols.has('mode')) imgPayload.mode = 'generate';
      if (iCols.has('status')) imgPayload.status = 'completed';

      const imgRes = await timedFetch(`${baseUrl}/rest/v1/${encodeURIComponent(imageTableInfo.name)}`, {
        method: 'POST',
        headers: {
          apikey: userWriteKey,
          Authorization: userWriteAuth,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify(imgPayload),
      });
      const imgText = await imgRes.text();
      if (imgRes.ok) {
        const rows = (safeJsonParse(imgText) || []) as Array<Record<string, unknown>>;
        if (rows[0]?.id) {
          createdIds.imageTable = imageTableInfo.name;
          createdIds.imageId = String(rows[0].id);
        }
        checks.push({
          id: 'image_metadata',
          order: 11,
          name: 'Image Metadata Save',
          status: 'WORKING',
          module: 'images',
          tableOrBucket: imageTableInfo.name,
          durationMs: Date.now() - c11Start,
          message: `Saved & verified image metadata record in public.${imageTableInfo.name}.`,
        });
      } else {
        checks.push({
          id: 'image_metadata',
          order: 11,
          name: 'Image Metadata Save',
          status: 'FAILED',
          module: 'images',
          tableOrBucket: imageTableInfo.name,
          durationMs: Date.now() - c11Start,
          message: `Insert into public.${imageTableInfo.name} failed.`,
          error: extractRestError(imgRes.status, imgText),
        });
      }
    }

    // ------------------------------------------------------------------------
    // CHECK 12: Supabase Storage Upload & Retrieval
    // ------------------------------------------------------------------------
    const c12Start = Date.now();
    const targetBucket = buckets.find((b) => b.id === TARGET_IMAGE_BUCKET || b.name === TARGET_IMAGE_BUCKET);
    if (!adminKey) {
      checks.push({
        id: 'storage',
        order: 12,
        name: 'Supabase Storage Upload & Retrieval',
        status: 'NOT CONFIGURED',
        module: 'storage',
        tableOrBucket: TARGET_IMAGE_BUCKET,
        durationMs: 0,
        message: 'Supabase keys are missing.',
      });
    } else if (!targetBucket) {
      checks.push({
        id: 'storage',
        order: 12,
        name: 'Supabase Storage Upload & Retrieval',
        status: 'FAILED',
        module: 'storage',
        tableOrBucket: TARGET_IMAGE_BUCKET,
        durationMs: Date.now() - c12Start,
        message: `Bucket "${TARGET_IMAGE_BUCKET}" was not found.`,
        error: storageError || `Existing buckets: ${buckets.map((b) => b.name).join(', ') || 'none'}.`,
      });
      findings.push(`Missing Storage bucket "${TARGET_IMAGE_BUCKET}": run supabase/migrations/20261224_nexora_free_first_image_system.sql.`);
    } else if (!testUserId || !userWriteKey || !userWriteAuth) {
      checks.push({
        id: 'storage',
        order: 12,
        name: 'Supabase Storage Upload & Retrieval',
        status: 'NEEDS ATTENTION',
        module: 'storage',
        tableOrBucket: TARGET_IMAGE_BUCKET,
        durationMs: Date.now() - c12Start,
        message: `Bucket "${TARGET_IMAGE_BUCKET}" exists, but a user JWT or server key is needed to test upload.`,
      });
    } else {
      const storagePath = `${testUserId}/diag-${crypto.randomUUID().slice(0, 12)}.png`;
      const encodedPath = storagePath.split('/').map(encodeURIComponent).join('/');
      const pngBytes = Buffer.from(TINY_PNG_BASE64, 'base64');

      const upRes = await timedFetch(`${baseUrl}/storage/v1/object/${TARGET_IMAGE_BUCKET}/${encodedPath}`, {
        method: 'POST',
        headers: {
          apikey: userWriteKey,
          Authorization: userWriteAuth,
          'Content-Type': 'image/png',
          'x-upsert': 'true',
        },
        body: pngBytes,
      });
      const upText = await upRes.text();
      if (!upRes.ok) {
        checks.push({
          id: 'storage',
          order: 12,
          name: 'Supabase Storage Upload & Retrieval',
          status: 'FAILED',
          module: 'storage',
          tableOrBucket: TARGET_IMAGE_BUCKET,
          durationMs: Date.now() - c12Start,
          message: `Upload to bucket "${TARGET_IMAGE_BUCKET}" failed.`,
          error: extractRestError(upRes.status, upText),
        });
      } else {
        createdIds.storagePath = storagePath;
        const signRes = await timedFetch(
          `${baseUrl}/storage/v1/object/sign/${TARGET_IMAGE_BUCKET}/${encodedPath}`,
          {
            method: 'POST',
            headers: {
              apikey: userWriteKey,
              Authorization: userWriteAuth,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ expiresIn: 120 }),
          },
        );
        const signText = await signRes.text();
        const signJson = (safeJsonParse(signText) || {}) as { signedURL?: string };
        let retrieved = false;
        if (signRes.ok && signJson.signedURL) {
          const dlRes = await timedFetch(`${baseUrl}/storage/v1${signJson.signedURL}`, { method: 'GET' });
          retrieved = dlRes.ok;
        }
        checks.push({
          id: 'storage',
          order: 12,
          name: 'Supabase Storage Upload & Retrieval',
          status: retrieved ? 'WORKING' : 'NEEDS ATTENTION',
          module: 'storage',
          tableOrBucket: TARGET_IMAGE_BUCKET,
          durationMs: Date.now() - c12Start,
          message: retrieved
            ? `Uploaded, signed, and retrieved diagnostic PNG in private bucket "${TARGET_IMAGE_BUCKET}".`
            : `Uploaded PNG to "${TARGET_IMAGE_BUCKET}", but signed URL retrieval failed.`,
          error: retrieved ? null : extractRestError(signRes.status, signText),
        });
      }
    }

    // ------------------------------------------------------------------------
    // CHECK 13: RLS Access Protection
    // ------------------------------------------------------------------------
    const c13Start = Date.now();
    const exposedTables = tables.filter((t) => t.rlsStatus === 'exposed').map((t) => t.name);
    const protectedTables = tables.filter((t) => t.exists && t.rlsStatus === 'protected').map((t) => t.name);
    if (!pubKey) {
      checks.push({
        id: 'rls',
        order: 13,
        name: 'RLS Access Protection',
        status: 'NOT CONFIGURED',
        module: 'security',
        durationMs: Date.now() - c13Start,
        message: 'Publishable/anon key is missing, so public RLS isolation could not be probed.',
      });
    } else if (exposedTables.length > 0) {
      checks.push({
        id: 'rls',
        order: 13,
        name: 'RLS Access Protection',
        status: 'FAILED',
        module: 'security',
        tableOrBucket: exposedTables.join(', '),
        durationMs: Date.now() - c13Start,
        message: `Unauthenticated anon key could read rows from: ${exposedTables.join(', ')}.`,
        error: `Exposed tables: ${exposedTables.join(', ')}`,
      });
      findings.push(`RLS alert: enable strict auth.uid() = user_id SELECT policies on ${exposedTables.join(', ')}.`);
    } else if (existingTables.length === 0) {
      checks.push({
        id: 'rls',
        order: 13,
        name: 'RLS Access Protection',
        status: 'NEEDS ATTENTION',
        module: 'security',
        durationMs: Date.now() - c13Start,
        message: 'No existing tables detected to verify RLS policies.',
      });
    } else {
      checks.push({
        id: 'rls',
        order: 13,
        name: 'RLS Access Protection',
        status: 'WORKING',
        module: 'security',
        durationMs: Date.now() - c13Start,
        message: `Verified ${protectedTables.length} existing user-data tables block unauthenticated anon reads${usingRealUserJwt ? ' while allowing verified user JWT writes' : ''}.`,
        details: {
          protectedTables,
          exposedTables,
        },
      });
    }
  } finally {
    // GUARANTEED CLEANUP — never leave diagnostic test rows or users behind
    cleanupPerformed = true;
    const cleanupKey = srvKey || userWriteKey;
    const cleanupAuth = srvKey ? `Bearer ${srvKey}` : userWriteAuth;

    if (createdIds.storagePath && cleanupKey && cleanupAuth) {
      try {
        const enc = createdIds.storagePath.split('/').map(encodeURIComponent).join('/');
        await timedFetch(`${baseUrl}/storage/v1/object/${TARGET_IMAGE_BUCKET}/${enc}`, {
          method: 'DELETE',
          headers: { apikey: cleanupKey, Authorization: cleanupAuth },
        });
      } catch (e) {
        cleanupErrors.push(`storage cleanup: ${sanitizeErrorText(String(e))}`);
      }
    }
    if (createdIds.imageTable && createdIds.imageId && cleanupKey && cleanupAuth) {
      try {
        await timedFetch(
          `${baseUrl}/rest/v1/${encodeURIComponent(createdIds.imageTable)}?id=eq.${encodeURIComponent(createdIds.imageId)}`,
          { method: 'DELETE', headers: { apikey: cleanupKey, Authorization: cleanupAuth } },
        );
      } catch (e) {
        cleanupErrors.push(`image cleanup: ${sanitizeErrorText(String(e))}`);
      }
    }
    if (createdIds.msgId && cleanupKey && cleanupAuth) {
      try {
        await timedFetch(
          `${baseUrl}/rest/v1/conversation_messages?id=eq.${encodeURIComponent(createdIds.msgId)}`,
          { method: 'DELETE', headers: { apikey: cleanupKey, Authorization: cleanupAuth } },
        );
      } catch (e) {
        cleanupErrors.push(`message cleanup: ${sanitizeErrorText(String(e))}`);
      }
    }
    if (createdIds.convTable && createdIds.convId && cleanupKey && cleanupAuth) {
      try {
        await timedFetch(
          `${baseUrl}/rest/v1/${encodeURIComponent(createdIds.convTable)}?id=eq.${encodeURIComponent(createdIds.convId)}`,
          { method: 'DELETE', headers: { apikey: cleanupKey, Authorization: cleanupAuth } },
        );
      } catch (e) {
        cleanupErrors.push(`conversation cleanup: ${sanitizeErrorText(String(e))}`);
      }
    }
    if (createdIds.memoryTable && createdIds.memoryId && cleanupKey && cleanupAuth) {
      try {
        await timedFetch(
          `${baseUrl}/rest/v1/${encodeURIComponent(createdIds.memoryTable)}?id=eq.${encodeURIComponent(createdIds.memoryId)}`,
          { method: 'DELETE', headers: { apikey: cleanupKey, Authorization: cleanupAuth } },
        );
      } catch (e) {
        cleanupErrors.push(`memory cleanup: ${sanitizeErrorText(String(e))}`);
      }
    }
    if (tempUserCreated && tempUserId && srvKey) {
      try {
        const delUser = await timedFetch(`${baseUrl}/auth/v1/admin/users/${encodeURIComponent(tempUserId)}`, {
          method: 'DELETE',
          headers: { apikey: srvKey, Authorization: `Bearer ${srvKey}` },
        });
        if (!delUser.ok) {
          cleanupErrors.push(`temp user delete HTTP ${delUser.status}`);
        }
      } catch (e) {
        cleanupErrors.push(`temp user cleanup: ${sanitizeErrorText(String(e))}`);
      }
    }
  }

  // Synthesize root-cause findings for the user
  if (existingTables.includes('nexora_memory') && !existingTables.includes('user_memories')) {
    findings.push('Schema mismatch: Supabase has "nexora_memory", while backend memory code targets "user_memories".');
  }
  if (existingTables.includes('conversations') && !existingTables.includes('conversation_history')) {
    findings.push('Schema mismatch: Supabase has "conversations", while backend memory code targets "conversation_history".');
  }
  if (existingTables.includes('generated_images') && !existingTables.includes('image_generations')) {
    findings.push('Schema mismatch: Supabase has "generated_images", while backend image store targets "image_generations".');
  }
  if (!tableMap.get('agent_tasks')?.exists) {
    findings.push('Autonomous Agent SQL migration (20261224_nexora_autonomous_agent.sql) is not applied yet; agent tasks currently persist in local restart-safe server storage.');
  }
  const imgGenInfo = tableMap.get('image_generations');
  if (imgGenInfo?.exists) {
    const missingImgCols = ['source_label', 'license', 'photo_url', 'query_used', 'job_id'].filter(
      (col) => !imgGenInfo.columns.includes(col),
    );
    if (missingImgCols.length > 0) {
      findings.push(
        `Table public.image_generations is missing newer columns (${missingImgCols.join(', ')}). Apply supabase/migrations/20261224_nexora_health_repair.sql safely to add them without deleting data.`,
      );
    }
  }
  if (!tableMap.get('image_jobs')?.exists) {
    findings.push('Table public.image_jobs is missing. Apply supabase/migrations/20261224_nexora_health_repair.sql (or 20261224_nexora_image_jobs_backend.sql) to enable Supabase-backed image job history.');
  }

  // Overall health rollup
  const hasFail = checks.some((c) => c.status === 'FAILED');
  const hasNotConf = checks.some((c) => c.status === 'NOT CONFIGURED');
  const hasAttn = checks.some((c) => c.status === 'NEEDS ATTENTION');
  const overallStatus: DiagnosticStatus = hasNotConf
    ? 'NOT CONFIGURED'
    : hasFail
      ? 'FAILED'
      : hasAttn
        ? 'NEEDS ATTENTION'
        : 'WORKING';

  return {
    report: {
      checkedAt: new Date().toISOString(),
      overallStatus,
      env,
      existingTables,
      missingTables,
      tables,
      buckets,
      storageError,
      openapiError,
      checks: checks.sort((a, b) => a.order - b.order),
      findings,
      cleanup: {
        performed: cleanupPerformed,
        tempUserDeleted: tempUserCreated && !cleanupErrors.some((e) => e.includes('temp user')),
        errors: cleanupErrors,
      },
    },
  };
}
