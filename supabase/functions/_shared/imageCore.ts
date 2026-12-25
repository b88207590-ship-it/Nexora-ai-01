// Shared helpers for NEXORA AI Supabase Edge Functions (Deno runtime)
// Uses ONLY server-side Supabase Edge Function secrets:
//   SUPABASE_URL, SUPABASE_SECRET_KEY, GEMINI_API_KEY, HF_TOKEN (optional), ALLOWED_ORIGINS (optional)
// Never exposes API keys or service-role/secret keys to frontend responses.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export const IMAGE_BUCKET = 'nexora-generated-images';

const DEFAULT_ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/[a-z0-9-]+\.run\.app$/i,
  /^http:\/\/localhost(:\d+)?$/i,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/i,
];

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Vary': 'Origin',
};

export function resolveAllowedOrigin(req?: Request): string {
  const origin = req?.headers.get('Origin')?.trim() || '';
  if (!origin) return 'null';
  const configured = getEnvSecret('ALLOWED_ORIGINS')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return origin;
  if (DEFAULT_ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin))) return origin;
  return 'null';
}

export function getCorsHeaders(req?: Request): Record<string, string> {
  const allowed = resolveAllowedOrigin(req);
  const headers: Record<string, string> = { ...CORS_HEADERS };
  if (allowed !== 'null') {
    headers['Access-Control-Allow-Origin'] = allowed;
  }
  return headers;
}

export const ALLOWED_ASPECT_RATIOS = new Set(['1:1', '16:9', '9:16', '4:3', '3:4']);
export const ALLOWED_QUALITIES = new Set(['standard', 'hd', 'ultra']);
export const ALLOWED_MODES = new Set(['generate', 'edit', 'variation', 'enhance', 'remove_bg', 'search']);
export const ALLOWED_JOB_TYPES = new Set(['discover', 'generate', 'edit', 'variation', 'enhance', 'remove_bg']);
export const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const MAX_REF_IMAGE_BYTES = 7 * 1024 * 1024;
export const MAX_DISCOVERED_IMAGE_BYTES = 6 * 1024 * 1024;
export const DUPLICATE_WINDOW_SEC = 15;
export const PER_USER_BURST_MAX = 8;
export const PER_USER_BURST_WINDOW_SEC = 60;

const BLOCKED_PHOTO_HOSTS = [
  'shutterstock.com',
  'gettyimages.com',
  'istockphoto.com',
  'alamy.com',
  '123rf.com',
  'dreamstime.com',
  'depositphotos.com',
  'vecteezy.com',
  'pinterest.com',
  'pinimg.com',
  'plus.unsplash.com',
  'stock.adobe.com',
  'bigstockphoto.com',
];

const AI_ART_ONLY_PATTERNS = [
  /\b(logo|brand\s*mark|emblem|monogram|app\s*icon|vector\s*icon|anime|manga|ghibli|chibi|3d|pixar|blender|cgi|cartoon|comic|sketch|watercolor|oil\s*painting|cyberpunk|futuristic|sci-?fi|fantasy|dragon|unicorn|mermaid|superhero|alien|monster|illustration|drawing|digital\s*art|concept\s*art|poster|flyer|banner|thumbnail|sticker)\b/i,
  /(లోగో|యానిమే|కార్టూన్|డ్రాయింగ్|స్కెచ్|పోస్టర్|గీయి|గీయు|గీసి|3డి|3D|ఫాంటసీ|డ్రాగన్|సూపర్\s*హీరో)/,
];

const SHORT_STYLE_TAGS: Record<string, string> = {
  photorealistic: 'photorealistic, natural lighting, sharp focus',
  cinematic: 'cinematic film still, dramatic lighting, rich color grading',
  '3d': '3d art render, soft studio lighting, smooth materials',
  anime: 'anime artwork, clean linework, vibrant lighting',
  portrait: 'editorial portrait photography, soft lighting, bokeh',
  product: 'commercial product photography, clean studio backdrop',
  logo: 'minimal professional vector logo design, clean solid background',
  illustration: 'polished digital illustration, balanced colors',
  watercolor: 'fine-art watercolor painting, paper texture',
  poster: 'bold editorial poster design, sharp composition',
};

