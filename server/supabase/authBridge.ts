import type { Request, Response } from 'express';
import { resolveSupabaseBaseUrl } from '../memory/supabaseMemoryStore.ts';

export const SUPABASE_REFRESH_COOKIE = 'nexora_sb_rt';

export interface SupabaseAuthUser {
  id: string;
  email: string;
  phone?: string;
  displayName?: string;
  avatarUrl?: string | null;
}

export interface SupabaseSessionPayload {
  authenticated: boolean;
  configured: boolean;
  user: SupabaseAuthUser | null;
  accessToken: string | null;
  expiresAt: number | null;
  profileSynced?: boolean;
  missingTables?: string[];
  error?: string;
}

export interface SupabaseAuthProvidersStatus {
  configured: boolean;
  phoneEnabled: boolean;
  emailEnabled: boolean;
  error?: string;
}

export interface SupabasePhoneOtpResult {
  ok: boolean;
  phone?: string;
  retryAfterSeconds?: number;
  error?: string;
}

export interface SupabaseProfileRow {
  id: string;
  email: string | null;
  display_name: string;
  avatar_url: string | null;
  account_status: string;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupabaseLoginHistoryRow {
  id: string;
  user_id: string;
  auth_method: string;
  event_type: string;
  user_agent: string | null;
  created_at: string;
}

// Lightweight in-memory sliding-window rate limiting to protect SMS OTP quota & prevent brute force.
const SEND_COOLDOWN_MS = 30_000;
const RATE_WINDOW_MS = 15 * 60_000;
const MAX_SENDS_PER_IP = 10;
const MAX_VERIFIES_PER_PHONE = 10;
const MAX_VERIFIES_PER_IP = 20;

const lastSendByPhone = new Map<string, number>();
const sendTimestampsByIp = new Map<string, number[]>();
const verifyTimestampsByPhone = new Map<string, number[]>();
const verifyTimestampsByIp = new Map<string, number[]>();

function pruneTimestamps(map: Map<string, number[]>, key: string, now: number): number[] {
  const existing = map.get(key);
  if (!existing) return [];
  const fresh = existing.filter((t) => now - t < RATE_WINDOW_MS);
  if (fresh.length === 0) map.delete(key);
  else map.set(key, fresh);
  return fresh;
}

function getClientIp(req?: Request): string {
  if (!req) return 'unknown';
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || req.socket?.remoteAddress || 'unknown';
}

export function resetPhoneOtpRateLimitsForTests(): void {
  lastSendByPhone.clear();
  sendTimestampsByIp.clear();
  verifyTimestampsByPhone.clear();
  verifyTimestampsByIp.clear();
}

function getPublishableKey(): string {
  return (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

function getServiceRoleKey(): string {
  // Strictly server-side only — never read from VITE_* or exposed to clients.
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

export function isSupabaseAuthBridgeConfigured(): boolean {
  return Boolean(resolveSupabaseBaseUrl() && getPublishableKey());
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

function appendSetCookie(res: Response, value: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [value]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, value]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), value]);
  }
}

