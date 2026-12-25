import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI } from '@google/genai';
import { InferenceClient } from '@huggingface/inference';
import {
  buildStyledImagePrompt,
  getImageDimensions,
  getOpenAiSize,
  getPollinationsDimensions,
} from './imageEngine.ts';
import {
  hasValidImageHeader,
  translatePromptWithGeminiStream,
} from './freePhotoSearch.ts';
import type {
  GeneratedImageArtifact,
  ImageGenerationRequest,
  ImageProviderId,
  ImageQuotaInfo,
} from './types.ts';

export interface ProviderGenerateResult {
  images: GeneratedImageArtifact[];
  quotaInfo: ImageQuotaInfo;
}

export interface ImageProviderAdapter {
  id: ImageProviderId;
  isConfigured: () => boolean;
  generate: (params: {
    request: ImageGenerationRequest;
    model: string;
    timeoutMs: number;
    variationIndex: number;
  }) => Promise<ProviderGenerateResult>;
}

const EMPTY_QUOTA: ImageQuotaInfo = {
  remainingRequests: null,
  limitRequests: null,
  resetAt: null,
  source: 'unavailable',
};

function parseQuotaHeaders(headers: Headers): ImageQuotaInfo {
  const remRaw =
    headers.get('x-ratelimit-remaining-requests') ||
    headers.get('x-ratelimit-remaining');
  const limRaw =
    headers.get('x-ratelimit-limit-requests') ||
    headers.get('x-ratelimit-limit');
  const resetRaw = headers.get('x-ratelimit-reset-requests') || headers.get('retry-after');

  const remaining = remRaw !== null ? Number(remRaw) : NaN;
  const limit = limRaw !== null ? Number(limRaw) : NaN;

  if (!Number.isFinite(remaining) && !Number.isFinite(limit)) {
    return EMPTY_QUOTA;
  }
  return {
    remainingRequests: Number.isFinite(remaining) ? Math.max(0, Math.floor(remaining)) : null,
    limitRequests: Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : null,
    resetAt: resetRaw ? resetRaw.slice(0, 64) : null,
    source: 'provider_header',
  };
}

function isPrivateIp(ip: string): boolean {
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
    if (n.startsWith('::ffff:')) return isPrivateIp(n.slice(7));
    return false;
  }
  return true;
}

async function assertSafeExternalHttpsUrl(raw: string): Promise<URL> {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error('Compatible image provider URL must use https://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local/private hostnames are not allowed for compatible image providers.');
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new Error('Private IP addresses are not allowed for compatible image providers.');
  }
  const resolved = await dns.lookup(host, { all: true });
  for (const addr of resolved) {
    if (isPrivateIp(addr.address)) {
      throw new Error('Compatible image provider hostname resolves to a restricted network.');
    }
  }
  return parsed;
}

async function withTimeoutAbort<T>(
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    err.name = 'AbortError';
    controller.abort(err);
  }, timeoutMs);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            const reason = controller.signal.reason;
            if (reason instanceof Error) reject(reason);
            else {
              const err = new Error('Request aborted or timed out.');
              err.name = 'AbortError';
              reject(err);
            }
          },
          { once: true },
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

let cachedGeminiImageClient: GoogleGenAI | null = null;
let cachedGeminiImageKey = '';

function getGeminiImageClient(): GoogleGenAI | null {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) return null;
  if (!cachedGeminiImageClient || cachedGeminiImageKey !== key) {
    cachedGeminiImageKey = key;
    cachedGeminiImageClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        timeout: 45_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedGeminiImageClient;
}

