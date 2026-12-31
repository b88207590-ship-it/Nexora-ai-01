import { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw, Users } from 'lucide-react';
import { getCurrentIdToken } from '../lib/firebase';

interface AdminUserRow {
  id: string;
  email: string;
  createdAt: string | null;
  lastSignInAt: string | null;
  emailConfirmed: boolean;
  status: string;
}

interface AdminOverviewResponse {
  checkedAt: string;
  configured: boolean;
  counts: Record<string, number | null>;
  agentWorkerRunning: boolean;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString();
}

export function AdminUsersOverviewCard() {
  const [loading, setLoading] = useState(false);
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getCurrentIdToken();
      if (!token) {
        setError('Admin session required.');
        return;
      }
      const headers = { Authorization: `Bearer ${token}` };
      const [overviewRes, usersRes] = await Promise.all([
        fetch('/api/admin/overview', { headers }),
        fetch('/api/admin/users', { headers }),
      ]);
      if (!overviewRes.ok || !usersRes.ok) {
        setError('Could not load admin overview.');
        return;
      }
      const ovJson = (await overviewRes.json()) as AdminOverviewResponse;
      const usJson = (await usersRes.json()) as { users?: AdminUserRow[] };
      setOverview(ovJson);
      setUsers(Array.isArray(usJson.users) ? usJson.users : []);
    } catch {
      setError('Could not reach admin endpoints.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="nexora-glass-card rounded-2xl p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Users className="h-3.5 w-3.5 text-[#D28B96] shrink-0" />
          <h4 className="text-xs font-semibold text-[#F1DDE0] truncate">
            Registered Users &amp; Storage (Admin)
          </h4>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          aria-label="Refresh admin overview"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#D28B96] hover:bg-[#702B40]/55 hover:text-[#F1DDE0]"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && <p className="text-[11px] text-[#D28B96]">{error}</p>}

      {overview && (
        <div className="grid grid-cols-2 gap-1.5 text-[10px]">
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Chats</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.conversation_history ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Messages</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.conversation_messages ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Memories</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.user_memories ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Images</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.image_generations ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Summaries</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.conversation_summaries ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Embeddings</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.memory_embeddings ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Projects</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.project_memory ?? '—'}
            </p>
          </div>
          <div className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/45 px-2.5 py-1.5">
            <p className="text-[#D28B96]/80">Knowledge</p>
            <p className="text-xs font-semibold text-[#F1DDE0] tabular-nums">
              {overview.counts.knowledge_base ?? '—'}
            </p>
          </div>
        </div>
      )}

      {overview && (
        <p className="flex items-center gap-1.5 text-[10px] text-[#D28B96]/85">
          <Database className="h-3 w-3 shrink-0" />
          <span>
            Agent worker: {overview.agentWorkerRunning ? 'Running' : 'Stopped'} · Registered users:{' '}
            {users.length}
          </span>
        </p>
      )}

      {users.length > 0 && (
        <div className="max-h-40 overflow-y-auto nexora-scroll space-y-1.5">
          {users.map((u) => (
            <div
              key={u.id}
              className="rounded-xl border border-[#D28B96]/15 bg-[#1D1015]/50 px-2.5 py-1.5 text-[10px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-[#F1DDE0]">{u.email || u.id}</span>
                <span className="shrink-0 capitalize text-[#D28B96]">{u.status}</span>
              </div>
              <p className="mt-0.5 text-[#D28B96]/80">
                Joined {formatDate(u.createdAt)} · Last sign-in {formatDate(u.lastSignInAt)}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