export function setRefreshCookie(res: Response, refreshToken: string): void {
  const maxAgeSec = 60 * 60 * 24 * 30;
  appendSetCookie(
    res,
    `${SUPABASE_REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

export function clearRefreshCookie(res: Response): void {
  appendSetCookie(
    res,
    `${SUPABASE_REFRESH_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

export function extractAuthError(status: number, bodyText: string): string {
  try {
    const json = JSON.parse(bodyText) as Record<string, unknown>;
    const msg =
      (typeof json.msg === 'string' && json.msg) ||
      (typeof json.error_description === 'string' && json.error_description) ||
      (typeof json.message === 'string' && json.message) ||
      (typeof json.error === 'string' && json.error) ||
      '';
    if (msg) return msg.slice(0, 220);
  } catch {
    // Fallback below
  }
  return `Sign-in failed (HTTP ${status}).`;
}

/**
 * Normalizes a phone number into E.164 format.
 * 10-digit Indian mobile numbers (starting 6–9) default to +91 when no country code is provided.
 */
export function normalizePhoneNumber(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const compact = raw.trim().replace(/[\s\-().]+/g, '');
  if (!compact) return '';

  if (/^[6-9]\d{9}$/.test(compact)) {
    return `+91${compact}`;
  }
  if (/^0[6-9]\d{9}$/.test(compact)) {
    return `+91${compact.slice(1)}`;
  }
  if (/^\+[1-9]\d{7,14}$/.test(compact)) {
    return compact;
  }
  if (/^[1-9]\d{10,14}$/.test(compact)) {
    return `+${compact}`;
  }
  return '';
}

export function normalizeOtpCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!/^\d{4,8}$/.test(trimmed)) return '';
  return trimmed;
}

export function maskPhoneNumber(e164: string): string {
  if (!e164) return '';
  if (e164.length <= 6) return e164;
  return `${e164.slice(0, Math.min(3, e164.length - 4))}${'*'.repeat(Math.max(2, e164.length - 7))}${e164.slice(-4)}`;
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 180 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return '';
  }
  return trimmed;
}

function sanitizeUserAgent(req?: Request): string | null {
  if (!req) return null;
  const ua = req.headers['user-agent'];
  if (typeof ua !== 'string' || !ua.trim()) return null;
  return ua.trim().slice(0, 240);
}

function toAuthUser(
  rawUser:
    | {
        id?: string;
        email?: string;
        phone?: string;
        user_metadata?: Record<string, unknown>;
      }
    | undefined
    | null,
  fallbackEmail = '',
  fallbackPhone = '',
): SupabaseAuthUser | null {
  if (!rawUser?.id) return null;
  const meta = rawUser.user_metadata || {};
  const displayName =
    (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
    (typeof meta.name === 'string' && meta.name.trim()) ||
    '';
  const avatarUrl =
    (typeof meta.avatar_url === 'string' && meta.avatar_url.trim()) ||
    (typeof meta.picture === 'string' && meta.picture.trim()) ||
    null;
  const rawPhone = (rawUser.phone || fallbackPhone || '').trim();
  const normalizedPhone = rawPhone ? (rawPhone.startsWith('+') ? rawPhone : `+${rawPhone}`) : undefined;
  return {
    id: rawUser.id,
    email: rawUser.email || fallbackEmail,
    phone: normalizedPhone,
    displayName: displayName || undefined,
    avatarUrl,
  };
}

function isTableMissingResponse(status: number, bodyText: string): boolean {
  if (status === 404) return true;
  return /PGRST205|does not exist|schema cache/i.test(bodyText);
}

/**
 * Upserts public.profiles and appends an event to public.user_login_history and
 * public.user_activity_logs using the server-side service role key (never exposed
 * to the browser). Missing tables are reported cleanly without blocking login.
 */
export async function recordSupabaseAuthEvent(params: {
  user: SupabaseAuthUser;
  authMethod: 'phone' | 'email';
  eventType: 'sign_in' | 'sign_up' | 'sign_out';
  userAgent?: string | null;
}): Promise<{ synced: boolean; missingTables: string[] }> {
  const srvKey = getServiceRoleKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!srvKey || !baseUrl) {
    return { synced: false, missingTables: [] };
  }

  const missingTables: string[] = [];
  const now = new Date().toISOString();
  const headers = {
    apikey: srvKey,
    Authorization: `Bearer ${srvKey}`,
    'Content-Type': 'application/json',
  };

  if (params.eventType !== 'sign_out') {
    const fallbackName =
      params.user.displayName ||
      (params.user.email ? params.user.email.split('@')[0] : '') ||
      (params.user.phone ? maskPhoneNumber(params.user.phone) : 'NEXORA Member');
    try {
      const profileRes = await fetch(`${baseUrl}/rest/v1/profiles?on_conflict=id`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: params.user.id,
          email: params.user.email || null,
          display_name: fallbackName,
          avatar_url: params.user.avatarUrl || null,
          account_status: 'active',
          last_login_at: now,
          updated_at: now,
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!profileRes.ok) {
        const txt = await profileRes.text().catch(() => '');
        if (isTableMissingResponse(profileRes.status, txt)) {
          missingTables.push('profiles');
        }
      }
    } catch {
      // Non-fatal
    }
  }

  try {
    const historyRes = await fetch(`${baseUrl}/rest/v1/user_login_history`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: params.user.id,
        auth_method: params.authMethod,
        event_type: params.eventType,
        user_agent: params.userAgent || null,
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!historyRes.ok) {
      const txt = await historyRes.text().catch(() => '');
      if (isTableMissingResponse(historyRes.status, txt)) {
        missingTables.push('user_login_history');
      }
    }
  } catch {
    // Non-fatal
  }

  try {
    const activityRes = await fetch(`${baseUrl}/rest/v1/user_activity_logs`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: params.user.id,
        action_type: params.eventType,
        entity_type: 'auth',
        entity_id: params.user.id,
        metadata: { auth_method: params.authMethod },
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!activityRes.ok) {
      const txt = await activityRes.text().catch(() => '');
      if (isTableMissingResponse(activityRes.status, txt)) {
        missingTables.push('user_activity_logs');
      }
    }
  } catch {
    // Non-fatal
  }

  return { synced: missingTables.length === 0, missingTables };
}

