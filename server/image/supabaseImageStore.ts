import crypto from 'node:crypto';
import {
  isSupabaseMemoryConfigured,
  isValidUuid,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import type { VerifiedSupabaseUser } from '../memory/types.ts';
import type {
  GeneratedImageArtifact,
  StoredImageRecord,
} from './types.ts';

export const IMAGE_STORAGE_BUCKET = 'nexora-generated-images';

function getSupabasePublicKey(): string {
  return (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

function getSupabaseApiKeyHeader(): string {
  return (
    getSupabasePublicKey() ||
    (process.env.SUPABASE_SECRET_KEY || '').trim() ||
    (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  );
}

export function isSupabaseImageStorageConfigured(): boolean {
  return isSupabaseMemoryConfigured();
}

function extFromMime(mimeType: string): 'png' | 'jpg' | 'webp' {
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  return 'png';
}

async function createSignedImageUrl(
  user: VerifiedSupabaseUser,
  storagePath: string,
  expiresInSec = 3600 * 24,
): Promise<string> {
  const apiKey = getSupabaseApiKeyHeader();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!apiKey || !storagePath) return '';
  try {
    const res = await fetch(
      `${baseUrl}/storage/v1/object/sign/${IMAGE_STORAGE_BUCKET}/${storagePath.split('/').map(encodeURIComponent).join('/')}`,
      {
        method: 'POST',
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${user.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expiresIn: expiresInSec }),
      },
    );
    if (!res.ok) return '';
    const json = (await res.json()) as { signedURL?: string };
    if (!json.signedURL) return '';
    return `${baseUrl}/storage/v1${json.signedURL}`;
  } catch {
    return '';
  }
}

export async function saveGeneratedImageToSupabase(
  user: VerifiedSupabaseUser,
  artifact: GeneratedImageArtifact,
  prompt: string,
): Promise<{ record: StoredImageRecord | null; error?: string }> {
  const apiKey = getSupabaseApiKeyHeader();
  if (!apiKey) {
    return { record: null, error: 'Supabase storage is not configured.' };
  }
  const baseUrl = resolveSupabaseBaseUrl();
  const id = crypto.randomUUID();
  const ext = extFromMime(artifact.mimeType);
  const storagePath = `${user.userId}/${id}.${ext}`;
  const binary = Buffer.from(artifact.data, 'base64');

  // 1. Upload binary to private Supabase Storage bucket under <userId>/<id>.<ext>
  const uploadRes = await fetch(
    `${baseUrl}/storage/v1/object/${IMAGE_STORAGE_BUCKET}/${storagePath.split('/').map(encodeURIComponent).join('/')}`,
    {
      method: 'POST',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${user.token}`,
        'Content-Type': artifact.mimeType,
        'x-upsert': 'false',
      },
      body: binary,
    },
  );

  if (!uploadRes.ok) {
    const txt = await uploadRes.text().catch(() => '');
    return {
      record: null,
      error: txt.slice(0, 200) || `Storage upload failed (HTTP ${uploadRes.status}).`,
    };
  }

  const signedUrl = await createSignedImageUrl(user, storagePath);

  // 2. Insert metadata row strictly owned by verified user (RLS enforces auth.uid() = user_id)
  const insertRes = await fetch(`${baseUrl}/rest/v1/image_generations`, {
    method: 'POST',
    headers: {
      apikey: apiKey,
      Authorization: `Bearer ${user.token}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({
      id,
      user_id: user.userId,
      image_url: signedUrl,
      storage_path: storagePath,
      prompt: prompt.slice(0, 4000),
      provider: artifact.provider,
      model: artifact.model.slice(0, 120),
      style: artifact.style,
      aspect_ratio: artifact.aspectRatio,
      width: artifact.width,
      height: artifact.height,
      quality: artifact.quality,
      mode: artifact.mode,
      status: 'completed',
    }),
  });

  if (!insertRes.ok) {
    // Clean up orphaned file best-effort
    void fetch(
      `${baseUrl}/storage/v1/object/${IMAGE_STORAGE_BUCKET}/${storagePath.split('/').map(encodeURIComponent).join('/')}`,
      {
        method: 'DELETE',
        headers: { apikey: apiKey, Authorization: `Bearer ${user.token}` },
      },
    ).catch(() => {});
    const txt = await insertRes.text().catch(() => '');
    return {
      record: null,
      error: txt.slice(0, 200) || `Database record insert failed (HTTP ${insertRes.status}).`,
    };
  }

  const rows = (await insertRes.json().catch(() => [])) as StoredImageRecord[];
  const record = rows[0] || null;
  if (record && signedUrl) record.image_url = signedUrl;
  return { record };
}

export async function listUserGeneratedImages(
  user: VerifiedSupabaseUser,
  limit = 24,
  offset = 0,
): Promise<{ items: StoredImageRecord[]; error?: string }> {
  const apiKey = getSupabaseApiKeyHeader();
  if (!apiKey) return { items: [], error: 'Supabase storage is not configured.' };
  const baseUrl = resolveSupabaseBaseUrl();
  const params = new URLSearchParams({
    select:
      'id,user_id,image_url,storage_path,prompt,provider,model,style,aspect_ratio,width,height,quality,mode,status,created_at',
    order: 'created_at.desc',
    limit: String(Math.min(Math.max(limit, 1), 60)),
    offset: String(Math.max(offset, 0)),
  });

  const res = await fetch(`${baseUrl}/rest/v1/image_generations?${params.toString()}`, {
    method: 'GET',
    headers: {
      apikey: apiKey,
      Authorization: `Bearer ${user.token}`,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    return { items: [], error: txt.slice(0, 200) || `Failed to load images (HTTP ${res.status}).` };
  }

  const rows = (await res.json().catch(() => [])) as StoredImageRecord[];
  // Refresh short-lived signed URLs in parallel (bounded to current page)
  const hydrated = await Promise.all(
    rows.map(async (row) => {
      if (row.storage_path) {
        const fresh = await createSignedImageUrl(user, row.storage_path, 3600 * 6);
        if (fresh) return { ...row, image_url: fresh };
      }
      return row;
    }),
  );
  return { items: hydrated };
}

export async function deleteUserGeneratedImage(
  user: VerifiedSupabaseUser,
  imageId: string,
): Promise<{ deleted: boolean; error?: string }> {
  if (!isValidUuid(imageId)) {
    return { deleted: false, error: 'Invalid image ID.' };
  }
  const apiKey = getSupabaseApiKeyHeader();
  if (!apiKey) return { deleted: false, error: 'Supabase storage is not configured.' };
  const baseUrl = resolveSupabaseBaseUrl();

  // Fetch record first to get storage_path while enforcing RLS ownership
  const getRes = await fetch(
    `${baseUrl}/rest/v1/image_generations?id=eq.${encodeURIComponent(imageId)}&select=id,storage_path`,
    {
      method: 'GET',
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${user.token}`,
        Accept: 'application/json',
      },
    },
  );
  if (!getRes.ok) {
    return { deleted: false, error: 'Could not look up generated image.' };
  }
  const rows = (await getRes.json().catch(() => [])) as Array<{ id: string; storage_path?: string }>;
  const target = rows[0];
  if (!target) {
    return { deleted: false, error: 'Image not found or access denied.' };
  }

  if (target.storage_path && target.storage_path.startsWith(`${user.userId}/`)) {
    await fetch(
      `${baseUrl}/storage/v1/object/${IMAGE_STORAGE_BUCKET}/${target.storage_path.split('/').map(encodeURIComponent).join('/')}`,
      {
        method: 'DELETE',
        headers: { apikey: apiKey, Authorization: `Bearer ${user.token}` },
      },
    ).catch(() => {});
  }

  const delRes = await fetch(
    `${baseUrl}/rest/v1/image_generations?id=eq.${encodeURIComponent(imageId)}`,
    {
      method: 'DELETE',
      headers: { apikey: apiKey, Authorization: `Bearer ${user.token}` },
    },
  );
  if (!delRes.ok) {
    return { deleted: false, error: 'Could not delete image record.' };
  }
  return { deleted: true };
}
