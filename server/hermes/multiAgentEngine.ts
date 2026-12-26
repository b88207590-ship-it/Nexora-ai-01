import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MultiBrainRouter } from '../ai/router.ts';
import type { PermanentBrainEngine } from '../brain/brainEngine.ts';
import {
  isSupabaseMemoryConfigured,
  resolveSupabaseBaseUrl,
} from '../memory/supabaseMemoryStore.ts';
import { delegateToHermesRuntime } from './hermesBridge.ts';

export type SpecialistAgentId =
  | 'research'
  | 'coding'
  | 'memory'
  | 'planning'
  | 'execution'
  | 'security'
  | 'image_generation'
  | 'data_analysis';

export type AgentProviderPreference = 'auto' | 'gemini' | 'openai' | 'claude' | 'hermes';

export type MultiAgentRunStatus =
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'NEEDS CONFIGURATION'
  | 'CANCELED';

export interface SpecialistAgentDefinition {
  id: SpecialistAgentId;
  name: string;
  role: string;
  systemPrompt: string;
  defaultEnabled: boolean;
}

export interface AgentConfigurationRecord {
  agentId: SpecialistAgentId;
  name: string;
  role: string;
  enabled: boolean;
  providerPreference: AgentProviderPreference;
}

export interface MultiAgentStepResult {
  agentId: SpecialistAgentId;
  agentName: string;
  phase: 'plan' | 'parallel' | 'verify';
  status: 'COMPLETED' | 'FAILED' | 'SKIPPED' | 'NEEDS CONFIGURATION';
  providerUsed: string | null;
  modelUsed: string | null;
  durationMs: number;
  output: string;
  error: string | null;
}

export interface MultiAgentLogEntry {
  id: string;
  agentId: SpecialistAgentId | 'coordinator';
  level: 'info' | 'warn' | 'error';
  message: string;
  createdAt: string;
}

export interface MultiAgentRunRecord {
  id: string;
  ownerKey: string;
  goal: string;
  status: MultiAgentRunStatus;
  selectedAgents: SpecialistAgentId[];
  steps: MultiAgentStepResult[];
  handoffs: Array<{ from: string; to: string; note: string }>;
  conflictResolution: string | null;
  securityVerdict: 'APPROVED' | 'NEEDS_REVIEW' | 'BLOCKED' | null;
  finalSummary: string | null;
  errorMessage: string | null;
  logs: MultiAgentLogEntry[];
  startedAt: string;
  completedAt: string | null;
}

interface MultiAgentStoreSnapshot {
  configsByOwner: Record<string, AgentConfigurationRecord[]>;
  runs: MultiAgentRunRecord[];
}

