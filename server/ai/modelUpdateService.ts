import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import { redactSecrets } from './routerState.ts';
import type { ProviderId } from './types.ts';

export type ModelLifecycleStatus = 'active' | 'discovered' | 'approved' | 'deprecated' | 'failed';

export interface ModelCatalogEntry {
  providerId: ProviderId;
  modelId: string;
  displayName: string;
  status: ModelLifecycleStatus;
  capabilities: string[];
  lastSeenAt: string;
  lastVerifiedAt: string | null;
  lastError: string | null;
}

export interface ModelUpdateHistoryItem {
  id: string;
  timestamp: string;
  providerId: ProviderId;
  action: 'discovered' | 'verified' | 'deployed' | 'rollback' | 'failed_check';
  fromModel: string | null;
  toModel: string | null;
  actor: string;
  detail: string;
}

export interface ProviderUpdateSummary {
  providerId: ProviderId;
  activeModel: string;
  previousModel: string | null;
  lastCheckedAt: string | null;
  checkStatus: 'idle' | 'ok' | 'error';
  checkMessage: string;
  newModelsCount: number;
  deprecatedCount: number;
}

interface RegistrySnapshot {
  version: 1;
  activeModels: Record<ProviderId, string>;
  previousModels: Record<ProviderId, string | null>;
  catalog: ModelCatalogEntry[];
  history: ModelUpdateHistoryItem[];
  providerMeta: Record<
    ProviderId,
    { lastCheckedAt: string | null; checkStatus: 'idle' | 'ok' | 'error'; checkMessage: string }
  >;
}

const DEFAULT_ACTIVE_MODELS: Record<ProviderId, string> = {
  claude: process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest',
  openai: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  gemini: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
};

const KNOWN_DEPRECATED_PATTERNS = [
  /text-davinci/i,
  /gpt-3\.5-turbo-0301/i,
  /claude-2\.0/i,
  /claude-instant-1/i,
  /gemini-1\.0-pro/i,
  /gemini-pro-vision/i,
];

function inferCapabilities(modelId: string): string[] {
  const caps = ['text'];
  if (/vision|4o|gemini|claude-3|claude-sonnet|claude-opus/i.test(modelId)) caps.push('vision');
  if (/tts|audio/i.test(modelId)) caps.push('audio');
  if (/image|imagen/i.test(modelId)) caps.push('image');
  if (/embed/i.test(modelId)) caps.push('embeddings');
  return caps;
}

function isChatCandidateModel(providerId: ProviderId, modelId: string): boolean {
  if (/embed|tts|whisper|dall-e|imagen|moderation|rerank|babbage|davinci/i.test(modelId)) {
    return false;
  }
  if (providerId === 'gemini') return /^gemini-/i.test(modelId);
  if (providerId === 'openai') return /^(gpt-|o1|o3|o4)/i.test(modelId);
  if (providerId === 'claude') return /^claude-/i.test(modelId);
  return true;
}

function resolveSafePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, fileName);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid model registry path.');
  }
  return target;
}

export class ModelUpdateService {
  private readonly dirPath: string;
  private readonly filePath: string;
  private state: RegistrySnapshot;

  constructor(
    baseDir = path.resolve(process.cwd(), '.nexora_data'),
    fileName = 'model_registry.json',
  ) {
    this.dirPath = path.resolve(baseDir);
    this.filePath = resolveSafePath(this.dirPath, fileName);
    this.state = this.loadFromDisk();
  }

  private emptyState(): RegistrySnapshot {
    const now = new Date().toISOString();
    return {
      version: 1,
      activeModels: { ...DEFAULT_ACTIVE_MODELS },
      previousModels: { claude: null, openai: null, gemini: null },
      catalog: (['claude', 'openai', 'gemini'] as ProviderId[]).map((providerId) => ({
        providerId,
        modelId: DEFAULT_ACTIVE_MODELS[providerId],
        displayName: DEFAULT_ACTIVE_MODELS[providerId],
        status: 'active',
        capabilities: inferCapabilities(DEFAULT_ACTIVE_MODELS[providerId]),
        lastSeenAt: now,
        lastVerifiedAt: null,
        lastError: null,
      })),
      history: [],
      providerMeta: {
        claude: { lastCheckedAt: null, checkStatus: 'idle', checkMessage: 'Not checked yet.' },
        openai: { lastCheckedAt: null, checkStatus: 'idle', checkMessage: 'Not checked yet.' },
        gemini: { lastCheckedAt: null, checkStatus: 'idle', checkMessage: 'Not checked yet.' },
      },
    };
  }