export async function getSupabaseAuthProviders(): Promise<SupabaseAuthProvidersStatus> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl) {
    return { configured: false, phoneEnabled: false, emailEnabled: false };
  }
  try {
    const res = await fetch(`${baseUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: { apikey },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) {
      return {
        configured: true,
        phoneEnabled: false,
        emailEnabled: false,
        error: `Could not check sign-in providers (HTTP ${res.status}).`,
      };
    }
    const json = (await res.json()) as { external?: Record<string, boolean> };
    return {
      configured: true,
      phoneEnabled: Boolean(json.external?.phone),
      emailEnabled: json.external?.email !== false,
    };
  } catch {
    return {
      configured: true,
      phoneEnabled: false,
      emailEnabled: false,
      error: 'Could not reach account service.',
    };
  }
}

function friendlyPhoneAuthError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('phone') && (lower.includes('disabled') || lower.includes('unsupported'))) {
    return 'Phone OTP sign-in is turned off in Supabase. Enable Phone Auth and configure an SMS provider in Authentication → Providers → Phone.';
  }
  if (lower.includes('sms') || lower.includes('twilio') || lower.includes('messagebird') || lower.includes('vonage') || lower.includes('textlocal')) {
    return 'Could not send SMS right now. Please verify your SMS provider settings in Supabase Authentication → Providers → Phone.';
  }
  if (lower.includes('token has expired') || lower.includes('invalid') && lower.includes('otp')) {
    return 'That OTP is invalid or expired. Please request a new code and try again.';
  }
  if (lower.includes('rate limit') || lower.includes('too many')) {
    return 'Too many OTP requests. Please wait a minute and try again.';
  }
  return raw;
}

/**
 * Requests a one-time SMS passcode from Supabase Auth for registration, sign-in,
 * or account recovery using the user's phone number.
 */
export async function sendSupabasePhoneOtp(
  phoneRaw: unknown,
  req?: Request,
): Promise<SupabasePhoneOtpResult> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl) {
    return { ok: false, error: 'Account service is not configured on the server.' };
  }

  const phone = normalizePhoneNumber(phoneRaw);
  if (!phone) {
    return {
      ok: false,
      error: 'Enter a valid mobile number (e.g. 9876543210 or +919876543210).',
    };
  }

  const now = Date.now();
  const lastSend = lastSendByPhone.get(phone) || 0;
  if (now - lastSend < SEND_COOLDOWN_MS) {
    const retryAfterSeconds = Math.ceil((SEND_COOLDOWN_MS - (now - lastSend)) / 1000);
    return {
      ok: false,
      phone,
      retryAfterSeconds,
      error: `Please wait ${retryAfterSeconds}s before requesting another OTP.`,
    };
  }

  const ip = getClientIp(req);
  const ipSends = pruneTimestamps(sendTimestampsByIp, ip, now);
  if (ipSends.length >= MAX_SENDS_PER_IP) {
    return {
      ok: false,
      error: 'Too many OTP requests from this network. Please wait a few minutes and try again.',
    };
  }

  const authRes = await fetch(`${baseUrl}/auth/v1/otp`, {
    method: 'POST',
    headers: { apikey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, create_user: true }),
    signal: AbortSignal.timeout(10_000),
  });

  const text = await authRes.text();
  if (!authRes.ok) {
    return {
      ok: false,
      phone,
      error: friendlyPhoneAuthError(extractAuthError(authRes.status, text)),
    };
  }

  lastSendByPhone.set(phone, now);
  sendTimestampsByIp.set(ip, [...ipSends, now]);
  return { ok: true, phone, retryAfterSeconds: Math.ceil(SEND_COOLDOWN_MS / 1000) };
}

/**
 * Verifies an SMS OTP code with Supabase Auth, sets an HttpOnly refresh cookie,
 * and returns an in-memory session payload.
 */
export async function verifySupabasePhoneOtp(
  phoneRaw: unknown,
  codeRaw: unknown,
  req: Request,
  res: Response,
): Promise<SupabaseSessionPayload> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl) {
    return {
      authenticated: false,
      configured: false,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Account service is not configured on the server.',
    };
  }

  const phone = normalizePhoneNumber(phoneRaw);
  if (!phone) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Enter a valid mobile number.',
    };
  }

  const token = normalizeOtpCode(codeRaw);
  if (!token) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Enter the 6-digit OTP code sent to your phone.',
    };
  }

  const now = Date.now();
  const ip = getClientIp(req);
  const phoneAttempts = pruneTimestamps(verifyTimestampsByPhone, phone, now);
  const ipAttempts = pruneTimestamps(verifyTimestampsByIp, ip, now);
  if (phoneAttempts.length >= MAX_VERIFIES_PER_PHONE || ipAttempts.length >= MAX_VERIFIES_PER_IP) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Too many verification attempts. Please wait a few minutes and try again.',
    };
  }
  verifyTimestampsByPhone.set(phone, [...phoneAttempts, now]);
  verifyTimestampsByIp.set(ip, [...ipAttempts, now]);

  const authRes = await fetch(`${baseUrl}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'sms', phone, token }),
    signal: AbortSignal.timeout(10_000),
  });

  const text = await authRes.text();
  if (!authRes.ok) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: friendlyPhoneAuthError(extractAuthError(authRes.status, text)),
    };
  }

  const json = JSON.parse(text) as {
    access_token?: string;
    refresh_token?: string;
    expires_at?: number;
    user?: {
      id?: string;
      email?: string;
      phone?: string;
      user_metadata?: Record<string, unknown>;
    };
  };

  const user = toAuthUser(json.user, '', phone);
  if (!json.access_token || !user) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Verification succeeded, but no active session was returned.',
    };
  }

  // Clear per-phone failure throttle once verification succeeds.
  verifyTimestampsByPhone.delete(phone);

  if (json.refresh_token) {
    setRefreshCookie(res, json.refresh_token);
  }

  const sync = await recordSupabaseAuthEvent({
    user,
    authMethod: 'phone',
    eventType: 'sign_in',
    userAgent: sanitizeUserAgent(req),
  });

  return {
    authenticated: true,
    configured: true,
    user,
    accessToken: json.access_token,
    expiresAt: typeof json.expires_at === 'number' ? json.expires_at : null,
    profileSynced: sync.synced,
    missingTables: sync.missingTables,
  };
}

