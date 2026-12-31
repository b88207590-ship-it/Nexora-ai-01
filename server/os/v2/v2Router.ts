import express from 'express';
import type { PermanentBrainEngine } from '../../brain/brainEngine.ts';
import type {
  AdaptiveIntelligenceEngine,
  ContextOptimizationEngine,
  KnowledgeAcquisitionEngine,
  SourceIntelligenceEngine,
} from './knowledgeAndContext.ts';
import {
  verifyHmacWebhookSignature,
  type DecisionPolicyEngine,
  type DynamicCapabilityRegistry,
  type EventIntelligenceEngine,
  type EventSourceType,
} from './policyCapabilityEvents.ts';
import type {
  AiResourceGovernor,
  ContinuityRecoveryEngine,
  SelfDiagnosticEngine,
} from './governorDiagnosticsRecovery.ts';

export interface V2RouterDeps {
  adaptive: AdaptiveIntelligenceEngine;
  contextOpt: ContextOptimizationEngine;
  knowledge: KnowledgeAcquisitionEngine;
  sources: SourceIntelligenceEngine;
  policy: DecisionPolicyEngine;
  capabilities: DynamicCapabilityRegistry;
  events: EventIntelligenceEngine;
  governor: AiResourceGovernor;
  diagnostics: SelfDiagnosticEngine;
  recovery: ContinuityRecoveryEngine;
  brain: PermanentBrainEngine;
  resolveOwner: (req: express.Request, res: express.Response) => Promise<{ ownerKey: string }>;
  requireAdmin: express.RequestHandler;
  checkRateLimit: (req: express.Request, res: express.Response) => boolean;
}

const ALLOWED_EVENT_TYPES = new Set<EventSourceType>([
  'schedule',
  'database',
  'task_complete',
  'webhook',
  'file_upload',
  'notification',
]);

