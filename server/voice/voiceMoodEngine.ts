import fs from 'node:fs';
import path from 'node:path';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';

export type ProviderVoiceId = 'Zephyr' | 'Charon' | 'Aoede' | 'Fenrir' | 'Kore' | 'Puck';
export type PersonalityVoiceId = 'nova' | 'atlas' | 'luna' | 'orion' | 'kore' | 'puck';

export type SpeechMood =
  | 'happy'
  | 'sad'
  | 'angry'
  | 'stressed'
  | 'playful'
  | 'curious'
  | 'excited'
  | 'calm'
  | 'serious'
  | 'confident'
  | 'tired'
  | 'neutral';

export type MoodMode = 'auto' | 'manual' | 'off';

export interface VoicePersonalityOption {
  id: PersonalityVoiceId;
  name: string;
  providerVoiceId: ProviderVoiceId;
  tagline: string;
  description: string;
  defaultPitch: number;
  defaultSpeed: number;
  sampleEn: string;
  sampleTe: string;
  isDefault?: boolean;
}

export const VOICE_PERSONALITIES: VoicePersonalityOption[] = [
  {
    id: 'nova',
    name: 'Nova',
    providerVoiceId: 'Zephyr',
    tagline: 'Warm · Natural · Friendly',
    description: 'Balanced conversational warmth for daily English, Telugu, and Hindi chats.',
    defaultPitch: 1.02,
    defaultSpeed: 1.0,
    sampleEn: 'Hi, I am Nova. Ready whenever you want to talk or build something together.',
    sampleTe: 'నమస్కారం, నేను నోవా. మీకు సహాయం చేయడానికి సిద్ధంగా ఉన్నాను.',
    isDefault: true,
  },
  {
    id: 'atlas',
    name: 'Atlas',
    providerVoiceId: 'Charon',
    tagline: 'Deep · Confident · Mature',
    description: 'Grounded, calm authority ideal for focused planning and deep explanations.',
    defaultPitch: 0.9,
    defaultSpeed: 0.96,
    sampleEn: 'Hello, I am Atlas. Let us break down your next goal with clarity and precision.',
    sampleTe: 'నమస్కారం, నేను అట్లాస్. మీ లక్ష్యాలను స్పష్టంగా పూర్తి చేద్దాం.',
  },
  {
    id: 'luna',
    name: 'Luna',
    providerVoiceId: 'Aoede',
    tagline: 'Soft · Calm · Gentle',
    description: 'Relaxed, reassuring pacing suited for evening conversations and careful listening.',
    defaultPitch: 1.0,
    defaultSpeed: 0.94,
    sampleEn: 'Hi there, I am Luna. Take your time — I am listening calmly.',
    sampleTe: 'హాయ్, నేను లూనా. ప్రశాంతంగా చెప్పండి, నేను వింటున్నాను.',
  },
  {
    id: 'orion',
    name: 'Orion',
    providerVoiceId: 'Fenrir',
    tagline: 'Professional · Clear · Intelligent',
    description: 'Crisp articulation crafted for technical walk-throughs, coding, and briefings.',
    defaultPitch: 0.94,
    defaultSpeed: 1.02,
    sampleEn: 'Hello, I am Orion. Here is a clear, structured answer for your workflow.',
    sampleTe: 'నమస్కారం, నేను ఓరియన్. మీ ప్రశ్నకు స్పష్టమైన సమాధానం ఇస్తాను.',
  },
  {
    id: 'kore',
    name: 'Kore',
    providerVoiceId: 'Kore',
    tagline: 'Crisp · Poised · Articulate',
    description: 'Bright clarity for step-by-step instructions and rapid summaries.',
    defaultPitch: 1.04,
    defaultSpeed: 1.02,
    sampleEn: 'Hi, I am Kore. Let us walk through each step quickly and clearly.',
    sampleTe: 'నమస్కారం, నేను కోర్. ప్రతి అడుగును సులభంగా వివరిస్తాను.',
  },
  {
    id: 'puck',
    name: 'Puck',
    providerVoiceId: 'Puck',
    tagline: 'Bright · Expressive · Energetic',
    description: 'Lively conversational rhythm for brainstorming and creative sessions.',
    defaultPitch: 1.08,
    defaultSpeed: 1.05,
    sampleEn: 'Hey, I am Puck! Let us explore your ideas and make something awesome.',
    sampleTe: 'హాయ్, నేను పక్! కొత్త ఆలోచనలను ఉత్సాహంగా చర్చిద్దాం.',
  },
];