export function jsonResponse(body: unknown, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  });
}

export function getEnvSecret(name: string): string {
  return (Deno.env.get(name) || '').trim();
}

export function createAdminClient(): SupabaseClient | null {
  const url = getEnvSecret('SUPABASE_URL');
  const secretKey = getEnvSecret('SUPABASE_SECRET_KEY') || getEnvSecret('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !secretKey) return null;
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function authenticateRequest(req: Request): Promise<{
  userId: string;
  token: string;
  admin: SupabaseClient;
} | { error: Response }> {
  const admin = createAdminClient();
  if (!admin) {
    return {
      error: jsonResponse(
        { error: 'Supabase server credentials (SUPABASE_URL / SUPABASE_SECRET_KEY) are not configured.' },
        503,
        req,
      ),
    };
  }
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: jsonResponse({ error: 'Authentication required. Please sign in.' }, 401, req) };
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return { error: jsonResponse({ error: 'Missing access token.' }, 401, req) };
  }
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user?.id) {
    return { error: jsonResponse({ error: 'Invalid or expired session.' }, 401, req) };
  }
  return { userId: data.user.id, token, admin };
}

export function sanitizeModelId(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 80) return fallback;
  if (/^(sk-|AIza|AQ\.|hf_|sb_|ghp_|xai-|Bearer\s)/i.test(trimmed)) return fallback;
  if (!/^[a-zA-Z0-9._:/-]+$/.test(trimmed)) return fallback;
  return trimmed;
}

export function scrubErrorMessage(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw ?? '');
  if (!msg) return 'Image generation failed temporarily.';
  return msg
    .replace(/AIza[0-9A-Za-z\-_]+/g, '[redacted]')
    .replace(/AQ\.[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/hf_[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/sk-(?:ant-|proj-|live-|test-)?[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/sb_[a-z]+_[0-9A-Za-z\-_]+/g, '[redacted]')
    .replace(/https?:\/\/[^\s)]+/g, '')
    .replace(/\b(?:[a-z0-9-]+\.)*(?:huggingface\.co|pollinations\.ai|openai\.com|googleapis\.com)\b/gi, '')
    .replace(/\b(gemini|google\s*ai|openai|dall-?e|chatgpt|hugging\s*face|pollinations|anthropic|claude)\b/gi, 'NEXORA AI')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

export function isValidUuid(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function getDimensions(aspectRatio: string): { width: number; height: number } {
  switch (aspectRatio) {
    case '16:9': return { width: 1344, height: 768 };
    case '9:16': return { width: 768, height: 1344 };
    case '4:3': return { width: 1184, height: 864 };
    case '3:4': return { width: 864, height: 1184 };
    default: return { width: 1024, height: 1024 };
  }
}

export function getPollinationsDimensions(aspectRatio: string): { width: number; height: number } {
  switch (aspectRatio) {
    case '16:9': return { width: 1024, height: 576 };
    case '9:16': return { width: 576, height: 1024 };
    case '4:3': return { width: 896, height: 672 };
    case '3:4': return { width: 672, height: 896 };
    default: return { width: 768, height: 768 };
  }
}

export function isBlockedPhotoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
    if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host)) return true;
    if (host.startsWith('[') || host === '::1') return true;
    return BLOCKED_PHOTO_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  } catch {
    return true;
  }
}

export function hasValidImageHeaderBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 1024) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true; // JPEG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true; // PNG
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && // RIFF
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 // WEBP
  ) {
    return true;
  }
  return false;
}