export const geminiImageAdapter: ImageProviderAdapter = {
  id: 'gemini',
  isConfigured: () => Boolean((process.env.GEMINI_API_KEY || '').trim()),
  generate: async ({ request, model, timeoutMs, variationIndex }) => {
    const client = getGeminiImageClient();
    if (!client) {
      throw Object.assign(new Error('Image generation key is not configured on the server.'), {
        status: 503,
      });
    }

    const dims = getImageDimensions(request.aspectRatio, request.quality);
    const styledPrompt = buildStyledImagePrompt({
      prompt: request.prompt,
      style: request.style,
      mode: request.referenceImage ? 'edit' : request.mode,
      quality: request.quality,
      variationIndex,
      totalVariations: request.variations,
    });

    const inputPayload = request.referenceImage
      ? [
          {
            type: 'image',
            data: request.referenceImage.data,
            mime_type: request.referenceImage.mimeType,
          },
          { type: 'text', text: styledPrompt },
        ]
      : styledPrompt;

    const supportsImageSize = model === 'gemini-nano-banana-3' || model === 'gemini-3-pro-image';
    const responseFormat: Record<string, unknown> = {
      type: 'image',
      aspect_ratio: request.aspectRatio,
    };
    if (supportsImageSize) {
      responseFormat.image_size = dims.imageSize;
    }

    const interaction = await withTimeoutAbort(timeoutMs, request.signal, (signal) =>
      client.interactions.create(
        {
          model,
          input: inputPayload as never,
          response_format: responseFormat as never,
          store: false,
        },
        {
          timeout: timeoutMs,
          maxRetries: 0,
          signal,
        } as never,
      ),
    );

    const typed = interaction as unknown as {
      output_image?: { data?: string; mime_type?: string };
      steps?: Array<{
        type?: string;
        content?: Array<{ type?: string; data?: string; mime_type?: string; text?: string }>;
      }>;
    };

    const collected: GeneratedImageArtifact[] = [];
    if (typed.output_image?.data) {
      collected.push({
        data: typed.output_image.data,
        mimeType: typed.output_image.mime_type || 'image/png',
        width: dims.width,
        height: dims.height,
        provider: 'gemini',
        model,
        aspectRatio: request.aspectRatio,
        quality: request.quality,
        style: request.style,
        mode: request.referenceImage ? 'edit' : request.mode,
      });
    } else if (Array.isArray(typed.steps)) {
      let caption = '';
      for (const step of typed.steps) {
        if (step.type !== 'model_output') continue;
        for (const block of step.content || []) {
          if (block.type === 'image' && block.data) {
            collected.push({
              data: block.data,
              mimeType: block.mime_type || 'image/png',
              width: dims.width,
              height: dims.height,
              provider: 'gemini',
              model,
              aspectRatio: request.aspectRatio,
              quality: request.quality,
              style: request.style,
              mode: request.referenceImage ? 'edit' : request.mode,
            });
          } else if (block.type === 'text' && block.text) {
            caption += block.text;
          }
        }
      }
      if (collected.length === 0 && caption.trim()) {
        throw Object.assign(new Error(caption.trim().slice(0, 220)), { status: 400 });
      }
    }

    if (collected.length === 0) {
      throw Object.assign(new Error('No image was returned by the model. Please try rephrasing.'), {
        status: 502,
      });
    }

    return { images: collected, quotaInfo: EMPTY_QUOTA };
  },
};

export const openaiImageAdapter: ImageProviderAdapter = {
  id: 'openai',
  isConfigured: () => Boolean((process.env.OPENAI_API_KEY || '').trim()),
  generate: async ({ request, model, timeoutMs, variationIndex }) => {
    const apiKey = (process.env.OPENAI_API_KEY || '').trim();
    if (!apiKey) {
      throw Object.assign(new Error('OpenAI image key is not configured on the server.'), {
        status: 503,
      });
    }

    const size = getOpenAiSize(request.aspectRatio);
    const [widthStr, heightStr] = size.split('x');
    const width = Number(widthStr) || 1024;
    const height = Number(heightStr) || 1024;
    const styledPrompt = buildStyledImagePrompt({
      prompt: request.prompt,
      style: request.style,
      mode: request.referenceImage ? 'edit' : request.mode,
      quality: request.quality,
      variationIndex,
      totalVariations: request.variations,
    });

    const isGptImage = model.startsWith('gpt-image');
    const res = await withTimeoutAbort(timeoutMs, request.signal, async (signal) => {
      if (request.referenceImage && isGptImage) {
        const form = new FormData();
        form.append('model', model);
        form.append('prompt', styledPrompt);
        form.append('size', size);
        const binary = Buffer.from(request.referenceImage.data, 'base64');
        const ext = request.referenceImage.mimeType.includes('jpeg') ? 'jpg' : 'png';
        form.append(
          'image',
          new Blob([binary], { type: request.referenceImage.mimeType }),
          `reference.${ext}`,
        );
        return fetch('https://api.openai.com/v1/images/edits', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal,
        });
      }

      const payload: Record<string, unknown> = {
        model,
        prompt: styledPrompt,
        n: 1,
        size,
      };
      if (isGptImage) {
        payload.quality = request.quality === 'standard' ? 'medium' : 'high';
      } else {
        payload.response_format = 'b64_json';
        payload.quality = request.quality === 'standard' ? 'standard' : 'hd';
      }
      return fetch('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal,
      });
    });

    const quotaInfo = parseQuotaHeaders(res.headers);
    const json = (await res.json().catch(() => ({}))) as {
      data?: Array<{ b64_json?: string; url?: string }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      throw Object.assign(
        new Error(json.error?.message || `Image request failed with HTTP ${res.status}`),
        { status: res.status },
      );
    }

    const first = json.data?.[0];
    let base64 = first?.b64_json || '';
    const mimeType = 'image/png';
    if (!base64 && first?.url) {
      const safeUrl = await assertSafeExternalHttpsUrl(first.url);
      const imgRes = await withTimeoutAbort(15_000, request.signal, (signal) =>
        fetch(safeUrl.toString(), { signal }),
      );
      if (imgRes.ok) {
        base64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');
      }
    }
    if (!base64) {
      throw Object.assign(new Error('Image provider returned no image payload.'), { status: 502 });
    }

    return {
      images: [
        {
          data: base64,
          mimeType,
          width,
          height,
          provider: 'openai',
          model,
          aspectRatio: request.aspectRatio,
          quality: request.quality,
          style: request.style,
          mode: request.referenceImage ? 'edit' : request.mode,
        },
      ],
      quotaInfo,
    };
  },
};

