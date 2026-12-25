import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MultiBrainRouter } from '../ai/router.ts';
import { buildDeterministicAgentPlan, sanitizePlannedSteps } from './agentPlanner.ts';
import { AutonomousAgentEngine } from './agentEngine.ts';
import { PersistentFileAgentStore } from './agentStore.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-agent-test-'));
}

async function waitForStatus(
  engine: AutonomousAgentEngine,
  taskId: string,
  ownerKey: string,
  expected: string,
  timeoutMs = 3_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = engine.getTask(taskId, ownerKey);
    if (t && t.status === expected) return t;
    await new Promise((r) => setTimeout(r, 25));
  }
  return engine.getTask(taskId, ownerKey);
}

describe('AutonomousAgentEngine (Phase 1)', () => {
  it('always enforces requiresApproval on sensitive tools even if AI output omits it', () => {
    const steps = sanitizePlannedSteps(
      [
        { title: 'Save info', toolName: 'save_memory', toolInput: { category: 'profile' }, requiresApproval: false },
        { title: 'Email team', toolName: 'external_action', toolInput: { description: 'Send report' } },
      ],
      'Save my name and send an email',
    );
    const mem = steps.find((s) => s.toolName === 'save_memory');
    const ext = steps.find((s) => s.toolName === 'external_action');
    assert.equal(mem?.requiresApproval, true);
    assert.equal(mem?.permissionScope, 'memory_write');
    assert.equal(ext?.requiresApproval, true);
    assert.equal(ext?.permissionScope, 'external_action');
  });

  it('builds Telugu & English plans with weather, news, and sensitive approval steps', () => {
    const plan = buildDeterministicAgentPlan('హైదరాబాద్ వాతావరణం చెక్ చేసి మెమొరీలో సేవ్ చేయి');
    assert.ok(plan.some((s) => s.toolName === 'weather_lookup'));
    assert.ok(plan.some((s) => s.toolName === 'synthesize'));
    const saveStep = plan.find((s) => s.toolName === 'save_memory');
    assert.equal(saveStep?.requiresApproval, true);
  });

  it('pauses at sensitive approval gate, survives simulated restart, and resumes on explicit owner approval', async () => {
    const dir = makeTempDir();
    try {
      const store1 = new PersistentFileAgentStore(dir, 'agent_tasks.json');
      const router = new MultiBrainRouter();
      let memoryWrites = 0;

      const engine1 = new AutonomousAgentEngine({
        store: store1,
        router,
        planner: async () => ({
          plannerMode: 'deterministic',
          steps: [
            {
              title: 'Check weather',
              toolName: 'weather_lookup',
              toolInput: { city: 'Hyderabad' },
              requiresApproval: false,
              permissionScope: 'read',
            },
            {
              title: 'Synthesize weather report',
              toolName: 'synthesize',
              toolInput: {},
              requiresApproval: false,
              permissionScope: 'read',
            },
            {
              title: 'Save summary to memory',
              toolName: 'save_memory',
              toolInput: { category: 'weather_note' },
              requiresApproval: true,
              permissionScope: 'memory_write',
            },
          ],
        }),
        toolExecutor: async ({ step, onPersistApprovedMemory }) => {
          if (step.toolName === 'weather_lookup') {
            return { ok: true, summary: 'Hyderabad: 31°C, sunny.' };
          }
          if (step.toolName === 'synthesize') {
            return { ok: true, summary: 'Today in Hyderabad is sunny at 31°C.', providerUsed: 'gemini', modelUsed: 'test' };
          }
          if (step.toolName === 'save_memory' && onPersistApprovedMemory) {
            const saved = await onPersistApprovedMemory({
              ownerKey: 'user:abc',
              content: 'Hyderabad 31C',
              category: 'weather_note',
            });
            return { ok: saved.ok, summary: saved.detail };
          }
          return { ok: false, summary: 'Unexpected tool' };
        },
        persistApprovedMemory: async () => {
          memoryWrites += 1;
          return { ok: true, detail: 'Saved to memory.' };
        },
      });

      const created = engine1.createTask({
        ownerKey: 'user:abc',
        goal: 'Check Hyderabad weather and save to memory',
      });

      const paused = await waitForStatus(engine1, created.id, 'user:abc', 'awaiting_approval');
      assert.equal(paused?.status, 'awaiting_approval');
      assert.equal(memoryWrites, 0); // MUST NOT execute before owner approval!
      assert.equal(paused?.approvals.length, 1);

      // Cross-owner isolation check
      assert.equal(engine1.getTask(created.id, 'user:other'), null);
      const crossApprove = engine1.decideApproval({
        taskId: created.id,
        stepId: paused!.approvals[0].stepId,
        ownerKey: 'user:other',
        decision: 'approve',
      });
      assert.equal(crossApprove.ok, false);
      if (!crossApprove.ok) assert.equal(crossApprove.status, 404);

      // Simulate full server restart by instantiating a brand new store + engine over the same disk file
      const store2 = new PersistentFileAgentStore(dir, 'agent_tasks.json');
      const engine2 = new AutonomousAgentEngine({
        store: store2,
        router,
        toolExecutor: async ({ step, onPersistApprovedMemory }) => {
          if (step.toolName === 'save_memory' && onPersistApprovedMemory) {
            const saved = await onPersistApprovedMemory({
              ownerKey: 'user:abc',
              content: 'Hyderabad 31C',
              category: 'weather_note',
            });
            return { ok: saved.ok, summary: saved.detail };
          }
          return { ok: true, summary: 'Done' };
        },
        persistApprovedMemory: async () => {
          memoryWrites += 1;
          return { ok: true, detail: 'Saved to memory after restart.' };
        },
      });

      const reloaded = engine2.getTask(created.id, 'user:abc');
      assert.equal(reloaded?.status, 'awaiting_approval');

      const approved = engine2.decideApproval({
        taskId: created.id,
        stepId: reloaded!.approvals[0].stepId,
        ownerKey: 'user:abc',
        decision: 'approve',
      });
      assert.equal(approved.ok, true);

      const completed = await waitForStatus(engine2, created.id, 'user:abc', 'completed');
      assert.equal(completed?.status, 'completed');
      assert.equal(memoryWrites, 1);
      assert.ok(completed?.logs.some((l) => l.message.includes('Owner approved')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers interrupted running tasks across server restarts', async () => {
    const dir = makeTempDir();
    try {
      const store1 = new PersistentFileAgentStore(dir, 'agent_tasks.json');
      const now = new Date().toISOString();
      store1.upsert({
        id: 'task-interrupted-1',
        ownerKey: 'user:recover',
        goal: 'Finish pending research',
        status: 'running',
        providerUsed: null,
        modelUsed: null,
        currentStepIndex: 0,
        totalSteps: 1,
        resultSummary: null,
        errorMessage: null,
        attempts: 1,
        maxAttempts: 3,
        steps: [
          {
            id: 'step-1',
            taskId: 'task-interrupted-1',
            stepIndex: 0,
            title: 'Synthesize result',
            toolName: 'synthesize',
            toolInput: {},
            requiresApproval: false,
            permissionScope: 'read',
            status: 'running',
            outputSummary: null,
            outputData: null,
            errorMessage: null,
            startedAt: now,
            completedAt: null,
            createdAt: now,
          },
        ],
        approvals: [],
        logs: [],
        startedAt: now,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const store2 = new PersistentFileAgentStore(dir, 'agent_tasks.json');
      const engine2 = new AutonomousAgentEngine({
        store: store2,
        router: new MultiBrainRouter(),
        toolExecutor: async () => ({ ok: true, summary: 'Recovered and completed cleanly.' }),
      });
      engine2.startWorker();
      try {
        const done = await waitForStatus(engine2, 'task-interrupted-1', 'user:recover', 'completed');
        assert.equal(done?.status, 'completed');
        assert.equal(done?.resultSummary, 'Recovered and completed cleanly.');
        assert.ok(done?.logs.some((l) => l.message.includes('Recovered interrupted task')));
      } finally {
        engine2.stopWorker();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
