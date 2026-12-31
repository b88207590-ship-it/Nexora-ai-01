import express from 'express';
import {
  analyzeFileBuffer,
  compareDocuments,
  searchFileContent,
  suggestFileOrganization,
} from './fileIntelligence.ts';
import type { NexoraOsOrchestrator } from './orchestrator.ts';
import { inspectUrlSecurity, type SecurityGuardian } from './securityGuardian.ts';
import type { WorkflowAutomationEngine } from './workflowEngine.ts';

export interface OsRouterDeps {
  orchestrator: NexoraOsOrchestrator;
  security: SecurityGuardian;
  workflows: WorkflowAutomationEngine;
  resolveOwner: (
    req: express.Request,
    res: express.Response,
  ) => Promise<{ ownerKey: string }>;
  checkRateLimit: (req: express.Request, res: express.Response) => boolean;
}

export function createOsRouter(deps: OsRouterDeps): express.Router {
  const router = express.Router();

  // ---- Unified Autonomous Mission Execution (white-labeled single assistant) ----
  router.post('/execute', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const goal = String(req.body?.goal || '').trim();
    if (!goal) {
      res.status(400).json({ error: 'Please enter a request.' });
      return;
    }

    let attachedFile: { fileName: string; mimeType?: string; bytes: Buffer } | undefined;
    if (req.body?.file?.dataBase64 && req.body?.file?.fileName) {
      try {
        const bytes = Buffer.from(String(req.body.file.dataBase64), 'base64');
        if (bytes.length > 10 * 1024 * 1024) {
          res.status(413).json({ error: 'Attached file exceeds the 10 MB limit.' });
          return;
        }
        attachedFile = {
          fileName: String(req.body.file.fileName),
          mimeType: req.body.file.mimeType ? String(req.body.file.mimeType) : undefined,
          bytes,
        };
      } catch {
        res.status(400).json({ error: 'Invalid file attachment encoding.' });
        return;
      }
    }

    try {
      const mission = await deps.orchestrator.executeMission({
        ownerKey,
        goal,
        attachedFile,
        hasImage: Boolean(req.body?.hasImage),
      });
      res.json({ mission });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not complete request.',
      });
    }
  });

  router.get('/missions', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const limit = Number(req.query.limit || 20);
    res.json({ missions: deps.orchestrator.listMissions(ownerKey, limit) });
  });

  router.get('/missions/:id', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const mission = deps.orchestrator.getMission(ownerKey, String(req.params.id || ''));
    if (!mission) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ mission });
  });

  router.post('/missions/:id/cancel', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const mission = deps.orchestrator.cancelMission(ownerKey, String(req.params.id || ''));
    if (!mission) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ mission });
  });

  router.post('/missions/:id/resume', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const mission = await deps.orchestrator.resumeMission(ownerKey, String(req.params.id || ''));
    if (!mission) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ mission });
  });

  router.post('/missions/:id/approval', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'deny' ? 'deny' : null;
    if (!decision) {
      res.status(400).json({ error: 'Provide decision: "approve" or "deny".' });
      return;
    }
    const mission = await deps.orchestrator.decideApproval(ownerKey, String(req.params.id || ''), decision);
    if (!mission) {
      res.status(404).json({ error: 'Pending confirmation not found.' });
      return;
    }
    res.json({ mission });
  });

  // ---- Universal File Intelligence ----
  router.post('/files/analyze', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const fileName = String(req.body?.fileName || '').trim();
    const dataBase64 = String(req.body?.dataBase64 || '');
    if (!fileName || !dataBase64) {
      res.status(400).json({ error: 'Provide fileName and dataBase64.' });
      return;
    }
    const bytes = Buffer.from(dataBase64, 'base64');
    if (bytes.length > 20 * 1024 * 1024) {
      res.status(413).json({ error: 'File exceeds the 20 MB limit.' });
      return;
    }
    const report = analyzeFileBuffer({
      fileName,
      mimeType: req.body?.mimeType ? String(req.body.mimeType) : undefined,
      bytes,
    });
    if (!report.security.safe && report.security.riskLevel === 'critical') {
      deps.security.recordEvent(
        ownerKey,
        'file',
        'critical',
        'blocked',
        `Blocked unsafe upload "${report.fileName}": ${report.security.reasons[0] || 'unsafe signature'}`,
      );
      res.status(400).json({ error: report.summary, security: report.security });
      return;
    }
    res.json({ report });
  });

  router.post('/files/compare', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    const fileA = String(req.body?.fileA || 'Document A');
    const fileB = String(req.body?.fileB || 'Document B');
    const textA = String(req.body?.textA || '').slice(0, 200_000);
    const textB = String(req.body?.textB || '').slice(0, 200_000);
    res.json({ comparison: compareDocuments(fileA, textA, fileB, textB) });
  });

  router.post('/files/search', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    const text = String(req.body?.text || '').slice(0, 200_000);
    const query = String(req.body?.query || '').slice(0, 200);
    res.json({ matches: searchFileContent(text, query) });
  });

  router.post('/files/organize', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    await deps.resolveOwner(req, res);
    const fileNames = Array.isArray(req.body?.fileNames)
      ? req.body.fileNames.map((n: unknown) => String(n || ''))
      : [];
    res.json({ suggestions: suggestFileOrganization(fileNames) });
  });

  // ---- Workflow Automation Engine ----
  router.get('/workflows', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({
      workflows: deps.workflows.listWorkflows(ownerKey),
      runs: deps.workflows.listRuns(ownerKey, 25),
    });
  });

  router.post('/workflows', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    try {
      const workflow = deps.workflows.createWorkflow(ownerKey, {
        name: String(req.body?.name || ''),
        description: req.body?.description ? String(req.body.description) : undefined,
        scheduleCron: req.body?.scheduleCron ? String(req.body.scheduleCron) : null,
        steps: Array.isArray(req.body?.steps) ? req.body.steps : [],
      });
      res.status(201).json({ workflow });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid workflow.' });
    }
  });

  router.delete('/workflows/:id', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const removed = deps.workflows.deleteWorkflow(ownerKey, String(req.params.id || ''));
    if (!removed) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/workflows/:id/run', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    try {
      const run = await deps.workflows.startRun(
        ownerKey,
        String(req.params.id || ''),
        req.body?.goalInput ? String(req.body.goalInput) : undefined,
      );
      res.json({ run });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Workflow not found.' });
    }
  });

  router.post('/workflows/runs/:runId/approval', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'deny' ? 'deny' : null;
    if (!decision) {
      res.status(400).json({ error: 'Provide decision: "approve" or "deny".' });
      return;
    }
    const run = await deps.workflows.decideApproval(ownerKey, String(req.params.runId || ''), decision);
    if (!run) {
      res.status(404).json({ error: 'Pending workflow confirmation not found.' });
      return;
    }
    res.json({ run });
  });

  router.post('/workflows/runs/:runId/cancel', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const run = deps.workflows.cancelRun(ownerKey, String(req.params.runId || ''));
    if (!run) {
      res.status(404).json({ error: 'Workflow run not found.' });
      return;
    }
    res.json({ run });
  });

  // ---- Security Guardian & Permissions ----
  router.post('/security/check-url', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const report = inspectUrlSecurity(String(req.body?.url || ''));
    if (!report.safe) {
      deps.security.recordEvent(
        ownerKey,
        'url',
        report.riskLevel === 'critical' ? 'critical' : 'warn',
        'blocked',
        `Flagged URL: ${report.reasons[0] || 'Unsafe URL'}`,
      );
    }
    res.json({ report });
  });

  router.post('/security/sandbox', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const result = deps.security.validateAction(ownerKey, {
      action: String(req.body?.action || ''),
      target: req.body?.target ? String(req.body.target) : undefined,
      payload: req.body?.payload ? String(req.body.payload) : undefined,
    });
    res.json({ result });
  });

  router.get('/security/events', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({ events: deps.security.listEvents(ownerKey, Number(req.query.limit || 40)) });
  });

  router.get('/permissions', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({ policy: deps.security.getPolicy(ownerKey) });
  });

  router.put('/permissions', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const policy = deps.security.updatePolicy(ownerKey, req.body || {});
    res.json({ policy });
  });

  // ---- Auto Project Continuity & Predictions ----
  router.get('/continuity', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json(deps.orchestrator.getContinuityOverview(ownerKey));
  });

  return router;
}
