import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../../ai/routerState.ts';

function ensureSafePath(dirPath: string, fileName: string): string {
  const base = path.resolve(dirPath);
  const full = path.resolve(base, fileName);
  if (!full.startsWith(base + path.sep)) throw new Error('Invalid store path.');
  return full;
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.trim() ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(dirPath: string, filePath: string, data: unknown): void {
  fs.mkdirSync(dirPath, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

// =============================================================================
// 8. AI RESOURCE GOVERNOR
// Tracks usage, tokens, latency, budget caps & economical model selection
// Never assumes any provider/model is free without verified pricing configuration.
// =============================================================================

export interface ResourceBudgetConfig {
  dailyTokenLimit: number;
  dailyRequestLimit: number;
  dailyBudgetUsd: number | null; // null = no assumed price ceiling configured
}

export interface UsageEntry {
  id: string;
  ownerKey: string;
  providerClass: 'primary' | 'secondary' | 'tertiary';
  modelTier: 'economical' | 'standard' | 'reasoning';
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  estimatedCostUsd: number | null; // null when exact billing rate is unverified
  pricingVerified: boolean;
  createdAt: string;
}

interface GovernorStoreData {
  budgets: Record<string, ResourceBudgetConfig>;
  entries: UsageEntry[];
}

export class AiResourceGovernor {
  private readonly dirPath: string;
  private readonly filePath: string;
  private data: GovernorStoreData;

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'v2_governor.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.data = readJson<GovernorStoreData>(this.filePath, { budgets: {}, entries: [] });
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.data);
  }

  getBudget(ownerKey: string): ResourceBudgetConfig {
    return (
      this.data.budgets[ownerKey] || {
        dailyTokenLimit: 120_000,
        dailyRequestLimit: 250,
        dailyBudgetUsd: null,
      }
    );
  }

  setBudget(ownerKey: string, patch: Partial<ResourceBudgetConfig>): ResourceBudgetConfig {
    const cur = this.getBudget(ownerKey);
    const next: ResourceBudgetConfig = {
      dailyTokenLimit:
        typeof patch.dailyTokenLimit === 'number' && patch.dailyTokenLimit > 0
          ? Math.floor(patch.dailyTokenLimit)
          : cur.dailyTokenLimit,
      dailyRequestLimit:
        typeof patch.dailyRequestLimit === 'number' && patch.dailyRequestLimit > 0
          ? Math.floor(patch.dailyRequestLimit)
          : cur.dailyRequestLimit,
      dailyBudgetUsd:
        patch.dailyBudgetUsd === null
          ? null
          : typeof patch.dailyBudgetUsd === 'number' && patch.dailyBudgetUsd > 0
            ? Number(patch.dailyBudgetUsd.toFixed(4))
            : cur.dailyBudgetUsd,
    };
    this.data.budgets[ownerKey] = next;
    this.save();
    return { ...next };
  }

  checkAllowance(
    ownerKey: string,
    estimatedTokens = 1000,
  ): { allowed: boolean; reason?: string; remainingTokens: number; remainingRequests: number } {
    const budget = this.getBudget(ownerKey);
    const dayPrefix = new Date().toISOString().slice(0, 10);
    const today = this.data.entries.filter(
      (e) => e.ownerKey === ownerKey && e.createdAt.startsWith(dayPrefix),
    );
    const usedTokens = today.reduce((s, e) => s + e.tokensIn + e.tokensOut, 0);
    const usedSpend = today.reduce((s, e) => s + (e.estimatedCostUsd ?? 0), 0);

    if (today.length >= budget.dailyRequestLimit) {
      return {
        allowed: false,
        reason: 'Daily request limit reached.',
        remainingTokens: Math.max(0, budget.dailyTokenLimit - usedTokens),
        remainingRequests: 0,
      };
    }
    if (usedTokens + estimatedTokens > budget.dailyTokenLimit) {
      return {
        allowed: false,
        reason: 'Daily token budget would be exceeded.',
        remainingTokens: Math.max(0, budget.dailyTokenLimit - usedTokens),
        remainingRequests: Math.max(0, budget.dailyRequestLimit - today.length),
      };
    }
    if (budget.dailyBudgetUsd !== null && usedSpend >= budget.dailyBudgetUsd) {
      return {
        allowed: false,
        reason: 'Configured daily spending cap reached.',
        remainingTokens: 0,
        remainingRequests: 0,
      };
    }
    return {
      allowed: true,
      remainingTokens: Math.max(0, budget.dailyTokenLimit - usedTokens),
      remainingRequests: Math.max(0, budget.dailyRequestLimit - today.length),
    };
  }

  selectRecommendedTier(complexity: 'simple' | 'standard' | 'complex', ownerKey: string): {
    tier: 'economical' | 'standard' | 'reasoning';
    note: string;
  } {
    const allowance = this.checkAllowance(ownerKey, 500);
    if (complexity === 'simple' || allowance.remainingTokens < 15_000) {
      return {
        tier: 'economical',
        note: 'Using economical tier to conserve usage limits. Verify actual account billing rates on provider dashboards.',
      };
    }
    if (complexity === 'complex') {
      return { tier: 'reasoning', note: 'Selected higher-capability tier for complex task.' };
    }
    return { tier: 'standard', note: 'Balanced cost/quality tier selected.' };
  }

  recordUsage(
    ownerKey: string,
    input: Omit<UsageEntry, 'id' | 'ownerKey' | 'createdAt'>,
  ): UsageEntry {
    const rec: UsageEntry = {
      id: crypto.randomUUID(),
      ownerKey,
      providerClass: input.providerClass,
      modelTier: input.modelTier,
      tokensIn: Math.max(0, Math.floor(input.tokensIn)),
      tokensOut: Math.max(0, Math.floor(input.tokensOut)),
      latencyMs: Math.max(0, Math.floor(input.latencyMs)),
      estimatedCostUsd: input.estimatedCostUsd,
      pricingVerified: Boolean(input.pricingVerified),
      createdAt: new Date().toISOString(),
    };
    this.data.entries.unshift(rec);
    if (this.data.entries.length > 600) this.data.entries.length = 600;
    this.save();
    return structuredClone(rec);
  }

  getSummary(ownerKey: string) {
    const dayPrefix = new Date().toISOString().slice(0, 10);
    const today = this.data.entries.filter(
      (e) => e.ownerKey === ownerKey && e.createdAt.startsWith(dayPrefix),
    );
    const totalTokens = today.reduce((s, e) => s + e.tokensIn + e.tokensOut, 0);
    const avgLatencyMs =
      today.length > 0
        ? Math.round(today.reduce((s, e) => s + e.latencyMs, 0) / today.length)
        : 0;
    return {
      budget: this.getBudget(ownerKey),
      todayRequests: today.length,
      todayTokens: totalTokens,
      avgLatencyMs,
      unverifiedPricingCount: today.filter((e) => !e.pricingVerified).length,
      pricingNote: 'Never assume a provider tier is free; verify active billing limits in your provider account.',
    };
  }
}

// =============================================================================
// 9. SELF-DIAGNOSTIC ENGINE
// Monitors backend errors, failed AI calls, DB latency & notifies admins only
// =============================================================================

export interface DiagnosticRecord {
  id: string;
  severity: 'info' | 'warn' | 'critical';
  component: 'ai_router' | 'database' | 'integration' | 'workflow' | 'runtime';
  message: string;
  latencyMs: number | null;
  retryRecommended: boolean;
  adminNotified: boolean;
  createdAt: string;
}

export class SelfDiagnosticEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private records: DiagnosticRecord[];
  private latencies: number[] = [];

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'v2_diagnostics.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.records = readJson<DiagnosticRecord[]>(this.filePath, []);
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.records);
  }

  recordIssue(input: {
    severity: DiagnosticRecord['severity'];
    component: DiagnosticRecord['component'];
    message: string;
    latencyMs?: number | null;
    retryRecommended?: boolean;
  }): DiagnosticRecord {
    const rec: DiagnosticRecord = {
      id: crypto.randomUUID(),
      severity: input.severity,
      component: input.component,
      message: redactSecrets(String(input.message || 'Issue recorded.')).slice(0, 260),
      latencyMs: typeof input.latencyMs === 'number' ? Math.max(0, Math.round(input.latencyMs)) : null,
      retryRecommended: Boolean(input.retryRecommended),
      adminNotified: input.severity === 'critical',
      createdAt: new Date().toISOString(),
    };
    if (rec.latencyMs !== null) {
      this.latencies.push(rec.latencyMs);
      if (this.latencies.length > 200) this.latencies.shift();
    }
    this.records.unshift(rec);
    if (this.records.length > 250) this.records.length = 250;
    this.save();
    return structuredClone(rec);
  }

  async withRetry<T>(
    component: DiagnosticRecord['component'],
    fn: () => Promise<T>,
    maxRetries = 2,
  ): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
      const t0 = Date.now();
      try {
        const result = await fn();
        this.latencies.push(Date.now() - t0);
        if (this.latencies.length > 200) this.latencies.shift();
        return result;
      } catch (err) {
        lastErr = err;
        this.recordIssue({
          severity: attempt > maxRetries ? 'critical' : 'warn',
          component,
          message: err instanceof Error ? err.message : 'Operation failed.',
          latencyMs: Date.now() - t0,
          retryRecommended: attempt <= maxRetries,
        });
      }
    }
    throw lastErr;
  }

  getAdminReport() {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p50 = sorted.length ? sorted[Math.floor(sorted.length * 0.5)] : 0;
    const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
    return {
      status:
        this.records.slice(0, 10).some((r) => r.severity === 'critical')
          ? 'needs_attention'
          : 'healthy',
      latencyP50Ms: p50,
      latencyP95Ms: p95,
      totalRecords: this.records.length,
      criticalCount: this.records.filter((r) => r.severity === 'critical').length,
      recentRecords: this.records.slice(0, 25),
      autoCodeModification: false, // Never performs risky automatic code edits
    };
  }
}

