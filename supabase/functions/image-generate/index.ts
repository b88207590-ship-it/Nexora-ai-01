// Supabase Edge Function: image-generate
// Deploy: supabase functions deploy image-generate
// Secrets: GEMINI_API_KEY, HF_TOKEN (optional fallback), SUPABASE_URL, SUPABASE_SECRET_KEY
// Free-first router: Gemini -> Hugging Face. NEVER auto-switches to paid APIs.

import {
  ALLOWED_ASPECT_RATIOS,
  ALLOWED_MIMES,
  ALLOWED_MODES,
  ALLOWED_QUALITIES,
  authenticateRequest,
  base64ToUint8Array,
  classifyUpstreamFailure,
  discoverFreeWatermarkFreePhotoDeno,
  DUPLICATE_WINDOW_SEC,
  extFromMime,
  generatePollinationsImageDeno,
  getCorsHeaders,
  getDimensions,
  getEnvSecret,
  IMAGE_BUCKET,
  jsonResponse,
  MAX_REF_IMAGE_BYTES,
  PER_USER_BURST_MAX,
  PER_USER_BURST_WINDOW_SEC,
  sanitizeModelId,
  scrubErrorMessage,
  sha256Hex,
  shouldPreferFreePhotoSearch,
  uint8ArrayToBase64,
} from '../_shared/imageCore.ts';
import { InferenceClient } from 'https://esm.sh/@huggingface/inference@4.14.3';

interface GeneratedBinary {
  bytes: Uint8Array;
  mimeType: string;
  provider: 'gemini' | 'huggingface' | 'pollinations' | 'free_photo';
  model: string;
  mode?: string;
  sourceLabel?: string;
  license?: string;
  photoUrl?: string;
  queryUsed?: string;
  quotaSource: 'provider_header' | 'unknown';
  quotaRemaining: number | null;
}

