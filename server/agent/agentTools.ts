import {
  fetchFullWeatherDashboard,
  fetchMarketSnapshot,
  fetchNewsFeed,
  performLiveWebSearch,
  type NewsCategory,
} from '../ai/hubServices.ts';
import type { MultiBrainRouter } from '../ai/router.ts';
import {
  isSensitiveTool,
  type AgentTaskRecord,
  type AgentTaskStep,
  type AgentToolName,
} from './types.ts';

export interface AgentToolExecutionResult {
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
  providerUsed?: string;
  modelUsed?: string;
  error?: string;
}

export const AGENT_TOOL_CATALOG: Array<{
  name: AgentToolName;
  permissionScope: 'read' | 'memory_write' | 'external_action';
  requiresApproval: boolean;
  description: string;
}> = [
  {
    name: 'web_search',
    permissionScope: 'read',
    requiresApproval: false,
    description: 'Search live web results using the existing NEXORA AI search service.',
  },
  {
    name: 'weather_lookup',
    permissionScope: 'read',
    requiresApproval: false,
    description: 'Fetch real-time weather conditions and forecast for a city.',
  },
  {
    name: 'news_digest',
    permissionScope: 'read',
    requiresApproval: false,
    description: 'Retrieve live headlines by category (world, india, telugu, technology, business, sports).',
  },
  {
    name: 'market_snapshot',
    permissionScope: 'read',
    requiresApproval: false,
    description: 'Fetch live/delayed market quotes for stocks, indices, or crypto symbols.',
  },
  {
    name: 'synthesize',
    permissionScope: 'read',
    requiresApproval: false,
    description: 'Synthesize gathered step outputs through the common NEXORA AI multi-provider adapter.',
  },
  {
    name: 'save_memory',
    permissionScope: 'memory_write',
    requiresApproval: true,
    description: 'Save a verified fact/summary to permanent user memory (requires explicit owner approval).',
  },
  {
    name: 'external_action',
    permissionScope: 'external_action',
    requiresApproval: true,
    description: 'Prepare an external action payload (requires explicit owner approval before dispatch).',
  },
];

const NEWS_CATEGORIES = new Set<NewsCategory>([
  'world',
  'india',
  'telugu',
  'technology',
  'business',
  'sports',
]);

function normalizeNewsCategory(raw: unknown): NewsCategory {
  if (typeof raw === 'string' && NEWS_CATEGORIES.has(raw as NewsCategory)) {
    return raw as NewsCategory;
  }
  return 'world';
}

export function extractCityFallback(goal: string): string {
  const m = goal.match(/\b(?:in|at|for)\s+([A-Za-z][A-Za-z\s]{1,30})/i);
  if (m?.[1]) {
    return m[1].replace(/\b(weather|forecast|news|today|tomorrow|please)\b/gi, '').trim() || 'Hyderabad';
  }
  if (/hyderabad|హైదరాబాద్/i.test(goal)) return 'Hyderabad';
  if (/vijayawada|విజయవాడ/i.test(goal)) return 'Vijayawada';
  if (/visakhapatnam|vizag|విశాఖ/i.test(goal)) return 'Visakhapatnam';
  if (/bengaluru|bangalore/i.test(goal)) return 'Bengaluru';
  if (/mumbai/i.test(goal)) return 'Mumbai';
  if (/delhi/i.test(goal)) return 'New Delhi';
  return 'Hyderabad';
}

export async function runWithCommonAdapter(params: {
  router: MultiBrainRouter;
  systemInstruction: string;
  prompt: string;
  signal?: AbortSignal;
}): Promise<{ ok: true; text: string; providerId: string; model: string } | { ok: false; error: string }> {
  let output = '';
  const outcome = await params.router.routeChatStream(
    {
      systemInstruction: params.systemInstruction,
      messages: [{ role: 'user', content: params.prompt }],
      responseStyle: 'concise',
      signal: params.signal,
    },
    {
      onDelta: (chunk) => {
        output += chunk;
      },
    },
  );
  if (!outcome.ok) {
    return { ok: false, error: outcome.message };
  }
  return {
    ok: true,
    text: output.trim(),
    providerId: outcome.providerId,
    model: outcome.model,
  };
}

