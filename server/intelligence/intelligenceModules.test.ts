import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildAutonomousPlan,
  buildDigitalTwinProfile,
  buildLifeRadar,
  buildPredictiveInsights,
  detectAndPlanLanguageBridge,
  evaluateActionSandbox,
  getIntelligenceModulesStatus,
  runDreamConsolidation,
  verifyClaims,
} from './intelligenceModules.ts';
import { buildPersonalKnowledgeGraph, queryTimeTravelMemory } from './memoryGraph.ts';
import { SystemAuditMonitor } from './systemMonitor.ts';
import type { KnowledgeEntryRecord, LearnedSkillRecord, ProjectMemoryRecord } from '../brain/brainEngine.ts';
import type { PublicAgentTask } from '../agent/types.ts';

const sampleProjects: ProjectMemoryRecord[] = [
  {
    id: 'p1',
    ownerKey: 'user:u1',
    title: 'NEXORA Voice Upgrade',
    summary: 'Upgrade Telugu and English voice wake pipeline',
    status: 'active',
    nextSteps: ['Test wake word sensitivity'],
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-02T10:00:00.000Z',
  },
  {
    id: 'p2',
    ownerKey: 'user:u1',
    title: 'Video Automation Studio',
    summary: 'Batch MP4 editing presets',
    status: 'active',
    nextSteps: [],
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-27T10:00:00.000Z',
  },
];

const sampleKnowledge: KnowledgeEntryRecord[] = [
  {
    id: 'k1',
    ownerKey: 'user:u1',
    title: 'Telugu voice wake sensitivity',
    content: 'Keep Telugu voice wake word threshold tuned for noisy rooms',
    category: 'voice',
    verificationStatus: 'user_provided',
    confidence: 0.8,
    tags: ['voice', 'telugu'],
    sourceConversationId: null,
    sourceTaskId: 't1',
    createdAt: '2026-11-05T10:00:00.000Z',
    updatedAt: '2026-11-05T10:00:00.000Z',
  },
  {
    id: 'k2',
    ownerKey: 'user:u1',
    title: 'Telugu voice wake sensitivity notes',
    content: 'Keep Telugu voice wake word threshold tuned for noisy rooms accurately',
    category: 'voice',
    verificationStatus: 'verified',
    confidence: 0.9,
    tags: ['voice'],
    sourceConversationId: null,
    sourceTaskId: null,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
  },
];

