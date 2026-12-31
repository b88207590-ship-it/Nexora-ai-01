import express from 'express';
import { isAdminUser, requireAdmin, verifyFirebaseIdToken } from '../ai/adminAuth.ts';
import { resolveSupabaseBaseUrl } from '../memory/supabaseMemoryStore.ts';
import { NexoraLearningBrainStore } from './learningStore.ts';
import {
  KNOWLEDGE_CATEGORIES,
  type AdaptiveToneMode,
  type ExperimentResultRecord,
  type KnowledgeCategory,
  type UserFeedbackRecord,
} from './learningTypes.ts';

export interface LearningRouterDeps {
  store: NexoraLearningBrainStore;
  resolveOwner: (req: express.Request, res: express.Response) => Promise<{ ownerKey: string }>;
  checkRateLimit: (req: express.Request, res: express.Response) => boolean;
}

async function checkBearerIsOwner(req: express.Request): Promise<{ isOwner: boolean; email: string | null }> {
  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) return { isOwner: false, email: null };
  const token = match[1].trim();
  const fb = await verifyFirebaseIdToken(token);
  if (fb) return { isOwner: isAdminUser(fb), email: fb.email };

  const apikey = (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim();
  const baseUrl = resolveSupabaseBaseUrl();
  if (apikey && baseUrl && token.length >= 40) {
    try {
      const res = await fetch(`${baseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: { apikey, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          id?: string;
          email?: string;
          email_confirmed_at?: string | null;
          confirmed_at?: string | null;
        };
        if (json.id && json.email) {
          const verified = {
            uid: json.id,
            email: json.email.toLowerCase(),
            emailVerified: Boolean(json.email_confirmed_at || json.confirmed_at),
          };
          return { isOwner: isAdminUser(verified), email: verified.email };
        }
      }
    } catch {
      return { isOwner: false, email: null };
    }
  }
  return { isOwner: false, email: null };
}

export function createLearningRouter(deps: LearningRouterDeps): express.Router {
  const router = express.Router();

  // Lightweight owner check for hiding the Learning Brain dashboard from ordinary users
  router.get('/owner/access', async (req, res) => {
    const check = await checkBearerIsOwner(req);
    res.json({ isOwner: check.isOwner });
  });

  // Safe user-scoped adaptive tone override & consent controls
  router.get('/tone-preference', async (req, res) => {
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({ preference: deps.store.getTonePreference(ownerKey) });
  });

  router.put('/tone-preference', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const body = (req.body || {}) as {
      overrideMode?: AdaptiveToneMode;
      allowPreferenceLearning?: boolean;
      learnedNotes?: string[];
    };
    const preference = deps.store.updateTonePreference(ownerKey, body);
    res.json({ preference });
  });

  // Authenticated/guest user feedback feeding self-improvement proposals
  router.post('/feedback', async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const { ownerKey } = await deps.resolveOwner(req, res);
    const body = (req.body || {}) as {
      category?: UserFeedbackRecord['category'];
      message?: string;
      relatedFeature?: string;
      rating?: number;
    };
    try {
      const validCategories: UserFeedbackRecord['category'][] = [
        'incorrect_answer', 'missing_capability', 'failed_task', 'feature_request', 'praise', 'general',
      ];
      const category = body.category && validCategories.includes(body.category) ? body.category : 'general';
      const feedback = deps.store.recordFeedback({
        ownerKey,
        category,
        message: String(body.message || ''),
        relatedFeature: body.relatedFeature || null,
        rating: typeof body.rating === 'number' ? body.rating : null,
      });
      res.status(201).json({ feedback });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save feedback.' });
    }
  });

  // Safe sanitized self-knowledge registry summary
  router.get('/self-knowledge', async (req, res) => {
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({ features: deps.store.getFeatureRegistry(ownerKey) });
  });

  // ---- STRICTLY OWNER-ONLY ENDPOINTS (HTTP 401/403 enforced on server) ----

  router.get('/owner/overview', requireAdmin, async (req, res) => {
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({
      ...deps.store.getOwnerOverview(ownerKey),
      categories: KNOWLEDGE_CATEGORIES,
    });
  });

  router.get('/owner/knowledge', requireAdmin, (req, res) => {
    const category = typeof req.query.category === 'string' ? req.query.category : 'all';
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'all';
    res.json({ entries: deps.store.listKnowledge({ category, query, kind }) });
  });

  router.post('/owner/knowledge', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      title?: string;
      content?: string;
      category?: KnowledgeCategory;
      sourceUrl?: string;
      sourceTitle?: string;
      tags?: string[];
    };
    try {
      const result = deps.store.saveKnowledgeEntry({
        title: String(body.title || ''),
        content: String(body.content || ''),
        category: (body.category || 'Technology') as KnowledgeCategory,
        knowledgeKind: 'verified_technical',
        verificationStatus: 'owner_approved',
        confidenceScore: 0.9,
        sources: body.sourceUrl || body.sourceTitle
          ? [
              {
                sourceTitle: body.sourceTitle || 'Owner Reference',
                sourceUrl: body.sourceUrl || null,
                providerId: 'owner',
                sourceType: 'owner_input',
              },
            ]
          : [],
        tags: Array.isArray(body.tags) ? body.tags : [],
      });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save entry.' });
    }
  });

  router.delete('/owner/knowledge/:id', requireAdmin, (req, res) => {
    const ok = deps.store.deleteKnowledgeEntry(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Knowledge entry not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/owner/council/research', requireAdmin, async (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      topic?: string;
      category?: KnowledgeCategory;
      useWebVerification?: boolean;
    };
    try {
      const session = await deps.store.consultKnowledgeCouncil({
        topic: String(body.topic || ''),
        category: (body.category || 'AI') as KnowledgeCategory,
        triggerMode: 'council',
        useWebVerification: body.useWebVerification !== false,
      });
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Council research failed.' });
    }
  });

  router.get('/owner/queue', requireAdmin, (_req, res) => {
    res.json({ queue: deps.store.listQueue(), scheduler: deps.store.getSchedulerStatus() });
  });

  router.post('/owner/queue', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      topic?: string;
      category?: KnowledgeCategory;
      priority?: number;
      notes?: string;
      authorizedByOwner?: boolean;
    };
    try {
      const item = deps.store.addQueueItem({
        topic: String(body.topic || ''),
        category: (body.category || 'AI') as KnowledgeCategory,
        priority: body.priority,
        notes: body.notes,
        authorizedByOwner: body.authorizedByOwner !== false,
      });
      res.status(201).json({ item });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add topic.' });
    }
  });

  router.patch('/owner/queue/:id', requireAdmin, (req, res) => {
    const body = (req.body || {}) as {
      status?: 'queued' | 'paused' | 'completed' | 'failed';
      priority?: number;
      authorizedByOwner?: boolean;
      notes?: string;
    };
    const item = deps.store.updateQueueItem(String(req.params.id || ''), body);
    if (!item) {
      res.status(404).json({ error: 'Queue item not found.' });
      return;
    }
    res.json({ item });
  });

  router.delete('/owner/queue/:id', requireAdmin, (req, res) => {
    const ok = deps.store.deleteQueueItem(String(req.params.id || ''));
    if (!ok) {
      res.status(404).json({ error: 'Queue item not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.put('/owner/scheduler/settings', requireAdmin, (req, res) => {
    const body = (req.body || {}) as {
      enabled?: boolean;
      dailyLimit?: number;
      intervalMinutes?: number;
      useWebVerification?: boolean;
    };
    res.json({ scheduler: deps.store.updateSchedulerSettings(body) });
  });

  router.post('/owner/scheduler/run-now', requireAdmin, async (_req, res) => {
    const result = await deps.store.runNextLearningCycle('manual');
    res.json(result);
  });

  router.get('/owner/proposals', requireAdmin, (_req, res) => {
    res.json({
      proposals: deps.store.getProposals(),
      rollbacks: deps.store.getRollbacks(),
    });
  });

  router.post('/owner/proposals/analyze', requireAdmin, async (req, res) => {
    const { ownerKey } = await deps.resolveOwner(req, res);
    const created = deps.store.analyzeAndGenerateProposals(ownerKey);
    res.json({ created, proposals: deps.store.getProposals() });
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
    const proposal = deps.store.decideProposal(String(req.params.id || ''), body.decision, body.ownerNote);
    if (!proposal) {
      res.status(404).json({ error: 'Proposal not found.' });
      return;
    }
    res.json({ proposal, rollbacks: deps.store.getRollbacks() });
  });

  router.get('/owner/experiments', requireAdmin, (_req, res) => {
    res.json({ experiments: deps.store.getExperiments() });
  });

  router.post('/owner/experiments/run', requireAdmin, (req, res) => {
    if (!deps.checkRateLimit(req, res)) return;
    const body = (req.body || {}) as {
      title?: string;
      experimentType?: ExperimentResultRecord['experimentType'];
      candidateContent?: string;
      proposalId?: string | null;
    };
    try {
      const validTypes: ExperimentResultRecord['experimentType'][] = [
        'prompt', 'skill', 'workflow', 'code_check', 'retrieval', 'automation',
      ];
      const experiment = deps.store.runSandboxExperiment({
        title: String(body.title || ''),
        experimentType: body.experimentType && validTypes.includes(body.experimentType) ? body.experimentType : 'prompt',
        candidateContent: String(body.candidateContent || ''),
        proposalId: body.proposalId || null,
      });
      res.status(201).json({ experiment });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Experiment failed.' });
    }
  });

  router.get('/owner/features', requireAdmin, async (req, res) => {
    const { ownerKey } = await deps.resolveOwner(req, res);
    res.json({
      features: deps.store.getFeatureRegistry(ownerKey),
      skyDiagnostic: deps.store.diagnoseSky(ownerKey),
    });
  });

  router.get('/owner/sessions', requireAdmin, (_req, res) => {
    res.json({
      sessions: deps.store.getSessions(),
      feedback: deps.store.getFeedback(),
      rollbacks: deps.store.getRollbacks(),
    });
  });

  return router;
}