export const VALID_MOODS: SpeechMood[] = [
  'happy',
  'sad',
  'angry',
  'stressed',
  'playful',
  'curious',
  'excited',
  'calm',
  'serious',
  'confident',
  'tired',
  'neutral',
];

export interface DetectedMoodResult {
  mood: SpeechMood;
  confidence: number;
  note: string;
}

export interface MoodSpeechProfile {
  mood: SpeechMood;
  speedMultiplier: number;
  volumeMultiplier: number;
  pitchOffset: number;
  pauseMs: number;
  deliveryStyle: string;
  intonationHint: string;
}

export interface UserVoicePreferences {
  ownerKey: string;
  personalityId: PersonalityVoiceId;
  providerVoiceId: ProviderVoiceId;
  speed: number;
  volume: number;
  moodMode: MoodMode;
  manualMood: SpeechMood;
  preferredLanguage: 'auto' | 'en-US' | 'te-IN' | 'hi-IN';
  updatedAt: string;
}

export function resolveVoicePersonality(input?: string | null): VoicePersonalityOption {
  const key = (input || '').trim().toLowerCase();
  const byId = VOICE_PERSONALITIES.find((v) => v.id === key);
  if (byId) return byId;
  const byProvider = VOICE_PERSONALITIES.find((v) => v.providerVoiceId.toLowerCase() === key);
  if (byProvider) return byProvider;
  return VOICE_PERSONALITIES[0]; // Nova / Zephyr default
}

export function isValidMood(value: unknown): value is SpeechMood {
  return typeof value === 'string' && VALID_MOODS.includes(value as SpeechMood);
}

/**
 * Lightweight deterministic conversational tone detector (English + Telugu + Tanglish).
 * Never diagnoses mental health conditions and never claims certainty.
 */
