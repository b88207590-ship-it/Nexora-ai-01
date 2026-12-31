import { useEffect, useRef, useState } from 'react';
import { ArrowDownUp, Check, Keyboard, Move } from 'lucide-react';
import type { SkyCursorMode, SkyCursorState } from '../lib/skyClient';

interface NexoraAiCursorProps {
  cursor: SkyCursorState | null;
  enabled: boolean;
  animated: boolean;
  mode: SkyCursorMode;
  fullscreen?: boolean;
  agentState?: 'idle' | 'listening' | 'thinking' | 'executing' | 'verifying' | 'completed' | 'error';
  activeLabel?: string;
}

interface RippleItem {
  id: number;
  x: number;
  y: number;
  kind: 'click' | 'double_click' | 'right_click';
}

interface TrailDot {
  id: number;
  x: number;
  y: number;
}

const DEFAULT_ORBIT_CURSOR: SkyCursorState = {
  x: 0.78,
  y: 0.72,
  active: true,
  label: 'NEXORA ORBIT',
  event: 'move',
  seq: 0,
  updatedAt: '',
};

/**
 * NEXORA ORBIT — autonomous gliding rose-gold/burgundy glassmorphism cursor.
 * Smoothly travels across the screen to real UI targets with a fading motion
 * trail, glowing lock-on target box, pointer press animation, and click ripples.
 * Hides strictly when SKY is OFF and never hides the user's real pointer.
 */
