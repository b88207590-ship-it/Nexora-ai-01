import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../ai/routerState.ts';
import {
  evaluateActionSandbox,
  type ActionSandboxDecision,
} from '../intelligence/intelligenceModules.ts';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';

export type PermissionCategory =
  | 'send_message'
  | 'make_call'
  | 'spend_money'
  | 'delete_file'
  | 'publish_content'
  | 'change_settings'
  | 'sensitive_data'
  | 'irreversible_action'
  | 'memory_write'
  | 'read_only'
  | 'open_public_url';

export interface PermissionPolicy {
  ownerKey: string;
  autoAllowReadOnly: boolean;
  autoAllowPublicUrls: boolean;
  requireConfirmMessage: boolean;
  requireConfirmCall: boolean;
  requireConfirmPayment: boolean;
  requireConfirmDelete: boolean;
  requireConfirmPublish: boolean;
  requireConfirmSettings: boolean;
  requireConfirmSensitiveData: boolean;
  requireConfirmMemoryWrite: boolean;
  updatedAt: string;
}

export interface UrlSecurityReport {
  url: string;
  safe: boolean;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reasons: string[];
  checkedAt: string;
}

export interface FileSecurityReport {
  fileName: string;
  declaredMime: string;
  sizeBytes: number;
  safe: boolean;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reasons: string[];
  detectedKind: string;
  checkedAt: string;
}

export interface SecurityEventRecord {
  id: string;
  ownerKey: string;
  category: 'url' | 'file' | 'action' | 'permission' | 'sandbox';
  severity: 'info' | 'warn' | 'critical';
  outcome: 'allowed' | 'confirmation_required' | 'blocked' | 'denied';
  summary: string;
  createdAt: string;
}

export interface ActionValidationResult {
  allowed: boolean;
  decision: 'allow' | 'require_confirmation' | 'block';
  category: PermissionCategory;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reasons: string[];
  preview: string;
  sandbox: ActionSandboxDecision;
}

interface SecurityStoreSnapshot {
  policies: Record<string, PermissionPolicy>;
  events: SecurityEventRecord[];
}

const MAX_SECURITY_EVENTS = 400;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB guard

const DANGEROUS_EXTENSIONS = new Set([
  '.exe', '.msi', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.scr',
  '.com', '.pif', '.dll', '.sys', '.sh', '.bash', '.apk', '.jar', '.reg', '.hta',
]);

const SUSPICIOUS_TLDS = new Set([
  '.zip', '.mov', '.click', '.tk', '.ml', '.ga', '.cf', '.gq', '.top', '.xyz',
]);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:')
  ) {
    return true;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function defaultPermissionPolicy(ownerKey: string): PermissionPolicy {
  return {
    ownerKey,
    autoAllowReadOnly: true,
    autoAllowPublicUrls: true,
    requireConfirmMessage: true,
    requireConfirmCall: true,
    requireConfirmPayment: true,
    requireConfirmDelete: true,
    requireConfirmPublish: true,
    requireConfirmSettings: true,
    requireConfirmSensitiveData: true,
    requireConfirmMemoryWrite: true,
    updatedAt: new Date().toISOString(),
  };
}

export function inspectUrlSecurity(rawUrl: string): UrlSecurityReport {
  const checkedAt = new Date().toISOString();
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    return {
      url: '',
      safe: false,
      riskLevel: 'high',
      reasons: ['URL is empty or exceeds the maximum safe length.'],
      checkedAt,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      url: trimmed.slice(0, 200),
      safe: false,
      riskLevel: 'high',
      reasons: ['Invalid URL format. Only standard public http/https links are permitted.'],
      checkedAt,
    };
  }

  const reasons: string[] = [];
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      url: trimmed.slice(0, 200),
      safe: false,
      riskLevel: 'critical',
      reasons: [`Blocked unsafe URL scheme "${parsed.protocol}". Only http/https are allowed.`],
      checkedAt,
    };
  }

  if (parsed.username || parsed.password) {
    reasons.push('URL contains embedded credentials, which is a common phishing pattern.');
  }

  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return {
      url: parsed.origin + parsed.pathname,
      safe: false,
      riskLevel: 'critical',
      reasons: ['Blocked loopback, local network, or internal metadata address.'],
      checkedAt,
    };
  }

  if (/xn--/i.test(parsed.hostname)) {
    reasons.push('Internationalized punycode domain detected; verify the domain carefully.');
  }

  const dotIdx = parsed.hostname.lastIndexOf('.');
  if (dotIdx !== -1 && SUSPICIOUS_TLDS.has(parsed.hostname.slice(dotIdx).toLowerCase())) {
    reasons.push('Domain uses a top-level extension frequently flagged in phishing links.');
  }

  if (parsed.protocol === 'http:') {
    reasons.push('Unencrypted HTTP link; prefer HTTPS when entering sensitive information.');
  }

  const highRisk = Boolean(parsed.username || parsed.password);
  const riskLevel: UrlSecurityReport['riskLevel'] = highRisk
    ? 'high'
    : reasons.length > 0
      ? 'medium'
      : 'low';

  return {
    url: parsed.toString(),
    safe: !highRisk,
    riskLevel,
    reasons: reasons.length > 0 ? reasons : ['Public URL passed basic safety verification.'],
    checkedAt,
  };
}

