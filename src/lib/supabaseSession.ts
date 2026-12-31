export interface SupabaseSessionUser {
  id: string;
  email: string;
  phone?: string;
  displayName?: string;
  avatarUrl?: string | null;
}

export interface SupabaseSessionState {
  authenticated: boolean;
  configured: boolean;
  user: SupabaseSessionUser | null;
  accessToken: string | null;
  expiresAt: number | null;
  confirmationRequired?: boolean;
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

export interface SupabasePhoneOtpResponse {
  ok: boolean;
  phone?: string;
  retryAfterSeconds?: number;
  error?: string;
}

export interface SupabaseProfileSummary {
  id: string;
  email: string | null;
  display_name: string;
  avatar_url: string | null;
  account_status: string;
  last_login_at: string | null;
  created_at: string;
}

export interface SupabaseLoginHistoryItem {
  id: string;
  auth_method: string;
  event_type: string;
  created_at: string;
}

const DOMAIN_TYPOS: Record<string, string> = {
  'gmil.com': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gnail.com': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'hotmil.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
};

export function isValidEmailFormat(value: string): boolean {
  const trimmed = value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function detectEmailTypo(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return null;
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const suggestion = DOMAIN_TYPOS[domain];
  return suggestion ? `${local}@${suggestion}` : null;
}

/**
 * Formats user input into an E.164 phone number for validation before sending OTP.
 * 10-digit Indian mobile numbers (starting 6–9) default to +91.
 */
export function formatPhoneForOtp(raw: string): string {
  const compact = raw.trim().replace(/[\s\-().]+/g, '');
  if (!compact) return '';
  if (/^[6-9]\d{9}$/.test(compact)) return `+91${compact}`;
  if (/^0[6-9]\d{9}$/.test(compact)) return `+91${compact.slice(1)}`;
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  if (/^[1-9]\d{10,14}$/.test(compact)) return `+${compact}`;
  return '';
}

export function isValidOtpCode(raw: string): boolean {
  return /^\d{4,8}$/.test(raw.trim());
}

export function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return '';
  const clean = phone.trim();
  const inMatch = clean.match(/^\+91(\d{5})(\d{5})$/);
  if (inMatch) return `+91 ${inMatch[1]} ${inMatch[2]}`;
  return clean;
}

export async function getSupabaseAuthProviders(): Promise<SupabaseAuthProvidersStatus> {
  try {
    const res = await fetch('/api/supabase/auth/providers', { method: 'GET' });
    if (!res.ok) return { configured: false, phoneEnabled: false, emailEnabled: false };
    return (await res.json()) as SupabaseAuthProvidersStatus;
  } catch {
    return { configured: false, phoneEnabled: false, emailEnabled: false };
  }
}

export async function getSupabaseSession(): Promise<SupabaseSessionState> {
  try {
    const res = await fetch('/api/supabase/auth/session', {
      method: 'GET',
      credentials: 'include',
    });
    if (!res.ok) {
      return {
        authenticated: false,
        configured: false,
        user: null,
        accessToken: null,
        expiresAt: null,
      };
    }
    return (await res.json()) as SupabaseSessionState;
  } catch {
    return {
      authenticated: false,
      configured: false,
      user: null,
      accessToken: null,
      expiresAt: null,
    };
  }
}

export async function sendSupabasePhoneOtp(phone: string): Promise<SupabasePhoneOtpResponse> {
  try {
    const res = await fetch('/api/supabase/auth/phone/send', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone }),
    });
    return (await res.json().catch(() => ({
      ok: false,
      error: 'Could not send OTP right now. Please try again.',
    }))) as SupabasePhoneOtpResponse;
  } catch {
    return {
      ok: false,
      error: 'Could not reach account service right now.',
    };
  }
}

export async function verifySupabasePhoneOtp(
  phone: string,
  code: string,
): Promise<SupabaseSessionState> {
  try {
    const res = await fetch('/api/supabase/auth/phone/verify', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, code }),
    });
    return (await res.json().catch(() => ({
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Could not verify OTP right now. Please try again.',
    }))) as SupabaseSessionState;
  } catch {
    return {
      authenticated: false,
      configured: true,
      user: null,
      accessToken: null,
      expiresAt: null,
      error: 'Could not reach account service right now.',
    };
  }
}

export async function signInSupabaseAccount(
  email: string,
  password: string,
): Promise<SupabaseSessionState> {
  const res = await fetch('/api/supabase/auth/signin', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return (await res.json().catch(() => ({
    authenticated: false,
    configured: true,
    user: null,
    accessToken: null,
    expiresAt: null,
    error: 'Could not reach account service right now.',
  }))) as SupabaseSessionState;
}

export async function signUpSupabaseAccount(
  email: string,
  password: string,
): Promise<SupabaseSessionState> {
  const res = await fetch('/api/supabase/auth/signup', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return (await res.json().catch(() => ({
    authenticated: false,
    configured: true,
    user: null,
    accessToken: null,
    expiresAt: null,
    error: 'Could not reach account service right now.',
  }))) as SupabaseSessionState;
}

export async function fetchSupabaseProfileAndHistory(accessToken: string): Promise<{
  profile: SupabaseProfileSummary | null;
  loginHistory: SupabaseLoginHistoryItem[];
  missingTables: string[];
}> {
  const res = await fetch('/api/supabase/profile', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken.trim()}` },
  });
  if (!res.ok) {
    return { profile: null, loginHistory: [], missingTables: [] };
  }
  const json = (await res.json().catch(() => ({}))) as {
    profile?: SupabaseProfileSummary | null;
    loginHistory?: SupabaseLoginHistoryItem[];
    missingTables?: string[];
  };
  return {
    profile: json.profile || null,
    loginHistory: Array.isArray(json.loginHistory) ? json.loginHistory : [],
    missingTables: Array.isArray(json.missingTables) ? json.missingTables : [],
  };
}

export async function signOutSupabaseAccount(accessToken?: string | null): Promise<void> {
  const headers: Record<string, string> = {};
  if (accessToken?.trim()) {
    headers.Authorization = `Bearer ${accessToken.trim()}`;
  }
  await fetch('/api/supabase/auth/signout', {
    method: 'POST',
    credentials: 'include',
    headers,
  }).catch(() => {});
}
