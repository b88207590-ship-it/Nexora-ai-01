import { useEffect, useState } from 'react';
import { learningFetch } from '../lib/learningClient';

const TONE_OPTIONS = [
  { id: 'auto', label: 'Auto' },
  { id: 'happy', label: 'Happy' },
  { id: 'friendly', label: 'Friendly' },
  { id: 'professional', label: 'Professional' },
  { id: 'serious', label: 'Serious' },
  { id: 'supportive', label: 'Supportive' },
  { id: 'calm', label: 'Calm' },
  { id: 'excited', label: 'Excited' },
  { id: 'educational', label: 'Educational' },
  { id: 'technical', label: 'Technical' },
] as const;

export function AdaptiveToneCard({ supabaseAccessToken }: { supabaseAccessToken?: string | null }) {
  const [overrideMode, setOverrideMode] = useState<string>('auto');
  const [allowLearning, setAllowLearning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void learningFetch<{ preference: { overrideMode: string; allowPreferenceLearning: boolean } }>(
      '/tone-preference',
      { supabaseAccessToken },
    )
      .then((res) => {
        if (!active) return;
        setOverrideMode(res.preference.overrideMode || 'auto');
        setAllowLearning(Boolean(res.preference.allowPreferenceLearning));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [supabaseAccessToken]);

  const updatePref = async (next: { overrideMode?: string; allowPreferenceLearning?: boolean }) => {
    setSaving(true);
    setSavedMsg(null);
    try {
      const res = await learningFetch<{ preference: { overrideMode: string; allowPreferenceLearning: boolean } }>(
        '/tone-preference',
        { method: 'PUT', body: next, supabaseAccessToken },
      );
      setOverrideMode(res.preference.overrideMode);
      setAllowLearning(res.preference.allowPreferenceLearning);
      setSavedMsg('Updated.');
      window.setTimeout(() => setSavedMsg(null), 1600);
    } catch {
      setSavedMsg('Could not save right now.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="nexora-glass-card rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-[#F1DDE0]">
          Conversation Tone
        </h3>
        {savedMsg && <span className="text-[11px] text-[#D28B96]">{savedMsg}</span>}
      </div>
      <p className="text-[11px] leading-relaxed text-[#D28B96]">
        Override NEXORA’s detected tone anytime. Detected cues are never treated as certain.
      </p>
      <select
        value={overrideMode}
        disabled={saving}
        onChange={(e) => void updatePref({ overrideMode: e.target.value })}
        aria-label="Conversation tone override"
        className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
      >
        {TONE_OPTIONS.map((t) => (
          <option key={t.id} value={t.id} className="bg-[#1D1015] text-[#F1DDE0]">
            {t.label} Mode
          </option>
        ))}
      </select>
      <label className="flex items-start gap-2.5 cursor-pointer pt-1">
        <input
          type="checkbox"
          checked={allowLearning}
          disabled={saving}
          onChange={(e) => void updatePref({ allowPreferenceLearning: e.target.checked })}
          className="mt-0.5 h-3.5 w-3.5 accent-[#A64C61]"
        />
        <span className="text-[11px] leading-relaxed text-[#D28B96]">
          Allow NEXORA to remember my communication style preferences.
        </span>
      </label>
    </div>
  );
}