export interface AgentToolContext {
  task: AgentTaskRecord;
  step: AgentTaskStep;
  priorOutputs: Array<{ title: string; toolName: AgentToolName; summary: string }>;
  router: MultiBrainRouter;
  signal?: AbortSignal;
  /** Optional hook invoked ONLY after explicit owner approval for save_memory. */
  onPersistApprovedMemory?: (params: {
    ownerKey: string;
    content: string;
    category: string;
  }) => Promise<{ ok: boolean; detail: string }>;
}

export async function executeAgentTool(ctx: AgentToolContext): Promise<AgentToolExecutionResult> {
  const { step, task, router, signal, priorOutputs } = ctx;
  const input = step.toolInput || {};

  // Defense-in-depth: refuse to execute sensitive tools unless explicitly approved
  if (isSensitiveTool(step.toolName)) {
    const approved = task.approvals.some(
      (a) => a.stepId === step.id && a.status === 'approved',
    );
    if (!approved) {
      return {
        ok: false,
        summary: 'Blocked: explicit owner approval is required before executing this sensitive action.',
        error: 'approval_required',
      };
    }
  }

  switch (step.toolName) {
    case 'web_search': {
      const query = String(input.query || task.goal).trim().slice(0, 160);
      const res = await performLiveWebSearch(query);
      if (!res.results.length) {
        return {
          ok: true,
          summary: `No live web results returned for "${query}".`,
          data: { query, count: 0, results: [] },
        };
      }
      const top = res.results.slice(0, 5);
      const summary = top
        .map((r, i) => `${i + 1}. ${r.title}${r.snippet ? ` — ${r.snippet.slice(0, 140)}` : ''} (${r.url})`)
        .join('\n');
      return {
        ok: true,
        summary,
        data: { query, count: top.length, results: top },
      };
    }

    case 'weather_lookup': {
      const city = String(input.city || extractCityFallback(task.goal)).trim().slice(0, 60);
      const data = await fetchFullWeatherDashboard(city);
      if (!data) {
        return {
          ok: false,
          summary: `Could not fetch live weather for "${city}".`,
          error: 'weather_unavailable',
        };
      }
      const today = data.daily?.[0];
      const summary = `${data.location.name}: ${Math.round(data.current.temperatureC)}°C (feels ${Math.round(data.current.feelsLikeC)}°C), ${data.current.condition}, humidity ${data.current.humidityPct}%, wind ${Math.round(data.current.windKmh)} km/h${today ? `. High ${Math.round(today.maxC)}°C / Low ${Math.round(today.minC)}°C, rain chance ${today.rainProbabilityPct}%` : ''}.`;
      return {
        ok: true,
        summary,
        data: {
          location: data.location.name,
          temperatureC: data.current.temperatureC,
          condition: data.current.condition,
          humidity: data.current.humidityPct,
          windKmh: data.current.windKmh,
        },
      };
    }

    case 'news_digest': {
      const category = normalizeNewsCategory(input.category);
      const query = typeof input.query === 'string' && input.query.trim() ? input.query.trim() : undefined;
      const feed = await fetchNewsFeed(category, query);
      if (!feed.articles.length) {
        return {
          ok: true,
          summary: `No headlines found for category "${category}".`,
          data: { category, count: 0, articles: [] },
        };
      }
      const top = feed.articles.slice(0, 5);
      const summary = top
        .map((a, i) => `${i + 1}. ${a.title} (${a.source})`)
        .join('\n');
      return {
        ok: true,
        summary,
        data: { category, count: top.length, articles: top },
      };
    }

    case 'market_snapshot': {
      const rawSymbols = Array.isArray(input.symbols)
        ? input.symbols.filter((s): s is string => typeof s === 'string').slice(0, 6)
        : undefined;
      const snap = await fetchMarketSnapshot(rawSymbols);
      if (!snap.quotes.length) {
        return {
          ok: false,
          summary: 'Market quotes are temporarily unavailable.',
          error: 'markets_unavailable',
        };
      }
      const summary = snap.quotes
        .slice(0, 6)
        .map((q) => {
          const price = typeof q.price === 'number' ? q.price.toFixed(2) : 'N/A';
          const pct = typeof q.changePercent === 'number' ? `${q.changePercent >= 0 ? '+' : ''}${q.changePercent.toFixed(2)}%` : '';
          return `${q.symbol} (${q.label}): ${q.currency} ${price} ${pct}`.trim();
        })
        .join('\n');
      return {
        ok: true,
        summary,
        data: { asOf: snap.fetchedAt, quotes: snap.quotes.slice(0, 6) },
      };
    }

    case 'synthesize': {
      const contextLines = priorOutputs.length
        ? priorOutputs.map((p, i) => `[Step ${i + 1}: ${p.title} (${p.toolName})]\n${p.summary}`).join('\n\n')
        : 'No external tool outputs were gathered.';
      const systemInstruction =
        'You are NEXORA AI Autonomous Agent. Reply concisely and clearly in the exact same language as the user goal (e.g., Telugu if the goal is in Telugu, English if in English). Ground every claim strictly in the provided step results. Never invent fake links, prices, or headlines. Never mention third-party AI brand names.';
      const prompt = `User Goal:\n${task.goal}\n\nCollected Tool Results:\n${contextLines}\n\nWrite the final actionable summary and clear next steps.`;
      const aiRes = await runWithCommonAdapter({
        router,
        systemInstruction,
        prompt,
        signal,
      });
      if (!aiRes.ok) {
        // Return grounded fallback summary so user still gets collected data
        return {
          ok: true,
          summary: `Collected results for "${task.goal}":\n\n${contextLines.slice(0, 2400)}`,
          data: { fallback: true, adapterError: aiRes.error },
        };
      }
      return {
        ok: true,
        summary: aiRes.text || contextLines.slice(0, 2000),
        providerUsed: aiRes.providerId,
        modelUsed: aiRes.model,
        data: { providerId: aiRes.providerId, model: aiRes.model },
      };
    }

    case 'save_memory': {
      const latestSynthesis =
        [...priorOutputs].reverse().find((p) => p.toolName === 'synthesize')?.summary ||
        priorOutputs.map((p) => p.summary).join('\n').slice(0, 800) ||
        task.goal;
      const content = String(input.content || latestSynthesis).trim().slice(0, 1200);
      const category = String(input.category || 'agent_note').trim().slice(0, 48);
      if (ctx.onPersistApprovedMemory) {
        const saved = await ctx.onPersistApprovedMemory({
          ownerKey: task.ownerKey,
          content,
          category,
        });
        return {
          ok: saved.ok,
          summary: saved.detail,
          data: { category, contentPreview: content.slice(0, 240) },
          error: saved.ok ? undefined : 'memory_write_failed',
        };
      }
      return {
        ok: true,
        summary: `Approved memory record queued: "${content.slice(0, 180)}" (connect Supabase keys + user sign-in to sync into public.user_memories).`,
        data: { category, contentPreview: content.slice(0, 240), syncedToSupabase: false },
      };
    }

    case 'external_action': {
      const actionDescription = String(input.description || step.title).trim().slice(0, 400);
      return {
        ok: true,
        summary: `Approved action prepared safely: "${actionDescription}". No unconfigured external webhook was fired automatically.`,
        data: { approvedAction: actionDescription, dispatched: false },
      };
    }

    default:
      return {
        ok: false,
        summary: `Unknown agent tool: ${String(step.toolName)}`,
        error: 'unknown_tool',
      };
  }
}
