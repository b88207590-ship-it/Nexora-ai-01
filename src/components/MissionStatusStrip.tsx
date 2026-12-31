import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, ShieldAlert, Square, X } from 'lucide-react';
import {
  cancelMissionRequest,
  decideMissionApproval,
  fetchActiveMissions,
  type PublicMissionView,
} from '../lib/osClient';

interface MissionStatusStripProps {
  supabaseAccessToken?: string | null;
}

const EXIT_TRANSITION_MS = 260;

/**
 * Minimal unified task progress & confirmation strip inside the existing NEXORA AI chat.
 * Completely hidden when no task is running or awaiting confirmation.
 * Displays zero internal agent names, prompts, or provider routing metadata.
 */
export function MissionStatusStrip({ supabaseAccessToken }: MissionStatusStripProps) {
  const [displayMission, setDisplayMission] = useState<PublicMissionView | null>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  const clearExitTimer = () => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  };

  const applyMission = useCallback((active: PublicMissionView | null) => {
    if (active) {
      clearExitTimer();
      setDisplayMission(active);
      setVisible(true);
      return;
    }
    setVisible(false);
    clearExitTimer();
    exitTimerRef.current = window.setTimeout(() => {
      setDisplayMission(null);
      exitTimerRef.current = null;
    }, EXIT_TRANSITION_MS);
  }, []);

  const poll = useCallback(async () => {
    const list = await fetchActiveMissions(supabaseAccessToken);
    const active =
      list.find((m) => m.status === 'awaiting_approval' || m.status === 'running') ?? null;
    applyMission(active);
  }, [applyMission, supabaseAccessToken]);

  useEffect(() => {
    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      clearExitTimer();
    };
  }, [poll]);

  if (!displayMission) return null;

  const isAwaiting = displayMission.status === 'awaiting_approval';
  const activeStep =
    displayMission.steps.find(
      (s) => s.status === 'awaiting_approval' || s.status === 'running',
    ) ?? displayMission.steps[displayMission.steps.length - 1];
  const progressPercent = Math.max(8, Math.min(100, displayMission.progressPercent));
  const titleText = isAwaiting
    ? 'Confirmation needed'
    : activeStep?.label || 'Working on your request';
  const subtitleText = displayMission.pendingApproval?.reason || displayMission.goal;

  const handleDecision = async (decision: 'approve' | 'deny') => {
    setBusy(true);
    try {
      await decideMissionApproval(displayMission.id, decision, supabaseAccessToken);
      await poll();
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    try {
      await cancelMissionRequest(displayMission.id, supabaseAccessToken);
      applyMission(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={`mx-auto mt-2 w-full max-w-3xl overflow-hidden px-3 transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] sm:px-4 ${
        visible
          ? 'nexora-strip-enter max-h-32 translate-y-0 scale-100 opacity-100'
          : 'pointer-events-none max-h-0 translate-y-2 scale-[0.985] opacity-0'
      }`}
    >
      <div
        className={`flex flex-col gap-2.5 rounded-2xl border px-3.5 py-2.5 text-[#F1DDE0] backdrop-blur-xl transition-all duration-300 ease-out ${
          isAwaiting
            ? 'nexora-strip-attention border-[#A64C61]/60 bg-[#421B29]/85'
            : 'border-[#D28B96]/35 bg-[#421B29]/75 shadow-[0_8px_32px_rgba(29,16,21,0.55)]'
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
              <span
                aria-hidden="true"
                className={`nexora-status-ring absolute inset-0 rounded-full ${
                  isAwaiting ? 'bg-[#A64C61]/45' : 'bg-[#D28B96]/30'
                }`}
              />
              {isAwaiting ? (
                <ShieldAlert className="relative h-4 w-4 text-[#A64C61] transition-transform duration-300 ease-out" />
              ) : (
                <Loader2 className="relative h-4 w-4 animate-spin text-[#D28B96] transition-transform duration-300 ease-out" />
              )}
            </div>
            <div
              key={`${displayMission.status}-${titleText}`}
              className="min-w-0 transition-opacity duration-300 ease-out"
            >
              <p className="truncate text-xs font-medium text-[#F1DDE0]">{titleText}</p>
              <p className="truncate text-[11px] text-[#D28B96]">{subtitleText}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div
              className={`flex items-center gap-1.5 overflow-hidden transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                isAwaiting
                  ? 'max-w-[180px] translate-x-0 opacity-100'
                  : 'pointer-events-none max-w-0 translate-x-2 opacity-0'
              }`}
              aria-hidden={!isAwaiting}
            >
              <button
                type="button"
                disabled={busy || !isAwaiting}
                tabIndex={isAwaiting ? 0 : -1}
                onClick={() => void handleDecision('approve')}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-xl bg-[#702B40] px-2.5 text-[11px] font-medium text-[#F1DDE0] transition-all duration-200 hover:bg-[#A64C61] active:scale-[0.96] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Approve</span>
              </button>
              <button
                type="button"
                disabled={busy || !isAwaiting}
                tabIndex={isAwaiting ? 0 : -1}
                onClick={() => void handleDecision('deny')}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-xl border border-[#D28B96]/35 bg-[#1D1015]/60 px-2.5 text-[11px] font-medium text-[#F1DDE0] transition-all duration-200 hover:bg-[#702B40]/60 active:scale-[0.96] disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
                <span>Decline</span>
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCancel()}
              aria-label="Stop active task"
              className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-xl border border-[#D28B96]/30 bg-[#1D1015]/60 text-[#D28B96] transition-all duration-200 hover:bg-[#702B40]/70 hover:text-[#F1DDE0] active:scale-[0.95] disabled:opacity-50"
            >
              <Square className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="h-1 w-full overflow-hidden rounded-full bg-[#1D1015]/80">
          <div
            className={`h-full rounded-full transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${
              isAwaiting ? 'bg-[#A64C61] animate-pulse' : 'nexora-progress-sheen bg-[#A64C61]'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>
    </div>
  );
}
