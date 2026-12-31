import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Brain,
  Check,
  FlaskConical,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { learningFetch } from '../lib/learningClient';
import { EvolutionEnginePanel } from './EvolutionEnginePanel';
import { AutonomousDevCenterPanel } from './AutonomousDevCenterPanel';

interface LearningBrainDashboardProps {
  supabaseAccessToken: string | null;
  onClose: () => void;
}

type TabId = 'overview' | 'selfdev' | 'evolution' | 'approvals' | 'knowledge' | 'experiments' | 'features' | 'history';

interface OverviewResponse {
  metrics: {
    topicsLearned: number;
    totalVerifiedEntries: number;
    totalKnowledgeEntries: number;
    learningSessions: number;
    providersConsulted: string[];
    pendingImprovements: number;
    approvedImprovements: number;
    rejectedImprovements: number;
    failedExperiments: number;
    averageConfidence: number;
    lastSuccessfulSession: string | null;
  };
  providers: Array<{
    providerId: string;
    name: string;
    configured: boolean;
    enabled: boolean;
    model: string;
    reason: string;
  }>;
  scheduler: {
    enabled: boolean;
    dailyLimit: number;
    intervalMinutes: number;
    useWebVerification: boolean;
    lastRunAt: string | null;
    lastOutcome: string | null;
    runsToday: number;
    timerActive: boolean;
  };
  categories: string[];
  supabaseConfigured: boolean;
  personalBrainCounts: { projects: number; personalKnowledge: number; skills: number };
}

interface KnowledgeEntry {
  id: string;
  title: string;
  content: string;
  category: string;
  knowledgeKind: string;
  verificationStatus: string;
  confidenceScore: number;
  providersConsulted: string[];
  disagreements: string[];
  sources: Array<{ id: string; sourceTitle: string; sourceUrl: string | null; sourceType: string }>;
  createdAt: string;
}

interface QueueItem {
  id: string;
  topic: string;
  category: string;
  priority: number;
  status: string;
  authorizedByOwner: boolean;
  lastError: string | null;
}

interface Proposal {
  id: string;
  title: string;
  changeScope: string;
  problemIdentified: string;
  proposedSolution: string;
  expectedBenefits: string;
  risks: string;
  requiredResources: string;
  estimatedCost: string;
  implementationPlan: string[];
  testResults: string;
  status: 'pending' | 'approved' | 'rejected' | 'rolled_back';
  ownerNote: string | null;
  createdAt: string;
}

interface Experiment {
  id: string;
  title: string;
  experimentType: string;
  baselineScore: number;
  candidateScore: number;
  safetyPassed: boolean;
  safetyFindings: string[];
  summary: string;
  version: number;
  status: string;
  createdAt: string;
}

interface RollbackEntry {
  id: string;
  proposalTitle: string;
  fromStatus: string;
  toStatus: string;
  note: string;
  at: string;
}

interface FeatureRow {
  featureKey: string;
  featureName: string;
  description: string;
  implementationStatus: string;
  frontendAvailable: boolean;
  backendAvailable: boolean;
  requiredPermissions: string[];
  requiredApiConnections: string[];
  knownLimitations: string[];
  operationalSummary: string;
}

interface SkyDiag {
  operational: boolean;
  windowsAgentConnected: boolean;
  aiProviderReady: boolean;
  workingItems: string[];
  failingItems: string[];
  rootCause: string;
  repairSuggestion: string;
  requiresApprovalFor: string[];
}

interface LearningSession {
  id: string;
  topic: string;
  category: string;
  triggerMode: string;
  status: string;
  providersConsulted: string[];
  providersUnavailable: Array<{ providerId: string; reason: string }>;
  disagreements: string[];
  entriesSaved: number;
  duplicatesSkipped: number;
  confidenceScore: number;
  summary: string;
  startedAt: string;
}

const TABS: Array<{ id: TabId; label: string; icon: typeof Brain }> = [
  { id: 'overview', label: 'Council & Overview', icon: Brain },
  { id: 'selfdev', label: 'Autonomous Dev', icon: Rocket },
  { id: 'evolution', label: 'Evolution Engine', icon: Activity },
  { id: 'approvals', label: 'Approvals', icon: ShieldCheck },
  { id: 'knowledge', label: 'Knowledge & Queue', icon: BookOpen },
  { id: 'experiments', label: 'Sandbox', icon: FlaskConical },
  { id: 'features', label: 'Self-Knowledge', icon: Search },
  { id: 'history', label: 'History', icon: History },
];