export function detectConversationalMood(text: string): DetectedMoodResult {
  const raw = (text || '').trim();
  if (!raw || raw.length < 2) {
    return { mood: 'neutral', confidence: 0.4, note: 'Default neutral delivery.' };
  }
  const lower = raw.toLowerCase();

  // Order matters: strong explicit emotional cues first
  if (/(angry|furious|frustrated|annoyed|irritated|fed up|upset with|mad at|terrible|worst|hate this|useless|stupid|కోపం|విసుగు|చిరాకు|చెత్త|\bkopam\b|\bvisugu\b|\bchiraku\b|\bchetta\b|\bendi idi\b|\bem gola\b)/i.test(lower)) {
    return { mood: 'angry', confidence: 0.76, note: 'Calm, respectful, de-escalating pacing.' };
  }
  if (/(stressed|anxious|worried|panick?ed|overwhelmed|nervous|\btension\b|scared|afraid|freaking out|panic|భయం|టెన్షన్|కంగారు|ఆందోళన|ఒత్తిడి|\bbhayam\b|\bkangaru\b|\baandolana\b|\bottidi\b|\bstress ga\b|\bworried ga\b|\bem cheyyali\b)/i.test(lower)) {
    return { mood: 'stressed', confidence: 0.75, note: 'Grounding, reassuring, steady pacing.' };
  }
  if (/(sad|hurt|lonely|crying|miss you|heartbroken|disappointed|depressed|feeling down|feel low|bad day|not okay|బాధ|దుఃఖం|ఏడుపు|ఒంటరి|నచ్చట్లేదు|బాలేదు|\bbadha\b|\bbadhaga\b|\bdukham\b|\bedupu\b|\bontari\b|\bbaaledu\b|\bbaledu\b|\blow ga\b)/i.test(lower)) {
    return { mood: 'sad', confidence: 0.74, note: 'Gentle, empathetic, supportive pacing.' };
  }
  if (/(tired|exhausted|sleepy|burnout|worn out|long day|fatigued|drained|అలసిపో|నిద్ర|నీరసం|\balasipo|\balasata\b|\bnidra\b|\bneerasam\b|\btired ga\b)/i.test(lower)) {
    return { mood: 'tired', confidence: 0.74, note: 'Unhurried, soft, low-effort pacing.' };
  }
  if (/(excited|awesome!|amazing!|woohoo|can't wait|finally did it|yay+|thrilled|pumped|hyped|let's go|unbelievable|ఉత్సాహం|సూపర్|అద్భుతం|వావ్|\bsuper ga\b|\badbhutam\b|\biragadees|\bkirrak\b|\bwoah\b)/i.test(lower)) {
    return { mood: 'excited', confidence: 0.79, note: 'Expressive, upbeat, joyful energy.' };
  }
  if (/(haha+|hehe+|lmao|lol\b|joking|funny|kidding|just kidding|tease|comedy|సరదా|నవ్వు|జోక్|తమాషా|\bnavvu|\bsarada\b|\btamasha\b|\bjoke\b|\bmast ga\b|\bchill mawa\b|\bbro chill\b)/i.test(lower)) {
    return { mood: 'playful', confidence: 0.74, note: 'Light, witty, warm playful energy.' };
  }
  if (/(happy|great news|thank you so much|glad|wonderful|love this|feeling good|proud|congrats|congratulations|blessed|good mood|సంతోషం|ఆనందం|ధన్యవాదాలు|బాగుంది|ఖుషి|\bsanthosham\b|\bsantosham\b|\banandam\b|\bkhushi\b|\bhappy ga\b|\bbagundi\b)/i.test(lower)) {
    return { mood: 'happy', confidence: 0.75, note: 'Warm, positive, celebratory energy.' };
  }
  if (/(urgent|critical|security|warning|important notice|serious|legal|medical|emergency|deadline|ముఖ్యమైన|హెచ్చరిక|అత్యవసరం|\bmukhyamaina\b|\bheccharika\b|\burgent ga\b)/i.test(lower)) {
    return { mood: 'serious', confidence: 0.72, note: 'Clear, steady, focused delivery.' };
  }
  if (/(confident|ready to launch|we will succeed|guaranteed plan|decided|got this|i can do it|నమ్మకం|ఖచ్చితంగా|గెలుస్తాం|\bnammakam\b|\bkhachitanga\b|\bpakka\b|\bready ga\b)/i.test(lower)) {
    return { mood: 'confident', confidence: 0.7, note: 'Assured, encouraging, measured tone.' };
  }
  if (/(calm|relax|breathe|meditat|peaceful|quiet|soothe|ప్రశాంతం|శాంతి|రిలాక్స్|\bprashantam\b|\bshanti\b|\brelax ga\b)/i.test(lower)) {
    return { mood: 'calm', confidence: 0.72, note: 'Relaxed, smooth, soothing flow.' };
  }
  if (/\?$/.test(raw) || /\b(why|how|what if|curious|wonder|tell me more|explain|meaning|ela|enduku|emiti|enti|gurinchi|cheppava)\b/i.test(lower) || /(ఎలా|ఎందుకు|ఏమిటి|చెప్పవా|గురించి)/.test(raw)) {
    return { mood: 'curious', confidence: 0.67, note: 'Engaged, inquisitive, clear tone.' };
  }

  return { mood: 'neutral', confidence: 0.55, note: 'Balanced natural delivery.' };
}

/**
 * Builds an invisible, automatic mood-swing mirroring instruction block so
 * NEXORA AI shifts warmth, energy, pacing, and empathy naturally on every turn
 * across English, Telugu, and Tanglish — without ever announcing mood labels.
 */