export const SPECIALIST_AGENTS: SpecialistAgentDefinition[] = [
  {
    id: 'planning',
    name: 'Planning Agent',
    role: 'Task decomposition, execution sequencing & coordination',
    systemPrompt:
      'You are the NEXORA Planning Agent. Break the user goal into a concise, actionable multi-step plan. Identify which specialist roles contribute most and flag any step that modifies data or requires user approval.',
    defaultEnabled: true,
  },
  {
    id: 'research',
    name: 'Research Agent',
    role: 'Background synthesis, facts & structured findings',
    systemPrompt:
      'You are the NEXORA Research Agent. Summarize key domain knowledge, pros/cons, and verifiable facts clearly. Label anything uncertain instead of inventing citations.',
    defaultEnabled: true,
  },
  {
    id: 'memory',
    name: 'Memory Agent',
    role: 'Cross-session recall, preferences & project continuity',
    systemPrompt:
      'You are the NEXORA Memory Agent. Review the authorized reference project/memory context provided below and note relevant continuity, user preferences, and potential memory updates (never invent memories not in context).',
    defaultEnabled: true,
  },
  {
    id: 'coding',
    name: 'Coding Agent',
    role: 'Architecture, implementation steps & code review',
    systemPrompt:
      'You are the NEXORA Coding Agent. Provide clean architectural guidance, concrete implementation steps, edge cases, and test checks.',
    defaultEnabled: true,
  },
  {
    id: 'data_analysis',
    name: 'Data Analysis Agent',
    role: 'Structured comparisons, metrics & trade-off analysis',
    systemPrompt:
      'You are the NEXORA Data Analysis Agent. Analyze trade-offs, costs (free-first!), measurable criteria, and success metrics concisely.',
    defaultEnabled: true,
  },
  {
    id: 'image_generation',
    name: 'Image Generation Agent',
    role: 'Visual prompt design & media asset planning',
    systemPrompt:
      'You are the NEXORA Image Generation Agent. If the goal benefits from visuals, craft one concise, art-directed image prompt and recommended aspect ratio; otherwise reply "No visual asset needed."',
    defaultEnabled: true,
  },
  {
    id: 'security',
    name: 'Security Agent',
    role: 'Safety review, approval gating & conflict verification',
    systemPrompt:
      'You are the NEXORA Security Agent. Audit the proposed plan and specialist outputs for destructive database actions, secret exposure, unapproved external messages/purchases, or unsafe instructions. Start with VERDICT: APPROVED, VERDICT: NEEDS_REVIEW, or VERDICT: BLOCKED, then give 2-3 brief bullet notes.',
    defaultEnabled: true,
  },
  {
    id: 'execution',
    name: 'Execution Agent',
    role: 'Final verified synthesis & user-ready execution brief',
    systemPrompt:
      'You are the NEXORA Execution Agent. Reconcile any conflicts across specialist outputs and deliver a crisp, truthful final summary ready for the user. Never claim external actions were executed if they only produced a plan.',
    defaultEnabled: true,
  },
];

const AGENT_BY_ID = new Map(SPECIALIST_AGENTS.map((a) => [a.id, a]));

function getSupabaseServerKey(): string {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
}

function resolveSafeStorePath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, fileName);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid multi-agent store path.');
  }
  return target;
}

function defaultConfigs(): AgentConfigurationRecord[] {
  return SPECIALIST_AGENTS.map((a) => ({
    agentId: a.id,
    name: a.name,
    role: a.role,
    enabled: a.defaultEnabled,
    providerPreference: 'auto',
  }));
}

function selectRelevantParallelAgents(
  goal: string,
  configs: AgentConfigurationRecord[],
): SpecialistAgentId[] {
  const enabledSet = new Set(configs.filter((c) => c.enabled).map((c) => c.agentId));
  const lower = goal.toLowerCase();
  const chosen = new Set<SpecialistAgentId>();

  if (enabledSet.has('research')) chosen.add('research');
  if (enabledSet.has('memory')) chosen.add('memory');
  if (enabledSet.has('coding') && /(code|app|api|sql|bug|build|script|database|supabase|deploy|website|react|python|agent|mcp)/i.test(lower)) {
    chosen.add('coding');
  }
  if (enabledSet.has('data_analysis') && /(data|metric|cost|budget|price|free|compare|analysis|chart|stat|plan|report)/i.test(lower)) {
    chosen.add('data_analysis');
  }
  if (enabledSet.has('image_generation') && /(image|photo|logo|poster|design|banner|art|visual|icon|draw|picture)/i.test(lower)) {
    chosen.add('image_generation');
  }
  // Ensure at least 2 parallel specialists when available
  if (chosen.size < 2 && enabledSet.has('data_analysis')) chosen.add('data_analysis');
  return [...chosen];
}

function parseSecurityVerdict(text: string): 'APPROVED' | 'NEEDS_REVIEW' | 'BLOCKED' {
  const upper = text.toUpperCase();
  if (upper.includes('VERDICT: BLOCKED')) return 'BLOCKED';
  if (upper.includes('VERDICT: NEEDS_REVIEW')) return 'NEEDS_REVIEW';
  return 'APPROVED';
}

function makeLog(
  agentId: SpecialistAgentId | 'coordinator',
  level: MultiAgentLogEntry['level'],
  message: string,
): MultiAgentLogEntry {
  return {
    id: crypto.randomUUID(),
    agentId,
    level,
    message: message.slice(0, 500),
    createdAt: new Date().toISOString(),
  };
}

