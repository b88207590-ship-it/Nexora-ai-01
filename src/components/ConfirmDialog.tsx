import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { ConfirmDialogState } from '../types';

interface ConfirmDialogProps {
  dialog: ConfirmDialogState | null;
  onCancel: () => void;
}

export function ConfirmDialog({ dialog, onCancel }: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!dialog) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKey);
    confirmRef.current?.focus();
    return () => window.removeEventListener('keydown', handleKey);
  }, [dialog, onCancel]);

  if (!dialog) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1D1015]/78 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nexora-confirm-title"
      onClick={onCancel}
    >
      <div
        className="nexora-glass-strong w-full max-w-sm rounded-3xl p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <h2
            id="nexora-confirm-title"
            className="text-base font-semibold tracking-tight text-[#F1DDE0]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {dialog.title}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="nexora-glass-pill inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#D28B96] hover:text-[#F1DDE0] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-2.5 text-sm leading-relaxed text-[#F1DDE0]/80">{dialog.message}</p>
        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] px-4 rounded-full text-sm font-medium text-[#D28B96] hover:bg-[#F1DDE0]/10 hover:text-[#F1DDE0] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96]"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => {
              void dialog.onConfirm();
            }}
            className={`min-h-[40px] px-5 rounded-full text-sm font-semibold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D28B96] ${
              dialog.destructive
                ? 'bg-[#A64C61] text-[#F1DDE0] hover:bg-[#702B40] border border-[#D28B96]/60 shadow-[0_6px_18px_rgba(166,76,97,0.38)]'
                : 'nexora-accent-button'
            }`}
          >
            {dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
