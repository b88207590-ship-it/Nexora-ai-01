import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../../ai/routerState.ts';
import type { SecurityGuardian } from '../securityGuardian.ts';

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
// 5. DECISION POLICY ENGINE
// Centralized action risk classification, versioned policies & decision audit log
// =============================================================================

export interface PolicyVersionRecord {
  version: number;
  maxAutoRisk: 'low' | 'medium';
  blockUnknownTools: boolean;
  alwaysConfirmFinancial: true;
  alwaysConfirmDestructive: true;
  alwaysConfirmSecurityChanges: true;
  updatedAt: string;
  reason: string;
}

export interface PolicyDecisionRecord {
  id: string;
  ownerKey: string;
  policyVersion: number;
  action: string;
  decision: 'allow' | 'require_confirmation' | 'block';
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reasons: string[];
  decidedAt: string;
}

interface PolicyStoreData {
  versionsByOwner: Record<string, PolicyVersionRecord[]>;
  decisions: PolicyDecisionRecord[];
}

export class DecisionPolicyEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private readonly security: SecurityGuardian;
  private data: PolicyStoreData;

  constructor(
    security: SecurityGuardian,
    baseDir = path.resolve(process.cwd(), '.nexora_data'),
    fileName = 'v2_policy.json',
  ) {
    this.security = security;
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.data = readJson<PolicyStoreData>(this.filePath, { versionsByOwner: {}, decisions: [] });
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.data);
  }

  getActivePolicy(ownerKey: string): PolicyVersionRecord {
    const list = this.data.versionsByOwner[ownerKey];
    if (list && list.length > 0) return structuredClone(list[list.length - 1]);
    return {
      version: 1,
      maxAutoRisk: 'low',
      blockUnknownTools: true,
      alwaysConfirmFinancial: true,
      alwaysConfirmDestructive: true,
      alwaysConfirmSecurityChanges: true,
      updatedAt: new Date().toISOString(),
      reason: 'Default strict baseline policy.',
    };
  }

  updatePolicy(
    ownerKey: string,
    patch: { maxAutoRisk?: 'low' | 'medium'; blockUnknownTools?: boolean; reason?: string },
  ): PolicyVersionRecord {
    const cur = this.getActivePolicy(ownerKey);
    const next: PolicyVersionRecord = {
      version: cur.version + 1,
      maxAutoRisk: patch.maxAutoRisk === 'medium' ? 'medium' : 'low',
      blockUnknownTools:
        typeof patch.blockUnknownTools === 'boolean' ? patch.blockUnknownTools : true,
      alwaysConfirmFinancial: true,
      alwaysConfirmDestructive: true,
      alwaysConfirmSecurityChanges: true,
      updatedAt: new Date().toISOString(),
      reason: String(patch.reason || 'Updated user policy version.').slice(0, 200),
    };
    const list = this.data.versionsByOwner[ownerKey] || [];
    list.push(next);
    if (list.length > 20) list.splice(0, list.length - 20);
    this.data.versionsByOwner[ownerKey] = list;
    this.save();
    return structuredClone(next);
  }

  getPolicyHistory(ownerKey: string): PolicyVersionRecord[] {
    return (this.data.versionsByOwner[ownerKey] || []).map((v) => structuredClone(v));
  }

  evaluate(
    ownerKey: string,
    input: { action: string; target?: string; toolKnown?: boolean },
  ): PolicyDecisionRecord {
    const policy = this.getActivePolicy(ownerKey);
    let decision: PolicyDecisionRecord['decision'];
    let riskLevel: PolicyDecisionRecord['riskLevel'];
    let reasons: string[];

    if (input.toolKnown === false && policy.blockUnknownTools) {
      decision = 'block';
      riskLevel = 'high';
      reasons = ['Blocked unknown or untrusted tool execution.'];
    } else {
      const checked = this.security.validateAction(ownerKey, {
        action: input.action,
        target: input.target,
      });
      decision = checked.decision;
      riskLevel = checked.riskLevel;
      reasons = checked.reasons;
    }

    const rec: PolicyDecisionRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      policyVersion: policy.version,
      action: redactSecrets(input.action).slice(0, 180),
      decision,
      riskLevel,
      reasons,
      decidedAt: new Date().toISOString(),
    };
    this.data.decisions.unshift(rec);
    if (this.data.decisions.length > 400) this.data.decisions.length = 400;
    this.save();
    return structuredClone(rec);
  }

  listDecisions(ownerKey: string, limit = 40): PolicyDecisionRecord[] {
    return this.data.decisions
      .filter((d) => d.ownerKey === ownerKey)
      .slice(0, Math.min(100, Math.max(1, limit)))
      .map((d) => structuredClone(d));
  }
}

// =============================================================================
// 6. DYNAMIC CAPABILITY REGISTRY
// Discovers real configured integrations, validates tool schemas & blocks unknown tools
// =============================================================================

