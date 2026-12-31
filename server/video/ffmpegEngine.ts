import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type {
  VideoColorPreset,
  VideoEditPlan,
  VideoProbeSummary,
  VideoSubtitleCue,
} from './videoEditPlanner.ts';

export const MAX_VIDEO_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
const JOB_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_CONCURRENT_JOBS = 2;

export const ALLOWED_VIDEO_MIME = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
]);

export interface StoredVideoUpload {
  uploadId: string;
  ownerKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  filePath: string;
  probe: VideoProbeSummary;
  createdAtMs: number;
}

export interface VideoJobRecord {
  jobId: string;
  ownerKey: string;
  uploadId: string;
  originalName: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  plan: VideoEditPlan;
  plannerUsed: string;
  plannerLabel: string;
  plannerNote?: string;
  outputPath?: string;
  outputSizeBytes?: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
  createdAtMs: number;
}

/** Strict path-traversal guard ensuring resolved paths stay inside baseDir. */
export function safeJobPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, ...segments);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw new Error('Unsafe file path rejected.');
  }
  return candidate;
}

/** Validates real container magic bytes to prevent spoofed non-video payloads entering FFmpeg. */
export function hasValidVideoMagicBytes(buf: Buffer): boolean {
  if (!buf || buf.length < 12) return false;
  // MP4 / MOV / M4V: bytes 4..7 == "ftyp"
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return true;
  // WebM / Matroska: EBML header 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  return false;
}

export function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName || 'nexora-edit').replace(/\.[^.]+$/, '');
  const clean = base.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  return `${clean || 'nexora-video'}-edited.mp4`;
}

export function formatSrtTimestamp(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function buildSrtContent(subtitles: VideoSubtitleCue[]): string {
  return subtitles
    .map((cue, idx) => {
      const clean = cue.text.replace(/[\r\n]+/g, ' ').trim();
      return `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${clean}\n`;
    })
    .join('\n');
}

function colorPresetFilter(preset: VideoColorPreset): string | null {
  switch (preset) {
    case 'cinematic':
      return 'eq=contrast=1.12:brightness=-0.02:saturation=0.92,colorbalance=rs=-0.03:gs=0.0:bs=0.05:rh=0.06:gh=0.02:bh=-0.04';
    case 'vibrant':
      return 'eq=contrast=1.08:saturation=1.28:brightness=0.02';
    case 'moody':
      return 'eq=contrast=1.18:brightness=-0.05:saturation=0.72,colorbalance=bs=0.06:rs=-0.02';
    case 'bw':
      return 'hue=s=0,eq=contrast=1.14';
    case 'warm':
      return 'colorbalance=rs=0.08:gs=0.02:bs=-0.06:rh=0.05:bh=-0.05,eq=saturation=1.06';
    case 'cool':
      return 'colorbalance=rs=-0.06:bs=0.09:rh=-0.04:bh=0.06,eq=contrast=1.04';
    case 'vintage':
      return 'eq=contrast=0.94:saturation=0.68:brightness=0.03,colorbalance=rs=0.09:gs=0.04:bs=-0.08';
    case 'none':
    default:
      return null;
  }
}

function escapeFfmpegFilterPath(p: string): string {
  // Escape characters special inside ffmpeg filtergraph option values
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function buildAtempoChain(speed: number): string[] {
  const filters: string[] = [];
  let remaining = Math.min(2.0, Math.max(0.5, speed));
  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1.0) > 0.01) {
    filters.push(`atempo=${remaining.toFixed(3)}`);
  }
  return filters;
}

/**
 * Pure, unit-testable builder for safe FFmpeg arguments (always invoked with shell: false).
 */
