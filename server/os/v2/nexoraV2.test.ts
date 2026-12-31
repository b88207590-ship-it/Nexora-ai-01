import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PermanentBrainEngine } from '../../brain/brainEngine.ts';
import { SecurityGuardian } from '../securityGuardian.ts';
import {
  AdaptiveIntelligenceEngine,
  ContextOptimizationEngine,
  KnowledgeAcquisitionEngine,
  SourceIntelligenceEngine,
} from './knowledgeAndContext.ts';
import {
  DecisionPolicyEngine,
  DynamicCapabilityRegistry,
  EventIntelligenceEngine,
  verifyHmacWebhookSignature,
} from './policyCapabilityEvents.ts';
import {
  AiResourceGovernor,
  ContinuityRecoveryEngine,
  SelfDiagnosticEngine,
} from './governorDiagnosticsRecovery.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-v2-test-'));
}

describe('NEXORA Backend Intelligence Expansion V2 (All 10 Systems)', () => {
  it('1. Adaptive Intelligence Engine versions approved preferences and scores strategy feedback', () => {
    const dir = tempDir();
    try {
      const adaptive = new AdaptiveIntelligenceEngine(dir);
      const v2 = adaptive.updateApprovedProfile('u1', {
        responseFormat: 'concise',
        preferredLanguage: 'te',
        approvedPreferences: ['Bullet points first'],
      });
      assert.equal(v2.version, 2);
      assert.equal(adaptive.getActiveProfile('u2').version, 1); // strict user isolation

      adaptive.recordFeedback('u1', { strategyKey: 'research_brief', succeeded: true, rating: 5 });
      adaptive.recordFeedback('u1', { strategyKey: 'research_brief', succeeded: true, rating: 4 });
      const stats = adaptive.getStrategyStats('u1');
      assert.equal(stats[0].recommendation, 'prefer');
      assert.match(adaptive.buildPromptAdaptationHint('u1'), /concise/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('2. Context Optimization Engine compresses long history while preserving decisions and projects', () => {
    const dir = tempDir();
    try {
      const brain = new PermanentBrainEngine(dir);
      brain.saveProject('u1', {
        title: 'AI Voice Launch',
        summary: 'Prepare Telugu voice rollout',
        nextSteps: ['Finalize mic tests'],
      });
      const opt = new ContextOptimizationEngine();
      const messages = Array.from({ length: 14 }, (_, i) => ({
        role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content:
          i === 1
            ? 'We decided to always keep the Telugu voice experience simple and fast.'
            : `Long discussion message ${i} covering architecture notes and routine progress updates. `.repeat(4),
      }));
      const res = opt.optimize({
        messages,
        query: 'Telugu voice rollout',
        projects: brain.listProjects('u1'),
        maxTokenBudget: 900,
      });
      assert.ok(res.tokensSaved > 0);
      assert.ok(res.preservedDecisions.some((d) => d.includes('decided')));
      assert.equal(res.relevantProjects[0]?.title, 'AI Voice Launch');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('3. Knowledge Acquisition Engine deduplicates imports, blocks unsafe URLs, and searches semantically', () => {
    const dir = tempDir();
    try {
      const kb = new KnowledgeAcquisitionEngine(dir);
      const first = kb.importAuthorizedDocument('u1', {
        title: 'Release Checklist',
        content: 'Verify database row level security before production deployment. Run automated tests.',
        sourceLabel: 'Internal docs',
        sourceUrl: 'https://docs.example.org/release',
      });
      assert.equal(first.status, 'imported');

      const dup = kb.importAuthorizedDocument('u1', {
        title: 'Duplicate Checklist',
        content: 'Verify database row level security before production deployment. Run automated tests.',
        sourceLabel: 'Internal docs',
      });
      assert.equal(dup.status, 'duplicate');

      const blocked = kb.importAuthorizedDocument('u1', {
        title: 'Bad URL Doc',
        content: 'Internal metadata notes',
        sourceLabel: 'Bad',
        sourceUrl: 'http://127.0.0.1:8080/admin',
      });
      assert.equal(blocked.status, 'blocked');

      const hits = kb.searchSemantic('u1', 'database row security');
      assert.equal(hits.length, 1);
      assert.equal(kb.searchSemantic('u2', 'database row security').length, 0); // user isolation
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('4. Source Intelligence Engine scores reliability, freshness, and detects conflicting claims', () => {
    const engine = new SourceIntelligenceEngine();
    const report = engine.evaluateSources([
      {
        title: 'Official Notice',
        url: 'https://agency.gov/update',
        claim: 'Project launch schedule is delayed until January.',
        retrievedAt: new Date().toISOString(),
      },
      {
        title: 'Blog Post',
        url: 'http://random-blog.example/post',
        claim: 'Project launch schedule opens this week.',
        retrievedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        title: 'Guess',
        claim: 'Demand might triple.',
      },
    ]);
    assert.ok(report.sources[0].reliabilityScore > report.sources[1].reliabilityScore);
    assert.equal(report.sources[0].freshness, 'fresh');
    assert.equal(report.sources[1].freshness, 'stale');
    assert.equal(report.assumptionCount, 1);
    assert.equal(report.conflictsDetected.length, 1);
  });

  it('5-7. Decision Policy, Dynamic Capability Registry & Event Intelligence work securely together', async () => {
    const dir = tempDir();
    try {
      const security = new SecurityGuardian(dir);
      const policy = new DecisionPolicyEngine(security, dir);
      const v2 = policy.updatePolicy('u1', { maxAutoRisk: 'low', reason: 'Strict review' });
      assert.equal(v2.version, 2);

      const unknownBlocked = policy.evaluate('u1', { action: 'run mystery plugin', toolKnown: false });
      assert.equal(unknownBlocked.decision, 'block');

      const paymentGate = policy.evaluate('u1', { action: 'Pay ₹2000 now', toolKnown: true });
      assert.equal(paymentGate.decision, 'require_confirmation');

      const registry = new DynamicCapabilityRegistry();
      assert.equal(registry.validateInvocation('nonexistent_tool', {}).ok, false);
      assert.equal(registry.validateInvocation('web_search', { query: 'AI news' }).ok, true);
      assert.equal(registry.validateInvocation('web_search', { query: '' }).ok, false);

      // Untrusted runtime plugin must be refused
      registry.registerPlugin({
        id: 'third_party_untrusted',
        name: 'Untrusted',
        description: 'Test',
        category: 'external',
        permissionScope: 'external_action',
        trusted: false,
        available: true,
        requiredFields: [],
        keywords: ['untrusted'],
      });
      assert.equal(registry.validateInvocation('third_party_untrusted', {}).ok, false);

      const events = new EventIntelligenceEngine(dir);
      let processedCount = 0;
      events.subscribe('task_complete', async () => {
        processedCount += 1;
        if (processedCount === 1) throw new Error('transient hiccup');
      });

      const first = await events.emit({
        ownerKey: 'u1',
        type: 'task_complete',
        topic: 'report_ready',
        idempotencyKey: 'evt-1',
        maxRetries: 2,
      });
      assert.equal(first.status, 'processed');
      assert.equal(first.attempts, 2);

      const duplicate = await events.emit({
        ownerKey: 'u1',
        type: 'task_complete',
        topic: 'report_ready',
        idempotencyKey: 'evt-1',
      });
      assert.equal(duplicate.status, 'duplicate');

      const secret = 'test-webhook-secret';
      const body = JSON.stringify({ eventId: 'w1' });
      const validSig = crypto.createHmac('sha256', secret).update(body).digest('hex');
      assert.equal(verifyHmacWebhookSignature(body, `sha256=${validSig}`, secret), true);
      assert.equal(verifyHmacWebhookSignature(body, 'sha256=deadbeef', secret), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('8-10. Resource Governor caps spending, Self-Diagnostics retries safely, and Continuity verifies/restores backups', async () => {
    const dir = tempDir();
    try {
      const gov = new AiResourceGovernor(dir);
      gov.setBudget('u1', { dailyTokenLimit: 1000, dailyRequestLimit: 5, dailyBudgetUsd: 0.05 });
      gov.recordUsage('u1', {
        providerClass: 'primary',
        modelTier: 'economical',
        tokensIn: 600,
        tokensOut: 300,
        latencyMs: 240,
        estimatedCostUsd: 0.02,
        pricingVerified: false,
      });
      assert.equal(gov.checkAllowance('u1', 500).allowed, false);
      assert.equal(gov.selectRecommendedTier('complex', 'u1').tier, 'economical');
      assert.equal(gov.getSummary('u1').unverifiedPricingCount, 1);

      const diag = new SelfDiagnosticEngine(dir);
      let tries = 0;
      const value = await diag.withRetry('ai_router', async () => {
        tries += 1;
        if (tries === 1) throw new Error('timeout with Bearer sk-ant-secret123456789');
        return 'ok';
      }, 2);
      assert.equal(value, 'ok');
      const report = diag.getAdminReport();
      assert.equal(report.autoCodeModification, false);
      assert.equal(/sk-ant-secret/.test(JSON.stringify(report)), false);

      const recovery = new ContinuityRecoveryEngine(dir);
      const snap = recovery.createSnapshot('u1', 'pre_upgrade', { project: 'NEXORA', step: 3 });
      assert.equal(recovery.verifyIntegrity('u1', snap.id).ok, true);
      assert.equal(recovery.verifyIntegrity('u2', snap.id).ok, false); // owner isolation
      const restored = recovery.restoreSnapshot('u1', snap.id);
      assert.equal(restored.ok, true);
      assert.deepEqual(restored.payload, { project: 'NEXORA', step: 3 });
      assert.ok(recovery.listWorkspaceMigrations().length >= 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
