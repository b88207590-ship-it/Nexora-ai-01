// Supabase Edge Function: image-discover
// Deploy: supabase functions deploy image-discover
// Server-side watermark-free photo discovery (Openverse + Wikimedia Commons) with Auth, RLS & Storage persistence.
// Never scrapes Pinterest or exposes keys to the frontend.

import {
  ALLOWED_ASPECT_RATIOS,
  authenticateRequest,
  discoverFreeWatermarkFreePhotoDeno,
  extFromMime,
  getCorsHeaders,
  IMAGE_BUCKET,
  jsonResponse,
  PER_USER_BURST_MAX,
  PER_USER_BURST_WINDOW_SEC,
  uint8ArrayToBase64,
} from '../_shared/imageCore.ts';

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
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400, req);
  }

  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 300) : '';
  if (!query) {
    return jsonResponse({ error: 'Please describe the photo you want to find.' }, 400, req);
  }

  const aspectRatio =
    typeof body.aspectRatio === 'string' && ALLOWED_ASPECT_RATIOS.has(body.aspectRatio)
      ? body.aspectRatio
      : '1:1';
  const excludeUrls = Array.isArray(body.excludeUrls)
    ? body.excludeUrls.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 24)
    : [];

  // Per-user burst rate limit tracked in DB
  const burstSince = new Date(Date.now() - PER_USER_BURST_WINDOW_SEC * 1000).toISOString();
  const { count: recentCalls } = await admin
    .from('image_provider_usage')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', burstSince);
  if (typeof recentCalls === 'number' && recentCalls >= PER_USER_BURST_MAX) {
    return jsonResponse(
      { error: 'Too many photo requests in a short window. Please wait a moment.', kind: 'rate_limit' },
      429,
      req,
    );
  }

  const photo = await discoverFreeWatermarkFreePhotoDeno({ query, aspectRatio, excludeUrls });
  if (!photo) {
    await admin.from('image_provider_usage').insert({
      user_id: userId,
      provider: 'free_photo',
      model: 'openverse-wikimedia',
      request_status: 'failed',
      http_status: 404,
    });
    return jsonResponse(
      { error: 'No matching watermark-free photo was found. Try simpler keywords or switch to Create.' },
      404,
      req,
    );
  }

  // Persist to private Supabase Storage (<auth.uid()>/<id>.<ext>)
  const id = crypto.randomUUID();
  const ext = extFromMime(photo.mimeType);
  const storagePath = `${userId}/${id}.${ext}`;
  const { error: uploadErr } = await admin.storage
    .from(IMAGE_BUCKET)
    .upload(storagePath, photo.bytes, { contentType: photo.mimeType, upsert: false });

  let signedUrl = '';
  if (!uploadErr) {
    const { data: signed } = await admin.storage
      .from(IMAGE_BUCKET)
      .createSignedUrl(storagePath, 60 * 60 * 24);
    signedUrl = signed?.signedUrl || '';
  }

  await admin.from('image_provider_usage').insert({
    user_id: userId,
    provider: 'free_photo',
    model: photo.source,
    request_status: 'success',
    http_status: 200,
  });

  const { data: record, error: insertErr } = await admin
    .from('image_generations')
    .insert({
      id,
      user_id: userId,
      prompt: query.slice(0, 4000),
      provider: 'free_photo',
      model: photo.source,
      image_url: signedUrl,
      storage_path: uploadErr ? '' : storagePath,
      aspect_ratio: aspectRatio,
      quality: 'standard',
      style: 'photorealistic',
      mode: 'search',
      width: photo.width,
      height: photo.height,
      source_label: photo.source,
      license: photo.license,
      photo_url: photo.photoUrl,
      query_used: photo.queryUsed,
      status: 'completed',
    })
    .select()
    .single();

  if (insertErr && !uploadErr) {
    await admin.storage.from(IMAGE_BUCKET).remove([storagePath]).catch(() => {});
  }

  return jsonResponse(
    {
      mimeType: photo.mimeType,
      data: uint8ArrayToBase64(photo.bytes),
      width: photo.width,
      height: photo.height,
      title: photo.title,
      source: photo.source,
      license: photo.license,
      queryUsed: photo.queryUsed,
      photoUrl: photo.photoUrl,
      provider: 'free_photo',
      model: photo.source,
      aspectRatio,
      quality: 'standard',
      style: 'photorealistic',
      mode: 'search',
      imageUrl: signedUrl || null,
      record: record || null,
    },
    200,
    req,
  );
});
