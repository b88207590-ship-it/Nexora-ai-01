import crypto from 'node:crypto';
import type { MultiBrainRouter } from '../ai/router.ts';
import { planAgentTask } from './agentPlanner.ts';
import {
  createDefaultAgentStore,
  isSupabaseAgentDbReady,
  syncTaskSnapshotToSupabase,
  type AgentTaskStore,
} from './agentStore.ts';
import {
  AGENT_TOOL_CATALOG,
  executeAgentTool,
  type AgentToolContext,
  type AgentToolExecutionResult,
} from './agentTools.ts';
import {
  toPublicAgentTask,
  type AgentApproval,
  type AgentLogEntry,
  type AgentSystemStatus,
  type AgentTaskRecord,
  type AgentTaskStep,
  type PublicAgentTask,
} from './types.ts';

export interface CreateAgentTaskInput {
  ownerKey: string;
  goal: string;
  supabaseUserId?: string | null;
}

export interface AgentEngineOptions {
  store?: AgentTaskStore;
  router: MultiBrainRouter;
  toolExecutor?: (ctx: AgentToolContext) => Promise<AgentToolExecutionResult>;
  planner?: typeof planAgentTask;
  persistApprovedMemory?: AgentToolContext['onPersistApprovedMemory'];
  pollIntervalMs?: number;
}

function makeLog(
  taskId: string,
  level: AgentLogEntry['level'],
  message: string,
  stepId: string | null = null,
): AgentLogEntry {
  return {
    id: crypto.randomUUID(),
    taskId,
    stepId,
    level,
    message: message.slice(0, 600),
    createdAt: new Date().toISOString(),
  };
}

export class AutonomousAgentEngine {
  readonly store: AgentTaskStore;
  private readonly router: MultiBrainRouter;
  private readonly toolExecutor: (ctx: AgentToolContext) => Promise<AgentToolExecutionResult>;
  private readonly planner: typeof planAgentTask;
  private readonly persistApprovedMemory?: AgentToolContext['onPersistApprovedMemory'];
  private readonly onTaskCompleted?: (task: {
    id: string;
    ownerKey: string;
    goal: string;
    stepTitles: string[];
    resultSummary: string | null;
  }) => void;
  private readonly pollIntervalMs: number;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly inFlight = new Set<string>();
  private readonly ownerSupabaseIds = new Map<string, string>();
  private workerTimer: ReturnType<typeof setInterval> | null = null;
  private workerStarted = false;

  constructor(
    options: AgentEngineOptions & {
      onTaskCompleted?: (task: {
        id: string;
        ownerKey: string;
        goal: string;
        stepTitles: string[];
        resultSummary: string | null;
      }) => void;
    },
  ) {
    this.store = options.store ?? createDefaultAgentStore();
    this.router = options.router;
    this.toolExecutor = options.toolExecutor ?? executeAgentTool;
    this.planner = options.planner ?? planAgentTask;
    this.persistApprovedMemory = options.persistApprovedMemory;
    this.onTaskCompleted = options.onTaskCompleted;
    this.pollIntervalMs = Math.max(500, options.pollIntervalMs ?? 2_000);
  }

  private persist(task: AgentTaskRecord): void {
    task.updatedAt = new Date().toISOString();
    this.store.upsert(task);
    const supabaseUserId =
      this.ownerSupabaseIds.get(task.ownerKey) ||
      (task.ownerKey.startsWith('user:') ? task.ownerKey.slice(5) : null);
    if (supabaseUserId && isSupabaseAgentDbReady()) {
      void syncTaskSnapshotToSupabase(task, supabaseUserId);
    }
  }

  getStatus(): AgentSystemStatus {
    const publicProviders = this.router.state
      .getSnapshot()
      .providers.filter((p) => p.configured && p.enabled)
      .map((p) => p.displayName);

    return {
      persistenceMode: isSupabaseAgentDbReady() ? 'supabase_postgres' : this.store.mode,
      supabaseConfigured: isSupabaseAgentDbReady(),
      availableTools: AGENT_TOOL_CATALOG,
      workerRunning: this.workerStarted,
      activeProviders: publicProviders,
    };
  }

