// Supabase Edge Function: image-history
// Deploy: supabase functions deploy image-history
// Returns only the authenticated user's own image generations with fresh signed URLs.

import {
  authenticateRequest,
  CORS_HEADERS,
  IMAGE_BUCKET,
  jsonResponse,
} from '../_shared/imageCore.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'GET' && req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const auth = await authenticateRequest(req);
  if ('error' in auth) return auth.error;
  const { userId, admin } = auth;

  const url = new URL(req.url);
  const limit = Math.min(60, Math.max(1, Number(url.searchParams.get('limit')) || 24));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);

  const { data: rows, error } = await admin
    .from('image_generations')
    .select('id,user_id,prompt,provider,model,image_url,storage_path,aspect_ratio,quality,style,mode,width,height,status,error_message,created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    return jsonResponse({ error: 'Could not load image generation history.' }, 500);
  }

  const items = await Promise.all(
    (rows || []).map(async (row) => {
      if (row.storage_path && String(row.storage_path).startsWith(`${userId}/`)) {
        const { data: signed } = await admin.storage
          .from(IMAGE_BUCKET)
          .createSignedUrl(row.storage_path, 60 * 60 * 6);
        if (signed?.signedUrl) {
          return { ...row, image_url: signed.signedUrl };
        }
      }
      return row;
    }),
  );

  return jsonResponse({ items, limit, offset });
});
