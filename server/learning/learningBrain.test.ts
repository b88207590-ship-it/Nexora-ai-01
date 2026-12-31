import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MultiBrainRouter } from '../ai/router.ts';
import { PermanentBrainEngine } from '../brain/brainEngine.ts';
import { NexoraSkyEngine } from '../sky/skyEngine.ts';
import { detectAdaptiveTone } from './adaptivePersonality.ts';
import { evaluateSandboxSafety, NexoraLearningBrainStore } from './learningStore.ts';

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-learning-test-'));
  const router = new MultiBrainRouter();
  const brain = new PermanentBrainEngine(dir);
  const sky = new NexoraSkyEngine({ baseDir: dir });
  const store = new NexoraLearningBrainStore({
    router,
    brain,
    sky,
    storageDir: dir,
  });
  return { dir, store };
}

test('Self-knowledge registry honestly marks removed features and diagnoses Sky', () => {
  const { dir, store } = makeTempStore();
  try {
    const features = store.getFeatureRegistry('owner-1');
    const dots = features.find((f) => f.featureKey === 'dots');
    const space = features.find((f) => f.featureKey === 'project_space');
    assert.equal(dots?.implementationStatus, 'removed');
    assert.equal(dots?.backendAvailable, false);
    assert.equal(space?.implementationStatus, 'removed');

    const skyDiag = store.diagnoseSky('owner-1');
    assert.equal(skyDiag.windowsAgentConnected, false);
    assert.match(skyDiag.rootCause + ' ' + skyDiag.failingItems.join(' '), /Windows/i);

    const promptBlock = store.buildSelfKnowledgePromptBlock('Why is NEXORA Sky not working?', 'owner-1');
    assert.ok(promptBlock && promptBlock.includes('AUTHORITATIVE NEXORA SELF-KNOWLEDGE'));
    assert.ok(promptBlock.includes('LIVE NEXORA SKY DIAGNOSTIC'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Knowledge dedup prevents duplicates and separates external research from personal memory', () => {
  const { dir, store } = makeTempStore();
  try {
    const first = store.saveKnowledgeEntry({
      title: 'TypeScript discriminated unions',
      content: 'Discriminated unions narrow types safely using a shared literal discriminant field.',
      category: 'Programming',
      knowledgeKind: 'personal_memory', // must be downgraded away from personal_memory
      verificationStatus: 'verified',
      confidenceScore: 0.85,
    });
    assert.equal(first.duplicate, false);
    assert.equal(first.entry.knowledgeKind, 'general_knowledge');

    const second = store.saveKnowledgeEntry({
      title: 'TypeScript discriminated unions',
      content: 'Discriminated unions narrow types safely using a shared literal discriminant field.',
      category: 'Programming',
    });
    assert.equal(second.duplicate, true);
    assert.equal(store.listKnowledge().length, 1);

    const block = store.buildVerifiedKnowledgePromptBlock('How do TypeScript discriminated unions narrow types?');
    assert.ok(block && block.includes('VERIFIED GENERAL & TECHNICAL KNOWLEDGE'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Sandbox blocks dangerous code patterns and proposals enforce approval + rollback history', () => {
  const { dir, store } = makeTempStore();
  try {
    const unsafe = evaluateSandboxSafety('DROP TABLE auth.users; eval("bad")');
    assert.equal(unsafe.passed, false);
    assert.ok(unsafe.findings.length >= 2);

    const blockedExp = store.runSandboxExperiment({
      title: 'Unsafe test',
      experimentType: 'code_check',
      candidateContent: 'const x = new Function("return 1")',
    });
    assert.equal(blockedExp.status, 'blocked');

    const goodExp = store.runSandboxExperiment({
      title: 'Clear prompt structure',
      experimentType: 'prompt',
      candidateContent: '1. Answer directly.\n2. Verify facts before stating them.\n3. Include one clear example.',
    });
    assert.equal(goodExp.status, 'passed');

    const created = store.analyzeAndGenerateProposals('owner-1');
    assert.ok(created.length >= 1);
    const prop = created[0];
    assert.equal(prop.status, 'pending');

    const approved = store.decideProposal(prop.id, 'approve', 'Looks good');
    assert.equal(approved?.status, 'approved');

    const rolled = store.decideProposal(prop.id, 'rollback', 'Reverting after review');
    assert.equal(rolled?.status, 'rolled_back');
    assert.ok(store.getRollbacks().length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Adaptive tone detection handles modes cautiously and respects explicit override', () => {
  const sad = detectAdaptiveTone('Feeling really stressed and overwhelmed today');
  assert.equal(sad.mode, 'supportive');
  assert.equal(sad.overriddenByUser, false);

  const tech = detectAdaptiveTone('Help me debug this TypeScript SQL endpoint error');
  assert.equal(tech.mode, 'technical');

  const forced = detectAdaptiveTone('Help me debug this error', 'calm');
  assert.equal(forced.mode, 'calm');
  assert.equal(forced.overriddenByUser, true);
});
