import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  GripVertical,
  History,
  Loader2,
  Mic,
  MicOff,
  Minimize2,
  MousePointer2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { JarvisTaskStep } from '../lib/skyClient';

export type DynamicIslandState =
  | 'off'
  | 'starting'
  | 'idle'
  | 'wake_detected'
  | 'listening'
  | 'thinking'
  | 'executing'
  | 'verifying'
  | 'recovering'
  | 'speaking'
  | 'completed'
  | 'paused'
  | 'error';

export interface IslandHistoryEntry {
  id: string;
  command: string;
  summary: string;
  at: string;
}

interface NexoraDynamicIslandProps {
  state: DynamicIslandState;
  statusText: string;
  commandText?: string;
  activeDeviceLabel?: string;
  progressPercent?: number;
  steps?: JarvisTaskStep[];
  recentHistory?: IslandHistoryEntry[];
  micMuted: boolean;
  isActive: boolean;
  isPaused?: boolean;
  errorDetail?: string | null;
  onToggleMute: () => void;
  onTogglePause?: () => void;
  onStop: () => void;
  onRetry?: () => void;
  onActivate?: () => void;
  onClose?: () => void;
}

const WAVE_DELAYS = ['0ms', '110ms', '220ms', '80ms', '160ms'];
const SKY_ISLAND_POS_KEY = 'nexora_sky_island_offset_v2';

interface IslandOffset {
  x: number;
  y: number;
}