export function buildConversationalMoodPromptBlock(detected: DetectedMoodResult): string {
  const moodDirectives: Record<SpeechMood, string> = {
    happy:
      'The user sounds happy or positive. Mirror that warmth naturally — upbeat, appreciative, encouraging, and friendly without sounding over-the-top.',
    excited:
      'The user sounds excited or thrilled. Match their lively enthusiasm and momentum warmly with crisp, energizing wording.',
    playful:
      'The user is being playful, lighthearted, or joking. Respond with friendly wit, gentle humor, and relaxed conversational charm while still being helpful.',
    sad:
      'The user may be feeling down, hurt, or disappointed. Shift immediately to a soft, gentle, deeply empathetic, comforting tone. Acknowledge how they feel with care before offering light, non-pushy support.',
    angry:
      'The user sounds frustrated or angry. Do NOT mirror hostility or sound defensive. Stay calm, grounded, respectful, and concise; validate the frustration briefly and focus directly on solving the issue.',
    stressed:
      'The user sounds stressed, worried, or anxious. Shift into a reassuring, calm, steady, grounding tone. Simplify steps into clear bite-sized comfort so they feel less overwhelmed.',
    tired:
      'The user sounds tired or drained. Keep your tone soft, gentle, warm, and unhurried. Give short, easy-to-read responses that take zero mental effort.',
    calm:
      'The user is in a calm, peaceful mood. Match that serene, smooth, unhurried rhythm.',
    serious:
      'The user is focused on something serious or urgent. Respond clearly, steadily, directly, and respectfully with zero fluff.',
    confident:
      'The user sounds determined and confident. Match with assured, energizing, crisp encouragement and practical clarity.',
    curious:
      'The user is curious and exploring an idea. Match with engaging, clear, enthusiastic explanation.',
    neutral:
      'Read the emotional energy, wording, and mood swings of the latest message closely and adapt your warmth, tone, pacing, and empathy naturally.',
  };

  const directive = moodDirectives[detected.mood] || moodDirectives.neutral;
  return [
    'AUTOMATIC MOOD-SWING ADAPTATION (silent, natural — applies to every reply):',
    `- ${directive}`,
    '- Smoothly shift your mood whenever the user’s mood shifts between turns across English, Telugu, or Tanglish.',
    '- NEVER say "I detected your mood", never print mood labels or metadata, never claim to be human, and never diagnose medical/mental health conditions.',
    '- Reply in the exact language/script the user used (Telugu script, Tanglish, or English).',
  ].join('\n');
}

/**
 * Returns ONLY delivery adjustments for the detected mood.
 * CRITICAL RULE: Never modifies the user's selected voice identity!
 */
