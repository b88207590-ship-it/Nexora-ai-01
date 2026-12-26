import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Mic,
  OctagonX,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  deleteSkyVoiceHistoryItem,
  fetchSkyVoiceHistory,
  type SkyVoiceHistoryItem,
} from '../lib/skyClient';
import { formatRelativeTime } from '../utils/chatUtils';

interface VoiceHistorySectionProps {
  supabaseAccessToken?: string | null;
  searchQuery?: string;
  showInlineSearch?: boolean;
}

const STATUS_META: Record<
  SkyVoiceHistoryItem['status'],
  { label: string; colorClass: string }
> = {
  completed: { label: 'Completed', colorClass: 'text-[#F1DDE0]' },
  running: { label: 'Running', colorClass: 'text-[#D28B96]' },
  awaiting_confirmation: { label: 'Awaiting Approval', colorClass: 'text-[#D28B96]' },
  stopped: { label: 'Stopped', colorClass: 'text-[#D28B96]/80' },
  failed: { label: 'Failed', colorClass: 'text-[#A64C61]' },
};

export function VoiceHistorySection({
  supabaseAccessToken = null,
  searchQuery = '',
  showInlineSearch = true,
}: VoiceHistorySectionProps) {
  const [localQuery, setLocalQuery] = useState('');
  const [items, setItems] = useState<SkyVoiceHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const effectiveQuery = showInlineSearch ? localQuery : searchQuery;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSkyVoiceHistory(effectiveQuery, supabaseAccessToken, 50);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load voice history.');
    } finally {
      setLoading(false);
    }
  }, [effectiveQuery, supabaseAccessToken]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, effectiveQuery ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [effectiveQuery, load]);

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      await deleteSkyVoiceHistoryItem(id, supabaseAccessToken);
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete voice entry.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-3">
      {showInlineSearch && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D28B96]" />
          <input
            type="search"
            value={localQuery}
            onChange={(e) => setLocalQuery(e.target.value)}
            placeholder="Search voice commands or results…"
            aria-label="Search voice history"
            className="nexora-input w-full rounded-2xl py-2 pl-9 pr-3 text-xs"
          />
        </div>
      )}

      <div className="flex items-center justify-between px-0.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-[#D28B96]">
          <Mic className="h-3.5 w-3.5" />
          <span>Voice Assistant History</span>
        </span>
        <span className="text-xs text-[#D28B96]/80 tabular-nums">{items.length}</span>
      </div>

      {error && <p className="text-xs text-[#D28B96]">{error}</p>}

      {loading && items.length === 0 ? (
        <p className="py-4 text-center text-xs text-[#D28B96]/80">Loading voice history…</p>
      ) : items.length === 0 ? (
        <p className="py-4 text-center text-xs leading-relaxed text-[#D28B96]/85">
          {effectiveQuery.trim()
            ? 'No voice commands match your search.'
            : 'Voice commands and autonomous tasks from NEXORA SKY will appear here (transcripts only — no raw audio saved).'}
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const expanded = expandedId === item.id;
            const status = STATUS_META[item.status] || STATUS_META.completed;
            const StatusIcon =
              item.status === 'completed'
                ? CheckCircle2
                : item.status === 'stopped'
                  ? OctagonX
                  : item.status === 'failed'
                    ? XCircle
                    : Clock;
            return (
              <li key={item.id} className="nexora-glass-card rounded-2xl p-3">
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : item.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-xs font-semibold text-[#F1DDE0]">
                      {item.taskName || item.commandText}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#D28B96]/80">
                      <span className={`inline-flex items-center gap-1 whitespace-nowrap ${status.colorClass}`}>
                        <StatusIcon className="h-3 w-3 shrink-0" />
                        <span>{status.label}</span>
                      </span>
                      <span className="whitespace-nowrap">· {item.toolUsed.replace(/_/g, ' ')}</span>
                      <span className="whitespace-nowrap tabular-nums">· {formatRelativeTime(item.startedAt)}</span>
                    </p>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : item.id)}
                      aria-label={expanded ? 'Collapse details' : 'Expand details'}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D28B96] hover:bg-[#702B40]/45 hover:text-[#F1DDE0]"
                    >
                      {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => void handleDelete(item.id)}
                      aria-label={`Delete voice entry ${item.taskName}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#D28B96] hover:bg-[#A64C61]/55 hover:text-[#F1DDE0] disabled:opacity-45"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-2.5 space-y-2 border-t border-[#D28B96]/15 pt-2.5 text-[11px]">
                    <div>
                      <span className="text-[#D28B96]/75">Recognized speech:</span>
                      <p className="mt-0.5 text-[#F1DDE0]/95">{item.recognizedSpeech}</p>
                    </div>
                    {item.aiResponse && (
                      <div>
                        <span className="text-[#D28B96]/75">Response:</span>
                        <p className="mt-0.5 leading-relaxed text-[#F1DDE0]/90">{item.aiResponse}</p>
                      </div>
                    )}
                    {item.executionSteps.length > 0 && (
                      <div>
                        <span className="text-[#D28B96]/75">Steps:</span>
                        <ul className="mt-1 space-y-0.5 pl-3 text-[#D28B96]/90">
                          {item.executionSteps.map((step, idx) => (
                            <li key={`${item.id}-s-${idx}`}>
                              {step.label}
                              {step.detail ? ` — ${step.detail}` : ''}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {item.errorMessage && (
                      <p className="text-[#A64C61]">Error: {item.errorMessage}</p>
                    )}
                    <p className="text-[10px] text-[#D28B96]/65 tabular-nums">
                      Started: {new Date(item.startedAt).toLocaleString()}
                      {item.completedAt ? ` · Done: ${new Date(item.completedAt).toLocaleString()}` : ''}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
