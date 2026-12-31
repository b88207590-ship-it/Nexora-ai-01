import { useCallback, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, RotateCcw, ShieldCheck, Sparkles } from 'lucide-react';
import { getCurrentIdToken } from '../lib/firebase';

interface ProviderUpdateSummary {
  providerId: 'claude' | 'openai' | 'gemini';
  activeModel: string;
  previousModel: string | null;
  lastCheckedAt: string | null;
  checkStatus: 'idle' | 'ok' | 'error';
  checkMessage: string;
  newModelsCount: number;
  deprecatedCount: number;
}

interface ModelCatalogItem {
  providerId: 'claude' | 'openai' | 'gemini';
  modelId: string;
  status: 'active' | 'discovered' | 'approved' | 'deprecated' | 'failed';
  capabilities: string[];
  lastError: string | null;
}

interface ModelUpdateSnapshot {
  providers: ProviderUpdateSummary[];
  catalog: ModelCatalogItem[];
  notifications: Array<{ providerId: string; message: string }>;
}

export function ModelUpdatesAdminCard() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<ModelUpdateSnapshot | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const callAdmin = useCallback(async (url: string, method = 'GET', body?: unknown) => {
    const token = await getCurrentIdToken();
    if (!token) throw new Error('Administrator sign-in required.');
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(json.error || 'Request failed.'));
    return json;
  }, []);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const json = (await callAdmin('/api/admin/model-updates')) as unknown as ModelUpdateSnapshot;
      setSnapshot(json);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not load model registry.');
    } finally {
      setLoading(false);
    }
  }, [callAdmin]);

  const handleCheckAll = async () => {
    setBusyKey('check');
    setMessage(null);
    try {
      const json = (await callAdmin('/api/admin/model-updates/check', 'POST')) as unknown as ModelUpdateSnapshot;
      setSnapshot(json);
      setMessage('Checked official provider catalogs.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Catalog check failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerify = async (providerId: string, modelId: string) => {
    setBusyKey(`verify-${modelId}`);
    try {
      const json = (await callAdmin('/api/admin/model-updates/verify', 'POST', { providerId, modelId })) as { ok?: boolean; detail?: string };
      setMessage(json.ok ? `Verified ${modelId}. Ready to deploy.` : `Verification failed: ${json.detail || 'error'}`);
      await loadSnapshot();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeploy = async (providerId: string, modelId: string) => {
    setBusyKey(`deploy-${modelId}`);
    try {
      await callAdmin('/api/admin/model-updates/deploy', 'POST', { providerId, modelId });
      setMessage(`Deployed ${modelId}. Previous model preserved for rollback.`);
      await loadSnapshot();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Deploy failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRollback = async (providerId: string) => {
    setBusyKey(`rb-${providerId}`);
    try {
      await callAdmin('/api/admin/model-updates/rollback', 'POST', { providerId });
      setMessage(`Rolled back ${providerId} to previous model.`);
      await loadSnapshot();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="nexora-glass-card rounded-2xl overflow-hidden">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && !snapshot) void loadSnapshot();
        }}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-[#F1DDE0]"
      >
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-[#D28B96]" />
          <span>AI Model Updates &amp; Registry (Admin)</span>
        </span>
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 text-[#D28B96]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-[#D28B96]" />
        )}
      </button>

      {open && (
        <div className="border-t border-[#D28B96]/15 px-3.5 py-3 space-y-2.5 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#D28B96]">Official Catalog Sync</span>
            <button
              type="button"
              onClick={() => void handleCheckAll()}
              disabled={busyKey === 'check' || loading}
              className="inline-flex items-center gap-1 rounded-full bg-[#702B40] px-2.5 py-1 text-[10px] font-semibold text-[#F1DDE0] hover:bg-[#A64C61] disabled:opacity-50"
            >
              <RefreshCw className={`h-2.5 w-2.5 ${busyKey === 'check' ? 'animate-spin' : ''}`} />
              Check Updates
            </button>
          </div>

          {message && <p className="text-[10px] text-[#F1DDE0]/90">{message}</p>}

          {snapshot?.providers.map((p) => {
            const candidates = snapshot.catalog.filter(
              (c) => c.providerId === p.providerId && c.status !== 'active',
            ).slice(0, 4);
            return (
              <div
                key={p.providerId}
                className="rounded-xl border border-[#D28B96]/20 bg-[#1D1015]/55 p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold uppercase text-[#F1DDE0]">{p.providerId}</span>
                  {p.previousModel && (
                    <button
                      type="button"
                      onClick={() => void handleRollback(p.providerId)}
                      disabled={busyKey === `rb-${p.providerId}`}
                      className="inline-flex items-center gap-1 rounded-full border border-[#D28B96]/30 px-2 py-0.5 text-[10px] text-[#D28B96] hover:text-[#F1DDE0]"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      Rollback
                    </button>
                  )}
                </div>
                <p className="text-[10px] text-[#F1DDE0]/90">Active: {p.activeModel}</p>
                <p className="text-[10px] text-[#D28B96]/80">{p.checkMessage}</p>
                {candidates.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {candidates.map((c) => (
                      <div
                        key={c.modelId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#D28B96]/15 bg-[#421B29]/45 px-2 py-1 text-[10px]"
                      >
                        <span className="truncate text-[#F1DDE0]">
                          {c.modelId} · <span className="text-[#D28B96]">{c.status}</span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {c.status !== 'approved' && c.status !== 'deprecated' && (
                            <button
                              type="button"
                              onClick={() => void handleVerify(p.providerId, c.modelId)}
                              disabled={busyKey === `verify-${c.modelId}`}
                              className="inline-flex items-center gap-0.5 rounded-full border border-[#D28B96]/30 px-2 py-0.5 text-[#F1DDE0]"
                            >
                              <ShieldCheck className="h-2.5 w-2.5" />
                              Verify
                            </button>
                          )}
                          {c.status === 'approved' && (
                            <button
                              type="button"
                              onClick={() => void handleDeploy(p.providerId, c.modelId)}
                              disabled={busyKey === `deploy-${c.modelId}`}
                              className="rounded-full bg-[#702B40] px-2 py-0.5 font-semibold text-[#F1DDE0]"
                            >
                              Deploy
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
