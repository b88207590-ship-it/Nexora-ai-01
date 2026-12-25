import type {
  ClassifiedImageError,
  ImageAspectRatio,
  ImageMode,
  ImageModelSpec,
  ImageProviderId,
  ImageQualityId,
  ImageStyleId,
} from './types.ts';

export const ALLOWED_IMAGE_ASPECT_RATIOS = new Set<ImageAspectRatio>([
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
]);

export const ALLOWED_IMAGE_STYLES = new Set<ImageStyleId>([
  'photorealistic',
  'cinematic',
  '3d',
  'anime',
  'portrait',
  'product',
  'logo',
  'illustration',
  'watercolor',
  'poster',
]);

export const ALLOWED_IMAGE_QUALITIES = new Set<ImageQualityId>(['standard', 'hd', 'ultra']);

export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export const DEFAULT_IMAGE_MODELS: Record<ImageProviderId, ImageModelSpec[]> = {
  gemini: [
    {
      id: 'gemini-3.1-flash-lite-image',
      label: 'Standard Fast',
      tier: 'standard',
      requiresPaidKey: true,
      estimatedCostUsd: 0.02,
      supportsEdit: true,
      maxSizeLabel: '1K',
    },
    {
      id: 'gemini-nano-banana-3',
      label: 'High Detail (2K / 4K)',
      tier: 'hd',
      requiresPaidKey: true,
      estimatedCostUsd: 0.05,
      supportsEdit: true,
      maxSizeLabel: '4K',
    },
    {
      id: 'gemini-3-pro-image',
      label: 'Pro Studio',
      tier: 'pro',
      requiresPaidKey: true,
      estimatedCostUsd: 0.08,
      supportsEdit: true,
      maxSizeLabel: '4K',
    },
  ],
  huggingface: [
    {
      id: 'black-forest-labs/FLUX.1-schnell',
      label: 'FLUX Schnell (Fast)',
      tier: 'standard',
      requiresPaidKey: false,
      estimatedCostUsd: 0,
      supportsEdit: false,
      supportsBgRemoval: false,
      maxSizeLabel: '1K',
    },
    {
      id: 'black-forest-labs/FLUX.1-dev',
      label: 'FLUX Dev (Balanced)',
      tier: 'hd',
      requiresPaidKey: false,
      estimatedCostUsd: 0,
      supportsEdit: false,
      supportsBgRemoval: false,
      maxSizeLabel: '1K',
    },
    {
      id: 'stabilityai/stable-diffusion-xl-base-1.0',
      label: 'SDXL Base',
      tier: 'standard',
      requiresPaidKey: false,
      estimatedCostUsd: 0,
      supportsEdit: false,
      supportsBgRemoval: false,
      maxSizeLabel: '1K',
    },
    {
      id: 'briaai/RMBG-1.4',
      label: 'Background Removal',
      tier: 'standard',
      requiresPaidKey: false,
      estimatedCostUsd: 0,
      supportsEdit: true,
      supportsBgRemoval: true,
      maxSizeLabel: '1K',
    },
  ],
  pollinations: [
    {
      id: 'default-free',
      label: 'Free Standard (No Key)',
      tier: 'standard',
      requiresPaidKey: false,
      estimatedCostUsd: 0,
      supportsEdit: false,
      supportsBgRemoval: false,
      maxSizeLabel: '1K',
    },
  ],
  openai: [
    {
      id: 'gpt-image-1',
      label: 'Studio Image',
      tier: 'hd',
      requiresPaidKey: true,
      estimatedCostUsd: 0.04,
      supportsEdit: true,
      maxSizeLabel: '2K',
    },
    {
      id: 'dall-e-3',
      label: 'Classic Wide',
      tier: 'standard',
      requiresPaidKey: true,
      estimatedCostUsd: 0.04,
      supportsEdit: false,
      maxSizeLabel: '1K',
    },
  ],
  compatible: [
    {
      id: 'default-image',
      label: 'Configured Compatible Model',
      tier: 'standard',
      requiresPaidKey: false,
      estimatedCostUsd: 0.02,
      supportsEdit: false,
      maxSizeLabel: '1K',
    },
  ],
};

