import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';

export type VoiceHistoryStatus =
  | 'running'
  | 'awaiting_confirmation'
  | 'completed'
  | 'stopped'
  | 'failed';

export interface VoiceExecutionStep {
  label: string;
  status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed';
  detail?: string;
}

export interface VoiceHistoryRecord {
  id: string;
  ownerKey: string;
  userId: string | null;
  commandText: string;
  recognizedSpeech: string;
  aiResponse: string;
  taskName: string;
  executionSteps: VoiceExecutionStep[];
  toolUsed: string;
  language: string;
  startedAt: string;
  completedAt: string | null;
  status: VoiceHistoryStatus;
  errorMessage: string | null;
  resultSummary: string | null;
  platformInfo: string | null;
  audioStored: false;
  pendingAction?: {
    kind: 'send_message' | 'delete_data' | 'purchase';
    description: string;
    recipient?: string;
    messageText?: string;
  } | null;
  createdAt: string;
}

interface PersistedVoiceHistoryFile {
  recordsByOwner: Record<string, VoiceHistoryRecord[]>;
}

const MAX_ITEMS_PER_OWNER = 120;

function getSupabaseServerKey(): string {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim();
}

function resolveSafePath(baseDir: string, fileName: string): string {
  const root = path.resolve(baseDir);
  const full = path.resolve(root, fileName);
  if (!full.startsWith(root + path.sep)) {
    throw new Error('Invalid voice history store path.');
  }
  return full;
}

function isUuid(value: string | null | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));
}

export class VoiceHistoryStore {
  private readonly storePath: string;
  private readonly recordsByOwner: Map<string, VoiceHistoryRecord[]> = new Map();

  constructor(dataDir?: string) {
    const dir = dataDir || path.resolve(process.cwd(), '.nexora-data');
    this.storePath = resolveSafePath(dir, 'sky-voice-history.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedVoiceHistoryFile>;
      if (!parsed || typeof parsed.recordsByOwner !== 'object' || !parsed.recordsByOwner) return;
      for (const [ownerKey, items] of Object.entries(parsed.recordsByOwner)) {
        if (Array.isArray(items)) {
          this.recordsByOwner.set(ownerKey, items.slice(0, MAX_ITEMS_PER_OWNER));
        }
      }
    } catch {
      // Non-fatal; starts with empty history
    }
  }