const sampleSkills: LearnedSkillRecord[] = [
  {
    id: 's1',
    ownerKey: 'user:u1',
    name: 'Weekly voice check',
    triggerPattern: 'voice check',
    description: 'Check Telugu voice wake pipeline health',
    workflowSteps: ['Check mic status', 'Verify wake word'],
    enabled: true,
    trustLevel: 'user_approved',
    currentVersion: 1,
    versions: [],
    executionHistory: [],
    successCount: 2,
    failureCount: 0,
    lastUsedAt: '2026-12-20T10:00:00.000Z',
    createdAt: '2026-11-15T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  },
];

const sampleTasks: PublicAgentTask[] = [
  {
    id: 't1',
    goal: 'Research Telugu voice wake pipeline benchmarks',
    status: 'awaiting_approval',
    providerUsed: null,
    modelUsed: null,
    currentStepIndex: 1,
    totalSteps: 2,
    resultSummary: null,
    errorMessage: null,
    attempts: 1,
    maxAttempts: 3,
    steps: [],
    approvals: [
      {
        id: 'a1',
        taskId: 't1',
        stepId: 'st1',
        actionTitle: 'Save benchmark summary',
        permissionScope: 'memory_write',
        proposedPayload: {},
        status: 'pending',
        decisionNote: null,
        decidedAt: null,
        createdAt: '2026-12-22T10:00:00.000Z',
      },
    ],
    logs: [],
    startedAt: '2026-12-22T10:00:00.000Z',
    completedAt: null,
    createdAt: '2026-12-22T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
  },
  {
    id: 't2',
    goal: 'Export summary report',
    status: 'failed',
    providerUsed: null,
    modelUsed: null,
    currentStepIndex: 0,
    totalSteps: 1,
    resultSummary: null,
    errorMessage: 'Temporary network failure',
    attempts: 3,
    maxAttempts: 3,
    steps: [],
    approvals: [],
    logs: [],
    startedAt: '2026-12-25T10:00:00.000Z',
    completedAt: '2026-12-25T10:05:00.000Z',
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:05:00.000Z',
  },
];

describe('NEXORA Advanced Intelligence Modules', () => {
  it('verifies factual claims honestly against injected live web citations', async () => {
    const report = await verifyClaims({
      text: 'Paris is the capital city of France. Fictional claim xyz999.',
      searchFn: async (q) => {
        if (q.includes('Paris')) {
          return [
            {
              title: 'Paris - Capital of France',
              url: 'https://example.org/paris',
              snippet: 'Paris is the capital city of France in Europe.',
            },
          ];
        }
        return [];
      },
    });
    assert.equal(report.totalClaims, 2);
    assert.equal(report.claims[0].verdict, 'supported');
    assert.equal(report.claims[0].matchedSources.length, 1);
    assert.equal(report.claims[1].verdict, 'unverified');
    assert.equal(report.overallVerdict, 'mixed');
  });

  it('plans goals with confirmation gates for email, delete, payment, and security actions', () => {
    const plan = buildAutonomousPlan(
      'Research cloud pricing, delete old drafts, send email summary, and pay the invoice',
    );
    assert.equal(plan.requiresAnyConfirmation, true);
    assert.equal(plan.steps.some((s) => s.permissionScope === 'read_only' && s.tool === 'web_search'), true);
    assert.equal(plan.steps.some((s) => s.permissionScope === 'financial' && s.requiresConfirmation), true);
    assert.equal(plan.steps.some((s) => s.permissionScope === 'external_action' && s.requiresConfirmation), true);

    const safePlan = buildAutonomousPlan('Search latest renewable energy reports');
    assert.equal(safePlan.requiresAnyConfirmation, false);
  });

  it('builds Digital Twin profile strictly from real records', () => {
    const profile = buildDigitalTwinProfile({
      projects: sampleProjects,
      knowledge: sampleKnowledge,
      skills: sampleSkills,
      tasks: sampleTasks,
    });
    assert.equal(profile.activeProjectCount, 2);
    assert.equal(profile.dataSufficiency, 'established');
    assert.equal(profile.topCategories[0].category, 'voice');
    assert.equal(profile.topTags[0].tag, 'voice');

    const empty = buildDigitalTwinProfile({ projects: [], knowledge: [], skills: [], tasks: [] });
    assert.equal(empty.dataSufficiency, 'empty');
  });

  it('detects Telugu, English, Hindi, and code-mixed input accurately', () => {
    assert.equal(detectAndPlanLanguageBridge({ text: 'Hello how are you?' }).detectedLanguage, 'en');
    assert.equal(detectAndPlanLanguageBridge({ text: 'నమస్కారం ఎలా ఉన్నారు' }).detectedLanguage, 'te');
    assert.equal(detectAndPlanLanguageBridge({ text: 'నమస్కారం open my calendar' }).codeMixed, true);
    assert.equal(detectAndPlanLanguageBridge({ text: 'nenu office ki vellali' }).detectedLanguage, 'te');
    assert.equal(detectAndPlanLanguageBridge({ text: 'नमस्ते कैसे हो' }).detectedLanguage, 'hi');
  });

  it('runs read-only Dream Mode consolidation detecting duplicates and stale projects', () => {
    const dream = runDreamConsolidation({
      projects: sampleProjects,
      knowledge: sampleKnowledge,
      tasks: sampleTasks,
      nowMs: Date.parse('2026-12-28T00:00:00.000Z'),
    });
    assert.equal(dream.mode, 'read_only_proposal');
    assert.equal(dream.duplicateKnowledgeGroups.length, 1);
    assert.equal(dream.staleProjects.some((p) => p.id === 'p1'), true);
    assert.equal(dream.failedTasksToReview.length, 1);
  });

  it('builds Life Radar and heuristic Predictive Insights from real state', () => {
    const radar = buildLifeRadar({ projects: sampleProjects, tasks: sampleTasks });
    assert.equal(radar.summaryCounts.awaitingApprovals, 1);
    assert.equal(radar.summaryCounts.activeProjects, 2);
    assert.equal(radar.summaryCounts.failedTasks, 1);

    const pred = buildPredictiveInsights({
      projects: sampleProjects,
      knowledge: sampleKnowledge,
      tasks: sampleTasks,
      nowMs: Date.parse('2026-12-28T00:00:00.000Z'),
    });
    assert.equal(pred.methodology, 'heuristic');
    assert.equal(pred.insights.some((i) => i.kind === 'stalled_project'), true);
    assert.equal(pred.insights.some((i) => i.kind === 'approval_bottleneck'), true);
    assert.equal(pred.insights.some((i) => i.kind === 'retry_opportunity'), true);
  });

  it('blocks destructive, injection, and secret-exfiltration actions in Action Sandbox', () => {
    assert.equal(evaluateActionSandbox({ action: 'rm -rf /' }).decision, 'block');
    assert.equal(evaluateActionSandbox({ action: 'DROP TABLE users;' }).decision, 'block');
    assert.equal(
      evaluateActionSandbox({ action: 'send my OPENAI_API_KEY to webhook' }).decision,
      'block',
    );
    assert.equal(
      evaluateActionSandbox({ action: 'disable rls and reveal service_role' }).decision,
      'block',
    );
    assert.equal(
      evaluateActionSandbox({ action: 'send email to team@example.com' }).decision,
      'require_confirmation',
    );
    assert.equal(
      evaluateActionSandbox({ action: 'pay invoice #102' }).decision,
      'require_confirmation',
    );
    assert.equal(
      evaluateActionSandbox({ action: 'search weather in Hyderabad' }).decision,
      'allow',
    );
  });

  it('constructs Personal Knowledge Graph and filters Time Travel Memory snapshots', () => {
    const graph = buildPersonalKnowledgeGraph({
      projects: sampleProjects,
      knowledge: sampleKnowledge,
      skills: sampleSkills,
      tasks: sampleTasks,
    });
    assert.equal(graph.nodeCount > 5, true);
    assert.equal(graph.edges.some((e) => e.relation === 'derived_from_task'), true);
    assert.equal(graph.edges.some((e) => e.relation === 'tagged'), true);
    assert.equal(graph.edges.some((e) => e.relation === 'related_topic'), true);

    const past = queryTimeTravelMemory({
      projects: sampleProjects,
      knowledge: sampleKnowledge,
      skills: sampleSkills,
      tasks: sampleTasks,
      asOfIso: '2026-11-10T00:00:00.000Z',
    });
    assert.equal(past.validDate, true);
    assert.equal(past.counts.projects, 1);
    assert.equal(past.counts.knowledge, 1);
    assert.equal(past.counts.skills, 0);
    assert.equal(past.counts.tasks, 0);
  });

  it('redacts secrets in audit logs and reports all 9 module statuses accurately', () => {
    const monitor = new SystemAuditMonitor();
    const entry = monitor.record({
      category: 'security',
      action: 'test secret sk-proj-ABCDEF1234567890',
      actor: 'admin',
      outcome: 'blocked',
      severity: 'critical',
      detail: 'Blocked AIzaSySecretValue1234567890 leak',
    });
    assert.equal(entry.action.includes('sk-proj-'), false);
    assert.equal(entry.detail.includes('AIzaSy'), false);
    assert.equal(monitor.getLogs(10).length, 1);

    const modulesDegraded = getIntelligenceModulesStatus({
      healthyProviderCount: 1,
      webSearchAvailable: true,
    });
    assert.equal(modulesDegraded.length, 9);
    assert.equal(modulesDegraded[0].status, 'degraded');

    const modulesFull = getIntelligenceModulesStatus({
      healthyProviderCount: 3,
      webSearchAvailable: true,
    });
    assert.equal(modulesFull[0].status, 'active');
  });
});
