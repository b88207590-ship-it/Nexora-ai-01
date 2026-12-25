// Supabase Edge Function: image-job
// Deploy: supabase functions deploy image-job
// Backend-only asynchronous job orchestration for image discovery & generation:
//   POST   /image-job          -> creates pending job, returns HTTP 202, runs worker via EdgeRuntime.waitUntil
//   GET    /image-job?id=<id>  -> polls job status (pending | processing | completed | failed) for owner
//   GET    /image-job          -> lists owner's recent 20 jobs
//   DELETE /image-job?id=<id>  -> cancels/deletes owner's job
// Secrets: GEMINI_API_KEY, HF_TOKEN (optional), SUPABASE_URL, SUPABASE_SECRET_KEY

import { InferenceClient } from 'https://esm.sh/@huggingface/inference@4.14.3';
import {
  ALLOWED_ASPECT_RATIOS,
  ALLOWED_JOB_TYPES,
  ALLOWED_MIMES,
  ALLOWED_QUALITIES,
  authenticateRequest,
  base64ToUint8Array,
  classifyUpstreamFailure,
  discoverFreeWatermarkFreePhotoDeno,
  extFromMime,
  generatePollinationsImageDeno,
  getCorsHeaders,
  getDimensions,
  getEnvSecret,
  IMAGE_BUCKET,
  isValidUuid,
  jsonResponse,
  MAX_REF_IMAGE_BYTES,
  PER_USER_BURST_MAX,
  PER_USER_BURST_WINDOW_SEC,
  sanitizeModelId,
  scrubErrorMessage,
  shouldPreferFreePhotoSearch,
  uint8ArrayToBase64,
} from '../_shared/imageCore.ts';

declare const EdgeRuntime: { waitUntil?: (promise: Promise<unknown>) => void } | undefined;

interface JobWorkInput {
  jobId: string;
  userId: string;
  jobType: string;
  prompt: string;
  rawPrompt: string;
  aspectRatio: string;
  style: string;
  quality: string;
  preferFreePhoto: boolean;
  excludeUrls: string[];
  referenceImage?: { data: string; mimeType: string };
}

async function runGeminiImage(params: {
  apiKey: string;
  model: string;
  prompt: string;
  aspectRatio: string;
  referenceImage?: { data: string; mimeType: string };
  timeoutMs: number;
}): Promise<{ bytes: Uint8Array; mimeType: string; provider: 'gemini'; model: string }> {
  const input = params.referenceImage
    ? [
        { type: 'image', data: params.referenceImage.data, mime_type: params.referenceImage.mimeType },
        { type: 'text', text: params.prompt },
      ]
    : params.prompt;

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': params.apiKey },
    body: JSON.stringify({
      model: params.model,
      input,
      response_format: { type: 'image', aspect_ratio: params.aspectRatio },
      store: false,
    }),
    signal: AbortSignal.timeout(params.timeoutMs),
  });
  const json = (await res.json().catch(() => ({}))) as {
    output_image?: { data?: string; mime_type?: string };
    steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; mime_type?: string }> }>;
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
  if (!b64) throw Object.assign(new Error('No image data returned.'), { status: 502 });
  return { bytes: base64ToUint8Array(b64), mimeType: mime, provider: 'gemini', model: params.model };
}

