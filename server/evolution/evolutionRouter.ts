import express from 'express';
import { requireAdmin } from '../ai/adminAuth.ts';
import type { NexoraLearningBrainStore } from '../learning/learningStore.ts';
import type { NexoraEvolutionEngine } from './evolutionEngine.ts';
import { safeTimingEqual } from './evolutionSecurity.ts';
import {
  EVOLUTION_DOMAINS,
  EVOLUTION_SOURCE_DOMAINS,
  type BugReportStatus,
  type EvolutionDomain,
  type EvolutionJobType,
  type EvolutionSourceDomain,
  type EvolutionSourceRecord,
} from './evolutionTypes.ts';

export interface EvolutionRouterDeps {
  engine: NexoraEvolutionEngine;
  learningBrain: NexoraLearningBrainStore;
  checkRateLimit: (req: express.Request, res: express.Response) => boolean;
}

function getAdminEmailFromReq(req: express.Request): string | null {
  const user = (req as express.Request & { adminUser?: { email?: string } }).adminUser;
  return user?.email || null;
}

export function createEvolutionRouter(deps: EvolutionRouterDeps): express.Router {
  const router = express.Router();

  // Read-only display status (no mutations, no secrets, safe for frontend display)
  router.get('/status', async (_req, res) => {
    await deps.engine.probeSupabaseTables(false);
    res.json(deps.engine.getPublicStatus());
  });

  // External Cron / Supabase Edge Function trigger (strict constant-time secret auth)
  router.post('/cron/tick', async (req, res) => {
    const expected = (process.env.EVOLUTION_CRON_SECRET || '').trim();
    if (!expected) {
      res.status(401).json({ error: 'EVOLUTION_CRON_SECRET is not configured on the server.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match || !safeTimingEqual(match[1], expected)) {
      deps.engine.appendAudit({
        actor: 'edge_worker',
        action: 'cron_tick_denied',
        resourceType: 'nexora_background_jobs',
        outcome: 'denied',
        detail: 'Invalid or missing cron bearer token.',
      });
      res.status(401).json({ error: 'Unauthorized cron tick request.' });
      return;
    }
    await deps.engine.probeSupabaseTables(false);
    const result = await deps.engine.tick('edge_worker');
    res.json(result);
  });

  // ---- STRICTLY OWNER-ONLY CONTROL CENTER ENDPOINTS ----

  router.get('/owner/overview', requireAdmin, async (_req, res) => {
    await deps.engine.probeSupabaseTables(true);
    res.json({
      ...deps.engine.getPublicStatus(),
      config: deps.engine.getConfig(),
      proposals: deps.learningBrain.getProposals(),
      rollbacks: deps.learningBrain.getRollbacks(),
    });
  });

  router.put('/owner/config', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      learningEnabled?: boolean;
      schedulerEnabled?: boolean;
      bugMonitoringEnabled?: boolean;
      radarEnabled?: boolean;
      dailyJobLimit?: number;
      intervalMinutes?: number;
    };
    const config = deps.engine.updateConfig(body, getAdminEmailFromReq(req));
    res.json({ config });
  });

  router.get('/owner/jobs', requireAdmin, (_req, res) => {
    res.json({ jobs: deps.engine.listJobs() });
  });

  router.post('/owner/jobs/enqueue', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      jobType?: EvolutionJobType;
      domain?: EvolutionDomain;
      sourceId?: string;
      priority?: number;
    };
    const validJobTypes: EvolutionJobType[] = [
      'source_research',
      'ai_radar',
      'coding_intelligence',
      'creative_intelligence',
      'communication_intelligence',
      'bug_scan',
      'self_improvement',
    ];
    const jobType = body.jobType && validJobTypes.includes(body.jobType) ? body.jobType : 'ai_radar';
    const domain =
      body.domain && EVOLUTION_DOMAINS.includes(body.domain) ? body.domain : 'tech_radar';
    const payload = typeof body.sourceId === 'string' && body.sourceId.trim()
      ? { sourceId: body.sourceId.trim() }
      : {};
    const result = deps.engine.enqueueJob({
      jobType,
      domain,
      payload,
      priority: body.priority,
      dedupeKey: `owner:${jobType}:${domain}:${body.sourceId || 'auto'}:${Date.now()}`,
      createdBy: getAdminEmailFromReq(req) || 'owner',
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  router.post('/owner/jobs/run-next', requireAdmin, async (_req, res) => {
    if (!deps.checkRateLimit(_req, res)) return;
    const result = await deps.engine.runNextJob('owner');
    res.json(result);
  });

  router.get('/owner/updates', requireAdmin, (_req, res) => {
    res.json({ updates: deps.engine.listUpdates() });
  });

  router.get('/owner/bugs', requireAdmin, (_req, res) => {
    res.json({ bugs: deps.engine.listBugs() });
  });

  router.post('/owner/bugs/scan', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const result = deps.engine.runBugScanAndProposals();
    deps.engine.appendAudit({
      actor: 'owner',
      actorEmail: getAdminEmailFromReq(req),
      action: 'manual_bug_scan',
      resourceType: 'nexora_bug_reports',
      outcome: 'ok',
      detail: result.summary,
    });
    res.json({ ...result, bugs: deps.engine.listBugs() });
  });

  router.post('/owner/bugs/:id/status', requireAdmin, (req, res) => {
    const body = (req.body || {}) as { status?: BugReportStatus };
    const allowed: BugReportStatus[] = ['open', 'acknowledged', 'proposal_created', 'resolved', 'ignored'];
    if (!body.status || !allowed.includes(body.status)) {
      res.status(400).json({ error: 'Invalid bug status.' });
      return;
    }
    const updated = deps.engine.updateBugStatus(String(req.params.id || ''), body.status, getAdminEmailFromReq(req));
    if (!updated) {
      res.status(404).json({ error: 'Bug report not found.' });
      return;
    }
    res.json({ bug: updated });
  });

  router.get('/owner/sources', requireAdmin, (_req, res) => {
    res.json({ sources: deps.engine.listSources() });
  });

  router.post('/owner/sources', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      name?: string;
      domain?: EvolutionSourceDomain;
      url?: string;
      sourceType?: EvolutionSourceRecord['sourceType'];
      scheduleHours?: number;
      enabled?: boolean;
    };
    const domain =
      body.domain && EVOLUTION_SOURCE_DOMAINS.includes(body.domain) ? body.domain : 'tech_radar';
    try {
      const source = deps.engine.addSource(
        {
          name: String(body.name || ''),
          domain,
          url: String(body.url || ''),
          sourceType: body.sourceType,
          scheduleHours: body.scheduleHours,
          enabled: body.enabled,
        },
        getAdminEmailFromReq(req),
      );
      res.status(201).json({ source });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add source.' });
    }
  });

  router.patch('/owner/sources/:id', requireAdmin, (req, res) => {
    const body = (req.body || {}) as {
      enabled?: boolean;
      scheduleHours?: number;
      name?: string;
    };
    const updated = deps.engine.updateSource(String(req.params.id || ''), body, getAdminEmailFromReq(req));
    if (!updated) {
      res.status(404).json({ error: 'Source not found.' });
      return;
    }
    res.json({ source: updated });
  });

  router.delete('/owner/sources/:id', requireAdmin, (req, res) => {
    const ok = deps.engine.deleteSource(String(req.params.id || ''), getAdminEmailFromReq(req));
    if (!ok) {
      res.status(404).json({ error: 'Source not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/owner/history', requireAdmin, (_req, res) => {
    res.json({ history: deps.engine.listHistory() });
  });

  router.get('/owner/audit', requireAdmin, (_req, res) => {
    res.json({ auditLogs: deps.engine.listAuditLogs() });
  });

  router.post('/owner/proposals/:id/decision', requireAdmin, (req, res) => {
    const body = (req.body || {}) as {
      decision?: 'approve' | 'reject' | 'rollback';
      ownerNote?: string;
    };
    if (!body.decision || !['approve', 'reject', 'rollback'].includes(body.decision)) {
      res.status(400).json({ error: 'Decision must be approve, reject, or rollback.' });
      return;
    }
    const proposal = deps.learningBrain.decideProposal(
      String(req.params.id || ''),
      body.decision,
      body.ownerNote,
    );
    if (!proposal) {
      res.status(404).json({ error: 'Proposal not found.' });
      return;
    }
    deps.engine.appendAudit({
      actor: 'owner',
      actorEmail: getAdminEmailFromReq(req),
      action: `proposal_${body.decision}`,
      resourceType: 'nexora_improvement_proposals',
      resourceId: proposal.id,
      outcome: 'ok',
      detail: `${proposal.title}: ${body.ownerNote || body.decision}`,
    });
    res.json({ proposal, rollbacks: deps.learningBrain.getRollbacks() });
  });

  return router;
}