export function createV2Router(deps: V2RouterDeps): express.Router {
  const router = express.Router();

  // ---- 1. Adaptive Intelligence Engine ----
  router.get('/adaptive/profile', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({
      profile: deps.adaptive.getActiveProfile(ownerKey),
      historyCount: deps.adaptive.getProfileHistory(ownerKey).length,
      strategies: deps.adaptive.getStrategyStats(ownerKey),
    });
  });

  router.put('/adaptive/profile', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const profile = deps.adaptive.updateApprovedProfile(ownerKey, req.body || {});
    res.json({ profile });
  });

  router.post('/adaptive/feedback', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const rec = deps.adaptive.recordFeedback(ownerKey, {
      strategyKey: String(req.body?.strategyKey || 'general'),
      succeeded: Boolean(req.body?.succeeded),
      rating: typeof req.body?.rating === 'number' ? req.body.rating : undefined,
      feedbackNote: req.body?.feedbackNote ? String(req.body.feedbackNote) : undefined,
    });
    res.status(201).json({ record: rec, strategies: deps.adaptive.getStrategyStats(ownerKey) });
  });

  // ---- 2. Context Optimization Engine ----
  router.post('/context/optimize', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const result = deps.contextOpt.optimize({
      messages: messages.map((m: { role?: string; content?: unknown }) => ({
        role: m.role === 'assistant' || m.role === 'system' ? m.role : 'user',
        content: String(m.content || ''),
      })),
      query: String(req.body?.query || ''),
      projects: deps.brain.listProjects(ownerKey),
      maxTokenBudget: typeof req.body?.maxTokenBudget === 'number' ? req.body.maxTokenBudget : undefined,
    });
    res.json(result);
  });

  // ---- 3. Knowledge Acquisition Engine ----
  router.get('/knowledge', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({
      documents: deps.knowledge.listDocuments(ownerKey),
      outdatedCount: deps.knowledge.listOutdated(ownerKey).length,
    });
  });

  router.post('/knowledge/import', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const outcome = deps.knowledge.importAuthorizedDocument(ownerKey, {
      title: String(req.body?.title || ''),
      content: String(req.body?.content || ''),
      sourceLabel: String(req.body?.sourceLabel || 'User document'),
      sourceUrl: req.body?.sourceUrl ? String(req.body.sourceUrl) : null,
      freshnessDays: typeof req.body?.freshnessDays === 'number' ? req.body.freshnessDays : undefined,
    });
    if (outcome.status === 'blocked') {
      res.status(400).json(outcome);
      return;
    }
    res.status(outcome.status === 'duplicate' ? 200 : 201).json(outcome);
  });

  router.post('/knowledge/search', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const results = deps.knowledge.searchSemantic(
      ownerKey,
      String(req.body?.query || ''),
      Number(req.body?.limit || 5),
    );
    res.json({ results });
  });

  // ---- 4. Source Intelligence Engine ----
  router.post('/sources/evaluate', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    const sources = Array.isArray(req.body?.sources) ? req.body.sources : [];
    res.json(deps.sources.evaluateSources(sources));
  });

  // ---- 5. Decision Policy Engine ----
  router.get('/policy', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({
      active: deps.policy.getActivePolicy(ownerKey),
      history: deps.policy.getPolicyHistory(ownerKey),
      recentDecisions: deps.policy.listDecisions(ownerKey, 25),
    });
  });

  router.put('/policy', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const active = deps.policy.updatePolicy(ownerKey, req.body || {});
    res.json({ active });
  });

  router.post('/policy/evaluate', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const decision = deps.policy.evaluate(ownerKey, {
      action: String(req.body?.action || ''),
      target: req.body?.target ? String(req.body.target) : undefined,
      toolKnown: typeof req.body?.toolKnown === 'boolean' ? req.body.toolKnown : undefined,
    });
    res.json({ decision });
  });

  // ---- 6. Dynamic Capability Registry (white-labeled availability check) ----
  router.get('/capabilities', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    res.json({ capabilities: deps.capabilities.listAll() });
  });

  router.post('/capabilities/select', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    res.json({ selected: deps.capabilities.selectForTask(String(req.body?.goal || '')) });
  });

  router.post('/capabilities/validate', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    const result = deps.capabilities.validateInvocation(
      String(req.body?.capabilityId || ''),
      req.body?.args && typeof req.body.args === 'object' ? req.body.args : {},
    );
    res.status(result.ok ? 200 : 400).json(result);
  });

  // ---- 7. Event Intelligence Engine ----
  router.get('/events', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({ events: deps.events.listEvents(ownerKey, Number(req.query.limit || 30)) });
  });

  router.post('/events/emit', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const rawType = String(req.body?.type || 'notification') as EventSourceType;
    if (!ALLOWED_EVENT_TYPES.has(rawType)) {
      res.status(400).json({ error: 'Unsupported event type.' });
      return;
    }
    const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'idempotencyKey is required.' });
      return;
    }
    const event = await deps.events.emit({
      ownerKey,
      type: rawType,
      topic: String(req.body?.topic || 'general'),
      idempotencyKey,
      payload: req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {},
    });
    res.status(event.status === 'duplicate' ? 200 : 201).json({ event });
  });

  // Verified external webhook endpoint (requires server-side HMAC secret)
  router.post('/webhooks/:source', async (req, res) => {
    const secret = (process.env.NEXORA_EVENT_WEBHOOK_SECRET || '').trim();
    if (!secret) {
      res.status(503).json({ error: 'Webhook verification secret is not configured.' });
      return;
    }
    const sig = String(req.headers['x-nexora-signature'] || '');
    const rawBody = JSON.stringify(req.body || {});
    if (!verifyHmacWebhookSignature(rawBody, sig, secret)) {
      deps.diagnostics.recordIssue({
        severity: 'warn',
        component: 'integration',
        message: 'Rejected external webhook with invalid signature.',
      });
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }
    const idempotencyKey = String(req.headers['x-idempotency-key'] || req.body?.eventId || '').trim();
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Missing webhook event identifier.' });
      return;
    }
    const event = await deps.events.emit({
      ownerKey: 'system:webhook',
      type: 'webhook',
      topic: String(req.params.source || 'external').slice(0, 60),
      idempotencyKey,
      payload: req.body && typeof req.body === 'object' ? req.body : {},
    });
    res.status(event.status === 'duplicate' ? 200 : 202).json({ accepted: true, status: event.status });
  });

  // ---- 8. AI Resource Governor ----
  router.get('/governor/summary', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json(deps.governor.getSummary(ownerKey));
  });

  router.put('/governor/budget', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const budget = deps.governor.setBudget(ownerKey, req.body || {});
    res.json({ budget });
  });

  // ---- 9. Self-Diagnostic Engine (ADMIN ONLY — never exposed to normal users) ----
  router.get('/admin/diagnostics', deps.requireAdmin, (_req, res) => {
    res.json(deps.diagnostics.getAdminReport());
  });

  // ---- 10. Continuity & Recovery Engine ----
  router.get('/recovery/status', deps.requireAdmin, (_req, res) => {
    res.json(deps.recovery.getRecoveryStatus());
  });

  router.get('/recovery/snapshots', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({ snapshots: deps.recovery.listSnapshots(ownerKey) });
  });

  router.post('/recovery/snapshots', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const payload = {
      projects: deps.brain.listProjects(ownerKey),
      knowledgeCount: deps.brain.listKnowledge(ownerKey).length,
      adaptiveProfile: deps.adaptive.getActiveProfile(ownerKey),
      policy: deps.policy.getActivePolicy(ownerKey),
    };
    const snap = deps.recovery.createSnapshot(
      ownerKey,
      String(req.body?.label || 'manual_checkpoint'),
      payload,
    );
    res.status(201).json({
      snapshot: {
        id: snap.id,
        label: snap.label,
        version: snap.version,
        sha256: snap.sha256,
        sizeBytes: snap.sizeBytes,
        createdAt: snap.createdAt,
      },
    });
  });

  router.post('/recovery/snapshots/:id/verify', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const result = deps.recovery.verifyIntegrity(ownerKey, String(req.params.id || ''));
    res.status(result.ok ? 200 : 400).json(result);
  });

  router.post('/recovery/snapshots/:id/restore', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const result = deps.recovery.restoreSnapshot(ownerKey, String(req.params.id || ''));
    res.status(result.ok ? 200 : 400).json(result);
  });

  return router;
}
