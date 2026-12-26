import { useEffect, useState } from 'react';
import { ArrowDownUp, Keyboard, Move } from 'lucide-react';
import type { SkyCursorMode, SkyCursorState } from '../lib/skyClient';

interface NexoraAiCursorProps {
  cursor: SkyCursorState | null;
  enabled: boolean;
  animated: boolean;
  mode: SkyCursorMode;
  fullscreen?: boolean;
}

interface RippleItem {
  id: number;
  x: number;
  y: number;
  kind: 'click' | 'double_click' | 'right_click';
}

/**
 * Visible, smooth Burgundy + Rose Gold AI mouse cursor overlay.
 * Appears strictly when SKY is ON and follows real connector or in-app DOM element coordinates.
 * Never hides the user's physical pointer.
 */
export function NexoraAiCursor({
  cursor,
  enabled,
  animated,
  mode,
  fullscreen = false,
}: NexoraAiCursorProps) {
  const [ripples, setRipples] = useState<RippleItem[]>([]);

  useEffect(() => {
    if (!cursor || !enabled || !animated || mode === 'user') return;
    if (
      cursor.event === 'click' ||
      cursor.event === 'double_click' ||
      cursor.event === 'right_click'
    ) {
      const item: RippleItem = {
        id: cursor.seq || Date.now(),
        x: cursor.x,
        y: cursor.y,
        kind: cursor.event,
      };
      setRipples((prev) => [...prev.slice(-3), item]);
      const timer = window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== item.id));
      }, cursor.event === 'double_click' ? 800 : 620);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [animated, cursor, enabled, mode]);

  if (!enabled || mode === 'user' || !cursor || !cursor.active) {
    return null;
  }

  const leftPct = `${Math.max(1, Math.min(98, cursor.x * 100))}%`;
  const topPct = `${Math.max(1, Math.min(98, cursor.y * 100))}%`;
  const transitionClass = animated
    ? 'transition-[left,top] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]'
    : '';
  const posClass = fullscreen ? 'fixed inset-0 z-[70]' : 'absolute inset-0';

  return (
    <div
      className={`pointer-events-none overflow-hidden ${posClass}`}
      aria-label="Live AI Mouse Cursor"
      data-testid="nexora-ai-cursor-layer"
    >
      {/* Target Element Highlight Box */}
      {cursor.targetRect && (
        <div
          className={`absolute rounded-xl border-2 border-[#D28B96] bg-[#A64C61]/18 shadow-[0_0_24px_rgba(210,139,150,0.48)] ${
            animated ? 'transition-all duration-250 ease-out' : ''
          }`}
          style={{
            left: `${cursor.targetRect.x * 100}%`,
            top: `${cursor.targetRect.y * 100}%`,
            width: `${Math.max(2, cursor.targetRect.width * 100)}%`,
            height: `${Math.max(2, cursor.targetRect.height * 100)}%`,
          }}
        />
      )}

      {/* Action Ripples (click / double-click / right-click) */}
      {ripples.map((r) => (
        <span
          key={r.id}
          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 animate-ping ${
            r.kind === 'right_click'
              ? 'h-10 w-10 border-[#F1DDE0] shadow-[0_0_18px_rgba(241,221,224,0.85)]'
              : r.kind === 'double_click'
                ? 'h-9 w-9 border-[#F1DDE0] ring-2 ring-[#D28B96]/70'
                : 'h-7 w-7 border-[#D28B96] shadow-[0_0_16px_rgba(210,139,150,0.85)]'
          }`}
          style={{
            left: `${r.x * 100}%`,
            top: `${r.y * 100}%`,
            animationDuration: r.kind === 'double_click' ? '0.4s' : '0.6s',
            animationIterationCount: r.kind === 'double_click' ? 2 : 1,
          }}
        />
      ))}

      {/* Realistic Burgundy + Rose Gold Pointer */}
      <div
        data-testid="nexora-ai-cursor"
        className={`absolute -translate-x-1 -translate-y-0.5 ${transitionClass}`}
        style={{ left: leftPct, top: topPct }}
      >
        <svg
          width="28"
          height="28"
          viewBox="0 0 28 28"
          fill="none"
          className="drop-shadow-[0_0_12px_rgba(210,139,150,0.85)]"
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

        {cursor.label && (
          <div className="ml-5 -mt-1 inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D28B96]/55 bg-[#1D1015]/95 px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#F1DDE0] shadow-xl backdrop-blur-md">
            {cursor.event === 'type' && <Keyboard className="h-3 w-3 text-[#D28B96]" />}
            {cursor.event === 'scroll' && <ArrowDownUp className="h-3 w-3 text-[#D28B96]" />}
            {cursor.event === 'drag' && <Move className="h-3 w-3 text-[#D28B96]" />}
            <span>{cursor.label}</span>
          </div>
        )}
      </div>
    </div>
  );
}
