import crypto from 'node:crypto';
import { redactSecrets } from '../ai/routerState.ts';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';

export type AuditSeverity = 'info' | 'warn' | 'critical';

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  category: 'security' | 'admin' | 'agent' | 'intelligence' | 'system';
  action: string;
  actor: string;
  outcome: 'ok' | 'blocked' | 'denied' | 'failed';
  severity: AuditSeverity;
  detail: string;
}

export interface SupabaseConnectivityProbe {
  configured: boolean;
  reachable: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  checkedAt: string;
  note: string;
}

const MAX_AUDIT_ENTRIES = 200;

export class SystemAuditMonitor {
  private readonly startedAtMs = Date.now();
  private readonly logs: AuditLogEntry[] = [];
  private lastDreamRunAt: string | null = null;
  private dreamSchedulerActive = false;
  private dreamTimer: ReturnType<typeof setInterval> | null = null;

  record(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): AuditLogEntry {
    const clean: AuditLogEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      category: entry.category,
      action: redactSecrets(entry.action).slice(0, 100),
      actor: redactSecrets(entry.actor).slice(0, 80) || 'anonymous',
      outcome: entry.outcome,
      severity: entry.severity,
      detail: redactSecrets(entry.detail).slice(0, 300),
    };
    this.logs.unshift(clean);
    if (this.logs.length > MAX_AUDIT_ENTRIES) {
      this.logs.length = MAX_AUDIT_ENTRIES;
    }
    return clean;
  }

  getLogs(limit = 50): AuditLogEntry[] {
    const safeLimit = Math.min(MAX_AUDIT_ENTRIES, Math.max(1, Math.floor(limit)));
    return this.logs.slice(0, safeLimit).map((e) => ({ ...e }));
  }

  markDreamRun(): void {
    this.lastDreamRunAt = new Date().toISOString();
  }

  startDreamScheduler(onTick: () => void, intervalMs = 6 * 60 * 60 * 1000): void {
    if (this.dreamTimer) return;
    this.dreamSchedulerActive = true;
    this.dreamTimer = setInterval(() => {
      try {
        onTick();
        this.markDreamRun();
      } catch {
        // Non-fatal scheduled consolidation tick
      }
    }, Math.max(60_000, intervalMs));
    this.dreamTimer.unref?.();
  }

  getUptimeSeconds(): number {
    return Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000));
  }

  getSchedulerSummary(): {
    dreamSchedulerActive: boolean;
    lastDreamRunAt: string | null;
    auditEntryCount: number;
  } {
    return {
      dreamSchedulerActive: this.dreamSchedulerActive,
      lastDreamRunAt: this.lastDreamRunAt,
      auditEntryCount: this.logs.length,
    };
  }
}

/**
 * Performs a real, non-destructive HTTP reachability ping against the configured
 * Supabase REST endpoint (no table writes, no secret values returned).
 */
export async function probeSupabaseConnectivity(): Promise<SupabaseConnectivityProbe> {
  const checkedAt = new Date().toISOString();
  const configured = isSupabaseMemoryConfigured();
  const baseUrl = resolveSupabaseBaseUrl();
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();

  if (!configured || !baseUrl || !key) {
    return {
      configured: false,
      reachable: false,
      statusCode: null,
      latencyMs: null,
      checkedAt,
      note: 'Supabase credentials are not fully configured in server environment.',
    };
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl}/rest/v1/user_memories?select=id&limit=1`, {
      method: 'GET',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
      signal: AbortSignal.timeout(4_000),
    });
    const latencyMs = Date.now() - startedAt;
    const reachable = res.status < 500;
    return {
      configured: true,
      reachable,
      statusCode: res.status,
      latencyMs,
      checkedAt,
      note:
        res.status === 200
          ? 'Supabase database reachable and responding normally.'
          : res.status === 401 || res.status === 403
            ? 'Supabase endpoint reachable; table access is protected by RLS / auth policy.'
            : `Supabase endpoint responded with HTTP ${res.status}.`,
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      statusCode: null,
      latencyMs: Date.now() - startedAt,
      checkedAt,
      note: redactSecrets(err instanceof Error ? err.message : 'Supabase reachability check failed.'),
    };
  }
}

export const sharedSystemMonitor = new SystemAuditMonitor();