export async function signInSupabaseEmail(
  emailRaw: unknown,
  passwordRaw: unknown,
  res: Response,
  req?: Request,
): Promise<SupabaseSessionPayload> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl) {
    return {
      authenticated: false,
      configured: false,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Account service is not configured on the server.',
    };
  }
  const email = normalizeEmail(emailRaw);
  const password = typeof passwordRaw === 'string' ? passwordRaw : '';
  if (!email || password.length < 6) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Enter a valid email and password (minimum 6 characters).',
    };
  }

  const authRes = await fetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await authRes.text();
  if (!authRes.ok) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: extractAuthError(authRes.status, text),
    };
  }

  const json = JSON.parse(text) as {
    access_token?: string;
    refresh_token?: string;
    expires_at?: number;
    user?: { id?: string; email?: string; phone?: string; user_metadata?: Record<string, unknown> };
  };
  const user = toAuthUser(json.user, email);
  if (!json.access_token || !user) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Account service did not return a valid session token.',
    };
  }
  if (json.refresh_token) {
    setRefreshCookie(res, json.refresh_token);
  }
  const sync = await recordSupabaseAuthEvent({
    user,
    authMethod: 'email',
    eventType: 'sign_in',
    userAgent: sanitizeUserAgent(req),
  });
  return {
    authenticated: true,
    configured: true,
    user,
    accessToken: json.access_token,
    expiresAt: typeof json.expires_at === 'number' ? json.expires_at : null,
    profileSynced: sync.synced,
    missingTables: sync.missingTables,
  };
}

