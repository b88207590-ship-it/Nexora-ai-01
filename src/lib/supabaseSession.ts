export interface SupabaseSessionUser {
  id: string;
  email: string;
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
  emailEnabled: boolean;
  googleEnabled: boolean;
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

export async function getSupabaseAuthProviders(): Promise<SupabaseAuthProvidersStatus> {
  try {
    const res = await fetch('/api/supabase/auth/providers', { method: 'GET' });
    if (!res.ok) return { configured: false, emailEnabled: true, googleEnabled: false };
    return (await res.json()) as SupabaseAuthProvidersStatus;
  } catch {
    return { configured: false, emailEnabled: true, googleEnabled: false };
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

export async function exchangeGoogleIdTokenForSession(
  idToken: string,
): Promise<SupabaseSessionState> {
  const res = await fetch('/api/supabase/auth/google/id-token', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });
  return (await res.json().catch(() => ({
    authenticated: false,
    configured: true,
    user: null,
    accessToken: null,
    expiresAt: null,
    error: 'Could not sync Google sign-in right now.',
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
