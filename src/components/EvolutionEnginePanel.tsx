import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  Bug,
  CheckCircle2,
  Database,
  Globe,
  Loader2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import { evolutionFetch } from '../lib/evolutionClient';

interface EvolutionConfig {
  learningEnabled: boolean;
  schedulerEnabled: boolean;
  bugMonitoringEnabled: boolean;
  radarEnabled: boolean;
  dailyJobLimit: number;
  intervalMinutes: number;
}

interface EvolutionOverview {
  executionMode: 'backend_only';
  config: EvolutionConfig;
  schedulerTimerActive: boolean;
  jobsRunToday: number;
  queuedJobs: number;
  completedJobs: number;
  failedJobs: number;
  totalUpdates: number;
  openBugs: number;
  pendingProposals: number;
  totalSourcesEnabled: number;
  lastSuccessfulRunAt: string | null;
  health: 'healthy' | 'degraded' | 'paused';
  cronSecretConfigured: boolean;
  supabaseSync: {
    configured: boolean;
    serviceKeyPresent: boolean;
    tablesReady: boolean;
    missingTables: string[];
    lastCheckedAt: string | null;
    lastError: string | null;
  };
  domains: Array<{
    domain: string;
    label: string;
    enabled: boolean;
    sourcesCount: number;
    updatesCount: number;
    lastRunAt: string | null;
  }>;
}

interface JobRow {
  id: string;
  jobType: string;
  domain: string;
  status: string;
  priority: number;
  attemptCount: number;
  maxAttempts: number;
  resultSummary: string | null;
  lastError: string | null;
  createdAt: string;
  finishedAt: string | null;
}

interface UpdateRow {
  id: string;
  domain: string;
  providerName: string;
  title: string;
  summary: string;
  sourceUrl: string;
  verificationStatus: string;
  confidenceScore: number;
  discoveredAt: string;
}

interface BugRow {
  id: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  routeOrModule: string;
  rootCause: string;
  candidateFix: string;
  stagingTestStatus: string;
  stagingTestSummary: string;
  status: string;
  occurrenceCount: number;
  lastSeenAt: string;
}

interface SourceRow {
  id: string;
  name: string;
  domain: string;
  url: string;
  sourceType: string;
  scheduleHours: number;
  enabled: boolean;
  lastStatus: string;
  lastCheckedAt: string | null;
  lastError: string | null;
}

interface HistoryRow {
  id: string;
  domain: string;
  title: string;
  summary: string;
  sourceUrl: string | null;
  verificationStatus: string;
  confidenceScore: number;
  status: string;
  durationMs: number;
  createdAt: string;
}

interface AuditRow {
  id: string;
  actor: string;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  outcome: string;
  detail: string;
  createdAt: string;
}

type SubTab = 'radar' | 'jobs' | 'bugs' | 'sources' | 'history' | 'audit';