  private persistToDisk(): void {
    try {
      const dir = path.dirname(this.storePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const out: Record<string, VoiceHistoryRecord[]> = {};
      for (const [ownerKey, items] of this.recordsByOwner.entries()) {
        out[ownerKey] = items.slice(0, MAX_ITEMS_PER_OWNER);
      }
      const tmp = `${this.storePath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ recordsByOwner: out }, null, 2), 'utf8');
      fs.renameSync(tmp, this.storePath);
    } catch {
      // Non-fatal on read-only filesystem
    }
  }

  private async syncToSupabase(record: VoiceHistoryRecord): Promise<void> {
    if (!isUuid(record.userId)) return;
    const srvKey = getSupabaseServerKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!isSupabaseMemoryConfigured() || !srvKey || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/nexora_sky_voice_history?on_conflict=id`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          id: record.id,
          user_id: record.userId,
          command_text: record.commandText.slice(0, 2000),
          recognized_speech: record.recognizedSpeech.slice(0, 2000),
          ai_response: record.aiResponse.slice(0, 4000),
          task_name: record.taskName.slice(0, 200),
          execution_steps: record.executionSteps,
          tool_used: record.toolUsed.slice(0, 80),
          language: record.language.slice(0, 24),
          started_at: record.startedAt,
          completed_at: record.completedAt,
          status: record.status,
          error_message: record.errorMessage ? record.errorMessage.slice(0, 600) : null,
          result_summary: record.resultSummary ? record.resultSummary.slice(0, 800) : null,
          platform_info: record.platformInfo ? record.platformInfo.slice(0, 160) : null,
          audio_stored: false,
        }),
        signal: AbortSignal.timeout(4_000),
      });
    } catch {
      // Best-effort sync; local record still persisted
    }
  }

  private async deleteFromSupabase(id: string, userId: string | null): Promise<void> {
    if (!isUuid(userId) || !isUuid(id)) return;
    const srvKey = getSupabaseServerKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!isSupabaseMemoryConfigured() || !srvKey || !baseUrl) return;
    try {
      await fetch(
        `${baseUrl}/rest/v1/nexora_sky_voice_history?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`,
        {
          method: 'DELETE',
          headers: {
            apikey: srvKey,
            Authorization: `Bearer ${srvKey}`,
          },
          signal: AbortSignal.timeout(4_000),
        },
      );
    } catch {
      // Best-effort sync
    }
  }

  create(params: {
    ownerKey: string;
    userId: string | null;
    commandText: string;
    recognizedSpeech: string;
    taskName: string;
    toolUsed: string;
    language: string;
    platformInfo?: string | null;
    status?: VoiceHistoryStatus;
    executionSteps?: VoiceExecutionStep[];
    aiResponse?: string;
    resultSummary?: string | null;
    errorMessage?: string | null;
    completedAt?: string | null;
    pendingAction?: VoiceHistoryRecord['pendingAction'];
  }): VoiceHistoryRecord {
    const now = new Date().toISOString();
    const record: VoiceHistoryRecord = {
      id: crypto.randomUUID(),
      ownerKey: params.ownerKey,
      userId: isUuid(params.userId) ? params.userId : null,
      commandText: params.commandText.trim().slice(0, 2000),
      recognizedSpeech: params.recognizedSpeech.trim().slice(0, 2000),
      aiResponse: (params.aiResponse || '').trim().slice(0, 4000),
      taskName: params.taskName.trim().slice(0, 200),
      executionSteps: params.executionSteps || [],
      toolUsed: params.toolUsed.trim().slice(0, 80) || 'assistant',
      language: params.language.trim().slice(0, 24) || 'en-US',
      startedAt: now,
      completedAt: params.completedAt ?? null,
      status: params.status || 'running',
      errorMessage: params.errorMessage ?? null,
      resultSummary: params.resultSummary ?? null,
      platformInfo: params.platformInfo ? params.platformInfo.slice(0, 160) : null,
      audioStored: false,
      pendingAction: params.pendingAction ?? null,
      createdAt: now,
    };

    const existing = this.recordsByOwner.get(params.ownerKey) || [];
    existing.unshift(record);
    if (existing.length > MAX_ITEMS_PER_OWNER) {
      existing.length = MAX_ITEMS_PER_OWNER;
    }
    this.recordsByOwner.set(params.ownerKey, existing);
    this.persistToDisk();
    void this.syncToSupabase(record);
    return { ...record };
  }

  update(
    ownerKey: string,
    id: string,
    patch: Partial<
      Pick<
        VoiceHistoryRecord,
        | 'aiResponse'
        | 'taskName'
        | 'executionSteps'
        | 'toolUsed'
        | 'completedAt'
        | 'status'
        | 'errorMessage'
        | 'resultSummary'
        | 'pendingAction'
      >
    >,
  ): VoiceHistoryRecord | null {
    const list = this.recordsByOwner.get(ownerKey);
    if (!list) return null;
    const target = list.find((r) => r.id === id);
    if (!target) return null;
    if (typeof patch.aiResponse === 'string') target.aiResponse = patch.aiResponse.slice(0, 4000);
    if (typeof patch.taskName === 'string') target.taskName = patch.taskName.slice(0, 200);
    if (Array.isArray(patch.executionSteps)) target.executionSteps = patch.executionSteps;
    if (typeof patch.toolUsed === 'string') target.toolUsed = patch.toolUsed.slice(0, 80);
    if (patch.completedAt !== undefined) target.completedAt = patch.completedAt;
    if (patch.status) target.status = patch.status;
    if (patch.errorMessage !== undefined) target.errorMessage = patch.errorMessage;
    if (patch.resultSummary !== undefined) target.resultSummary = patch.resultSummary;
    if (patch.pendingAction !== undefined) target.pendingAction = patch.pendingAction;
    this.persistToDisk();
    void this.syncToSupabase(target);
    return { ...target };
  }

  get(ownerKey: string, id: string): VoiceHistoryRecord | null {
    const list = this.recordsByOwner.get(ownerKey);
    if (!list) return null;
    const found = list.find((r) => r.id === id);
    return found ? { ...found } : null;
  }

  list(ownerKey: string, options?: { query?: string; limit?: number }): VoiceHistoryRecord[] {
    const list = this.recordsByOwner.get(ownerKey) || [];
    const limit = Math.max(1, Math.min(100, options?.limit ?? 50));
    const q = (options?.query || '').trim().toLowerCase();
    const filtered = q
      ? list.filter((item) => {
          const hay = [
            item.commandText,
            item.recognizedSpeech,
            item.aiResponse,
            item.taskName,
            item.toolUsed,
            item.resultSummary || '',
          ]
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        })
      : list;
    return filtered.slice(0, limit).map((item) => ({ ...item }));
  }

  stopActive(ownerKey: string): VoiceHistoryRecord | null {
    const list = this.recordsByOwner.get(ownerKey);
    if (!list) return null;
    let stopped: VoiceHistoryRecord | null = null;
    const now = new Date().toISOString();
    for (const item of list) {
      if (item.status === 'running' || item.status === 'awaiting_confirmation') {
        item.status = 'stopped';
        item.completedAt = now;
        item.resultSummary = item.resultSummary || 'Stopped by user.';
        item.pendingAction = null;
        if (!stopped) stopped = { ...item };
        void this.syncToSupabase(item);
      }
    }
    if (stopped) this.persistToDisk();
    return stopped;
  }

  remove(ownerKey: string, id: string): boolean {
    const list = this.recordsByOwner.get(ownerKey);
    if (!list) return false;
    const idx = list.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    const [removed] = list.splice(idx, 1);
    this.persistToDisk();
    void this.deleteFromSupabase(id, removed.userId);
    return true;
  }
}