function loadIslandOffset(): IslandOffset {
  try {
    const raw = window.localStorage.getItem(SKY_ISLAND_POS_KEY);
    if (!raw) return { x: 0, y: 0 };
    const parsed = JSON.parse(raw) as Partial<IslandOffset>;
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return {
        x: Math.max(-600, Math.min(600, parsed.x)),
        y: Math.max(0, Math.min(500, parsed.y)),
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { x: 0, y: 0 };
}

function supportsDocumentPiP(): boolean {
  return typeof window !== 'undefined' && 'documentPictureInPicture' in window;
}

/**
 * NEXORA SKY 2.0 — Floating Dynamic Island / AI Orb.
 * Strictly uses official NEXORA brand colors only:
 *   Background #1D1015 | Surface #421B29 | Accent #702B40
 *   Active glow #A64C61 | Secondary #D28B96 | Text #F1DDE0
 * Supports all required live states, dragging, minimize/restore/close,
 * Live Command Activity Panel, compact history, pause/resume/cancel/retry,
 * and Document Picture-in-Picture where the browser permits.
 */
export function NexoraDynamicIsland({
  state,
  statusText,
  commandText = '',
  activeDeviceLabel,
  progressPercent = 0,
  steps = [],
  recentHistory = [],
  micMuted,
  isActive,
  isPaused = false,
  errorDetail = null,
  onToggleMute,
  onTogglePause,
  onStop,
  onRetry,
  onActivate,
  onClose,
}: NexoraDynamicIslandProps) {
  const [expanded, setExpanded] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [pipOpen, setPipOpen] = useState(false);
  const [canPip] = useState<boolean>(() => supportsDocumentPiP());
  const [offset, setOffset] = useState<IslandOffset>(() => loadIslandOffset());

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const pipLabelRef = useRef<HTMLElement | null>(null);
  const pipSubRef = useRef<HTMLElement | null>(null);
  const pipDotRef = useRef<HTMLElement | null>(null);

  // Never auto-open the control panel on cursor moves; gently collapse after completion/idle.
  useEffect(() => {
    if (state === 'idle' || state === 'completed') {
      const timer = window.setTimeout(() => setExpanded(false), 3200);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [state]);

  // Keep live-synced Document PiP mini-window updated in real time (exact brand palette only).
  useEffect(() => {
    if (pipLabelRef.current) {
      pipLabelRef.current.textContent = statusText || 'NEXORA SKY';
    }
    if (pipSubRef.current) {
      pipSubRef.current.textContent = commandText || 'HEY NEXORA';
    }
    if (pipDotRef.current) {
      pipDotRef.current.style.background =
        state === 'listening' || state === 'wake_detected' || state === 'executing' || state === 'error'
          ? '#A64C61'
          : state === 'speaking' || state === 'completed'
            ? '#F1DDE0'
            : state === 'paused'
              ? '#702B40'
              : '#D28B96';
    }
  }, [commandText, state, statusText]);

  if (state === 'off') {
    return null;
  }

  const handleDragStart = (e: React.PointerEvent<HTMLElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    suppressClickRef.current = false;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
      moved: false,
    };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.hypot(dx, dy) > 5) {
      d.moved = true;
      suppressClickRef.current = true;
    }
    const maxX = Math.max(80, window.innerWidth / 2 - 90);
    const maxY = Math.max(120, window.innerHeight - 120);
    setOffset({
      x: Math.max(-maxX, Math.min(maxX, d.origX + dx)),
      y: Math.max(0, Math.min(maxY, d.origY + dy)),
    });
  };

  const handleDragEnd = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      window.localStorage.setItem(SKY_ISLAND_POS_KEY, JSON.stringify(offset));
    } catch {
      // Ignore storage errors
    }
  };

  const handlePrimaryToggle = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (minimized) {
      setMinimized(false);
      return;
    }
    setExpanded((v) => !v);
  };

  const resetPosition = () => {
    setOffset({ x: 0, y: 0 });
    try {
      window.localStorage.removeItem(SKY_ISLAND_POS_KEY);
    } catch {
      // Ignore
    }
  };

  const openMiniPipWindow = async () => {
    try {
      const api = (
        window as Window & {
          documentPictureInPicture?: {
            requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
          };
        }
      ).documentPictureInPicture;
      if (!api) return;
      const pipWin = await api.requestWindow({ width: 320, height: 112 });
      setPipOpen(true);
      pipWin.document.body.style.margin = '0';
      pipWin.document.body.style.background = '#1D1015';
      pipWin.document.body.style.color = '#F1DDE0';
      pipWin.document.body.style.fontFamily = 'system-ui, sans-serif';
      pipWin.document.body.style.display = 'flex';
      pipWin.document.body.style.alignItems = 'center';
      pipWin.document.body.style.justifyContent = 'center';
      pipWin.document.body.style.height = '100vh';

      const pill = pipWin.document.createElement('div');
      pill.style.cssText =
        'display:flex;align-items:center;gap:12px;padding:12px 18px;border-radius:999px;border:1px solid #A64C61;background:linear-gradient(135deg,#421B29,#1D1015);box-shadow:0 0 28px rgba(166,76,97,0.42);max-width:288px;';
      const dot = pipWin.document.createElement('span');
      dot.style.cssText =
        'width:10px;height:10px;border-radius:50%;background:#A64C61;box-shadow:0 0 12px #A64C61;flex-shrink:0;transition:background 200ms;';
      const textWrap = pipWin.document.createElement('div');
      textWrap.style.cssText = 'display:flex;flex-direction:column;min-width:0;';
      const sub = pipWin.document.createElement('span');
      sub.textContent = commandText || 'HEY NEXORA';
      sub.style.cssText =
        'font-size:9px;font-weight:700;letter-spacing:0.14em;color:#D28B96;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      const label = pipWin.document.createElement('span');
      label.textContent = statusText || 'NEXORA SKY';
      label.style.cssText =
        'font-size:12px;font-weight:600;letter-spacing:0.06em;color:#F1DDE0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      textWrap.appendChild(sub);
      textWrap.appendChild(label);
      pill.appendChild(dot);
      pill.appendChild(textWrap);
      pipWin.document.body.appendChild(pill);

      pipDotRef.current = dot;
      pipSubRef.current = sub;
      pipLabelRef.current = label;

      pipWin.addEventListener('pagehide', () => {
        pipDotRef.current = null;
        pipSubRef.current = null;
        pipLabelRef.current = null;
        setPipOpen(false);
      });
    } catch {
      setPipOpen(false);
    }
  };

  const isEnergized =
    state === 'starting' ||
    state === 'wake_detected' ||
    state === 'listening' ||
    state === 'thinking' ||
    state === 'executing' ||
    state === 'verifying' ||
    state === 'recovering' ||
    state === 'speaking' ||
    state === 'completed';

  const ringClass =
    state === 'error'
      ? 'border-[#A64C61] shadow-[0_14px_40px_rgba(29,16,21,0.88),0_0_28px_rgba(166,76,97,0.55)]'
      : isEnergized
        ? 'border-[#A64C61]/85 shadow-[0_16px_44px_rgba(29,16,21,0.86),0_0_32px_rgba(166,76,97,0.4)]'
        : state === 'paused'
          ? 'border-[#702B40]/80 shadow-[0_10px_28px_rgba(29,16,21,0.75)]'
          : 'border-[#702B40]/70 shadow-[0_12px_32px_rgba(29,16,21,0.78),0_0_18px_rgba(112,43,64,0.3)]';

  const clampedProgress = Math.max(0, Math.min(100, progressPercent));
  const isMoved = offset.x !== 0 || offset.y !== 0;
  const hasFailedStep = steps.some((s) => s.status === 'failed');

  const renderStateGlyph = () => {
    if (state === 'starting') {
      return <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D28B96]" />;
    }
    if (state === 'wake_detected') {
      return <Sparkles className="h-3.5 w-3.5 animate-pulse text-[#F1DDE0]" />;
    }
    if (state === 'listening') {
      return (
        <div className="flex items-center gap-[2px]" aria-hidden="true">
          {WAVE_DELAYS.slice(0, 4).map((delay, i) => (
            <span
              key={i}
              className={`w-[2px] rounded-full ${
                micMuted ? 'h-1.5 bg-[#D28B96]/50' : 'h-3.5 bg-[#F1DDE0] nexora-wave-bar'
              }`}
              style={{ animationDelay: delay }}
            />
          ))}
        </div>
      );
    }
    if (state === 'thinking') {
      return <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F1DDE0]" />;
    }
    if (state === 'executing') {
      return (
        <MousePointer2
          className="h-3.5 w-3.5 text-[#F1DDE0] animate-bounce"
          aria-hidden="true"
        />
      );
    }
    if (state === 'verifying') {
      return <ShieldCheck className="h-3.5 w-3.5 animate-pulse text-[#D28B96]" />;
    }
    if (state === 'recovering') {
      return <RotateCcw className="h-3.5 w-3.5 animate-spin text-[#D28B96]" />;
    }
    if (state === 'paused') {
      return <Pause className="h-3 w-3 text-[#D28B96]" />;
    }
    if (state === 'speaking') {
      return (
        <div className="flex items-center gap-[2px]" aria-hidden="true">
          {WAVE_DELAYS.map((delay, i) => (
            <span
              key={i}
              className="h-3.5 w-[2px] rounded-full bg-[#F1DDE0] nexora-wave-bar"
              style={{ animationDelay: delay }}
            />
          ))}
        </div>
      );
    }
    if (state === 'completed') {
      return <CheckCircle2 className="h-3.5 w-3.5 text-[#F1DDE0]" />;
    }
    if (state === 'error') {
      return <AlertCircle className="h-3.5 w-3.5 text-[#F1DDE0]" />;
    }
    return <Sparkles className="h-3 w-3 text-[#D28B96]" />;
  };

  if (minimized) {
    return (
      <div
        data-testid="nexora-dynamic-island"
        data-island-state={state}
        data-island-minimized="true"
        className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-3 pt-[env(safe-area-inset-top)]"
      >
        <button
          type="button"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          onClick={handlePrimaryToggle}
          style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
          aria-label="Restore NEXORA SKY Dynamic Island"
          className={`pointer-events-auto flex h-11 w-11 touch-none items-center justify-center rounded-full border bg-[radial-gradient(circle_at_30%_28%,#A64C61,#421B29_60%,#1D1015)] backdrop-blur-xl transition-transform hover:scale-105 ${ringClass}`}
        >
          {renderStateGlyph()}
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="nexora-dynamic-island"
      data-orbit="nexora-sky-island"
      data-island-state={state}
      className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-3 pt-[env(safe-area-inset-top)]"
      style={{ perspective: '1000px' }}
    >
      <div
        style={{
          transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
          background:
            'linear-gradient(155deg, rgba(66,27,41,0.92) 0%, rgba(29,16,21,0.96) 62%, rgba(29,16,21,0.98) 100%)',
        }}
        className={`nexora-island-pill pointer-events-auto overflow-hidden border backdrop-blur-2xl transition-[width,border-radius,border-color,box-shadow] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          expanded
            ? 'w-full max-w-[356px] rounded-[26px]'
            : 'w-auto min-w-[184px] max-w-[306px] rounded-full'
        } ${ringClass}`}
      >
        <div
          className={`flex w-full items-center gap-1.5 ${
            expanded ? 'px-3 pt-2.5 pb-2' : 'px-2 py-1.5'
          }`}
        >
          {/* Draggable grip */}
          <span
            role="presentation"
            aria-hidden="true"
            title="Drag NEXORA SKY"
            onPointerDown={handleDragStart}
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
            className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded-full text-[#D28B96]/55 transition-colors hover:text-[#F1DDE0] active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </span>

          <button
            type="button"
            onClick={handlePrimaryToggle}
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse NEXORA SKY panel' : 'Open NEXORA SKY control panel'}
            className="flex min-w-0 flex-1 items-center justify-between gap-2.5 pr-1 text-left"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {/* 3D Glass AI Core */}
              <div
                className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#D28B96]/55 bg-[radial-gradient(circle_at_30%_25%,#A64C61,#421B29_65%,#1D1015)] shadow-[inset_0_1px_4px_rgba(241,221,224,0.3),0_0_14px_rgba(166,76,97,0.45)] ${
                  isEnergized ? 'scale-105' : ''
                }`}
              >
                {renderStateGlyph()}
              </div>

              <div className="min-w-0">
                <p className="truncate text-[11px] font-semibold tracking-[0.09em] text-[#F1DDE0]">
                  {statusText}
                </p>
                {commandText && !expanded && (
                  <p className="truncate text-[10px] text-[#D28B96]">
                    {commandText}
                  </p>
                )}
                {expanded && (
                  <p className="truncate text-[9px] font-semibold tracking-[0.16em] text-[#D28B96] uppercase">
                    HEY NEXORA
                  </p>
                )}
              </div>
            </div>

            <span className="shrink-0 text-[#D28B96]">
              {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </span>
          </button>

          {expanded && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setMinimized(true)}
                aria-label="Minimize NEXORA SKY orb"
                title="Minimize"
                className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#702B40] bg-[#1D1015]/80 text-[#D28B96] transition-colors hover:border-[#A64C61] hover:text-[#F1DDE0]"
              >
                <Minimize2 className="h-3 w-3" />
              </button>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close NEXORA SKY Dynamic Island"
                  title="Close"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[#702B40] bg-[#1D1015]/80 text-[#D28B96] transition-colors hover:border-[#A64C61] hover:text-[#F1DDE0]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Compact execution progress hairline */}
        {!expanded && (state === 'executing' || state === 'starting' || state === 'verifying') && (
          <div className="mx-4 mb-1.5 h-[2px] overflow-hidden rounded-full bg-[#421B29]">
            <div
              className="h-full rounded-full bg-[linear-gradient(90deg,#702B40,#A64C61,#D28B96,#F1DDE0)] transition-all duration-300"
              style={{ width: `${state === 'starting' ? 35 : Math.max(14, clampedProgress)}%` }}
            />
          </div>
        )}

        {/* Live Command Activity & Control Panel */}
        {expanded && (
          <div
            data-testid="nexora-sky-activity-panel"
            className="space-y-3 border-t border-[#702B40]/80 px-4 pt-3 pb-3.5"
          >
            {/* Active command header */}
            {(commandText || activeDeviceLabel) && (
              <div className="rounded-2xl border border-[#702B40] bg-[#1D1015]/80 px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-[#F1DDE0]">
                    {commandText ? `"${commandText}"` : 'Ready for command'}
                  </span>
                  {activeDeviceLabel && (
                    <span className="shrink-0 text-[9px] font-semibold tracking-[0.08em] text-[#D28B96] uppercase">
                      {activeDeviceLabel}
                    </span>
                  )}
                </div>
                {(state === 'executing' || state === 'verifying') && (
                  <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[#421B29]">
                    <div
                      className="h-full rounded-full bg-[linear-gradient(90deg,#702B40,#A64C61,#D28B96)] transition-all duration-300"
                      style={{ width: `${Math.max(12, clampedProgress)}%` }}
                    />
                  </div>
                )}
              </div>
            )}

            {errorDetail && state === 'error' && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-2xl border border-[#A64C61] bg-[#421B29]/75 px-3 py-2 text-[11px] text-[#F1DDE0]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D28B96]" />
                <span className="leading-snug">{errorDetail}</span>
              </div>
            )}

            {/* Toggle between Live Steps and Compact History */}
            {recentHistory.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowHistory(false)}
                  className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold tracking-[0.06em] transition-colors ${
                    !showHistory
                      ? 'border-[#A64C61] bg-[#702B40] text-[#F1DDE0]'
                      : 'border-[#702B40] bg-[#1D1015]/70 text-[#D28B96] hover:text-[#F1DDE0]'
                  }`}
                >
                  Activity
                </button>
                <button
                  type="button"
                  onClick={() => setShowHistory(true)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold tracking-[0.06em] transition-colors ${
                    showHistory
                      ? 'border-[#A64C61] bg-[#702B40] text-[#F1DDE0]'
                      : 'border-[#702B40] bg-[#1D1015]/70 text-[#D28B96] hover:text-[#F1DDE0]'
                  }`}
                >
                  <History className="h-3 w-3" />
                  <span>History ({recentHistory.length})</span>
                </button>
              </div>
            )}

            {/* Live Activity Trail */}
            {!showHistory && steps.length > 0 && (
              <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                {steps.map((step) => (
                  <li
                    key={step.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-[#702B40]/55 bg-[#1D1015]/60 px-2.5 py-1.5 text-[#F1DDE0]"
                  >
                    <span className="flex min-w-0 items-start gap-2">
                      <span
                        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                          step.status === 'completed'
                            ? 'bg-[#F1DDE0]'
                            : step.status === 'running'
                              ? 'animate-pulse bg-[#A64C61] shadow-[0_0_8px_#A64C61]'
                              : step.status === 'awaiting_confirmation'
                                ? 'bg-[#D28B96]'
                                : step.status === 'failed'
                                  ? 'bg-[#A64C61]'
                                  : 'bg-[#702B40]'
                        }`}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{step.title}</span>
                        {step.detail && (
                          <span className="block text-[10px] leading-snug text-[#D28B96]">
                            {step.detail}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="shrink-0 text-[9px] font-medium tracking-[0.06em] text-[#D28B96] uppercase">
                      {step.status === 'completed'
                        ? 'Done'
                        : step.status === 'running'
                          ? 'Active'
                          : step.status === 'awaiting_confirmation'
                            ? 'Confirm'
                            : step.status === 'failed'
                              ? 'Needs Setup'
                              : step.deviceLabel || 'Pending'}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {/* Compact History View */}
            {showHistory && recentHistory.length > 0 && (
              <ul className="max-h-36 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                {recentHistory.slice(0, 6).map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-[#702B40]/55 bg-[#1D1015]/60 px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-[#F1DDE0]">{item.command}</span>
                      <span className="shrink-0 text-[9px] text-[#D28B96]">{item.at}</span>
                    </div>
                    <p className="mt-0.5 text-[10px] text-[#D28B96]">{item.summary}</p>
                  </li>
                ))}
              </ul>
            )}

            {/* Control Bar */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  if (!isActive && onActivate) {
                    onActivate();
                    return;
                  }
                  onToggleMute();
                }}
                aria-label={
                  !isActive
                    ? 'Start NEXORA SKY'
                    : micMuted
                      ? 'Unmute microphone'
                      : 'Mute microphone'
                }
                className={`inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-xl border text-[11px] font-medium transition-colors ${
                  micMuted
                    ? 'border-[#A64C61] bg-[#421B29] text-[#F1DDE0]'
                    : 'border-[#702B40] bg-[#1D1015]/85 text-[#F1DDE0] hover:border-[#A64C61]'
                }`}
              >
                {micMuted ? (
                  <MicOff className="h-3.5 w-3.5 text-[#D28B96]" />
                ) : (
                  <Mic className="h-3.5 w-3.5 text-[#F1DDE0]" />
                )}
                <span>{!isActive ? 'Start' : micMuted ? 'Unmute' : 'Mute'}</span>
              </button>

              {onTogglePause && (
                <button
                  type="button"
                  onClick={onTogglePause}
                  disabled={!isActive && state === 'idle'}
                  aria-label={isPaused ? 'Resume NEXORA SKY' : 'Pause NEXORA SKY'}
                  className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#702B40] bg-[#1D1015]/85 text-[11px] font-medium text-[#F1DDE0] transition-colors hover:border-[#A64C61] disabled:opacity-40"
                >
                  {isPaused ? (
                    <Play className="h-3 w-3 text-[#F1DDE0]" />
                  ) : (
                    <Pause className="h-3 w-3 text-[#D28B96]" />
                  )}
                  <span>{isPaused ? 'Resume' : 'Pause'}</span>
                </button>
              )}

              {(state === 'error' || hasFailedStep) && onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  aria-label="Retry last command"
                  className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#A64C61] bg-[#702B40] text-[11px] font-semibold text-[#F1DDE0] transition-colors hover:bg-[#A64C61]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              )}

              <button
                type="button"
                onClick={onStop}
                disabled={!isActive && state === 'idle'}
                aria-label="Cancel and stop NEXORA SKY"
                className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#A64C61] bg-[#421B29] text-[11px] font-semibold text-[#F1DDE0] transition-colors hover:bg-[#702B40] disabled:opacity-40"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Cancel</span>
              </button>

              {isMoved && (
                <button
                  type="button"
                  onClick={resetPosition}
                  aria-label="Reset Dynamic Island position"
                  title="Reset position"
                  className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-xl border border-[#702B40] bg-[#1D1015]/85 text-[#D28B96] hover:border-[#A64C61] hover:text-[#F1DDE0]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}

              {canPip && (
                <button
                  type="button"
                  onClick={() => void openMiniPipWindow()}
                  aria-label="Open floating mini window"
                  title="Floating mini window"
                  className={`inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-xl border transition-colors ${
                    pipOpen
                      ? 'border-[#A64C61] bg-[#702B40] text-[#F1DDE0]'
                      : 'border-[#702B40] bg-[#1D1015]/85 text-[#D28B96] hover:border-[#A64C61] hover:text-[#F1DDE0]'
                  }`}
                >
                  <PictureInPicture2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