export function buildFfmpegArgs(input: {
  inputPath: string;
  outputPath: string;
  plan: VideoEditPlan;
  probe: VideoProbeSummary;
  srtPath?: string;
}): string[] {
  const { inputPath, outputPath, plan, probe, srtPath } = input;
  const args: string[] = ['-y', '-hide_banner', '-progress', 'pipe:1', '-nostats'];

  if (plan.trimStartSec > 0) {
    args.push('-ss', String(plan.trimStartSec));
  }
  args.push('-i', inputPath);

  const rawEnd = plan.trimEndSec ?? probe.durationSec;
  const trimmedDuration = Math.max(0.5, rawEnd - plan.trimStartSec);
  if (plan.trimEndSec !== null && plan.trimEndSec < probe.durationSec - 0.05) {
    args.push('-t', String(trimmedDuration.toFixed(2)));
  }

  const vf: string[] = [];

  // Aspect-ratio reframe (always even dimensions for libx264 yuv420p)
  if (plan.aspectRatio === '9:16') {
    vf.push('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920');
  } else if (plan.aspectRatio === '16:9') {
    vf.push('scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720');
  } else if (plan.aspectRatio === '1:1') {
    vf.push('scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080');
  } else {
    vf.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }

  if (plan.enhanceQuality) {
    vf.push('hqdn3d=1.2:1.2:4.5:4.5,unsharp=5:5:0.65:5:5:0.0');
  }

  const color = colorPresetFilter(plan.colorPreset);
  if (color) vf.push(color);

  if (Math.abs(plan.speed - 1.0) > 0.01) {
    vf.push(`setpts=PTS/${plan.speed.toFixed(3)}`);
  }

  const outputDuration = Math.max(0.4, trimmedDuration / Math.max(0.5, plan.speed));
  if (plan.fadeInSec > 0) {
    vf.push(`fade=t=in:st=0:d=${Math.min(plan.fadeInSec, outputDuration / 2).toFixed(2)}`);
  }
  if (plan.fadeOutSec > 0) {
    const d = Math.min(plan.fadeOutSec, outputDuration / 2);
    const st = Math.max(0, outputDuration - d);
    vf.push(`fade=t=out:st=${st.toFixed(2)}:d=${d.toFixed(2)}`);
  }

  if (srtPath && plan.subtitles.length > 0) {
    vf.push(`subtitles='${escapeFfmpegFilterPath(srtPath)}'`);
  }

  args.push('-vf', vf.join(','));

  const shouldIncludeAudio = probe.hasAudio && !plan.muteAudio;
  if (shouldIncludeAudio) {
    const af: string[] = [...buildAtempoChain(plan.speed)];
    if (plan.fadeInSec > 0) {
      af.push(`afade=t=in:st=0:d=${Math.min(plan.fadeInSec, outputDuration / 2).toFixed(2)}`);
    }
    if (plan.fadeOutSec > 0) {
      const d = Math.min(plan.fadeOutSec, outputDuration / 2);
      const st = Math.max(0, outputDuration - d);
      af.push(`afade=t=out:st=${st.toFixed(2)}:d=${d.toFixed(2)}`);
    }
    if (af.length > 0) {
      args.push('-af', af.join(','));
    }
    args.push('-c:a', 'aac', '-b:a', '128k');
  } else {
    args.push('-an');
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outputPath,
  );

  return args;
}