function detectFileMagicKind(bytes: Buffer): string {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'pdf';
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'zip_ooxml';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
    if (bytes[0] === 0x4d && bytes[1] === 0x5a) return 'windows_executable';
    if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return 'elf_executable';
    if (bytes[0] === 0xca && bytes[1] === 0xfe && bytes[2] === 0xba && bytes[3] === 0xbe) return 'macho_executable';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'gif';
    if (bytes.subarray(0, 4).toString('ascii') === 'RIFF') return 'riff_media';
    if (bytes.subarray(0, 3).toString('ascii') === 'ID3') return 'mp3';
    if (bytes.length >= 8 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4_media';
  }
  const head = bytes.subarray(0, 64).toString('utf8');
  if (/^\s*#!\s*\//.test(head)) return 'shell_script';
  return 'text_or_unknown';
}

export function inspectFileSecurity(input: {
  fileName: string;
  mimeType?: string;
  bytes: Buffer;
}): FileSecurityReport {
  const checkedAt = new Date().toISOString();
  const safeName = path.basename(String(input.fileName || 'file')).slice(0, 180);
  const declaredMime = String(input.mimeType || 'application/octet-stream').trim().toLowerCase();
  const sizeBytes = input.bytes.length;
  const reasons: string[] = [];
  const detectedKind = detectFileMagicKind(input.bytes);

  if (sizeBytes === 0) {
    return {
      fileName: safeName,
      declaredMime,
      sizeBytes,
      safe: false,
      riskLevel: 'medium',
      reasons: ['File is empty.'],
      detectedKind,
      checkedAt,
    };
  }

  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return {
      fileName: safeName,
      declaredMime,
      sizeBytes,
      safe: false,
      riskLevel: 'high',
      reasons: ['File exceeds the 20 MB processing limit.'],
      detectedKind,
      checkedAt,
    };
  }

  const ext = path.extname(safeName).toLowerCase();
  if (DANGEROUS_EXTENSIONS.has(ext)) {
    return {
      fileName: safeName,
      declaredMime,
      sizeBytes,
      safe: false,
      riskLevel: 'critical',
      reasons: [`Blocked executable or script extension "${ext}".`],
      detectedKind,
      checkedAt,
    };
  }

  // Double extension trick e.g. report.pdf.exe or invoice.txt.bat
  const parts = safeName.toLowerCase().split('.');
  if (parts.length >= 3 && DANGEROUS_EXTENSIONS.has(`.${parts[parts.length - 2]}`)) {
    reasons.push('Suspicious double extension detected in filename.');
  }

  if (
    detectedKind === 'windows_executable' ||
    detectedKind === 'elf_executable' ||
    detectedKind === 'macho_executable' ||
    detectedKind === 'shell_script'
  ) {
    return {
      fileName: safeName,
      declaredMime,
      sizeBytes,
      safe: false,
      riskLevel: 'critical',
      reasons: [`Blocked file containing executable signature (${detectedKind}).`],
      detectedKind,
      checkedAt,
    };
  }

  if (ext === '.pdf' && detectedKind !== 'pdf') {
    reasons.push('File extension is .pdf, but file header does not match a standard PDF document.');
  }

  if ((ext === '.docx' || ext === '.xlsx') && detectedKind !== 'zip_ooxml') {
    reasons.push(`File extension is ${ext}, but file header does not match a valid Office archive.`);
  }

  return {
    fileName: safeName,
    declaredMime,
    sizeBytes,
    safe: reasons.length === 0,
    riskLevel: reasons.length > 0 ? 'medium' : 'low',
    reasons: reasons.length > 0 ? reasons : ['File passed header, size, and extension safety checks.'],
    detectedKind,
    checkedAt,
  };
}

