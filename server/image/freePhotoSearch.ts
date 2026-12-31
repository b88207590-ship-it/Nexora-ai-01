import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI } from '@google/genai';
import type { ImageAspectRatio } from './types.ts';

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
  /\b(logo|brand\s*mark|emblem|monogram|app\s*icon|vector\s*icon|anime|manga|ghibli|chibi|3d|pixar|blender|cgi|cartoon|comic|sketch|watercolor|oil\s*painting|cyberpunk|futuristic|sci-?fi|fantasy|dragon|unicorn|mermaid|superhero|astronaut\s+riding|alien|monster|robot\s+city|magic|magical|illustration|drawing|digital\s*art|concept\s*art|poster|flyer|banner|thumbnail|sticker)\b/i,
  /(లోగో|యానిమే|కార్టూన్|డ్రాయింగ్|స్కెచ్|పోస్టర్|గీయి|గీయు|గీసి|3డి|3D|ఫాంటసీ|డ్రాగన్|సూపర్\s*హీరో)/,
];

let cachedTranslatorClient: GoogleGenAI | null = null;
let cachedTranslatorKey = '';
const translationCache = new Map<string, string>();
const MAX_TRANSLATION_CACHE = 64;

function getTranslatorClient(): GoogleGenAI | null {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) return null;
  if (!cachedTranslatorClient || cachedTranslatorKey !== key) {
    cachedTranslatorKey = key;
    cachedTranslatorClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        timeout: 12_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedTranslatorClient;
}

export function isBlockedPhotoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      return true;
    }
    return BLOCKED_PHOTO_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  } catch {
    return true;
  }
}

export function isPrivateIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return a >= 224;
  }
  if (net.isIPv6(ip)) {
    const n = ip.toLowerCase();
    if (n === '::1' || n === '::') return true;
    if (n.startsWith('fe80:') || n.startsWith('fc') || n.startsWith('fd')) return true;
    if (n.startsWith('::ffff:')) return isPrivateIpAddress(n.slice(7));
    return false;
  }
  return true;
}

async function assertSafePhotoDownloadUrl(rawUrl: string): Promise<URL> {
  if (isBlockedPhotoUrl(rawUrl)) {
    throw new Error('Photo source host is not permitted.');
  }
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host) && isPrivateIpAddress(host)) {
    throw new Error('Private photo host is not permitted.');
  }
  const resolved = await dns.lookup(host, { all: true });
  for (const addr of resolved) {
    if (isPrivateIpAddress(addr.address)) {
      throw new Error('Photo host resolved to a restricted network.');
    }
  }
  return parsed;
}

export function hasValidImageHeader(buf: Buffer): boolean {
  if (buf.byteLength < 1024) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // JPEG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true; // PNG
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true; // WebP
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
  if (params.mode && params.mode !== 'generate') return false;
  const style = (params.style || 'photorealistic').toLowerCase();
  if (
    style === 'anime' ||
    style === '3d' ||
    style === 'logo' ||
    style === 'illustration' ||
    style === 'watercolor' ||
    style === 'poster'
  ) {
    return false;
  }
  const text = params.rawPrompt.trim();
  if (!text) return false;
  if (AI_ART_ONLY_PATTERNS.some((re) => re.test(text))) return false;
  return true;
}

/**
 * Translates non-English prompts (like Telugu) into accurate English via streaming
 * Interactions API with minimal thinking (~650ms). Never silently passes raw Telugu
 * to English-only image generators.
 */