async function callGeminiImage(params: {
  apiKey: string;
  model: string;
  prompt: string;
  aspectRatio: string;
  referenceImage?: { data: string; mimeType: string };
  timeoutMs: number;
}): Promise<GeneratedBinary> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const input = params.referenceImage
      ? [
          { type: 'image', data: params.referenceImage.data, mime_type: params.referenceImage.mimeType },
          { type: 'text', text: params.prompt },
        ]
      : params.prompt;

    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify({
        model: params.model,
        input,
        response_format: { type: 'image', aspect_ratio: params.aspectRatio },
        store: false,
      }),
      signal: controller.signal,
    });

    const json = (await res.json().catch(() => ({}))) as {
      output_image?: { data?: string; mime_type?: string };
      steps?: Array<{
        type?: string;
        content?: Array<{ type?: string; data?: string; mime_type?: string; text?: string }>;
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      throw Object.assign(new Error(json.error?.message || `HTTP ${res.status}`), { status: res.status });
    }

    let b64 = json.output_image?.data || '';
    let mime = json.output_image?.mime_type || 'image/png';
    if (!b64 && Array.isArray(json.steps)) {
      for (const step of json.steps) {
        if (step.type !== 'model_output') continue;
        for (const block of step.content || []) {
          if (block.type === 'image' && block.data) {
            b64 = block.data;
            mime = block.mime_type || 'image/png';
            break;
          }
        }
        if (b64) break;
      }
    }
    if (!b64) {
      throw Object.assign(new Error('No image data returned by primary model.'), { status: 502 });
    }

    return {
      bytes: base64ToUint8Array(b64),
      mimeType: mime,
      provider: 'gemini',
      model: params.model,
      quotaSource: 'unknown',
      quotaRemaining: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callHuggingFaceImage(params: {
  token: string;
  model: string;
  prompt: string;
  width: number;
  height: number;
  mode: string;
  referenceImage?: { data: string; mimeType: string };
  timeoutMs: number;
}): Promise<GeneratedBinary> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const isBinaryMode = params.mode === 'remove_bg' && params.referenceImage;
    if (isBinaryMode) {
      const endpoint = `https://router.huggingface.co/hf-inference/models/${params.model
        .split('/')
        .map(encodeURIComponent)
        .join('/')}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.token}`,
          'Content-Type': params.referenceImage!.mimeType,
          Accept: 'image/png',
        },
        body: base64ToUint8Array(params.referenceImage!.data),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw Object.assign(new Error(errTxt || `HTTP ${res.status}`), { status: res.status });
      }
      const contentType = res.headers.get('content-type') || 'image/png';
      if (!contentType.startsWith('image/')) {
        throw Object.assign(new Error('Provider did not return an image.'), { status: 502 });
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength < 64) {
        throw Object.assign(new Error('Provider returned an empty image.'), { status: 502 });
      }
      return {
        bytes,
        mimeType: contentType.split(';')[0],
        provider: 'huggingface',
        model: params.model,
        quotaSource: 'unknown',
        quotaRemaining: null,
      };
    }

    const client = new InferenceClient(params.token);
    const isEdit = Boolean(params.referenceImage) &&
      (params.mode === 'edit' || params.mode === 'enhance' || params.mode === 'variation');
    const effectiveModel = isEdit ? 'black-forest-labs/FLUX.1-Kontext-dev' : params.model;

    let blob: Blob;
    try {
      if (isEdit && params.referenceImage) {
        const refBlob = new Blob([base64ToUint8Array(params.referenceImage.data)], {
          type: params.referenceImage.mimeType,
        });
        blob = await client.imageToImage(
          {
            provider: 'auto',
            model: effectiveModel,
            inputs: refBlob,
            parameters: { prompt: params.prompt },
          },
          { signal: controller.signal },
        );
      } else {
        blob = await client.textToImage(
          {
            provider: 'auto',
            model: effectiveModel,
            inputs: params.prompt,
            parameters: {
              width: Math.min(1024, Math.max(512, Math.round(params.width / 8) * 8)),
              height: Math.min(1024, Math.max(512, Math.round(params.height / 8) * 8)),
            },
          },
          { outputType: 'blob', signal: controller.signal },
        );
      }
    } catch (err) {
      const errObj = err as { httpResponse?: { status?: number; body?: { error?: string } }; message?: string; name?: string };
      const status = typeof errObj?.httpResponse?.status === 'number'
        ? errObj.httpResponse.status
        : errObj?.name === 'InferenceClientRoutingError'
          ? 404
          : 502;
      const msg = errObj?.httpResponse?.body?.error || errObj?.message || 'Image provider request failed.';
      throw Object.assign(new Error(msg), { status });
    }

    const contentType = blob.type || 'image/png';
    if (!contentType.startsWith('image/')) {
      throw Object.assign(new Error('Provider did not return an image.'), { status: 502 });
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength < 64) {
      throw Object.assign(new Error('Provider returned an empty image.'), { status: 502 });
    }

    return {
      bytes,
      mimeType: contentType.split(';')[0],
      provider: 'huggingface',
      model: effectiveModel,
      quotaSource: 'unknown',
      quotaRemaining: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: getCorsHeaders(req) });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, req);

  const auth = await authenticateRequest(req);
  if ('error' in auth) return auth.error;
  const { userId, admin } = auth;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 3500) : '';
  const rawPrompt = typeof body.rawPrompt === 'string' && body.rawPrompt.trim()
    ? body.rawPrompt.trim().slice(0, 2000)
    : prompt;
  if (!prompt) {
    return jsonResponse({ error: 'Please describe the image you want to create.' }, 400);
  }

  const aspectRatio = typeof body.aspectRatio === 'string' && ALLOWED_ASPECT_RATIOS.has(body.aspectRatio)
    ? body.aspectRatio
    : '1:1';
  const quality = typeof body.quality === 'string' && ALLOWED_QUALITIES.has(body.quality)
    ? body.quality
    : 'standard';
  const mode = typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode)
    ? body.mode
    : 'generate';
  const style = typeof body.style === 'string' ? body.style.trim().slice(0, 40) : 'photorealistic';

  let referenceImage: { data: string; mimeType: string } | undefined;
  if (body.referenceImage && typeof body.referenceImage === 'object') {
    const ref = body.referenceImage as { data?: unknown; mimeType?: unknown };
    const mime = typeof ref.mimeType === 'string' ? ref.mimeType.trim() : '';
    const data = typeof ref.data === 'string' ? ref.data.trim() : '';
    if (!ALLOWED_MIMES.has(mime)) {
      return jsonResponse({ error: 'Unsupported reference image format. Use PNG, JPEG, or WebP.' }, 400);
    }
    const approxBytes = Math.floor((data.length * 3) / 4);
    if (!data || approxBytes > MAX_REF_IMAGE_BYTES) {
      return jsonResponse({ error: 'Reference image exceeds the maximum allowed size (7 MB).' }, 400);
    }
    referenceImage = { data, mimeType: mime };
  }

  if (mode === 'remove_bg' && !referenceImage) {
    return jsonResponse({ error: 'Upload a reference image first to remove its background.' }, 400);
  }

  // Per-user burst rate limit (observed database count — no invented daily free allowance)
  const burstSince = new Date(Date.now() - PER_USER_BURST_WINDOW_SEC * 1000).toISOString();
  const { count: recentCalls } = await admin
    .from('image_provider_usage')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', burstSince);
  if (typeof recentCalls === 'number' && recentCalls >= PER_USER_BURST_MAX) {
    return jsonResponse(
      { error: 'Too many image requests in a short window. Please wait a moment and try again.', kind: 'rate_limit' },
      429,
    );
  }

  // Duplicate-request prevention inside short window
  const requestHash = await sha256Hex(`${userId}|${mode}|${aspectRatio}|${style}|${rawPrompt.toLowerCase()}`);
  const dupSince = new Date(Date.now() - DUPLICATE_WINDOW_SEC * 1000).toISOString();
  const { data: dupRow } = await admin
    .from('image_generations')
    .select('id,image_url,storage_path,provider,model,width,height,created_at')
    .eq('user_id', userId)
    .eq('request_hash', requestHash)
    .eq('status', 'completed')
    .gte('created_at', dupSince)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (dupRow) {
    return jsonResponse({ deduplicated: true, record: dupRow, imageUrl: dupRow.image_url });
  }

  // Read non-secret routing settings from Supabase (only free_first_eligible providers are used!)
  const { data: settingsRows } = await admin
    .from('image_provider_settings')
    .select('provider_name,enabled,priority,model_name,free_first_eligible')
    .eq('enabled', true)
    .eq('free_first_eligible', true)
    .order('priority', { ascending: true });

  const configuredProviders = (settingsRows && settingsRows.length > 0
    ? settingsRows
    : [
        { provider_name: 'gemini', model_name: 'gemini-3.1-flash-lite-image', priority: 1 },
        { provider_name: 'huggingface', model_name: 'black-forest-labs/FLUX.1-schnell', priority: 2 },
      ]);

  const geminiKey = getEnvSecret('GEMINI_API_KEY');
  const hfToken = getEnvSecret('HF_TOKEN');
  const dims = getDimensions(aspectRatio);

  const attemptErrors: Array<{ provider: string; kind: string; message: string; status: number }> = [];
  let generated: GeneratedBinary | null = null;

  // Prefer legal watermark-free photo discovery when caller opts in for real-world photo queries
  if (
    body.preferFreePhoto === true &&
    !referenceImage &&
    mode === 'generate' &&
    shouldPreferFreePhotoSearch({ rawPrompt, style, mode, hasReferenceImage: false })
  ) {
    const excludeUrls = Array.isArray(body.excludeUrls)
      ? body.excludeUrls.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 24)
      : [];
    const photo = await discoverFreeWatermarkFreePhotoDeno({ query: rawPrompt, aspectRatio, excludeUrls });
    if (photo) {
      generated = {
        bytes: photo.bytes,
        mimeType: photo.mimeType,
        provider: 'free_photo',
        model: photo.source,
        mode: 'search',
        sourceLabel: photo.source,
        license: photo.license,
        photoUrl: photo.photoUrl,
        queryUsed: photo.queryUsed,
        quotaSource: 'unknown',
        quotaRemaining: null,
      };
      await admin.from('image_provider_usage').insert({
        user_id: userId,
        provider: 'free_photo',
        model: photo.source,
        request_status: 'success',
        http_status: 200,
      });
    }
  }

  for (const row of configuredProviders) {
    const pName = String(row.provider_name);
    if (pName === 'gemini') {
      if (mode === 'remove_bg' || !geminiKey) continue;
      const model = sanitizeModelId(row.model_name, 'gemini-3.1-flash-lite-image');
      let attempts = 0;
      while (attempts < 2 && !generated) {
        attempts++;
        try {
          generated = await callGeminiImage({
            apiKey: geminiKey,
            model,
            prompt,
            aspectRatio,
            referenceImage,
            timeoutMs: 45_000,
          });
          await admin.from('image_provider_usage').insert({
            user_id: userId,
            provider: 'gemini',
            model,
            request_status: 'success',
            http_status: 200,
          });
        } catch (err) {
          const status = typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : 502;
          const classified = classifyUpstreamFailure(status, err instanceof Error ? err.message : String(err));
          await admin.from('image_provider_usage').insert({
            user_id: userId,
            provider: 'gemini',
            model,
            request_status: classified.usageStatus,
            http_status: status,
          });
          attemptErrors.push({
            provider: 'gemini',
            kind: classified.usageStatus,
            message: classified.publicMessage,
            status,
          });
          if (!classified.retryable || attempts >= 2) break;
          await new Promise((r) => setTimeout(r, 700));
        }
      }
      if (generated) break;
    } else if (pName === 'huggingface') {
      if (!hfToken) continue;
      const defaultHfModel = mode === 'remove_bg' ? 'briaai/RMBG-1.4' : 'black-forest-labs/FLUX.1-schnell';
      const model = mode === 'remove_bg'
        ? defaultHfModel
        : sanitizeModelId(row.model_name, defaultHfModel);
      let attempts = 0;
      while (attempts < 2 && !generated) {
        attempts++;
        try {
          generated = await callHuggingFaceImage({
            token: hfToken,
            model,
            prompt,
            width: dims.width,
            height: dims.height,
            mode,
            referenceImage,
            timeoutMs: 55_000,
          });
          await admin.from('image_provider_usage').insert({
            user_id: userId,
            provider: 'huggingface',
            model,
            request_status: 'success',
            http_status: 200,
          });
        } catch (err) {
          const status = typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : 502;
          const classified = classifyUpstreamFailure(status, err instanceof Error ? err.message : String(err));
          await admin.from('image_provider_usage').insert({
            user_id: userId,
            provider: 'huggingface',
            model,
            request_status: classified.usageStatus,
            http_status: status,
          });
          attemptErrors.push({
            provider: 'huggingface',
            kind: classified.usageStatus,
            message: classified.publicMessage,
            status,
          });
          if (!classified.retryable || attempts >= 2) break;
          await new Promise((r) => setTimeout(r, 700));
        }
      }
      if (generated) break;
    }
  }

  // Free keyless fallback (with accurate Telugu->English streaming translation) when paid keys are exhausted
  if (!generated && !referenceImage && mode !== 'remove_bg') {
    try {
      const freeImg = await generatePollinationsImageDeno({
        rawPrompt,
        style,
        aspectRatio,
        timeoutMs: 35_000,
      });
      generated = {
        bytes: freeImg.bytes,
        mimeType: freeImg.mimeType,
        provider: 'pollinations',
        model: 'default-free',
        mode: 'generate',
        queryUsed: freeImg.translatedPrompt,
        quotaSource: 'unknown',
        quotaRemaining: null,
      };
      await admin.from('image_provider_usage').insert({
        user_id: userId,
        provider: 'pollinations',
        model: 'default-free',
        request_status: 'success',
        http_status: 200,
      });
    } catch (err) {
      const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 502;
      attemptErrors.push({
        provider: 'pollinations',
        kind: 'failed',
        message: scrubErrorMessage(err),
        status,
      });
    }
  }

  if (!generated) {
    const primaryReason = attemptErrors.length === 0
      ? 'No free-quota image provider is currently configured. Add GEMINI_API_KEY (billing/quota enabled) or HF_TOKEN in Supabase Edge Function Secrets.'
      : `All configured free-first image providers are currently unavailable. ${attemptErrors.map((e) => e.message).join(' ')}`;

    await admin.from('image_generations').insert({
      user_id: userId,
      prompt: rawPrompt.slice(0, 4000),
      provider: attemptErrors[0]?.provider === 'huggingface' ? 'huggingface' : 'gemini',
      model: 'unavailable',
      aspect_ratio: aspectRatio,
      quality,
      style,
      mode,
      width: dims.width,
      height: dims.height,
      request_hash: requestHash,
      status: 'failed',
      error_message: scrubErrorMessage(primaryReason),
    });

    const hasQuotaIssue = attemptErrors.some((e) => e.kind === 'quota_exhausted' || e.kind === 'rate_limit');
    return jsonResponse(
      {
        error: scrubErrorMessage(primaryReason),
        kind: hasQuotaIssue ? 'quota_exhausted' : 'provider_unavailable',
        needsPaidKey: hasQuotaIssue,
        attempts: attemptErrors.map((e) => ({ kind: e.kind, status: e.status })),
      },
      hasQuotaIssue ? 429 : 503,
    );
  }

  // Save binary to private user folder in Supabase Storage
  const id = crypto.randomUUID();
  const ext = extFromMime(generated.mimeType);
  const storagePath = `${userId}/${id}.${ext}`;

  const { error: uploadErr } = await admin.storage
    .from(IMAGE_BUCKET)
    .upload(storagePath, generated.bytes, {
      contentType: generated.mimeType,
      upsert: false,
    });

  let signedUrl = '';
  if (!uploadErr) {
    const { data: signed } = await admin.storage
      .from(IMAGE_BUCKET)
      .createSignedUrl(storagePath, 60 * 60 * 24);
    signedUrl = signed?.signedUrl || '';
  }

  const { data: record, error: insertErr } = await admin
    .from('image_generations')
    .insert({
      id,
      user_id: userId,
      prompt: rawPrompt.slice(0, 4000),
      provider: generated.provider,
      model: generated.model,
      image_url: signedUrl,
      storage_path: uploadErr ? '' : storagePath,
      aspect_ratio: aspectRatio,
      quality,
      style,
      mode: generated.mode || mode,
      width: dims.width,
      height: dims.height,
      source_label: generated.sourceLabel || null,
      license: generated.license || null,
      photo_url: generated.photoUrl || null,
      query_used: generated.queryUsed || null,
      request_hash: requestHash,
      status: 'completed',
    })
    .select()
    .single();

  if (insertErr && !uploadErr) {
    await admin.storage.from(IMAGE_BUCKET).remove([storagePath]).catch(() => {});
  }

  return jsonResponse(
    {
      mimeType: generated.mimeType,
      data: uint8ArrayToBase64(generated.bytes),
      width: dims.width,
      height: dims.height,
      provider: generated.provider,
      model: generated.model,
      aspectRatio,
      quality,
      style,
      mode: generated.mode || mode,
      source: generated.sourceLabel || null,
      license: generated.license || null,
      photoUrl: generated.photoUrl || null,
      quotaInfo: {
        source: generated.quotaSource,
        remainingRequests: generated.quotaRemaining,
      },
      imageUrl: signedUrl || null,
      record: record || null,
    },
    200,
    req,
  );
});
