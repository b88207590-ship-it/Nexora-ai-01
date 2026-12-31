import express from 'express';
import { requireAdmin } from '../ai/adminAuth.ts';
import { safeTimingEqual } from '../evolution/evolutionSecurity.ts';
import type { NexoraSelfDevEngine } from './selfDevEngine.ts';
import type { DiscoveryCategory } from './selfDevTypes.ts';

export interface SelfDevRouterDeps {
  engine: NexoraSelfDevEngine;
  checkRateLimit: (req: express.Request, res: express.Response) => boolean;
}

function getAdminEmail(req: express.Request): string {
  const user = (req as express.Request & { adminUser?: { email?: string } }).adminUser;
  return user?.email || 'owner';
}

export function createSelfDevRouter(deps: SelfDevRouterDeps): express.Router {
  const router = express.Router();

  // Read-only display status (no secrets, no mutations)
  router.get('/status', async (_req, res) => {
    await deps.engine.probeSupabaseTables(false);
    res.json(deps.engine.getPublicStatus());
  });

  // External Cron / Edge trigger (strict constant-time secret auth)
  router.post('/cron/tick', async (req, res) => {
    const expected = (process.env.EVOLUTION_CRON_SECRET || '').trim();
    if (!expected) {
      res.status(401).json({ error: 'EVOLUTION_CRON_SECRET is not configured on the server.' });
      return;
    }
    const authHeader = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match || !safeTimingEqual(match[1], expected)) {
      res.status(401).json({ error: 'Unauthorized cron request.' });
      return;
    }
    await deps.engine.probeSupabaseTables(false);
    const result = await deps.engine.tick('edge_worker');
    res.json(result);
  });

  // ---- STRICTLY OWNER-ONLY AUTONOMOUS DEVELOPMENT CENTER ----

  router.get('/owner/overview', requireAdmin, async (_req, res) => {
    await deps.engine.probeSupabaseTables(true);
    res.json(deps.engine.getOwnerOverview());
  });

  router.put('/owner/config', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      autoDiscoverEnabled?: boolean;
      autoDevelopStagingEnabled?: boolean;
      dailyTaskLimit?: number;
      intervalMinutes?: number;
    };
    res.json({ config: deps.engine.updateConfig(body, getAdminEmail(req)) });
  });

  router.post('/owner/discover', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const result = deps.engine.discoverFromEvolutionUpdates('owner');
    res.json(result);
  });

  router.post('/owner/discover/manual', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      providerName?: string;
      title?: string;
      summary?: string;
      sourceUrl?: string;
      capabilityCategory?: DiscoveryCategory;
    };
    try {
      const result = deps.engine.registerOwnerDiscovery(
        {
          providerName: String(body.providerName || 'Official Docs'),
          title: String(body.title || ''),
          summary: String(body.summary || ''),
          sourceUrl: String(body.sourceUrl || ''),
          capabilityCategory: body.capabilityCategory,
        },
        getAdminEmail(req),
      );
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register discovery.' });
    }
  });

  router.post('/owner/discoveries/:id/analyze', requireAdmin, async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    try {
      const result = await deps.engine.analyzeDiscovery(String(req.params.id || ''), getAdminEmail(req));
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Analysis failed.' });
    }
  });

  router.post('/owner/proposals/:id/develop', requireAdmin, async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as { runRealWebBuild?: boolean };
    try {
      const result = await deps.engine.developProposalInStaging(
        String(req.params.id || ''),
        getAdminEmail(req),
        { runRealWebBuild: body.runRealWebBuild === true },
      );
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Staging development failed.' });
    }
  });

  router.post('/owner/builds/run', requireAdmin, async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as { target?: 'web' | 'android_check' };
    const target = body.target === 'android_check' ? 'android_check' : 'web';
    const build = await deps.engine.runBuildVerification({ target });
    res.json({ build });
  });

  router.post('/owner/approvals/mark-read', requireAdmin, (_req, res) => {
    res.json({ cleared: deps.engine.markApprovalsRead() });
  });

  router.post('/owner/approvals/:id/decision', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      decision?: 'approve' | 'reject' | 'request_changes';
      ownerNote?: string;
    };
    if (!body.decision || !['approve', 'reject', 'request_changes'].includes(body.decision)) {
      res.status(400).json({ error: 'Decision must be approve, reject, or request_changes.' });
      return;
    }
    try {
      const approval = deps.engine.decideApproval(
        String(req.params.id || ''),
        body.decision,
        getAdminEmail(req),
        body.ownerNote,
      );
      res.json({ approval });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Approval not found.' });
    }
  });

  router.post('/owner/deployments/:approvalId/deploy', requireAdmin, async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    try {
      const deployment = await deps.engine.deployApprovedRelease(
        String(req.params.approvalId || ''),
        getAdminEmail(req),
      );
      res.json({ deployment });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Deployment blocked.' });
    }
  });

  router.post('/owner/deployments/:id/rollback', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as { reason?: string };
    try {
      const rollback = deps.engine.rollbackDeployment(
        String(req.params.id || ''),
        String(body.reason || ''),
        getAdminEmail(req),
      );
      res.json({ rollback });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Deployment not found.' });
    }
  });

  return router;
}