// =============================================================================
// 10. CONTINUITY & RECOVERY ENGINE
// Integrity-verified backups, migration tracking, checkpoints & restore drills
// =============================================================================

export interface BackupSnapshotRecord {
  id: string;
  ownerKey: string;
  label: string;
  version: number;
  sha256: string;
  sizeBytes: number;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MigrationRecord {
  name: string;
  appliedNote: string;
  trackedAt: string;
}

interface RecoveryStoreData {
  backups: BackupSnapshotRecord[];
  migrations: MigrationRecord[];
}

export class ContinuityRecoveryEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private data: RecoveryStoreData;

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'v2_recovery.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.data = readJson<RecoveryStoreData>(this.filePath, { backups: [], migrations: [] });
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.data);
  }

  private computeHash(payload: Record<string, unknown>): string {
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  createSnapshot(ownerKey: string, label: string, payload: Record<string, unknown>): BackupSnapshotRecord {
    const ownerVersions = this.data.backups.filter((b) => b.ownerKey === ownerKey);
    const nextVersion = ownerVersions.length > 0 ? Math.max(...ownerVersions.map((b) => b.version)) + 1 : 1;
    const serialized = JSON.stringify(payload);
    const rec: BackupSnapshotRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      label: String(label || 'checkpoint').slice(0, 120),
      version: nextVersion,
      sha256: this.computeHash(payload),
      sizeBytes: Buffer.byteLength(serialized, 'utf8'),
      payload: structuredClone(payload),
      createdAt: new Date().toISOString(),
    };
    this.data.backups.unshift(rec);
    // Retention policy: keep last 30 snapshots per store
    if (this.data.backups.length > 30) this.data.backups.length = 30;
    this.save();
    return structuredClone(rec);
  }

  verifyIntegrity(ownerKey: string, snapshotId: string): { ok: boolean; reason: string; version?: number } {
    const rec = this.data.backups.find((b) => b.id === snapshotId && b.ownerKey === ownerKey);
    if (!rec) return { ok: false, reason: 'Snapshot not found for this owner.' };
    const currentHash = this.computeHash(rec.payload);
    const ok = currentHash === rec.sha256;
    return {
      ok,
      version: rec.version,
      reason: ok ? 'SHA-256 backup integrity verified.' : 'Integrity mismatch detected; snapshot may be corrupted.',
    };
  }

  restoreSnapshot(ownerKey: string, snapshotId: string): { ok: boolean; payload?: Record<string, unknown>; reason: string } {
    const check = this.verifyIntegrity(ownerKey, snapshotId);
    if (!check.ok) return { ok: false, reason: check.reason };
    const rec = this.data.backups.find((b) => b.id === snapshotId && b.ownerKey === ownerKey)!;
    return {
      ok: true,
      payload: structuredClone(rec.payload),
      reason: `Restored verified checkpoint v${rec.version}.`,
    };
  }

  listSnapshots(ownerKey: string) {
    return this.data.backups
      .filter((b) => b.ownerKey === ownerKey)
      .map(({ payload: _p, ...meta }) => meta);
  }

  listWorkspaceMigrations(migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations')): string[] {
    try {
      if (!fs.existsSync(migrationsDir)) return [];
      return fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
    } catch {
      return [];
    }
  }

  recordMigrationNote(name: string, appliedNote: string): MigrationRecord {
    const rec: MigrationRecord = {
      name: path.basename(String(name)),
      appliedNote: String(appliedNote).slice(0, 200),
      trackedAt: new Date().toISOString(),
    };
    this.data.migrations.unshift(rec);
    if (this.data.migrations.length > 50) this.data.migrations.length = 50;
    this.save();
    return rec;
  }

  getRecoveryStatus() {
    return {
      trackedMigrations: this.listWorkspaceMigrations().length,
      migrationFiles: this.listWorkspaceMigrations(),
      snapshotCount: this.data.backups.length,
      supabaseBackupNote:
        'Automated point-in-time recovery (PITR) depends on your Supabase plan tier. Local owner-scoped checkpoints include SHA-256 verification.',
    };
  }
}
