import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MultiBrainRouter } from '../ai/router.ts';
import { PermanentBrainEngine } from '../brain/brainEngine.ts';
import { NexoraEvolutionEngine } from '../evolution/evolutionEngine.ts';
import { NexoraLearningBrainStore } from '../learning/learningStore.ts';
import { NexoraSkyEngine } from '../sky/skyEngine.ts';
import { NexoraSelfDevEngine } from './selfDevEngine.ts';
import {
  computeCanonicalBundleDigest,
  detectRestrictedScopes,
  resolveSafeStagingDir,
  verifyStagedBundleDigest,
} from './selfDevSecurity.ts';

function makeTempSelfDev() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-selfdev-test-'));
  const router = new MultiBrainRouter();
  const brain = new PermanentBrainEngine(dir);
  const sky = new NexoraSkyEngine({ baseDir: dir });
  const learningBrain = new NexoraLearningBrainStore({ router, brain, sky, storageDir: dir });
  const evolution = new NexoraEvolutionEngine({ router, learningBrain, storageDir: dir });
  const selfDev = new NexoraSelfDevEngine({
    router,
    evolution,
    storageDir: dir,
    projectRoot: dir,
    runShellCheck: async (kind) => ({ ok: true, output: `${kind} ok`, durationMs: 5 }),
  });
  return { dir, selfDev };
}

test('Staging path resolver blocks traversal and canonical digest detects tampering', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-stage-sec-'));
  try {
    const safe = resolveSafeStagingDir(dir, '../../etc/passwd');
    assert.ok(safe.startsWith(path.resolve(dir, 'staging') + path.sep));

    const files = { 'a.ts': 'export const a = 1;', 'b.ts': 'export const b = 2;' };
    const digest = computeCanonicalBundleDigest(files);
    fs.mkdirSync(safe, { recursive: true });
    fs.writeFileSync(path.join(safe, 'a.ts'), files['a.ts'], 'utf8');
    fs.writeFileSync(path.join(safe, 'b.ts'), files['b.ts'], 'utf8');
    fs.writeFileSync(path.join(safe, 'manifest.sha256.json'), JSON.stringify({ files: ['a.ts', 'b.ts'] }), 'utf8');

    assert.equal(verifyStagedBundleDigest(safe, digest).ok, true);

    // Tamper 1 byte -> must fail verification!
    fs.writeFileSync(path.join(safe, 'a.ts'), 'export const a = 9;', 'utf8');
    assert.equal(verifyStagedBundleDigest(safe, digest).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Restricted scope detection flags database, auth, billing, and Play Store changes', () => {
  const scopes = detectRestrictedScopes('Add SQL migration table with JWT auth policy, paid subscription billing, and Google Play Store APK release');
  assert.ok(scopes.includes('database_schema'));
  assert.ok(scopes.includes('security_policy'));
  assert.ok(scopes.includes('paid_api_subscription'));
  assert.ok(scopes.includes('play_store_release'));
});

test('Full self-development lifecycle: discover -> analyze -> stage -> build -> approve -> verify digest -> tamper block -> rollback', async () => {
  const { dir, selfDev } = makeTempSelfDev();
  try {
    // 1. Register discovery (HTTPS only; rejects HTTP)
    assert.throws(() =>
      selfDev.registerOwnerDiscovery({
        providerName: 'Test',
        title: 'Bad URL',
        summary: 'Must reject http',
        sourceUrl: 'http://insecure.example.com',
      }),
    );

    const disc = selfDev.registerOwnerDiscovery({
      providerName: 'OpenAI',
      title: 'Structured JSON outputs update',
      summary: 'Improved strict schema compliance for tool calling.',
      sourceUrl: 'https://platform.openai.com/docs/changelog',
    });
    assert.equal(disc.duplicate, false);

    // 2. Analyze into deduplicated proposal
    const analyzed = await selfDev.analyzeDiscovery(disc.discovery.id, 'owner@example.com');
    assert.equal(analyzed.duplicate, false);
    const dup = await selfDev.analyzeDiscovery(disc.discovery.id, 'owner@example.com');
    assert.equal(dup.duplicate, true);

    // 3. Develop in isolated staging workspace (never touches production source!)
    const dev = await selfDev.developProposalInStaging(analyzed.proposal.id, 'owner@example.com', { runRealWebBuild: true });
    assert.equal(dev.version.securityScanStatus, 'passed_static');
    assert.equal(dev.build.status, 'passed');
    assert.equal(dev.approval.status, 'pending');
    assert.equal(dev.approval.unread, true);

    // 4. Cannot deploy before owner approval
    await assert.rejects(() => selfDev.deployApprovedRelease(dev.approval.id, 'owner@example.com'));

    // 5. Approve & deploy verified staging candidate (honestly verified_ready with no CD webhook)
    const approved = selfDev.decideApproval(dev.approval.id, 'approve', 'owner@example.com', 'Looks safe');
    assert.equal(approved.status, 'approved');
    const deployed = await selfDev.deployApprovedRelease(dev.approval.id, 'owner@example.com');
    assert.equal(deployed.status, 'verified_ready');

    // 6. Rollback records backup SHA-256
    const rolled = selfDev.rollbackDeployment(deployed.id, 'Testing rollback', 'owner@example.com');
    assert.equal(rolled.status, 'completed');
    assert.equal(rolled.backupSha256, deployed.backupSha256);

    // 7. Honest Android readiness check reports blocked when SDK/Capacitor missing
    const androidBuild = await selfDev.runBuildVerification({ target: 'android_check' });
    assert.equal(androidBuild.status, 'blocked');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
