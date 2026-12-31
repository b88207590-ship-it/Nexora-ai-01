import crypto from 'node:crypto';
import net from 'node:net';
import { evaluateSandboxSafety } from '../learning/learningStore.ts';

const SECRET_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  { regex: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: 'Bearer [REDACTED]' },
  { regex: /\bsk-[A-Za-z0-9_\-]{12,}\b/g, replacement: '[REDACTED_KEY]' },
  { regex: /\bAIza[A-Za-z0-9_\-]{20,}\b/g, replacement: '[REDACTED_GEMINI_KEY]' },
  { regex: /\bsb_(?:secret|publishable)_[A-Za-z0-9_\-]{10,}\b/g, replacement: '[REDACTED_SB_KEY]' },
  { regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_GH_TOKEN]' },
  { regex: /\beyJ[A-Za-z0-9_\-]{15,}\.[A-Za-z0-9_\-]{15,}\.[A-Za-z0-9_\-]{10,}\b/g, replacement: '[REDACTED_JWT]' },
  {
    regex: /((?:api[_-]?key|secret|token|password|authorization|service[_-]?role)\s*[:=]\s*["']?)[^\s"',&;]{6,}/gi,
    replacement: '$1[REDACTED]',
  },
];

export function redactSecrets(raw: unknown, maxLen = 4000): string {
  if (typeof raw !== 'string') return '';
  let out = raw;
  for (const rule of SECRET_PATTERNS) {
    out = out.replace(rule.regex, rule.replacement);
  }
  return out.trim().slice(0, maxLen);
}

export function safeTimingEqual(provided: string, expected: string): boolean {
  const a = (provided || '').trim();
  const b = (expected || '').trim();
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // cloud metadata & link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe80:')) return true; // link-local
    if (lower.startsWith('::ffff:')) {
      const v4 = lower.slice('::ffff:'.length);
      return isPrivateOrReservedIp(v4);
    }
    return false;
  }
  return false;
}

export function validateSourceUrl(rawUrl: string): {
  ok: boolean;
  normalizedUrl?: string;
  reason?: string;
} {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Malformed URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only HTTPS public URLs are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded credentials in URLs are blocked.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, reason: 'Non-standard ports are blocked.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return { ok: false, reason: 'Internal or loopback hostnames are blocked.' };
  }
  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    return { ok: false, reason: 'Private or reserved IP addresses are blocked.' };
  }

  return { ok: true, normalizedUrl: parsed.toString() };
}

export function stripHtmlToText(html: string, maxChars = 4000): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

export function extractHtmlTitle(raw: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  if (!match) return null;
  const cleaned = stripHtmlToText(match[1], 180);
  return cleaned || null;
}

const EXTRA_UNSAFE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(dangerouslySetInnerHTML|innerHTML\s*=|document\.write)\b/i, reason: 'Potential DOM XSS sink detected.' },
  { pattern: /\b(process\.env\.[A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD))\b/i, reason: 'Direct secret env reference detected.' },
  { pattern: /169\.254\.169\.254|metadata\.google\.internal/i, reason: 'Cloud metadata SSRF target detected.' },
];

export function runStaticStagingCheck(candidateText: string): {
  status: 'passed_static' | 'blocked_unsafe';
  summary: string;
  findings: string[];
} {
  const base = evaluateSandboxSafety(candidateText);
  const findings = [...base.findings];
  for (const rule of EXTRA_UNSAFE_PATTERNS) {
    if (rule.pattern.test(candidateText)) {
      findings.push(rule.reason);
    }
  }
  if (findings.length > 0) {
    return {
      status: 'blocked_unsafe',
      summary: `Static staging check blocked candidate (${findings.length} issue(s)): ${findings.join(' ')}`,
      findings,
    };
  }
  return {
    status: 'passed_static',
    summary: 'Isolated static safety scan passed (no untrusted code was executed). Requires explicit owner approval before any production change.',
    findings: [],
  };
}
