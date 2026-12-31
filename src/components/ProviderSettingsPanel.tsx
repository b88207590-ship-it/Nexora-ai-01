import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import { getCurrentIdToken, saveProviderMetadataSnapshot } from '../lib/firebase';
import { AdminUsersOverviewCard } from './AdminUsersOverviewCard';
import { ImageProviderAdminCard } from './ImageProviderAdminCard';
import { OwnerDiagnosticsCard } from './OwnerDiagnosticsCard';
import { ModelUpdatesAdminCard } from './ModelUpdatesAdminCard';

type ProviderId = 'claude' | 'openai' | 'gemini';
type ProviderHealth =
  | 'healthy'
  | 'degraded'
  | 'cooldown'
  | 'exhausted'
  | 'invalid_key'
  | 'permission_error'
  | 'unsupported_model'
  | 'unconfigured'
  | 'disabled';

interface ModelOption {
  id: string;
  label: string;
  inputCostPer1M: number;
  outputCostPer1M: number;
}

interface ProviderErrorLogEntry {
  id: string;
  timestamp: string;
  providerId: ProviderId;
  model: string;
  kind: string;
  status: number | null;
  message: string;
}

interface AdminProviderView {
  id: ProviderId;
  displayName: string;
  envVar: string;
  modelEnvVar: string;
  configured: boolean;
  maskedKey: string | null;
  credentialSource: 'env' | 'runtime_memory' | 'none';
  optional: boolean;
  enabled: boolean;
  priority: number;
  model: string;
  models: ModelOption[];
  spendingLimitUsd: number | null;
  metrics: {
    requestCount: number;
    successCount: number;
    failureCount: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    lastError: string | null;
    lastErrorKind: string | null;
    consecutiveFailures: number;
    cooldownUntil: string | null;
    rateLimitUntil: string | null;
    lastProbeAt: string | null;
    lastProbeOk: boolean | null;
    health: ProviderHealth;
    quotaAlert: string | null;
  };
}

interface RouterAdminSnapshot {
  autoSwitch: boolean;
  activeProviderId: ProviderId | null;
  lastSwitchAt: string | null;
  lastSwitchReason: string | null;
  healthCheckIntervalMinutes: number;
  lastHealthCheckAt: string | null;
  providers: AdminProviderView[];
  alerts: Array<{
    providerId: ProviderId;
    displayName: string;
    kind:
      | 'exhausted'
      | 'invalid_key'
      | 'permission_error'
      | 'unsupported_model'
      | 'spending_limit';
    message: string;
  }>;
  errorLogs: ProviderErrorLogEntry[];
  updatedAt: string;
}

const HEALTH_LABELS: Record<ProviderHealth, string> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  cooldown: 'Cooldown',
  exhausted: 'Quota Exhausted',
  invalid_key: 'Invalid Key (401)',
  permission_error: 'Access Denied (403)',
  unsupported_model: 'Unsupported Model',
  unconfigured: 'No Key',
  disabled: 'Disabled',
};

const PROVIDER_SHORT_NAME: Record<ProviderId, string> = {
  claude: 'Anthropic Claude',
  openai: 'OpenAI (ChatGPT)',
  gemini: 'Google Gemini',
};

