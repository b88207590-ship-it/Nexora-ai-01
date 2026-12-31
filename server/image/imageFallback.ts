import type { ImageErrorKind, ImageMode } from './types.ts';

const FALLBACK_ELIGIBLE_ERRORS = new Set<ImageErrorKind>([
  'rate_limit',
  'quota_zero',
  'quota_exhausted',
  'upstream_error',
  'timeout',
  'unconfigured',
  'model_unavailable',
  'auth_error',
]);

const LEADING_REQUEST_PHRASES = [
  /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:create|generate|make|draw|paint|design|render|sketch|illustrate|produce|give\s+me|show\s+me|build)\s+(?:a|an|the|me\s+a|me\s+an)?\s*/i,
  /^(?:an?\s+)?(?:image|picture|photo|photograph|poster|illustration|artwork|graphic|banner|wallpaper|flyer|card|logo|icon|drawing|painting|render)\s+(?:of|showing|depicting|about|featuring|for)\s+/i,
];

const STYLE_AND_FILLER_WORDS = new Set([
  'minimalist',
  'minimal',
  'modern',
  'vintage',
  'retro',
  'aesthetic',
  'abstract',
  'geometric',
  'editorial',
  'bold',
  'vibrant',
  'pastel',
  'muted',
  'dark',
  'light',
  'bright',
  'soft',
  'sharp',
  'clean',
  'cinematic',
  'photorealistic',
  'realistic',
  'hyperrealistic',
  'ultra',
  'hd',
  '4k',
  '8k',
  'high',
  'resolution',
  'detailed',
  'intricate',
  'poster',
  'flyer',
  'banner',
  'wallpaper',
  'thumbnail',
  'sticker',
  'logo',
  'icon',
  'emblem',
  'monogram',
  'badge',
  'illustration',
  'drawing',
  'sketch',
  'painting',
  'artwork',
  'vector',
  'watercolor',
  'oil',
  'digital',
  'art',
  'render',
  'rendered',
  'blender',
  'cgi',
  '3d',
  '2d',
  'anime',
  'manga',
  'cartoon',
  'comic',
  'concept',
  'graphic',
  'design',
  'template',
  'mockup',
  'layout',
  'style',
  'burgundy',
  'maroon',
  'crimson',
  'cream',
  'beige',
  'ivory',
  'palette',
  'gradient',
  'neon',
  'monochrome',
  'grayscale',
  'duotone',
  'glowing',
  'dramatic',
  'moody',
  'warm',
  'cool',
  'matte',
  'glossy',
  'flat',
  'isometric',
  'create',
  'generate',
  'make',
  'draw',
  'image',
  'picture',
  'photo',
  'photograph',
  'with',
  'and',
  'the',
  'for',
  'from',
  'into',
  'using',
  'over',
  'under',
  'style',
  'look',
  'vibe',
  'theme',
  'background',
  'backdrop',
  'showing',
  'depicting',
  'featuring',
  'about',
]);

export function shouldFallbackToReferencePhoto(params: {
  errorKind: ImageErrorKind | string;
  mode: ImageMode | string;
  hasReferenceImage: boolean;
  forceAi?: boolean;
}): boolean {
  if (params.hasReferenceImage) return false;
  if (params.forceAi) return false;
  if (params.mode !== 'generate' && params.mode !== 'variation') return false;
  return FALLBACK_ELIGIBLE_ERRORS.has(params.errorKind as ImageErrorKind);
}

/**
 * Extracts clean, concrete subject keywords from an image-generation prompt
 * so Openverse / Wikimedia Commons return genuine matching photographs instead
 * of failing on art-direction filler words ("minimalist", "burgundy", "poster").
 */
export function buildFallbackPhotoQuery(rawPrompt: string): string {
  const original = rawPrompt.trim().slice(0, 240);
  if (!original) return '';

  // Non-ASCII prompts (Telugu/Hindi/etc.) are returned intact so search translation handles them
  if (/[^\x00-\x7F]/.test(original)) {
    return original.slice(0, 120);
  }

  let working = original;
  for (const pattern of LEADING_REQUEST_PHRASES) {
    working = working.replace(pattern, '');
  }
  working = working
    .replace(/\bin\s+(?:a|an|the)?\s*[\w\s-]{1,24}\s+style\b/gi, ' ')
    .replace(/\b(?:aspect\s+ratio|\d{1,2}:\d{1,2}|no\s+text|without\s+text)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = working.split(' ').filter(Boolean);
  const meaningful = words.filter((w) => {
    const lower = w.toLowerCase();
    return lower.length >= 3 && !STYLE_AND_FILLER_WORDS.has(lower);
  });

  const chosen = (meaningful.length > 0 ? meaningful : words.filter((w) => w.length >= 3)).slice(0, 4);
  return chosen.join(' ').trim().slice(0, 60);
}

export function formatFallbackNotice(params: {
  errorKind: ImageErrorKind | string;
  source?: string | null;
  license?: string | null;
}): string {
  const reason =
    params.errorKind === 'rate_limit'
      ? 'AI image generation is temporarily busy'
      : params.errorKind === 'quota_zero' || params.errorKind === 'quota_exhausted'
        ? 'AI image generation limit has been reached'
        : params.errorKind === 'unconfigured'
          ? 'AI image generation is unavailable right now'
          : 'AI image generation is temporarily unavailable';

  const attribution = params.source
    ? `${params.source}${params.license ? ` (${params.license})` : ''}`
    : 'public archive';

  return `${reason} — showing a real reference photo from ${attribution} instead.`;
}

export function buildRetryHintSeconds(errorKind: ImageErrorKind | string): number | null {
  if (errorKind === 'rate_limit') return 30;
  if (errorKind === 'timeout' || errorKind === 'upstream_error') return 15;
  return null;
}
