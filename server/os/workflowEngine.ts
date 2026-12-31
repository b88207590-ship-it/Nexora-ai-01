import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type WorkflowStepKind =
  | 'research'
  | 'synthesize'
  | 'compare'
  | 'approval_checkpoint'
  | 'notify_external'
  | 'verify';

export type WorkflowCondition = 'always' | 'if_prev_ok' | 'if_contains' | 'if_approved';

export interface WorkflowStepDef {
  id: string;
  title: string;
  kind: WorkflowStepKind;
  condition: WorkflowCondition;
  conditionValue?: string;
  prompt?: string;
  maxRetries?: number;
}

export interface WorkflowDefinition {
  id: string;
  ownerKey: string;
  name: string;
  description: string;
  scheduleCron: string | null;
  steps: WorkflowStepDef[];
  createdAt: string;
  updatedAt: string;
}

export type WorkflowRunStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface WorkflowRunStepResult {
  stepId: string;
  title: string;
  status: 'pending' | 'completed' | 'skipped' | 'failed' | 'awaiting_approval';
  attempts: number;
  output: string;
  error: string | null;
  updatedAt: string;
}

export interface WorkflowRunRecord {
  id: string;
  workflowId: string;
  ownerKey: string;
  goalInput: string;
  status: WorkflowRunStatus;
  currentStepIndex: number;
  stepResults: WorkflowRunStepResult[];
  approvalDecision: 'pending' | 'approved' | 'denied' | null;
  finalSummary: string | null;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkflowStepExecutorContext {
  workflow: WorkflowDefinition;
  run: WorkflowRunRecord;
  step: WorkflowStepDef;
  priorOutputs: string[];
}

export type WorkflowStepExecutor = (
  ctx: WorkflowStepExecutorContext,
) => Promise<{ ok: boolean; output: string; error?: string; externalConfirmed?: boolean }>;

interface WorkflowStoreSnapshot {
  workflows: WorkflowDefinition[];
  runs: WorkflowRunRecord[];
}

const MAX_RUNS = 200;

export class WorkflowAutomationEngine {
  private readonly filePath: string;
  private readonly dirPath: string;
  private readonly executor: WorkflowStepExecutor;
  private data: WorkflowStoreSnapshot = { workflows: [], runs: [] };

