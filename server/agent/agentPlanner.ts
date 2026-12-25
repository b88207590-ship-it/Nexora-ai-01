import type { MultiBrainRouter } from '../ai/router.ts';
import { extractCityFallback, runWithCommonAdapter } from './agentTools.ts';
import {
  isSensitiveTool,
  permissionScopeForTool,
  type AgentPlannedStep,
  type AgentToolName,
} from './types.ts';

const VALID_TOOLS = new Set<AgentToolName>([
  'web_search',
  'weather_lookup',
  'news_digest',
  'market_snapshot',
  'synthesize',
  'save_memory',
  'external_action',
]);

export function detectSensitiveIntent(goal: string): {
  wantsMemoryWrite: boolean;
  wantsExternalAction: boolean;
} {
  const wantsMemoryWrite =
    /\b(remember|save\s+(this\s+)?(to\s+)?memory|store\s+(this\s+)?(in\s+)?memory|save\s+note|note\s+down)\b/i.test(
      goal,
    ) || /(గుర్తుపెట్టుకో|మెమొరీలో\s*సేవ్|సేవ్\s*చేయి|సేవ్\s*చెయ్)/.test(goal);
  const wantsExternalAction =
    /\b(send\s+(an?\s+)?email|email\s+|post\s+to|publish|delete\s+|remove\s+all|modify\s+settings|update\s+settings)\b/i.test(
      goal,
    ) || /(ఈమెయిల్\s*పంపు|మెయిల్\s*పంపు|డిలీట్\s*చేయి|సెట్టింగ్స్\s*మార్చు)/.test(goal);
  return { wantsMemoryWrite, wantsExternalAction };
}

export function buildDeterministicAgentPlan(goal: string): AgentPlannedStep[] {
  const lower = goal.toLowerCase();
  const steps: AgentPlannedStep[] = [];

  if (/\b(weather|temperature|forecast|rain|climate)\b/.test(lower) || /(వాతావరణం|వర్షం|ఎండ)/.test(goal)) {
    steps.push({
      title: 'Check live weather conditions',
      toolName: 'weather_lookup',
      toolInput: { city: extractCityFallback(goal) },
      requiresApproval: false,
      permissionScope: 'read',
    });
  }

  if (/\b(news|headlines|latest|updates|breaking)\b/.test(lower) || /(వార్తలు|న్యూస్)/.test(goal)) {
    const category = /telugu|తెలుగు/.test(lower)
      ? 'telugu'
      : /india|భారత్/.test(lower)
        ? 'india'
        : /tech|ai|టెక్/.test(lower)
          ? 'technology'
          : /business|economy|మార్కెట్/.test(lower)
            ? 'business'
            : /sport|cricket|క్రికెట్/.test(lower)
              ? 'sports'
              : 'world';
    steps.push({
      title: `Gather latest ${category} headlines`,
      toolName: 'news_digest',
      toolInput: { category },
      requiresApproval: false,
      permissionScope: 'read',
    });
  }

  if (/\b(stock|market|nifty|sensex|crypto|bitcoin|share|price|gold)\b/.test(lower) || /(స్టాక్|మార్కెట్|ధర|బంగారం)/.test(goal)) {
    steps.push({
      title: 'Fetch current market snapshot',
      toolName: 'market_snapshot',
      toolInput: {},
      requiresApproval: false,
      permissionScope: 'read',
    });
  }

  if (steps.length === 0 || /\b(research|search|find|compare|lookup|look\s+up|check)\b/.test(lower)) {
    steps.push({
      title: 'Research live web sources',
      toolName: 'web_search',
      toolInput: { query: goal.slice(0, 140) },
      requiresApproval: false,
      permissionScope: 'read',
    });
  }

  steps.push({
    title: 'Synthesize verified findings',
    toolName: 'synthesize',
    toolInput: {},
    requiresApproval: false,
    permissionScope: 'read',
  });

  const sensitive = detectSensitiveIntent(goal);
  if (sensitive.wantsMemoryWrite) {
    steps.push({
      title: 'Save summary to permanent memory',
      toolName: 'save_memory',
      toolInput: { category: 'agent_note' },
      requiresApproval: true,
      permissionScope: 'memory_write',
    });
  }
  if (sensitive.wantsExternalAction) {
    steps.push({
      title: 'Confirm and prepare sensitive external action',
      toolName: 'external_action',
      toolInput: { description: goal.slice(0, 280) },
      requiresApproval: true,
      permissionScope: 'external_action',
    });
  }

  return steps.slice(0, 6);
}