export function getMoodSpeechProfile(mood: SpeechMood): MoodSpeechProfile {
  switch (mood) {
    case 'happy':
      return {
        mood,
        speedMultiplier: 1.04,
        volumeMultiplier: 1.0,
        pitchOffset: 0.04,
        pauseMs: 220,
        deliveryStyle: 'warm and positive',
        intonationHint: 'Speak warmly with gentle positive energy.',
      };
    case 'sad':
      return {
        mood,
        speedMultiplier: 0.89,
        volumeMultiplier: 0.9,
        pitchOffset: -0.04,
        pauseMs: 420,
        deliveryStyle: 'gentle and empathetic',
        intonationHint: 'Speak softly, warmly, and empathetically.',
      };
    case 'angry':
      return {
        mood,
        speedMultiplier: 0.93,
        volumeMultiplier: 0.92,
        pitchOffset: -0.03,
        pauseMs: 360,
        deliveryStyle: 'calm and respectful',
        intonationHint: 'Speak steadily, calmly, and respectfully without raising tone.',
      };
    case 'stressed':
      return {
        mood,
        speedMultiplier: 0.9,
        volumeMultiplier: 0.9,
        pitchOffset: -0.02,
        pauseMs: 400,
        deliveryStyle: 'reassuring and grounding',
        intonationHint: 'Speak softly, calmly, and steadily to ease pressure.',
      };
    case 'playful':
      return {
        mood,
        speedMultiplier: 1.06,
        volumeMultiplier: 1.0,
        pitchOffset: 0.05,
        pauseMs: 200,
        deliveryStyle: 'light and playful',
        intonationHint: 'Speak with relaxed warmth and a light playful smile.',
      };
    case 'curious':
      return {
        mood,
        speedMultiplier: 1.02,
        volumeMultiplier: 1.0,
        pitchOffset: 0.03,
        pauseMs: 240,
        deliveryStyle: 'interested and engaging',
        intonationHint: 'Sound genuinely curious and engaging.',
      };
    case 'excited':
      return {
        mood,
        speedMultiplier: 1.08,
        volumeMultiplier: 1.0,
        pitchOffset: 0.06,
        pauseMs: 180,
        deliveryStyle: 'expressive and energetic',
        intonationHint: 'Use lively, expressive, upbeat delivery.',
      };
    case 'calm':
      return {
        mood,
        speedMultiplier: 0.92,
        volumeMultiplier: 0.92,
        pitchOffset: -0.01,
        pauseMs: 380,
        deliveryStyle: 'relaxed and natural',
        intonationHint: 'Speak in a calm, unhurried, soothing rhythm.',
      };
    case 'serious':
      return {
        mood,
        speedMultiplier: 0.95,
        volumeMultiplier: 0.98,
        pitchOffset: -0.03,
        pauseMs: 320,
        deliveryStyle: 'clear and professional',
        intonationHint: 'Speak clearly, seriously, and professionally.',
      };
    case 'confident':
      return {
        mood,
        speedMultiplier: 0.99,
        volumeMultiplier: 1.0,
        pitchOffset: -0.02,
        pauseMs: 260,
        deliveryStyle: 'assured and articulate',
        intonationHint: 'Speak with steady confidence and clarity.',
      };
    case 'tired':
      return {
        mood,
        speedMultiplier: 0.87,
        volumeMultiplier: 0.86,
        pitchOffset: -0.03,
        pauseMs: 460,
        deliveryStyle: 'gentle and unhurried',
        intonationHint: 'Speak gently and softly with comfortable pauses.',
      };
    case 'neutral':
    default:
      return {
        mood: 'neutral',
        speedMultiplier: 1.0,
        volumeMultiplier: 1.0,
        pitchOffset: 0,
        pauseMs: 260,
        deliveryStyle: 'natural and balanced',
        intonationHint: 'Speak naturally and clearly.',
      };
  }
}

export function resolveEffectiveMood(
  text: string,
  moodMode: MoodMode,
  manualMood: SpeechMood,
): DetectedMoodResult {
  if (moodMode === 'off') {
    return { mood: 'neutral', confidence: 1, note: 'Mood adaptation disabled.' };
  }
  if (moodMode === 'manual') {
    return {
      mood: isValidMood(manualMood) ? manualMood : 'neutral',
      confidence: 1,
      note: 'Manual mood selected.',
    };
  }
  return detectConversationalMood(text);
}

export function computeEffectiveSpeechParams(
  basePrefs: Pick<UserVoicePreferences, 'personalityId' | 'speed' | 'volume' | 'moodMode' | 'manualMood'>,
  text: string,
  overrideMood?: SpeechMood | null,
): {
  voice: VoicePersonalityOption;
  mood: DetectedMoodResult;
  profile: MoodSpeechProfile;
  playbackRate: number;
  volume: number;
  pitch: number;
} {
  const voice = resolveVoicePersonality(basePrefs.personalityId);
  const mood = overrideMood && isValidMood(overrideMood)
    ? { mood: overrideMood, confidence: 1, note: 'Manual mood override.' }
    : resolveEffectiveMood(text, basePrefs.moodMode, basePrefs.manualMood);
  const profile = getMoodSpeechProfile(mood.mood);

  const clampedBaseSpeed = Math.min(1.4, Math.max(0.75, Number(basePrefs.speed) || 1));
  const clampedBaseVol = Math.min(1.0, Math.max(0.3, Number(basePrefs.volume) || 1));
  const playbackRate = Number(Math.min(1.45, Math.max(0.72, clampedBaseSpeed * profile.speedMultiplier)).toFixed(2));
  const volume = Number(Math.min(1.0, Math.max(0.25, clampedBaseVol * profile.volumeMultiplier)).toFixed(2));
  const pitch = Number(Math.min(1.25, Math.max(0.78, voice.defaultPitch + profile.pitchOffset)).toFixed(2));

  return { voice, mood, profile, playbackRate, volume, pitch };
}