export async function translatePromptWithGeminiStream(
  rawPrompt: string,
  purpose: 'search' | 'image_prompt',
  signal?: AbortSignal,
): Promise<{ text: string; translated: boolean }> {
  const cleaned = rawPrompt.trim().slice(0, 320);
  if (!cleaned) return { text: '', translated: false };

  const hasNonAscii = /[^\x00-\x7F]/.test(cleaned);
  if (!hasNonAscii && purpose === 'image_prompt') {
    return { text: cleaned, translated: true };
  }

  const cacheKey = `${purpose}:${cleaned.toLowerCase()}`;
  const cached = translationCache.get(cacheKey);
  if (cached) {
    return { text: cached, translated: true };
  }

  const client = getTranslatorClient();
  if (!client) {
    return { text: cleaned, translated: !hasNonAscii };
  }

  const instruction =
    purpose === 'search'
      ? `Convert this photo request into ONLY 2 to 4 concise English search keywords describing the exact main subject and scene (remove filler words like photo/create/give me/draw/beautiful please). No quotes, no punctuation:\n\n${cleaned}`
      : `Translate this image request literally into ONE short English image prompt (max 18 words). Note: in Telugu, "బొమ్మ" means picture/image (not a toy). Preserve the exact subject requested. Reply with ONLY the English prompt, no quotes:\n\n${cleaned}`;

  const runAttempt = async (): Promise<string> => {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), 12_000);
    const onCallerAbort = () => timeoutController.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        return '';
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    try {
      const stream = await client.interactions.create(
        {
          model: 'gemini-helium',
          input: instruction,
          generation_config: { thinking_level: 'minimal' } as never,
          stream: true,
          store: false,
        },
        { timeout: 12_000, maxRetries: 0, signal: timeoutController.signal } as never,
      );

      let out = '';
      for await (const event of stream) {
        if (timeoutController.signal.aborted) break;
        const ev = event as {
          event_type?: string;
          delta?: { type?: string; text?: string };
        };
        if (ev.event_type === 'step.delta' && ev.delta?.type === 'text' && ev.delta.text) {
          out += ev.delta.text;
        }
      }
      return out
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, purpose === 'search' ? 60 : 280);
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal?.aborted) break;
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (signal?.aborted) break;
    }
    const normalized = await runAttempt();
    if (normalized.length >= 2 && !/[\u0C00-\u0C7F]/.test(normalized)) {
      if (translationCache.size >= MAX_TRANSLATION_CACHE) {
        const oldest = translationCache.keys().next().value;
        if (oldest) translationCache.delete(oldest);
      }
      translationCache.set(cacheKey, normalized);
      return { text: normalized, translated: true };
    }
  }

  return { text: cleaned, translated: !hasNonAscii };
}

export interface FreePhotoResult {
  data: string; // base64
  mimeType: string;
  width: number;
  height: number;
  title: string;
  source: string;
  license: string;
  queryUsed: string;
  photoUrl: string;
}

interface CandidatePhoto {
  url: string;
  width: number;
  height: number;
  title: string;
  source: string;
  license: string;
}