export async function signUpSupabaseEmail(
  emailRaw: unknown,
  passwordRaw: unknown,
  res: Response,
  req?: Request,
): Promise<SupabaseSessionPayload & { confirmationRequired?: boolean }> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl) {
    return {
      authenticated: false,
      configured: false,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Account service is not configured on the server.',
    };
  }
  const email = normalizeEmail(emailRaw);
  const password = typeof passwordRaw === 'string' ? passwordRaw : '';
  if (!email || password.length < 6) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Enter a valid email and password (minimum 6 characters).',
    };
  }

  const authRes = await fetch(`${baseUrl}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await authRes.text();
  if (!authRes.ok) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: extractAuthError(authRes.status, text),
    };
  }

  const json = JSON.parse(text) as {
    access_token?: string;
    refresh_token?: string;
    expires_at?: number;
    user?: { id?: string; email?: string; phone?: string; user_metadata?: Record<string, unknown> };
    id?: string;
    email?: string;
  };
  const rawUser = json.user || (json.id ? { id: json.id, email: json.email || email } : null);
  const user = toAuthUser(rawUser, email);
  if (user) {
    void recordSupabaseAuthEvent({
      user,
      authMethod: 'email',
      eventType: 'sign_up',
      userAgent: sanitizeUserAgent(req),
    });
  }
  if (!json.access_token || !user) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      confirmationRequired: true,
      error: 'Account created. Please check your email to confirm before signing in.',
    };
  }
  if (json.refresh_token) {
    setRefreshCookie(res, json.refresh_token);
  }
  return {
    authenticated: true,
    configured: true,
    user,
    accessToken: json.access_token,
    expiresAt: typeof json.expires_at === 'number' ? json.expires_at : null,
    confirmationRequired: false,
  };
}

export async function restoreSupabaseSession(
  req: Request,
  res: Response,
): Promise<SupabaseSessionPayload> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl) {
    return {
      authenticated: false,
      configured: false,
      user: null,
      accessToken: null,
      expiresAt: null,
    };
  }

  const refreshToken = parseCookieValue(req.headers.cookie, SUPABASE_REFRESH_COOKIE);
  if (!refreshToken) {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
    };
  }

  try {
    const authRes = await fetch(`${baseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!authRes.ok) {
      clearRefreshCookie(res);
      return {
        authenticated: false,
        configured: true,
        user: null,
        accessToken: null,
        expiresAt: null,
      };
    }
    const json = (await authRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: number;
      user?: { id?: string; email?: string; phone?: string; user_metadata?: Record<string, unknown> };
    };
    const user = toAuthUser(json.user);
    if (!json.access_token || !user) {
      clearRefreshCookie(res);
      return {
        authenticated: false,
        configured: true,
        user: null,
        accessToken: null,
        expiresAt: null,
      };
    }
    if (json.refresh_token) {
      setRefreshCookie(res, json.refresh_token);
    }
    return {
      authenticated: true,
      configured: true,
      user,
      accessToken: json.access_token,
      expiresAt: typeof json.expires_at === 'number' ? json.expires_at : null,
    };
  } catch {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
    };
  }
}

