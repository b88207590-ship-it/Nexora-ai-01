import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, Check, Play, Square, Volume2 } from 'lucide-react';
import { getCurrentIdToken } from '../lib/firebase';
import type { VoiceName } from '../types';

interface VoiceOption {
  id: string;
  name: string;
  providerVoiceId: VoiceName;
  tagline: string;
  description: string;
  sampleEn: string;
  sampleTe: string;
  isDefault?: boolean;
}

export interface SavedVoiceSettings {
  personalityId: string;
  providerVoiceId: VoiceName;
  speed: number;
  volume: number;
  moodMode: 'auto' | 'manual' | 'off';
  manualMood: string;
  preferredLanguage: 'auto' | 'en-US' | 'te-IN' | 'hi-IN';
}

const MOOD_LIST = [
  'neutral',
  'happy',
  'calm',
  'curious',
  'excited',
  'serious',
  'confident',
  'sad',
  'angry',
  'tired',
];

const FALLBACK_VOICES: VoiceOption[] = [
  {
    id: 'nova',
    name: 'Nova',
    providerVoiceId: 'Zephyr',
    tagline: 'Warm · Natural · Friendly',
    description: 'Balanced conversational warmth for daily English, Telugu, and Hindi chats.',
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
    sampleEn: 'Hello, I am Atlas. Let us break down your next goal with clarity and precision.',
    sampleTe: 'నమస్కారం, నేను అట్లాస్. మీ లక్ష్యాలను స్పష్టంగా పూర్తి చేద్దాం.',
  },
  {
    id: 'luna',
    name: 'Luna',
    providerVoiceId: 'Aoede',
    tagline: 'Soft · Calm · Gentle',
    description: 'Relaxed, reassuring pacing suited for evening conversations and careful listening.',
    sampleEn: 'Hi there, I am Luna. Take your time — I am listening calmly.',
    sampleTe: 'హాయ్, నేను లూనా. ప్రశాంతంగా చెప్పండి, నేను వింటున్నాను.',
  },
  {
    id: 'orion',
    name: 'Orion',
    providerVoiceId: 'Fenrir',
    tagline: 'Professional · Clear · Intelligent',
    description: 'Crisp articulation crafted for technical walk-throughs, coding, and briefings.',
    sampleEn: 'Hello, I am Orion. Here is a clear, structured answer for your workflow.',
    sampleTe: 'నమస్కారం, నేను ఓరియన్. మీ ప్రశ్నకు స్పష్టమైన సమాధానం ఇస్తాను.',
  },
];

interface VoiceSettingsPanelProps {
  supabaseAccessToken: string | null;
  isFirebaseSignedIn: boolean;
  onVoiceChange?: (providerVoiceId: VoiceName) => void;
}

