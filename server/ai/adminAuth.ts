import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { resolveSupabaseBaseUrl } from '../memory/supabaseMemoryStore.ts';

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

const DEFAULT_ADMIN_EMAIL = 'b88207590@gmail.com';

function loadFirebaseWebApiKey(): string {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { apiKey?: string };
    return typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  } catch {
    return '';
  }
}

export function getAdminEmail(): string {
  return (process.env.NEXORA_ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser | null> {
  const token = idToken.trim();
  if (!token || token.length < 40) return null;
  const apiKey = loadFirebaseWebApiKey();
  if (!apiKey) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
        signal: controller.signal,
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = json.users?.[0];
    if (!user?.localId || !user?.email) return null;
    return {
      uid: user.localId,
      email: user.email.toLowerCase(),
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function isAdminUser(user: VerifiedFirebaseUser | null): boolean {
  if (!user || !user.emailVerified) return false;
  return user.email.toLowerCase() === getAdminEmail();
}

async function verifySupabaseAdminToken(accessToken: string): Promise<VerifiedFirebaseUser | null> {
  const token = accessToken.trim();
  const apikey = (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!token || token.length < 40 || !apikey || !baseUrl) return null;

  try {
    const res = await fetch(`${baseUrl}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      id?: string;
      email?: string;
      email_confirmed_at?: string | null;
      confirmed_at?: string | null;
    };
    if (!json.id || !json.email) return null;
    return {
      uid: json.id,
      email: json.email.toLowerCase(),
      emailVerified: Boolean(json.email_confirmed_at || json.confirmed_at),
    };
  } catch {
    return null;
  }
}

export async function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) {
    res.status(401).json({ error: 'Administrator sign-in required.' });
    return;
  }
  const verified =
    (await verifyFirebaseIdToken(match[1])) || (await verifySupabaseAdminToken(match[1]));
  if (!verified) {
    res.status(401).json({ error: 'Your session expired. Please sign in again.' });
    return;
  }
  if (!isAdminUser(verified)) {
    res.status(403).json({ error: 'Administrator access is restricted.' });
    return;
  }
  (req as Request & { adminUser?: VerifiedFirebaseUser }).adminUser = verified;
  next();
}
