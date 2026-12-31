import { getCurrentIdToken } from './firebase';

export async function evolutionFetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    supabaseAccessToken?: string | null;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  let token = options.supabaseAccessToken?.trim() || '';
  if (!token) {
    try {
      token = (await getCurrentIdToken()) || '';
    } catch {
      token = '';
    }
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`/api/evolution${path}`, {
    method: options.method || 'GET',
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    throw new Error(
      typeof json.error === 'string' && json.error
        ? json.error
        : `Request failed (HTTP ${res.status})`,
    );
  }
  return json as T;
}
