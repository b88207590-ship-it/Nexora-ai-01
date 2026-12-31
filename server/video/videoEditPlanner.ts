import { DEFAULT_ADAPTERS, type ProviderAdapter } from '../ai/adapters.ts';
import type { ProviderRegistryState } from '../ai/routerState.ts';
import type { ProviderId } from '../ai/types.ts';

export type VideoAspectPreset = 'original' | '9:16' | '16:9' | '1:1';
export type VideoColorPreset =
  | 'none'
  | 'cinematic'
  | 'vibrant'
  | 'moody'
  | 'bw'
  | 'warm'
  | 'cool'
  | 'vintage';

export interface VideoSubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface VideoEditPlan {
  title: string;
  trimStartSec: number;
  trimEndSec: number | null;
  aspectRatio: VideoAspectPreset;
  colorPreset: VideoColorPreset;
  speed: number;
  fadeInSec: number;
  fadeOutSec: number;
  enhanceQuality: boolean;
  muteAudio: boolean;
  subtitles: VideoSubtitleCue[];
  operations: string[];
  explanation: string;
}

export interface VideoProbeSummary {
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  codecName?: string;
}

export interface VideoPlanOutcome {
  plan: VideoEditPlan;
  plannerUsed: ProviderId | 'deterministic';
  plannerLabel: string;
  note?: string;
}