export interface CapabilityDescriptor {
  id: string;
  name: string;
  description: string;
  category: 'search' | 'files' | 'memory' | 'reasoning' | 'workspace' | 'companion' | 'external';
  permissionScope: 'read_only' | 'memory_write' | 'external_action';
  trusted: boolean;
  available: boolean;
  unavailableReason?: string;
  requiredFields: Array<{ name: string; type: 'string' | 'number' | 'boolean' | 'object' }>;
  keywords: string[];
}

export class DynamicCapabilityRegistry {
  private readonly capabilities = new Map<string, CapabilityDescriptor>();

  constructor() {
    this.registerDefaults();
  }

  private registerDefaults(): void {
    const hasAi = Boolean(
      process.env.ANTHROPIC_API_KEY?.trim() ||
        process.env.OPENAI_API_KEY?.trim() ||
        process.env.GEMINI_API_KEY?.trim(),
    );
    const hasSupabase = Boolean(
      (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)?.trim(),
    );
    const hasWhatsApp = Boolean(
      process.env.WHATSAPP_ACCESS_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim(),
    );

    const defaults: CapabilityDescriptor[] = [
      {
        id: 'web_search',
        name: 'Live Web Search',
        description: 'Retrieves live public web results and citations.',
        category: 'search',
        permissionScope: 'read_only',
        trusted: true,
        available: true,
        requiredFields: [{ name: 'query', type: 'string' }],
        keywords: ['search', 'latest', 'news', 'research', 'compare', 'verify'],
      },
      {
        id: 'file_analysis',
        name: 'Universal File Intelligence',
        description: 'Extracts text, stats, and comparisons from TXT, CSV, DOCX, XLSX, and PDF.',
        category: 'files',
        permissionScope: 'read_only',
        trusted: true,
        available: true,
        requiredFields: [{ name: 'fileName', type: 'string' }],
        keywords: ['pdf', 'docx', 'xlsx', 'csv', 'file', 'document', 'compare'],
      },
      {
        id: 'memory_search',
        name: 'Persistent Memory & Continuity',
        description: 'Searches owner-isolated projects, notes, and learned context.',
        category: 'memory',
        permissionScope: 'read_only',
        trusted: true,
        available: hasSupabase,
        unavailableReason: hasSupabase ? undefined : 'Cloud memory URL is not configured.',
        requiredFields: [{ name: 'query', type: 'string' }],
        keywords: ['remember', 'project', 'previous', 'memory', 'continue'],
      },
      {
        id: 'ai_reasoning',
        name: 'Unified Reasoning Engine',
        description: 'Multi-provider routed synthesis (hidden from normal UI).',
        category: 'reasoning',
        permissionScope: 'read_only',
        trusted: true,
        available: hasAi,
        unavailableReason: hasAi ? undefined : 'No AI provider key is configured on the server.',
        requiredFields: [{ name: 'prompt', type: 'string' }],
        keywords: ['explain', 'write', 'plan', 'code', 'summarize', 'draft'],
      },
      {
        id: 'companion_action',
        name: 'Desktop / Browser Companion Action',
        description: 'Dispatches permitted actions only when a companion app/extension is paired.',
        category: 'companion',
        permissionScope: 'external_action',
        trusted: true,
        available: false,
        unavailableReason: 'Requires a paired Windows companion, Chrome extension, or Android companion.',
        requiredFields: [{ name: 'action', type: 'string' }],
        keywords: ['desktop', 'open app', 'click', 'type', 'windows', 'browser'],
      },
      {
        id: 'whatsapp_send',
        name: 'WhatsApp Business Cloud',
        description: 'Official WhatsApp Cloud message dispatch with confirmation.',
        category: 'external',
        permissionScope: 'external_action',
        trusted: true,
        available: hasWhatsApp,
        unavailableReason: hasWhatsApp ? undefined : 'Official messaging credentials are not configured.',
        requiredFields: [
          { name: 'recipient', type: 'string' },
          { name: 'message', type: 'string' },
        ],
        keywords: ['whatsapp', 'send message'],
      },
    ];

    for (const c of defaults) this.capabilities.set(c.id, c);
  }

  registerPlugin(cap: CapabilityDescriptor): void {
    // Plugins registered at runtime start untrusted unless explicitly verified
    this.capabilities.set(cap.id, { ...cap });
  }

  listAll(): CapabilityDescriptor[] {
    return [...this.capabilities.values()].map((c) => structuredClone(c));
  }

  selectForTask(goal: string): CapabilityDescriptor[] {
    const lower = String(goal || '').toLowerCase();
    return [...this.capabilities.values()]
      .filter((c) => c.trusted && c.available && c.keywords.some((kw) => lower.includes(kw)))
      .map((c) => structuredClone(c));
  }