export const compatibleImageAdapter: ImageProviderAdapter = {
  id: 'compatible',
  isConfigured: () => {
    const base = (process.env.COMPATIBLE_IMAGE_BASE_URL || '').trim();
    const key = (process.env.COMPATIBLE_IMAGE_API_KEY || '').trim();
    if (!base || !key) return false;
    try {
      const parsed = new URL(base);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  },
  generate: async ({ request, model, timeoutMs, variationIndex }) => {
    const baseUrlRaw = (process.env.COMPATIBLE_IMAGE_BASE_URL || '').trim();
    const apiKey = (process.env.COMPATIBLE_IMAGE_API_KEY || '').trim();
    if (!baseUrlRaw || !apiKey) {
      throw Object.assign(new Error('Compatible image provider is not configured.'), {
        status: 503,
      });
    }

    const baseUrl = await assertSafeExternalHttpsUrl(baseUrlRaw);
    const endpoint = `${baseUrl.toString().replace(/\/+$/, '')}/images/generations`;
    const size = getOpenAiSize(request.aspectRatio);
    const [w, h] = size.split('x').map(Number);

    const styledPrompt = buildStyledImagePrompt({
      prompt: request.prompt,
      style: request.style,
      mode: request.mode,
      quality: request.quality,
      variationIndex,
      totalVariations: request.variations,
    });

    const res = await withTimeoutAbort(timeoutMs, request.signal, (signal) =>
      fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          prompt: styledPrompt,
          n: 1,
          size,
          response_format: 'b64_json',
        }),
        signal,
      }),
    );

    const quotaInfo = parseQuotaHeaders(res.headers);
    const json = (await res.json().catch(() => ({}))) as {
      data?: Array<{ b64_json?: string }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      throw Object.assign(
        new Error(json.error?.message || `Compatible image request failed (HTTP ${res.status})`),
        { status: res.status },
      );
    }

    const b64 = json.data?.[0]?.b64_json;
    if (!b64) {
      throw Object.assign(new Error('Compatible image provider returned no image data.'), {
        status: 502,
      });
    }

    return {
      images: [
        {
          data: b64,
          mimeType: 'image/png',
          width: w || 1024,
          height: h || 1024,
          provider: 'compatible',
          model,
          aspectRatio: request.aspectRatio,
          quality: request.quality,
          style: request.style,
          mode: request.mode,
        },
      ],
      quotaInfo,
    };
  },
};

let cachedHfClient: InferenceClient | null = null;
let cachedHfToken = '';

function getHfInferenceClient(token: string): InferenceClient {
  if (!cachedHfClient || cachedHfToken !== token) {
    cachedHfToken = token;
    cachedHfClient = new InferenceClient(token);
  }
  return cachedHfClient;
}