const VALID_ASPECTS = new Set<VideoAspectPreset>(['original', '9:16', '16:9', '1:1']);
const VALID_COLORS = new Set<VideoColorPreset>([
  'none',
  'cinematic',
  'vibrant',
  'moody',
  'bw',
  'warm',
  'cool',
  'vintage',
]);

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function sanitizeSubtitleText(raw: unknown): string {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Strictly validates and clamps any LLM-produced or user-supplied VideoEditPlan
 * so zero untrusted filter expressions or out-of-range values ever reach FFmpeg.
 */
export function sanitizeVideoEditPlan(raw: unknown, maxDurationSec: number): VideoEditPlan {
  const safeMax = Math.max(1, Number.isFinite(maxDurationSec) ? maxDurationSec : 60);
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const trimStartSec = Number(clamp(Number(obj.trimStartSec ?? 0), 0, Math.max(0, safeMax - 0.5)).toFixed(2));
  const rawEnd = obj.trimEndSec;
  let trimEndSec: number | null = null;
  if (rawEnd !== null && rawEnd !== undefined && rawEnd !== '') {
    const n = Number(rawEnd);
    if (Number.isFinite(n) && n > trimStartSec + 0.4) {
      trimEndSec = Number(clamp(n, trimStartSec + 0.5, safeMax).toFixed(2));
    }
  }

  const effectiveDuration = Math.max(0.5, (trimEndSec ?? safeMax) - trimStartSec);

  const aspectRaw = String(obj.aspectRatio || 'original').trim() as VideoAspectPreset;
  const aspectRatio: VideoAspectPreset = VALID_ASPECTS.has(aspectRaw) ? aspectRaw : 'original';

  const colorRaw = String(obj.colorPreset || 'none').trim().toLowerCase() as VideoColorPreset;
  const colorPreset: VideoColorPreset = VALID_COLORS.has(colorRaw) ? colorRaw : 'none';

  const speed = Number(clamp(Number(obj.speed ?? 1), 0.5, 2.0).toFixed(2));
  const maxFade = Math.max(0, Math.min(3, effectiveDuration / (2 * speed)));
  const fadeInSec = Number(clamp(Number(obj.fadeInSec ?? 0), 0, maxFade).toFixed(2));
  const fadeOutSec = Number(clamp(Number(obj.fadeOutSec ?? 0), 0, maxFade).toFixed(2));
  const enhanceQuality = Boolean(obj.enhanceQuality);
  const muteAudio = Boolean(obj.muteAudio);

  const subtitles: VideoSubtitleCue[] = [];
  if (Array.isArray(obj.subtitles)) {
    for (const cue of obj.subtitles.slice(0, 20)) {
      if (!cue || typeof cue !== 'object') continue;
      const c = cue as Record<string, unknown>;
      const text = sanitizeSubtitleText(c.text);
      if (!text) continue;
      const s = Number(clamp(Number(c.startSec ?? 0), 0, effectiveDuration).toFixed(2));
      const e = Number(clamp(Number(c.endSec ?? Math.min(effectiveDuration, s + 2.5)), s + 0.4, effectiveDuration + 0.5).toFixed(2));
      subtitles.push({ startSec: s, endSec: e, text });
    }
  }

  const operations: string[] = [];
  if (trimStartSec > 0 || (trimEndSec !== null && trimEndSec < safeMax - 0.1)) {
    operations.push(`Trim ${trimStartSec}s → ${trimEndSec ?? Number(safeMax.toFixed(1))}s`);
  }
  if (aspectRatio !== 'original') {
    operations.push(`Reframe to ${aspectRatio}${aspectRatio === '9:16' ? ' (Reels / Shorts)' : ''}`);
  }
  if (colorPreset !== 'none') {
    operations.push(`Color grade: ${colorPreset}`);
  }
  if (enhanceQuality) {
    operations.push('Denoise & sharpen quality enhancement');
  }
  if (speed !== 1) {
    operations.push(`Playback speed ${speed}x`);
  }
  if (fadeInSec > 0 || fadeOutSec > 0) {
    operations.push(`Transitions (fade in ${fadeInSec}s, fade out ${fadeOutSec}s)`);
  }
  if (subtitles.length > 0) {
    operations.push(`Burn in ${subtitles.length} subtitle cue${subtitles.length === 1 ? '' : 's'}`);
  }
  if (muteAudio) {
    operations.push('Mute original audio');
  }
  if (operations.length === 0) {
    operations.push('Optimize H.264 / AAC MP4 export');
  }

  const title = sanitizeSubtitleText(obj.title || 'NEXORA Edited Video').slice(0, 80) || 'NEXORA Edited Video';
  const explanation =
    typeof obj.explanation === 'string' && obj.explanation.trim()
      ? obj.explanation.trim().slice(0, 400)
      : `Applied ${operations.join(', ').toLowerCase()}.`;

  return {
    title,
    trimStartSec,
    trimEndSec,
    aspectRatio,
    colorPreset,
    speed,
    fadeInSec,
    fadeOutSec,
    enhanceQuality,
    muteAudio,
    subtitles,
    operations,
    explanation,
  };
}

/**
 * Deterministic natural-language fallback planner so real FFmpeg rendering works
 * even when ANTHROPIC_API_KEY is temporarily unavailable.
 */
export function buildDeterministicVideoPlan(
  instruction: string,
  durationSec: number,
): VideoEditPlan {
  const lower = (instruction || '').toLowerCase();
  const safeDur = Math.max(1, Number.isFinite(durationSec) ? durationSec : 15);

  let aspectRatio: VideoAspectPreset = 'original';
  if (/\b(instagram\s*reel|reel|shorts?|tiktok|vertical|9:16|story)\b/.test(lower)) {
    aspectRatio = '9:16';
  } else if (/\b(youtube|landscape|widescreen|16:9)\b/.test(lower)) {
    aspectRatio = '16:9';
  } else if (/\b(square|1:1|feed\s*post)\b/.test(lower)) {
    aspectRatio = '1:1';
  }

  let colorPreset: VideoColorPreset = 'none';
  if (/\b(black\s*and\s*white|b&w|monochrome|noir)\b/.test(lower)) colorPreset = 'bw';
  else if (/\b(vintage|retro|film\s*grain)\b/.test(lower)) colorPreset = 'vintage';
  else if (/\b(cinematic|movie|film|dramatic|ad|advertisement|promo)\b/.test(lower)) colorPreset = 'cinematic';
  else if (/\b(moody|dark)\b/.test(lower)) colorPreset = 'moody';
  else if (/\b(vibrant|pop|punchy|colorful)\b/.test(lower)) colorPreset = 'vibrant';
  else if (/\b(warm|golden|sunset)\b/.test(lower)) colorPreset = 'warm';
  else if (/\b(cool|blue|crisp|winter)\b/.test(lower)) colorPreset = 'cool';

  let trimStartSec = 0;
  let trimEndSec: number | null = null;
  const trimFirstMatch = lower.match(/\b(?:trim|cut|remove)\s+(?:the\s+)?first\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)\b/);
  if (trimFirstMatch) trimStartSec = Number(trimFirstMatch[1]);
  const trimLastMatch = lower.match(/\b(?:trim|cut|remove)\s+(?:the\s+)?last\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)\b/);
  if (trimLastMatch) trimEndSec = Math.max(trimStartSec + 0.5, safeDur - Number(trimLastMatch[1]));
  const rangeMatch = lower.match(/\bfrom\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?\s*(?:to|-)\s*(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?\b/);
  if (rangeMatch) {
    trimStartSec = Number(rangeMatch[1]);
    trimEndSec = Number(rangeMatch[2]);
  }

  let speed = 1;
  if (/\b(slow\s*mo|slow\s*motion|slower|0\.5x)\b/.test(lower)) speed = 0.75;
  else if (/\b(fast|speed\s*up|timelapse|1\.5x|2x)\b/.test(lower)) speed = 1.35;

  const wantsTransitions = /\b(transition|fade|cinematic|reel|ad|advertisement|promo|smooth)\b/.test(lower);
  const fadeInSec = wantsTransitions ? Math.min(0.8, safeDur / 6) : 0;
  const fadeOutSec = wantsTransitions ? Math.min(0.8, safeDur / 6) : 0;
  let enhanceQuality = /\b(enhance|improve|quality|sharpen|clear|hd|crisp|cinematic|ad|advertisement|promo)\b/.test(lower);
  const muteAudio = /\b(mute|remove\s+audio|no\s+sound|silent)\b/.test(lower);

  const subtitles: VideoSubtitleCue[] = [];
  const quotedSubtitle = instruction.match(/(?:subtitle|caption|title|text)\s*(?::|saying|reading)?\s*["“]([^"”]{2,100})["”]/i);
  if (quotedSubtitle) {
    subtitles.push({
      startSec: 0.2,
      endSec: Math.min(safeDur - 0.1, 4.0),
      text: quotedSubtitle[1],
    });
  } else if (/\b(subtitle|caption)\b/.test(lower)) {
    subtitles.push({
      startSec: 0.3,
      endSec: Math.min(safeDur - 0.1, 3.2),
      text: 'Edited with NEXORA AI',
    });
  }

  if (aspectRatio === 'original' && colorPreset === 'none' && !enhanceQuality && !wantsTransitions && trimStartSec === 0 && trimEndSec === null && speed === 1 && subtitles.length === 0 && !muteAudio) {
    colorPreset = 'cinematic';
    enhanceQuality = true;
  }

  return sanitizeVideoEditPlan(
    {
      title: aspectRatio === '9:16' ? 'NEXORA Reel Edit' : 'NEXORA Cinematic Edit',
      trimStartSec,
      trimEndSec,
      aspectRatio,
      colorPreset,
      speed,
      fadeInSec,
      fadeOutSec,
      enhanceQuality,
      muteAudio,
      subtitles,
      explanation: 'Structured editing plan built from your instructions and rendered via FFmpeg.',
    },
    safeDur,
  );
}

function extractFirstJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('Planner did not return a JSON object.');
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

/**
 * Generates a structured FFmpeg VideoEditPlan using Claude as the primary creative
 * video-editing planner (with transparent fallback to Gemini/OpenAI or deterministic parser).
 */
export async function planVideoEdit(input: {
  instruction: string;
  probe: VideoProbeSummary;
  providerState: ProviderRegistryState;
  adapters?: Record<ProviderId, ProviderAdapter>;
  signal?: AbortSignal;
}): Promise<VideoPlanOutcome> {
  const adapters = input.adapters || DEFAULT_ADAPTERS;
  const order: ProviderId[] = ['claude', 'gemini', 'openai'];

  const systemPrompt = [
    'You are the creative video-editing planner for NEXORA AI.',
    'Convert the user editing instructions into ONE strict JSON object executed by a real FFmpeg backend.',
    'Return ONLY JSON matching this exact schema (no markdown commentary):',
    '{',
    '  "title": "short descriptive edit title",',
    '  "trimStartSec": number (>= 0),',
    '  "trimEndSec": number | null,',
    '  "aspectRatio": "original" | "9:16" | "16:9" | "1:1",',
    '  "colorPreset": "none" | "cinematic" | "vibrant" | "moody" | "bw" | "warm" | "cool" | "vintage",',
    '  "speed": number (0.5 to 2.0),',
    '  "fadeInSec": number (0 to 3),',
    '  "fadeOutSec": number (0 to 3),',
    '  "enhanceQuality": boolean,',
    '  "muteAudio": boolean,',
    '  "subtitles": [{ "startSec": number, "endSec": number, "text": "short clean caption" }],',
    '  "explanation": "1-2 clear sentences summarizing the creative edit"',
    '}',
    'Do not claim to render the video yourself; FFmpeg executes this plan. Never output shell commands or filter strings.',
  ].join('\n');

  const userPrompt = [
    `Source video metadata: duration=${input.probe.durationSec.toFixed(2)}s, resolution=${input.probe.width}x${input.probe.height}, hasAudio=${input.probe.hasAudio}.`,
    `User editing request: ${input.instruction.trim() || 'Make this video cinematic and enhance quality with subtle fade transitions.'}`,
  ].join('\n');

  for (const id of order) {
    const cfg = input.providerState.getConfig(id);
    const apiKey = input.providerState.getApiKey(id);
    if (!cfg.enabled || !apiKey) continue;

    let rawText = '';
    try {
      await adapters[id].streamChat(
        {
          apiKey,
          model: cfg.model,
          request: {
            messages: [{ role: 'user', content: userPrompt }],
            systemInstruction: systemPrompt,
            responseStyle: 'concise',
            signal: input.signal,
          },
        },
        {
          onDelta: (chunk) => {
            if (chunk) rawText += chunk;
          },
        },
      );
      const parsed = extractFirstJsonObject(rawText);
      const plan = sanitizeVideoEditPlan(parsed, input.probe.durationSec);
      return {
        plan,
        plannerUsed: id,
        plannerLabel: 'NEXORA AI Video Studio',
        note: undefined,
      };
    } catch {
      // Try next configured planner cleanly
    }
  }

  return {
    plan: buildDeterministicVideoPlan(input.instruction, input.probe.durationSec),
    plannerUsed: 'deterministic',
    plannerLabel: 'NEXORA AI Video Studio',
    note: 'NEXORA AI generated a structured editing plan directly from your command.',
  };
}