function formatShortTime(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatCooldownRemaining(iso: string | null): string | null {
  if (!iso) return null;
  const remainingSec = Math.ceil((Date.parse(iso) - Date.now()) / 1000);
  if (!Number.isFinite(remainingSec) || remainingSec <= 0) return null;
  if (remainingSec < 60) return `${remainingSec}s`;
  const mins = Math.ceil(remainingSec / 60);
  return `${mins}m`;
}

function isAlertHealth(health: ProviderHealth): boolean {
  return (
    health === 'exhausted' ||
    health === 'invalid_key' ||
    health === 'permission_error' ||
    health === 'unsupported_model'
  );
}

export function ProviderSettingsPanel({ user }: { user: User | null }) {
  const [isAdmin, setIsAdmin] = useState(false);
  const [checking, setChecking] = useState(false);
  const [snapshot, setSnapshot] = useState<RouterAdminSnapshot | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [keyEditorId, setKeyEditorId] = useState<ProviderId | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const [showLogs, setShowLogs] = useState(false);
  const [recoveryNote, setRecoveryNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const syncToFirestore = useCallback(
    async (data: RouterAdminSnapshot) => {
      if (!user) return;
      try {
        await saveProviderMetadataSnapshot(user.uid, data.autoSwitch, data.providers);
      } catch {
        // Non-blocking metadata sync
      }
    },
    [user],
  );

  const loadSnapshot = useCallback(async () => {
    if (!user) {
      setIsAdmin(false);
      setSnapshot(null);
      return;
    }
    setChecking(true);
    setError(null);
    try {
      const checkRes = await authFetch('/api/admin/check');
      if (!checkRes.ok) {
        setIsAdmin(false);
        setSnapshot(null);
        return;
      }
      setIsAdmin(true);
      const res = await authFetch('/api/admin/providers');
      if (!res.ok) {
        setError('Could not load provider status.');
        return;
      }
      const data = (await res.json()) as RouterAdminSnapshot;
      setSnapshot(data);
      const nextLimits: Record<string, string> = {};
      for (const p of data.providers) {
        nextLimits[p.id] = p.spendingLimitUsd !== null ? String(p.spendingLimitUsd) : '';
      }
      setLimitDrafts(nextLimits);
    } catch {
      setError('Could not reach provider router.');
    } finally {
      setChecking(false);
    }
  }, [authFetch, user]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  if (!user || (!checking && !isAdmin)) {
    return null;
  }

  const updateConfig = async (payload: Record<string, unknown>, busyKey: string) => {
    setBusyId(busyKey);
    setError(null);
    try {
      const res = await authFetch('/api/admin/providers/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Could not update provider settings.');
      const next = (await res.json()) as RouterAdminSnapshot;
      setSnapshot(next);
      void syncToFirestore(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusyId(null);
    }
  };

  const moveProvider = async (index: number, delta: -1 | 1) => {
    if (!snapshot) return;
    const target = index + delta;
    if (target < 0 || target >= snapshot.providers.length) return;
    const nextOrder = snapshot.providers.map((p) => p.id);
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(target, 0, moved);
    await updateConfig({ priorityOrder: nextOrder }, `move-${moved}`);
  };

  const testProvider = async (id: ProviderId) => {
    setBusyId(`test-${id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/providers/${id}/test`, { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        latencyMs?: number;
        detail?: string;
        error?: string;
        restoredAsActive?: boolean;
        snapshot?: RouterAdminSnapshot;
      };
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        void syncToFirestore(data.snapshot);
      }
      setTestResults((prev) => ({
        ...prev,
        [id]: data.ok
          ? {
              ok: true,
              text: `${data.detail || 'Connected'} · ${data.latencyMs}ms${data.restoredAsActive ? ' · Restored' : ''}`,
            }
          : { ok: false, text: data.error || 'Connection failed.' },
      }));
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, text: 'Could not run connection test.' },
      }));
    } finally {
      setBusyId(null);
    }
  };

  const runHealthCheck = async () => {
    setBusyId('health-check');
    setRecoveryNote(null);
    setError(null);
    try {
      const res = await authFetch('/api/admin/providers/health-check', {
        method: 'POST',
        body: JSON.stringify({ forceAll: false }),
      });
      if (!res.ok) throw new Error('Health check failed.');
      const data = (await res.json()) as {
        checked?: Array<{ providerId: ProviderId; ok: boolean; restoredAsActive?: boolean }>;
        snapshot?: RouterAdminSnapshot;
      };
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        void syncToFirestore(data.snapshot);
      }
      const count = data.checked?.length ?? 0;
      const recovered = data.checked?.filter((c) => c.ok).length ?? 0;
      setRecoveryNote(
        count === 0
          ? 'No recovering providers needed probing right now.'
          : `Checked ${count} recovering provider${count === 1 ? '' : 's'} · ${recovered} healthy.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery check failed.');
    } finally {
      setBusyId(null);
    }
  };

  const saveSessionKey = async (id: ProviderId) => {
    const trimmed = keyDraft.trim();
    if (!trimmed) {
      setError('Enter an API key or tap Cancel.');
      return;
    }
    setBusyId(`key-${id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/providers/${id}/credential`, {
        method: 'POST',
        body: JSON.stringify({ apiKey: trimmed }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        snapshot?: RouterAdminSnapshot;
      };
      if (!res.ok) throw new Error(data.error || 'Could not update key.');
      setKeyDraft('');
      setKeyEditorId(null);
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        void syncToFirestore(data.snapshot);
      }
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: true, text: 'Session key loaded in server memory.' },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update key.');
    } finally {
      setBusyId(null);
    }
  };

  const removeSessionKey = async (id: ProviderId) => {
    setBusyId(`remove-${id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/providers/${id}/credential`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        removedMemoryKey?: boolean;
        envKeyStillPresent?: boolean;
        error?: string;
        snapshot?: RouterAdminSnapshot;
      };
      if (!res.ok) throw new Error(data.error || 'Could not remove API key.');
      if (keyEditorId === id) {
        setKeyDraft('');
        setKeyEditorId(null);
      }
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        void syncToFirestore(data.snapshot);
      }
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: !data.envKeyStillPresent,
          text: data.message || 'API key removed.',
        },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove key.');
    } finally {
      setBusyId(null);
    }
  };

  const resetCooldown = async (id: ProviderId) => {
    setBusyId(`reset-${id}`);
    try {
      const res = await authFetch(`/api/admin/providers/${id}/reset-cooldown`, { method: 'POST' });
      if (res.ok) {
        const next = (await res.json()) as RouterAdminSnapshot;
        setSnapshot(next);
        void syncToFirestore(next);
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-6 border-t border-[#D28B96]/25 pt-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="h-4 w-4 text-[#D28B96] shrink-0" />
          <h3 className="text-xs font-semibold tracking-wide text-[#F1DDE0] truncate">
            Provider Management (Admin)
          </h3>
        </div>
        <button
          type="button"
          onClick={() => void loadSnapshot()}
          disabled={checking}
          aria-label="Refresh provider status"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0] transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {checking && !snapshot && (
        <p className="text-xs text-[#D28B96]">Loading provider router status…</p>
      )}

      {error && <p className="text-xs text-[#D28B96]">{error}</p>}

      {snapshot && (
        <>
          {/* Current Active Provider + Automatic Recovery */}
          <div className="nexora-glass-card rounded-2xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] uppercase tracking-wider text-[#D28B96]/85">
                  Active AI Provider
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs font-semibold text-[#F1DDE0] truncate">
                  <Activity className="h-3.5 w-3.5 text-[#A64C61] shrink-0" />
                  <span>
                    {snapshot.activeProviderId
                      ? PROVIDER_SHORT_NAME[snapshot.activeProviderId]
                      : 'None ready'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => void runHealthCheck()}
                disabled={busyId === 'health-check'}
                className="nexora-glass-pill min-h-[28px] shrink-0 rounded-full px-2.5 text-[10px] font-semibold text-[#F1DDE0] disabled:opacity-50"
              >
                {busyId === 'health-check' ? 'Checking…' : 'Check recovery'}
              </button>
            </div>
            <div className="space-y-0.5 text-[10px] text-[#D28B96]/85">
              <p>
                Auto-recovery check: every {snapshot.healthCheckIntervalMinutes}m · Last check:{' '}
                {formatShortTime(snapshot.lastHealthCheckAt)}
              </p>
              {snapshot.lastSwitchReason && (
                <p className="truncate text-[#F1DDE0]/85">
                  Last switch ({formatShortTime(snapshot.lastSwitchAt)}): {snapshot.lastSwitchReason}
                </p>
              )}
              {recoveryNote && <p className="text-[#F1DDE0]">{recoveryNote}</p>}
            </div>
          </div>

          {/* Alerts (Quota, Invalid Key 401, Permission Denied 403, Unsupported Model, Spending Limit) */}
          {snapshot.alerts.length > 0 && (
            <div className="space-y-1.5">
              {snapshot.alerts.map((alert) => (
                <div
                  key={`${alert.providerId}-${alert.kind}`}
                  role="alert"
                  className="flex items-start gap-2 rounded-2xl border border-[#A64C61]/70 bg-[#421B29]/90 px-3 py-2 text-xs text-[#F1DDE0]"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 text-[#D28B96] shrink-0" />
                  <span className="leading-snug">{alert.message}</span>
                </div>
              ))}
            </div>
          )}

          {/* Automatic Failover Toggle */}
          <div className="nexora-glass-card flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#F1DDE0] flex items-center gap-1.5">
                <Zap className="h-3.5 w-3.5 text-[#D28B96]" />
                <span>Automatic switching &amp; recovery</span>
              </p>
              <p className="text-[11px] text-[#D28B96]/85">
                Claude → OpenAI → Gemini with anti-flapping restore
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={snapshot.autoSwitch}
              disabled={busyId === 'autoSwitch'}
              onClick={() => void updateConfig({ autoSwitch: !snapshot.autoSwitch }, 'autoSwitch')}
              className={`min-h-[30px] shrink-0 rounded-full border px-3 text-[11px] font-semibold transition-colors ${
                snapshot.autoSwitch
                  ? 'border-[#D28B96]/65 bg-[#702B40] text-[#F1DDE0]'
                  : 'border-[#D28B96]/30 bg-[#1D1015]/60 text-[#D28B96]'
              }`}
            >
              {snapshot.autoSwitch ? 'ON' : 'OFF'}
            </button>
          </div>

          {/* Priority List */}
          <div className="space-y-2.5">
            {snapshot.providers.map((provider, idx) => {
              const cooldownText = formatCooldownRemaining(provider.metrics.cooldownUntil);
              const rateLimitText = formatCooldownRemaining(provider.metrics.rateLimitUntil);
              const testRes = testResults[provider.id];
              const isEditingKey = keyEditorId === provider.id;
              const isActive = snapshot.activeProviderId === provider.id;

              return (
                <div
                  key={provider.id}
                  className={`nexora-glass-card rounded-2xl p-3 space-y-2.5 ${
                    isActive ? 'ring-1 ring-[#A64C61]/80' : ''
                  }`}
                >
                  {/* Header row */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-semibold text-[#D28B96] tabular-nums">
                          #{idx + 1}
                        </span>
                        <p className="text-xs font-semibold text-[#F1DDE0] truncate">
                          {provider.displayName}
                        </p>
                        {isActive && (
                          <span className="inline-flex items-center rounded-full border border-[#A64C61] bg-[#702B40] px-2 py-0.5 text-[9px] font-semibold leading-none text-[#F1DDE0]">
                            Active
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold leading-none ${
                            provider.metrics.health === 'healthy'
                              ? 'border-[#D28B96]/55 bg-[#702B40] text-[#F1DDE0]'
                              : isAlertHealth(provider.metrics.health)
                                ? 'border-[#A64C61] bg-[#A64C61]/45 text-[#F1DDE0]'
                                : 'border-[#D28B96]/30 bg-[#1D1015]/60 text-[#D28B96]'
                          }`}
                        >
                          {HEALTH_LABELS[provider.metrics.health]}
                          {cooldownText && !isAlertHealth(provider.metrics.health)
                            ? ` (${cooldownText})`
                            : ''}
                        </span>
                      </div>
                      <p className="mt-1 text-[10px] text-[#D28B96]/85">
                        Secret: {provider.envVar} ·{' '}
                        {provider.credentialSource === 'env'
                          ? 'Configured (Server Secret)'
                          : provider.credentialSource === 'runtime_memory'
                            ? 'Session key active'
                            : 'Not configured'}
                        {rateLimitText ? ` · Rate-limited (${rateLimitText})` : ''}
                      </p>
                      <p className="mt-0.5 text-[10px] font-mono text-[#F1DDE0]/80">
                        Key: {provider.maskedKey ? provider.maskedKey : 'Not set'}
                      </p>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void moveProvider(idx, -1)}
                        disabled={idx === 0 || busyId !== null}
                        aria-label={`Move ${provider.displayName} up`}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/60 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void moveProvider(idx, 1)}
                        disabled={idx === snapshot.providers.length - 1 || busyId !== null}
                        aria-label={`Move ${provider.displayName} down`}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/60 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={provider.enabled}
                        aria-label={`Toggle ${provider.displayName}`}
                        onClick={() =>
                          void updateConfig(
                            { provider: { id: provider.id, enabled: !provider.enabled } },
                            `toggle-${provider.id}`,
                          )
                        }
                        className={`ml-0.5 min-h-[24px] rounded-full border px-2 text-[10px] font-semibold transition-colors ${
                          provider.enabled
                            ? 'border-[#D28B96]/60 bg-[#702B40] text-[#F1DDE0]'
                            : 'border-[#D28B96]/25 bg-[#1D1015]/60 text-[#D28B96]'
                        }`}
                      >
                        {provider.enabled ? 'On' : 'Off'}
                      </button>
                    </div>
                  </div>

                  {/* Model + Spending Limit */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_92px]">
                    <select
                      aria-label={`${provider.displayName} model`}
                      value={provider.model}
                      onChange={(e) =>
                        void updateConfig(
                          { provider: { id: provider.id, model: e.target.value } },
                          `model-${provider.id}`,
                        )
                      }
                      className="nexora-input w-full rounded-xl px-2.5 py-1.5 text-[11px]"
                    >
                      {provider.models.map((m) => (
                        <option key={m.id} value={m.id} className="nexora-select-option">
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      aria-label={`${provider.displayName} spending limit USD`}
                      placeholder="Limit $"
                      value={limitDrafts[provider.id] ?? ''}
                      onChange={(e) =>
                        setLimitDrafts((prev) => ({ ...prev, [provider.id]: e.target.value }))
                      }
                      onBlur={() => {
                        const raw = (limitDrafts[provider.id] ?? '').trim();
                        const parsed = raw === '' ? null : Number(raw);
                        if (parsed === null || (Number.isFinite(parsed) && parsed >= 0)) {
                          void updateConfig(
                            { provider: { id: provider.id, spendingLimitUsd: parsed } },
                            `limit-${provider.id}`,
                          );
                        }
                      }}
                      className="nexora-input w-full rounded-xl px-2.5 py-1.5 text-[11px] tabular-nums"
                    />
                  </div>

                  {/* Real Usage Estimates */}
                  <div className="grid grid-cols-4 gap-1 rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2 py-1.5 text-center">
                    <div>
                      <p className="text-[9px] text-[#D28B96]/80">Req</p>
                      <p className="text-[11px] font-semibold text-[#F1DDE0] tabular-nums">
                        {provider.metrics.requestCount}
                      </p>
                    </div>
                    <div>
                      <p className="text-[9px] text-[#D28B96]/80">In tok</p>
                      <p className="text-[11px] font-semibold text-[#F1DDE0] tabular-nums">
                        {provider.metrics.inputTokens}
                      </p>
                    </div>
                    <div>
                      <p className="text-[9px] text-[#D28B96]/80">Out tok</p>
                      <p className="text-[11px] font-semibold text-[#F1DDE0] tabular-nums">
                        {provider.metrics.outputTokens}
                      </p>
                    </div>
                    <div>
                      <p className="text-[9px] text-[#D28B96]/80">Est. $</p>
                      <p className="text-[11px] font-semibold text-[#F1DDE0] tabular-nums">
                        {provider.metrics.estimatedCostUsd.toFixed(4)}
                      </p>
                    </div>
                  </div>

                  {/* Last success / probe / error */}
                  <div className="space-y-0.5 text-[10px] text-[#D28B96]/85">
                    <p>
                      Last successful connection: {formatShortTime(provider.metrics.lastSuccessAt)}
                      {provider.metrics.lastProbeAt
                        ? ` · Last test: ${formatShortTime(provider.metrics.lastProbeAt)} (${
                            provider.metrics.lastProbeOk ? 'OK' : 'Failed'
                          })`
                        : ''}
                    </p>
                    {provider.metrics.lastError && (
                      <p className="line-clamp-2 text-[#F1DDE0]/80">
                        Last error: {provider.metrics.lastError}
                      </p>
                    )}
                    {testRes && (
                      <p className="flex items-center gap-1 text-[#F1DDE0]">
                        {testRes.ok ? (
                          <CheckCircle2 className="h-3 w-3 text-[#D28B96] shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3 w-3 text-[#A64C61] shrink-0" />
                        )}
                        <span className="truncate">{testRes.text}</span>
                      </p>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void testProvider(provider.id)}
                      disabled={busyId === `test-${provider.id}`}
                      className="nexora-glass-pill min-h-[28px] rounded-full px-2.5 text-[11px] font-medium text-[#F1DDE0] disabled:opacity-50"
                    >
                      {busyId === `test-${provider.id}` ? 'Testing…' : 'Test connection'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setKeyDraft('');
                        setKeyEditorId(isEditingKey ? null : provider.id);
                      }}
                      className="nexora-glass-pill inline-flex min-h-[28px] items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0]"
                    >
                      <KeyRound className="h-3 w-3" />
                      <span>
                        {isEditingKey
                          ? 'Cancel'
                          : provider.configured
                            ? 'Update API key'
                            : 'Save API key'}
                      </span>
                    </button>
                    {provider.configured && (
                      <button
                        type="button"
                        onClick={() => void removeSessionKey(provider.id)}
                        disabled={busyId === `remove-${provider.id}`}
                        className="nexora-glass-pill inline-flex min-h-[28px] items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0] disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>
                          {busyId === `remove-${provider.id}` ? 'Removing…' : 'Remove key'}
                        </span>
                      </button>
                    )}
                    {(cooldownText || isAlertHealth(provider.metrics.health)) && (
                      <button
                        type="button"
                        onClick={() => void resetCooldown(provider.id)}
                        className="min-h-[28px] rounded-full px-2 text-[10px] font-medium text-[#D28B96] underline hover:text-[#F1DDE0]"
                      >
                        Reset state
                      </button>
                    )}
                  </div>

                  {/* Ephemeral server-memory key entry (never persisted to Firestore/localStorage) */}
                  {isEditingKey && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="password"
                          autoComplete="off"
                          value={keyDraft}
                          onChange={(e) => setKeyDraft(e.target.value)}
                          placeholder={`Paste ${provider.envVar} (server memory only)`}
                          className="nexora-input min-w-0 flex-1 rounded-xl px-2.5 py-1.5 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => void saveSessionKey(provider.id)}
                          disabled={busyId === `key-${provider.id}`}
                          className="nexora-accent-button min-h-[30px] shrink-0 rounded-full px-3 text-[11px] font-semibold disabled:opacity-50"
                        >
                          {provider.configured ? 'Update' : 'Save'}
                        </button>
                      </div>
                      <p className="text-[10px] text-[#D28B96]/75">
                        Stored only in server memory (never in browser storage or Firestore). Set permanent keys in Server Secrets / Firebase Secret Manager.
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Collapsible Redacted Error Logs */}
          <div className="nexora-glass-card rounded-2xl overflow-hidden">
            <button
              type="button"
              onClick={() => setShowLogs((prev) => !prev)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-[#F1DDE0]"
            >
              <span>Recent error logs ({snapshot.errorLogs.length})</span>
              {showLogs ? (
                <ChevronUp className="h-3.5 w-3.5 text-[#D28B96]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-[#D28B96]" />
              )}
            </button>
            {showLogs && (
              <div className="border-t border-[#D28B96]/15 px-3.5 py-2.5 space-y-2 max-h-56 overflow-y-auto">
                {snapshot.errorLogs.length === 0 ? (
                  <p className="text-[11px] text-[#D28B96]/85">No provider errors recorded.</p>
                ) : (
                  snapshot.errorLogs.map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/55 px-2.5 py-1.5 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-semibold text-[#F1DDE0]">
                          {PROVIDER_SHORT_NAME[entry.providerId]} · {entry.kind}
                          {entry.status ? ` (${entry.status})` : ''}
                        </span>
                        <span className="text-[#D28B96]/80 tabular-nums">
                          {formatShortTime(entry.timestamp)}
                        </span>
                      </div>
                      <p className="text-[10px] text-[#D28B96]/90 break-words">
                        {entry.model} — {entry.message}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <ImageProviderAdminCard />

          <AdminUsersOverviewCard />

          <OwnerDiagnosticsCard />

          <ModelUpdatesAdminCard />

          <p className="text-[10px] leading-relaxed text-[#D28B96]/80">
            Usage costs are estimates based on token rates, not exact billing balances. API secrets stay strictly server-side and are redacted from logs. Configure permanent secrets in Server Secrets or Firebase Secret Manager.
          </p>
        </>
      )}
    </div>
  );
}
