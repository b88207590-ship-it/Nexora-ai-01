import { Download, CheckCircle2, Share } from 'lucide-react';
import { usePWAInstall } from '../lib/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIos, installApp } = usePWAInstall();

  if (isInstalled) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-[#702B40] bg-[#1D1015]/80 px-3.5 py-2.5 text-xs text-[#F1DDE0]">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-[#D28B96]" />
        <span>Installed on this device</span>
      </div>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void installApp()}
        className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-full border border-[#A64C61] bg-[linear-gradient(135deg,#702B40,#421B29)] px-4 py-2 text-xs font-semibold tracking-[0.06em] text-[#F1DDE0] shadow-[0_6px_22px_rgba(166,76,97,0.32)] transition-all hover:border-[#D28B96] hover:brightness-110"
      >
        <Download className="h-3.5 w-3.5 text-[#F1DDE0]" />
        <span>Install NEXORA App</span>
      </button>
    );
  }

  if (isIos) {
    return (
      <div className="flex items-start gap-2.5 rounded-2xl border border-[#702B40] bg-[#1D1015]/80 px-3.5 py-3 text-[11px] leading-relaxed text-[#D28B96]">
        <Share className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A64C61]" />
        <span>
          On iPhone/iPad Safari, tap <strong className="font-semibold text-[#F1DDE0]">Share</strong> then{' '}
          <strong className="font-semibold text-[#F1DDE0]">Add to Home Screen</strong> to install NEXORA.
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-[#702B40]/80 bg-[#1D1015]/70 px-3.5 py-2.5 text-[11px] text-[#D28B96]">
      Open in Chrome or Edge to install NEXORA as an app.
    </div>
  );
}
