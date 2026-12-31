import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runStaticStagingCheck } from '../evolution/evolutionSecurity.ts';
import type { RestrictedScope } from './selfDevTypes.ts';

export function safeSlug(raw: string, maxLen = 40): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9\-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || 'feature';
}

export function resolveSafeStagingDir(baseDir: string, versionTag: string): string {
  const root = path.resolve(baseDir, 'staging');
  const safeName = safeSlug(versionTag, 64);
  const resolved = path.resolve(root, safeName);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error('Blocked unsafe staging path traversal.');
  }
  return resolved;
}

export function computeCanonicalBundleDigest(files: Record<string, string>): string {
  const keys = Object.keys(files).sort();
  const hash = crypto.createHash('sha256');
  for (const key of keys) {
    hash.update(`${key}\n${files[key]}\n---\n`);
  }
  return hash.digest('hex');
}

export function verifyStagedBundleDigest(stagingDir: string, expectedSha256: string): {
  ok: boolean;
  actualSha256: string;
  reason?: string;
} {
  if (!fs.existsSync(stagingDir)) {
    return { ok: false, actualSha256: '', reason: 'Staging release candidate directory not found.' };
  }
  const manifestPath = path.resolve(stagingDir, 'manifest.sha256.json');
  if (!manifestPath.startsWith(path.resolve(stagingDir) + path.sep) || !fs.existsSync(manifestPath)) {
    return { ok: false, actualSha256: '', reason: 'Missing staging manifest.sha256.json.' };
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      files?: string[];
    };
    const fileList = Array.isArray(manifest.files) ? manifest.files : [];
    const contents: Record<string, string> = {};
    for (const rel of fileList) {
      const target = path.resolve(stagingDir, rel);
      if (!target.startsWith(path.resolve(stagingDir) + path.sep)) {
        return { ok: false, actualSha256: '', reason: `Unsafe manifest file entry: ${rel}` };
      }
      if (!fs.existsSync(target)) {
        return { ok: false, actualSha256: '', reason: `Missing staged artifact file: ${rel}` };
      }
      contents[rel] = fs.readFileSync(target, 'utf8');
    }
    const actualSha256 = computeCanonicalBundleDigest(contents);
    if (actualSha256 !== expectedSha256) {
      return {
        ok: false,
        actualSha256,
        reason: 'Artifact SHA-256 digest does NOT match the owner-approved version. Deployment blocked.',
      };
    }
    return { ok: true, actualSha256 };
  } catch (err) {
    return {
      ok: false,
      actualSha256: '',
      reason: err instanceof Error ? err.message : 'Unable to verify staging manifest.',
    };
  }
}

export function scanBundleSafety(files: Record<string, string>): {
  status: 'passed_static' | 'blocked_unsafe';
  findings: string[];
} {
  const findings: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const res = runStaticStagingCheck(content);
    if (res.status === 'blocked_unsafe') {
      for (const f of res.findings) {
        findings.push(`${name}: ${f}`);
      }
    }
  }
  return {
    status: findings.length > 0 ? 'blocked_unsafe' : 'passed_static',
    findings,
  };
}

export function detectRestrictedScopes(text: string): RestrictedScope[] {
  const lower = (text || '').toLowerCase();
  const scopes = new Set<RestrictedScope>(['production_code']);
  if (/\b(table|column|migration|sql|schema|database|postgres|rls)\b/.test(lower)) {
    scopes.add('database_schema');
  }
  if (/\b(auth|oauth|policy|permission|role|jwt|rls|security)\b/.test(lower)) {
    scopes.add('security_policy');
  }
  if (/\b(admin|owner\s+permission|privilege)\b/.test(lower)) {
    scopes.add('owner_permissions');
  }
  if (/\b(paid|billing|subscription|pricing|usd|cost\s*\$[1-9]|enterprise\s+plan)\b/.test(lower)) {
    scopes.add('paid_api_subscription');
  }
  if (/\b(play\s*store|apk|aab|google\s+play)\b/.test(lower)) {
    scopes.add('play_store_release');
  }
  if (/\b(public\s+release|deploy\s+production|publish)\b/.test(lower)) {
    scopes.add('public_release');
  }
  return [...scopes];
}

export function signWebhookPayload(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}