export function LearningBrainDashboard({
  supabaseAccessToken,
  onClose,
}: LearningBrainDashboardProps) {
  const [tab, setTab] = useState<TabId>('overview');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [knowledge, setKnowledge] = useState<KnowledgeEntry[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [rollbacks, setRollbacks] = useState<RollbackEntry[]>([]);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [features, setFeatures] = useState<FeatureRow[]>([]);
  const [skyDiag, setSkyDiag] = useState<SkyDiag | null>(null);
  const [sessions, setSessions] = useState<LearningSession[]>([]);
  const [feedback, setFeedback] = useState<Array<{ id: string; category: string; message: string; createdAt: string }>>([]);

  // Forms
  const [councilTopic, setCouncilTopic] = useState('');
  const [councilCategory, setCouncilCategory] = useState('AI');
  const [lastCouncilSession, setLastCouncilSession] = useState<LearningSession | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [queueTopic, setQueueTopic] = useState('');
  const [queueCategory, setQueueCategory] = useState('Programming');
  const [manualTitle, setManualTitle] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [manualSourceUrl, setManualSourceUrl] = useState('');
  const [expTitle, setExpTitle] = useState('');
  const [expType, setExpType] = useState<'prompt' | 'skill' | 'workflow' | 'code_check' | 'retrieval' | 'automation'>('prompt');
  const [expContent, setExpContent] = useState('');
  const [proposalFilter, setProposalFilter] = useState<'pending' | 'approved' | 'rejected' | 'rolled_back'>('pending');

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((p) => (p === msg ? null : p)), 3400);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, kn, q, prop, exp, feat, ses] = await Promise.all([
        learningFetch<OverviewResponse>('/owner/overview', { supabaseAccessToken }),
        learningFetch<{ entries: KnowledgeEntry[] }>(
          `/owner/knowledge?category=${encodeURIComponent(categoryFilter)}&q=${encodeURIComponent(searchQuery)}`,
          { supabaseAccessToken },
        ),
        learningFetch<{ queue: QueueItem[] }>('/owner/queue', { supabaseAccessToken }),
        learningFetch<{ proposals: Proposal[]; rollbacks: RollbackEntry[] }>('/owner/proposals', { supabaseAccessToken }),
        learningFetch<{ experiments: Experiment[] }>('/owner/experiments', { supabaseAccessToken }),
        learningFetch<{ features: FeatureRow[]; skyDiagnostic: SkyDiag }>('/owner/features', { supabaseAccessToken }),
        learningFetch<{ sessions: LearningSession[]; feedback: Array<{ id: string; category: string; message: string; createdAt: string }> }>(
          '/owner/sessions',
          { supabaseAccessToken },
        ),
      ]);
      setOverview(ov);
      setKnowledge(kn.entries);
      setQueue(q.queue);
      setProposals(prop.proposals);
      setRollbacks(prop.rollbacks);
      setExperiments(exp.experiments);
      setFeatures(feat.features);
      setSkyDiag(feat.skyDiagnostic);
      setSessions(ses.sessions);
      setFeedback(ses.feedback);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Learning Brain dashboard.');
    } finally {
      setLoading(false);
    }
  }, [supabaseAccessToken, categoryFilter, searchQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRunCouncil = async (e: FormEvent) => {
    e.preventDefault();
    if (!councilTopic.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await learningFetch<{ session: LearningSession }>('/owner/council/research', {
        method: 'POST',
        body: { topic: councilTopic.trim(), category: councilCategory, useWebVerification: true },
        supabaseAccessToken,
      });
      setLastCouncilSession(res.session);
      setCouncilTopic('');
      flash(res.session.summary);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Council research failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSchedulerPatch = async (patch: Record<string, unknown>) => {
    setBusy(true);
    try {
      await learningFetch('/owner/scheduler/settings', { method: 'PUT', body: patch, supabaseAccessToken });
      await loadAll();
      flash('Scheduler settings updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update scheduler.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunCycleNow = async () => {
    setBusy(true);
    try {
      const res = await learningFetch<{ ran: boolean; reason: string }>('/owner/scheduler/run-now', {
        method: 'POST',
        supabaseAccessToken,
      });
      flash(res.reason);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Learning cycle failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyzeProposals = async () => {
    setBusy(true);
    try {
      const res = await learningFetch<{ created: Proposal[] }>('/owner/proposals/analyze', {
        method: 'POST',
        supabaseAccessToken,
      });
      flash(
        res.created.length > 0
          ? `Generated ${res.created.length} new improvement proposal(s) for review.`
          : 'No new issues found since last check.',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (id: string, decision: 'approve' | 'reject' | 'rollback') => {
    setBusy(true);
    try {
      await learningFetch(`/owner/proposals/${id}/decision`, {
        method: 'POST',
        body: { decision },
        supabaseAccessToken,
      });
      flash(`Proposal marked ${decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'rolled back'}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddQueue = async (e: FormEvent) => {
    e.preventDefault();
    if (!queueTopic.trim()) return;
    setBusy(true);
    try {
      await learningFetch('/owner/queue', {
        method: 'POST',
        body: { topic: queueTopic.trim(), category: queueCategory, authorizedByOwner: true },
        supabaseAccessToken,
      });
      setQueueTopic('');
      await loadAll();
      flash('Topic added to authorized queue.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add topic.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddManualKnowledge = async (e: FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim() || !manualContent.trim()) return;
    setBusy(true);
    try {
      const res = await learningFetch<{ duplicate: boolean }>('/owner/knowledge', {
        method: 'POST',
        body: {
          title: manualTitle.trim(),
          content: manualContent.trim(),
          category: councilCategory,
          sourceUrl: manualSourceUrl.trim() || undefined,
          sourceTitle: manualSourceUrl.trim() ? 'Owner Documentation Link' : 'Owner Entry',
        },
        supabaseAccessToken,
      });
      setManualTitle('');
      setManualContent('');
      setManualSourceUrl('');
      flash(res.duplicate ? 'Duplicate knowledge skipped.' : 'Verified entry saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save knowledge.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunExperiment = async (e: FormEvent) => {
    e.preventDefault();
    if (!expTitle.trim() || !expContent.trim()) return;
    setBusy(true);
    try {
      const res = await learningFetch<{ experiment: Experiment }>('/owner/experiments/run', {
        method: 'POST',
        body: { title: expTitle.trim(), experimentType: expType, candidateContent: expContent.trim() },
        supabaseAccessToken,
      });
      setExpTitle('');
      setExpContent('');
      flash(res.experiment.summary);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sandbox experiment failed.');
    } finally {
      setBusy(false);
    }
  };

  const filteredProposals = proposals.filter((p) => p.status === proposalFilter);

  return (
    <div className="nexora-backdrop fixed inset-0 z-40 flex h-[100dvh] w-full flex-col overflow-hidden text-[#F1DDE0]">
      <header className="nexora-glass-header flex h-14 shrink-0 items-center justify-between gap-4 px-4 sm:px-6 pt-[env(safe-area-inset-top)]">
        <button
          type="button"
          onClick={onClose}
          className="nexora-glass-pill inline-flex min-h-[38px] items-center gap-2 rounded-xl px-3.5 text-xs font-medium text-[#F1DDE0] hover:border-[#D28B96]/60 whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="h-4 w-4 text-[#D28B96]" />
          <span>Close</span>
        </button>

        <span
          className="truncate text-sm font-semibold tracking-[0.14em] text-[#F1DDE0] whitespace-nowrap"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Learning Brain
        </span>

        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="nexora-glass-pill inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-[#F1DDE0] whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#D28B96] ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="hidden lg:flex w-56 shrink-0 flex-col border-r border-[#D28B96]/15 bg-[#421B29]/25 p-3 space-y-1">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  active ? 'nexora-nav-active' : 'text-[#F1DDE0]/80 hover:bg-[#702B40]/35'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#F1DDE0]' : 'text-[#D28B96]'}`} />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <nav className="flex lg:hidden gap-1.5 overflow-x-auto border-b border-[#D28B96]/15 bg-[#421B29]/20 px-3 py-2 shrink-0 nexora-scroll">
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap ${
                    active ? 'nexora-accent-button font-semibold' : 'border border-[#D28B96]/20 bg-[#1D1015]/50 text-[#D28B96]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          <main className="nexora-scroll min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 lg:px-8 pb-[max(2rem,env(safe-area-inset-bottom))]">
            <div className="mx-auto max-w-6xl space-y-6">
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

              {loading && !overview ? (
                <div className="flex items-center gap-2 py-12 text-sm text-[#D28B96]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading owner Learning Brain…</span>
                </div>
              ) : (
                <>
                  {tab === 'selfdev' && (
                    <AutonomousDevCenterPanel supabaseAccessToken={supabaseAccessToken} />
                  )}

                  {tab === 'evolution' && (
                    <EvolutionEnginePanel supabaseAccessToken={supabaseAccessToken} />
                  )}

                  {tab === 'overview' && overview && (
                    <div className="space-y-6">
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        {[
                          { label: 'Verified Knowledge', value: `${overview.metrics.totalVerifiedEntries} / ${overview.metrics.totalKnowledgeEntries}` },
                          { label: 'Learning Sessions', value: String(overview.metrics.learningSessions) },
                          { label: 'Pending Approvals', value: String(overview.metrics.pendingImprovements) },
                          { label: 'Avg Confidence', value: `${Math.round(overview.metrics.averageConfidence * 100)}%` },
                        ].map((m) => (
                          <div key={m.label} className="nexora-glass-card rounded-2xl p-4">
                            <p className="text-xs text-[#D28B96]">{m.label}</p>
                            <p className="mt-1.5 text-2xl font-semibold text-[#F1DDE0] tabular-nums">{m.value}</p>
                          </div>
                        ))}
                      </div>

                      <div className="grid gap-4 lg:grid-cols-2">
                        <form onSubmit={(e) => void handleRunCouncil(e)} className="nexora-glass-card rounded-2xl p-5 space-y-3.5">
                          <div>
                            <h2 className="text-sm font-semibold text-[#F1DDE0]">Multi-AI Knowledge Council</h2>
                            <p className="mt-1 text-xs text-[#D28B96]">
                              Consults only configured providers, compares claims, checks public references, and skips duplicates.
                            </p>
                          </div>
                          <input
                            type="text"
                            value={councilTopic}
                            onChange={(e) => setCouncilTopic(e.target.value)}
                            placeholder="Research topic (e.g. Modern robotics PID vs MPC control)"
                            required
                            className="nexora-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                          />
                          <div className="flex flex-wrap gap-2">
                            <select
                              value={councilCategory}
                              onChange={(e) => setCouncilCategory(e.target.value)}
                              className="nexora-input rounded-xl px-3 py-2 text-xs"
                            >
                              {overview.categories.map((c) => (
                                <option key={c} value={c} className="bg-[#1D1015] text-[#F1DDE0]">{c}</option>
                              ))}
                            </select>
                            <button
                              type="submit"
                              disabled={busy || !councilTopic.trim()}
                              className="nexora-accent-button inline-flex min-h-[38px] items-center gap-2 rounded-xl px-4 text-xs font-semibold disabled:opacity-50"
                            >
                              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                              <span>Consult Council</span>
                            </button>
                          </div>
                          {lastCouncilSession && (
                            <div className="border-t border-[#D28B96]/15 pt-3 space-y-1.5 text-xs">
                              <p className="text-[#F1DDE0]">{lastCouncilSession.summary}</p>
                              <p className="text-[#D28B96] tabular-nums">
                                Consulted: {lastCouncilSession.providersConsulted.join(', ') || 'None'} · Confidence: {Math.round(lastCouncilSession.confidenceScore * 100)}%
                              </p>
                              {lastCouncilSession.disagreements.length > 0 && (
                                <p className="text-[#D28B96]">Disagreements: {lastCouncilSession.disagreements.join(' ')}</p>
                              )}
                            </div>
                          )}
                        </form>

                        <div className="nexora-glass-card rounded-2xl p-5 space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <h2 className="text-sm font-semibold text-[#F1DDE0]">Scheduled Background Learning</h2>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleSchedulerPatch({ enabled: !overview.scheduler.enabled })}
                              className="nexora-glass-pill rounded-xl px-3 py-1.5 text-xs font-medium text-[#F1DDE0]"
                            >
                              {overview.scheduler.enabled ? 'Pause' : 'Enable'}
                            </button>
                          </div>
                          <p className="text-xs text-[#D28B96] tabular-nums">
                            Status: {overview.scheduler.timerActive ? 'Active' : 'Paused'} · Today: {overview.scheduler.runsToday}/{overview.scheduler.dailyLimit} · Last run: {overview.scheduler.lastRunAt ? new Date(overview.scheduler.lastRunAt).toLocaleString() : 'Never'}
                          </p>
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="text-xs text-[#D28B96] flex items-center gap-2">
                              <span>Daily limit</span>
                              <input
                                type="number"
                                min={1}
                                max={20}
                                value={overview.scheduler.dailyLimit}
                                onChange={(e) => void handleSchedulerPatch({ dailyLimit: Number(e.target.value) })}
                                className="nexora-input w-16 rounded-lg px-2 py-1 text-xs tabular-nums"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRunCycleNow()}
                              className="nexora-accent-button inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold disabled:opacity-50"
                            >
                              <Play className="h-3.5 w-3.5" />
                              <span>Run Queued Topic</span>
                            </button>
                          </div>
                          <div className="border-t border-[#D28B96]/15 pt-3 space-y-1.5">
                            <p className="text-xs font-medium text-[#F1DDE0]">Council Provider Availability</p>
                            {overview.providers.map((p) => (
                              <p key={p.providerId} className="text-xs text-[#D28B96]">
                                <span className="text-[#F1DDE0] font-medium">{p.name}</span> · {p.configured && p.enabled ? 'Ready' : 'Unavailable'} · {p.reason}
                              </p>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="nexora-glass-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3 text-xs text-[#D28B96] tabular-nums">
                        <span>Topics learned: {overview.metrics.topicsLearned} · Approved proposals: {overview.metrics.approvedImprovements} · Blocked/failed experiments: {overview.metrics.failedExperiments}</span>
                        <span>Personal memories isolated ({overview.personalBrainCounts.personalKnowledge} entries, {overview.personalBrainCounts.projects} projects)</span>
                      </div>
                    </div>
                  )}

                  {tab === 'approvals' && (
                    <div className="space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap gap-1 rounded-xl border border-[#D28B96]/20 bg-[#1D1015]/50 p-1">
                          {(['pending', 'approved', 'rejected', 'rolled_back'] as const).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => setProposalFilter(st)}
                              className={`min-h-[34px] rounded-lg px-3 text-xs font-medium whitespace-nowrap ${
                                proposalFilter === st ? 'nexora-accent-button font-semibold' : 'text-[#D28B96]'
                              }`}
                            >
                              {st === 'rolled_back' ? 'Rolled Back' : st.charAt(0).toUpperCase() + st.slice(1)} ({proposals.filter((p) => p.status === st).length})
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAnalyzeProposals()}
                          className="nexora-accent-button inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-4 text-xs font-semibold"
                        >
                          <Search className="h-3.5 w-3.5" />
                          <span>Analyze &amp; Propose</span>
                        </button>
                      </div>

                      {filteredProposals.length === 0 ? (
                        <div className="nexora-glass-card rounded-2xl p-6 text-xs text-[#D28B96]">
                          No {proposalFilter.replace('_', ' ')} proposals. Click &ldquo;Analyze &amp; Propose&rdquo; to scan feature status, feedback, and learning sessions.
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {filteredProposals.map((p) => (
                            <div key={p.id} className="nexora-glass-card rounded-2xl p-5 space-y-3">
                              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#D28B96]/15 pb-3">
                                <div>
                                  <h3 className="text-base font-semibold text-[#F1DDE0]">{p.title}</h3>
                                  <p className="mt-1 text-xs text-[#D28B96] tabular-nums">
                                    Scope: {p.changeScope.replace('_', ' ')} · Cost: {p.estimatedCost} · Status: {p.status.replace('_', ' ')}
                                  </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  {p.status === 'pending' && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleDecision(p.id, 'approve')}
                                        className="nexora-accent-button inline-flex min-h-[34px] items-center gap-1 rounded-xl px-3 text-xs font-semibold"
                                      >
                                        <Check className="h-3.5 w-3.5" />
                                        <span>Approve</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleDecision(p.id, 'reject')}
                                        className="nexora-glass-pill inline-flex min-h-[34px] items-center gap-1 rounded-xl px-3 text-xs text-[#F1DDE0]"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                        <span>Reject</span>
                                      </button>
                                    </>
                                  )}
                                  {p.status === 'approved' && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleDecision(p.id, 'rollback')}
                                      className="nexora-glass-pill inline-flex min-h-[34px] items-center gap-1 rounded-xl px-3 text-xs text-[#F1DDE0]"
                                    >
                                      <RotateCcw className="h-3.5 w-3.5" />
                                      <span>Rollback</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div className="grid gap-3 md:grid-cols-2 text-xs leading-relaxed">
                                <p><span className="text-[#D28B96] font-medium">Problem: </span>{p.problemIdentified}</p>
                                <p><span className="text-[#D28B96] font-medium">Solution: </span>{p.proposedSolution}</p>
                                <p><span className="text-[#D28B96] font-medium">Benefits: </span>{p.expectedBenefits}</p>
                                <p><span className="text-[#D28B96] font-medium">Risks: </span>{p.risks}</p>
                                <p><span className="text-[#D28B96] font-medium">Resources: </span>{p.requiredResources}</p>
                                <p><span className="text-[#D28B96] font-medium">Test results: </span>{p.testResults}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {rollbacks.length > 0 && (
                        <div className="nexora-glass-card rounded-2xl p-5 space-y-2">
                          <h3 className="text-sm font-semibold text-[#F1DDE0]">Rollback History</h3>
                          <div className="divide-y divide-[#D28B96]/15">
                            {rollbacks.slice(0, 8).map((r) => (
                              <p key={r.id} className="py-2 text-xs text-[#D28B96] tabular-nums">
                                <span className="text-[#F1DDE0] font-medium">{r.proposalTitle}</span> · {r.fromStatus} → {r.toStatus} · {new Date(r.at).toLocaleString()}
                              </p>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {tab === 'knowledge' && overview && (
                    <div className="space-y-6">
                      <div className="grid gap-4 lg:grid-cols-2">
                        <form onSubmit={(e) => void handleAddQueue(e)} className="nexora-glass-card rounded-2xl p-5 space-y-3">
                          <h3 className="text-sm font-semibold text-[#F1DDE0]">Authorized Learning Queue</h3>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={queueTopic}
                              onChange={(e) => setQueueTopic(e.target.value)}
                              placeholder="Add topic to research queue"
                              className="nexora-input min-w-0 flex-1 rounded-xl px-3 py-2 text-xs"
                            />
                            <select
                              value={queueCategory}
                              onChange={(e) => setQueueCategory(e.target.value)}
                              className="nexora-input rounded-xl px-2.5 py-2 text-xs"
                            >
                              {overview.categories.map((c) => (
                                <option key={c} value={c} className="bg-[#1D1015] text-[#F1DDE0]">{c}</option>
                              ))}
                            </select>
                            <button type="submit" disabled={busy} className="nexora-accent-button inline-flex min-h-[36px] items-center gap-1 rounded-xl px-3 text-xs font-semibold">
                              <Plus className="h-3.5 w-3.5" />
                              <span>Add</span>
                            </button>
                          </div>
                          <div className="divide-y divide-[#D28B96]/15 max-h-48 overflow-y-auto nexora-scroll">
                            {queue.map((q) => (
                              <div key={q.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                                <div className="min-w-0">
                                  <p className="truncate text-[#F1DDE0]">{q.topic}</p>
                                  <p className="text-[#D28B96]">{q.category} · {q.status}</p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void learningFetch(`/owner/queue/${q.id}`, { method: 'DELETE', supabaseAccessToken }).then(() => loadAll())}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D28B96] hover:text-[#F1DDE0]"
                                  aria-label={`Remove ${q.topic}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </form>

                        <form onSubmit={(e) => void handleAddManualKnowledge(e)} className="nexora-glass-card rounded-2xl p-5 space-y-2.5">
                          <h3 className="text-sm font-semibold text-[#F1DDE0]">Add Verified Knowledge Entry</h3>
                          <input
                            type="text"
                            value={manualTitle}
                            onChange={(e) => setManualTitle(e.target.value)}
                            placeholder="Title"
                            className="nexora-input w-full rounded-xl px-3 py-2 text-xs"
                          />
                          <textarea
                            rows={2}
                            value={manualContent}
                            onChange={(e) => setManualContent(e.target.value)}
                            placeholder="Verified factual summary (never overwrites personal memories)"
                            className="nexora-input w-full rounded-xl px-3 py-2 text-xs resize-none"
                          />
                          <div className="flex gap-2">
                            <input
                              type="url"
                              value={manualSourceUrl}
                              onChange={(e) => setManualSourceUrl(e.target.value)}
                              placeholder="Source URL (optional)"
                              className="nexora-input min-w-0 flex-1 rounded-xl px-3 py-2 text-xs"
                            />
                            <button type="submit" disabled={busy} className="nexora-accent-button min-h-[36px] rounded-xl px-3.5 text-xs font-semibold">
                              Save
                            </button>
                          </div>
                        </form>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <input
                          type="search"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Semantic search verified knowledge…"
                          className="nexora-input min-w-0 flex-1 rounded-xl px-3.5 py-2 text-xs"
                        />
                        <select
                          value={categoryFilter}
                          onChange={(e) => setCategoryFilter(e.target.value)}
                          className="nexora-input rounded-xl px-3 py-2 text-xs"
                        >
                          <option value="all" className="bg-[#1D1015] text-[#F1DDE0]">All Categories</option>
                          {overview.categories.map((c) => (
                            <option key={c} value={c} className="bg-[#1D1015] text-[#F1DDE0]">{c}</option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-3">
                        {knowledge.length === 0 ? (
                          <p className="nexora-glass-card rounded-2xl p-6 text-xs text-[#D28B96]">
                            No knowledge entries match this filter yet. Run a Knowledge Council query or add a verified note above.
                          </p>
                        ) : (
                          knowledge.map((k) => (
                            <div key={k.id} className="nexora-glass-card rounded-2xl p-4 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <h4 className="text-sm font-semibold text-[#F1DDE0]">{k.title}</h4>
                                  <p className="text-xs text-[#D28B96] tabular-nums">
                                    {k.category} · {k.verificationStatus.replace('_', ' ')} · {Math.round(k.confidenceScore * 100)}% confidence · {new Date(k.createdAt).toLocaleDateString()}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void learningFetch(`/owner/knowledge/${k.id}`, { method: 'DELETE', supabaseAccessToken }).then(() => loadAll())}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#D28B96] hover:text-[#F1DDE0]"
                                  aria-label={`Delete ${k.title}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                              <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#F1DDE0]/90">{k.content}</p>
                              {k.sources.length > 0 && (
                                <p className="text-[11px] text-[#D28B96]">
                                  Sources: {k.sources.map((s) => s.sourceTitle).join(' · ')}
                                </p>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {tab === 'experiments' && (
                    <div className="space-y-5">
                      <form onSubmit={(e) => void handleRunExperiment(e)} className="nexora-glass-card rounded-2xl p-5 space-y-3">
                        <h3 className="text-sm font-semibold text-[#F1DDE0]">Safe Sandbox Experiment</h3>
                        <p className="text-xs text-[#D28B96]">
                          Tests prompts, skills, workflows, and static code proposals using safety checks only. Untrusted code is never executed on the server.
                        </p>
                        <div className="grid gap-2 sm:grid-cols-[1fr_180px]">
                          <input
                            type="text"
                            value={expTitle}
                            onChange={(e) => setExpTitle(e.target.value)}
                            placeholder="Experiment name"
                            required
                            className="nexora-input rounded-xl px-3 py-2 text-xs"
                          />
                          <select
                            value={expType}
                            onChange={(e) => setExpType(e.target.value as typeof expType)}
                            className="nexora-input rounded-xl px-3 py-2 text-xs"
                          >
                            <option value="prompt" className="bg-[#1D1015] text-[#F1DDE0]">Prompt</option>
                            <option value="skill" className="bg-[#1D1015] text-[#F1DDE0]">Skill</option>
                            <option value="workflow" className="bg-[#1D1015] text-[#F1DDE0]">Workflow</option>
                            <option value="code_check" className="bg-[#1D1015] text-[#F1DDE0]">Code Check</option>
                            <option value="retrieval" className="bg-[#1D1015] text-[#F1DDE0]">Retrieval</option>
                            <option value="automation" className="bg-[#1D1015] text-[#F1DDE0]">Automation</option>
                          </select>
                        </div>
                        <textarea
                          rows={4}
                          value={expContent}
                          onChange={(e) => setExpContent(e.target.value)}
                          placeholder="Paste candidate prompt, workflow steps, or code suggestion to audit in sandbox…"
                          required
                          className="nexora-input w-full rounded-xl px-3 py-2 text-xs font-mono resize-none"
                        />
                        <button type="submit" disabled={busy} className="nexora-accent-button min-h-[38px] rounded-xl px-4 text-xs font-semibold">
                          Run Sandbox Check
                        </button>
                      </form>

                      <div className="space-y-2.5">
                        {experiments.length === 0 ? (
                          <p className="text-xs text-[#D28B96]">No sandbox experiments recorded yet.</p>
                        ) : (
                          experiments.map((e) => (
                            <div key={e.id} className="nexora-glass-card rounded-2xl p-4 space-y-1.5 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-[#F1DDE0]">{e.title} · v{e.version}</span>
                                <span className="text-[#D28B96] tabular-nums">
                                  {e.status.toUpperCase()} · {Math.round(e.candidateScore * 100)}% vs {Math.round(e.baselineScore * 100)}%
                                </span>
                              </div>
                              <p className="text-[#F1DDE0]/85">{e.summary}</p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {tab === 'features' && (
                    <div className="space-y-5">
                      {skyDiag && (
                        <div className="nexora-glass-card rounded-2xl p-5 space-y-2 text-xs">
                          <h3 className="text-sm font-semibold text-[#F1DDE0]">Live NEXORA Sky Diagnostic</h3>
                          <p><span className="text-[#D28B96] font-medium">Root cause: </span>{skyDiag.rootCause}</p>
                          <p><span className="text-[#D28B96] font-medium">Working: </span>{skyDiag.workingItems.join(' ')}</p>
                          {skyDiag.failingItems.length > 0 && (
                            <p><span className="text-[#D28B96] font-medium">Missing / Failing: </span>{skyDiag.failingItems.join(' ')}</p>
                          )}
                          <p><span className="text-[#D28B96] font-medium">Suggested repair: </span>{skyDiag.repairSuggestion}</p>
                        </div>
                      )}

                      <div className="nexora-glass-card rounded-2xl overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-[#D28B96]/20 text-[#D28B96]">
                              <th className="px-4 py-3 font-medium">Feature</th>
                              <th className="px-4 py-3 font-medium">Status</th>
                              <th className="px-4 py-3 font-medium">UI / Backend</th>
                              <th className="px-4 py-3 font-medium">Notes &amp; Limitations</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#D28B96]/10">
                            {features.map((f) => (
                              <tr key={f.featureKey}>
                                <td className="px-4 py-3 font-medium text-[#F1DDE0] whitespace-nowrap">{f.featureName}</td>
                                <td className="px-4 py-3 text-[#D28B96] whitespace-nowrap">{f.implementationStatus.replace('_', ' ')}</td>
                                <td className="px-4 py-3 text-[#D28B96] whitespace-nowrap tabular-nums">
                                  {f.frontendAvailable ? 'UI' : 'No UI'} · {f.backendAvailable ? 'Backend' : 'No Backend'}
                                </td>
                                <td className="px-4 py-3 text-[#F1DDE0]/85">{f.operationalSummary}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {tab === 'history' && (
                    <div className="grid gap-5 lg:grid-cols-2">
                      <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
                        <h3 className="text-sm font-semibold text-[#F1DDE0]">Learning Sessions</h3>
                        {sessions.length === 0 ? (
                          <p className="text-xs text-[#D28B96]">No learning sessions recorded yet.</p>
                        ) : (
                          <div className="divide-y divide-[#D28B96]/15">
                            {sessions.map((s) => (
                              <div key={s.id} className="py-2.5 space-y-1 text-xs">
                                <p className="font-medium text-[#F1DDE0]">{s.topic}</p>
                                <p className="text-[#D28B96] tabular-nums">
                                  {s.category} · {s.status} · {new Date(s.startedAt).toLocaleString()}
                                </p>
                                <p className="text-[#F1DDE0]/85">{s.summary}</p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="nexora-glass-card rounded-2xl p-5 space-y-3">
                        <h3 className="text-sm font-semibold text-[#F1DDE0]">User Feedback Log</h3>
                        {feedback.length === 0 ? (
                          <p className="text-xs text-[#D28B96]">No user feedback recorded yet.</p>
                        ) : (
                          <div className="divide-y divide-[#D28B96]/15">
                            {feedback.map((f) => (
                              <div key={f.id} className="py-2.5 space-y-1 text-xs">
                                <p className="text-[#F1DDE0]">{f.message}</p>
                                <p className="text-[#D28B96] tabular-nums">
                                  {f.category.replace('_', ' ')} · {new Date(f.createdAt).toLocaleString()}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