export function probeVideo(filePath: string): Promise<VideoProbeSummary> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { shell: false },
    );

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    proc.on('error', (err) => {
      reject(new Error(`ffprobe unavailable: ${err.message}`));
    });
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim().slice(0, 240) || `ffprobe exited with code ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as {
          format?: { duration?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            duration?: string;
          }>;
        };
        const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
        const videoStream = streams.find((s) => s.codec_type === 'video');
        if (!videoStream) {
          reject(new Error('No video stream found in uploaded file.'));
          return;
        }
        const audioStream = streams.find((s) => s.codec_type === 'audio');
        const dur = Number(parsed.format?.duration || videoStream.duration || 0);
        resolve({
          durationSec: Number.isFinite(dur) && dur > 0 ? Number(dur.toFixed(2)) : 1,
          width: Number(videoStream.width) || 1280,
          height: Number(videoStream.height) || 720,
          hasAudio: Boolean(audioStream),
          codecName: videoStream.codec_name,
        });
      } catch {
        reject(new Error('Could not parse video metadata.'));
      }
    });
  });
}

export class VideoJobManager {
  readonly baseDir: string;
  private readonly uploads = new Map<string, StoredVideoUpload>();
  private readonly jobs = new Map<string, VideoJobRecord>();
  private activeCount = 0;
  private readonly queue: string[] = [];

  constructor(baseDir = path.resolve(process.cwd(), '.nexora-data', 'video-jobs')) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, upload] of this.uploads) {
      if (upload.createdAtMs < cutoff) {
        this.uploads.delete(id);
        void fsp.rm(safeJobPath(this.baseDir, id), { recursive: true, force: true }).catch(() => {});
      }
    }
    for (const [id, job] of this.jobs) {
      if (job.createdAtMs < cutoff && job.status !== 'processing') {
        this.jobs.delete(id);
        if (job.outputPath) {
          void fsp.rm(path.dirname(job.outputPath), { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  }

  async storeUpload(input: {
    ownerKey: string;
    originalName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<StoredVideoUpload> {
    this.pruneExpired();
    if (!input.buffer || input.buffer.length === 0) {
      throw new Error('Uploaded video is empty.');
    }
    if (input.buffer.length > MAX_VIDEO_UPLOAD_BYTES) {
      throw new Error('Video exceeds the 50 MB upload limit.');
    }
    if (!hasValidVideoMagicBytes(input.buffer)) {
      throw new Error('Invalid video file format. Please upload a valid MP4, MOV, or WebM video.');
    }

    const mime = (input.mimeType || 'video/mp4').split(';')[0].trim().toLowerCase();
    const ext = mime === 'video/webm' ? '.webm' : mime === 'video/quicktime' ? '.mov' : '.mp4';
    const uploadId = `vid_${crypto.randomBytes(10).toString('hex')}`;
    const dir = safeJobPath(this.baseDir, uploadId);
    await fsp.mkdir(dir, { recursive: true });
    const filePath = safeJobPath(dir, `source${ext}`);
    await fsp.writeFile(filePath, input.buffer);

    let probe: VideoProbeSummary;
    try {
      probe = await probeVideo(filePath);
    } catch (err) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }

    const record: StoredVideoUpload = {
      uploadId,
      ownerKey: input.ownerKey,
      originalName: path.basename(input.originalName || `video${ext}`).slice(0, 120),
      mimeType: ALLOWED_VIDEO_MIME.has(mime) ? mime : 'video/mp4',
      sizeBytes: input.buffer.length,
      filePath,
      probe,
      createdAtMs: Date.now(),
    };
    this.uploads.set(uploadId, record);
    return record;
  }

  getUpload(uploadId: string, ownerKey: string): StoredVideoUpload | null {
    const rec = this.uploads.get(uploadId);
    if (!rec || rec.ownerKey !== ownerKey) return null;
    return rec;
  }

  createJob(input: {
    upload: StoredVideoUpload;
    plan: VideoEditPlan;
    plannerUsed: string;
    plannerLabel: string;
    plannerNote?: string;
  }): VideoJobRecord {
    this.pruneExpired();
    const jobId = `vjob_${crypto.randomBytes(10).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const job: VideoJobRecord = {
      jobId,
      ownerKey: input.upload.ownerKey,
      uploadId: input.upload.uploadId,
      originalName: input.upload.originalName,
      status: 'queued',
      progress: 0,
      plan: input.plan,
      plannerUsed: input.plannerUsed,
      plannerLabel: input.plannerLabel,
      plannerNote: input.plannerNote,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdAtMs: Date.now(),
    };
    this.jobs.set(jobId, job);
    this.queue.push(jobId);
    this.drainQueue();
    return job;
  }

  getJob(jobId: string, ownerKey: string): VideoJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job || job.ownerKey !== ownerKey) return null;
    return job;
  }

  /** Resolves strictly confined completed MP4 path for an authorized owner. */
  getDownloadPath(jobId: string, ownerKey: string): { filePath: string; filename: string } | null {
    const job = this.getJob(jobId, ownerKey);
    if (!job || job.status !== 'completed' || !job.outputPath) return null;
    const resolved = path.resolve(job.outputPath);
    if (!resolved.startsWith(this.baseDir + path.sep) || !fs.existsSync(resolved)) {
      return null;
    }
    return { filePath: resolved, filename: sanitizeDownloadFilename(job.originalName) };
  }

  private drainQueue(): void {
    while (this.activeCount < MAX_CONCURRENT_JOBS && this.queue.length > 0) {
      const nextId = this.queue.shift()!;
      const job = this.jobs.get(nextId);
      if (!job) continue;
      this.activeCount += 1;
      void this.runJob(job).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drainQueue();
      });
    }
  }

  private async runJob(job: VideoJobRecord): Promise<void> {
    const upload = this.uploads.get(job.uploadId);
    if (!upload) {
      job.status = 'failed';
      job.error = 'Source video expired or was removed. Please upload the video again.';
      job.updatedAt = new Date().toISOString();
      return;
    }

    job.status = 'processing';
    job.progress = 5;
    job.updatedAt = new Date().toISOString();

    const jobDir = safeJobPath(this.baseDir, job.jobId);
    await fsp.mkdir(jobDir, { recursive: true });
    const outputPath = safeJobPath(jobDir, 'output.mp4');

    let srtPath: string | undefined;
    if (job.plan.subtitles.length > 0) {
      srtPath = safeJobPath(jobDir, 'captions.srt');
      await fsp.writeFile(srtPath, buildSrtContent(job.plan.subtitles), 'utf8');
    }

    const args = buildFfmpegArgs({
      inputPath: upload.filePath,
      outputPath,
      plan: job.plan,
      probe: upload.probe,
      srtPath,
    });

    const expectedDurationSec = Math.max(
      0.5,
      ((job.plan.trimEndSec ?? upload.probe.durationSec) - job.plan.trimStartSec) /
        Math.max(0.5, job.plan.speed),
    );

    await new Promise<void>((resolve) => {
      const proc = spawn('ffmpeg', args, { shell: false });
      let stderrTail = '';
      let stdoutBuf = '';

      proc.stdout.on('data', (chunk) => {
        stdoutBuf += String(chunk);
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('out_time_us=')) {
            const us = Number(line.slice(12).trim());
            if (Number.isFinite(us) && us >= 0) {
              const sec = us / 1_000_000;
              const pct = Math.min(98, Math.max(5, Math.round((sec / expectedDurationSec) * 100)));
              job.progress = pct;
              job.updatedAt = new Date().toISOString();
            }
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-1200);
      });

      proc.on('error', (err) => {
        job.status = 'failed';
        job.error = `FFmpeg could not start: ${err.message}`;
        job.updatedAt = new Date().toISOString();
        resolve();
      });

      proc.on('close', async (code) => {
        if (code !== 0) {
          job.status = 'failed';
          job.error = `Video rendering failed (code ${code}). ${stderrTail.split('\n').slice(-3).join(' ').trim().slice(0, 240)}`;
          job.updatedAt = new Date().toISOString();
          resolve();
          return;
        }
        try {
          const stat = await fsp.stat(outputPath);
          if (stat.size < 1024) {
            throw new Error('Rendered video output was unexpectedly empty.');
          }
          job.outputPath = outputPath;
          job.outputSizeBytes = stat.size;
          job.progress = 100;
          job.status = 'completed';
          job.updatedAt = new Date().toISOString();
        } catch (err) {
          job.status = 'failed';
          job.error = err instanceof Error ? err.message : 'Rendered video could not be saved.';
          job.updatedAt = new Date().toISOString();
        }
        resolve();
      });
    });
  }

  publicView(job: VideoJobRecord) {
    return {
      jobId: job.jobId,
      uploadId: job.uploadId,
      originalName: job.originalName,
      status: job.status,
      progress: job.progress,
      plan: job.plan,
      plannerUsed: job.plannerUsed,
      plannerLabel: job.plannerLabel,
      plannerNote: job.plannerNote,
      outputSizeBytes: job.outputSizeBytes,
      downloadUrl: job.status === 'completed' ? `/api/video/jobs/${job.jobId}/download` : undefined,
      previewUrl: job.status === 'completed' ? `/api/video/jobs/${job.jobId}/download?inline=1` : undefined,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }
}

export const sharedVideoJobManager = new VideoJobManager();
