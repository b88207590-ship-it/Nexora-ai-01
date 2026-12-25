import fs from 'node:fs';
import path from 'node:path';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import type { AgentPersistenceMode, AgentTaskRecord } from './types.ts';

const MAX_PERSISTED_TASKS = 120;

export interface AgentTaskStore {
  readonly mode: AgentPersistenceMode;
  listAll(): AgentTaskRecord[];
  listByOwner(ownerKey: string, limit?: number): AgentTaskRecord[];
  getById(id: string): AgentTaskRecord | null;
  getOwned(id: string, ownerKey: string): AgentTaskRecord | null;
  upsert(task: AgentTaskRecord): void;
  deleteOwned(id: string, ownerKey: string): boolean;
}

function resolveSafeJournalPath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, fileName);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid agent store file path.');
  }
  return target;
}

/**
 * Atomic file-backed persistent store so Autonomous Agent task state, steps, approvals,
 * and execution logs survive browser closure AND Node/server restarts even before Supabase
 * service keys are added to the preview environment.
 */
export class PersistentFileAgentStore implements AgentTaskStore {
  readonly mode: AgentPersistenceMode = 'server_file_journal';
  private readonly filePath: string;
  private readonly dirPath: string;
  private readonly tasks = new Map<string, AgentTaskRecord>();

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'agent_tasks.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = resolveSafeJournalPath(this.dirPath, fileName);
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item && typeof item === 'object' && typeof (item as AgentTaskRecord).id === 'string') {
          const rec = item as AgentTaskRecord;
          this.tasks.set(rec.id, rec);
        }
      }
    } catch {
      // Corrupt or unreadable file — start empty rather than crashing server startup
    }
  }

  private flushToDisk(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    // Prune oldest completed/canceled/failed tasks if store grows beyond bound
    if (this.tasks.size > MAX_PERSISTED_TASKS) {
      const sorted = [...this.tasks.values()].sort(
        (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
      );
      for (const old of sorted) {
        if (this.tasks.size <= MAX_PERSISTED_TASKS) break;
        if (old.status === 'running' || old.status === 'pending' || old.status === 'awaiting_approval') {
          continue;
        }
        this.tasks.delete(old.id);
      }
    }
    const payload = JSON.stringify([...this.tasks.values()], null, 2);
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  listAll(): AgentTaskRecord[] {
    return [...this.tasks.values()].map((t) => structuredClone(t));
  }

  listByOwner(ownerKey: string, limit = 25): AgentTaskRecord[] {
    if (!ownerKey) return [];
    const safeLimit = Math.min(50, Math.max(1, limit));
    return [...this.tasks.values()]
      .filter((t) => t.ownerKey === ownerKey)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, safeLimit)
      .map((t) => structuredClone(t));
  }

  getById(id: string): AgentTaskRecord | null {
    const rec = this.tasks.get(id);
    return rec ? structuredClone(rec) : null;
  }

  getOwned(id: string, ownerKey: string): AgentTaskRecord | null {
    if (!ownerKey) return null;
    const rec = this.tasks.get(id);
    if (!rec || rec.ownerKey !== ownerKey) return null;
    return structuredClone(rec);
  }

  upsert(task: AgentTaskRecord): void {
    this.tasks.set(task.id, structuredClone(task));
    this.flushToDisk();
  }

  deleteOwned(id: string, ownerKey: string): boolean {
    if (!ownerKey) return false;
    const rec = this.tasks.get(id);
    if (!rec || rec.ownerKey !== ownerKey) return false;
    this.tasks.delete(id);
    this.flushToDisk();
    return true;
  }
}

function getSupabaseServerKey(): string {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
}

export function isSupabaseAgentDbReady(): boolean {
  return Boolean(
    isSupabaseMemoryConfigured() &&
      resolveSupabaseBaseUrl() &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim(),
  );
}

/**
 * Best-effort mirror to existing Supabase PostgreSQL `agent_tasks` tables when service-role
 * credentials and migration `20261224_nexora_autonomous_agent.sql` are configured.
 * Never throws or blocks execution when Supabase schema is not yet applied.
 */
export async function syncTaskSnapshotToSupabase(
  task: AgentTaskRecord,
  supabaseUserId: string | null,
): Promise<boolean> {
  if (!supabaseUserId || !isSupabaseAgentDbReady()) return false;
  const key = getSupabaseServerKey();
  const baseUrl = resolveSupabaseBaseUrl();
  if (!key || !baseUrl) return false;

  try {
    const taskRes = await fetch(`${baseUrl}/rest/v1/agent_tasks`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({
        id: task.id,
        user_id: supabaseUserId,
        goal: task.goal,
        status: task.status,
        provider_used: task.providerUsed,
        model_used: task.modelUsed,
        current_step_index: task.currentStepIndex,
        total_steps: task.totalSteps,
        result_summary: task.resultSummary,
        error_message: task.errorMessage,
        attempts: task.attempts,
        max_attempts: task.maxAttempts,
        started_at: task.startedAt,
        completed_at: task.completedAt,
        updated_at: task.updatedAt,
      }),
      signal: AbortSignal.timeout(4_000),
    });
    return taskRes.ok;
  } catch {
    return false;
  }
}

export function createDefaultAgentStore(): AgentTaskStore {
  return new PersistentFileAgentStore();
}
