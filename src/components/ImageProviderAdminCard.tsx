import { useCallback, useEffect, useState } from 'react';
import { Image as ImageIcon, RefreshCw } from 'lucide-react';
import { getCurrentIdToken } from '../lib/firebase';

type ImageProviderId = 'gemini' | 'huggingface' | 'pollinations' | 'openai' | 'compatible';

interface ImageAdminSnapshot {
  activeProvider: ImageProviderId;
  activeModel: string;
  allowPaidFallback: boolean;
  dailyGenerationLimit: number | null;
  spendingLimitUsd: number | null;
  usage: {
    generatedToday: number;
    estimatedSpendUsdToday: number;
  };
  storageConfigured: boolean;
  providers: Array<{
    id: ImageProviderId;
    displayName: string;
    configured: boolean;
    enabled: boolean;
    freeFirstEligible?: boolean;
    priority?: number;
    model: string;
    models: Array<{ id: string; label: string; maxSizeLabel: string }>;
    status: string;
    needsPaidKey: boolean;
    lastError: string | null;
  }>;
}

export function ImageProviderAdminCard() {
  const [snapshot, setSnapshot] = useState<ImageAdminSnapshot | null>(null);
  const [dailyDraft, setDailyDraft] = useState('');
  const [spendDraft, setSpendDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const authFetch = useCallback(async (url: string, init?: RequestInit) => {
    const token = await getCurrentIdToken();
    if (!token) throw new Error('Sign in required.');
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...init, headers });
  }, []);

  const loadConfig = useCallback(async () => {
    try {
      const res = await authFetch('/api/admin/image/config');
      if (!res.ok) return;
      const data = (await res.json()) as ImageAdminSnapshot;
      setSnapshot(data);
      setDailyDraft(data.dailyGenerationLimit !== null ? String(data.dailyGenerationLimit) : '');
      setSpendDraft(data.spendingLimitUsd !== null ? String(data.spendingLimitUsd) : '');
    } catch {
      // Non-admin or unavailable
    }
  }, [authFetch]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  if (!snapshot) return null;

  const update = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await authFetch('/api/admin/image/config', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      if (!res.ok) return;
      const next = (await res.json()) as ImageAdminSnapshot;
      setSnapshot(next);
    } finally {
      setBusy(false);
    }
  };

  const resetCooldown = async (providerId?: ImageProviderId) => {
    setBusy(true);
    try {
      const res = await authFetch('/api/admin/image/reset-cooldown', {
        method: 'POST',
        body: JSON.stringify({ providerId }),
      });
      if (!res.ok) return;
      setSnapshot((await res.json()) as ImageAdminSnapshot);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="nexora-glass-card rounded-2xl p-3.5 space-y-3 border border-[#D28B96]/20">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#F1DDE0]">
          <ImageIcon className="h-3.5 w-3.5 text-[#D28B96]" />
          <span>Image Generation Providers</span>
        </div>
        <button
          type="button"
          onClick={() => void resetCooldown()}
          disabled={busy}
          className="inline-flex items-center gap-1 rounded-full border border-[#D28B96]/25 px-2.5 py-1 text-[10px] font-medium text-[#D28B96] hover:text-[#F1DDE0]"
        >
          <RefreshCw className="h-2.5 w-2.5" />
          <span>Reset Status</span>
        </button>
      </div>

      <div className="space-y-2">
        {snapshot.providers.map((p) => (
          <div
            key={p.id}
            className="flex flex-col gap-1.5 rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 p-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-[#F1DDE0] font-medium cursor-pointer">
                <input
                  type="radio"
                  name="nexora-active-image-provider"
                  checked={snapshot.activeProvider === p.id}
                  onChange={() => void update({ activeProvider: p.id })}
                  className="accent-[#A64C61]"
                />
                <span>{p.displayName}</span>
                {p.freeFirstEligible && (
                  <span className="rounded-full border border-[#D28B96]/25 px-1.5 py-0.5 text-[9px] text-[#D28B96]">
                    Free-First
                  </span>
                )}
              </label>
              <span className="text-[10px] text-[#D28B96] capitalize">
                {p.status.replace(/_/g, ' ')}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={p.model}
                onChange={(e) =>
                  void update({ provider: { id: p.id, model: e.target.value } })
                }
                disabled={busy}
                className="nexora-input flex-1 min-w-[140px] rounded-lg px-2 py-1 text-[11px] text-[#F1DDE0]"
              >
                {p.models.map((m) => (
                  <option key={m.id} value={m.id} className="bg-[#1D1015] text-[#F1DDE0]">
                    {m.label} ({m.id})
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1 text-[11px] text-[#D28B96] cursor-pointer">
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) =>
                    void update({ provider: { id: p.id, enabled: e.target.checked } })
                  }
                  className="accent-[#A64C61]"
                />
                <span>On</span>
              </label>
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <label className="space-y-1 text-[#D28B96]">
          <span>Daily Limit</span>
          <input
            type="number"
            min="0"
            value={dailyDraft}
            onChange={(e) => setDailyDraft(e.target.value)}
            placeholder="Unlimited"
            className="nexora-input w-full rounded-lg px-2.5 py-1.5 text-xs"
          />
        </label>
        <label className="space-y-1 text-[#D28B96]">
          <span>Spend Cap ($)</span>
          <input
            type="number"
            min="0"
            step="0.1"
            value={spendDraft}
            onChange={(e) => setSpendDraft(e.target.value)}
            placeholder="Unlimited"
            className="nexora-input w-full rounded-lg px-2.5 py-1.5 text-xs"
          />
        </label>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[#D28B96] tabular-nums">
          Today: {snapshot.usage.generatedToday} · ${snapshot.usage.estimatedSpendUsdToday.toFixed(2)}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void update({
              dailyGenerationLimit: dailyDraft.trim() === '' ? null : Number(dailyDraft),
              spendingLimitUsd: spendDraft.trim() === '' ? null : Number(spendDraft),
            })
          }
          className="nexora-accent-button rounded-full px-3 py-1 text-[11px] font-semibold"
        >
          Save Limits
        </button>
      </div>
    </div>
  );
}
