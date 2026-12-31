import type { ImageAspectRatio, ImageStylePreset } from '../types';

export type BackendImageQuality = 'standard' | 'hd' | 'ultra';
export type BackendJobType = 'discover' | 'generate' | 'edit' | 'variation' | 'enhance' | 'remove_bg';
export type BackendJobStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface BackendJobImageItem {
  mimeType: string;
  data?: string;
  imageUrl?: string | null;
  storedId?: string | null;
  width: number;
  height: number;
  provider: string;
  model: string;
  aspectRatio: ImageAspectRatio;
  quality: BackendImageQuality;
  style: ImageStylePreset;
  mode: string;
  title?: string | null;
  source?: string | null;
  license?: string | null;
  photoUrl?: string | null;
  queryUsed?: string | null;
  fallbackFrom?: string | null;
  fallbackNotice?: string | null;
}

export interface BackendImageJob {
  id: string;
  job_type: BackendJobType;
  status: BackendJobStatus;
  prompt: string;
  translated_prompt?: string | null;
  aspect_ratio: ImageAspectRatio;
  style: ImageStylePreset;
  quality: BackendImageQuality;
  provider_used?: string | null;
  model_used?: string | null;
  attempts?: number;
  result_payload?: {
    images?: BackendJobImageItem[];
    mimeType?: string;
    data?: string;
    imageUrl?: string | null;
    storedId?: string | null;
    width?: number;
    height?: number;
    provider?: string;
    model?: string;
    aspectRatio?: ImageAspectRatio;
    quality?: BackendImageQuality;
    style?: ImageStylePreset;
    mode?: string;
    title?: string | null;
    source?: string | null;
    license?: string | null;
    photoUrl?: string | null;
    queryUsed?: string | null;
    fallbackFrom?: string | null;
    fallbackNotice?: string | null;
  } | null;
  error_code?: string | null;
  error_message?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubmitImageJobInput {
  jobType: BackendJobType;
  prompt: string;
  rawPrompt?: string;
  aspectRatio: ImageAspectRatio;
  style: ImageStylePreset;
  quality?: BackendImageQuality;
  variations?: number;
  provider?: string;
  model?: string;
  allowPaidModel?: boolean;
  preferFreePhoto?: boolean;
  forceAi?: boolean;
  excludeUrls?: string[];
  referenceImage?: { data: string; mimeType: string };
  accessToken?: string;
}

function resolveSupabaseEdgeBase(): { baseUrl: string; apikey: string } | null {
  const url = String(import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const apikey = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (!url || !apikey) return null;
  return { baseUrl: `${url}/functions/v1`, apikey };
}

function buildAuthHeaders(accessToken?: string, apikey?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (accessToken?.trim()) headers.Authorization = `Bearer ${accessToken.trim()}`;
  if (apikey) headers.apikey = apikey;
  return headers;
}

// Short cooldown if Supabase Edge Function `image-job` is not yet deployed in the project
let edgeJobsUnavailableUntilMs = 0;
const EDGE_COOLDOWN_MS = 5 * 60_000;

export async function enqueueImageJob(
  input: SubmitImageJobInput,
  signal?: AbortSignal,
): Promise<{ job: BackendImageJob; backend: 'supabase_edge' | 'server_api' }> {
  const { accessToken, ...payload } = input;
  const edge = resolveSupabaseEdgeBase();

  if (edge && accessToken?.trim() && Date.now() > edgeJobsUnavailableUntilMs) {
    try {
      const edgeRes = await fetch(`${edge.baseUrl}/image-job`, {
        method: 'POST',
        headers: buildAuthHeaders(accessToken, edge.apikey),
        body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4_000)]) : AbortSignal.timeout(4_000),
      });
      if (edgeRes.ok || edgeRes.status === 202) {
        const json = (await edgeRes.json()) as { job?: BackendImageJob };
        if (json.job?.id) {
          return { job: json.job, backend: 'supabase_edge' };
        }
      } else if (edgeRes.status === 404 || edgeRes.status >= 500) {
        edgeJobsUnavailableUntilMs = Date.now() + EDGE_COOLDOWN_MS;
      } else {
        const err = (await edgeRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Request rejected (HTTP ${edgeRes.status}).`);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError' && signal?.aborted) throw err;
      edgeJobsUnavailableUntilMs = Date.now() + EDGE_COOLDOWN_MS;
    }
  }

  const res = await fetch('/api/image/jobs', {
    method: 'POST',
    headers: buildAuthHeaders(accessToken),
    body: JSON.stringify(payload),
    signal,
  });
  const json = (await res.json().catch(() => ({}))) as { job?: BackendImageJob; error?: string };
  if (!res.ok || !json.job?.id) {
    throw new Error(json.error || 'Could not start the image job on the server.');
  }
  return { job: json.job, backend: 'server_api' };
}

export async function fetchImageJobStatus(
  jobId: string,
  backend: 'supabase_edge' | 'server_api',
  accessToken?: string,
  signal?: AbortSignal,
): Promise<BackendImageJob> {
  const edge = resolveSupabaseEdgeBase();
  const useEdge = backend === 'supabase_edge' && edge && accessToken?.trim();
  const url = useEdge
    ? `${edge.baseUrl}/image-job?id=${encodeURIComponent(jobId)}`
    : `/api/image/jobs/${encodeURIComponent(jobId)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildAuthHeaders(accessToken, useEdge ? edge.apikey : undefined),
    signal,
  });
  const json = (await res.json().catch(() => ({}))) as { job?: BackendImageJob; error?: string };
  if (!res.ok || !json.job) {
    throw new Error(json.error || 'Could not check job status.');
  }
  return json.job;
}

export async function listRecentImageJobs(
  accessToken?: string,
): Promise<BackendImageJob[]> {
  const res = await fetch('/api/image/jobs', {
    method: 'GET',
    headers: buildAuthHeaders(accessToken),
  });
  if (!res.ok) return [];
  const json = (await res.json().catch(() => ({}))) as { jobs?: BackendImageJob[] };
  return Array.isArray(json.jobs) ? json.jobs : [];
}

export async function cancelBackendImageJob(
  jobId: string,
  backend: 'supabase_edge' | 'server_api' = 'server_api',
  accessToken?: string,
): Promise<void> {
  const edge = resolveSupabaseEdgeBase();
  const useEdge = backend === 'supabase_edge' && edge && accessToken?.trim();
  const url = useEdge
    ? `${edge.baseUrl}/image-job?id=${encodeURIComponent(jobId)}`
    : `/api/image/jobs/${encodeURIComponent(jobId)}`;
  await fetch(url, {
    method: 'DELETE',
    headers: buildAuthHeaders(accessToken, useEdge ? edge.apikey : undefined),
  }).catch(() => {});
}

export async function runImageJobAndWait(
  input: SubmitImageJobInput,
  options?: {
    signal?: AbortSignal;
    onStatus?: (job: BackendImageJob, backend: 'supabase_edge' | 'server_api') => void;
    pollIntervalMs?: number;
    maxWaitMs?: number;
  },
): Promise<{ job: BackendImageJob; backend: 'supabase_edge' | 'server_api' }> {
  const { job: initial, backend } = await enqueueImageJob(input, options?.signal);
  options?.onStatus?.(initial, backend);

  if (initial.status === 'completed' || initial.status === 'failed') {
    return { job: initial, backend };
  }

  const pollMs = options?.pollIntervalMs ?? 750;
  const maxWaitMs = options?.maxWaitMs ?? 70_000;
  const deadline = Date.now() + maxWaitMs;
  let current = initial;

  while (Date.now() < deadline) {
    if (options?.signal?.aborted) {
      void cancelBackendImageJob(initial.id, backend, input.accessToken);
      throw new DOMException('Job canceled.', 'AbortError');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, pollMs);
      options?.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Job canceled.', 'AbortError'));
        },
        { once: true },
      );
    }).catch((err) => {
      void cancelBackendImageJob(initial.id, backend, input.accessToken);
      throw err;
    });

    current = await fetchImageJobStatus(initial.id, backend, input.accessToken, options?.signal);
    options?.onStatus?.(current, backend);
    if (current.status === 'completed' || current.status === 'failed') {
      return { job: current, backend };
    }
  }

  return {
    job: {
      ...current,
      status: 'failed',
      error_code: 'timeout',
      error_message: 'Image job is taking longer than expected. Please check recent jobs shortly.',
    },
    backend,
  };
}