function normalizeHfError(err: unknown): Error {
  const errObj = err as {
    name?: string;
    message?: string;
    status?: number;
    httpResponse?: { status?: number; body?: unknown };
  };
  const status =
    typeof errObj?.httpResponse?.status === 'number'
      ? errObj.httpResponse.status
      : typeof errObj?.status === 'number'
        ? errObj.status
        : errObj?.name === 'InferenceClientRoutingError'
          ? 404
          : undefined;
  let bodyMsg = '';
  const body = errObj?.httpResponse?.body;
  if (body && typeof body === 'object') {
    const record = body as { error?: unknown; message?: unknown; detail?: unknown };
    if (typeof record.error === 'string') bodyMsg = record.error;
    else if (typeof record.message === 'string') bodyMsg = record.message;
    else if (typeof record.detail === 'string') bodyMsg = record.detail;
  } else if (typeof body === 'string') {
    bodyMsg = body;
  }
  const baseMsg = bodyMsg || errObj?.message || 'Image provider request failed.';
  const wrapped = new Error(baseMsg) as Error & { status?: number };
  if (errObj?.name === 'AbortError') wrapped.name = 'AbortError';
  if (typeof status === 'number') wrapped.status = status;
  return wrapped;
}

export const huggingfaceImageAdapter: ImageProviderAdapter = {
  id: 'huggingface',
  isConfigured: () => Boolean((process.env.HF_TOKEN || '').trim()),
  generate: async ({ request, model, timeoutMs, variationIndex }) => {
    const token = (process.env.HF_TOKEN || '').trim();
    if (!token) {
      throw Object.assign(new Error('Fallback image provider token is not configured.'), {
        status: 503,
      });
    }

    const isRemoveBg = request.mode === 'remove_bg';
    if (isRemoveBg && !request.referenceImage) {
      throw Object.assign(new Error('Upload a reference image to remove its background.'), {
        status: 400,
      });
    }

    const isImageToImage =
      !isRemoveBg &&
      Boolean(request.referenceImage) &&
      (request.mode === 'edit' || request.mode === 'enhance' || request.mode === 'variation');

    const effectiveModel = isRemoveBg
      ? 'briaai/RMBG-2.0'
      : isImageToImage
        ? 'black-forest-labs/FLUX.1-Kontext-dev'
        : model;

    const dims = getImageDimensions(
      request.aspectRatio,
      request.quality === 'ultra' ? 'standard' : request.quality,
    );
    const width = Math.min(1024, Math.max(512, Math.round(dims.width / 8) * 8));
    const height = Math.min(1024, Math.max(512, Math.round(dims.height / 8) * 8));

    const styledPrompt = buildStyledImagePrompt({
      prompt: request.prompt,
      style: request.style,
      mode: request.referenceImage ? 'edit' : request.mode,
      quality: request.quality,
      variationIndex,
      totalVariations: request.variations,
    });

    if (isRemoveBg && request.referenceImage) {
      // Background removal via HF Router requires a live segmentation/matting endpoint
      const endpoint = `https://router.huggingface.co/hf-inference/models/${effectiveModel
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`;
      const res = await withTimeoutAbort(timeoutMs, request.signal, (signal) =>
        fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': request.referenceImage!.mimeType,
            Accept: 'image/png',
          },
          body: Buffer.from(request.referenceImage!.data, 'base64'),
          signal,
        }),
      );
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw Object.assign(
          new Error(errTxt || `Background removal is currently unavailable (HTTP ${res.status}).`),
          { status: res.status },
        );
      }
      const contentType = (res.headers.get('content-type') || 'image/png').split(';')[0];
      if (!contentType.startsWith('image/')) {
        throw Object.assign(new Error('Background removal provider returned non-image output.'), {
          status: 502,
        });
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < 64) {
        throw Object.assign(new Error('Background removal returned empty output.'), { status: 502 });
      }
      return {
        images: [
          {
            data: buf.toString('base64'),
            mimeType: contentType,
            width,
            height,
            provider: 'huggingface',
            model: effectiveModel,
            aspectRatio: request.aspectRatio,
            quality: request.quality,
            style: request.style,
            mode: 'remove_bg',
          },
        ],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      };
    }

    const client = getHfInferenceClient(token);
    let outputBlob: Blob;
    try {
      outputBlob = await withTimeoutAbort(timeoutMs, request.signal, async (signal) => {
        if (isImageToImage && request.referenceImage) {
          const refBytes = Buffer.from(request.referenceImage.data, 'base64');
          const refBlob = new Blob([refBytes], { type: request.referenceImage.mimeType });
          return client.imageToImage(
            {
              provider: 'auto',
              model: effectiveModel,
              inputs: refBlob,
              parameters: { prompt: styledPrompt },
            },
            { signal },
          );
        }
        return client.textToImage(
          {
            provider: 'auto',
            model: effectiveModel,
            inputs: styledPrompt,
            parameters: { width, height },
          },
          { outputType: 'blob', signal },
        );
      });
    } catch (err) {
      throw normalizeHfError(err);
    }

    const contentType = (outputBlob.type || 'image/png').split(';')[0];
    if (!contentType.startsWith('image/')) {
      throw Object.assign(new Error('Image provider returned non-image output.'), { status: 502 });
    }
    const buf = Buffer.from(await outputBlob.arrayBuffer());
    if (buf.byteLength < 64) {
      throw Object.assign(new Error('Image provider returned empty output.'), { status: 502 });
    }

    return {
      images: [
        {
          data: buf.toString('base64'),
          mimeType: contentType,
          width,
          height,
          provider: 'huggingface',
          model: effectiveModel,
          aspectRatio: request.aspectRatio,
          quality: request.quality,
          style: request.style,
          mode: isImageToImage ? request.mode : 'generate',
        },
      ],
      quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
    };
  },
};