function defaultPrefs(ownerKey: string): UserVoicePreferences {
  return {
    ownerKey,
    personalityId: 'nova',
    providerVoiceId: 'Zephyr',
    speed: 1.0,
    volume: 1.0,
    moodMode: 'auto',
    manualMood: 'neutral',
    preferredLanguage: 'auto',
    updatedAt: new Date().toISOString(),
  };
}

function resolveSafeStorePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, fileName);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid voice preferences store path.');
  }
  return target;
}

export class VoicePreferencesStore {
  private readonly dirPath: string;
  private readonly filePath: string;
  private records = new Map<string, UserVoicePreferences>();

  constructor(
    baseDir = path.resolve(process.cwd(), '.nexora_data'),
    fileName = 'voice_settings.json',
  ) {
    this.dirPath = path.resolve(baseDir);
    this.filePath = resolveSafeStorePath(this.dirPath, fileName);
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as { items?: UserVoicePreferences[] };
      for (const item of parsed.items || []) {
        if (item?.ownerKey) {
          this.records.set(item.ownerKey, item);
        }
      }
    } catch {
      // Ignore corrupt file; start cleanly
    }
  }

  private flushToDisk(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ items: [...this.records.values()] }, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private async syncToSupabaseBestEffort(prefs: UserVoicePreferences): Promise<void> {
    if (!prefs.ownerKey.startsWith('user:') || !isSupabaseMemoryConfigured()) return;
    const srvKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!srvKey || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/user_voice_settings`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          user_id: prefs.ownerKey.slice(5),
          personality_id: prefs.personalityId,
          provider_voice_id: prefs.providerVoiceId,
          speech_speed: prefs.speed,
          speech_volume: prefs.volume,
          mood_mode: prefs.moodMode,
          manual_mood: prefs.manualMood,
          preferred_language: prefs.preferredLanguage,
          updated_at: prefs.updatedAt,
        }),
        signal: AbortSignal.timeout(3_500),
      });
    } catch {
      // Non-fatal while additive SQL migration is pending
    }
  }

  get(ownerKey: string): UserVoicePreferences {
    const existing = this.records.get(ownerKey);
    if (existing) return structuredClone(existing);
    return defaultPrefs(ownerKey);
  }

  save(
    ownerKey: string,
    patch: Partial<{
      personalityId: string;
      speed: number;
      volume: number;
      moodMode: string;
      manualMood: string;
      preferredLanguage: string;
    }>,
  ): UserVoicePreferences {
    const current = this.get(ownerKey);
    const voice = resolveVoicePersonality(patch.personalityId ?? current.personalityId);
    const speed =
      typeof patch.speed === 'number' && Number.isFinite(patch.speed)
        ? Number(Math.min(1.4, Math.max(0.75, patch.speed)).toFixed(2))
        : current.speed;
    const volume =
      typeof patch.volume === 'number' && Number.isFinite(patch.volume)
        ? Number(Math.min(1.0, Math.max(0.3, patch.volume)).toFixed(2))
        : current.volume;
    const moodMode: MoodMode =
      patch.moodMode === 'auto' || patch.moodMode === 'manual' || patch.moodMode === 'off'
        ? patch.moodMode
        : current.moodMode;
    const manualMood: SpeechMood = isValidMood(patch.manualMood)
      ? patch.manualMood
      : current.manualMood;
    const preferredLanguage =
      patch.preferredLanguage === 'en-US' ||
      patch.preferredLanguage === 'te-IN' ||
      patch.preferredLanguage === 'hi-IN' ||
      patch.preferredLanguage === 'auto'
        ? patch.preferredLanguage
        : current.preferredLanguage;

    const next: UserVoicePreferences = {
      ownerKey,
      personalityId: voice.id,
      providerVoiceId: voice.providerVoiceId,
      speed,
      volume,
      moodMode,
      manualMood,
      preferredLanguage,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(ownerKey, next);
    this.flushToDisk();
    void this.syncToSupabaseBestEffort(next);
    return structuredClone(next);
  }
}