export function classifyPermissionCategory(actionText: string): PermissionCategory {
  const text = String(actionText || '').toLowerCase();
  if (/\b(pay|payment|purchase|buy|transfer\s+money|upi|card|checkout|subscribe|spend)\b/i.test(text)) {
    return 'spend_money';
  }
  if (/\b(call\s+|phone\s+call|dial\s+|ring\s+|కాల్)\b/i.test(text)) {
    return 'make_call';
  }
  if (/\b(delete|remove\s+permanently|wipe|erase|format\s+drive|uninstall|డిలీట్)\b/i.test(text)) {
    return 'delete_file';
  }
  if (/\b(send\s+(?:an?\s+)?email|send\s+(?:a\s+)?message|whatsapp|telegram|dm\s+|sms|మెసేజ్)\b/i.test(text)) {
    return 'send_message';
  }
  if (/\b(publish|post\s+to|tweet|upload\s+publicly|share\s+publicly)\b/i.test(text)) {
    return 'publish_content';
  }
  if (/\b(change\s+password|disable\s+2fa|account\s+settings|revoke\s+token|grant\s+admin|permissions)\b/i.test(text)) {
    return 'change_settings';
  }
  if (/\b(password|otp|cvv|credit\s+card|aadhaar|ssn|bank\s+account|private\s+key|secret)\b/i.test(text)) {
    return 'sensitive_data';
  }
  if (/\b(save\s+memory|remember\s+this|store\s+project|update\s+project|save\s+note)\b/i.test(text)) {
    return 'memory_write';
  }
  if (/\b(open\s+https?:\/\/|visit\s+https?:\/\/)\b/i.test(text)) {
    return 'open_public_url';
  }
  return 'read_only';
}

export class SecurityGuardian {
  private readonly filePath: string;
  private readonly dirPath: string;
  private data: SecurityStoreSnapshot = { policies: {}, events: [] };

