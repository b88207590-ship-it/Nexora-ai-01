import crypto from 'node:crypto';
import type {
  ImageAspectRatio,
  ImageMode,
  ImageProviderId,
  ImageQualityId as ImageQuality,
  ImageStyleId as ImageStylePreset,
} from './types.ts';

export type ImageJobType = 'discover' | 'generate' | 'edit' | 'variation' | 'enhance' | 'remove_bg';
export type ImageJobStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface ImageJobResultItem {
  mimeType: string;
  data: string;
  width: number;
  height: number;
  provider: string;
  model: string;
  aspectRatio: ImageAspectRatio;
  quality: ImageQuality;
  style: ImageStylePreset;
  mode: ImageMode | 'search';
  title?: string | null;
  source?: string | null;
  license?: string | null;
  photoUrl?: string | null;
  queryUsed?: string | null;
  storedId?: string | null;
  imageUrl?: string | null;
  fallbackFrom?: string | null;
  fallbackNotice?: string | null;
}

export interface ImageJobRecord {
  id: string;
  ownerKey: string;
  job_type: ImageJobType;
  status: ImageJobStatus;
  prompt: string;
  translated_prompt: string | null;
  aspect_ratio: ImageAspectRatio;
  style: ImageStylePreset;
  quality: ImageQuality;
  variations: number;
  provider_used: string | null;
  model_used: string | null;
  attempts: number;
  result_payload: {
    images: ImageJobResultItem[];
    mimeType: string;
    data: string;
    width: number;
    height: number;
    provider: string;
    model: string;
    aspectRatio: ImageAspectRatio;
    quality: ImageQuality;
    style: ImageStylePreset;
    mode: ImageMode | 'search';
    title?: string | null;
    source?: string | null;
    license?: string | null;
    photoUrl?: string | null;
    queryUsed?: string | null;
    imageUrl?: string | null;
    storedId?: string | null;
    fallbackFrom?: string | null;
    fallbackNotice?: string | null;
  } | null;
  error_code: string | null;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type PublicImageJob = Omit<ImageJobRecord, 'ownerKey'>;

export interface EnqueueImageJobInput {
  ownerKey: string;
  jobType: ImageJobType;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  style: ImageStylePreset;
  quality: ImageQuality;
  variations: number;
}

const MAX_JOBS_TOTAL = 80;
const JOB_TTL_MS = 30 * 60 * 1000;

export function toPublicImageJob(job: ImageJobRecord): PublicImageJob {
  const { ownerKey: _omit, ...pub } = job;
  return pub;
}

export class BackendImageJobQueue {
  private readonly jobs = new Map<string, ImageJobRecord>();
  private readonly controllers = new Map<string, AbortController>();

  private pruneExpired(nowMs = Date.now()): void {
    for (const [id, job] of this.jobs.entries()) {
      const updated = Date.parse(job.updated_at);
      if (
        (job.status === 'completed' || job.status === 'failed') &&
        Number.isFinite(updated) &&
        nowMs - updated > JOB_TTL_MS
      ) {
        this.jobs.delete(id);
        this.controllers.delete(id);
      }
    }
    if (this.jobs.size <= MAX_JOBS_TOTAL) return;
    const sorted = [...this.jobs.values()].sort(
      (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
    );
    for (const old of sorted) {
      if (this.jobs.size <= MAX_JOBS_TOTAL) break;
      if (old.status === 'processing') continue;
      this.jobs.delete(old.id);
      this.controllers.delete(old.id);
    }
  }

  enqueue(input: EnqueueImageJobInput): { job: PublicImageJob; signal: AbortSignal } {
    this.pruneExpired();
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const controller = new AbortController();
    const record: ImageJobRecord = {
      id,
      ownerKey: input.ownerKey,
      job_type: input.jobType,
      status: 'pending',
      prompt: input.prompt,
      translated_prompt: null,
      aspect_ratio: input.aspectRatio,
      style: input.style,
      quality: input.quality,
      variations: input.variations,
      provider_used: null,
      model_used: null,
      attempts: 0,
      result_payload: null,
      error_code: null,
      error_message: null,
      started_at: null,
      completed_at: null,
      created_at: now,
      updated_at: now,
    };
    this.jobs.set(id, record);
    this.controllers.set(id, controller);
    return { job: toPublicImageJob(record), signal: controller.signal };
  }

  markProcessing(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status === 'failed') return false;
    const now = new Date().toISOString();
    job.status = 'processing';
    job.started_at = now;
    job.updated_at = now;
    job.attempts += 1;
    return true;
  }