export function NexoraAiCursor({
  cursor,
  enabled,
  animated,
  mode,
  fullscreen = false,
  agentState,
  activeLabel,
}: NexoraAiCursorProps) {
  const [ripples, setRipples] = useState<RippleItem[]>([]);
  const [trail, setTrail] = useState<TrailDot[]>([]);
  const [pressing, setPressing] = useState(false);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const trailSeqRef = useRef(0);

  const effectiveCursor: SkyCursorState | null = enabled
    ? cursor && cursor.active
      ? cursor
      : DEFAULT_ORBIT_CURSOR
    : null;

  const effectiveState = agentState || effectiveCursor?.agentState || 'listening';

  // Emit smooth fading trail dots along the travel path whenever cursor moves significantly
  useEffect(() => {
    if (!effectiveCursor || !enabled || !animated || mode === 'user') return;
    const prev = lastPosRef.current;
    const next = { x: effectiveCursor.x, y: effectiveCursor.y };
    lastPosRef.current = next;
    if (!prev) return;

    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.04) return;

    const steps = Math.min(6, Math.max(3, Math.round(dist * 12)));
    const created: TrailDot[] = [];
    const timers: number[] = [];

    for (let i = 1; i <= steps; i += 1) {
      const t = i / (steps + 1);
      // Slight gentle arc offset for organic SkyDrive-like glide feel
      const arc = Math.sin(t * Math.PI) * 0.025 * (dx >= 0 ? -1 : 1);
      trailSeqRef.current += 1;
      const dot: TrailDot = {
        id: trailSeqRef.current,
        x: prev.x + dx * t + arc * (dy / Math.max(0.05, dist)),
        y: prev.y + dy * t - arc * (dx / Math.max(0.05, dist)),
      };
      created.push(dot);
      const delay = i * 55;
      const showTimer = window.setTimeout(() => {
        setTrail((cur) => [...cur.slice(-8), dot]);
        const hideTimer = window.setTimeout(() => {
          setTrail((cur) => cur.filter((d) => d.id !== dot.id));
        }, 520);
        timers.push(hideTimer);
      }, delay);
      timers.push(showTimer);
    }

    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [animated, effectiveCursor?.x, effectiveCursor?.y, effectiveCursor?.seq, enabled, mode]);

  // Press animation + expanding double-ring ripples on clicks
  useEffect(() => {
    if (!effectiveCursor || !enabled || !animated || mode === 'user') return;
    if (
      effectiveCursor.event === 'click' ||
      effectiveCursor.event === 'double_click' ||
      effectiveCursor.event === 'right_click'
    ) {
      setPressing(true);
      const pressTimer = window.setTimeout(() => setPressing(false), 210);
      const item: RippleItem = {
        id: effectiveCursor.seq || Date.now(),
        x: effectiveCursor.x,
        y: effectiveCursor.y,
        kind: effectiveCursor.event,
      };
      setRipples((prev) => [...prev.slice(-3), item]);
      const timer = window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== item.id));
      }, effectiveCursor.event === 'double_click' ? 880 : 720);
      return () => {
        window.clearTimeout(pressTimer);
        window.clearTimeout(timer);
      };
    }
    return undefined;
  }, [animated, effectiveCursor?.event, effectiveCursor?.seq, effectiveCursor?.x, effectiveCursor?.y, enabled, mode]);

  if (!enabled || mode === 'user' || !effectiveCursor) {
    return null;
  }

  const leftPct = `${Math.max(2, Math.min(96, effectiveCursor.x * 100))}%`;
  const topPct = `${Math.max(3, Math.min(95, effectiveCursor.y * 100))}%`;
  // Smooth, clearly visible glide curve so users can watch the cursor travel to targets
  const transitionClass = animated
    ? 'transition-[left,top] duration-[760ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
    : '';
  const posClass = fullscreen ? 'fixed inset-0 z-[70]' : 'absolute inset-0';

  const displayLabel =
    effectiveCursor.label ||
    activeLabel ||
    (effectiveState === 'thinking'
      ? 'Thinking…'
      : effectiveState === 'executing'
        ? 'Opening…'
        : effectiveState === 'verifying'
          ? 'Verifying…'
          : effectiveState === 'completed'
            ? 'Opened'
            : effectiveState === 'error'
              ? 'Attention'
              : 'Listening');

  const isSpinning =
    effectiveState === 'thinking' ||
    effectiveState === 'executing' ||
    effectiveState === 'verifying';

  return (
    <div
      className={`pointer-events-none overflow-hidden ${posClass}`}
      aria-label="NEXORA ORBIT Floating Cursor"
      data-testid="nexora-ai-cursor-layer"
    >
      {/* Fading Motion Trail Dots along the Cursor Path */}
      {trail.map((dot, idx) => {
        const opacity = Math.max(0.14, (idx + 1) / (trail.length + 2));
        return (
          <span
            key={dot.id}
            aria-hidden="true"
            className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#D28B96] shadow-[0_0_12px_rgba(210,139,150,0.9)] transition-opacity duration-500"
            style={{
              left: `${dot.x * 100}%`,
              top: `${dot.y * 100}%`,
              opacity: opacity * 0.72,
              transform: `translate(-50%, -50%) scale(${0.45 + opacity * 0.65})`,
            }}
          />
        );
      })}

      {/* Target Element Highlight Box */}
      {effectiveCursor.targetRect && (
        <div
          data-testid="nexora-cursor-target-box"
          className={`absolute rounded-2xl border-2 border-[#D28B96] bg-[#A64C61]/20 shadow-[0_0_28px_rgba(210,139,150,0.58),inset_0_0_14px_rgba(241,221,224,0.16)] ${
            animated ? 'transition-all duration-300 ease-out' : ''
          }`}
          style={{
            left: `${effectiveCursor.targetRect.x * 100}%`,
            top: `${effectiveCursor.targetRect.y * 100}%`,
            width: `${Math.max(2, effectiveCursor.targetRect.width * 100)}%`,
            height: `${Math.max(2, effectiveCursor.targetRect.height * 100)}%`,
          }}
        />
      )}

      {/* Action Ripples (click / double-click / right-click) */}
      {ripples.map((r) => (
        <div key={r.id}>
          <span
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 animate-ping ${
              r.kind === 'right_click'
                ? 'h-14 w-14 border-[#F1DDE0] shadow-[0_0_22px_rgba(241,221,224,0.85)]'
                : r.kind === 'double_click'
                  ? 'h-12 w-12 border-[#F1DDE0] ring-2 ring-[#D28B96]/75'
                  : 'h-12 w-12 border-[#D28B96] shadow-[0_0_22px_rgba(210,139,150,0.9)]'
            }`}
            style={{
              left: `${r.x * 100}%`,
              top: `${r.y * 100}%`,
              animationDuration: r.kind === 'double_click' ? '0.42s' : '0.68s',
              animationIterationCount: r.kind === 'double_click' ? 2 : 1,
            }}
          />
          <span
            className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#F1DDE0]/35 animate-ping"
            style={{
              left: `${r.x * 100}%`,
              top: `${r.y * 100}%`,
              animationDuration: '0.48s',
              animationIterationCount: 1,
            }}
          />
        </div>
      ))}

      {/* NEXORA ORBIT Floating Pointer + Glassmorphic Halo */}
      <div
        data-testid="nexora-ai-cursor"
        data-state={effectiveState}
        data-pressing={pressing ? 'true' : 'false'}
        className={`absolute -translate-x-2 -translate-y-2 will-change-[left,top,transform] ${transitionClass}`}
        style={{ left: leftPct, top: topPct }}
      >
        {/* Outer Orbit Halo */}
        <span
          aria-hidden="true"
          className={`absolute -left-2.5 -top-2.5 h-12 w-12 rounded-full border border-[#D28B96]/55 bg-[#A64C61]/18 backdrop-blur-xs shadow-[0_0_24px_rgba(166,76,97,0.58)] transition-transform duration-200 ${
            pressing
              ? 'scale-75 border-[#F1DDE0]'
              : isSpinning
                ? 'border-dashed border-[#F1DDE0]/80 animate-spin'
                : effectiveState === 'listening'
                  ? 'animate-pulse'
                  : ''
          }`}
          style={!pressing && isSpinning ? { animationDuration: '2.2s' } : undefined}
        />

        {/* Animated Burgundy + Rose-Gold Pointer */}
        <svg
          width="32"
          height="32"
          viewBox="0 0 28 28"
          fill="none"
          className={`relative z-10 drop-shadow-[0_0_16px_rgba(210,139,150,0.95)] transition-transform duration-150 ${
            pressing ? 'scale-[0.82] -rotate-6' : 'scale-100'
          }`}
          aria-hidden="true"
        >
          <path
            d="M5 3.5L23 13.2L14.2 15.6L11.4 24.5L5 3.5Z"
            fill="#421B29"
            stroke="#F1DDE0"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path
            d="M7.2 6.8L19.4 13.4L13.1 15.1L11.1 21.1L7.2 6.8Z"
            fill="#A64C61"
          />
        </svg>

        {/* Lightweight Glassmorphic State Pill */}
        <div className="relative z-10 ml-6 -mt-1.5 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[#D28B96]/65 bg-[#1D1015]/92 px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#F1DDE0] shadow-[0_6px_22px_rgba(29,16,21,0.78)] backdrop-blur-md">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              effectiveState === 'error'
                ? 'bg-[#D28B96] animate-ping'
                : effectiveState === 'completed'
                  ? 'bg-[#F1DDE0]'
                  : isSpinning
                    ? 'bg-[#A64C61] animate-pulse'
                    : 'bg-[#D28B96] animate-pulse'
            }`}
          />
          {effectiveCursor.event === 'type' && <Keyboard className="h-3 w-3 text-[#D28B96]" />}
          {effectiveCursor.event === 'scroll' && <ArrowDownUp className="h-3 w-3 text-[#D28B96]" />}
          {effectiveCursor.event === 'drag' && <Move className="h-3 w-3 text-[#D28B96]" />}
          {effectiveState === 'completed' && effectiveCursor.event !== 'type' && (
            <Check className="h-3 w-3 text-[#F1DDE0]" />
          )}
          <span>{displayLabel}</span>
        </div>
      </div>
    </div>
  );
}