  constructor(options: {
    baseDir?: string;
    fileName?: string;
    executor: WorkflowStepExecutor;
  }) {
    this.dirPath = path.resolve(options.baseDir || path.resolve(process.cwd(), '.nexora_data'));
    const target = path.resolve(this.dirPath, options.fileName || 'workflows.json');
    if (!target.startsWith(this.dirPath + path.sep)) {
      throw new Error('Invalid workflow store path.');
    }
    this.filePath = target;
    this.executor = options.executor;
    this.load();
    this.recoverInterruptedRuns();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<WorkflowStoreSnapshot>;
      this.data = {
        workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs.slice(0, MAX_RUNS) : [],
      };
    } catch {
      this.data = { workflows: [], runs: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private recoverInterruptedRuns(): void {
    let changed = false;
    for (const run of this.data.runs) {
      if (run.status === 'running') {
        run.status = 'pending';
        run.updatedAt = new Date().toISOString();
        changed = true;
      }
    }
    if (changed) this.save();
  }

  listWorkflows(ownerKey: string): WorkflowDefinition[] {
    return this.data.workflows
      .filter((w) => w.ownerKey === ownerKey)
      .map((w) => structuredClone(w));
  }

  createWorkflow(
    ownerKey: string,
    input: {
      name: string;
      description?: string;
      scheduleCron?: string | null;
      steps: Array<Omit<WorkflowStepDef, 'id'>>;
    },
  ): WorkflowDefinition {
    const name = String(input.name || '').trim().slice(0, 140);
    if (!name) throw new Error('Workflow name is required.');
    const now = new Date().toISOString();
    const steps: WorkflowStepDef[] = (input.steps || []).slice(0, 12).map((s) => ({
      id: crypto.randomUUID(),
      title: String(s.title || 'Step').trim().slice(0, 140),
      kind: s.kind,
      condition: s.condition || 'if_prev_ok',
      conditionValue: s.conditionValue?.slice(0, 120),
      prompt: s.prompt?.slice(0, 1000),
      maxRetries: Math.min(3, Math.max(0, Number(s.maxRetries ?? 2))),
    }));
    if (steps.length === 0) throw new Error('At least one workflow step is required.');
    const rec: WorkflowDefinition = {
      id: crypto.randomUUID(),
      ownerKey,
      name,
      description: String(input.description || '').trim().slice(0, 400),
      scheduleCron: input.scheduleCron ? String(input.scheduleCron).trim().slice(0, 60) : null,
      steps,
      createdAt: now,
      updatedAt: now,
    };
    this.data.workflows.unshift(rec);
    this.save();
    return structuredClone(rec);
  }

  deleteWorkflow(ownerKey: string, workflowId: string): boolean {
    const idx = this.data.workflows.findIndex((w) => w.id === workflowId && w.ownerKey === ownerKey);
    if (idx === -1) return false;
    this.data.workflows.splice(idx, 1);
    this.save();
    return true;
  }

  listRuns(ownerKey: string, limit = 30): WorkflowRunRecord[] {
    return this.data.runs
      .filter((r) => r.ownerKey === ownerKey)
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((r) => structuredClone(r));
  }

  async startRun(ownerKey: string, workflowId: string, goalInput?: string): Promise<WorkflowRunRecord> {
    const wf = this.data.workflows.find((w) => w.id === workflowId && w.ownerKey === ownerKey);
    if (!wf) throw new Error('Workflow not found.');
    const now = new Date().toISOString();
    const run: WorkflowRunRecord = {
      id: crypto.randomUUID(),
      workflowId: wf.id,
      ownerKey,
      goalInput: String(goalInput || wf.name).trim().slice(0, 1200),
      status: 'pending',
      currentStepIndex: 0,
      stepResults: wf.steps.map((s) => ({
        stepId: s.id,
        title: s.title,
        status: 'pending',
        attempts: 0,
        output: '',
        error: null,
        updatedAt: now,
      })),
      approvalDecision: null,
      finalSummary: null,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
    };
    this.data.runs.unshift(run);
    if (this.data.runs.length > MAX_RUNS) this.data.runs.length = MAX_RUNS;
    this.save();
    return this.advanceRun(wf, run);
  }

  async decideApproval(
    ownerKey: string,
    runId: string,
    decision: 'approve' | 'deny',
  ): Promise<WorkflowRunRecord | null> {
    const run = this.data.runs.find((r) => r.id === runId && r.ownerKey === ownerKey);
    if (!run || run.status !== 'awaiting_approval') return null;
    const wf = this.data.workflows.find((w) => w.id === run.workflowId && w.ownerKey === ownerKey);
    if (!wf) return null;

    const currentResult = run.stepResults[run.currentStepIndex];
    if (decision === 'deny') {
      run.approvalDecision = 'denied';
      if (currentResult) {
        currentResult.status = 'skipped';
        currentResult.output = 'User denied approval checkpoint; external action was not executed.';
        currentResult.updatedAt = new Date().toISOString();
      }
      run.status = 'canceled';
      run.finalSummary = 'Stopped safely because you declined the approval checkpoint.';
      run.completedAt = new Date().toISOString();
      run.updatedAt = run.completedAt;
      this.save();
      return structuredClone(run);
    }

    run.approvalDecision = 'approved';
    if (currentResult) {
      currentResult.status = 'completed';
      currentResult.output = 'Approved by user.';
      currentResult.updatedAt = new Date().toISOString();
    }
    run.currentStepIndex += 1;
    run.status = 'running';
    run.updatedAt = new Date().toISOString();
    this.save();
    return this.advanceRun(wf, run);
  }

  cancelRun(ownerKey: string, runId: string): WorkflowRunRecord | null {
    const run = this.data.runs.find((r) => r.id === runId && r.ownerKey === ownerKey);
    if (!run) return null;
    if (run.status === 'completed' || run.status === 'canceled') return structuredClone(run);
    run.status = 'canceled';
    run.finalSummary = 'Workflow canceled by user.';
    run.completedAt = new Date().toISOString();
    run.updatedAt = run.completedAt;
    this.save();
    return structuredClone(run);
  }

  private async advanceRun(wf: WorkflowDefinition, run: WorkflowRunRecord): Promise<WorkflowRunRecord> {
    run.status = 'running';
    const priorOutputs: string[] = run.stepResults
      .filter((r) => r.status === 'completed' && r.output)
      .map((r) => r.output);
    let prevOk = true;

    while (run.currentStepIndex < wf.steps.length) {
      if (run.status !== 'running') break;
      const step = wf.steps[run.currentStepIndex];
      const result = run.stepResults[run.currentStepIndex];
      const now = new Date().toISOString();

      // Conditional check
      const combinedPrior = priorOutputs.join('\n').toLowerCase();
      if (step.condition === 'if_prev_ok' && !prevOk) {
        result.status = 'skipped';
        result.output = 'Skipped because the preceding step did not succeed.';
        result.updatedAt = now;
        run.currentStepIndex += 1;
        this.save();
        continue;
      }
      if (step.condition === 'if_approved' && run.approvalDecision !== 'approved') {
        result.status = 'skipped';
        result.output = 'Skipped because required approval was not granted.';
        result.updatedAt = now;
        run.currentStepIndex += 1;
        this.save();
        continue;
      }
      if (
        step.condition === 'if_contains' &&
        step.conditionValue &&
        !combinedPrior.includes(step.conditionValue.toLowerCase())
      ) {
        result.status = 'skipped';
        result.output = `Skipped because condition "${step.conditionValue}" was not met.`;
        result.updatedAt = now;
        run.currentStepIndex += 1;
        this.save();
        continue;
      }

      if (step.kind === 'approval_checkpoint') {
        result.status = 'awaiting_approval';
        result.output = 'Waiting for your confirmation before continuing.';
        result.updatedAt = now;
        run.approvalDecision = 'pending';
        run.status = 'awaiting_approval';
        run.updatedAt = now;
        this.save();
        return structuredClone(run);
      }

      const maxAttempts = Math.max(1, (step.maxRetries ?? 1) + 1);
      let succeeded = false;
      let lastOutput = '';
      let lastError: string | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        result.attempts = attempt;
        try {
          const outcome = await this.executor({ workflow: wf, run, step, priorOutputs });
          if (step.kind === 'notify_external' && !outcome.externalConfirmed) {
            succeeded = false;
            lastError =
              outcome.error || 'External service did not confirm delivery; not marked as sent.';
            break;
          }
          if (outcome.ok) {
            succeeded = true;
            lastOutput = outcome.output;
            lastError = null;
            break;
          }
          lastError = outcome.error || 'Step failed.';
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Unexpected step failure.';
        }
      }

      if (succeeded) {
        result.status = 'completed';
        result.output = lastOutput.slice(0, 2000);
        result.error = null;
        priorOutputs.push(result.output);
        prevOk = true;
      } else {
        result.status = 'failed';
        result.error = lastError;
        prevOk = false;
      }
      result.updatedAt = new Date().toISOString();
      run.currentStepIndex += 1;
      run.updatedAt = result.updatedAt;
      this.save();
    }

    const anyFailed = run.stepResults.some((r) => r.status === 'failed');
    run.status = anyFailed ? 'failed' : 'completed';
    run.completedAt = new Date().toISOString();
    run.updatedAt = run.completedAt;
    run.finalSummary = anyFailed
      ? `Completed with issues: ${run.stepResults.find((r) => r.status === 'failed')?.error || 'One or more steps failed.'}`
      : priorOutputs.slice(-1)[0] || `Completed all ${wf.steps.length} workflow step(s).`;
    this.save();
    return structuredClone(run);
  }
}