  constructor(
    baseDir = path.resolve(process.cwd(), '.nexora_data'),
    fileName = 'security_guardian.json',
  ) {
    this.dirPath = path.resolve(baseDir);
    const target = path.resolve(this.dirPath, fileName);
    if (!target.startsWith(this.dirPath + path.sep)) {
      throw new Error('Invalid security store path.');
    }
    this.filePath = target;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<SecurityStoreSnapshot>;
      this.data = {
        policies: parsed.policies && typeof parsed.policies === 'object' ? parsed.policies : {},
        events: Array.isArray(parsed.events) ? parsed.events.slice(0, MAX_SECURITY_EVENTS) : [],
      };
    } catch {
      this.data = { policies: {}, events: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private async syncEventBestEffort(ev: SecurityEventRecord): Promise<void> {
    if (!ev.ownerKey.startsWith('user:') || !isSupabaseMemoryConfigured()) return;
    const srvKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!srvKey || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/nexora_os_security_events`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          id: ev.id,
          user_id: ev.ownerKey.slice(5),
          category: ev.category,
          severity: ev.severity,
          outcome: ev.outcome,
          summary: ev.summary,
          created_at: ev.createdAt,
        }),
        signal: AbortSignal.timeout(3_000),
      });
    } catch {
      // Non-fatal before SQL migration is applied
    }
  }

  getPolicy(ownerKey: string): PermissionPolicy {
    const existing = this.data.policies[ownerKey];
    if (existing) return { ...existing };
    return defaultPermissionPolicy(ownerKey);
  }

  updatePolicy(ownerKey: string, patch: Partial<PermissionPolicy>): PermissionPolicy {
    const current = this.getPolicy(ownerKey);
    const next: PermissionPolicy = {
      ...current,
      ownerKey,
      autoAllowReadOnly:
        typeof patch.autoAllowReadOnly === 'boolean'
          ? patch.autoAllowReadOnly
          : current.autoAllowReadOnly,
      autoAllowPublicUrls:
        typeof patch.autoAllowPublicUrls === 'boolean'
          ? patch.autoAllowPublicUrls
          : current.autoAllowPublicUrls,
      // High-impact irreversible categories remain confirmation-gated by default unless user explicitly configures them.
      requireConfirmMessage:
        typeof patch.requireConfirmMessage === 'boolean'
          ? patch.requireConfirmMessage
          : current.requireConfirmMessage,
      requireConfirmCall:
        typeof patch.requireConfirmCall === 'boolean'
          ? patch.requireConfirmCall
          : current.requireConfirmCall,
      requireConfirmPayment: true, // Always require explicit confirmation before spending money
      requireConfirmDelete:
        typeof patch.requireConfirmDelete === 'boolean'
          ? patch.requireConfirmDelete
          : current.requireConfirmDelete,
      requireConfirmPublish:
        typeof patch.requireConfirmPublish === 'boolean'
          ? patch.requireConfirmPublish
          : current.requireConfirmPublish,
      requireConfirmSettings: true, // Always confirm account/security setting changes
      requireConfirmSensitiveData: true, // Always confirm sensitive data handling
      requireConfirmMemoryWrite:
        typeof patch.requireConfirmMemoryWrite === 'boolean'
          ? patch.requireConfirmMemoryWrite
          : current.requireConfirmMemoryWrite,
      updatedAt: new Date().toISOString(),
    };
    this.data.policies[ownerKey] = next;
    this.recordEvent(ownerKey, 'permission', 'info', 'allowed', 'Updated personal permission settings.');
    this.save();
    return { ...next };
  }

  recordEvent(
    ownerKey: string,
    category: SecurityEventRecord['category'],
    severity: SecurityEventRecord['severity'],
    outcome: SecurityEventRecord['outcome'],
    summary: string,
  ): SecurityEventRecord {
    const ev: SecurityEventRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      category,
      severity,
      outcome,
      summary: redactSecrets(summary).slice(0, 320),
      createdAt: new Date().toISOString(),
    };
    this.data.events.unshift(ev);
    if (this.data.events.length > MAX_SECURITY_EVENTS) {
      this.data.events.length = MAX_SECURITY_EVENTS;
    }
    this.save();
    void this.syncEventBestEffort(ev);
    return ev;
  }

  listEvents(ownerKey: string, limit = 40): SecurityEventRecord[] {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    return this.data.events
      .filter((e) => e.ownerKey === ownerKey)
      .slice(0, safeLimit)
      .map((e) => ({ ...e }));
  }

  validateAction(
    ownerKey: string,
    input: { action: string; target?: string; payload?: string },
  ): ActionValidationResult {
    const policy = this.getPolicy(ownerKey);
    const sandbox = evaluateActionSandbox(input);
    const category = classifyPermissionCategory(`${input.action} ${input.target || ''}`);

    if (sandbox.decision === 'block') {
      this.recordEvent(
        ownerKey,
        'sandbox',
        'critical',
        'blocked',
        `Blocked unsafe action: ${sandbox.reasons[0] || input.action.slice(0, 80)}`,
      );
      return {
        allowed: false,
        decision: 'block',
        category,
        riskLevel: 'critical',
        reasons: sandbox.reasons,
        preview: redactSecrets(input.action).slice(0, 220),
        sandbox,
      };
    }

    const needsConfirmMap: Record<PermissionCategory, boolean> = {
      read_only: !policy.autoAllowReadOnly,
      open_public_url: !policy.autoAllowPublicUrls,
      memory_write: policy.requireConfirmMemoryWrite,
      send_message: policy.requireConfirmMessage,
      make_call: policy.requireConfirmCall,
      spend_money: true,
      delete_file: policy.requireConfirmDelete,
      publish_content: policy.requireConfirmPublish,
      change_settings: true,
      sensitive_data: true,
      irreversible_action: true,
    };

    const requiresConfirm =
      sandbox.decision === 'require_confirmation' || needsConfirmMap[category];

    if (requiresConfirm) {
      this.recordEvent(
        ownerKey,
        'action',
        sandbox.riskLevel === 'high' ? 'warn' : 'info',
        'confirmation_required',
        `Requested approval for ${category.replace(/_/g, ' ')} action.`,
      );
      return {
        allowed: false,
        decision: 'require_confirmation',
        category,
        riskLevel: sandbox.riskLevel === 'low' ? 'medium' : sandbox.riskLevel,
        reasons:
          sandbox.reasons.length > 0 && sandbox.decision !== 'allow'
            ? sandbox.reasons
            : [`Action "${category.replace(/_/g, ' ')}" requires your explicit confirmation.`],
        preview: redactSecrets(input.action).slice(0, 220),
        sandbox,
      };
    }

    return {
      allowed: true,
      decision: 'allow',
      category,
      riskLevel: 'low',
      reasons: ['Authorized low-risk action passed safety validation.'],
      preview: redactSecrets(input.action).slice(0, 220),
      sandbox,
    };
  }
}