  createTask(input: CreateAgentTaskInput): PublicAgentTask {
    const cleanedGoal = input.goal.trim().slice(0, 2000);
    if (!cleanedGoal) {
      throw new Error('Please enter a goal for the autonomous agent.');
    }
    if (input.supabaseUserId) {
      this.ownerSupabaseIds.set(input.ownerKey, input.supabaseUserId);
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const task: AgentTaskRecord = {
      id,
      ownerKey: input.ownerKey,
      goal: cleanedGoal,
      status: 'pending',
      providerUsed: null,
      modelUsed: null,
      currentStepIndex: 0,
      totalSteps: 0,
      resultSummary: null,
      errorMessage: null,
      attempts: 0,
      maxAttempts: 3,
      steps: [],
      approvals: [],
      logs: [makeLog(id, 'info', 'Task queued for persistent server-side execution.')],
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.persist(task);
    // Start processing immediately on next tick (independent of frontend lifecycle)
    setImmediate(() => {
      void this.processTask(id);
    });
    return toPublicAgentTask(task);
  }

  listTasks(ownerKey: string, limit = 25): PublicAgentTask[] {
    return this.store.listByOwner(ownerKey, limit).map(toPublicAgentTask);
  }

  getTask(id: string, ownerKey: string): PublicAgentTask | null {
    const rec = this.store.getOwned(id, ownerKey);
    return rec ? toPublicAgentTask(rec) : null;
  }

  decideApproval(params: {
    taskId: string;
    stepId: string;
    ownerKey: string;
    decision: 'approve' | 'reject';
    note?: string;
  }): { ok: true; task: PublicAgentTask } | { ok: false; status: number; error: string } {
    const task = this.store.getOwned(params.taskId, params.ownerKey);
    if (!task) return { ok: false, status: 404, error: 'Agent task not found.' };

    const approval = task.approvals.find((a) => a.stepId === params.stepId);
    const step = task.steps.find((s) => s.id === params.stepId);
    if (!approval || !step) {
      return { ok: false, status: 404, error: 'Pending approval step not found.' };
    }
    if (approval.status !== 'pending') {
      return { ok: false, status: 409, error: `Approval already ${approval.status}.` };
    }

    const now = new Date().toISOString();
    approval.status = params.decision === 'approve' ? 'approved' : 'rejected';
    approval.decisionNote = params.note?.trim().slice(0, 300) || null;
    approval.decidedAt = now;

    if (params.decision === 'approve') {
      step.status = 'pending';
      task.status = 'pending';
      task.logs.push(makeLog(task.id, 'info', `Owner approved sensitive action: "${step.title}".`, step.id));
    } else {
      step.status = 'rejected';
      step.completedAt = now;
      step.outputSummary = 'Skipped: owner declined permission for this action.';
      task.currentStepIndex = Math.max(task.currentStepIndex, step.stepIndex + 1);
      task.status = 'pending';
      task.logs.push(makeLog(task.id, 'warn', `Owner rejected sensitive action: "${step.title}". Skipping step.`, step.id));
    }

    this.persist(task);
    setImmediate(() => {
      void this.processTask(task.id);
    });
    return { ok: true, task: toPublicAgentTask(task) };
  }

  cancelTask(id: string, ownerKey: string): PublicAgentTask | null {
    const task = this.store.getOwned(id, ownerKey);
    if (!task) return null;
    if (task.status === 'completed' || task.status === 'failed' || task.status === 'canceled') {
      return toPublicAgentTask(task);
    }
    const ctrl = this.activeControllers.get(id);
    if (ctrl) {
      ctrl.abort(new Error('Canceled by owner.'));
      this.activeControllers.delete(id);
    }
    const now = new Date().toISOString();
    task.status = 'canceled';
    task.completedAt = now;
    task.logs.push(makeLog(task.id, 'warn', 'Task canceled by owner.'));
    for (const s of task.steps) {
      if (s.status === 'running' || s.status === 'awaiting_approval') {
        s.status = 'skipped';
        s.completedAt = now;
      }
    }
    this.persist(task);
    return toPublicAgentTask(task);
  }

  resumeTask(id: string, ownerKey: string): PublicAgentTask | null {
    const task = this.store.getOwned(id, ownerKey);
    if (!task) return null;
    if (task.status !== 'canceled' && task.status !== 'failed') {
      return toPublicAgentTask(task);
    }
    for (const s of task.steps) {
      if (s.status === 'skipped' || s.status === 'failed' || s.status === 'running') {
        s.status = 'pending';
        s.errorMessage = null;
      }
    }
    task.status = 'pending';
    task.errorMessage = null;
    task.completedAt = null;
    task.logs.push(makeLog(task.id, 'info', 'Owner resumed task from last checkpoint.'));
    this.persist(task);
    setImmediate(() => {
      void this.processTask(task.id);
    });
    return toPublicAgentTask(task);
  }

  deleteTask(id: string, ownerKey: string): boolean {
    const task = this.store.getOwned(id, ownerKey);
    if (!task) return false;
    const ctrl = this.activeControllers.get(id);
    if (ctrl) {
      ctrl.abort(new Error('Deleted by owner.'));
      this.activeControllers.delete(id);
    }
    return this.store.deleteOwned(id, ownerKey);
  }

  /**
   * Starts background worker and recovers any tasks left in `pending` or `running` state
   * across server restarts (never bypassing `awaiting_approval` gates!).
   */
  startWorker(): void {
    if (this.workerStarted) return;
    this.workerStarted = true;
    this.recoverInterruptedTasks();
    this.workerTimer = setInterval(() => {
      this.scanPendingTasks();
    }, this.pollIntervalMs);
    this.workerTimer.unref?.();
  }

  stopWorker(): void {
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = null;
    }
    this.workerStarted = false;
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort(new Error('Server shutting down.'));
    }
    this.activeControllers.clear();
  }