  complete(
    id: string,
    payload: NonNullable<ImageJobRecord['result_payload']>,
  ): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status === 'failed') return false;
    const now = new Date().toISOString();
    job.status = 'completed';
    job.provider_used = payload.provider;
    job.model_used = payload.model;
    job.translated_prompt = payload.queryUsed || null;
    job.result_payload = payload;
    job.completed_at = now;
    job.updated_at = now;
    this.controllers.delete(id);
    return true;
  }

  fail(id: string, errorCode: string, errorMessage: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    const now = new Date().toISOString();
    job.status = 'failed';
    job.error_code = errorCode.slice(0, 60);
    job.error_message = errorMessage.slice(0, 320);
    job.completed_at = now;
    job.updated_at = now;
    this.controllers.delete(id);
    return true;
  }

  getOwned(id: string, ownerKey: string): PublicImageJob | null {
    this.pruneExpired();
    const job = this.jobs.get(id);
    if (!job || job.ownerKey !== ownerKey) return null;
    return toPublicImageJob(job);
  }

  listOwned(ownerKey: string, limit = 20): PublicImageJob[] {
    this.pruneExpired();
    return [...this.jobs.values()]
      .filter((j) => j.ownerKey === ownerKey)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, Math.min(50, Math.max(1, limit)))
      .map(toPublicImageJob);
  }

  cancelAndDeleteOwned(id: string, ownerKey: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.ownerKey !== ownerKey) return false;
    const controller = this.controllers.get(id);
    if (controller) {
      controller.abort(new Error('Job canceled by user.'));
      this.controllers.delete(id);
    }
    this.jobs.delete(id);
    return true;
  }

  getOwnerCounts(ownerKey: string): { pending: number; processing: number; completed: number; failed: number } {
    const counts = { pending: 0, processing: 0, completed: 0, failed: 0 };
    for (const job of this.jobs.values()) {
      if (job.ownerKey !== ownerKey) continue;
      counts[job.status] += 1;
    }
    return counts;
  }
}

export function normalizeJobType(raw: unknown, hasReferenceImage: boolean): ImageJobType {
  if (raw === 'discover' || raw === 'search') return 'discover';
  if (raw === 'remove_bg') return 'remove_bg';
  if (raw === 'enhance') return 'enhance';
  if (hasReferenceImage || raw === 'edit') return 'edit';
  if (raw === 'variation') return 'variation';
  return 'generate';
}

export function buildJobResultFromProvider(params: {
  images: ImageJobResultItem[];
  provider: ImageProviderId | 'free_photo';
  model: string;
}): NonNullable<ImageJobRecord['result_payload']> {
  const first = params.images[0];
  return {
    images: params.images,
    mimeType: first.mimeType,
    data: first.data,
    width: first.width,
    height: first.height,
    provider: params.provider,
    model: params.model,
    aspectRatio: first.aspectRatio,
    quality: first.quality,
    style: first.style,
    mode: first.mode,
    title: first.title || null,
    source: first.source || null,
    license: first.license || null,
    photoUrl: first.photoUrl || null,
    queryUsed: first.queryUsed || null,
    imageUrl: first.imageUrl || null,
    storedId: first.storedId || null,
    fallbackFrom: first.fallbackFrom || null,
    fallbackNotice: first.fallbackNotice || null,
  };
}