const BASE_DIMENSIONS: Record<ImageAspectRatio, { w: number; h: number }> = {
  '1:1': { w: 1024, h: 1024 },
  '16:9': { w: 1344, h: 768 },
  '9:16': { w: 768, h: 1344 },
  '4:3': { w: 1184, h: 864 },
  '3:4': { w: 864, h: 1184 },
};

export function getImageDimensions(
  aspectRatio: ImageAspectRatio,
  quality: ImageQualityId,
): { width: number; height: number; imageSize: '1K' | '2K' | '4K' } {
  const base = BASE_DIMENSIONS[aspectRatio] || BASE_DIMENSIONS['1:1'];
  if (quality === 'ultra') {
    return { width: base.w * 4, height: base.h * 4, imageSize: '4K' };
  }
  if (quality === 'hd') {
    return { width: base.w * 2, height: base.h * 2, imageSize: '2K' };
  }
  return { width: base.w, height: base.h, imageSize: '1K' };
}

export function getOpenAiSize(aspectRatio: ImageAspectRatio): '1024x1024' | '1536x1024' | '1024x1536' {
  if (aspectRatio === '16:9' || aspectRatio === '4:3') return '1536x1024';
  if (aspectRatio === '9:16' || aspectRatio === '3:4') return '1024x1536';
  return '1024x1024';
}

export function getPollinationsDimensions(aspectRatio: ImageAspectRatio): { width: number; height: number } {
  if (aspectRatio === '16:9') return { width: 768, height: 432 };
  if (aspectRatio === '9:16') return { width: 432, height: 768 };
  if (aspectRatio === '4:3') return { width: 768, height: 576 };
  if (aspectRatio === '3:4') return { width: 576, height: 768 };
  return { width: 768, height: 768 };
}

const STYLE_DIRECTIONS: Record<ImageStyleId, string> = {
  photorealistic:
    'Ultra-detailed realistic photograph, authentic natural lighting, accurate shadows, rich true-to-life textures, professional full-frame camera depth of field, sharp focus.',
  cinematic:
    'Cinematic film still, atmospheric lighting, subtle anamorphic depth of field, refined color grading, dramatic composition, high dynamic range.',
  '3d':
    'Studio-grade 3D art render, physically based materials, global illumination, soft realistic shadows, crisp surface finishes, balanced composition.',
  anime:
    'High-craft anime artwork, expressive clean linework, rich layered cel shading, luminous atmospheric lighting, cohesive vibrant color palette.',
  portrait:
    'Editorial studio portrait photography, flattering soft key lighting, natural skin textures, authentic catchlights, crisp facial focus, pleasing background bokeh.',
  product:
    'Commercial luxury product photography, pristine studio backdrop, controlled specular highlights, crisp material reflections, balanced minimal composition.',
  logo:
    'Clean iconic professional logo design, balanced geometric silhouette, sharp vector-like edges, high contrast, legible minimal brand mark on clean solid background.',
  illustration:
    'Refined digital illustration, cohesive artistic palette, expressive lighting, clean shapes, polished storytelling composition.',
  watercolor:
    'Fine-art watercolor painting, delicate translucent washes, organic cotton paper texture, natural pigment flow, harmonious tones.',
  poster:
    'Striking editorial poster composition, strong visual focal hierarchy, balanced atmospheric lighting, crisp print-ready aesthetic.',
};