export function sanitizePlannedSteps(rawSteps: unknown, goal: string): AgentPlannedStep[] {
  if (!Array.isArray(rawSteps)) return buildDeterministicAgentPlan(goal);

  const sanitized: AgentPlannedStep[] = [];
  for (const item of rawSteps.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as {
      title?: unknown;
      toolName?: unknown;
      tool_name?: unknown;
      toolInput?: unknown;
      tool_input?: unknown;
    };
    const rawTool = String(obj.toolName ?? obj.tool_name ?? '').trim() as AgentToolName;
    if (!VALID_TOOLS.has(rawTool)) continue;
    const title = String(obj.title || rawTool).trim().slice(0, 120) || rawTool;
    const rawInput = obj.toolInput ?? obj.tool_input;
    const toolInput =
      rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
        ? (rawInput as Record<string, unknown>)
        : {};
    // Server always enforces approval requirements on sensitive tools regardless of model output
    const requiresApproval = isSensitiveTool(rawTool);
    sanitized.push({
      title,
      toolName: rawTool,
      toolInput,
      requiresApproval,
      permissionScope: permissionScopeForTool(rawTool),
    });
  }

  if (sanitized.length === 0) return buildDeterministicAgentPlan(goal);

  // Guarantee a final synthesis step if none was planned before sensitive actions
  if (!sanitized.some((s) => s.toolName === 'synthesize')) {
    const firstSensitiveIdx = sanitized.findIndex((s) => s.requiresApproval);
    const synth: AgentPlannedStep = {
      title: 'Synthesize verified findings',
      toolName: 'synthesize',
      toolInput: {},
      requiresApproval: false,
      permissionScope: 'read',
    };
    if (firstSensitiveIdx >= 0) {
      sanitized.splice(firstSensitiveIdx, 0, synth);
    } else {
      sanitized.push(synth);
    }
  }

  // Enforce sensitive approval gate if goal explicitly requested memory write / external action
  const sensitive = detectSensitiveIntent(goal);
  if (sensitive.wantsMemoryWrite && !sanitized.some((s) => s.toolName === 'save_memory')) {
    sanitized.push({
      title: 'Save summary to permanent memory',
      toolName: 'save_memory',
      toolInput: { category: 'agent_note' },
      requiresApproval: true,
      permissionScope: 'memory_write',
    });
  }
  if (sensitive.wantsExternalAction && !sanitized.some((s) => s.toolName === 'external_action')) {
    sanitized.push({
      title: 'Confirm and prepare sensitive external action',
      toolName: 'external_action',
      toolInput: { description: goal.slice(0, 280) },
      requiresApproval: true,
      permissionScope: 'external_action',
    });
  }

  return sanitized.slice(0, 6);
}

export async function planAgentTask(params: {
  goal: string;
  router: MultiBrainRouter;
  signal?: AbortSignal;
}): Promise<{ steps: AgentPlannedStep[]; providerId?: string; model?: string; plannerMode: 'ai' | 'deterministic' }> {
  const systemInstruction = `You are the NEXORA AI Task Planner. Break the user goal into 2 to 5 concise executable steps using ONLY these tools:
- web_search (toolInput: { query })
- weather_lookup (toolInput: { city })
- news_digest (toolInput: { category: "world"|"india"|"telugu"|"technology"|"business"|"sports" })
- market_snapshot (toolInput: { symbols?: string[] })
- synthesize (toolInput: {})
- save_memory (toolInput: { category, content? }) [SENSITIVE — always requires user approval]
- external_action (toolInput: { description }) [SENSITIVE — always requires user approval]

Return ONLY a raw JSON array of objects with keys: title, toolName, toolInput. No markdown fences or prose.`;

  const aiRes = await runWithCommonAdapter({
    router: params.router,
    systemInstruction,
    prompt: params.goal,
    signal: params.signal,
  });

  if (!aiRes.ok) {
    return {
      steps: buildDeterministicAgentPlan(params.goal),
      plannerMode: 'deterministic',
    };
  }

  try {
    const cleaned = aiRes.text
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const match = cleaned.match(/\[[\s\S]*\]/);
    if (!match) {
      return {
        steps: buildDeterministicAgentPlan(params.goal),
        providerId: aiRes.providerId,
        model: aiRes.model,
        plannerMode: 'deterministic',
      };
    }
    const parsed = JSON.parse(match[0]) as unknown;
    return {
      steps: sanitizePlannedSteps(parsed, params.goal),
      providerId: aiRes.providerId,
      model: aiRes.model,
      plannerMode: 'ai',
    };
  } catch {
    return {
      steps: buildDeterministicAgentPlan(params.goal),
      providerId: aiRes.providerId,
      model: aiRes.model,
      plannerMode: 'deterministic',
    };
  }
}
