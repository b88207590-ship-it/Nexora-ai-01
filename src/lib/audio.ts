/**
 * Audio PCM utilities for NEXORA AI real-time voice sessions.
 * Captures 16kHz mono PCM16 input and plays 24kHz mono PCM16 output gaplessly.
 */

export function float32ToPcm16Base64(input: Float32Array): { base64: string; rms: number } {
  const pcm = new Int16Array(input.length);
  let sumSq = 0;
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    sumSq += s * s;
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, input.length));
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return { base64: btoa(binary), rms };
}

/**
 * Downsamples arbitrary hardware AudioContext rates (common on Android Chrome,
 * which frequently forces 44.1kHz or 48kHz) down to 16kHz mono PCM16 with box
 * averaging so speech recognition stays accurate across all mobile devices.
 */
export function downsampleFloat32ToPcm16Base64(
  input: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = 16000,
): { base64: string; rms: number } {
  if (!sourceSampleRate || sourceSampleRate <= targetSampleRate) {
    return float32ToPcm16Base64(input);
  }
  const ratio = sourceSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const resampled = new Float32Array(outputLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outputLength) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i += 1) {
      accum += input[i];
      count += 1;
    }
    resampled[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return float32ToPcm16Base64(resampled);
}

export function pcm16Base64ToFloat32(base64: string): { samples: Float32Array; rms: number } {
  const binary = atob(base64);
  const byteLen = binary.length;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(byteLen / 2);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(sampleCount);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const val = view.getInt16(i * 2, true) / 0x8000;
    samples[i] = val;
    sumSq += val * val;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, sampleCount));
  return { samples, rms };
}

export class PcmPlaybackQueue {
  private ctx: AudioContext | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private readonly sampleRate = 24000;

  ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      try {
        this.ctx = new AudioContext({ sampleRate: this.sampleRate });
      } catch {
        this.ctx = new AudioContext();
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  enqueue(base64: string): number {
    const ctx = this.ensureContext();
    const { samples, rms } = pcm16Base64ToFloat32(base64);
    if (samples.length === 0) return 0;

    const buffer = ctx.createBuffer(1, samples.length, this.sampleRate);
    buffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    if (this.nextStartTime < now) {
      this.nextStartTime = now + 0.02;
    }
    source.start(this.nextStartTime);
    this.nextStartTime += buffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
    };
    return rms;
  }

  getRemainingPlaybackMs(): number {
    if (!this.ctx || this.ctx.state === 'closed') return 0;
    return Math.max(0, Math.round((this.nextStartTime - this.ctx.currentTime) * 1000));
  }

  isPlaying(): boolean {
    return this.activeSources.size > 0 || this.getRemainingPlaybackMs() > 30;
  }

  stopAll(): void {
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch {
        // Already ended
      }
    }
    this.activeSources.clear();
    if (this.ctx) {
      this.nextStartTime = this.ctx.currentTime;
    }
  }

  dispose(): void {
    this.stopAll();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
    }
    this.ctx = null;
  }
}
