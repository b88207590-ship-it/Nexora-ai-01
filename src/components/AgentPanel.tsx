import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  cancelAgentTask,
  createAgentTask,
  deleteAgentTask,
  fetchAgentStatus,
  listAgentTasks,
  resumeAgentTask,
  submitAgentApproval,
  type AgentStatusResponse,
  type AgentTask,
  type AgentTaskStatus,
} from '../lib/agentClient';

function statusLabel(status: AgentTaskStatus): string {
  switch (status) {
    case 'pending':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'awaiting_approval':
      return 'Approval needed';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'canceled':
      return 'Canceled';
  }
}

function StatusIcon({ status }: { status: AgentTaskStatus }) {
  if (status === 'running' || status === 'pending') {
    return <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D28B96] shrink-0" />;
  }
  if (status === 'awaiting_approval') {
    return <ShieldAlert className="h-3.5 w-3.5 text-[#F1DDE0] shrink-0" />;
  }
  if (status === 'completed') {
    return <CheckCircle2 className="h-3.5 w-3.5 text-[#D28B96] shrink-0" />;
  }
  if (status === 'failed') {
    return <XCircle className="h-3.5 w-3.5 text-[#A64C61] shrink-0" />;
  }
  return <Clock className="h-3.5 w-3.5 text-[#D28B96]/70 shrink-0" />;
}

