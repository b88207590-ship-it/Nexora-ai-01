import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MultiBrainRouter } from '../ai/router.ts';
import { PermanentBrainEngine } from '../brain/brainEngine.ts';
import { NexoraLearningBrainStore } from '../learning/learningStore.ts';
import { NexoraSkyEngine } from '../sky/skyEngine.ts';
import { NexoraEvolutionEngine } from './evolutionEngine.ts';
import {
  redactSecrets,
  runStaticStagingCheck,
  safeTimingEqual,
  validateSourceUrl,
} from './evolutionSecurity.ts';

function makeTempEngine(fetchImpl?: ConstructorParameters<typeof NexoraEvolutionEngine>[0]['fetchSource']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-evolution-test-'));
  const router = new MultiBrainRouter();
  const brain = new PermanentBrainEngine(dir);
  const sky = new NexoraSkyEngine({ baseDir: dir });
  const learningBrain = new NexoraLearningBrainStore({ router, brain, sky, storageDir: dir });
  const engine = new NexoraEvolutionEngine({
    router,
    learningBrain,
    storageDir: dir,
    fetchSource: fetchImpl,
  });
  return { dir, engine, learningBrain };
}

test('SSRF guard blocks HTTP, localhost, private IPs, metadata IPs, and embedded credentials', () => {
  assert.equal(validateSourceUrl('http://example.com').ok, false);
  assert.equal(validateSourceUrl('https://localhost/admin').ok, false);
  assert.equal(validateSourceUrl('https://127.0.0.1/secret').ok, false);
  assert.equal(validateSourceUrl('https://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(validateSourceUrl('https://10.0.0.5/internal').ok, false);
  assert.equal(validateSourceUrl('https://192.168.1.1/').ok, false);
  assert.equal(validateSourceUrl('https://user:pass@example.com/').ok, false);
  assert.equal(validateSourceUrl('https://platform.openai.com/docs/changelog').ok, true);
});

test('Secret redaction strips Bearer tokens, API keys, JWTs, and password assignments', () => {
  const sample = 'Authorization: Bearer my-super-secret-token key=sk-1234567890abcdef AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz password=hunter2';
  const clean = redactSecrets(sample);
  assert.ok(!clean.includes('my-super-secret-token'));
  assert.ok(!clean.includes('sk-1234567890abcdef'));
  assert.ok(!clean.includes('AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz'));
  assert.ok(!clean.includes('hunter2'));
  assert.ok(clean.includes('[REDACTED'));
});

test('Constant-time cron secret comparison handles mismatches and empty values safely', () => {
  assert.equal(safeTimingEqual('abc123', 'abc123'), true);
  assert.equal(safeTimingEqual('abc123', 'abc124'), false);
  assert.equal(safeTimingEqual('', 'abc123'), false);
  assert.equal(safeTimingEqual('abc123', ''), false);
});

test('Static staging check blocks unsafe patterns without executing code', () => {
  const bad = runStaticStagingCheck('const x = eval("alert(1)"); DROP TABLE users;');
  assert.equal(bad.status, 'blocked_unsafe');
  assert.ok(bad.findings.length >= 2);

  const good = runStaticStagingCheck('Add strict input validation and bounded timeout retries before calling upstream APIs.');
  assert.equal(good.status, 'passed_static');
  assert.equal(good.findings.length, 0);
});

test('Job queue deduplicates, runs independently of frontend, hashes unchanged pages, and writes audit logs', async () => {
  let hits = 0;
  const { dir, engine } = makeTempEngine(async (url) => {
    hits += 1;
    return {
      ok: true,
      status: 200,
      contentType: 'text/html',
      finalUrl: url,
      body: '<html><head><title>OpenAI Changelog</title></head><body><p>New stable API update released for developers.</p></body></html>',
    };
  });
  try {
    const src = engine.listSources()[0];
    const q1 = engine.enqueueJob({
      jobType: 'source_research',
      domain: src.domain === 'security' ? 'coding' : src.domain,
      payload: { sourceId: src.id },
      dedupeKey: 'test-dedupe-1',
    });
    const q2 = engine.enqueueJob({
      jobType: 'source_research',
      domain: src.domain === 'security' ? 'coding' : src.domain,
      payload: { sourceId: src.id },
      dedupeKey: 'test-dedupe-1',
    });
    assert.equal(q1.duplicate, false);
    assert.equal(q2.duplicate, true);

    const run1 = await engine.runNextJob('scheduler');
    assert.equal(run1.ran, true);
    assert.equal(hits, 1);
    assert.equal(engine.listUpdates().length, 1);
    assert.equal(engine.listHistory().length, 1);
    assert.ok(engine.listAuditLogs().length >= 1);

    // Re-running with identical body detects unchanged hash
    engine.enqueueJob({
      jobType: 'source_research',
      domain: src.domain === 'security' ? 'coding' : src.domain,
      payload: { sourceId: src.id },
      dedupeKey: 'test-dedupe-2',
    });
    const run2 = await engine.runNextJob('scheduler');
    assert.equal(run2.ran, true);
    assert.equal(run2.history?.status, 'unchanged');
    assert.equal(engine.listUpdates().length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Failed jobs retry with backoff up to maxAttempts and bug reports deduplicate + redact secrets', async () => {
  const { dir, engine } = makeTempEngine(async () => ({
    ok: false,
    status: 503,
    contentType: 'text/plain',
    finalUrl: 'https://example.com',
    body: '',
    error: 'Upstream unavailable',
  }));
  try {
    const src = engine.listSources()[0];
    engine.enqueueJob({
      jobType: 'source_research',
      domain: src.domain === 'security' ? 'coding' : src.domain,
      payload: { sourceId: src.id },
      dedupeKey: 'retry-test',
      maxAttempts: 2,
    });
    const first = await engine.runNextJob('owner');
    assert.equal(first.ran, false);
    assert.equal(first.job?.status, 'queued');
    assert.equal(first.job?.attemptCount, 1);

    const bug1 = engine.reportBackendError({
      source: 'express',
      routeOrModule: 'POST /api/chat',
      message: 'TypeError failed with Bearer secret-token-xyz-123',
      stack: 'at handler (server.ts:100)',
    });
    const bug2 = engine.reportBackendError({
      source: 'express',
      routeOrModule: 'POST /api/chat',
      message: 'TypeError failed with Bearer secret-token-xyz-123',
      stack: 'at handler (server.ts:100)',
    });
    assert.ok(bug1 && bug2);
    assert.equal(bug1.id, bug2.id);
    assert.equal(bug2.occurrenceCount, 2);
    assert.ok(!bug2.title.includes('secret-token-xyz-123'));
    assert.equal(bug2.stagingTestStatus, 'passed_static');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