export function VoiceSettingsPanel({
  supabaseAccessToken,
  isFirebaseSignedIn,
  onVoiceChange,
}: VoiceSettingsPanelProps) {
  const [voices, setVoices] = useState<VoiceOption[]>(FALLBACK_VOICES);
  const [settings, setSettings] = useState<SavedVoiceSettings>({
    personalityId: 'nova',
    providerVoiceId: 'Zephyr',
    speed: 1.0,
    volume: 1.0,
    moodMode: 'auto',
    manualMood: 'neutral',
    preferredLanguage: 'auto',
  });
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const stopPreview = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    setPreviewingId(null);
  }, []);

  useEffect(() => () => stopPreview(), [stopPreview]);

  const buildHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (supabaseAccessToken?.trim()) {
      headers.Authorization = `Bearer ${supabaseAccessToken.trim()}`;
      return headers;
    }
    if (isFirebaseSignedIn) {
      const fbToken = await getCurrentIdToken().catch(() => null);
      if (fbToken) headers.Authorization = `Bearer ${fbToken}`;
    }
    return headers;
  }, [supabaseAccessToken, isFirebaseSignedIn]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const headers = await buildHeaders();
        const [catRes, setRes] = await Promise.all([
          fetch('/api/voice/catalog'),
          fetch('/api/voice/settings', { headers }),
        ]);
        if (catRes.ok) {
          const cat = (await catRes.json()) as { voices?: VoiceOption[] };
          if (active && Array.isArray(cat.voices) && cat.voices.length > 0) {
            setVoices(cat.voices);
          }
        }
        if (setRes.ok) {
          const saved = (await setRes.json()) as SavedVoiceSettings;
          if (active && saved?.personalityId) {
            setSettings(saved);
          }
        }
      } catch {
        // Keep defaults cleanly
      }
    })();
    return () => {
      active = false;
    };
  }, [buildHeaders]);

  const persistSettings = async (next: SavedVoiceSettings) => {
    setSettings(next);
    onVoiceChange?.(next.providerVoiceId);
    try {
      window.localStorage.setItem('nexora_voice_settings', JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
    setSaving(true);
    setNotice(null);
    try {
      const headers = await buildHeaders();
      const res = await fetch('/api/voice/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify(next),
      });
      if (res.ok) {
        const saved = (await res.json()) as SavedVoiceSettings;
        setSettings(saved);
        onVoiceChange?.(saved.providerVoiceId);
        try {
          window.localStorage.setItem('nexora_voice_settings', JSON.stringify(saved));
        } catch {
          // Ignore storage error
        }
        setNotice('Voice settings saved.');
        setTimeout(() => setNotice(null), 1800);
      }
    } catch {
      setNotice('Saved on this device.');
      setTimeout(() => setNotice(null), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = async (voice: VoiceOption) => {
    if (previewingId === voice.id) {
      stopPreview();
      return;
    }
    stopPreview();
    setPreviewingId(voice.id);
    const sample = settings.preferredLanguage === 'te-IN' ? voice.sampleTe : voice.sampleEn;

    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: sample,
          voiceId: voice.id,
          speed: settings.speed,
          volume: settings.volume,
          moodMode: settings.moodMode,
          manualMood: settings.manualMood,
        }),
      });
      if (!res.ok) {
        throw new Error('TTS preview unavailable');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.playbackRate = settings.speed;
      audio.volume = settings.volume;
      audioRef.current = audio;
      audioUrlRef.current = url;
      audio.onended = () => stopPreview();
      audio.onerror = () => stopPreview();
      await audio.play();
    } catch {
      // Honest browser synthesis fallback if server TTS is temporarily unavailable
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          const u = new SpeechSynthesisUtterance(sample);
          u.lang = settings.preferredLanguage === 'te-IN' ? 'te-IN' : 'en-US';
          u.rate = settings.speed;
          u.volume = settings.volume;
          u.onend = () => stopPreview();
          u.onerror = () => stopPreview();
          window.speechSynthesis.speak(u);
          return;
        } catch {
          // Ignore
        }
      }
      setNotice('Voice preview is temporarily unavailable.');
      stopPreview();
    }
  };

  return (
    <div className="space-y-4" data-testid="voice-settings-panel">
      <div className="nexora-glass-card rounded-2xl p-3.5 space-y-1.5">
        <div className="flex items-center gap-2">
          <AudioWaveform className="h-4 w-4 text-[#D28B96]" />
          <h3
            className="text-xs font-semibold tracking-[0.12em] text-[#F1DDE0]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            VOICE PERSONALITY
          </h3>
        </div>
        <p className="text-[11px] leading-relaxed text-[#D28B96]/90">
          Choose one consistent NEXORA AI voice across English, Telugu, and Hindi. Mood adapts
          speaking pace and expression only — your chosen voice never changes.
        </p>
      </div>

      {/* Voice Cards */}
      <div className="space-y-2">
        {voices.map((voice) => {
          const selected = settings.personalityId === voice.id;
          const playing = previewingId === voice.id;
          return (
            <div
              key={voice.id}
              className={`rounded-2xl border p-3 transition-all ${
                selected
                  ? 'border-[#A64C61]/80 bg-[#421B29]/85 shadow-[0_0_22px_rgba(166,76,97,0.28)]'
                  : 'border-[#D28B96]/20 bg-[#1D1015]/55 hover:border-[#D28B96]/40'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-[#F1DDE0]">{voice.name}</span>
                    {voice.isDefault && (
                      <span className="text-[10px] font-medium text-[#D28B96]">· Default</span>
                    )}
                  </div>
                  <p className="text-[11px] font-medium text-[#D28B96]">{voice.tagline}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handlePreview(voice)}
                    aria-label={playing ? `Stop ${voice.name} preview` : `Preview ${voice.name}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#D28B96]/35 bg-[#702B40]/60 text-[#F1DDE0] hover:bg-[#A64C61]/70 transition-colors"
                  >
                    {playing ? (
                      <Square className="h-3 w-3 fill-current" />
                    ) : (
                      <Play className="h-3.5 w-3.5 ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void persistSettings({
                        ...settings,
                        personalityId: voice.id,
                        providerVoiceId: voice.providerVoiceId,
                      })
                    }
                    className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-semibold transition-colors ${
                      selected
                        ? 'bg-[#A64C61] text-[#F1DDE0]'
                        : 'border border-[#D28B96]/30 bg-[#1D1015]/60 text-[#D28B96] hover:text-[#F1DDE0]'
                    }`}
                  >
                    {selected && <Check className="h-3 w-3" />}
                    <span>{selected ? 'Selected' : 'Select'}</span>
                  </button>
                </div>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-[#D28B96]/80">{voice.description}</p>
              {playing && (
                <div className="mt-2 flex items-center gap-1 h-4" aria-label="Playing preview">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <span
                      key={i}
                      className="w-1 rounded-full bg-[#D28B96] animate-pulse"
                      style={{
                        height: `${35 + ((i * 29) % 60)}%`,
                        animationDelay: `${i * 90}ms`,
                      }}
                    />
                  ))}
                  <span className="ml-2 text-[10px] text-[#F1DDE0]/80">Playing preview…</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Delivery Controls */}
      <div className="nexora-glass-card rounded-2xl p-3.5 space-y-3.5">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#F1DDE0]">Speech Speed</span>
            <span className="text-[#D28B96] tabular-nums">{settings.speed.toFixed(2)}×</span>
          </div>
          <input
            type="range"
            min={0.75}
            max={1.4}
            step={0.05}
            value={settings.speed}
            onChange={(e) => setSettings({ ...settings, speed: Number(e.target.value) })}
            onMouseUp={() => void persistSettings(settings)}
            onTouchEnd={() => void persistSettings(settings)}
            className="w-full accent-[#A64C61]"
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#F1DDE0]">
              <Volume2 className="h-3.5 w-3.5 text-[#D28B96]" />
              Volume
            </span>
            <span className="text-[#D28B96] tabular-nums">{Math.round(settings.volume * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.3}
            max={1.0}
            step={0.05}
            value={settings.volume}
            onChange={(e) => setSettings({ ...settings, volume: Number(e.target.value) })}
            onMouseUp={() => void persistSettings(settings)}
            onTouchEnd={() => void persistSettings(settings)}
            className="w-full accent-[#A64C61]"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="nexora-voice-lang" className="block text-xs font-medium text-[#F1DDE0]">
            Speech Language
          </label>
          <select
            id="nexora-voice-lang"
            value={settings.preferredLanguage}
            onChange={(e) =>
              void persistSettings({
                ...settings,
                preferredLanguage: e.target.value as SavedVoiceSettings['preferredLanguage'],
              })
            }
            className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
          >
            <option value="auto" className="nexora-select-option">Auto-detect (English / Telugu / Hindi)</option>
            <option value="en-US" className="nexora-select-option">English</option>
            <option value="te-IN" className="nexora-select-option">Telugu (తెలుగు)</option>
            <option value="hi-IN" className="nexora-select-option">Hindi (हिन्दी)</option>
          </select>
        </div>

        {/* Mood-Adaptive Delivery */}
        <div className="space-y-2 border-t border-[#D28B96]/15 pt-3">
          <span className="block text-xs font-medium text-[#F1DDE0]">Mood-Adaptive Delivery</span>
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#D28B96]/25 bg-[#1D1015]/55 p-1">
            {([
              { id: 'auto', label: 'Automatic' },
              { id: 'manual', label: 'Manual' },
              { id: 'off', label: 'Neutral' },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => void persistSettings({ ...settings, moodMode: m.id })}
                className={`min-h-[30px] rounded-lg text-[11px] font-medium transition-colors ${
                  settings.moodMode === m.id
                    ? 'bg-[#702B40] text-[#F1DDE0] font-semibold'
                    : 'text-[#D28B96] hover:text-[#F1DDE0]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {settings.moodMode === 'manual' && (
            <select
              value={settings.manualMood}
              aria-label="Manual mood tone"
              onChange={(e) => void persistSettings({ ...settings, manualMood: e.target.value })}
              className="nexora-input w-full rounded-xl px-3 py-2 text-xs capitalize"
            >
              {MOOD_LIST.map((mood) => (
                <option key={mood} value={mood} className="nexora-select-option capitalize">
                  {mood}
                </option>
              ))}
            </select>
          )}
          <p className="text-[10px] leading-snug text-[#D28B96]/75">
            Adjusts tone, pacing, and pauses only. Individual moods are never saved to permanent memory.
          </p>
        </div>

        {(saving || notice) && (
          <p className="text-[11px] text-[#F1DDE0]/90">
            {saving ? 'Saving…' : notice}
          </p>
        )}
      </div>
    </div>
  );
}