export function buildStyledImagePrompt(params: {
  prompt: string;
  style: ImageStyleId;
  mode: ImageMode;
  quality: ImageQualityId;
  variationIndex?: number;
  totalVariations?: number;
}): string {
  const cleaned = params.prompt.trim().slice(0, 3500);
  const styleGuide = STYLE_DIRECTIONS[params.style] || STYLE_DIRECTIONS.photorealistic;
  const qualityHint =
    params.quality === 'ultra'
      ? 'Exceptional micro-detail and crisp studio clarity.'
      : params.quality === 'hd'
        ? 'High-definition clarity and refined texture fidelity.'
        : '';
  const variationHint =
    params.totalVariations && params.totalVariations > 1 && typeof params.variationIndex === 'number'
      ? `Variation ${params.variationIndex + 1} of ${params.totalVariations}: offer a distinct framing, lighting angle, or subtle artistic interpretation.`
      : '';

  if (params.mode === 'enhance') {
    return [
      cleaned || 'Enhance this image.',
      'Upscale clarity, sharpen natural textures, balance dynamic range and lighting, remove noise and compression artifacts, while faithfully preserving the original subject, identity, and composition.',
      `Style guide: ${styleGuide}`,
      qualityHint,
    ]
      .filter(Boolean)
      .join(' ');
  }

  if (params.mode === 'edit') {
    return [
      cleaned,
      'Preserve the subject identity, natural proportions, and coherent lighting unless explicitly instructed to change them.',
      `Style guide: ${styleGuide}`,
      qualityHint,
      variationHint,
    ]
      .filter(Boolean)
      .join(' ');
  }

  return [
    cleaned,
    `Style direction: ${styleGuide}`,
    qualityHint,
    variationHint,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function isTeluguText(text: string): boolean {
  return /[\u0C00-\u0C7F]/.test(text);
}

/**
 * Validates that a configured or requested image model ID is a safe model identifier
 * and NEVER an API key accidentally pasted into a model env variable.
 */
export function sanitizeImageModelId(raw: unknown, provider: ImageProviderId): string {
  const fallback =
    DEFAULT_IMAGE_MODELS[provider]?.[0]?.id ||
    (provider === 'gemini'
      ? 'gemini-3.1-flash-lite-image'
      : provider === 'huggingface'
        ? 'black-forest-labs/FLUX.1-schnell'
        : provider === 'pollinations'
          ? 'default-free'
          : provider === 'openai'
            ? 'gpt-image-1'
            : 'default-image');
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length < 2 || trimmed.length > 80) return fallback;
  if (/^(sk-|AIza|AQ\.|hf_|sb_|ghp_|xai-|Bearer\s)/i.test(trimmed)) return fallback;
  if (!/^[a-zA-Z0-9._:/-]+$/.test(trimmed)) return fallback;
  return trimmed;
}

export function scrubImageErrorMessage(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? '');
  if (!text) return 'NEXORA AI could not generate the image right now.';
  return text
    .replace(/AIza[0-9A-Za-z\-_]+/g, '[redacted]')
    .replace(/AQ\.[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/hf_[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/sk-(?:ant-|proj-|live-|test-)?[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/sb_[a-z]+_[0-9A-Za-z\-_]+/g, '[redacted]')
    .replace(/\bhttps?:\/\/[^\s)]+/gi, '')
    .replace(/\b(?:huggingface\.co|openai\.com|googleapis\.com|anthropic\.com|fal\.ai|replicate\.com|wavespeed\.ai|pollinations\.ai)[^\s)]*/gi, '')
    .replace(/\b(gemini|google\s*ai|openai|dall-?e|chatgpt|hugging\s*face|anthropic|claude|vertex|pollinations)\b/gi, 'NEXORA AI')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

/**
 * Classifies upstream image API errors so zero-quota and auth failures fail fast
 * without wasting time or retrying indefinitely.
 */
export function classifyImageError(raw: unknown, explicitStatus?: number): ClassifiedImageError {
  const msg = raw instanceof Error ? raw.message : String(raw ?? '');
  const statusFromErr =
    explicitStatus ??
    (typeof (raw as { status?: unknown })?.status === 'number'
      ? (raw as { status: number }).status
      : undefined);

  if (
    (raw instanceof Error && raw.name === 'AbortError') ||
    /\b(aborted|timed?\s*out|ETIMEDOUT|timeout)\b/i.test(msg)
  ) {
    return {
      kind: 'timeout',
      httpStatus: 504,
      retryable: true,
      needsPaidKey: false,
      message: 'Image generation timed out. Please try again with a simpler prompt or lower resolution.',
    };
  }

  if (/limit:\s*0|free tier.*quota|quota.*0\s*requests|zero quota/i.test(msg)) {
    return {
      kind: 'quota_zero',
      httpStatus: 429,
      retryable: false,
      needsPaidKey: true,
      message:
        'Image generation requires a billing-enabled API key in Settings > Secrets (the current free-tier key has 0 image quota).',
    };
  }

  if (
    statusFromErr === 402 ||
    /insufficient_quota|billing.*hard limit|billing_not_active|payment required|pre-?paid credits|monthly .*credits|add a card|purchase .*credits|out of credits/i.test(msg)
  ) {
    return {
      kind: 'quota_exhausted',
      httpStatus: 402,
      retryable: false,
      needsPaidKey: true,
      message:
        'Image generation credits are exhausted for this provider account. Please add credits to your provider billing account or attach a billing-enabled key in Settings > Secrets.',
    };
  }

  if (statusFromErr === 401 || statusFromErr === 403 || /API_KEY_INVALID|PERMISSION_DENIED|invalid_api_key/i.test(msg)) {
    return {
      kind: 'auth_error',
      httpStatus: statusFromErr === 403 ? 403 : 401,
      retryable: false,
      needsPaidKey: false,
      message:
        'Image generation service authentication failed. Verify the configured API key in Settings > Secrets.',
    };
  }

  if (
    statusFromErr === 404 ||
    statusFromErr === 410 ||
    /NOT_FOUND|model_not_found|does not exist|deprecated|no longer supported|model.*not.*supported/i.test(msg)
  ) {
    return {
      kind: 'model_unavailable',
      httpStatus: statusFromErr === 410 ? 410 : 404,
      retryable: false,
      needsPaidKey: false,
      message: 'The selected image generation model is currently unavailable for this account.',
    };
  }

  if (/SAFETY|PROHIBITED_CONTENT|content_policy|moderation_blocked|blocked by safety/i.test(msg)) {
    return {
      kind: 'safety_blocked',
      httpStatus: 400,
      retryable: false,
      needsPaidKey: false,
      message: 'This prompt was declined by content safety filters. Please try rephrasing it.',
    };
  }

  if (statusFromErr === 429 || /RESOURCE_EXHAUSTED|rate[\s_-]?limit|too many requests/i.test(msg)) {
    const isDaily = /per day|daily/i.test(msg);
    return {
      kind: isDaily ? 'quota_exhausted' : 'rate_limit',
      httpStatus: 429,
      retryable: !isDaily,
      needsPaidKey: isDaily,
      message: isDaily
        ? 'Daily image generation quota has been reached. Try again later or upgrade billing in Settings > Secrets.'
        : 'Image generation is temporarily rate-limited. Please wait a moment and try again.',
    };
  }

  if (statusFromErr === 400 || /INVALID_ARGUMENT/i.test(msg)) {
    return {
      kind: 'invalid_request',
      httpStatus: 400,
      retryable: false,
      needsPaidKey: false,
      message: scrubImageErrorMessage(msg) || 'Invalid image generation request.',
    };
  }

  return {
    kind: 'upstream_error',
    httpStatus: statusFromErr && statusFromErr >= 500 ? statusFromErr : 502,
    retryable: true,
    needsPaidKey: false,
    message: scrubImageErrorMessage(msg) || 'Image generation failed temporarily. Please try again.',
  };
}

export function estimateImageUnitCostUsd(
  provider: ImageProviderId,
  modelId: string,
  quality: ImageQualityId,
): number {
  const catalog = DEFAULT_IMAGE_MODELS[provider] || [];
  const found = catalog.find((m) => m.id === modelId);
  const base = found?.estimatedCostUsd ?? 0.03;
  if (quality === 'ultra') return Number((base * 2).toFixed(4));
  if (quality === 'hd') return Number((base * 1.4).toFixed(4));
  return Number(base.toFixed(4));
}

export function evaluateImageLimits(params: {
  model: ImageModelSpec;
  requestedCount: number;
  estimatedUnitCostUsd: number;
  generatedToday: number;
  estimatedSpendUsdToday: number;
  dailyGenerationLimit: number | null;
  spendingLimitUsd: number | null;
  allowPaidModel: boolean;
  isUpgradeToPaid: boolean;
  isTelugu?: boolean;
}): { allowed: true; estimatedTotalUsd: number } | { allowed: false; kind: 'budget_limit' | 'paid_permission_required'; status: number; message: string } {
  const count = Math.max(1, Math.min(4, Math.round(params.requestedCount)));
  const estimatedTotalUsd = Number((params.estimatedUnitCostUsd * count).toFixed(4));

  if (params.isUpgradeToPaid && params.model.requiresPaidKey && !params.allowPaidModel) {
    return {
      allowed: false,
      kind: 'paid_permission_required',
      status: 403,
      message: params.isTelugu
        ? 'ఈ హైయర్-టియర్ పెయిడ్ ఇమేజ్ మోడల్ ఉపయోగించడానికి ముందుగా మీ అనుమతి అవసరం. NEXORA AI మీ అనుమతి లేకుండా పెయిడ్ మోడల్‌కు మారదు.'
        : 'Using this higher-tier paid image model requires your explicit confirmation first. NEXORA AI never switches to a paid model automatically.',
    };
  }

  if (
    params.dailyGenerationLimit !== null &&
    params.dailyGenerationLimit >= 0 &&
    params.generatedToday + count > params.dailyGenerationLimit
  ) {
    const remaining = Math.max(0, params.dailyGenerationLimit - params.generatedToday);
    const message = params.isTelugu
      ? remaining > 0
        ? `ఈ రోజుకు మీకు ${remaining} ఇమేజ్ మాత్రమే మిగిలి ఉంది (${params.generatedToday}/${params.dailyGenerationLimit}). దయచేసి ${remaining} ఇమేజ్ మాత్రమే ఎంచుకోండి.`
        : `ఈ రోజుకు మీ ఇమేజ్ లిమిట్ (${params.generatedToday}/${params.dailyGenerationLimit}) అయిపోయింది. ఇక ఈరోజు ఇమేజెస్ జనరేట్ అవ్వవు, రేపు మళ్లీ ప్రయత్నించండి.`
      : remaining > 0
        ? `Only ${remaining} free image${remaining === 1 ? '' : 's'} remaining today (${params.generatedToday}/${params.dailyGenerationLimit}). Please reduce Variations to ${remaining}.`
        : `Your image limit for today is over (${params.generatedToday}/${params.dailyGenerationLimit}). Images cannot be generated until tomorrow.`;
    return {
      allowed: false,
      kind: 'budget_limit',
      status: 429,
      message,
    };
  }

  if (
    params.spendingLimitUsd !== null &&
    params.spendingLimitUsd > 0 &&
    params.estimatedSpendUsdToday + estimatedTotalUsd > params.spendingLimitUsd + 0.0001
  ) {
    return {
      allowed: false,
      kind: 'budget_limit',
      status: 429,
      message: params.isTelugu
        ? `ఈ రోజుకు మీ ఇమేజ్ ఖర్చు పరిమితి ($${params.estimatedSpendUsdToday.toFixed(2)} / $${params.spendingLimitUsd.toFixed(2)}) పూర్తయింది.`
        : `Image spending limit reached ($${params.estimatedSpendUsdToday.toFixed(2)} / $${params.spendingLimitUsd.toFixed(2)} today). Adjust your spending limit in Admin Settings to continue.`,
    };
  }

  return { allowed: true, estimatedTotalUsd };
}

export function normalizeImageAspectRatio(raw: unknown): ImageAspectRatio {
  if (typeof raw === 'string' && ALLOWED_IMAGE_ASPECT_RATIOS.has(raw as ImageAspectRatio)) {
    return raw as ImageAspectRatio;
  }
  return '1:1';
}

export function normalizeImageStyle(raw: unknown): ImageStyleId {
  if (typeof raw === 'string' && ALLOWED_IMAGE_STYLES.has(raw as ImageStyleId)) {
    return raw as ImageStyleId;
  }
  return 'photorealistic';
}

export function normalizeImageQuality(raw: unknown): ImageQualityId {
  if (typeof raw === 'string' && ALLOWED_IMAGE_QUALITIES.has(raw as ImageQualityId)) {
    return raw as ImageQualityId;
  }
  return 'standard';
}

export function normalizeVariations(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 1;
  return Math.min(4, Math.max(1, Math.round(num)));
}
