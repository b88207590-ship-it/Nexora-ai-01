import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { fetchSkyState, updateSkySettings } from '../lib/skyClient';

interface SkySettingsSectionProps {
  supabaseAccessToken?: string | null;
  onOpenSkyWorkspace?: () => void;
}

/**
 * Minimal SKY ON / SKY OFF control inside Settings (no device selection or extra configuration screens).
 */
export function SkySettingsSection({
  supabaseAccessToken = null,
  onOpenSkyWorkspace,
}: SkySettingsSectionProps) {
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const snap = await fetchSkyState(supabaseAccessToken);
      setEnabled(Boolean(snap.settings.enabled));
    } catch {
      // Quiet fallback when signed out
    }
  }, [supabaseAccessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSetEnabled = async (next: boolean) => {
    if (saving || next === enabled) return;
    setSaving(true);
    setError(null);
    const prev = enabled;
    setEnabled(next);
    try {
      const saved = await updateSkySettings({ enabled: next }, supabaseAccessToken);
      setEnabled(Boolean(saved.enabled));
    } catch (err) {
      setEnabled(prev);
      setError(err instanceof Error ? err.message : 'Could not update NEXORA SKY.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3
            className="text-xs font-semibold tracking-[0.14em] text-[#F1DDE0]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            NEXORA SKY
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-[#D28B96]/85">
            Universal AI voice &amp; live cursor control.
          </p>
        </div>
        {onOpenSkyWorkspace && (
          <button
            type="button"
            onClick={onOpenSkyWorkspace}
            className="nexora-glass-pill inline-flex shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-[#F1DDE0] hover:bg-[#702B40]/60 transition-colors whitespace-nowrap"
          >
            <span>Open</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={saving}
          aria-pressed={enabled}
          onClick={() => void handleSetEnabled(true)}
          className={`min-h-[40px] rounded-xl border text-xs font-semibold tracking-[0.14em] transition-colors ${
            enabled
              ? 'border-[#F1DDE0]/55 bg-[#A64C61] text-[#F1DDE0] shadow-[0_0_20px_rgba(210,139,150,0.28)]'
              : 'border-[#D28B96]/25 bg-[#1D1015]/70 text-[#D28B96] hover:border-[#D28B96]/50 hover:text-[#F1DDE0]'
          }`}
        >
          SKY ON
        </button>
        <button
          type="button"
          disabled={saving}
          aria-pressed={!enabled}
          onClick={() => void handleSetEnabled(false)}
          className={`min-h-[40px] rounded-xl border text-xs font-semibold tracking-[0.14em] transition-colors ${
            !enabled
              ? 'border-[#D28B96]/55 bg-[#421B29] text-[#F1DDE0]'
              : 'border-[#D28B96]/25 bg-[#1D1015]/70 text-[#D28B96] hover:border-[#D28B96]/50 hover:text-[#F1DDE0]'
          }`}
        >
          SKY OFF
        </button>
      </div>

      {error && <p className="text-xs text-[#D28B96]">{error}</p>}
    </div>
  );
}