export async function fetchSupabaseProfileAndHistory(accessToken: string): Promise<{
  profile: SupabaseProfileRow | null;
  loginHistory: SupabaseLoginHistoryRow[];
  missingTables: string[];
}> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apikey || !baseUrl || !accessToken.trim()) {
    return { profile: null, loginHistory: [], missingTables: [] };
  }
  const missingTables: string[] = [];
  const headers = {
    apikey,
    Authorization: `Bearer ${accessToken.trim()}`,
    Accept: 'application/json',
  };

  let profile: SupabaseProfileRow | null = null;
  try {
    const pRes = await fetch(
      `${baseUrl}/rest/v1/profiles?select=id,email,display_name,avatar_url,account_status,last_login_at,created_at,updated_at&limit=1`,
      { headers, signal: AbortSignal.timeout(6_000) },
    );
    if (pRes.ok) {
      const rows = (await pRes.json().catch(() => [])) as SupabaseProfileRow[];
      profile = rows[0] || null;
    } else {
      const txt = await pRes.text().catch(() => '');
      if (isTableMissingResponse(pRes.status, txt)) missingTables.push('profiles');
    }
  } catch {
    // Non-fatal
  }

  let loginHistory: SupabaseLoginHistoryRow[] = [];
  try {
    const hRes = await fetch(
      `${baseUrl}/rest/v1/user_login_history?select=id,user_id,auth_method,event_type,user_agent,created_at&order=created_at.desc&limit=15`,
      { headers, signal: AbortSignal.timeout(6_000) },
    );
    if (hRes.ok) {
      loginHistory = (await hRes.json().catch(() => [])) as SupabaseLoginHistoryRow[];
    } else {
      const txt = await hRes.text().catch(() => '');
      if (isTableMissingResponse(hRes.status, txt)) missingTables.push('user_login_history');
    }
  } catch {
    // Non-fatal
  }

  return { profile, loginHistory, missingTables };
}

export async function signOutSupabaseSession(req: Request, res: Response): Promise<void> {
  const apikey = getPublishableKey();
  const baseUrl = resolveSupabaseBaseUrl();
  const authHeader = req.headers.authorization;
  if (apikey && baseUrl && authHeader?.startsWith('Bearer ')) {
    try {
      const userRes = await fetch(`${baseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: { apikey, Authorization: authHeader },
        signal: AbortSignal.timeout(3_000),
      });
      if (userRes.ok) {
        const raw = (await userRes.json().catch(() => null)) as {
          id?: string;
          email?: string;
          phone?: string;
        } | null;
        const user = toAuthUser(raw);
        if (user) {
          void recordSupabaseAuthEvent({
            user,
            authMethod: user.phone ? 'phone' : 'email',
            eventType: 'sign_out',
            userAgent: sanitizeUserAgent(req),
          });
        }
      }
    } catch {
      // Non-fatal
    }
    await fetch(`${baseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey, Authorization: authHeader },
      signal: AbortSignal.timeout(4_000),
    }).catch(() => {});
  }
  clearRefreshCookie(res);
}
