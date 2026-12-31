import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  Code2,
  Hammer,
  History,
  Loader2,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { selfDevFetch } from '../lib/selfDevClient';

interface SelfDevOverview {
  executionMode: 'backend_only';
  currentVersion: string;
  config: {
    autoDiscoverEnabled: boolean;
    autoDevelopStagingEnabled: boolean;
    dailyTaskLimit: number;
    intervalMinutes: number;
  };
  counts: {
    discoveries: number;
    proposals: number;
    inDevelopment: number;
    pendingApprovals: number;
    unreadApprovals: number;
    approved: number;
    rejected: number;
    builds: number;
    deployments: number;
    rollbacks: number;
    knowledge: number;
  };
  deployWebhookConfigured: boolean;
  androidReadiness: {
    ready: boolean;
    missing: string[];
    note: string;
  };
  supabaseSync: {
    configured: boolean;
    serviceKeyPresent: boolean;
    tablesReady: boolean;
    missingTables: string[];
    lastError: string | null;
  };
  discoveries: Array<{
    id: string;
    providerName: string;
    capabilityCategory: string;
    title: string;
    summary: string;
    sourceUrl: string;
    verificationStatus: string;
    confidenceScore: number;
    analyzed: boolean;
    discoveredAt: string;
  }>;
  proposals: Array<{
    id: string;
    title: string;
    description: string;
    whyNexoraNeedsIt: string;
    userBenefits: string;
    requiredApis: string[];
    developmentEffort: string;
    estimatedRecurringCost: string;
    securityAssessment: string;
    restrictedScopes: string[];
    status: string;
    updatedAt: string;
  }>;
  tasks: Array<{
    id: string;
    proposalId: string;
    stage: string;
    status: string;
    logSummary: string;
    errorDetail: string | null;
    createdAt: string;
  }>;
  versions: Array<{
    id: string;
    versionTag: string;
    artifactSha256: string;
    changedFiles: string[];
    securityScanStatus: string;
    securityFindings: string[];
    createdAt: string;
  }>;
  builds: Array<{
    id: string;
    versionTag: string;
    target: string;
    status: string;
    summary: string;
    outputTail: string;
    durationMs: number;
    startedAt: string;
  }>;
  approvals: Array<{
    id: string;
    featureName: string;
    description: string;
    whyNexoraNeedsIt: string;
    userBenefits: string;
    previewNote: string;
    developmentSummary: string;
    codeChangeSummary: string;
    backendChanges: string;
    apiRequirements: string[];
    estimatedRecurringCost: string;
    securityAssessment: string;
    testingResults: string;
    buildVersion: string;
    artifactSha256: string;
    rollbackPlan: string;
    status: 'pending' | 'approved' | 'rejected' | 'changes_requested';
    ownerNote: string | null;
    unread: boolean;
    createdAt: string;
  }>;
  deployments: Array<{
    id: string;
    versionTag: string;
    previousVersionTag: string;
    backupSha256: string;
    verifiedArtifactSha256: string;
    deploymentMode: string;
    status: string;
    verificationChecks: string[];
    logSummary: string;
    deployedAt: string;
  }>;
  rollbacks: Array<{
    id: string;
    fromVersionTag: string;
    toVersionTag: string;
    reason: string;
    status: string;
    createdAt: string;
  }>;
}

type DevTab = 'approvals' | 'discoveries' | 'pipeline' | 'builds' | 'deployments';