export function shouldPreferFreePhotoSearch(params: {
  rawPrompt: string;
  style?: string;
  mode?: string;
  hasReferenceImage?: boolean;
}): boolean {
  if (params.hasReferenceImage) return false;
  if (params.mode && params.mode !== 'generate' && params.mode !== 'search') return false;
  const style = (params.style || 'photorealistic').toLowerCase();
  if (['anime', '3d', 'logo', 'illustration', 'watercolor', 'poster'].includes(style)) return false;
  const text = params.rawPrompt.trim();
  if (!text) return false;
  return !AI_ART_ONLY_PATTERNS.some((re) => re.test(text));
}

export async function translatePromptWithGeminiStreamDeno(
  rawPrompt: string,
  purpose: 'search' | 'image_prompt',
): Promise<{ text: string; translated: boolean }> {
  const cleaned = rawPrompt.trim().slice(0, 320);
  if (!cleaned) return { text: '', translated: false };

  const hasNonAscii = /[^\x00-\x7F]/.test(cleaned);
  if (!hasNonAscii && purpose === 'image_prompt') {
    return { text: cleaned, translated: true };
  }

  const apiKey = getEnvSecret('GEMINI_API_KEY');
  if (!apiKey) {
    return { text: cleaned, translated: !hasNonAscii };
  }

  const instruction =
    purpose === 'search'
      ? `Convert this photo request into ONLY 2 to 4 concise English search keywords describing the exact main subject and scene (remove filler words like photo/create/give me/draw/beautiful please). No quotes, no punctuation:\n\n${cleaned}`
      : `Translate this image request literally into ONE short English image prompt (max 18 words). Note: in Telugu, "బొమ్మ" means picture/image (not a toy). Preserve the exact subject requested. Reply with ONLY the English prompt, no quotes:\n\n${cleaned}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model: 'gemini-helium',
        input: instruction,
        generation_config: { thinking_level: 'minimal' },
        stream: true,
        store: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      return { text: cleaned, translated: !hasNonAscii };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let out = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const ev = JSON.parse(payload) as {
            event_type?: string;
            delta?: { type?: string; text?: string };
          };
          if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
            out += ev.delta.text;
          }
        } catch {
          // Ignore malformed SSE fragments
        }
      }
    }

    const normalized = out
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, purpose === 'search' ? 60 : 280);

    if (normalized.length >= 2 && !/[\u0C00-\u0C7F]/.test(normalized)) {
      return { text: normalized, translated: true };
    }
    return { text: cleaned, translated: !hasNonAscii };
  } catch {
    return { text: cleaned, translated: !hasNonAscii };
  } finally {
    clearTimeout(timer);
  }
}

export interface DiscoveredPhotoBinary {
  bytes: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  title: string;
  source: string;
  license: string;
  queryUsed: string;
  photoUrl: string;
}

function scoreAspectRatio(w: number, h: number, preferred: string): number {
  if (!w || !h) return 0;
  const ratio = w / h;
  if (preferred === '16:9' || preferred === '4:3') {
    return ratio > 1.15 ? 2 : ratio >= 0.9 ? 1 : 0;
  }
  if (preferred === '9:16' || preferred === '3:4') {
    return ratio < 0.85 ? 2 : ratio <= 1.1 ? 1 : 0;
  }
  return Math.abs(ratio - 1) < 0.45 ? 2 : 1;
}

export async function discoverFreeWatermarkFreePhotoDeno(params: {
  query: string;
  aspectRatio: string;
  excludeUrls?: string[];
}): Promise<DiscoveredPhotoBinary | null> {
  const translated = await translatePromptWithGeminiStreamDeno(params.query, 'search');
  const queryUsed = translated.text
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!queryUsed || /[\u0C00-\u0C7F]/.test(queryUsed)) return null;

  type Candidate = { url: string; width: number; height: number; title: string; source: string; license: string };
  let candidates: Candidate[] = [];

  try {
    const ovRes = await fetch(
      `https://api.openverse.org/v1/images/?q=${encodeURIComponent(queryUsed)}&page_size=12&license_type=commercial`,
      { headers: { 'User-Agent': 'NEXORA-AI/1.0' }, signal: AbortSignal.timeout(7_000) },
    );
    if (ovRes.ok) {
      const json = (await ovRes.json().catch(() => ({}))) as {
        results?: Array<{ url?: string; thumbnail?: string; width?: number; height?: number; title?: string; source?: string; license?: string }>;
      };
      for (const item of json.results || []) {
        const u = item.url || item.thumbnail || '';
        if (!u || isBlockedPhotoUrl(u) || /\.(svg|gif|pdf|tif|tiff)(\?|$)/i.test(u)) continue;
        const w = Number(item.width) || 0;
        const h = Number(item.height) || 0;
        if ((w > 0 && w < 400) || (h > 0 && h < 300)) continue;
        candidates.push({
          url: u,
          width: w || 1024,
          height: h || 768,
          title: (item.title || queryUsed).slice(0, 140),
          source: (item.source || 'Openverse').slice(0, 40),
          license: (item.license || 'CC').toUpperCase().slice(0, 20),
        });
      }
    }
  } catch {
    candidates = [];
  }

  if (candidates.length === 0) {
    try {
      const wmRes = await fetch(
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=${encodeURIComponent(queryUsed)}+filetype:bitmap&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1024&format=json`,
        { headers: { 'User-Agent': 'NEXORA-AI/1.0 (free-photo-search)' }, signal: AbortSignal.timeout(6_000) },
      );
      if (wmRes.ok) {
        const json = (await wmRes.json().catch(() => ({}))) as {
          query?: { pages?: Record<string, { title?: string; imageinfo?: Array<{ thumburl?: string; url?: string; width?: number; height?: number; mime?: string }> }> };
        };
        for (const page of Object.values(json.query?.pages || {})) {
          const info = page.imageinfo?.[0];
          if (!info) continue;
          const mime = (info.mime || '').toLowerCase();
          if (!ALLOWED_MIMES.has(mime)) continue;
          const u = info.thumburl || info.url || '';
          if (!u || isBlockedPhotoUrl(u)) continue;
          const w = Number(info.width) || 0;
          const h = Number(info.height) || 0;
          if ((w > 0 && w < 450) || (h > 0 && h < 350)) continue;
          candidates.push({
            url: u,
            width: Math.min(w || 1024, 1024),
            height: h && w ? Math.round((Math.min(w, 1024) / w) * h) : 768,
            title: (page.title || queryUsed).replace(/^File:/i, '').slice(0, 140),
            source: 'Wikimedia Commons',
            license: 'CC',
          });
        }
      }
    } catch {
      candidates = [];
    }
  }

  if (candidates.length === 0) return null;
  const excluded = new Set(params.excludeUrls || []);
  const filtered = candidates.filter((c) => !excluded.has(c.url));
  const pool = filtered.length > 0 ? filtered : candidates;
  pool.sort((a, b) => scoreAspectRatio(b.width, b.height, params.aspectRatio) - scoreAspectRatio(a.width, a.height, params.aspectRatio));

  for (const candidate of pool.slice(0, 4)) {
    try {
      if (isBlockedPhotoUrl(candidate.url)) continue;
      const imgRes = await fetch(candidate.url, {
        headers: { 'User-Agent': 'NEXORA-AI/1.0', Accept: 'image/jpeg,image/png,image/webp' },
        signal: AbortSignal.timeout(7_000),
      });
      if (!imgRes.ok) continue;
      const mimeType = (imgRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_MIMES.has(mimeType)) continue;
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      if (bytes.byteLength > MAX_DISCOVERED_IMAGE_BYTES || !hasValidImageHeaderBytes(bytes)) continue;
      return {
        bytes,
        mimeType,
        width: candidate.width,
        height: candidate.height,
        title: candidate.title,
        source: candidate.source,
        license: candidate.license,
        queryUsed,
        photoUrl: candidate.url,
      };
    } catch {
      continue;
    }
  }
  return null;
}

export async function generatePollinationsImageDeno(params: {
  rawPrompt: string;
  style: string;
  aspectRatio: string;
  timeoutMs: number;
}): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  translatedPrompt: string;
}> {
  const translation = await translatePromptWithGeminiStreamDeno(params.rawPrompt, 'image_prompt');
  if (!translation.translated && /[\u0C00-\u0C7F]/.test(params.rawPrompt)) {
    throw Object.assign(
      new Error('Could not translate the Telugu prompt accurately right now. Please retry shortly.'),
      { status: 502 },
    );
  }
  const styleTag = SHORT_STYLE_TAGS[params.style] || SHORT_STYLE_TAGS.photorealistic;
  const combinedPrompt = `${translation.text}, ${styleTag}`.slice(0, 380);
  const dims = getPollinationsDimensions(params.aspectRatio);
  const seed = Math.floor(Math.random() * 1_000_000_000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(combinedPrompt)}?width=${dims.width}&height=${dims.height}&nologo=true&seed=${seed}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'image/jpeg,image/png,image/webp' },
    signal: AbortSignal.timeout(Math.min(params.timeoutMs, 35_000)),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`Free image service returned HTTP ${res.status}.`), { status: res.status });
  }
  const mimeType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!mimeType.startsWith('image/')) {
    throw Object.assign(new Error('Free image service returned non-image output.'), { status: 502 });
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!hasValidImageHeaderBytes(bytes)) {
    throw Object.assign(new Error('Free image service returned invalid image bytes.'), { status: 502 });
  }
  return {
    bytes,
    mimeType,
    width: dims.width,
    height: dims.height,
    translatedPrompt: translation.text,
  };
}

export function classifyUpstreamFailure(status: number, message: string): {
  usageStatus: 'quota_exhausted' | 'rate_limit' | 'auth_error' | 'model_unavailable' | 'timeout' | 'failed';
  retryable: boolean;
  needsPaidKey: boolean;
  publicMessage: string;
} {
  if (
    status === 402 ||
    /limit:\s*0|free tier.*quota|insufficient_quota|payment required|pre-?paid credits|monthly .*credits|add a card|credits/i.test(message)
  ) {
    return {
      usageStatus: 'quota_exhausted',
      retryable: false,
      needsPaidKey: true,
      publicMessage: 'Available free quota is exhausted for this provider account.',
    };
  }
  if (status === 429 || /rate[\s_-]?limit|too many requests|RESOURCE_EXHAUSTED/i.test(message)) {
    return {
      usageStatus: 'rate_limit',
      retryable: false,
      needsPaidKey: false,
      publicMessage: 'Provider quota or rate limit reached (429).',
    };
  }
  if (status === 401 || status === 403 || /API_KEY_INVALID|invalid.*token|unauthorized/i.test(message)) {
    return {
      usageStatus: 'auth_error',
      retryable: false,
      needsPaidKey: false,
      publicMessage: 'Configured provider API key was rejected (401/403).',
    };
  }
  if (
    status === 404 ||
    status === 410 ||
    /not found|model.*unavailable|does not exist|deprecated|no longer supported|model.*not.*supported/i.test(message)
  ) {
    return {
      usageStatus: 'model_unavailable',
      retryable: false,
      needsPaidKey: false,
      publicMessage: 'Selected image model is unavailable for this account.',
    };
  }
  if (status === 504 || /timed?\s*out|abort/i.test(message)) {
    return {
      usageStatus: 'timeout',
      retryable: true,
      needsPaidKey: false,
      publicMessage: 'Provider request timed out.',
    };
  }
  const transient = status === 500 || status === 502 || status === 503;
  return {
    usageStatus: 'failed',
    retryable: transient,
    needsPaidKey: false,
    publicMessage: scrubErrorMessage(message),
  };
}

export function extFromMime(mimeType: string): 'png' | 'jpg' | 'webp' {
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  return 'png';
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