  private loadFromDisk(): RegistrySnapshot {
    try {
      if (!fs.existsSync(this.filePath)) return this.emptyState();
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return this.emptyState();
      const parsed = JSON.parse(raw) as Partial<RegistrySnapshot>;
      const base = this.emptyState();
      return {
        version: 1,
        activeModels: { ...base.activeModels, ...(parsed.activeModels || {}) },
        previousModels: { ...base.previousModels, ...(parsed.previousModels || {}) },
        catalog: Array.isArray(parsed.catalog) ? parsed.catalog : base.catalog,
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 100) : [],
        providerMeta: { ...base.providerMeta, ...(parsed.providerMeta || {}) },
      };
    } catch {
      return this.emptyState();
    }
  }

  private flushToDisk(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private addHistory(entry: Omit<ModelUpdateHistoryItem, 'id' | 'timestamp'>): void {
    this.state.history.unshift({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...entry,
      detail: redactSecrets(entry.detail).slice(0, 260),
    });
    if (this.state.history.length > 100) {
      this.state.history.length = 100;
    }
  }

  private async syncRegistryBestEffort(): Promise<void> {
    if (!isSupabaseMemoryConfigured()) return;
    const srvKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!srvKey || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/ai_model_registry`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(
          this.state.catalog.slice(0, 60).map((c) => ({
            provider_id: c.providerId,
            model_id: c.modelId,
            display_name: c.displayName,
            status: c.status,
            capabilities: c.capabilities,
            last_seen_at: c.lastSeenAt,
            last_verified_at: c.lastVerifiedAt,
          })),
        ),
        signal: AbortSignal.timeout(3_500),
      });
    } catch {
      // Non-fatal while additive SQL migration is pending
    }
  }

  syncActiveModelFromRouter(providerId: ProviderId, modelId: string): void {
    if (modelId && this.state.activeModels[providerId] !== modelId) {
      this.state.activeModels[providerId] = modelId;
    }
  }

  /**
   * Pure diff helper so catalog comparison is strictly unit-testable.
   */
  ingestDiscoveredModels(
    providerId: ProviderId,
    rawIds: string[],
    checkedMessage: string,
  ): { discoveredNew: string[]; deprecated: string[] } {
    const now = new Date().toISOString();
    const filtered = Array.from(
      new Set(rawIds.filter((id) => typeof id === 'string' && isChatCandidateModel(providerId, id))),
    ).slice(0, 40);

    const discoveredNew: string[] = [];
    const deprecated: string[] = [];

    for (const modelId of filtered) {
      const isDeprecated = KNOWN_DEPRECATED_PATTERNS.some((p) => p.test(modelId));
      const existing = this.state.catalog.find(
        (c) => c.providerId === providerId && c.modelId === modelId,
      );
      if (!existing) {
        this.state.catalog.push({
          providerId,
          modelId,
          displayName: modelId,
          status: isDeprecated ? 'deprecated' : 'discovered',
          capabilities: inferCapabilities(modelId),
          lastSeenAt: now,
          lastVerifiedAt: null,
          lastError: null,
        });
        if (!isDeprecated) discoveredNew.push(modelId);
        else deprecated.push(modelId);
      } else {
        existing.lastSeenAt = now;
        if (isDeprecated && existing.status !== 'active') {
          existing.status = 'deprecated';
          deprecated.push(modelId);
        }
      }
    }

    this.state.providerMeta[providerId] = {
      lastCheckedAt: now,
      checkStatus: 'ok',
      checkMessage: checkedMessage,
    };

    if (discoveredNew.length > 0) {
      this.addHistory({
        providerId,
        action: 'discovered',
        fromModel: this.state.activeModels[providerId],
        toModel: discoveredNew[0],
        actor: 'catalog_checker',
        detail: `Discovered ${discoveredNew.length} new model(s): ${discoveredNew.slice(0, 3).join(', ')}`,
      });
    }

    this.flushToDisk();
    void this.syncRegistryBestEffort();
    return { discoveredNew, deprecated };
  }

  /**
   * Queries official provider REST catalogs strictly server-side using env secrets.
   * Never exposes secrets or fakes success on 401/403/billing failures.
   */
  async checkOfficialCatalogs(
    apiKeys: Partial<Record<ProviderId, string>>,
  ): Promise<ProviderUpdateSummary[]> {
    const now = new Date().toISOString();
    const providers: ProviderId[] = ['claude', 'openai', 'gemini'];

    for (const providerId of providers) {
      const key = (apiKeys[providerId] || '').trim();
      if (!key) {
        this.state.providerMeta[providerId] = {
          lastCheckedAt: now,
          checkStatus: 'error',
          checkMessage: 'Provider key is not configured on the server.',
        };
        continue;
      }

      try {
        let modelIds: string[] = [];
        if (providerId === 'gemini') {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
            { signal: AbortSignal.timeout(7_000) },
          );
          if (!res.ok) throw new Error(`HTTP ${res.status} from Gemini catalog`);
          const json = (await res.json()) as { models?: Array<{ name?: string }> };
          modelIds = (json.models || [])
            .map((m) => (m.name || '').replace(/^models\//, '').trim())
            .filter(Boolean);
        } else if (providerId === 'openai') {
          const res = await fetch('https://api.openai.com/v1/models', {
            headers: { Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(7_000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status} from OpenAI catalog`);
          const json = (await res.json()) as { data?: Array<{ id?: string }> };
          modelIds = (json.data || []).map((m) => (m.id || '').trim()).filter(Boolean);
        } else if (providerId === 'claude') {
          const res = await fetch('https://api.anthropic.com/v1/models', {
            headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
            signal: AbortSignal.timeout(7_000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status} from Anthropic catalog`);
          const json = (await res.json()) as { data?: Array<{ id?: string }> };
          modelIds = (json.data || []).map((m) => (m.id || '').trim()).filter(Boolean);
        }

        const diff = this.ingestDiscoveredModels(
          providerId,
          modelIds,
          `Checked official catalog (${modelIds.length} listed, ${diffCountLabel(modelIds.length)}).`,
        );
        this.state.providerMeta[providerId].checkMessage =
          `Verified catalog (${diff.discoveredNew.length} new, ${diff.deprecated.length} deprecated).`;
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : 'Catalog check failed.');
        this.state.providerMeta[providerId] = {
          lastCheckedAt: now,
          checkStatus: 'error',
          checkMessage: msg,
        };
        this.addHistory({
          providerId,
          action: 'failed_check',
          fromModel: this.state.activeModels[providerId],
          toModel: null,
          actor: 'catalog_checker',
          detail: msg,
        });
      }
    }

    this.flushToDisk();
    return this.getSnapshot().providers;
  }

  recordVerification(
    providerId: ProviderId,
    modelId: string,
    ok: boolean,
    detail: string,
    actor = 'admin',
  ): ModelCatalogEntry {
    const now = new Date().toISOString();
    let entry = this.state.catalog.find(
      (c) => c.providerId === providerId && c.modelId === modelId,
    );
    if (!entry) {
      entry = {
        providerId,
        modelId,
        displayName: modelId,
        status: 'discovered',
        capabilities: inferCapabilities(modelId),
        lastSeenAt: now,
        lastVerifiedAt: null,
        lastError: null,
      };
      this.state.catalog.push(entry);
    }
    entry.lastVerifiedAt = now;
    entry.lastError = ok ? null : redactSecrets(detail).slice(0, 240);
    if (entry.status !== 'active') {
      entry.status = ok ? 'approved' : 'failed';
    }
    this.addHistory({
      providerId,
      action: ok ? 'verified' : 'failed_check',
      fromModel: this.state.activeModels[providerId],
      toModel: modelId,
      actor,
      detail: ok ? `Model ${modelId} passed compatibility test.` : detail,
    });
    this.flushToDisk();
    return structuredClone(entry);
  }

  deployApprovedModel(
    providerId: ProviderId,
    modelId: string,
    actor = 'admin',
  ): { ok: boolean; error?: string; previousModel: string | null; activeModel: string } {
    const entry = this.state.catalog.find(
      (c) => c.providerId === providerId && c.modelId === modelId,
    );
    if (!entry || entry.status !== 'approved') {
      return {
        ok: false,
        error: 'Only verified and approved models can be deployed. Run Verify first.',
        previousModel: this.state.previousModels[providerId],
        activeModel: this.state.activeModels[providerId],
      };
    }
    const prevModel = this.state.activeModels[providerId];
    for (const c of this.state.catalog) {
      if (c.providerId === providerId && c.status === 'active') {
        c.status = 'approved';
      }
    }
    entry.status = 'active';
    this.state.previousModels[providerId] = prevModel;
    this.state.activeModels[providerId] = modelId;
    this.addHistory({
      providerId,
      action: 'deployed',
      fromModel: prevModel,
      toModel: modelId,
      actor,
      detail: `Switched ${providerId} active model from ${prevModel} to ${modelId}.`,
    });
    this.flushToDisk();
    return { ok: true, previousModel: prevModel, activeModel: modelId };
  }

  rollbackModel(
    providerId: ProviderId,
    actor = 'admin',
  ): { ok: boolean; error?: string; activeModel: string } {
    const prev = this.state.previousModels[providerId];
    if (!prev) {
      return {
        ok: false,
        error: 'No previous verified model available for rollback.',
        activeModel: this.state.activeModels[providerId],
      };
    }
    const current = this.state.activeModels[providerId];
    this.state.activeModels[providerId] = prev;
    this.state.previousModels[providerId] = current;
    for (const c of this.state.catalog) {
      if (c.providerId === providerId) {
        if (c.modelId === prev) c.status = 'active';
        else if (c.modelId === current) c.status = 'approved';
      }
    }
    this.addHistory({
      providerId,
      action: 'rollback',
      fromModel: current,
      toModel: prev,
      actor,
      detail: `Rolled back ${providerId} from ${current} to ${prev}.`,
    });
    this.flushToDisk();
    return { ok: true, activeModel: prev };
  }

  getSnapshot(): {
    providers: ProviderUpdateSummary[];
    catalog: ModelCatalogEntry[];
    history: ModelUpdateHistoryItem[];
    notifications: Array<{ providerId: ProviderId; message: string }>;
  } {
    const providers: ProviderUpdateSummary[] = (['claude', 'openai', 'gemini'] as ProviderId[]).map(
      (providerId) => {
        const items = this.state.catalog.filter((c) => c.providerId === providerId);
        const meta = this.state.providerMeta[providerId];
        return {
          providerId,
          activeModel: this.state.activeModels[providerId],
          previousModel: this.state.previousModels[providerId],
          lastCheckedAt: meta.lastCheckedAt,
          checkStatus: meta.checkStatus,
          checkMessage: meta.checkMessage,
          newModelsCount: items.filter((i) => i.status === 'discovered').length,
          deprecatedCount: items.filter((i) => i.status === 'deprecated').length,
        };
      },
    );

    const notifications: Array<{ providerId: ProviderId; message: string }> = [];
    for (const p of providers) {
      if (p.newModelsCount > 0) {
        notifications.push({
          providerId: p.providerId,
          message: `${p.newModelsCount} newly discovered model(s) awaiting verification.`,
        });
      }
      if (p.deprecatedCount > 0) {
        notifications.push({
          providerId: p.providerId,
          message: `${p.deprecatedCount} deprecated model(s) flagged in catalog.`,
        });
      }
    }

    return {
      providers,
      catalog: structuredClone(this.state.catalog),
      history: structuredClone(this.state.history.slice(0, 30)),
      notifications,
    };
  }
}

function diffCountLabel(count: number): string {
  return count === 1 ? '1 entry' : `${count} entries`;
}