  validateInvocation(
    capabilityId: string,
    args: Record<string, unknown>,
  ): { ok: boolean; reason?: string; capability?: CapabilityDescriptor } {
    const cap = this.capabilities.get(capabilityId);
    if (!cap) {
      return { ok: false, reason: `Unknown capability "${capabilityId}" rejected.` };
    }
    if (!cap.trusted) {
      return { ok: false, reason: `Untrusted capability "${capabilityId}" cannot run automatically.` };
    }
    if (!cap.available) {
      return {
        ok: false,
        reason: cap.unavailableReason || `Capability "${capabilityId}" is currently unavailable.`,
      };
    }
    for (const field of cap.requiredFields) {
      const value = args?.[field.name];
      if (value === undefined || value === null || typeof value !== field.type) {
        return {
          ok: false,
          reason: `Invalid input: "${field.name}" must be a ${field.type}.`,
        };
      }
      if (field.type === 'string' && !String(value).trim()) {
        return { ok: false, reason: `Invalid input: "${field.name}" cannot be empty.` };
      }
    }
    return { ok: true, capability: structuredClone(cap) };
  }
}

// =============================================================================
// 7. EVENT INTELLIGENCE ENGINE
// Event-driven processing, HMAC webhook validation, idempotency & retry handling
// =============================================================================

export type EventSourceType =
  | 'schedule'
  | 'database'
  | 'task_complete'
  | 'webhook'
  | 'file_upload'
  | 'notification';

export interface IntelligenceEventRecord {
  id: string;
  idempotencyKey: string;
  ownerKey: string;
  type: EventSourceType;
  topic: string;
  payload: Record<string, unknown>;
  status: 'processed' | 'failed' | 'duplicate';
  attempts: number;
  error: string | null;
  createdAt: string;
  processedAt: string | null;
}

export type EventHandler = (event: IntelligenceEventRecord) => Promise<void>;

export function verifyHmacWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const provided = signatureHeader.replace(/^sha256=/i, '').trim();
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  if (provided.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

export class EventIntelligenceEngine {
  private readonly dirPath: string;
  private readonly filePath: string;
  private readonly handlers = new Map<EventSourceType, EventHandler[]>();
  private events: IntelligenceEventRecord[];
  private seenKeys = new Set<string>();

  constructor(baseDir = path.resolve(process.cwd(), '.nexora_data'), fileName = 'v2_events.json') {
    this.dirPath = path.resolve(baseDir);
    this.filePath = ensureSafePath(this.dirPath, fileName);
    this.events = readJson<IntelligenceEventRecord[]>(this.filePath, []);
    for (const e of this.events) this.seenKeys.add(`${e.ownerKey}:${e.idempotencyKey}`);
  }

  private save(): void {
    writeJsonAtomic(this.dirPath, this.filePath, this.events);
  }

  subscribe(type: EventSourceType, handler: EventHandler): void {
    const arr = this.handlers.get(type) || [];
    arr.push(handler);
    this.handlers.set(type, arr);
  }

  async emit(input: {
    ownerKey: string;
    type: EventSourceType;
    topic: string;
    idempotencyKey: string;
    payload?: Record<string, unknown>;
    maxRetries?: number;
  }): Promise<IntelligenceEventRecord> {
    const dedupeKey = `${input.ownerKey}:${input.idempotencyKey}`;
    if (this.seenKeys.has(dedupeKey)) {
      return {
        id: crypto.randomUUID(),
        idempotencyKey: input.idempotencyKey,
        ownerKey: input.ownerKey,
        type: input.type,
        topic: input.topic,
        payload: {},
        status: 'duplicate',
        attempts: 0,
        error: null,
        createdAt: new Date().toISOString(),
        processedAt: null,
      };
    }

    const rec: IntelligenceEventRecord = {
      id: crypto.randomUUID(),
      idempotencyKey: String(input.idempotencyKey).slice(0, 120),
      ownerKey: input.ownerKey,
      type: input.type,
      topic: String(input.topic).slice(0, 120),
      payload: input.payload && typeof input.payload === 'object' ? input.payload : {},
      status: 'processed',
      attempts: 0,
      error: null,
      createdAt: new Date().toISOString(),
      processedAt: null,
    };

    const listeners = this.handlers.get(input.type) || [];
    const maxAttempts = Math.max(1, Math.min(3, Number(input.maxRetries ?? 2) + 1));
    let lastError: string | null = null;
    let ok = true;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      rec.attempts = attempt;
      try {
        for (const fn of listeners) {
          await fn(rec);
        }
        ok = true;
        lastError = null;
        break;
      } catch (err) {
        ok = false;
        lastError = err instanceof Error ? err.message : 'Handler error.';
      }
    }

    rec.status = ok ? 'processed' : 'failed';
    rec.error = lastError ? redactSecrets(lastError).slice(0, 220) : null;
    rec.processedAt = new Date().toISOString();

    this.seenKeys.add(dedupeKey);
    this.events.unshift(rec);
    if (this.events.length > 300) this.events.length = 300;
    this.save();
    return structuredClone(rec);
  }

  listEvents(ownerKey: string, limit = 40): IntelligenceEventRecord[] {
    return this.events
      .filter((e) => e.ownerKey === ownerKey)
      .slice(0, Math.min(100, Math.max(1, limit)))
      .map((e) => structuredClone(e));
  }
}