async function runHfImage(params: {
  token: string;
  model: string;
  prompt: string;
  width: number;
  height: number;
  mode: string;
  referenceImage?: { data: string; mimeType: string };
  timeoutMs: number;
}): Promise<{ bytes: Uint8Array; mimeType: string; provider: 'huggingface'; model: string }> {
  const client = new InferenceClient(params.token);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const isEdit = Boolean(params.referenceImage) && params.mode !== 'remove_bg';
    const effectiveModel = params.mode === 'remove_bg'
      ? 'briaai/RMBG-2.0'
      : isEdit
        ? 'black-forest-labs/FLUX.1-Kontext-dev'
        : params.model;
    const blob = isEdit && params.referenceImage
      ? await client.imageToImage(
          {
            provider: 'auto',
            model: effectiveModel,
            inputs: new Blob([base64ToUint8Array(params.referenceImage.data)], { type: params.referenceImage.mimeType }),
            parameters: { prompt: params.prompt },
          },
          { signal: controller.signal },
        )
      : await client.textToImage(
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
    const mimeType = (blob.type || 'image/png').split(';')[0];
    if (!mimeType.startsWith('image/')) throw Object.assign(new Error('Non-image response.'), { status: 502 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength < 64) throw Object.assign(new Error('Empty image output.'), { status: 502 });
    return { bytes, mimeType, provider: 'huggingface', model: effectiveModel };
  } catch (err) {
    const e = err as { httpResponse?: { status?: number; body?: { error?: string } }; message?: string };
    throw Object.assign(new Error(e?.httpResponse?.body?.error || e?.message || 'Fallback error'), {
      status: e?.httpResponse?.status || 502,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function executeJobInBackground(
  admin: ReturnType<typeof import('../_shared/imageCore.ts').createAdminClient> extends infer T ? Exclude<T, null> : never,
  input: JobWorkInput,
) {
  const startedAt = new Date().toISOString();
  await admin
    .from('image_jobs')
    .update({ status: 'processing', started_at: startedAt, attempts: 1 })
    .eq('id', input.jobId)
    .eq('user_id', input.userId);

  const dims = getDimensions(input.aspectRatio);
  const saveResult = async (res: {
    bytes: Uint8Array;
    mimeType: string;
    width: number;
    height: number;
    provider: string;
    model: string;
    mode: string;
    title?: string;
    source?: string;
    license?: string;
    photoUrl?: string;
    queryUsed?: string;
    translatedPrompt?: string;
  }) => {
    const imageId = crypto.randomUUID();
    const ext = extFromMime(res.mimeType);
    const storagePath = `${input.userId}/${imageId}.${ext}`;
    const { error: uploadErr } = await admin.storage
      .from(IMAGE_BUCKET)
      .upload(storagePath, res.bytes, { contentType: res.mimeType, upsert: false });

    let signedUrl = '';
    if (!uploadErr) {
      const { data: signed } = await admin.storage
        .from(IMAGE_BUCKET)
        .createSignedUrl(storagePath, 60 * 60 * 24);
      signedUrl = signed?.signedUrl || '';
    }

    const { data: genRow } = await admin
      .from('image_generations')
      .insert({
        id: imageId,
        user_id: input.userId,
        job_id: input.jobId,
        prompt: input.rawPrompt.slice(0, 4000),
        provider: res.provider,
        model: res.model,
        image_url: signedUrl,
        storage_path: uploadErr ? '' : storagePath,
        aspect_ratio: input.aspectRatio,
        quality: input.quality,
        style: input.style,
        mode: res.mode,
        width: res.width,
        height: res.height,
        source_label: res.source || null,
        license: res.license || null,
        photo_url: res.photoUrl || null,
        query_used: res.queryUsed || null,
        status: 'completed',
      })
      .select('id')
      .single();

    await admin.from('image_provider_usage').insert({
      user_id: input.userId,
      provider: res.provider,
      model: res.model,
      request_status: 'success',
      http_status: 200,
    });

    await admin
      .from('image_jobs')
      .update({
        status: 'completed',
        provider_used: res.provider,
        model_used: res.model,
        translated_prompt: res.translatedPrompt || res.queryUsed || null,
        result_image_id: genRow?.id || null,
        result_payload: {
          mimeType: res.mimeType,
          data: signedUrl ? undefined : uint8ArrayToBase64(res.bytes),
          imageUrl: signedUrl || null,
          width: res.width,
          height: res.height,
          provider: res.provider,
          model: res.model,
          aspectRatio: input.aspectRatio,
          quality: input.quality,
          style: input.style,
          mode: res.mode,
          title: res.title || null,
          source: res.source || null,
          license: res.license || null,
          photoUrl: res.photoUrl || null,
          queryUsed: res.queryUsed || null,
        },
        completed_at: new Date().toISOString(),
      })
      .eq('id', input.jobId)
      .eq('user_id', input.userId);
  };

  try {
    // 1. Watermark-free real photo discovery (explicit discover or real-photo auto-routing)
    const tryDiscover =
      input.jobType === 'discover' ||
      (input.preferFreePhoto &&
        input.jobType === 'generate' &&
        !input.referenceImage &&
        shouldPreferFreePhotoSearch({ rawPrompt: input.rawPrompt, style: input.style, mode: input.jobType }));

    if (tryDiscover) {
      const photo = await discoverFreeWatermarkFreePhotoDeno({
        query: input.rawPrompt,
        aspectRatio: input.aspectRatio,
        excludeUrls: input.excludeUrls,
      });
      if (photo) {
        await saveResult({
          bytes: photo.bytes,
          mimeType: photo.mimeType,
          width: photo.width,
          height: photo.height,
          provider: 'free_photo',
          model: photo.source,
          mode: 'search',
          title: photo.title,
          source: photo.source,
          license: photo.license,
          photoUrl: photo.photoUrl,
          queryUsed: photo.queryUsed,
        });
        return;
      }
      if (input.jobType === 'discover') {
        throw Object.assign(
          new Error('No matching watermark-free photo found for that search. Try simpler keywords or switch to Create.'),
          { code: 'not_found' },
        );
      }
    }

    // 2. AI generation provider fallback chain: gemini -> huggingface -> pollinations (free keyless)
    const geminiKey = getEnvSecret('GEMINI_API_KEY');
    const hfToken = getEnvSecret('HF_TOKEN');
    const errors: string[] = [];
    let attemptCount = 1;

    if (geminiKey && input.jobType !== 'remove_bg') {
      try {
        const res = await runGeminiImage({
          apiKey: geminiKey,
          model: sanitizeModelId(getEnvSecret('GEMINI_IMAGE_MODEL'), 'gemini-3.1-flash-lite-image'),
          prompt: input.prompt,
          aspectRatio: input.aspectRatio,
          referenceImage: input.referenceImage,
          timeoutMs: 40_000,
        });
        await saveResult({ ...res, width: dims.width, height: dims.height, mode: input.referenceImage ? 'edit' : input.jobType });
        return;
      } catch (err) {
        const status = (err as { status?: number })?.status || 502;
        const c = classifyUpstreamFailure(status, err instanceof Error ? err.message : String(err));
        errors.push(c.publicMessage);
        attemptCount++;
        await admin.from('image_provider_usage').insert({
          user_id: input.userId,
          provider: 'gemini',
          model: 'gemini-3.1-flash-lite-image',
          request_status: c.usageStatus,
          http_status: status,
        });
      }
    }

    if (hfToken) {
      await admin.from('image_jobs').update({ attempts: attemptCount }).eq('id', input.jobId).eq('user_id', input.userId);
      try {
        const res = await runHfImage({
          token: hfToken,
          model: sanitizeModelId(getEnvSecret('HF_IMAGE_MODEL'), 'black-forest-labs/FLUX.1-schnell'),
          prompt: input.prompt,
          width: dims.width,
          height: dims.height,
          mode: input.jobType,
          referenceImage: input.referenceImage,
          timeoutMs: 45_000,
        });
        await saveResult({ ...res, width: dims.width, height: dims.height, mode: input.referenceImage ? 'edit' : input.jobType });
        return;
      } catch (err) {
        const status = (err as { status?: number })?.status || 502;
        const c = classifyUpstreamFailure(status, err instanceof Error ? err.message : String(err));
        errors.push(c.publicMessage);
        attemptCount++;
        await admin.from('image_provider_usage').insert({
          user_id: input.userId,
          provider: 'huggingface',
          model: 'black-forest-labs/FLUX.1-schnell',
          request_status: c.usageStatus,
          http_status: status,
        });
      }
    }

    if (!input.referenceImage && input.jobType !== 'remove_bg') {
      await admin.from('image_jobs').update({ attempts: attemptCount }).eq('id', input.jobId).eq('user_id', input.userId);
      const freeOut = await generatePollinationsImageDeno({
        rawPrompt: input.rawPrompt,
        style: input.style,
        aspectRatio: input.aspectRatio,
        timeoutMs: 35_000,
      });
      await saveResult({
        bytes: freeOut.bytes,
        mimeType: freeOut.mimeType,
        width: freeOut.width,
        height: freeOut.height,
        provider: 'pollinations',
        model: 'default-free',
        mode: 'generate',
        translatedPrompt: freeOut.translatedPrompt,
      });
      return;
    }

    throw new Error(errors.join(' ') || 'No configured provider can process this image request right now.');
  } catch (err) {
    const code = (err as { code?: string })?.code || 'job_failed';
    await admin
      .from('image_jobs')
      .update({
        status: 'failed',
        error_code: code,
        error_message: scrubErrorMessage(err),
        completed_at: new Date().toISOString(),
      })
      .eq('id', input.jobId)
      .eq('user_id', input.userId);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: getCorsHeaders(req) });

  const auth = await authenticateRequest(req);
  if ('error' in auth) return auth.error;
  const { userId, admin } = auth;
  const url = new URL(req.url);

  if (req.method === 'GET') {
    const id = url.searchParams.get('id')?.trim() || '';
    if (id) {
      if (!isValidUuid(id)) return jsonResponse({ error: 'Invalid job ID.' }, 400, req);
      const { data: job, error } = await admin
        .from('image_jobs')
        .select('id,job_type,status,prompt,translated_prompt,aspect_ratio,style,quality,provider_used,model_used,attempts,result_image_id,result_payload,error_code,error_message,started_at,completed_at,created_at,updated_at')
        .eq('id', id)
        .eq('user_id', userId)
        .maybeSingle();
      if (error) return jsonResponse({ error: 'Could not read job status.' }, 500, req);
      if (!job) return jsonResponse({ error: 'Job not found.' }, 404, req);
      return jsonResponse({ job }, 200, req);
    }

    const { data: jobs, error } = await admin
      .from('image_jobs')
      .select('id,job_type,status,prompt,aspect_ratio,style,quality,provider_used,model_used,attempts,result_image_id,result_payload,error_code,error_message,started_at,completed_at,created_at,updated_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) return jsonResponse({ error: 'Could not list jobs.' }, 500, req);
    return jsonResponse({ jobs: jobs || [] }, 200, req);
  }

  if (req.method === 'DELETE') {
    const id = url.searchParams.get('id')?.trim() || '';
    if (!isValidUuid(id)) return jsonResponse({ error: 'Invalid job ID.' }, 400, req);
    const { error } = await admin
      .from('image_jobs')
      .delete()
      .eq('id', id)
      .eq('user_id', userId);
    if (error) return jsonResponse({ error: 'Could not delete job.' }, 500, req);
    return jsonResponse({ deleted: true, id }, 200, req);
  }

  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, req);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, req);
  }

  const rawPrompt = typeof body.rawPrompt === 'string' && body.rawPrompt.trim()
    ? body.rawPrompt.trim().slice(0, 2000)
    : typeof body.prompt === 'string'
      ? body.prompt.trim().slice(0, 2000)
      : '';
  const prompt = typeof body.prompt === 'string' && body.prompt.trim()
    ? body.prompt.trim().slice(0, 3500)
    : rawPrompt;
  if (!rawPrompt) return jsonResponse({ error: 'Please describe the image you want.' }, 400, req);

  const rawType = typeof body.jobType === 'string' ? body.jobType : typeof body.mode === 'string' ? body.mode : 'generate';
  const jobType = rawType === 'search' ? 'discover' : ALLOWED_JOB_TYPES.has(rawType) ? rawType : 'generate';
  const aspectRatio = typeof body.aspectRatio === 'string' && ALLOWED_ASPECT_RATIOS.has(body.aspectRatio) ? body.aspectRatio : '1:1';
  const quality = typeof body.quality === 'string' && ALLOWED_QUALITIES.has(body.quality) ? body.quality : 'standard';
  const style = typeof body.style === 'string' ? body.style.trim().slice(0, 40) : 'photorealistic';
  const excludeUrls = Array.isArray(body.excludeUrls)
    ? body.excludeUrls.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 24)
    : [];

  let referenceImage: { data: string; mimeType: string } | undefined;
  if (body.referenceImage && typeof body.referenceImage === 'object') {
    const ref = body.referenceImage as { data?: unknown; mimeType?: unknown };
    const mime = typeof ref.mimeType === 'string' ? ref.mimeType.trim() : '';
    const data = typeof ref.data === 'string' ? ref.data.trim() : '';
    if (!ALLOWED_MIMES.has(mime) || !data || Math.floor((data.length * 3) / 4) > MAX_REF_IMAGE_BYTES) {
      return jsonResponse({ error: 'Invalid reference image (PNG, JPEG, or WebP up to 7 MB).' }, 400, req);
    }
    referenceImage = { data, mimeType: mime };
  }

  // Per-user burst rate limit tracked in DB
  const burstSince = new Date(Date.now() - PER_USER_BURST_WINDOW_SEC * 1000).toISOString();
  const { count: recentCalls } = await admin
    .from('image_provider_usage')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', burstSince);
  if (typeof recentCalls === 'number' && recentCalls >= PER_USER_BURST_MAX) {
    return jsonResponse({ error: 'Too many image requests right now. Please wait a moment.' }, 429, req);
  }

  const { data: createdJob, error: insertErr } = await admin
    .from('image_jobs')
    .insert({
      user_id: userId,
      job_type: jobType,
      status: 'pending',
      prompt: rawPrompt,
      aspect_ratio: aspectRatio,
      style,
      quality,
      requested_provider: typeof body.provider === 'string' ? body.provider.slice(0, 40) : null,
      exclude_urls: excludeUrls,
    })
    .select('id,job_type,status,prompt,aspect_ratio,style,quality,created_at,updated_at')
    .single();

  if (insertErr || !createdJob?.id) {
    return jsonResponse({ error: 'Could not enqueue image job.' }, 500, req);
  }

  const workPromise = executeJobInBackground(admin, {
    jobId: createdJob.id,
    userId,
    jobType,
    prompt,
    rawPrompt,
    aspectRatio,
    style,
    quality,
    preferFreePhoto: Boolean(body.preferFreePhoto),
    excludeUrls,
    referenceImage,
  });

  if (typeof EdgeRuntime !== 'undefined' && typeof EdgeRuntime?.waitUntil === 'function') {
    EdgeRuntime.waitUntil(workPromise);
    return jsonResponse({ job: createdJob }, 202, req);
  }

  // Fallback for local/non-waitUntil runtimes: run inline and return final state
  await workPromise;
  const { data: finished } = await admin
    .from('image_jobs')
    .select('id,job_type,status,prompt,translated_prompt,aspect_ratio,style,quality,provider_used,model_used,attempts,result_image_id,result_payload,error_code,error_message,started_at,completed_at,created_at,updated_at')
    .eq('id', createdJob.id)
    .eq('user_id', userId)
    .maybeSingle();
  return jsonResponse({ job: finished || createdJob }, 200, req);
});