function scoreAspectRatio(w: number, h: number, preferred: ImageAspectRatio): number {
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

async function fetchOpenverseCandidates(query: string, signal?: AbortSignal): Promise<CandidatePhoto[]> {
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=12&license_type=commercial`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'NEXORA-AI/1.0' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7_000)]) : AbortSignal.timeout(7_000),
  });
  if (!res.ok) return [];
  const json = (await res.json().catch(() => ({}))) as {
    results?: Array<{
      url?: string;
      thumbnail?: string;
      width?: number;
      height?: number;
      title?: string;
      source?: string;
      license?: string;
      filetype?: string;
    }>;
  };
  const out: CandidatePhoto[] = [];
  for (const item of json.results || []) {
    const candidateUrl = item.url || item.thumbnail || '';
    if (!candidateUrl || isBlockedPhotoUrl(candidateUrl)) continue;
    if (/\.(svg|gif|pdf|tif|tiff)(\?|$)/i.test(candidateUrl)) continue;
    const w = Number(item.width) || 0;
    const h = Number(item.height) || 0;
    if ((w > 0 && w < 400) || (h > 0 && h < 300)) continue;
    out.push({
      url: candidateUrl,
      width: w || 1024,
      height: h || 768,
      title: (item.title || query).slice(0, 140),
      source: (item.source || 'Openverse').slice(0, 40),
      license: (item.license || 'CC').toUpperCase().slice(0, 20),
    });
  }
  return out;
}

async function fetchWikimediaCandidates(query: string, signal?: AbortSignal): Promise<CandidatePhoto[]> {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=${encodeURIComponent(query)}+filetype:bitmap&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1024&format=json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'NEXORA-AI/1.0 (free-photo-search)' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(6_000)]) : AbortSignal.timeout(6_000),
  });
  if (!res.ok) return [];
  const json = (await res.json().catch(() => ({}))) as {
    query?: {
      pages?: Record<
        string,
        {
          title?: string;
          imageinfo?: Array<{
            thumburl?: string;
            url?: string;
            width?: number;
            height?: number;
            mime?: string;
          }>;
        }
      >;
    };
  };
  const out: CandidatePhoto[] = [];
  for (const page of Object.values(json.query?.pages || {})) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const mime = (info.mime || '').toLowerCase();
    if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') continue;
    const candidateUrl = info.thumburl || info.url || '';
    if (!candidateUrl || isBlockedPhotoUrl(candidateUrl)) continue;
    const w = Number(info.width) || 0;
    const h = Number(info.height) || 0;
    if ((w > 0 && w < 450) || (h > 0 && h < 350)) continue;
    out.push({
      url: candidateUrl,
      width: Math.min(w || 1024, 1024),
      height: h && w ? Math.round((Math.min(w, 1024) / w) * h) : 768,
      title: (page.title || query).replace(/^File:/i, '').slice(0, 140),
      source: 'Wikimedia Commons',
      license: 'CC',
    });
  }
  return out;
}

export async function searchFreeWatermarkFreePhoto(params: {
  query: string;
  aspectRatio: ImageAspectRatio;
  excludeUrls?: string[];
  signal?: AbortSignal;
  skipAiRewrite?: boolean;
}): Promise<FreePhotoResult | null> {
  const isAscii = !/[^\x00-\x7F]/.test(params.query);
  const rawUsed =
    params.skipAiRewrite && isAscii
      ? params.query
      : (await translatePromptWithGeminiStream(params.query, 'search', params.signal)).text;
  let queryUsed = rawUsed
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!queryUsed || /[\u0C00-\u0C7F]/.test(queryUsed)) {
    return null;
  }

  const attemptSearch = async (q: string): Promise<CandidatePhoto[]> => {
    let found: CandidatePhoto[] = [];
    try {
      found = await fetchOpenverseCandidates(q, params.signal);
    } catch {
      found = [];
    }
    if (found.length === 0) {
      try {
        found = await fetchWikimediaCandidates(q, params.signal);
      } catch {
        found = [];
      }
    }
    return found;
  };

  let candidates = await attemptSearch(queryUsed);
  if (candidates.length === 0) {
    const words = queryUsed.split(' ').filter(Boolean);
    if (words.length > 2) {
      const shorter = words.slice(0, 2).join(' ');
      candidates = await attemptSearch(shorter);
      if (candidates.length > 0) queryUsed = shorter;
    }
  }
  if (candidates.length === 0) return null;

  const excluded = new Set(params.excludeUrls || []);
  const filtered = candidates.filter((c) => !excluded.has(c.url));
  const pool = filtered.length > 0 ? filtered : candidates;

  pool.sort((a, b) => scoreAspectRatio(b.width, b.height, params.aspectRatio) - scoreAspectRatio(a.width, a.height, params.aspectRatio));

  // Try top 4 candidates until one downloads cleanly with valid image bytes (max 6 MB)
  for (const candidate of pool.slice(0, 4)) {
    try {
      const safeUrl = await assertSafePhotoDownloadUrl(candidate.url);
      const imgRes = await fetch(safeUrl.toString(), {
        headers: {
          'User-Agent': 'NEXORA-AI/1.0',
          Accept: 'image/jpeg,image/png,image/webp',
        },
        signal: params.signal
          ? AbortSignal.any([params.signal, AbortSignal.timeout(7_000)])
          : AbortSignal.timeout(7_000),
      });
      if (!imgRes.ok) continue;
      const mimeType = (imgRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!mimeType.startsWith('image/')) continue;
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.byteLength > 6 * 1024 * 1024 || !hasValidImageHeader(buf)) continue;
      return {
        data: buf.toString('base64'),
        mimeType,
        width: candidate.width,
        height: candidate.height,
        title: candidate.title,
        source: candidate.source,
        license: candidate.license,
        queryUsed,
        photoUrl: safeUrl.toString(),
      };
    } catch {
      continue;
    }
  }

  return null;
}

export interface ReferenceVisualItem {
  url: string;
  title: string;
  source: string;
  license: string;
  notice: string;
  width: number;
  height: number;
}

/**
 * Retrieves up to `limit` real, HTTPS, watermark-free reference photographs
 * from Openverse / Wikimedia Commons for educational or technical chat answers.
 * Never invents URLs and fails silently to `[]` if unreachable.
 */
const TELUGU_VISUAL_GLOSSARY: Array<[RegExp, string]> = [
  [/చార్మినార్/g, 'Charminar Hyderabad'],
  [/హైదరాబాద్/g, 'Hyderabad India'],
  [/తిరుపతి/g, 'Tirupati temple'],
  [/అరకు/g, 'Araku Valley'],
  [/గోల్కొండ/g, 'Golconda Fort'],
  [/తాజ్\s*మహల్/g, 'Taj Mahal'],
  [/పిరమిడ్/g, 'Egyptian pyramid'],
  [/సూర్యమండలం/g, 'Solar system planets'],
  [/గ్రహం/g, 'planet space'],
  [/బ్లాక్\s*హోల్/g, 'black hole astronomy'],
  [/గుండె/g, 'human heart anatomy'],
  [/మెదడు/g, 'human brain anatomy'],
  [/ఊపిరితిత్తులు/g, 'human lungs anatomy'],
  [/బిర్యానీ/g, 'Hyderabadi biryani'],
  [/దోశ/g, 'masala dosa'],
  [/ఇడ్లీ/g, 'idli south indian food'],
  [/జలపాతం/g, 'waterfall nature'],
  [/పర్వతం/g, 'mountain peak'],
  [/అగ్నిపర్వతం/g, 'volcano eruption'],
  [/రాకెట్/g, 'space rocket launch'],
  [/విమానం/g, 'commercial airplane'],
  [/రైలు/g, 'train railway'],
  [/పులి/g, 'tiger wildlife'],
  [/సింహం/g, 'lion wildlife'],
  [/ఏనుగు/g, 'elephant wildlife'],
  [/సముద్రం/g, 'ocean sea waves'],
  [/నది/g, 'river landscape'],
  [/దేవాలయం/g, 'Indian temple architecture'],
  [/కోట/g, 'historic fort'],
  [/యోగా/g, 'yoga pose'],
  [/సౌరశక్తి/g, 'solar panel energy'],
];

function extractFallbackAsciiQuery(rawQuery: string): string {
  for (const [pattern, english] of TELUGU_VISUAL_GLOSSARY) {
    if (pattern.test(rawQuery)) return english;
  }
  const asciiOnly = rawQuery
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return asciiOnly.length >= 3 ? asciiOnly.slice(0, 60) : '';
}

export async function searchReferenceVisualGallery(params: {
  query: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<ReferenceVisualItem[]> {
  const maxItems = Math.max(1, Math.min(3, params.limit ?? 3));
  const rawQuery = params.query.trim().slice(0, 80);
  if (!rawQuery) return [];

  let queryUsed = rawQuery;
  if (/[^\x00-\x7F]/.test(rawQuery)) {
    const fallbackAscii = extractFallbackAsciiQuery(rawQuery);
    const translated = await translatePromptWithGeminiStream(rawQuery, 'search', params.signal).catch(
      () => ({ text: '' }),
    );
    const translatedClean = translated.text.trim().slice(0, 60);
    if (translatedClean && !/[\u0C00-\u0C7F]/.test(translatedClean)) {
      queryUsed = translatedClean;
    } else if (fallbackAscii) {
      queryUsed = fallbackAscii;
    } else {
      return [];
    }
  }

  const sanitized = queryUsed
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!sanitized) return [];

  let candidates: CandidatePhoto[] = [];
  try {
    candidates = await fetchWikimediaCandidates(sanitized, params.signal);
  } catch {
    candidates = [];
  }
  if (candidates.length < maxItems) {
    try {
      const more = await fetchOpenverseCandidates(sanitized, params.signal);
      candidates = [...candidates, ...more];
    } catch {
      // Keep Wikimedia results if Openverse times out
    }
  }

  const seenUrls = new Set<string>();
  const out: ReferenceVisualItem[] = [];
  for (const c of candidates) {
    if (out.length >= maxItems) break;
    if (!c.url || seenUrls.has(c.url) || isBlockedPhotoUrl(c.url)) continue;
    // Skip obviously messy/generic filenames
    const cleanTitle = c.title
      .replace(/\.(jpg|jpeg|png|webp)$/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 110);
    if (!cleanTitle) continue;
    seenUrls.add(c.url);
    out.push({
      url: c.url,
      title: cleanTitle,
      source: c.source,
      license: c.license,
      notice: `Reference photograph from ${c.source}${c.license ? ` (${c.license})` : ''}`,
      width: c.width,
      height: c.height,
    });
  }

  return out;
}