const POLLINATIONS_COOLDOWN_MS = 45_000;
let lastPollinationsRequestMs = 0;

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

export const pollinationsImageAdapter: ImageProviderAdapter = {
  id: 'pollinations',
  isConfigured: () => true,
  generate: async ({ request, model, timeoutMs }) => {
    const now = Date.now();
    const waitMs = POLLINATIONS_COOLDOWN_MS - (now - lastPollinationsRequestMs);
    if (lastPollinationsRequestMs > 0 && waitMs > 0) {
      const waitSec = Math.max(1, Math.ceil(waitMs / 1000));
      throw Object.assign(
        new Error(`Free image generation is cooling down. Please wait ${waitSec}s and try again (1 free image per 45s).`),
        { status: 429 },
      );
    }

    const basePrompt = (request.rawPrompt || request.prompt).trim();
    const translation = await translatePromptWithGeminiStream(basePrompt, 'image_prompt', request.signal);
    if (!translation.translated && /[\u0C00-\u0C7F]/.test(basePrompt)) {
      throw Object.assign(
        new Error('Could not translate the Telugu prompt accurately right now. Please try again in English or retry in a moment.'),
        { status: 502 },
      );
    }
    const styleTag = SHORT_STYLE_TAGS[request.style] || SHORT_STYLE_TAGS.photorealistic;
    const combinedPrompt = `${translation.text}, ${styleTag}`.slice(0, 380);
    const dims = getPollinationsDimensions(request.aspectRatio);
    const seed = Math.floor(Math.random() * 1_000_000_000);

    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(combinedPrompt)}?width=${dims.width}&height=${dims.height}&nologo=true&seed=${seed}`;

    lastPollinationsRequestMs = Date.now();
    const res = await withTimeoutAbort(Math.min(timeoutMs, 35_000), request.signal, (signal) =>
      fetch(url, {
        method: 'GET',
        headers: { Accept: 'image/jpeg,image/png,image/webp' },
        signal,
      }),
    );

    if (!res.ok) {
      throw Object.assign(
        new Error(`Free image generator returned HTTP ${res.status}. Please try again shortly.`),
        { status: res.status },
      );
    }

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw Object.assign(new Error('Free image generator did not return an image.'), { status: 502 });
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (!hasValidImageHeader(buf)) {
      throw Object.assign(new Error('Free image generator returned invalid image data.'), { status: 502 });
    }

    return {
      images: [
        {
          data: buf.toString('base64'),
          mimeType: contentType,
          width: dims.width,
          height: dims.height,
          provider: 'pollinations',
          model,
          aspectRatio: request.aspectRatio,
          quality: 'standard',
          style: request.style,
          mode: 'generate',
        },
      ],
      quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
    };
  },
};

export const DEFAULT_IMAGE_ADAPTERS: Record<ImageProviderId, ImageProviderAdapter> = {
  gemini: geminiImageAdapter,
  huggingface: huggingfaceImageAdapter,
  pollinations: pollinationsImageAdapter,
  openai: openaiImageAdapter,
  compatible: compatibleImageAdapter,
};