export function EvolutionEnginePanel({
  supabaseAccessToken,
}: {
  supabaseAccessToken: string | null;
}) {
  const [subTab, setSubTab] = useState<SubTab>('radar');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [overview, setOverview] = useState<EvolutionOverview | null>(null);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [updates, setUpdates] = useState<UpdateRow[]>([]);
  const [bugs, setBugs] = useState<BugRow[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditRow[]>([]);

  const [newSourceName, setNewSourceName] = useState('');
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [newSourceDomain, setNewSourceDomain] = useState('ai_research');

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((p) => (p === msg ? null : p)), 3600);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, jb, up, bg, src, hi, au] = await Promise.all([
        evolutionFetch<EvolutionOverview>('/owner/overview', { supabaseAccessToken }),
        evolutionFetch<{ jobs: JobRow[] }>('/owner/jobs', { supabaseAccessToken }),
        evolutionFetch<{ updates: UpdateRow[] }>('/owner/updates', { supabaseAccessToken }),
        evolutionFetch<{ bugs: BugRow[] }>('/owner/bugs', { supabaseAccessToken }),
        evolutionFetch<{ sources: SourceRow[] }>('/owner/sources', { supabaseAccessToken }),
        evolutionFetch<{ history: HistoryRow[] }>('/owner/history', { supabaseAccessToken }),
        evolutionFetch<{ auditLogs: AuditRow[] }>('/owner/audit', { supabaseAccessToken }),
      ]);
      setOverview(ov);
      setJobs(jb.jobs);
      setUpdates(up.updates);
      setBugs(bg.bugs);
      setSources(src.sources);
      setHistory(hi.history);
      setAuditLogs(au.auditLogs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Evolution Engine.');
    } finally {
      setLoading(false);
    }
  }, [supabaseAccessToken]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updateConfig = async (patch: Partial<EvolutionConfig>) => {
    setBusy(true);
    setError(null);
    try {
      await evolutionFetch('/owner/config', {
        method: 'PUT',
        body: patch,
        supabaseAccessToken,
      });
      await loadAll();
      flash('Backend configuration updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update config.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunNext = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await evolutionFetch<{ ran: boolean; reason: string }>('/owner/jobs/run-next', {
        method: 'POST',
        supabaseAccessToken,
      });
      await loadAll();
      flash(res.reason || (res.ran ? 'Backend job completed.' : 'No due job executed.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run next backend job.');
    } finally {
      setBusy(false);
    }
  };

  const handleEnqueueRadar = async () => {
    setBusy(true);
    setError(null);
    try {
      await evolutionFetch('/owner/jobs/enqueue', {
        method: 'POST',
        body: { jobType: 'ai_radar', domain: 'tech_radar', priority: 2 },
        supabaseAccessToken,
      });
      await loadAll();
      flash('Tech Radar job queued on backend.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not enqueue job.');
    } finally {
      setBusy(false);
    }
  };

  const handleBugScan = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await evolutionFetch<{ summary: string }>('/owner/bugs/scan', {
        method: 'POST',
        supabaseAccessToken,
      });
      await loadAll();
      flash(res.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bug scan failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddSource = async (e: FormEvent) => {
    e.preventDefault();
    if (!newSourceName.trim() || !newSourceUrl.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await evolutionFetch('/owner/sources', {
        method: 'POST',
        body: { name: newSourceName.trim(), url: newSourceUrl.trim(), domain: newSourceDomain },
        supabaseAccessToken,
      });
      setNewSourceName('');
      setNewSourceUrl('');
      await loadAll();
      flash('Trusted HTTPS source registered.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add source.');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="flex items-center gap-2 py-12 text-sm text-[#D28B96]">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading backend Evolution Engine…</span>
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

      {overview && !overview.supabaseSync.tablesReady && (
        <div className="rounded-2xl border border-[#A64C61]/50 bg-[#421B29]/65 p-4 text-xs text-[#F1DDE0] space-y-1.5">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 text-[#D28B96] shrink-0" />
            <span>Supabase Migration Pending (Backend Local Vault Active)</span>
          </div>
          <p className="text-[#D28B96]">
            {overview.supabaseSync.lastError ||
              'Run supabase/migrations/20261230_nexora_evolution_engine.sql and deploy nexora-evolution-worker to enable cloud persistence & pg_cron scheduling.'}
          </p>
          {overview.supabaseSync.missingTables.length > 0 && (
            <p className="text-[11px] text-[#F1DDE0]/75 break-words">
              Missing / unverified tables: {overview.supabaseSync.missingTables.join(', ')}
            </p>
          )}
        </div>
      )}

      {overview && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Engine Mode', value: 'Backend Only', sub: `Health: ${overview.health}` },
              {
                label: 'Jobs Today',
                value: `${overview.jobsRunToday} / ${overview.config.dailyJobLimit}`,
                sub: `${overview.queuedJobs} queued · ${overview.failedJobs} failed`,
              },
              { label: 'Verified Updates', value: String(overview.totalUpdates), sub: `${overview.totalSourcesEnabled} trusted sources` },
              { label: 'Open Bugs / Proposals', value: `${overview.openBugs} / ${overview.pendingProposals}`, sub: overview.lastSuccessfulRunAt ? `Last ok: ${new Date(overview.lastSuccessfulRunAt).toLocaleString()}` : 'No runs yet' },
            ].map((m) => (
              <div key={m.label} className="nexora-glass-card rounded-2xl p-4">
                <p className="text-xs text-[#D28B96]">{m.label}</p>
                <p className="mt-1.5 text-xl font-semibold text-[#F1DDE0] tabular-nums">{m.value}</p>
                <p className="mt-1 text-[11px] text-[#F1DDE0]/70 truncate">{m.sub}</p>
              </div>
            ))}
          </div>

          <div className="nexora-glass-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#F1DDE0]">Owner Control Center (Backend Execution)</h2>
                <p className="mt-0.5 text-xs text-[#D28B96]">
                  All learning, research, bug detection, and scheduling execute exclusively on the server/Supabase backend.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleEnqueueRadar()}
                  className="nexora-glass-pill inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5 text-[#D28B96]" />
                  <span>Queue Radar Job</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRunNext()}
                  className="nexora-accent-button inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  <span>Run Next Job</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleBugScan()}
                  className="nexora-glass-pill inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[#F1DDE0] disabled:opacity-50"
                >
                  <Bug className="h-3.5 w-3.5 text-[#D28B96]" />
                  <span>Run Bug Scan</span>
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadAll()}
                  className="nexora-glass-pill inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[#F1DDE0]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-[#D28B96] ${loading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {([
                { key: 'learningEnabled', label: 'Background Learning' },
                { key: 'schedulerEnabled', label: 'Auto Scheduler' },
                { key: 'bugMonitoringEnabled', label: 'Bug Monitoring' },
                { key: 'radarEnabled', label: 'Technology Radar' },
              ] as const).map((toggle) => {
                const active = overview.config[toggle.key];
                return (
                  <button
                    key={toggle.key}
                    type="button"
                    disabled={busy}
                    onClick={() => void updateConfig({ [toggle.key]: !active })}
                    className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-[#D28B96]/55 bg-[#702B40]/55 text-[#F1DDE0]'
                        : 'border-[#D28B96]/20 bg-[#1D1015]/55 text-[#D28B96]'
                    }`}
                  >
                    <span>{toggle.label}</span>
                    <span className="tabular-nums">{active ? 'ON' : 'OFF'}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {overview.domains.map((d) => (
              <div key={d.domain} className="nexora-glass-card rounded-2xl p-3.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F1DDE0]">{d.label}</span>
                  <span className={`text-[10px] ${d.enabled ? 'text-[#F1DDE0]' : 'text-[#D28B96]/75'}`}>
                    {d.enabled ? 'Active' : 'Paused'}
                  </span>
                </div>
                <p className="text-[11px] text-[#D28B96] tabular-nums">
                  {d.sourcesCount} sources · {d.updatesCount} updates
                </p>
                <p className="text-[10px] text-[#F1DDE0]/60">
                  {d.lastRunAt ? `Last: ${new Date(d.lastRunAt).toLocaleString()}` : 'Not run yet'}
                </p>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="flex flex-wrap gap-1.5 border-b border-[#D28B96]/20 pb-2.5">
        {([
          { id: 'radar', label: 'AI & Tech Radar', icon: Radio },
          { id: 'jobs', label: 'Background Jobs', icon: Activity },
          { id: 'bugs', label: 'Bug Reports', icon: Bug },
          { id: 'sources', label: 'Trusted Sources', icon: Globe },
          { id: 'history', label: 'Learning History', icon: Database },
          { id: 'audit', label: 'Audit Logs', icon: Shield },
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

      {subTab === 'radar' && (
        <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1DDE0]">Latest AI &amp; Technology Radar Updates</h3>
          {updates.length === 0 ? (
            <p className="text-xs text-[#D28B96]">No verified updates fetched by the backend yet. Queue a Radar job or enable the scheduler.</p>
          ) : (
            <div className="divide-y divide-[#D28B96]/15">
              {updates.map((u) => (
                <div key={u.id} className="py-3 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#F1DDE0]">{u.title}</span>
                    <span className="text-[#D28B96] tabular-nums">
                      {u.providerName} · {u.verificationStatus} · {Math.round(u.confidenceScore * 100)}%
                    </span>
                  </div>
                  <p className="text-[#F1DDE0]/85 whitespace-pre-wrap">{u.summary}</p>
                  <p className="text-[11px] text-[#D28B96] break-all">
                    {u.sourceUrl} · {new Date(u.discoveredAt).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'jobs' && (
        <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1DDE0]">Backend Job Queue</h3>
          {jobs.length === 0 ? (
            <p className="text-xs text-[#D28B96]">No background jobs queued yet.</p>
          ) : (
            <div className="divide-y divide-[#D28B96]/15">
              {jobs.map((j) => (
                <div key={j.id} className="py-2.5 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#F1DDE0]">
                      {j.jobType} ({j.domain})
                    </span>
                    <span className="text-[#D28B96] tabular-nums">
                      {j.status.toUpperCase()} · attempt {j.attemptCount}/{j.maxAttempts}
                    </span>
                  </div>
                  {(j.resultSummary || j.lastError) && (
                    <p className="text-[#F1DDE0]/80">{j.resultSummary || j.lastError}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'bugs' && (
        <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1DDE0]">Backend Bug Reports (Static Staging Only)</h3>
          {bugs.length === 0 ? (
            <p className="text-xs text-[#D28B96]">No backend runtime errors captured.</p>
          ) : (
            <div className="divide-y divide-[#D28B96]/15">
              {bugs.map((b) => (
                <div key={b.id} className="py-3 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#F1DDE0]">
                      [{b.severity.toUpperCase()}] {b.title}
                    </span>
                    <span className="text-[#D28B96] tabular-nums">
                      {b.status} · ×{b.occurrenceCount} · staging: {b.stagingTestStatus}
                    </span>
                  </div>
                  <p className="text-[#F1DDE0]/85"><span className="text-[#D28B96]">Root cause:</span> {b.rootCause}</p>
                  <p className="text-[#F1DDE0]/85"><span className="text-[#D28B96]">Candidate fix (unapplied):</span> {b.candidateFix}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {b.status !== 'resolved' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void evolutionFetch(`/owner/bugs/${b.id}/status`, {
                            method: 'POST',
                            body: { status: 'resolved' },
                            supabaseAccessToken,
                          }).then(() => loadAll())
                        }
                        className="nexora-glass-pill inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] text-[#F1DDE0]"
                      >
                        <CheckCircle2 className="h-3 w-3 text-[#D28B96]" />
                        <span>Mark Resolved</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'sources' && (
        <div className="space-y-4">
          <form onSubmit={(e) => void handleAddSource(e)} className="nexora-glass-card rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-semibold text-[#F1DDE0]">Add Trusted Public HTTPS Source</h3>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <input
                type="text"
                value={newSourceName}
                onChange={(e) => setNewSourceName(e.target.value)}
                placeholder="Source name"
                required
                className="nexora-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                type="url"
                value={newSourceUrl}
                onChange={(e) => setNewSourceUrl(e.target.value)}
                placeholder="https://official-docs.example/changelog"
                required
                className="nexora-input rounded-xl px-3 py-2 text-xs"
              />
              <div className="flex gap-2">
                <select
                  value={newSourceDomain}
                  onChange={(e) => setNewSourceDomain(e.target.value)}
                  className="nexora-input flex-1 rounded-xl px-2.5 py-2 text-xs"
                >
                  <option value="ai_research" className="bg-[#1D1015]">AI Research</option>
                  <option value="coding" className="bg-[#1D1015]">Coding</option>
                  <option value="creative" className="bg-[#1D1015]">Creative</option>
                  <option value="communication" className="bg-[#1D1015]">Communication</option>
                  <option value="tech_radar" className="bg-[#1D1015]">Tech Radar</option>
                  <option value="security" className="bg-[#1D1015]">Security</option>
                </select>
                <button
                  type="submit"
                  disabled={busy}
                  className="nexora-accent-button rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap"
                >
                  Add
                </button>
              </div>
            </div>
          </form>

          <div className="nexora-glass-card rounded-2xl divide-y divide-[#D28B96]/15">
            {sources.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 p-3.5 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-[#F1DDE0] truncate">{s.name}</p>
                  <p className="text-[11px] text-[#D28B96] break-all">
                    {s.domain} · {s.lastStatus} · {s.url}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void evolutionFetch(`/owner/sources/${s.id}`, {
                        method: 'PATCH',
                        body: { enabled: !s.enabled },
                        supabaseAccessToken,
                      }).then(() => loadAll())
                    }
                    className={`rounded-lg border px-2.5 py-1 text-[11px] ${
                      s.enabled
                        ? 'border-[#D28B96]/50 bg-[#702B40]/50 text-[#F1DDE0]'
                        : 'border-[#D28B96]/20 bg-[#1D1015]/50 text-[#D28B96]'
                    }`}
                  >
                    {s.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void evolutionFetch(`/owner/sources/${s.id}`, {
                        method: 'DELETE',
                        supabaseAccessToken,
                      }).then(() => loadAll())
                    }
                    className="rounded-lg border border-[#D28B96]/20 p-1.5 text-[#D28B96] hover:text-[#F1DDE0]"
                    aria-label={`Remove ${s.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'history' && (
        <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1DDE0]">Evolution Execution History</h3>
          {history.length === 0 ? (
            <p className="text-xs text-[#D28B96]">No backend evolution runs recorded yet.</p>
          ) : (
            <div className="divide-y divide-[#D28B96]/15">
              {history.map((h) => (
                <div key={h.id} className="py-2.5 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#F1DDE0]">{h.title}</span>
                    <span className="text-[#D28B96] tabular-nums">
                      {h.status} · {h.durationMs}ms · {new Date(h.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-[#F1DDE0]/85">{h.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'audit' && (
        <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#F1DDE0]">Security &amp; Owner Audit Trail</h3>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-[#D28B96]">No audit events logged yet.</p>
          ) : (
            <div className="divide-y divide-[#D28B96]/15">
              {auditLogs.map((a) => (
                <div key={a.id} className="py-2.5 space-y-0.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#F1DDE0]">{a.action}</span>
                    <span className="text-[#D28B96] tabular-nums">
                      {a.actor} · {a.outcome} · {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-[#F1DDE0]/80">{a.detail}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