export function AutonomousDevCenterPanel({
  supabaseAccessToken,
}: {
  supabaseAccessToken: string | null;
}) {
  const [subTab, setSubTab] = useState<DevTab>('approvals');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [data, setData] = useState<SelfDevOverview | null>(null);
  const [ownerNotes, setOwnerNotes] = useState<Record<string, string>>({});

  // Owner manual discovery form (public HTTPS docs only)
  const [manualProvider, setManualProvider] = useState('OpenAI');
  const [manualTitle, setManualTitle] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualSummary, setManualSummary] = useState('');

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((p) => (p === msg ? null : p)), 4200);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ov = await selfDevFetch<SelfDevOverview>('/owner/overview', { supabaseAccessToken });
      setData(ov);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Autonomous Development Center.');
    } finally {
      setLoading(false);
    }
  }, [supabaseAccessToken]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleToggleConfig = async (key: 'autoDiscoverEnabled' | 'autoDevelopStagingEnabled', value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await selfDevFetch('/owner/config', {
        method: 'PUT',
        body: { [key]: value },
        supabaseAccessToken,
      });
      await loadAll();
      flash('Backend scheduler setting updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncDiscoveries = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await selfDevFetch<{ added: unknown[]; skippedDuplicates: number }>('/owner/discover', {
        method: 'POST',
        supabaseAccessToken,
      });
      await loadAll();
      flash(`Synced ${res.added.length} new discovery item(s) (${res.skippedDuplicates} duplicates skipped).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Discovery sync failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleManualDiscovery = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await selfDevFetch('/owner/discover/manual', {
        method: 'POST',
        body: {
          providerName: manualProvider,
          title: manualTitle,
          sourceUrl: manualUrl,
          summary: manualSummary,
        },
        supabaseAccessToken,
      });
      setManualTitle('');
      setManualUrl('');
      setManualSummary('');
      await loadAll();
      flash('Discovery registered for backend analysis.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add discovery.');
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyze = async (discoveryId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await selfDevFetch<{ duplicate: boolean }>(`/owner/discoveries/${discoveryId}/analyze`, {
        method: 'POST',
        supabaseAccessToken,
      });
      await loadAll();
      flash(res.duplicate ? 'Proposal already exists (duplicate prevented).' : 'Feature proposal created for development.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDevelop = async (proposalId: string, runRealWebBuild: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await selfDevFetch(`/owner/proposals/${proposalId}/develop`, {
        method: 'POST',
        body: { runRealWebBuild },
        supabaseAccessToken,
      });
      await loadAll();
      setSubTab('approvals');
      flash('Isolated staging release candidate built & sent to Approval Center.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Staging development failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunBuild = async (target: 'web' | 'android_check') => {
    setBusy(true);
    setError(null);
    try {
      const res = await selfDevFetch<{ build: { summary: string } }>('/owner/builds/run', {
        method: 'POST',
        body: { target },
        supabaseAccessToken,
      });
      await loadAll();
      flash(res.build.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Build check failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (approvalId: string, decision: 'approve' | 'reject' | 'request_changes') => {
    setBusy(true);
    setError(null);
    try {
      await selfDevFetch(`/owner/approvals/${approvalId}/decision`, {
        method: 'POST',
        body: { decision, ownerNote: ownerNotes[approvalId] || '' },
        supabaseAccessToken,
      });
      await loadAll();
      flash(`Release candidate marked ${decision.replace('_', ' ')}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeploy = async (approvalId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await selfDevFetch<{ deployment: { status: string; logSummary: string } }>(
        `/owner/deployments/${approvalId}/deploy`,
        { method: 'POST', supabaseAccessToken },
      );
      await loadAll();
      setSubTab('deployments');
      flash(res.deployment.logSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deployment blocked.');
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async (deploymentId: string) => {
    setBusy(true);
    setError(null);
    try {
      await selfDevFetch(`/owner/deployments/${deploymentId}/rollback`, {
        method: 'POST',
        body: { reason: 'Owner initiated rollback from Admin Panel.' },
        supabaseAccessToken,
      });
      await loadAll();
      flash('Rollback recorded and baseline version restored.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 py-12 text-sm text-[#D28B96]">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading Autonomous Development Center…</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded-xl border border-[#A64C61]/60 bg-[#702B40]/35 px-3.5 py-2.5 text-xs text-[#F1DDE0]">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-xl border border-[#D28B96]/35 bg-[#421B29]/75 px-3.5 py-2.5 text-xs text-[#F1DDE0]">
          {notice}
        </p>
      )}

      {data && !data.supabaseSync.tablesReady && (
        <div className="rounded-2xl border border-[#A64C61]/50 bg-[#421B29]/65 p-4 text-xs space-y-1">
          <div className="flex items-center gap-2 font-semibold text-[#F1DDE0]">
            <AlertTriangle className="h-4 w-4 text-[#D28B96] shrink-0" />
            <span>Supabase Self-Dev Migration Pending (Using Local Backend Vault)</span>
          </div>
          <p className="text-[#D28B96]">
            {data.supabaseSync.lastError ||
              'Run supabase/migrations/20261230_nexora_self_development_engine.sql in Supabase SQL Editor.'}
          </p>
        </div>
      )}

      {data && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 nexora-glass-card rounded-2xl p-4">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[#F1DDE0]">NEXORA Autonomous Development Center</h2>
                {data.counts.unreadApprovals > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-lg bg-[#702B40] px-2 py-0.5 text-[10px] font-semibold text-[#F1DDE0]">
                    <Bell className="h-3 w-3" />
                    {data.counts.unreadApprovals} new
                  </span>
                )}
              </div>
              <p className="text-xs text-[#D28B96]">
                Current version: <span className="text-[#F1DDE0] font-medium tabular-nums">{data.currentVersion}</span> · All coding, testing, and builds run strictly on the backend.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggleConfig('autoDiscoverEnabled', !data.config.autoDiscoverEnabled)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-medium ${
                  data.config.autoDiscoverEnabled
                    ? 'border-[#D28B96]/55 bg-[#702B40]/55 text-[#F1DDE0]'
                    : 'border-[#D28B96]/20 bg-[#1D1015]/55 text-[#D28B96]'
                }`}
              >
                Auto-Discover: {data.config.autoDiscoverEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggleConfig('autoDevelopStagingEnabled', !data.config.autoDevelopStagingEnabled)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-medium ${
                  data.config.autoDevelopStagingEnabled
                    ? 'border-[#D28B96]/55 bg-[#702B40]/55 text-[#F1DDE0]'
                    : 'border-[#D28B96]/20 bg-[#1D1015]/55 text-[#D28B96]'
                }`}
              >
                Auto-Stage: {data.config.autoDevelopStagingEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadAll()}
                className="nexora-glass-pill inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs text-[#F1DDE0]"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[#D28B96] ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {[
              { label: 'Discoveries', value: data.counts.discoveries },
              { label: 'Under Dev', value: data.counts.inDevelopment },
              { label: 'Awaiting Approval', value: data.counts.pendingApprovals },
              { label: 'Approved / Rejected', value: `${data.counts.approved} / ${data.counts.rejected}` },
              { label: 'Builds / Deploys', value: `${data.counts.builds} / ${data.counts.deployments}` },
            ].map((m) => (
              <div key={m.label} className="nexora-glass-card rounded-2xl p-3.5">
                <p className="text-[11px] text-[#D28B96]">{m.label}</p>
                <p className="mt-1 text-xl font-semibold text-[#F1DDE0] tabular-nums">{m.value}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5 border-b border-[#D28B96]/20 pb-2.5">
            {([
              { id: 'approvals', label: `Approvals (${data.counts.pendingApprovals})`, icon: ShieldAlert },
              { id: 'discoveries', label: `Discoveries (${data.counts.discoveries})`, icon: Sparkles },
              { id: 'pipeline', label: `Proposals & Staging (${data.counts.proposals})`, icon: Code2 },
              { id: 'builds', label: `Builds & Tests (${data.counts.builds})`, icon: Hammer },
              { id: 'deployments', label: `Deploys & Rollback (${data.counts.deployments})`, icon: History },
            ] as const).map((t) => {
              const Icon = t.icon;
              const active = subTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSubTab(t.id)}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium ${
                    active
                      ? 'nexora-accent-button font-semibold'
                      : 'border border-[#D28B96]/20 bg-[#1D1015]/50 text-[#D28B96] hover:border-[#D28B96]/45'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {subTab === 'approvals' && (
            <div className="space-y-4">
              {data.approvals.length === 0 ? (
                <div className="nexora-glass-card rounded-2xl p-5 text-xs text-[#D28B96]">
                  No approval requests yet. Discover a feature, analyze it, and build an isolated release candidate to generate an owner approval request.
                </div>
              ) : (
                data.approvals.map((a) => (
                  <div key={a.id} className="nexora-glass-card rounded-2xl p-5 space-y-3 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[#F1DDE0]">{a.featureName}</h3>
                        <p className="text-[11px] text-[#D28B96] tabular-nums">
                          {a.buildVersion} · SHA-256: {a.artifactSha256.slice(0, 16)}… · {a.status.toUpperCase()}
                        </p>
                      </div>
                      {a.unread && (
                        <span className="rounded-lg bg-[#702B40] px-2 py-0.5 text-[10px] font-semibold text-[#F1DDE0]">
                          NEW
                        </span>
                      )}
                    </div>
                    <p className="text-[#F1DDE0]/90">{a.description}</p>
                    <div className="grid gap-2 sm:grid-cols-2 text-[11px] text-[#F1DDE0]/85">
                      <p><span className="text-[#D28B96] font-medium">Why NEXORA needs it: </span>{a.whyNexoraNeedsIt}</p>
                      <p><span className="text-[#D28B96] font-medium">User benefits: </span>{a.userBenefits}</p>
                      <p><span className="text-[#D28B96] font-medium">Code changes: </span>{a.codeChangeSummary}</p>
                      <p><span className="text-[#D28B96] font-medium">Backend changes: </span>{a.backendChanges}</p>
                      <p><span className="text-[#D28B96] font-medium">API requirements: </span>{a.apiRequirements.join(', ') || 'None'}</p>
                      <p><span className="text-[#D28B96] font-medium">Recurring cost: </span>{a.estimatedRecurringCost}</p>
                      <p><span className="text-[#D28B96] font-medium">Security assessment: </span>{a.securityAssessment}</p>
                      <p><span className="text-[#D28B96] font-medium">Testing results: </span>{a.testingResults}</p>
                      <p className="sm:col-span-2"><span className="text-[#D28B96] font-medium">Rollback plan: </span>{a.rollbackPlan}</p>
                    </div>
                    <input
                      type="text"
                      value={ownerNotes[a.id] || ''}
                      onChange={(e) => setOwnerNotes((p) => ({ ...p, [a.id]: e.target.value }))}
                      placeholder="Optional owner review note"
                      className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
                    />
                    <div className="flex flex-wrap gap-2">
                      {a.status !== 'approved' && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDecision(a.id, 'approve')}
                            className="nexora-accent-button inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDecision(a.id, 'request_changes')}
                            className="nexora-glass-pill inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs text-[#F1DDE0]"
                          >
                            <span>Request Changes</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDecision(a.id, 'reject')}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[#A64C61]/55 bg-[#421B29]/70 px-3.5 py-2 text-xs text-[#F1DDE0]"
                          >
                            <X className="h-3.5 w-3.5" />
                            <span>Reject</span>
                          </button>
                        </>
                      )}
                      {a.status === 'approved' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeploy(a.id)}
                          className="nexora-accent-button inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                        >
                          <Rocket className="h-3.5 w-3.5" />
                          <span>Verify &amp; Trigger Release</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {subTab === 'discoveries' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 nexora-glass-card rounded-2xl p-4">
                <p className="text-xs text-[#D28B96]">
                  Pulls verified official announcements from the Evolution Engine or add a public HTTPS doc URL directly.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSyncDiscoveries()}
                  className="nexora-accent-button inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Sync AI Discoveries</span>
                </button>
              </div>

              <form onSubmit={(e) => void handleManualDiscovery(e)} className="nexora-glass-card rounded-2xl p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-[#F1DDE0]">Log Official Public Feature Discovery</h3>
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    value={manualProvider}
                    onChange={(e) => setManualProvider(e.target.value)}
                    placeholder="Provider (e.g. Google Gemini)"
                    required
                    className="nexora-input rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    value={manualTitle}
                    onChange={(e) => setManualTitle(e.target.value)}
                    placeholder="Feature title"
                    required
                    className="nexora-input rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    type="url"
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="https://official-docs.example/..."
                    required
                    className="nexora-input rounded-xl px-3 py-2 text-xs"
                  />
                </div>
                <textarea
                  value={manualSummary}
                  onChange={(e) => setManualSummary(e.target.value)}
                  placeholder="Summary from official public documentation"
                  required
                  rows={2}
                  className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
                />
                <button type="submit" disabled={busy} className="nexora-glass-pill rounded-xl px-3.5 py-1.5 text-xs text-[#F1DDE0]">
                  Add Discovery
                </button>
              </form>

              <div className="nexora-glass-card rounded-2xl divide-y divide-[#D28B96]/15">
                {data.discoveries.length === 0 ? (
                  <p className="p-4 text-xs text-[#D28B96]">No feature discoveries recorded yet.</p>
                ) : (
                  data.discoveries.map((d) => (
                    <div key={d.id} className="p-4 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#F1DDE0]">{d.title}</span>
                        <span className="text-[#D28B96] tabular-nums">{d.providerName} · {d.capabilityCategory}</span>
                      </div>
                      <p className="text-[#F1DDE0]/85">{d.summary}</p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-[#D28B96] break-all">{d.sourceUrl}</span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAnalyze(d.id)}
                          className="nexora-glass-pill rounded-lg px-3 py-1 text-[11px] text-[#F1DDE0]"
                        >
                          {d.analyzed ? 'View / Re-check Proposal' : 'Analyze Feature'}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {subTab === 'pipeline' && (
            <div className="space-y-4">
              {data.proposals.length === 0 ? (
                <div className="nexora-glass-card rounded-2xl p-5 text-xs text-[#D28B96]">
                  No analyzed feature proposals yet.
                </div>
              ) : (
                data.proposals.map((p) => (
                  <div key={p.id} className="nexora-glass-card rounded-2xl p-4 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#F1DDE0]">{p.title}</span>
                      <span className="text-[#D28B96] uppercase">{p.status.replace('_', ' ')}</span>
                    </div>
                    <p className="text-[#F1DDE0]/85">{p.description}</p>
                    <p className="text-[11px] text-[#D28B96]">
                      Effort: {p.developmentEffort} · Cost: {p.estimatedRecurringCost} · Scopes: {p.restrictedScopes.join(', ')}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDevelop(p.id, false)}
                        className="nexora-accent-button rounded-xl px-3 py-1.5 text-xs font-semibold"
                      >
                        Develop in Isolated Staging
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDevelop(p.id, true)}
                        className="nexora-glass-pill rounded-xl px-3 py-1.5 text-xs text-[#F1DDE0]"
                      >
                        Stage + Full Web Build Check
                      </button>
                    </div>
                  </div>
                ))
              )}

              {data.tasks.length > 0 && (
                <div className="nexora-glass-card rounded-2xl p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-[#F1DDE0]">Recent Pipeline Stage Logs</h3>
                  <div className="divide-y divide-[#D28B96]/15">
                    {data.tasks.slice(0, 12).map((t) => (
                      <div key={t.id} className="py-1.5 flex flex-wrap justify-between gap-2 text-[11px]">
                        <span className="text-[#F1DDE0]">{t.stage}: {t.logSummary}</span>
                        <span className="text-[#D28B96] uppercase">{t.status}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {subTab === 'builds' && (
            <div className="space-y-4">
              <div className="nexora-glass-card rounded-2xl p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F1DDE0]">Automated Build &amp; Packaging Verification</h3>
                    <p className="text-[#D28B96]">{data.androidReadiness.note}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRunBuild('web')}
                      className="nexora-accent-button rounded-xl px-3.5 py-2 text-xs font-semibold"
                    >
                      Run Web Lint &amp; Build
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRunBuild('android_check')}
                      className="nexora-glass-pill rounded-xl px-3.5 py-2 text-xs text-[#F1DDE0]"
                    >
                      Check Android Readiness
                    </button>
                  </div>
                </div>
                {!data.androidReadiness.ready && (
                  <p className="text-[11px] text-[#F1DDE0]/75">
                    Missing for APK/Play Store packaging: {data.androidReadiness.missing.join(', ')}
                  </p>
                )}
              </div>

              <div className="nexora-glass-card rounded-2xl divide-y divide-[#D28B96]/15">
                {data.builds.length === 0 ? (
                  <p className="p-4 text-xs text-[#D28B96]">No builds run yet.</p>
                ) : (
                  data.builds.map((b) => (
                    <div key={b.id} className="p-4 space-y-1 text-xs">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span className="font-semibold text-[#F1DDE0]">{b.versionTag} ({b.target})</span>
                        <span className="text-[#D28B96] tabular-nums">{b.status.toUpperCase()} · {b.durationMs}ms</span>
                      </div>
                      <p className="text-[#F1DDE0]/85">{b.summary}</p>
                      {b.outputTail && (
                        <pre className="mt-1 overflow-x-auto rounded-lg bg-[#1D1015]/70 p-2 text-[10px] text-[#D28B96] whitespace-pre-wrap">
                          {b.outputTail}
                        </pre>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {subTab === 'deployments' && (
            <div className="space-y-4">
              {!data.deployWebhookConfigured && (
                <div className="rounded-2xl border border-[#D28B96]/30 bg-[#421B29]/55 p-4 text-xs text-[#D28B96]">
                  Automated remote CI/CD webhook is not configured (`SELFDEV_DEPLOY_WEBHOOK_URL`). Approved releases stop honestly at <span className="text-[#F1DDE0] font-medium">verified_ready</span> until connected to `.github/workflows/nexora-autonomous-release.yml`.
                </div>
              )}

              <div className="nexora-glass-card rounded-2xl divide-y divide-[#D28B96]/15">
                {data.deployments.length === 0 ? (
                  <p className="p-4 text-xs text-[#D28B96]">No deployment records yet.</p>
                ) : (
                  data.deployments.map((d) => (
                    <div key={d.id} className="p-4 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#F1DDE0]">
                          {d.previousVersionTag} → {d.versionTag}
                        </span>
                        <span className="text-[#D28B96] uppercase">{d.status} ({d.deploymentMode})</span>
                      </div>
                      <p className="text-[#F1DDE0]/85">{d.logSummary}</p>
                      <p className="text-[11px] text-[#D28B96] tabular-nums">
                        Backup SHA-256: {d.backupSha256.slice(0, 14)}… · Verified Artifact: {d.verifiedArtifactSha256.slice(0, 14)}…
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRollback(d.id)}
                        className="nexora-glass-pill inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] text-[#F1DDE0]"
                      >
                        <RotateCcw className="h-3 w-3 text-[#D28B96]" />
                        <span>Rollback to {d.previousVersionTag}</span>
                      </button>
                    </div>
                  ))
                )}
              </div>

              {data.rollbacks.length > 0 && (
                <div className="nexora-glass-card rounded-2xl p-4 space-y-2 text-xs">
                  <h3 className="font-semibold text-[#F1DDE0]">Rollback History</h3>
                  {data.rollbacks.map((r) => (
                    <p key={r.id} className="text-[#D28B96] tabular-nums">
                      {r.fromVersionTag} → {r.toVersionTag} · {r.reason} · {new Date(r.createdAt).toLocaleString()}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