export function AgentPanel() {
  const [status, setStatus] = useState<AgentStatusResponse | null>(null);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [goal, setGoal] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showLogsForId, setShowLogsForId] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([fetchAgentStatus(), listAgentTasks()]);
      setStatus(s);
      setTasks(t);
    } catch {
      // Quiet retry on next poll
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const hasActive = tasks.some(
    (t) => t.status === 'pending' || t.status === 'running',
  );

  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => {
      void refresh();
    }, 1500);
    return () => clearInterval(timer);
  }, [hasActive, refresh]);

  const handleLaunch = async () => {
    const cleaned = goal.trim();
    if (!cleaned || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await createAgentTask(cleaned);
      setGoal('');
      setExpandedId(created.id);
      setTasks((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start agent task.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecision = async (taskId: string, stepId: string, decision: 'approve' | 'reject') => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const updated = await submitAgentApproval({ taskId, stepId, decision });
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit decision.');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleCancel = async (taskId: string) => {
    setBusyTaskId(taskId);
    try {
      const updated = await cancelAgentTask(taskId);
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel task.');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleResume = async (taskId: string) => {
    setBusyTaskId(taskId);
    setError(null);
    try {
      const updated = await resumeAgentTask(taskId);
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resume task.');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDelete = async (taskId: string) => {
    setBusyTaskId(taskId);
    try {
      await deleteAgentTask(taskId);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      if (expandedId === taskId) setExpandedId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete task.');
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <div className="space-y-3.5">
      <div className="nexora-glass-card rounded-2xl p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-[#D28B96]" />
            <h3 className="text-xs font-semibold tracking-wide text-[#F1DDE0]">
              Autonomous Agent
            </h3>
          </div>
          <span className="text-[10px] font-medium text-[#D28B96]">
            {status?.supabaseConfigured ? 'Cloud synced' : 'Persistent'}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-[#D28B96]/90">
          Runs multi-step tasks in the background and pauses for your explicit approval before
          sensitive actions.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleLaunch();
          }}
          className="space-y-2 pt-1"
        >
          <textarea
            rows={2}
            maxLength={1000}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Example: Check Hyderabad weather and save a note to memory…"
            aria-label="Autonomous agent goal"
            className="nexora-input w-full resize-none rounded-xl px-3 py-2 text-xs leading-relaxed"
          />
          <button
            type="submit"
            disabled={submitting || !goal.trim()}
            className="nexora-accent-button flex min-h-[38px] w-full items-center justify-center gap-2 rounded-xl px-3 text-xs font-semibold disabled:opacity-55 transition-opacity"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>{submitting ? 'Starting…' : 'Run Background Task'}</span>
          </button>
        </form>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-[#A64C61]/60 bg-[#421B29]/65 px-2.5 py-2 text-[11px] text-[#F1DDE0]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#D28B96]" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Persisted Task Queue */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[11px] font-semibold tracking-wide text-[#D28B96]">
            Background Tasks
          </span>
          <span className="text-[11px] text-[#D28B96]/80 tabular-nums">{tasks.length}</span>
        </div>

        {tasks.length === 0 ? (
          <p className="rounded-2xl border border-[#702B40]/55 bg-[#1D1015]/45 px-3 py-4 text-center text-xs text-[#D28B96]/80">
            No agent tasks yet. Tasks persist across browser refreshes and server restarts.
          </p>
        ) : (
          <div className="space-y-2">
            {tasks.map((task) => {
              const isExpanded = expandedId === task.id;
              const pendingApproval = task.approvals.find((a) => a.status === 'pending');
              const isBusy = busyTaskId === task.id;

              return (
                <div
                  key={task.id}
                  className={`rounded-2xl border transition-colors ${
                    task.status === 'awaiting_approval'
                      ? 'border-[#A64C61] bg-[#421B29]/75'
                      : 'border-[#702B40]/80 bg-[#1D1015]/55'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : task.id)}
                    className="flex w-full items-start gap-2.5 p-3 text-left"
                  >
                    <div className="mt-0.5">
                      <StatusIcon status={task.status} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-xs font-medium text-[#F1DDE0]">
                        {task.goal}
                      </p>
                      <div className="mt-1 flex items-center gap-2 text-[10px] text-[#D28B96]">
                        <span>{statusLabel(task.status)}</span>
                        {task.totalSteps > 0 && (
                          <span className="tabular-nums">
                            · {Math.min(task.currentStepIndex, task.totalSteps)}/{task.totalSteps} steps
                          </span>
                        )}
                      </div>
                    </div>
                    {isExpanded ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-[#D28B96]" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[#D28B96]" />
                    )}
                  </button>

                  {/* Explicit Approval Gate */}
                  {pendingApproval && (
                    <div className="mx-3 mb-2.5 rounded-xl border border-[#A64C61]/85 bg-[#1D1015]/75 p-2.5 space-y-2">
                      <div className="flex items-start gap-2">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#D28B96]" />
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold text-[#F1DDE0]">
                            Permission Required
                          </p>
                          <p className="text-[11px] text-[#D28B96] leading-snug">
                            {pendingApproval.actionTitle} ({pendingApproval.permissionScope})
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDecision(task.id, pendingApproval.stepId, 'approve')}
                          className="nexora-accent-button flex h-8 flex-1 items-center justify-center gap-1 rounded-lg text-[11px] font-semibold disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDecision(task.id, pendingApproval.stepId, 'reject')}
                          className="flex h-8 flex-1 items-center justify-center gap-1 rounded-lg border border-[#702B40] bg-[#421B29]/70 text-[11px] font-medium text-[#D28B96] hover:text-[#F1DDE0] disabled:opacity-50"
                        >
                          <X className="h-3 w-3" />
                          <span>Reject</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="border-t border-[#702B40]/60 px-3 py-2.5 space-y-2.5">
                      {task.resultSummary && (
                        <div className="rounded-xl bg-[#421B29]/45 p-2.5 text-[11px] leading-relaxed text-[#F1DDE0] whitespace-pre-wrap break-words max-h-40 overflow-y-auto nexora-scroll">
                          {task.resultSummary}
                        </div>
                      )}

                      {task.steps.length > 0 && (
                        <ul className="space-y-1.5">
                          {task.steps.map((s) => (
                            <li
                              key={s.id}
                              className="flex items-start justify-between gap-2 text-[11px]"
                            >
                              <span className="text-[#F1DDE0]/90">
                                {s.stepIndex + 1}. {s.title}
                              </span>
                              <span className="shrink-0 capitalize text-[#D28B96]">
                                {s.status.replace('_', ' ')}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {task.attempts > 1 && (
                        <p className="text-[10px] text-[#D28B96]/85 tabular-nums">
                          Attempts: {task.attempts}
                        </p>
                      )}

                      {task.logs && task.logs.length > 0 && (
                        <div className="space-y-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setShowLogsForId((prev) => (prev === task.id ? null : task.id))
                            }
                            className="text-[10px] font-semibold text-[#D28B96] hover:text-[#F1DDE0] transition-colors"
                          >
                            {showLogsForId === task.id
                              ? `Hide activity log (${task.logs.length})`
                              : `Show activity log (${task.logs.length})`}
                          </button>
                          {showLogsForId === task.id && (
                            <ul className="max-h-32 overflow-y-auto nexora-scroll space-y-1 rounded-xl border border-[#702B40]/55 bg-[#1D1015]/60 p-2 text-[10px]">
                              {task.logs.map((entry) => (
                                <li key={entry.id} className="text-[#D28B96]/90 break-words">
                                  <span
                                    className={
                                      entry.level === 'error'
                                        ? 'text-[#F1DDE0] font-semibold'
                                        : 'text-[#D28B96]'
                                    }
                                  >
                                    [{entry.level}]
                                  </span>{' '}
                                  {entry.message}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        {(task.status === 'failed' || task.status === 'canceled') && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleResume(task.id)}
                            className="nexora-accent-button flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Resume</span>
                          </button>
                        )}
                        {(task.status === 'pending' ||
                          task.status === 'running' ||
                          task.status === 'awaiting_approval') && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCancel(task.id)}
                            className="nexora-action-btn px-2.5 gap-1 text-[11px]"
                          >
                            <Square className="h-2.5 w-2.5 fill-current" />
                            <span>Cancel</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(task.id)}
                          aria-label="Delete task"
                          className="nexora-action-btn w-8"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
