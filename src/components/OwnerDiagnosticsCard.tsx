import { useCallback, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, ShieldAlert } from 'lucide-react';
import { getCurrentIdToken } from '../lib/firebase';

interface SystemStatusReport {
  uptimeSeconds: number;
  aiReady: boolean;
  activeReasoningEngines: number;
  autonomousWorkerRunning: boolean;
  persistenceMode: string;
  supabase: {
    reachable: boolean;
    statusCode: number | null;
    latencyMs: number | null;
  };
  schedulers: {
    dreamModeRunning: boolean;
    auditEntryCount: number;
  };
  checkedAt: string;
}

interface AuditLogEntry {
  id: string;
  timestamp: string;
  category: string;
  action: string;
  actor: string;
  detail: string;
}

export function OwnerDiagnosticsCard() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<SystemStatusReport | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getCurrentIdToken();
      if (!token) {
        setError('Administrator sign-in required.');
        return;
      }
      const headers = { Authorization: `Bearer ${token}` };
      const [statusRes, logsRes] = await Promise.all([
        fetch('/api/system/status', { headers }),
        fetch('/api/admin/audit-logs?limit=15', { headers }),
      ]);
      if (!statusRes.ok || !logsRes.ok) {
        setError('Could not load owner diagnostics.');
        return;
      }
      setStatus((await statusRes.json()) as SystemStatusReport);
      const logJson = (await logsRes.json()) as { logs?: AuditLogEntry[] };
      setLogs(Array.isArray(logJson.logs) ? logJson.logs : []);
    } catch {
      setError('Could not reach diagnostics endpoints.');
    } finally {
      setLoading(false);
    }
  }, []);

  return (
    <div className="nexora-glass-card rounded-2xl overflow-hidden">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && !status) void loadDiagnostics();
        }}
        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-[#F1DDE0]"
      >
        <span className="inline-flex items-center gap-1.5">
          <ShieldAlert className="h-3.5 w-3.5 text-[#D28B96]" />
          <span>Owner System Diagnostics (Admin Only)</span>
        </span>
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 text-[#D28B96]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-[#D28B96]" />
        )}
      </button>

      {open && (
        <div className="border-t border-[#D28B96]/15 px-3.5 py-3 space-y-2.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-[#D28B96]">Live Backend &amp; Audit Status</span>
            <button
              type="button"
              onClick={() => void loadDiagnostics()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-full border border-[#D28B96]/30 px-2.5 py-0.5 text-[10px] font-medium text-[#F1DDE0] hover:bg-[#702B40]/55 disabled:opacity-50"
            >
              <RefreshCw className={`h-2.5 w-2.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {error && <p className="text-[11px] text-[#D28B96]">{error}</p>}

          {status && (
            <div className="grid grid-cols-2 gap-1.5 text-[10px]">
              <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/55 px-2.5 py-1.5">
                <p className="text-[#D28B96]/80">Active Engines</p>
                <p className="font-semibold text-[#F1DDE0]">
                  {status.activeReasoningEngines} verified
                </p>
              </div>
              <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/55 px-2.5 py-1.5">
                <p className="text-[#D28B96]/80">Supabase Link</p>
                <p className="font-semibold text-[#F1DDE0]">
                  {status.supabase.reachable ? `Reachable (${status.supabase.latencyMs ?? 0} ms)` : 'Unreachable'}
                </p>
              </div>
              <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/55 px-2.5 py-1.5">
                <p className="text-[#D28B96]/80">Worker</p>
                <p className="font-semibold text-[#F1DDE0]">
                  {status.autonomousWorkerRunning ? 'Running' : 'Stopped'} · {status.persistenceMode}
                </p>
              </div>
              <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/55 px-2.5 py-1.5">
                <p className="text-[#D28B96]/80">Uptime</p>
                <p className="font-semibold text-[#F1DDE0] tabular-nums">
                  {Math.floor(status.uptimeSeconds / 60)}m {status.uptimeSeconds % 60}s
                </p>
              </div>
            </div>
          )}

          {logs.length > 0 && (
            <div className="max-h-40 overflow-y-auto nexora-scroll space-y-1">
              {logs.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-lg border border-[#D28B96]/15 bg-[#1D1015]/50 px-2 py-1 text-[10px]"
                >
                  <p className="font-semibold text-[#F1DDE0]">
                    {entry.action} · {entry.actor}
                  </p>
                  <p className="text-[#D28B96]/85 break-words">{entry.detail}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