export class MultiAgentCoordinator {
  private readonly dirPath: string;
  private readonly filePath: string;
  private readonly router: MultiBrainRouter;
  private readonly brain: PermanentBrainEngine;
  private readonly configsByOwner = new Map<string, AgentConfigurationRecord[]>();
  private runs: MultiAgentRunRecord[] = [];
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(options: {
    router: MultiBrainRouter;
    brain: PermanentBrainEngine;
    baseDir?: string;
    fileName?: string;
  }) {
    this.router = options.router;
    this.brain = options.brain;
    this.dirPath = path.resolve(options.baseDir || path.resolve(process.cwd(), '.nexora_data'));
    this.filePath = resolveSafeStorePath(this.dirPath, options.fileName || 'multi_agent_store.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<MultiAgentStoreSnapshot>;
      if (parsed.configsByOwner) {
        for (const [k, list] of Object.entries(parsed.configsByOwner)) {
          if (Array.isArray(list)) this.configsByOwner.set(k, list);
        }
      }
      this.runs = Array.isArray(parsed.runs) ? parsed.runs.slice(0, 100) : [];
    } catch {
      // Ignore corrupt store
    }
  }

  private flushToDisk(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const configsObj: Record<string, AgentConfigurationRecord[]> = {};
    for (const [k, v] of this.configsByOwner.entries()) configsObj[k] = v;
    const snapshot: MultiAgentStoreSnapshot = {
      configsByOwner: configsObj,
      runs: this.runs.slice(0, 100),
    };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  private async syncRunBestEffort(run: MultiAgentRunRecord): Promise<void> {
    if (!run.ownerKey.startsWith('user:') || !isSupabaseMemoryConfigured()) return;
    const srvKey = getSupabaseServerKey();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!srvKey || !baseUrl) return;
    try {
      await fetch(`${baseUrl}/rest/v1/multi_agent_runs`, {
        method: 'POST',
        headers: {
          apikey: srvKey,
          Authorization: `Bearer ${srvKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          id: run.id,
          user_id: run.ownerKey.slice(5),
          goal: run.goal,
          status: run.status,
          selected_agents: run.selectedAgents,
          steps: run.steps,
          security_verdict: run.securityVerdict,
          final_summary: run.finalSummary,
          error_message: run.errorMessage,
          completed_at: run.completedAt,
        }),
        signal: AbortSignal.timeout(3_500),
      });
    } catch {
      // Non-fatal while migration pending
    }
  }

  getConfigs(ownerKey: string): AgentConfigurationRecord[] {
    const saved = this.configsByOwner.get(ownerKey);
    const byId = new Map((saved || []).map((c) => [c.agentId, c]));
    return SPECIALIST_AGENTS.map((def) => {
      const existing = byId.get(def.id);
      return {
        agentId: def.id,
        name: def.name,
        role: def.role,
        enabled: existing ? Boolean(existing.enabled) : def.defaultEnabled,
        providerPreference: existing?.providerPreference || 'auto',
      };
    });
  }

  updateConfig(
    ownerKey: string,
    agentId: SpecialistAgentId,
    patch: { enabled?: boolean; providerPreference?: AgentProviderPreference },
  ): AgentConfigurationRecord[] {
    if (!AGENT_BY_ID.has(agentId)) throw new Error('Unknown specialist agent.');
    const list = this.getConfigs(ownerKey);
    const target = list.find((c) => c.agentId === agentId);
    if (target) {
      if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled;
      if (patch.providerPreference) {
        const normalized =
          (patch.providerPreference as string) === 'anthropic'
            ? 'claude'
            : patch.providerPreference;
        if (['auto', 'gemini', 'openai', 'claude', 'hermes'].includes(normalized)) {
          target.providerPreference = normalized as AgentProviderPreference;
        }
      }
    }
    this.configsByOwner.set(ownerKey, list);
    this.flushToDisk();
    return list;
  }

  listRuns(ownerKey: string, limit = 20): MultiAgentRunRecord[] {
    return this.runs
      .filter((r) => r.ownerKey === ownerKey)
      .slice(0, limit)
      .map((r) => structuredClone(r));
  }

  getRun(ownerKey: string, runId: string): MultiAgentRunRecord | null {
    const found = this.runs.find((r) => r.id === runId && r.ownerKey === ownerKey);
    return found ? structuredClone(found) : null;
  }

  cancelRun(ownerKey: string, runId: string): MultiAgentRunRecord | null {
    const run = this.runs.find((r) => r.id === runId && r.ownerKey === ownerKey);
    if (!run) return null;
    const ctrl = this.activeControllers.get(runId);
    if (ctrl) {
      ctrl.abort(new Error('Canceled by user.'));
      this.activeControllers.delete(runId);
    }
    if (run.status === 'RUNNING') {
      run.status = 'CANCELED';
      run.completedAt = new Date().toISOString();
      run.logs.push(makeLog('coordinator', 'warn', 'Emergency cancellation requested by user.'));
      this.flushToDisk();
    }
    return structuredClone(run);
  }

  private async runSingleAgent(params: {
    def: SpecialistAgentDefinition;
    phase: 'plan' | 'parallel' | 'verify';
    providerPref: AgentProviderPreference;
    prompt: string;
    contextBlock: string;
    signal: AbortSignal;
  }): Promise<MultiAgentStepResult> {
    const started = Date.now();
    const systemInstruction = `${params.def.systemPrompt}\nKeep the response concise (max 140 words).\n${params.contextBlock ? `\n${params.contextBlock}` : ''}`;

    if (params.providerPref === 'hermes') {
      const delegated = await delegateToHermesRuntime({
        prompt: params.prompt,
        systemContext: systemInstruction,
        timeoutMs: 18_000,
        signal: params.signal,
      });
      return {
        agentId: params.def.id,
        agentName: params.def.name,
        phase: params.phase,
        status: delegated.ok
          ? 'COMPLETED'
          : delegated.state === 'NEEDS CONFIGURATION'
            ? 'NEEDS CONFIGURATION'
            : 'FAILED',
        providerUsed: delegated.ok ? 'Hermes Runtime' : null,
        modelUsed: delegated.model,
        durationMs: Date.now() - started,
        output: delegated.content,
        error: delegated.ok ? null : delegated.error || 'Hermes runtime unavailable.',
      };
    }

    const activeProviders = this.router.state
      .getSnapshot()
      .providers.filter((p) => p.configured && p.enabled);

    if (activeProviders.length === 0) {
      return {
        agentId: params.def.id,
        agentName: params.def.name,
        phase: params.phase,
        status: 'NEEDS CONFIGURATION',
        providerUsed: null,
        modelUsed: null,
        durationMs: Date.now() - started,
        output: '',
        error: 'No AI provider API key is configured on the backend yet.',
      };
    }

    try {
      let text = '';
      const outcome = await this.router.routeChatStream(
        {
          messages: [{ role: 'user', content: params.prompt }],
          systemInstruction,
          responseStyle: 'concise',
          signal: params.signal,
        },
        {
          onDelta: (chunk) => {
            text += chunk;
          },
        },
      );
      const finalOut = text.trim();
      if (!outcome.ok || !finalOut) {
        return {
          agentId: params.def.id,
          agentName: params.def.name,
          phase: params.phase,
          status: 'FAILED',
          providerUsed: outcome.ok ? outcome.providerId : null,
          modelUsed: outcome.ok ? outcome.model : null,
          durationMs: Date.now() - started,
          output: '',
          error: !outcome.ok ? outcome.message : 'Agent returned empty output.',
        };
      }
      return {
        agentId: params.def.id,
        agentName: params.def.name,
        phase: params.phase,
        status: 'COMPLETED',
        providerUsed: outcome.providerId,
        modelUsed: outcome.model,
        durationMs: Date.now() - started,
        output: finalOut.slice(0, 2000),
        error: null,
      };
    } catch (err) {
      return {
        agentId: params.def.id,
        agentName: params.def.name,
        phase: params.phase,
        status: 'FAILED',
        providerUsed: null,
        modelUsed: null,
        durationMs: Date.now() - started,
        output: '',
        error: err instanceof Error ? err.message.slice(0, 240) : 'Agent execution error.',
      };
    }
  }

  /**
   * Starts a real orchestrated multi-agent run asynchronously on the backend.
   * Returns immediately with the RUNNING record so clients poll live progress.
   */
  startRun(
    ownerKey: string,
    input: { goal: string; agents?: SpecialistAgentId[] },
  ): MultiAgentRunRecord {
    const goal = input.goal.trim().slice(0, 2000);
    if (!goal) throw new Error('Please enter a goal for the multi-agent team.');

    const configs = this.getConfigs(ownerKey);
    const configMap = new Map(configs.map((c) => [c.agentId, c]));
    const parallelAgents =
      Array.isArray(input.agents) && input.agents.length > 0
        ? input.agents.filter((id) => AGENT_BY_ID.has(id) && id !== 'planning' && id !== 'security' && id !== 'execution')
        : selectRelevantParallelAgents(goal, configs);

    const selectedAgents: SpecialistAgentId[] = [
      ...(configMap.get('planning')?.enabled ? (['planning'] as SpecialistAgentId[]) : []),
      ...parallelAgents,
      ...(configMap.get('security')?.enabled ? (['security'] as SpecialistAgentId[]) : []),
      ...(configMap.get('execution')?.enabled ? (['execution'] as SpecialistAgentId[]) : []),
    ];

    const run: MultiAgentRunRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      goal,
      status: 'RUNNING',
      selectedAgents,
      steps: [],
      handoffs: [],
      conflictResolution: null,
      securityVerdict: null,
      finalSummary: null,
      errorMessage: null,
      logs: [
        makeLog('coordinator', 'info', `Multi-agent team started (${selectedAgents.length} agents selected).`),
      ],
      startedAt: new Date().toISOString(),
      completedAt: null,
    };

    this.runs.unshift(run);
    this.runs = this.runs.slice(0, 100);
    this.flushToDisk();
    void this.syncRunBestEffort(run);

    const ctrl = new AbortController();
    this.activeControllers.set(run.id, ctrl);

    setImmediate(() => {
      void this.executeRun(run, parallelAgents, configMap, ctrl.signal);
    });

    return structuredClone(run);
  }

  private async executeRun(
    run: MultiAgentRunRecord,
    parallelAgents: SpecialistAgentId[],
    configMap: Map<SpecialistAgentId, AgentConfigurationRecord>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const contextBlock = this.brain.buildPromptContextBlock(run.ownerKey, run.goal);

      // Phase 1: Planning Agent
      let planOutput = '';
      if (configMap.get('planning')?.enabled) {
        const def = AGENT_BY_ID.get('planning')!;
        const pref = configMap.get('planning')!.providerPreference;
        run.logs.push(makeLog('planning', 'info', `Starting Planning Agent (${pref}).`));
        const step = await this.runSingleAgent({
          def,
          phase: 'plan',
          providerPref: pref,
          prompt: `User goal: ${run.goal}`,
          contextBlock,
          signal,
        });
        run.steps.push(step);
        planOutput = step.output;
        if (step.status !== 'COMPLETED') {
          run.logs.push(makeLog('planning', 'warn', step.error || 'Planning step did not complete.'));
        }
        this.flushToDisk();
      }
      if (signal.aborted) return;

      // Phase 2: Parallel specialist agents
      if (parallelAgents.length > 0) {
        run.logs.push(
          makeLog('coordinator', 'info', `Running ${parallelAgents.length} specialist agent(s) in parallel: ${parallelAgents.join(', ')}.`),
        );
        for (const id of parallelAgents) {
          run.handoffs.push({
            from: 'Planning Agent',
            to: AGENT_BY_ID.get(id)!.name,
            note: 'Shared authorized project context and decomposed goal.',
          });
        }
        const results = await Promise.allSettled(
          parallelAgents.map((id) => {
            const def = AGENT_BY_ID.get(id)!;
            const pref = configMap.get(id)?.providerPreference || 'auto';
            return this.runSingleAgent({
              def,
              phase: 'parallel',
              providerPref: pref,
              prompt: `User goal: ${run.goal}\n${planOutput ? `\nCoordinator plan:\n${planOutput}` : ''}`,
              contextBlock,
              signal,
            });
          }),
        );
        for (const res of results) {
          if (res.status === 'fulfilled') {
            run.steps.push(res.value);
          }
        }
        this.flushToDisk();
      }
      if (signal.aborted) return;

      const specialistDigest = run.steps
        .filter((s) => s.status === 'COMPLETED' && s.output)
        .map((s) => `[${s.agentName}]: ${s.output.slice(0, 500)}`)
        .join('\n\n');

      // Check if zero agents completed because of missing config
      if (!specialistDigest) {
        const needsConfig = run.steps.some((s) => s.status === 'NEEDS CONFIGURATION');
        run.status = needsConfig ? 'NEEDS CONFIGURATION' : 'FAILED';
        run.errorMessage = needsConfig
          ? 'Configure at least one AI provider key (or Hermes runtime) to run agents.'
          : run.steps.find((s) => s.error)?.error || 'No specialist agent produced a result.';
        run.completedAt = new Date().toISOString();
        run.logs.push(makeLog('coordinator', 'error', run.errorMessage));
        this.flushToDisk();
        void this.syncRunBestEffort(run);
        return;
      }

      // Phase 3a: Security Agent verification
      let securityNotes = '';
      if (configMap.get('security')?.enabled) {
        run.handoffs.push({
          from: 'Specialists',
          to: 'Security Agent',
          note: 'Review combined outputs for safety, approvals & conflicts.',
        });
        const secDef = AGENT_BY_ID.get('security')!;
        const secPref = configMap.get('security')!.providerPreference;
        const secStep = await this.runSingleAgent({
          def: secDef,
          phase: 'verify',
          providerPref: secPref,
          prompt: `Audit these specialist outputs for user goal "${run.goal}":\n\n${specialistDigest}`,
          contextBlock: '',
          signal,
        });
        run.steps.push(secStep);
        if (secStep.status === 'COMPLETED') {
          run.securityVerdict = parseSecurityVerdict(secStep.output);
          securityNotes = secStep.output;
        }
        this.flushToDisk();
      }
      if (signal.aborted) return;

      // Phase 3b: Execution Agent final verified synthesis & conflict resolution
      if (configMap.get('execution')?.enabled) {
        run.handoffs.push({
          from: 'Security Agent',
          to: 'Execution Agent',
          note: `Security verdict: ${run.securityVerdict || 'APPROVED'}`,
        });
        const execDef = AGENT_BY_ID.get('execution')!;
        const execPref = configMap.get('execution')!.providerPreference;
        const execStep = await this.runSingleAgent({
          def: execDef,
          phase: 'verify',
          providerPref: execPref,
          prompt: `Synthesize final verified answer for user goal "${run.goal}".\nSecurity review: ${securityNotes || 'Approved'}\n\nSpecialist outputs:\n${specialistDigest}`,
          contextBlock: '',
          signal,
        });
        run.steps.push(execStep);
        if (execStep.status === 'COMPLETED') {
          run.finalSummary = execStep.output;
          run.conflictResolution = 'Reconciled by Execution Agent after Security Agent review.';
        }
      } else {
        run.finalSummary = specialistDigest.slice(0, 1800);
      }

      run.status = 'COMPLETED';
      run.completedAt = new Date().toISOString();
      run.logs.push(makeLog('coordinator', 'info', 'Multi-agent collaboration completed successfully.'));
      this.flushToDisk();
      void this.syncRunBestEffort(run);
    } catch (err) {
      if (signal.aborted) return;
      run.status = 'FAILED';
      run.errorMessage = err instanceof Error ? err.message : 'Multi-agent run failed.';
      run.completedAt = new Date().toISOString();
      run.logs.push(makeLog('coordinator', 'error', run.errorMessage));
      this.flushToDisk();
      void this.syncRunBestEffort(run);
    } finally {
      this.activeControllers.delete(run.id);
    }
  }
}
