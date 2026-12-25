// Supabase Edge Function: image-delete
// Deploy: supabase functions deploy image-delete
// Deletes an image record and its private Storage object strictly for the owning authenticated user.

import {
  authenticateRequest,
  CORS_HEADERS,
  IMAGE_BUCKET,
  isValidUuid,
  jsonResponse,
} from '../_shared/imageCore.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'DELETE' && req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const auth = await authenticateRequest(req);
  if ('error' in auth) return auth.error;
  const { userId, admin } = auth;

  let imageId = '';
  const url = new URL(req.url);
  imageId = url.searchParams.get('id') || '';
  if (!imageId && (req.method === 'POST' || req.method === 'DELETE')) {
    const body = (await req.json().catch(() => ({}))) as { id?: unknown };
    if (typeof body.id === 'string') imageId = body.id;
  }

  if (!isValidUuid(imageId)) {
    return jsonResponse({ error: 'Invalid image identifier.' }, 400);
  }

  const { data: existing, error: fetchErr } = await admin
    .from('image_generations')
    .select('id,user_id,storage_path')
    .eq('id', imageId)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchErr || !existing) {
    return jsonResponse({ error: 'Image not found or access denied.' }, 404);
  }

  if (existing.storage_path && String(existing.storage_path).startsWith(`${userId}/`)) {
    await admin.storage.from(IMAGE_BUCKET).remove([existing.storage_path]).catch(() => {});
  }

  const { error: delErr } = await admin
    .from('image_generations')
    .delete()
    .eq('id', imageId)
    .eq('user_id', userId);

  if (delErr) {
    return jsonResponse({ error: 'Could not delete image record.' }, 500);
  }

  return jsonResponse({ deleted: true, id: imageId });
});