  private recoverInterruptedTasks(): void {
    for (const task of this.store.listAll()) {
      if (task.status === 'running') {
        task.status = 'pending';
        for (const s of task.steps) {
          if (s.status === 'running') {
            s.status = 'pending';
          }
        }
        task.logs.push(makeLog(task.id, 'warn', 'Recovered interrupted task after server restart. Resuming safely.'));
        this.persist(task);
      }
    }
    this.scanPendingTasks();
  }

  private scanPendingTasks(): void {
    for (const task of this.store.listAll()) {
      if (task.status === 'pending' && !this.inFlight.has(task.id)) {
        void this.processTask(task.id);
      }
    }
  }

  async processTask(taskId: string): Promise<void> {
    if (this.inFlight.has(taskId)) return;
    const initial = this.store.getById(taskId);
    if (!initial || initial.status !== 'pending') return;

    this.inFlight.add(taskId);
    const controller = new AbortController();
    this.activeControllers.set(taskId, controller);

    try {
      let task = this.store.getById(taskId);
      if (!task || task.status !== 'pending') return;

      const now = new Date().toISOString();
      task.status = 'running';
      task.startedAt = task.startedAt || now;
      task.attempts += 1;
      this.persist(task);

      // Step 0: Plan steps via the common MultiBrainRouter adapter if not yet planned
      if (task.steps.length === 0) {
        task.logs.push(makeLog(task.id, 'info', 'Planning executable steps via NEXORA AI common adapter…'));
        this.persist(task);

        const plan = await this.planner({
          goal: task.goal,
          router: this.router,
          signal: controller.signal,
        });

        const freshAfterPlan = this.store.getById(taskId);
        if (!freshAfterPlan || freshAfterPlan.status === 'canceled') return;
        task = freshAfterPlan;

        const planTime = new Date().toISOString();
        task.steps = plan.steps.map((ps, idx): AgentTaskStep => ({
          id: crypto.randomUUID(),
          taskId: task!.id,
          stepIndex: idx,
          title: ps.title,
          toolName: ps.toolName,
          toolInput: ps.toolInput,
          requiresApproval: ps.requiresApproval,
          permissionScope: ps.permissionScope,
          status: 'pending',
          outputSummary: null,
          outputData: null,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          createdAt: planTime,
        }));
        task.totalSteps = task.steps.length;
        task.currentStepIndex = 0;
        if (plan.providerId) task.providerUsed = plan.providerId;
        if (plan.model) task.modelUsed = plan.model;
        task.logs.push(
          makeLog(
            task.id,
            'info',
            `Planned ${task.steps.length} step(s) (${plan.plannerMode === 'ai' ? 'AI planner' : 'structured planner'}).`,
          ),
        );
        this.persist(task);
      }

      // Execute remaining steps sequentially; PAUSE at any unapproved sensitive step
      for (let i = 0; i < task.steps.length; i += 1) {
        if (controller.signal.aborted) return;

        const fresh = this.store.getById(taskId);
        if (!fresh || fresh.status === 'canceled') return;
        task = fresh;

        const step = task.steps[i];
        if (step.status === 'completed' || step.status === 'rejected' || step.status === 'skipped') {
          continue;
        }

        task.currentStepIndex = i;

        // Explicit permission & approval gate
        if (step.requiresApproval) {
          const existingApproval = task.approvals.find((a) => a.stepId === step.id);
          if (!existingApproval) {
            const approval: AgentApproval = {
              id: crypto.randomUUID(),
              taskId: task.id,
              stepId: step.id,
              actionTitle: step.title,
              permissionScope:
                step.permissionScope === 'memory_write' ? 'memory_write' : 'external_action',
              proposedPayload: step.toolInput,
              status: 'pending',
              decisionNote: null,
              decidedAt: null,
              createdAt: new Date().toISOString(),
            };
            task.approvals.push(approval);
            step.status = 'awaiting_approval';
            task.status = 'awaiting_approval';
            task.logs.push(
              makeLog(
                task.id,
                'warn',
                `Paused for explicit approval before executing: "${step.title}" (${approval.permissionScope}).`,
                step.id,
              ),
            );
            this.persist(task);
            return;
          }
          if (existingApproval.status === 'pending') {
            step.status = 'awaiting_approval';
            task.status = 'awaiting_approval';
            this.persist(task);
            return;
          }
          if (existingApproval.status === 'rejected') {
            step.status = 'rejected';
            step.completedAt = new Date().toISOString();
            this.persist(task);
            continue;
          }
        }

        step.status = 'running';
        step.startedAt = new Date().toISOString();
        task.logs.push(makeLog(task.id, 'info', `Running step ${i + 1}/${task.steps.length}: ${step.title}`, step.id));
        this.persist(task);

        const priorOutputs = task.steps
          .slice(0, i)
          .filter((s) => s.status === 'completed' && s.outputSummary)
          .map((s) => ({ title: s.title, toolName: s.toolName, summary: s.outputSummary! }));

        const result = await this.toolExecutor({
          task,
          step,
          priorOutputs,
          router: this.router,
          signal: controller.signal,
          onPersistApprovedMemory: this.persistApprovedMemory,
        });

        const afterTool = this.store.getById(taskId);
        if (!afterTool || afterTool.status === 'canceled') return;
        task = afterTool;
        const targetStep = task.steps[i];

        const finishedAt = new Date().toISOString();
        if (result.providerUsed) task.providerUsed = result.providerUsed;
        if (result.modelUsed) task.modelUsed = result.modelUsed;

        if (!result.ok) {
          targetStep.status = 'failed';
          targetStep.errorMessage = result.error || result.summary;
          targetStep.outputSummary = result.summary;
          targetStep.completedAt = finishedAt;
          task.logs.push(
            makeLog(task.id, 'error', `Step failed: ${targetStep.title} — ${result.summary}`, targetStep.id),
          );
          // Read-only lookup failures are recorded cleanly so synthesis can still finish;
          // sensitive action failures fail the task immediately.
          if (targetStep.requiresApproval) {
            task.status = 'failed';
            task.errorMessage = result.summary;
            task.completedAt = finishedAt;
            this.persist(task);
            return;
          }
        } else {
          targetStep.status = 'completed';
          targetStep.outputSummary = result.summary.slice(0, 3500);
          targetStep.outputData = result.data ?? null;
          targetStep.completedAt = finishedAt;
          task.logs.push(makeLog(task.id, 'info', `Completed step ${i + 1}: ${targetStep.title}`, targetStep.id));
        }

        task.currentStepIndex = i + 1;
        this.persist(task);
      }

      const finalTask = this.store.getById(taskId);
      if (!finalTask || finalTask.status === 'canceled') return;

      const synthesized = [...finalTask.steps]
        .reverse()
        .find((s) => s.toolName === 'synthesize' && s.status === 'completed' && s.outputSummary);
      const lastCompleted = [...finalTask.steps]
        .reverse()
        .find((s) => s.status === 'completed' && s.outputSummary);

      finalTask.resultSummary = synthesized?.outputSummary || lastCompleted?.outputSummary || 'Task finished.';
      finalTask.status = 'completed';
      finalTask.completedAt = new Date().toISOString();
      finalTask.logs.push(makeLog(finalTask.id, 'info', 'Autonomous agent task completed successfully.'));
      this.persist(finalTask);
      this.onTaskCompleted?.({
        id: finalTask.id,
        ownerKey: finalTask.ownerKey,
        goal: finalTask.goal,
        stepTitles: finalTask.steps.map((s) => s.title),
        resultSummary: finalTask.resultSummary,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      const failed = this.store.getById(taskId);
      if (!failed || failed.status === 'canceled') return;
      const msg = err instanceof Error ? err.message : 'Unexpected agent execution failure.';
      failed.status = failed.attempts < failed.maxAttempts ? 'pending' : 'failed';
      failed.errorMessage = msg;
      failed.logs.push(makeLog(failed.id, 'error', `Execution error: ${msg}`));
      if (failed.status === 'failed') {
        failed.completedAt = new Date().toISOString();
      }
      this.persist(failed);
    } finally {
      this.inFlight.delete(taskId);
      this.activeControllers.delete(taskId);
    }
  }
}
