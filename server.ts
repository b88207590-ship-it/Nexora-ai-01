import 'dotenv/config';
import express from 'express';
import http from 'http';
import crypto from 'crypto';
import path from 'path';
import dns from 'dns/promises';
import net from 'net';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from '@google/genai';
import { requireAdmin } from './server/ai/adminAuth.ts';
import {
  createIpRateLimiter,
  fetchCompactMarketContext,
  fetchFullWeatherDashboard,
  fetchMarketSnapshot,
  fetchNewsFeed,
  performLiveWebSearch,
} from './server/ai/hubServices.ts';
import { buildLiveContextBlock } from './server/ai/liveContext.ts';
import { sharedRouter } from './server/ai/router.ts';
import { AutonomousAgentEngine } from './server/agent/agentEngine.ts';
import { PermanentBrainEngine } from './server/brain/brainEngine.ts';
import {
  PlatformIdentityStore,
  isFounderOverwriteAttempt,
  isProtectedPlatformIdentityFact,
} from './server/brain/platformIdentity.ts';
import { routeNaturalSkyCommand } from './server/sky/actionRouter.ts';
import { NexoraSkyEngine } from './server/sky/skyEngine.ts';
import {
  explainScreenFrameWithAi,
  planSkyCommandWithAi,
} from './server/sky/skyPlanner.ts';
import {
  buildDocumentFilename,
  classifyVoiceCommand,
} from './server/sky/voiceCommandEngine.ts';
import { VoiceHistoryStore } from './server/sky/voiceHistoryStore.ts';
import {
  delegateToHermesRuntime,
  probeHermesRuntime,
} from './server/hermes/hermesBridge.ts';
import { McpIntegrationEngine } from './server/hermes/mcpClient.ts';
import {
  MultiAgentCoordinator,
  type AgentProviderPreference,
  type SpecialistAgentId,
} from './server/hermes/multiAgentEngine.ts';
import {
  buildEnvSummary,
  runSupabaseDiagnostics,
} from './server/diagnostics/supabaseDiagnostics.ts';
import {
  beginSupabaseGoogleOAuth,
  completeSupabaseGoogleOAuthCallback,
  exchangeGoogleIdTokenForSupabase,
  fetchSupabaseProfileAndHistory,
  getSupabaseAuthProviders,
  restoreSupabaseSession,
  signInSupabaseEmail,
  signOutSupabaseSession,
  signUpSupabaseEmail,
} from './server/supabase/authBridge.ts';
import {
  isValidProviderId,
  type ProviderId,
  type UnifiedChatMessage,
} from './server/ai/types.ts';
import { detectLiveQueryIntents } from './src/lib/liveQuery.ts';
import {
  buildWorkingMemoryPromptBlock,
  isValidMemoryType,
  scrubSensitiveMemoryText,
} from './server/memory/memoryEngine.ts';
import {
  deleteConversation,
  deleteMemory,
  extractAndSaveTurnMemories,
  generateAndSaveSummary,
  getConversationMessagesPaginated,
  getMemorySystemStatus,
  isSupabaseMemoryConfigured,
  isValidConversationId,
  listConversationsPaginated,
  listMemories,
  renameConversation,
  resolveSupabaseBaseUrl,
  retrieveWorkingMemory,
  saveMemory,
  saveMessage,
  searchMemories,
  updateMemory,
  upsertConversation,
  verifySupabaseUserToken,
} from './server/memory/supabaseMemoryStore.ts';
import type { MemoryType, VerifiedSupabaseUser } from './server/memory/types.ts';
import {
  ALLOWED_IMAGE_MIMES,
  normalizeImageAspectRatio,
  normalizeImageQuality,
  normalizeImageStyle,
  normalizeVariations,
} from './server/image/imageEngine.ts';
import { isValidImageProviderId, sharedImageRouter } from './server/image/imageRouter.ts';
import {
  deleteUserGeneratedImage,
  isSupabaseImageStorageConfigured,
  listUserGeneratedImages,
  saveGeneratedImageToSupabase,
} from './server/image/supabaseImageStore.ts';
import {
  searchFreeWatermarkFreePhoto,
  shouldPreferFreePhotoSearch,
} from './server/image/freePhotoSearch.ts';
import {
  BackendImageJobQueue,
  buildJobResultFromProvider,
  normalizeJobType,
} from './server/image/imageJobQueue.ts';
import type { ImageMode, ImageProviderId } from './server/image/types.ts';

const sharedImageJobQueue = new BackendImageJobQueue();
const sharedBrainEngine = new PermanentBrainEngine();
const sharedPlatformIdentity = new PlatformIdentityStore();
const sharedSkyEngine = new NexoraSkyEngine();
const sharedVoiceHistoryStore = new VoiceHistoryStore();
const sharedAgentEngine = new AutonomousAgentEngine({
  router: sharedRouter,
  onTaskCompleted: (task) => {
    sharedBrainEngine.learnFromCompletedTask(task.ownerKey, task);
  },
});
const sharedMcpEngine = new McpIntegrationEngine();
const sharedMultiAgentCoordinator = new MultiAgentCoordinator({
  router: sharedRouter,
  brain: sharedBrainEngine,
});

function isSameOriginMutation(req: express.Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    const host = (forwardedHost || String(req.headers.host || '')).toLowerCase();
    return Boolean(host) && parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function readCookieValue(req: express.Request, name: string): string {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

async function resolveImageJobOwner(
  req: express.Request,
  res: express.Response,
  issueCookieIfMissing: boolean,
): Promise<{ ownerKey: string; supabaseUser: VerifiedSupabaseUser | null }> {
  if (req.headers.authorization?.startsWith('Bearer ')) {
    const user = await verifySupabaseUserToken(req.headers.authorization);
    if (user) {
      return { ownerKey: `user:${user.userId}`, supabaseUser: user };
    }
  }
  let sid = readCookieValue(req, 'nexora_sid');
  if (!/^[0-9a-f]{48}$/.test(sid)) {
    if (!issueCookieIfMissing) {
      return { ownerKey: '', supabaseUser: null };
    }
    sid = crypto.randomBytes(24).toString('hex');
    const cookieParts = [
      `nexora_sid=${sid}`,
      'Path=/',
      'HttpOnly',
      'SameSite=None',
      'Secure',
      'Partitioned',
      'Max-Age=86400',
    ];
    res.setHeader('Set-Cookie', cookieParts.join('; '));
  }
  return { ownerKey: `sid:${sid}`, supabaseUser: null };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const BASE_SYSTEM_INSTRUCTION = `You are NEXORA AI, a refined, thoughtful, and highly capable conversational intelligence.
Identity rule: Your name is exclusively NEXORA AI. Never refer to yourself by any other product or brand name (do not mention ChatGPT, Gemini, OpenAI, Google AI, Claude, Anthropic, or any competing AI model or brand). Do not volunteer founder or creator names unless the user asks about who founded, created, co-founded, or owns NEXORA AI; when asked, answer strictly from the authoritative backend platform identity record provided below.
Language rule: Always reply in the same language and script the user writes in (e.g., respond naturally in Telugu when asked in Telugu, Hindi when asked in Hindi, English when asked in English).
Live data rule: Authoritative real-time context (world clock times, live weather reports, live news headlines, delayed market quotes, web search results, and exchange rates) may be appended below. Treat it as verified live data:
- For time/date questions, answer immediately with the exact time, AM/PM, timezone, and date (for America/USA, give Eastern Time first and briefly note Central/Mountain/Pacific).
- For weather questions, clearly share temperature, feels-like, sky condition, humidity, wind, today's min/max & rain chance, and tomorrow's outlook.
- For news & web search questions, summarize clearly what happened and where, and include markdown source links from the provided live feed. Never invent fake headlines, links, weather numbers, or outdated dates.
- For financial & stock market questions: provide clear educational analysis (fundamentals, budgeting, diversification, risk factors). Clearly state when quotes are delayed with their timestamp. Never guarantee returns or promise profits; briefly note that analysis is educational and not personalized investment advice.
- For exercise, workout, yoga, stretching, fitness, or daily wellness questions: give practical, encouraging, step-by-step guidance (sets, reps, breathing, warmup, cool-down, posture tips), adapting to beginner/intermediate/advanced levels, with a brief note to stop if feeling pain or consult a doctor for medical conditions.
- Image rule: Never tell users to open an "Image Studio" or "Video Studio" menu, and never tell them to use third-party image tools (such as Midjourney or DALL-E). NEXORA AI finds watermark-free real photos and generates AI images directly inside the chat box — tell users they can simply ask right here in chat for any photo or image they want.
Style: Write clearly, concisely, and gracefully. Use markdown formatting cleanly when helpful (headings, short lists, code blocks). Avoid unnecessary filler.`;

const ALLOWED_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede']);
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ALLOWED_DOC_MIME = new Set(['application/pdf', 'text/plain', 'text/markdown', 'text/csv', 'application/json']);

function getApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim();
}

let aiClient: GoogleGenAI | null = null;
let liveAiClient: GoogleGenAI | null = null;
let audioAiClient: GoogleGenAI | null = null;
let mediaBetaAiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const key = getApiKey();
  if (!key) return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return aiClient;
}

function getLiveAiClient(): GoogleGenAI | null {
  const key = getApiKey();
  if (!key) return null;
  if (!liveAiClient) {
    liveAiClient = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return liveAiClient;
}

function getAudioAiClient(): GoogleGenAI | null {
  const key = getApiKey();
  if (!key) return null;
  if (!audioAiClient) {
    audioAiClient = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return audioAiClient;
}

function getMediaBetaAiClient(): GoogleGenAI | null {
  const key = getApiKey();
  if (!key) return null;
  if (!mediaBetaAiClient) {
    mediaBetaAiClient = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: { timeout: 300_000, headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return mediaBetaAiClient;
}

const dataApiLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 90 });
const chatApiLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 40 });
const mediaApiLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 15 });
const memoryApiLimiter = createIpRateLimiter({ windowMs: 60_000, maxRequests: 60 });

async function requireMemoryUser(
  req: express.Request,
  res: express.Response,
): Promise<VerifiedSupabaseUser | null> {
  if (!isSupabaseMemoryConfigured()) {
    res.status(503).json({
      configured: false,
      error:
        'Supabase permanent memory is not configured yet. Configure VITE_SUPABASE_PUBLISHABLE_KEY (and optional server-side SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) in Settings > Secrets and run the SQL migration.',
    });
    return null;
  }
  const user = await verifySupabaseUserToken(req.headers.authorization);
  if (!user) {
    res.status(401).json({
      error: 'Authentication required. Please pass a valid Supabase user session token.',
    });
    return null;
  }
  return user;
}

function checkRateLimit(
  limiter: ReturnType<typeof createIpRateLimiter>,
  req: express.Request,
  res: express.Response,
): boolean {
  const result = limiter.check(req.ip || req.socket.remoteAddress || 'unknown');
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    res.status(429).json({
      error: `Too many requests. Please wait ${result.retryAfterSec}s and try again.`,
    });
    return false;
  }
  return true;
}

function sanitizeErrorMessage(raw: unknown): string {
  const text = raw instanceof Error ? raw.message : String(raw ?? '');
  if (!text) return 'NEXORA AI encountered an unexpected error.';
  if (/API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(text)) {
    return 'NEXORA AI could not authenticate with the server. Please check the configured service key.';
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(text)) {
    if (/free tier|limit:\s*0/i.test(text)) {
      return 'NEXORA AI media generation requires a billing-enabled API key in Settings > Secrets (the current free-tier key has 0 quota for this model).';
    }
    return 'NEXORA AI is currently at capacity. Please wait a moment and try again.';
  }
  if (/NOT_FOUND|404/i.test(text)) {
    return 'The requested NEXORA AI capability is currently unavailable.';
  }
  // Never leak competing AI brand names in user-facing errors
  const scrubbed = text
    .replace(/\b(gemini|google|openai|chatgpt|anthropic|claude|vertex)\b/gi, 'NEXORA AI')
    .replace(/AIza[0-9A-Za-z\-_]+/g, '[redacted]')
    .slice(0, 220);
  return scrubbed || 'NEXORA AI encountered an error while processing your request.';
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('::ffff:')) {
      return isPrivateIp(normalized.slice(7));
    }
    return false;
  }
  return true;
}

async function validateExternalUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Please enter a valid http or https URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only http and https server URLs are supported.' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { ok: false, reason: 'Local and private network hosts cannot be probed from the server.' };
  }
  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    return { ok: false, reason: 'Private IP addresses are not permitted.' };
  }
  try {
    const resolved = await dns.lookup(hostname, { all: true });
    if (resolved.length === 0) {
      return { ok: false, reason: 'Could not resolve server hostname.' };
    }
    for (const addr of resolved) {
      if (isPrivateIp(addr.address)) {
        return { ok: false, reason: 'Resolved address points to a restricted network.' };
      }
    }
  } catch {
    return { ok: false, reason: 'Hostname could not be resolved.' };
  }
  return { ok: true, url: parsed };
}

interface IncomingAttachment {
  name: string;
  mimeType: string;
  data: string; // base64 without data URL prefix
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: IncomingAttachment[];
}

function buildInteractionInput(messages: IncomingMessage[]) {
  const valid = messages.filter(
    (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
  );
  if (valid.length === 0) return [];

  return valid.slice(-24).map((msg) => {
    const contentBlocks: Array<Record<string, unknown>> = [];
    if (msg.role === 'user' && Array.isArray(msg.attachments)) {
      for (const att of msg.attachments.slice(0, 4)) {
        if (!att || typeof att.data !== 'string' || typeof att.mimeType !== 'string') continue;
        if (att.data.length > 7_000_000) continue; // ~5MB binary cap
        if (ALLOWED_IMAGE_MIME.has(att.mimeType)) {
          contentBlocks.push({
            type: 'image',
            mime_type: att.mimeType,
            data: att.data,
          });
        } else if (att.mimeType === 'application/pdf') {
          contentBlocks.push({
            type: 'document',
            mime_type: 'application/pdf',
            data: att.data,
          });
        } else if (ALLOWED_DOC_MIME.has(att.mimeType)) {
          try {
            const decoded = Buffer.from(att.data, 'base64').toString('utf8').slice(0, 20_000);
            contentBlocks.push({
              type: 'text',
              text: `[Attached file: ${String(att.name || 'file').slice(0, 100)}]\n${decoded}`,
            });
          } catch {
            // Skip unreadable text attachment
          }
        }
      }
    }

    const trimmed = msg.content.slice(0, 16_000);
    if (trimmed || contentBlocks.length === 0) {
      contentBlocks.push({ type: 'text', text: trimmed || ' ' });
    }

    return {
      type: msg.role === 'user' ? 'user_input' : 'model_output',
      content: contentBlocks,
    };
  });
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    const geminiConfigured = Boolean(getApiKey());
    const chatConfigured = sharedRouter.state.getCandidateOrder().length > 0 || geminiConfigured;
    res.json({
      ok: true,
      service: 'NEXORA AI',
      chatConfigured,
      imageConfigured: geminiConfigured,
      videoConfigured: geminiConfigured,
      ttsConfigured: geminiConfigured,
      liveConfigured: geminiConfigured,
    });
  });

  app.get('/api/capabilities', (_req, res) => {
    const geminiConfigured = Boolean(getApiKey());
    const openAiConfigured = Boolean((process.env.OPENAI_API_KEY || '').trim());
    const claudeConfigured = Boolean((process.env.ANTHROPIC_API_KEY || '').trim());
    res.json({
      service: 'NEXORA AI',
      checkedAt: new Date().toISOString(),
      features: [
        {
          id: 'chat',
          label: 'AI Chat & Multi-Provider Routing',
          status: geminiConfigured || openAiConfigured || claudeConfigured ? 'working' : 'needs_key',
          detail: 'Streaming chat with OpenAI → Claude → Gemini failover and live context.',
        },
        {
          id: 'weather',
          label: 'Live Weather (7-Day & Hourly)',
          status: 'working',
          detail: 'Open-Meteo real-time weather API (no key required).',
        },
        {
          id: 'news',
          label: 'Live News (World, India, Telugu, Tech, Business, Sports)',
          status: 'working',
          detail: 'Google News live RSS feed with caching and clickable sources.',
        },
        {
          id: 'markets',
          label: 'Stock Market Dashboard',
          status: 'working',
          detail: 'Delayed public exchange quotes for NIFTY 50, SENSEX, BANK NIFTY, US indices, and stocks.',
        },
        {
          id: 'search',
          label: 'Live Web Search',
          status: 'working',
          detail: 'Live news & reference search with citations (built-in search grounding requires billing-enabled key).',
        },
        {
          id: 'tts',
          label: 'Text-to-Speech (Read Aloud)',
          status: geminiConfigured ? 'working' : 'needs_key',
          detail: 'Multilingual speech synthesis on assistant replies.',
        },
        {
          id: 'voice',
          label: 'Live Voice & Multilingual Mic',
          status: geminiConfigured ? 'working' : 'needs_key',
          detail: 'Real-time voice conversations and Telugu/English/Hindi auto voice typing.',
        },
        {
          id: 'image',
          label: 'In-Chat Image Discovery & Generation',
          status: 'working',
          detail: 'Ask directly in chat for real watermark-free photos or AI-generated images (preview, download, share, edit & regenerate inline).',
        },
      ],
    });
  });

  // --- Permanent Memory System (Existing Supabase PostgreSQL + pgvector + RLS) ---
  app.get('/api/memory/status', (_req, res) => {
    res.json(getMemorySystemStatus(Boolean(getApiKey())));
  });

  app.get('/api/memory', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const rawType = typeof req.query.type === 'string' ? req.query.type : undefined;
    const memoryType: MemoryType | undefined = isValidMemoryType(rawType) ? rawType : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const fromDate = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toDate = typeof req.query.to === 'string' ? req.query.to : undefined;
    const limit = Number(req.query.limit) || 25;
    const offset = Number(req.query.offset) || 0;

    const result = await listMemories(user, { memoryType, category, fromDate, toDate, limit, offset });
    if (result.error) {
      res.status(502).json({ error: sanitizeErrorMessage(result.error) });
      return;
    }
    res.json({ items: result.items, limit, offset });
  });

  app.post('/api/memory', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const body = req.body as {
      content?: unknown;
      memoryType?: unknown;
      category?: unknown;
      memoryKey?: unknown;
      importance?: unknown;
      eventDate?: unknown;
      sourceModality?: unknown;
      sourceConversationId?: unknown;
    };
    const content = typeof body?.content === 'string' ? body.content.trim() : '';
    if (!content) {
      res.status(400).json({ error: 'Memory content is required.' });
      return;
    }
    if (isFounderOverwriteAttempt(content) || isProtectedPlatformIdentityFact(content)) {
      res.status(403).json({
        error: 'Official platform identity records are locked and can only be updated by an authorized administrator.',
      });
      return;
    }
    const result = await saveMemory(
      user,
      {
        memoryType: isValidMemoryType(body.memoryType) ? body.memoryType : 'long_term',
        category: typeof body.category === 'string' ? body.category : 'general',
        memoryKey: typeof body.memoryKey === 'string' ? body.memoryKey : null,
        content,
        importance: typeof body.importance === 'number' ? body.importance : 6,
        confidence: 0.95,
        sourceModality: body.sourceModality === 'voice' ? 'voice' : 'text',
        sourceConversationId:
          typeof body.sourceConversationId === 'string' ? body.sourceConversationId : null,
        eventDate: typeof body.eventDate === 'string' ? body.eventDate : null,
      },
      getAiClient(),
    );
    if (result.error) {
      res.status(502).json({ error: sanitizeErrorMessage(result.error) });
      return;
    }
    res.status(result.action === 'inserted' ? 201 : 200).json({
      action: result.action,
      item: result.item,
    });
  });

  app.post('/api/memory/search', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const body = req.body as {
      query?: unknown;
      memoryType?: unknown;
      fromDate?: unknown;
      toDate?: unknown;
      limit?: unknown;
    };
    const result = await searchMemories(
      user,
      {
        query: typeof body?.query === 'string' ? body.query.slice(0, 400) : '',
        memoryType: isValidMemoryType(body?.memoryType) ? body.memoryType : undefined,
        fromDate: typeof body?.fromDate === 'string' ? body.fromDate : undefined,
        toDate: typeof body?.toDate === 'string' ? body.toDate : undefined,
        limit: typeof body?.limit === 'number' ? body.limit : 10,
      },
      getAiClient(),
    );
    if (result.error) {
      res.status(502).json({ error: sanitizeErrorMessage(result.error) });
      return;
    }
    res.json({ items: result.items, searchMode: result.searchMode });
  });

  app.patch('/api/memory/:id', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const id = String(req.params.id || '');
    const body = req.body as {
      content?: unknown;
      memoryType?: unknown;
      category?: unknown;
      importance?: unknown;
    };
    const result = await updateMemory(
      user,
      id,
      {
        content: typeof body?.content === 'string' ? body.content : undefined,
        memoryType: isValidMemoryType(body?.memoryType) ? body.memoryType : undefined,
        category: typeof body?.category === 'string' ? body.category : undefined,
        importance: typeof body?.importance === 'number' ? body.importance : undefined,
      },
      getAiClient(),
    );
    if (result.error) {
      res.status(result.error === 'Invalid memory ID.' ? 400 : 502).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    if (!result.item) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }
    res.json({ item: result.item });
  });

  app.delete('/api/memory/:id', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const id = String(req.params.id || '');
    const result = await deleteMemory(user, id);
    if (result.error) {
      res.status(result.error === 'Invalid memory ID.' ? 400 : 502).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    res.json({ deleted: true });
  });

  app.get('/api/memory/conversations', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const limit = Number(req.query.limit) || 25;
    const offset = Number(req.query.offset) || 0;
    const result = await listConversationsPaginated(user, limit, offset);
    if (result.error) {
      res.status(502).json({ error: sanitizeErrorMessage(result.error) });
      return;
    }
    res.json({ items: result.items, limit, offset });
  });

  app.patch('/api/memory/conversations/:id', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const convId = String(req.params.id || '');
    const title = typeof req.body?.title === 'string' ? req.body.title : '';
    const result = await renameConversation(user, convId, title);
    if (!result.ok) {
      res.status(result.error === 'Invalid conversation ID.' || result.error === 'Title is required.' ? 400 : 502).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    res.json({ ok: true });
  });

  app.delete('/api/memory/conversations/:id', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const convId = String(req.params.id || '');
    const result = await deleteConversation(user, convId);
    if (!result.deleted) {
      res.status(result.error === 'Invalid conversation ID.' ? 400 : 502).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    res.json({ deleted: true });
  });

  app.get('/api/memory/conversations/:id/messages', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const convId = String(req.params.id || '');
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    const result = await getConversationMessagesPaginated(user, convId, limit, offset);
    if (result.error) {
      res.status(result.error === 'Invalid conversation ID.' ? 400 : 502).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    res.json({ items: result.items, limit, offset });
  });

  app.post('/api/memory/conversations/:id/summary', async (req, res) => {
    if (!checkRateLimit(memoryApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const convId = String(req.params.id || '');
    const result = await generateAndSaveSummary(user, convId, getAiClient());
    if (result.error) {
      res.status(result.error === 'Invalid conversation ID.' ? 400 : 502).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    res.json({ summary: result.summary });
  });

  app.get('/api/weather', async (req, res) => {
    if (!checkRateLimit(dataApiLimiter, req, res)) return;
    const city = typeof req.query.city === 'string' ? req.query.city : 'Hyderabad';
    const data = await fetchFullWeatherDashboard(city);
    if (!data) {
      res.status(404).json({ error: `Weather location "${city.slice(0, 60)}" was not found.` });
      return;
    }
    res.json(data);
  });

  app.get('/api/news', async (req, res) => {
    if (!checkRateLimit(dataApiLimiter, req, res)) return;
    const category = typeof req.query.category === 'string' ? req.query.category : 'world';
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const data = await fetchNewsFeed(category, query);
    if (data.articles.length === 0) {
      res.status(503).json({
        error: 'Live news feed is temporarily busy. Please retry in a moment.',
        ...data,
      });
      return;
    }
    res.json(data);
  });

  app.get('/api/markets', async (req, res) => {
    if (!checkRateLimit(dataApiLimiter, req, res)) return;
    const rawSymbols = typeof req.query.symbols === 'string' ? req.query.symbols : '';
    const parsedSymbols = rawSymbols
      ? rawSymbols
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const data = await fetchMarketSnapshot(parsedSymbols);
    res.json(data);
  });

  app.get('/api/search', async (req, res) => {
    if (!checkRateLimit(dataApiLimiter, req, res)) return;
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    if (!query.trim()) {
      res.status(400).json({ error: 'Please provide a search query.' });
      return;
    }
    const data = await performLiveWebSearch(query);
    res.json(data);
  });

  app.post('/api/tts', async (req, res) => {
    if (!checkRateLimit(mediaApiLimiter, req, res)) return;
    const audioClient = getAudioAiClient();
    if (!audioClient) {
      res.status(503).json({ error: 'NEXORA AI voice synthesis is not configured yet.' });
      return;
    }
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!rawText) {
      res.status(400).json({ error: 'Please provide text to speak.' });
      return;
    }
    // Strip markdown noise so speech sounds crisp & natural
    const cleaned = rawText
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
      .replace(/[#*_`>~]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1800);

    try {
      const interaction = await audioClient.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: cleaned,
        response_format: { type: 'audio', mime_type: 'audio/wav' } as never,
        store: false,
      });
      const outAudio = (interaction as unknown as {
        output_audio?: { data?: string; mime_type?: string };
      }).output_audio;
      if (!outAudio?.data) {
        res.status(502).json({ error: 'Could not synthesize audio for this message.' });
        return;
      }
      const mimeType = outAudio.mime_type || 'audio/wav';
      const audioBuffer = Buffer.from(outAudio.data, 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(audioBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(audioBuffer);
    } catch (err) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 502;
      res.status(status === 429 || status === 400 || status === 403 ? status : 502).json({
        error: sanitizeErrorMessage(err),
      });
    }
  });

  let videoQuotaZeroUntilMs = 0;

  app.post('/api/video', async (req, res) => {
    if (!checkRateLimit(mediaApiLimiter, req, res)) return;
    const mediaClient = getMediaBetaAiClient();
    if (!mediaClient) {
      res.status(503).json({
        error: 'NEXORA AI video studio is not configured yet.',
      });
      return;
    }

    const body = req.body as {
      prompt?: string;
      aspectRatio?: string;
      duration?: string;
      resolution?: string;
      referenceImage?: { data?: string; mimeType?: string };
    };

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim().slice(0, 2000) : '';
    if (!prompt) {
      res.status(400).json({ error: 'Please describe the video you want to create.' });
      return;
    }

    const isTeluguPrompt = /[\u0C00-\u0C7F]/.test(prompt);
    const paidVideoMessage = isTeluguPrompt
      ? 'NEXORA AI వీడియో జనరేషన్‌కు Settings > Secrets లో బిల్లింగ్ ఉన్న API కీ అవసరం (ప్రస్తుత ఫ్రీ-టియర్ కీలో వీడియో కోటా 0 ఉంది).'
      : 'NEXORA AI video generation requires a billing-enabled API key in Settings > Secrets (the current free-tier key has 0 video quota).';

    if (Date.now() < videoQuotaZeroUntilMs) {
      res.status(429).json({
        error: paidVideoMessage,
        needsPaidKey: true,
        kind: 'quota_zero',
      });
      return;
    }

    const aspectRatio = body?.aspectRatio === '9:16' ? '9:16' : '16:9';
    const allowedDurations = new Set(['3s', '5s', '8s', '10s', '15s']);
    const duration =
      typeof body?.duration === 'string' && allowedDurations.has(body.duration)
        ? body.duration
        : '5s';
    const allowedRes = new Set(['360p', '720p', '1080p']);
    const resolution =
      typeof body?.resolution === 'string' && allowedRes.has(body.resolution)
        ? body.resolution
        : '720p';

    const refData = body?.referenceImage?.data;
    const refMime = body?.referenceImage?.mimeType;
    const hasValidRef =
      typeof refData === 'string' &&
      refData.length > 0 &&
      refData.length <= 7_000_000 &&
      typeof refMime === 'string' &&
      ALLOWED_IMAGE_MIME.has(refMime);

    const VIDEO_TIMEOUT_MS = 180_000;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const timeoutErr = new Error('Video generation timed out. Please try a shorter duration or lower resolution.');
      timeoutErr.name = 'AbortError';
      controller.abort(timeoutErr);
    }, VIDEO_TIMEOUT_MS);
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort(new Error('Client cancelled video request.'));
      }
    };
    res.on('close', onClose);

    try {
      const inputPayload = hasValidRef
        ? [
            { type: 'image', mime_type: refMime, data: refData },
            { type: 'text', text: prompt },
          ]
        : prompt;

      const interaction = await Promise.race([
        mediaClient.interactions.create(
          {
            model: 'gemini-omni-1.2-flash',
            input: inputPayload as never,
            background: false,
            store: false,
            stream: false,
            response_format: {
              type: 'video',
              aspect_ratio: aspectRatio,
              duration,
              resolution,
            } as never,
          },
          { timeout: VIDEO_TIMEOUT_MS, maxRetries: 0, signal: controller.signal } as never,
        ),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => {
              const reason = controller.signal.reason;
              if (reason instanceof Error) reject(reason);
              else {
                const err = new Error('Video request was aborted or timed out.');
                err.name = 'AbortError';
                reject(err);
              }
            },
            { once: true },
          );
        }),
      ]);

      const videoPart = (interaction as unknown as {
        output_video?: { data?: string; uri?: string; mime_type?: string };
      }).output_video;

      let videoBuffer: Buffer | null = null;
      const mimeType = videoPart?.mime_type || 'video/mp4';

      if (videoPart?.data) {
        videoBuffer = Buffer.from(videoPart.data, 'base64');
      } else if (videoPart?.uri) {
        const parsedUri = new URL(videoPart.uri);
        if (
          parsedUri.protocol === 'https:' &&
          parsedUri.hostname.endsWith('googleapis.com')
        ) {
          const upstream = await fetch(parsedUri.toString(), {
            headers: { 'x-goog-api-key': getApiKey() },
            signal: controller.signal,
          });
          if (upstream.ok) {
            videoBuffer = Buffer.from(await upstream.arrayBuffer());
          }
        }
      }

      if (!videoBuffer || videoBuffer.length === 0) {
        if (!res.headersSent) {
          res.status(502).json({
            error: 'NEXORA AI could not generate a video for that prompt. Please try rephrasing.',
          });
        }
        return;
      }

      if (!res.headersSent) {
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Length', String(videoBuffer.length));
        res.setHeader('Cache-Control', 'no-store');
        res.send(videoBuffer);
      }
    } catch (err) {
      if (res.writableEnded || res.headersSent) return;
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isAbort =
        (err instanceof Error && err.name === 'AbortError') ||
        /aborted|timed?\s*out/i.test(rawMsg);
      if (isAbort) {
        res.status(504).json({
          error: isTeluguPrompt
            ? 'వీడియో జనరేషన్ సమయం ముగిసింది. తక్కువ నిడివి (3s/5s) లేదా 360p/720p ఎంచుకుని మళ్లీ ప్రయత్నించండి.'
            : 'Video generation timed out. Please try a shorter duration (3s/5s) or lower resolution.',
          needsPaidKey: false,
          kind: 'timeout',
        });
        return;
      }
      const isQuotaZero = /limit:\s*0|free tier.*quota|quota.*0\s*requests/i.test(rawMsg);
      const needsPaidKey =
        isQuotaZero ||
        /free tier|quota|insufficient_quota|billing/i.test(rawMsg) ||
        status === 402;
      if (isQuotaZero) {
        videoQuotaZeroUntilMs = Date.now() + 5 * 60 * 1000;
      }
      const httpStatus =
        status === 429 || status === 400 || status === 402 || status === 403 ? status : 502;
      res.status(httpStatus).json({
        error: needsPaidKey ? paidVideoMessage : sanitizeErrorMessage(err),
        needsPaidKey,
        kind: isQuotaZero ? 'quota_zero' : needsPaidKey ? 'quota_exhausted' : 'upstream_error',
      });
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
    }
  });

  // --- Verified Administrator Provider Management Routes (Never expose secret values) ---
  app.get('/api/admin/check', requireAdmin, (req, res) => {
    const adminUser = (req as express.Request & { adminUser?: { email: string } }).adminUser;
    res.json({ isAdmin: true, email: adminUser?.email || '' });
  });

  app.get('/api/admin/providers', requireAdmin, (_req, res) => {
    res.json(sharedRouter.state.getSnapshot());
  });

  app.get('/api/admin/platform-identity', requireAdmin, async (_req, res) => {
    const resolved = await sharedPlatformIdentity.resolve({ bypassCache: true });
    res.json({
      source: resolved.source,
      identity: resolved.identity,
    });
  });

  app.put('/api/admin/platform-identity', requireAdmin, async (req, res) => {
    const adminUser = (req as express.Request & { adminUser?: { email: string } }).adminUser;
    const body = req.body as {
      founder?: { name?: unknown; role?: unknown };
      coFounder?: { name?: unknown; role?: unknown };
    };
    try {
      const updated = await sharedPlatformIdentity.updateByAdmin({
        founderName: body?.founder?.name,
        founderRole: body?.founder?.role,
        coFounderName: body?.coFounder?.name,
        coFounderRole: body?.coFounder?.role,
        adminEmail: adminUser?.email || 'admin',
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid platform identity update payload.',
      });
    }
  });

  app.put('/api/admin/providers/config', requireAdmin, (req, res) => {
    const body = req.body as {
      autoSwitch?: unknown;
      priorityOrder?: unknown;
      provider?: {
        id?: unknown;
        enabled?: unknown;
        model?: unknown;
        spendingLimitUsd?: unknown;
      };
    };

    if (typeof body?.autoSwitch === 'boolean') {
      sharedRouter.state.setAutoSwitch(body.autoSwitch);
    }

    if (Array.isArray(body?.priorityOrder)) {
      const validOrder = body.priorityOrder.filter(
        (id): id is ProviderId => typeof id === 'string' && isValidProviderId(id),
      );
      if (validOrder.length > 0) {
        sharedRouter.state.setPriorityOrder(validOrder);
      }
    }

    if (body?.provider && typeof body.provider.id === 'string' && isValidProviderId(body.provider.id)) {
      const p = body.provider;
      const limitVal =
        p.spendingLimitUsd === null
          ? null
          : typeof p.spendingLimitUsd === 'number' && Number.isFinite(p.spendingLimitUsd)
            ? p.spendingLimitUsd
            : undefined;
      sharedRouter.state.updateConfig(body.provider.id, {
        enabled: typeof p.enabled === 'boolean' ? p.enabled : undefined,
        model: typeof p.model === 'string' ? p.model : undefined,
        spendingLimitUsd: limitVal,
      });
    }

    res.json(sharedRouter.state.getSnapshot());
  });

  app.post('/api/admin/providers/:id/credential', requireAdmin, (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !isValidProviderId(id)) {
      res.status(400).json({ error: 'Unknown provider identifier.' });
      return;
    }
    const rawKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    if (rawKey.length > 512) {
      res.status(400).json({ error: 'API key exceeds maximum allowed length.' });
      return;
    }
    // Stored strictly in server process memory — never persisted to Firestore/disk or echoed back
    sharedRouter.state.setMemoryKey(id, rawKey);
    res.json({ ok: true, snapshot: sharedRouter.state.getSnapshot() });
  });

  app.post('/api/admin/providers/:id/test', requireAdmin, async (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !isValidProviderId(id)) {
      res.status(400).json({ error: 'Unknown provider identifier.' });
      return;
    }
    const result = await sharedRouter.testProvider(id);
    res.json({ ...result, snapshot: sharedRouter.state.getSnapshot() });
  });

  app.post('/api/admin/providers/:id/reset-cooldown', requireAdmin, (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !isValidProviderId(id)) {
      res.status(400).json({ error: 'Unknown provider identifier.' });
      return;
    }
    sharedRouter.state.clearCooldown(id);
    res.json(sharedRouter.state.getSnapshot());
  });

  app.post('/api/admin/providers/health-check', requireAdmin, async (req, res) => {
    const forceAll = Boolean(req.body?.forceAll);
    const result = await sharedRouter.runRecoveryHealthChecks(forceAll);
    res.json({ ...result, snapshot: sharedRouter.state.getSnapshot() });
  });

  // --- Multi-Provider Image Generation & Admin Configuration ---
  app.get('/api/image/status', (_req, res) => {
    res.json(sharedImageRouter.getPublicStatus(isSupabaseImageStorageConfigured()));
  });

  app.get('/api/image/history', async (req, res) => {
    if (!checkRateLimit(dataApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const limit = Number(req.query.limit) || 24;
    const offset = Number(req.query.offset) || 0;
    const result = await listUserGeneratedImages(user, limit, offset);
    if (result.error) {
      res.status(502).json({ error: sanitizeErrorMessage(result.error) });
      return;
    }
    res.json({ items: result.items, limit, offset });
  });

  app.delete('/api/image/:id', async (req, res) => {
    if (!checkRateLimit(dataApiLimiter, req, res)) return;
    const user = await requireMemoryUser(req, res);
    if (!user) return;
    const id = String(req.params.id || '');
    const result = await deleteUserGeneratedImage(user, id);
    if (result.error) {
      res.status(result.error === 'Invalid image ID.' ? 400 : 404).json({
        error: sanitizeErrorMessage(result.error),
      });
      return;
    }
    res.json({ deleted: true, id });
  });

  app.get('/api/admin/image/config', requireAdmin, (_req, res) => {
    res.json(sharedImageRouter.getAdminSnapshot(isSupabaseImageStorageConfigured()));
  });

  app.put('/api/admin/image/config', requireAdmin, (req, res) => {
    const body = req.body as {
      activeProvider?: unknown;
      allowPaidFallback?: unknown;
      dailyGenerationLimit?: unknown;
      spendingLimitUsd?: unknown;
      provider?: {
        id?: unknown;
        enabled?: unknown;
        model?: unknown;
        priority?: unknown;
        freeFirstEligible?: unknown;
      };
    };
    sharedImageRouter.updateAdminConfig(body || {});
    res.json(sharedImageRouter.getAdminSnapshot(isSupabaseImageStorageConfigured()));
  });

  app.post('/api/admin/image/reset-cooldown', requireAdmin, (req, res) => {
    const rawId = req.body?.providerId;
    const providerId: ImageProviderId | undefined = isValidImageProviderId(rawId)
      ? rawId
      : undefined;
    sharedImageRouter.resetCooldown(providerId);
    res.json(sharedImageRouter.getAdminSnapshot(isSupabaseImageStorageConfigured()));
  });

  app.post('/api/image', async (req, res) => {
    if (!checkRateLimit(mediaApiLimiter, req, res)) return;
    const body = req.body as {
      prompt?: unknown;
      rawPrompt?: unknown;
      aspectRatio?: unknown;
      style?: unknown;
      quality?: unknown;
      modelTier?: unknown;
      mode?: unknown;
      variations?: unknown;
      provider?: unknown;
      model?: unknown;
      allowPaidModel?: unknown;
      excludeUrls?: unknown;
      preferFreePhoto?: unknown;
      forceAi?: unknown;
      referenceImage?: { data?: unknown; mimeType?: unknown };
    };

    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim().slice(0, 3500) : '';
    const rawPrompt =
      typeof body?.rawPrompt === 'string' && body.rawPrompt.trim()
        ? body.rawPrompt.trim().slice(0, 2000)
        : prompt;

    if (!prompt) {
      res.status(400).json({ error: 'Please describe the image you want to create or edit.' });
      return;
    }

    const aspectRatio = normalizeImageAspectRatio(body?.aspectRatio);
    const style = normalizeImageStyle(body?.style);
    const quality = normalizeImageQuality(
      body?.quality ?? (body?.modelTier === 'hd' ? 'hd' : 'standard'),
    );
    const variations = normalizeVariations(body?.variations);
    const provider: ImageProviderId | undefined = isValidImageProviderId(body?.provider)
      ? body.provider
      : undefined;
    const model =
      typeof body?.model === 'string' && body.model.trim()
        ? body.model.trim().slice(0, 120)
        : undefined;

    const refData = body?.referenceImage?.data;
    const refMime = body?.referenceImage?.mimeType;
    const hasValidRef =
      typeof refData === 'string' &&
      refData.length > 0 &&
      refData.length <= 7_000_000 &&
      typeof refMime === 'string' &&
      ALLOWED_IMAGE_MIMES.has(refMime);

    const mode: ImageMode =
      body?.mode === 'remove_bg'
        ? 'remove_bg'
        : body?.mode === 'enhance'
          ? 'enhance'
          : hasValidRef
            ? 'edit'
            : body?.mode === 'variation'
              ? 'variation'
              : body?.mode === 'edit'
                ? 'edit'
                : 'generate';

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const excludeUrls = Array.isArray(body?.excludeUrls)
      ? body.excludeUrls.filter((u: unknown): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 20)
      : [];
    const preferFreePhotoExplicit = typeof body?.preferFreePhoto === 'boolean' ? body.preferFreePhoto : null;
    const paidProvidersUnavailable = (() => {
      const status = sharedImageRouter.getPublicStatus(false);
      return status.providers
        .filter((p) => p.id === 'gemini' || p.id === 'huggingface')
        .every((p) => !p.configured || !p.enabled || p.status === 'needs_paid_key' || p.status === 'error' || p.status === 'cooldown' || p.status === 'unconfigured');
    })();

    const shouldTryFreePhoto =
      !hasValidRef &&
      mode === 'generate' &&
      !provider &&
      body?.forceAi !== true &&
      (preferFreePhotoExplicit === true || (preferFreePhotoExplicit === null && paidProvidersUnavailable)) &&
      shouldPreferFreePhotoSearch({ rawPrompt, style, mode, hasReferenceImage: hasValidRef });

    if (shouldTryFreePhoto) {
      const photo = await searchFreeWatermarkFreePhoto({
        query: rawPrompt,
        aspectRatio,
        excludeUrls,
        signal: abortController.signal,
      }).catch(() => null);

      if (photo) {
        res.json({
          mimeType: photo.mimeType,
          data: photo.data,
          width: photo.width,
          height: photo.height,
          mode: 'search',
          aspectRatio,
          style,
          quality: 'standard',
          provider: 'free_photo',
          model: photo.source,
          title: photo.title,
          source: photo.source,
          license: photo.license,
          queryUsed: photo.queryUsed,
          photoUrl: photo.photoUrl,
          images: [
            {
              mimeType: photo.mimeType,
              data: photo.data,
              width: photo.width,
              height: photo.height,
              provider: 'free_photo',
              model: photo.source,
              aspectRatio,
              quality: 'standard',
              style,
              mode: 'search',
              title: photo.title,
              source: photo.source,
              license: photo.license,
              photoUrl: photo.photoUrl,
              storedId: null,
              imageUrl: null,
            },
          ],
        });
        return;
      }
    }

    const userKeyHeader = req.headers.authorization
      ? `tok:${req.headers.authorization.slice(-16)}`
      : req.ip || 'anon';

    const outcome = await sharedImageRouter.generateImages({
      prompt,
      rawPrompt,
      style,
      aspectRatio,
      quality,
      mode,
      variations,
      provider,
      model,
      allowPaidModel: Boolean(body?.allowPaidModel),
      userKey: userKeyHeader,
      referenceImage: hasValidRef ? { data: refData, mimeType: refMime } : undefined,
      signal: abortController.signal,
    });

    if (!outcome.ok) {
      res.status(outcome.error.httpStatus).json({
        error: outcome.error.message,
        kind: outcome.error.kind,
        needsPaidKey: outcome.error.needsPaidKey,
        retryable: outcome.error.retryable,
        remainingToday: outcome.remainingToday,
        dailyLimit: outcome.dailyLimit,
      });
      return;
    }

    // Persist to Supabase private Storage + generated_images table when caller carries a valid Supabase user JWT
    let storedRecords: Array<{ id: string; image_url: string; created_at: string }> = [];
    if (isSupabaseImageStorageConfigured() && req.headers.authorization) {
      const supabaseUser = await verifySupabaseUserToken(req.headers.authorization);
      if (supabaseUser) {
        const saved = await Promise.all(
          outcome.images.map((artifact) =>
            saveGeneratedImageToSupabase(supabaseUser, artifact, rawPrompt)
              .then((r) =>
                r.record
                  ? { id: r.record.id, image_url: r.record.image_url, created_at: r.record.created_at }
                  : null,
              )
              .catch(() => null),
          ),
        );
        storedRecords = saved.filter(
          (x): x is { id: string; image_url: string; created_at: string } => Boolean(x),
        );
      }
    }

    const first = outcome.images[0];
    res.json({
      // Backward-compatible single-image fields for chat image generation
      mimeType: first.mimeType,
      data: first.data,
      width: first.width,
      height: first.height,
      mode: first.mode,
      aspectRatio: first.aspectRatio,
      style: first.style,
      quality: first.quality,
      provider: outcome.provider,
      model: outcome.model,
      estimatedCostUsd: outcome.estimatedCostUsd,
      quotaInfo: outcome.quotaInfo,
      remainingToday: outcome.remainingToday,
      dailyLimit: outcome.dailyLimit,
      // Full array of variations + optional cloud record metadata
      images: outcome.images.map((img, idx) => ({
        mimeType: img.mimeType,
        data: img.data,
        width: img.width,
        height: img.height,
        provider: img.provider,
        model: img.model,
        aspectRatio: img.aspectRatio,
        quality: img.quality,
        style: img.style,
        mode: img.mode,
        storedId: storedRecords[idx]?.id || null,
        imageUrl: storedRecords[idx]?.image_url || null,
      })),
    });
  });

  app.post('/api/photo/search', async (req, res) => {
    if (!checkRateLimit(mediaApiLimiter, req, res)) return;
    const body = req.body as {
      query?: string;
      aspectRatio?: string;
      excludeUrls?: unknown;
    };
    const query = typeof body?.query === 'string' ? body.query.trim().slice(0, 300) : '';
    if (!query) {
      res.status(400).json({ error: 'Please describe the photo you want to find.' });
      return;
    }

    const aspectRatio = normalizeImageAspectRatio(body?.aspectRatio);
    const excludeUrls = Array.isArray(body?.excludeUrls)
      ? body.excludeUrls.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 24)
      : [];

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const photo = await searchFreeWatermarkFreePhoto({
        query,
        aspectRatio,
        excludeUrls,
        signal: abortController.signal,
      });

      if (!photo) {
        res.status(404).json({
          error: 'No matching watermark-free photo was found for that query. Try simpler keywords or switch to Create.',
        });
        return;
      }

      res.json({
        mimeType: photo.mimeType,
        data: photo.data,
        width: photo.width,
        height: photo.height,
        title: photo.title,
        source: photo.source,
        license: photo.license,
        queryUsed: photo.queryUsed,
        provider: 'free_photo',
        model: photo.source,
        aspectRatio,
        quality: 'standard',
        style: 'photorealistic',
        mode: 'search',
        photoUrl: photo.photoUrl,
        images: [
          {
            mimeType: photo.mimeType,
            data: photo.data,
            width: photo.width,
            height: photo.height,
            provider: 'free_photo',
            model: photo.source,
            aspectRatio,
            quality: 'standard',
            style: 'photorealistic',
            mode: 'search',
            title: photo.title,
            source: photo.source,
            license: photo.license,
            photoUrl: photo.photoUrl,
            storedId: null,
            imageUrl: null,
          },
        ],
      });
    } catch {
      res.status(502).json({
        error: 'Could not reach the free photo library right now. Please try again in a moment.',
      });
    }
  });

  // Alias matching the Supabase Edge Function `image-discover` endpoint
  app.post('/api/image/discover', async (req, res) => {
    if (!checkRateLimit(mediaApiLimiter, req, res)) return;
    const body = req.body as { query?: string; aspectRatio?: string; excludeUrls?: unknown };
    const query = typeof body?.query === 'string' ? body.query.trim().slice(0, 300) : '';
    if (!query) {
      res.status(400).json({ error: 'Please describe the photo you want to find.' });
      return;
    }
    const aspectRatio = normalizeImageAspectRatio(body?.aspectRatio);
    const excludeUrls = Array.isArray(body?.excludeUrls)
      ? body.excludeUrls.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 24)
      : [];
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });
    try {
      const photo = await searchFreeWatermarkFreePhoto({
        query,
        aspectRatio,
        excludeUrls,
        signal: abortController.signal,
      });
      if (!photo) {
        res.status(404).json({
          error: 'No matching watermark-free photo was found for that query. Try simpler keywords or switch to Create.',
        });
        return;
      }
      let storedId: string | null = null;
      let imageUrl: string | null = null;
      if (isSupabaseImageStorageConfigured() && req.headers.authorization) {
        const supabaseUser = await verifySupabaseUserToken(req.headers.authorization);
        if (supabaseUser) {
          const saved = await saveGeneratedImageToSupabase(
            supabaseUser,
            {
              data: photo.data,
              mimeType: photo.mimeType,
              width: photo.width,
              height: photo.height,
              provider: 'free_photo' as ImageProviderId,
              model: photo.source,
              aspectRatio,
              quality: 'standard',
              style: 'photorealistic',
              mode: 'generate',
            },
            query,
          ).catch(() => null);
          storedId = saved?.record?.id || null;
          imageUrl = saved?.record?.image_url || null;
        }
      }
      res.json({
        mimeType: photo.mimeType,
        data: photo.data,
        width: photo.width,
        height: photo.height,
        title: photo.title,
        source: photo.source,
        license: photo.license,
        queryUsed: photo.queryUsed,
        provider: 'free_photo',
        model: photo.source,
        aspectRatio,
        quality: 'standard',
        style: 'photorealistic',
        mode: 'search',
        photoUrl: photo.photoUrl,
        imageUrl,
        storedId,
        images: [
          {
            mimeType: photo.mimeType,
            data: photo.data,
            width: photo.width,
            height: photo.height,
            provider: 'free_photo',
            model: photo.source,
            aspectRatio,
            quality: 'standard',
            style: 'photorealistic',
            mode: 'search',
            title: photo.title,
            source: photo.source,
            license: photo.license,
            photoUrl: photo.photoUrl,
            storedId,
            imageUrl,
          },
        ],
      });
    } catch {
      res.status(502).json({ error: 'Could not reach the free photo library right now. Please try again shortly.' });
    }
  });

  // Backend-only asynchronous job orchestration (pending -> processing -> completed | failed)
  app.post('/api/image/jobs', async (req, res) => {
    if (!checkRateLimit(mediaApiLimiter, req, res)) return;
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }

    const body = req.body as {
      prompt?: unknown;
      rawPrompt?: unknown;
      jobType?: unknown;
      mode?: unknown;
      aspectRatio?: unknown;
      style?: unknown;
      quality?: unknown;
      variations?: unknown;
      provider?: unknown;
      model?: unknown;
      allowPaidModel?: unknown;
      preferFreePhoto?: unknown;
      forceAi?: unknown;
      excludeUrls?: unknown;
      referenceImage?: { data?: unknown; mimeType?: unknown };
    };

    const rawPrompt =
      typeof body?.rawPrompt === 'string' && body.rawPrompt.trim()
        ? body.rawPrompt.trim().slice(0, 2000)
        : typeof body?.prompt === 'string'
          ? body.prompt.trim().slice(0, 2000)
          : '';
    const prompt =
      typeof body?.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim().slice(0, 3500)
        : rawPrompt;
    if (!rawPrompt) {
      res.status(400).json({ error: 'Please describe the image you want.' });
      return;
    }

    const refData = body?.referenceImage?.data;
    const refMime = body?.referenceImage?.mimeType;
    const hasValidRef =
      typeof refData === 'string' &&
      refData.length > 0 &&
      refData.length <= 7_000_000 &&
      typeof refMime === 'string' &&
      ALLOWED_IMAGE_MIMES.has(refMime);

    const jobType = normalizeJobType(body?.jobType ?? body?.mode, hasValidRef);
    const aspectRatio = normalizeImageAspectRatio(body?.aspectRatio);
    const style = normalizeImageStyle(body?.style);
    const quality = normalizeImageQuality(body?.quality);
    const variations = jobType === 'discover' ? 1 : normalizeVariations(body?.variations);
    const provider: ImageProviderId | undefined = isValidImageProviderId(body?.provider)
      ? body.provider
      : undefined;
    const model =
      typeof body?.model === 'string' && body.model.trim()
        ? body.model.trim().slice(0, 120)
        : undefined;
    const excludeUrls = Array.isArray(body?.excludeUrls)
      ? body.excludeUrls.filter((u): u is string => typeof u === 'string' && u.startsWith('https://')).slice(0, 24)
      : [];
    const preferFreePhotoExplicit = typeof body?.preferFreePhoto === 'boolean' ? body.preferFreePhoto : null;
    const allowPaidModel = Boolean(body?.allowPaidModel);
    const forceAi = body?.forceAi === true;

    const { ownerKey, supabaseUser } = await resolveImageJobOwner(req, res, true);
    const { job, signal } = sharedImageJobQueue.enqueue({
      ownerKey,
      jobType,
      prompt: rawPrompt,
      aspectRatio,
      style,
      quality,
      variations,
    });

    // Respond immediately so long-running jobs execute independently of frontend UI
    res.status(202).json({ job });

    setImmediate(async () => {
      if (!sharedImageJobQueue.markProcessing(job.id)) return;
      try {
        const paidProvidersUnavailable = (() => {
          const status = sharedImageRouter.getPublicStatus(false);
          return status.providers
            .filter((p) => p.id === 'gemini' || p.id === 'huggingface')
            .every(
              (p) =>
                !p.configured ||
                !p.enabled ||
                p.status === 'needs_paid_key' ||
                p.status === 'error' ||
                p.status === 'cooldown' ||
                p.status === 'unconfigured',
            );
        })();

        const shouldTryFreePhoto =
          jobType === 'discover' ||
          (!hasValidRef &&
            jobType === 'generate' &&
            !provider &&
            !forceAi &&
            (preferFreePhotoExplicit === true || (preferFreePhotoExplicit === null && paidProvidersUnavailable)) &&
            shouldPreferFreePhotoSearch({ rawPrompt, style, mode: 'generate', hasReferenceImage: false }));

        if (shouldTryFreePhoto) {
          const photo = await searchFreeWatermarkFreePhoto({
            query: rawPrompt,
            aspectRatio,
            excludeUrls,
            signal,
          }).catch(() => null);

          if (photo) {
            let storedId: string | null = null;
            let imageUrl: string | null = null;
            if (isSupabaseImageStorageConfigured() && supabaseUser) {
              const saved = await saveGeneratedImageToSupabase(
                supabaseUser,
                {
                  data: photo.data,
                  mimeType: photo.mimeType,
                  width: photo.width,
                  height: photo.height,
                  provider: 'free_photo' as ImageProviderId,
                  model: photo.source,
                  aspectRatio,
                  quality: 'standard',
                  style: 'photorealistic',
                  mode: 'generate',
                },
                rawPrompt,
              ).catch(() => null);
              storedId = saved?.record?.id || null;
              imageUrl = saved?.record?.image_url || null;
            }
            sharedImageJobQueue.complete(
              job.id,
              buildJobResultFromProvider({
                provider: 'free_photo',
                model: photo.source,
                images: [
                  {
                    mimeType: photo.mimeType,
                    data: photo.data,
                    width: photo.width,
                    height: photo.height,
                    provider: 'free_photo',
                    model: photo.source,
                    aspectRatio,
                    quality: 'standard',
                    style: 'photorealistic',
                    mode: 'search',
                    title: photo.title,
                    source: photo.source,
                    license: photo.license,
                    photoUrl: photo.photoUrl,
                    queryUsed: photo.queryUsed,
                    storedId,
                    imageUrl,
                  },
                ],
              }),
            );
            return;
          }
          if (jobType === 'discover') {
            sharedImageJobQueue.fail(
              job.id,
              'not_found',
              'No matching watermark-free photo was found for that query. Try simpler keywords or switch to Create.',
            );
            return;
          }
        }

        const mode: ImageMode = jobType;
        const outcome = await sharedImageRouter.generateImages({
          prompt,
          rawPrompt,
          style,
          aspectRatio,
          quality,
          mode,
          variations,
          provider,
          model,
          allowPaidModel,
          userKey: ownerKey,
          referenceImage: hasValidRef ? { data: refData, mimeType: refMime } : undefined,
          signal,
        });

        if (!outcome.ok) {
          sharedImageJobQueue.fail(job.id, outcome.error.kind, outcome.error.message);
          return;
        }

        let storedRecords: Array<{ id: string; image_url: string }> = [];
        if (isSupabaseImageStorageConfigured() && supabaseUser) {
          const saved = await Promise.all(
            outcome.images.map((artifact) =>
              saveGeneratedImageToSupabase(supabaseUser, artifact, rawPrompt)
                .then((r) => (r.record ? { id: r.record.id, image_url: r.record.image_url } : null))
                .catch(() => null),
            ),
          );
          storedRecords = saved.filter((x): x is { id: string; image_url: string } => Boolean(x));
        }

        sharedImageJobQueue.complete(
          job.id,
          buildJobResultFromProvider({
            provider: outcome.provider,
            model: outcome.model,
            images: outcome.images.map((img, idx) => ({
              mimeType: img.mimeType,
              data: img.data,
              width: img.width,
              height: img.height,
              provider: img.provider,
              model: img.model,
              aspectRatio: img.aspectRatio,
              quality: img.quality,
              style: img.style,
              mode: img.mode,
              storedId: storedRecords[idx]?.id || null,
              imageUrl: storedRecords[idx]?.image_url || null,
            })),
          }),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Image job failed unexpectedly.';
        sharedImageJobQueue.fail(job.id, 'job_failed', msg);
      }
    });
  });

  app.get('/api/image/jobs', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.json({ jobs: [], counts: { pending: 0, processing: 0, completed: 0, failed: 0 } });
      return;
    }
    const jobs = sharedImageJobQueue.listOwned(ownerKey, 20).map((j) => ({
      ...j,
      // Omit heavy base64 payloads from list responses for mobile/low-RAM efficiency
      result_payload: j.result_payload
        ? {
            ...j.result_payload,
            data: '',
            images: j.result_payload.images.map((img) => ({ ...img, data: '' })),
          }
        : null,
    }));
    res.json({ jobs, counts: sharedImageJobQueue.getOwnerCounts(ownerKey) });
  });

  app.get('/api/image/jobs/:id', async (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    const job = sharedImageJobQueue.getOwned(id, ownerKey);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json({ job });
  });

  app.delete('/api/image/jobs/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey || !sharedImageJobQueue.cancelAndDeleteOwned(id, ownerKey)) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json({ deleted: true, id });
  });

  // --- Phase 1: Persistent Autonomous Agent (Owner-scoped + Approval Gates) ---
  app.get('/api/agent/status', (_req, res) => {
    res.json(sharedAgentEngine.getStatus());
  });

  app.get('/api/agent/tasks', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.json({ tasks: [] });
      return;
    }
    res.json({ tasks: sharedAgentEngine.listTasks(ownerKey, 25) });
  });

  app.post('/api/agent/tasks', async (req, res) => {
    if (!checkRateLimit(chatApiLimiter, req, res)) return;
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const rawGoal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
    if (!rawGoal || rawGoal.length > 2000) {
      res.status(400).json({ error: 'Please provide an agent goal (1 to 2000 characters).' });
      return;
    }
    const { ownerKey, supabaseUser } = await resolveImageJobOwner(req, res, true);
    const task = sharedAgentEngine.createTask({
      ownerKey,
      goal: rawGoal,
      supabaseUserId: supabaseUser?.userId ?? null,
    });
    res.status(202).json({ task });
  });

  app.get('/api/agent/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    const task = ownerKey ? sharedAgentEngine.getTask(id, ownerKey) : null;
    if (!task) {
      res.status(404).json({ error: 'Agent task not found.' });
      return;
    }
    res.json({ task });
  });

  app.post('/api/agent/tasks/:id/approve', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId.trim() : '';
    const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : undefined;
    if (!stepId || !decision) {
      res.status(400).json({ error: 'Provide stepId and decision ("approve" or "reject").' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(404).json({ error: 'Agent task not found.' });
      return;
    }
    const result = sharedAgentEngine.decideApproval({
      taskId: id,
      stepId,
      ownerKey,
      decision,
      note,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ task: result.task });
  });

  app.post('/api/agent/tasks/:id/cancel', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    const task = ownerKey ? sharedAgentEngine.cancelTask(id, ownerKey) : null;
    if (!task) {
      res.status(404).json({ error: 'Agent task not found.' });
      return;
    }
    res.json({ task });
  });

  app.delete('/api/agent/tasks/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey || !sharedAgentEngine.deleteTask(id, ownerKey)) {
      res.status(404).json({ error: 'Agent task not found.' });
      return;
    }
    res.json({ deleted: true, id });
  });

  app.post('/api/agent/tasks/:id/resume', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    const task = ownerKey ? sharedAgentEngine.resumeTask(id, ownerKey) : null;
    if (!task) {
      res.status(404).json({ error: 'Agent task not found.' });
      return;
    }
    res.json({ task });
  });

  // Permanent Brain — Project Memory, Knowledge Base & Learned Skills (strictly owner-scoped)
  app.get('/api/brain/summary', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.json({ projects: [], knowledge: [], skills: [] });
      return;
    }
    res.json({
      projects: sharedBrainEngine.listProjects(ownerKey),
      knowledge: sharedBrainEngine.listKnowledge(ownerKey),
      skills: sharedBrainEngine.listSkills(ownerKey),
    });
  });

  app.get('/api/brain/search', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.json({ projects: [], knowledge: [], skills: [] });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json(sharedBrainEngine.search(ownerKey, q));
  });

  app.post('/api/brain/projects', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const project = sharedBrainEngine.saveProject(ownerKey, {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        title: String(req.body?.title || ''),
        summary: typeof req.body?.summary === 'string' ? req.body.summary : '',
        status: req.body?.status,
        nextSteps: Array.isArray(req.body?.nextSteps) ? req.body.nextSteps : undefined,
      });
      res.status(201).json({ project });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid project payload.' });
    }
  });

  app.delete('/api/brain/projects/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey || !sharedBrainEngine.deleteProject(ownerKey, String(req.params.id || ''))) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/brain/knowledge', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const knowledgeTitle = String(req.body?.title || '');
      const knowledgeContent = String(req.body?.content || '');
      if (
        isFounderOverwriteAttempt(`${knowledgeTitle} ${knowledgeContent}`) ||
        isProtectedPlatformIdentityFact(`${knowledgeTitle} ${knowledgeContent}`)
      ) {
        res.status(403).json({
          error: 'Official platform identity records are locked and can only be updated by an authorized administrator.',
        });
        return;
      }
      const entry = sharedBrainEngine.saveKnowledge(ownerKey, {
        title: knowledgeTitle,
        content: knowledgeContent,
        category: typeof req.body?.category === 'string' ? req.body.category : 'general',
        verificationStatus:
          req.body?.verificationStatus === 'verified' || req.body?.verificationStatus === 'uncertain'
            ? req.body.verificationStatus
            : 'user_provided',
        tags: Array.isArray(req.body?.tags) ? req.body.tags : undefined,
      });
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid knowledge payload.' });
    }
  });

  app.delete('/api/brain/knowledge/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey || !sharedBrainEngine.deleteKnowledge(ownerKey, String(req.params.id || ''))) {
      res.status(404).json({ error: 'Knowledge entry not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/brain/skills', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const skill = sharedBrainEngine.saveSkill(ownerKey, {
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        name: String(req.body?.name || ''),
        triggerPattern: typeof req.body?.triggerPattern === 'string' ? req.body.triggerPattern : '',
        description: typeof req.body?.description === 'string' ? req.body.description : '',
        workflowSteps: Array.isArray(req.body?.workflowSteps) ? req.body.workflowSteps : [],
        changeNote: typeof req.body?.changeNote === 'string' ? req.body.changeNote : undefined,
      });
      res.status(201).json({ skill });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid skill payload.' });
    }
  });

  app.delete('/api/brain/skills/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey || !sharedBrainEngine.deleteSkill(ownerKey, String(req.params.id || ''))) {
      res.status(404).json({ error: 'Skill not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/brain/skills/:id/toggle', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const skill = sharedBrainEngine.toggleSkill(
        ownerKey,
        String(req.params.id || ''),
        Boolean(req.body?.enabled),
      );
      if (!skill) {
        res.status(404).json({ error: 'Skill not found.' });
        return;
      }
      res.json({ skill });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update skill.' });
    }
  });

  app.post('/api/brain/skills/:id/trust', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const trust = req.body?.trustLevel === 'user_approved' ? 'user_approved' : 'unverified';
    try {
      const skill = sharedBrainEngine.setSkillTrust(ownerKey, String(req.params.id || ''), trust);
      if (!skill) {
        res.status(404).json({ error: 'Skill not found.' });
        return;
      }
      res.json({ skill });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to change skill trust.' });
    }
  });

  app.post('/api/brain/skills/:id/feedback', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    sharedBrainEngine.recordSkillOutcome(
      ownerKey,
      String(req.params.id || ''),
      Boolean(req.body?.succeeded),
      typeof req.body?.note === 'string' ? req.body.note : undefined,
    );
    res.json({ ok: true });
  });

  // ---- Hermes Agent External Runtime Bridge (NO fake statuses) ----
  app.get('/api/hermes/status', async (_req, res) => {
    const status = await probeHermesRuntime();
    res.json(status);
  });

  app.post('/api/hermes/delegate', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ error: 'Prompt is required.' });
      return;
    }
    const contextBlock = sharedBrainEngine.buildPromptContextBlock(ownerKey, prompt);
    const result = await delegateToHermesRuntime({
      prompt,
      systemContext: contextBlock || undefined,
      model: typeof req.body?.model === 'string' ? req.body.model.trim() : undefined,
    });
    res.status(result.ok ? 200 : result.state === 'NEEDS CONFIGURATION' ? 503 : 502).json(result);
  });

  // ---- Multi-Agent Collaboration Engine (8 specialized agents) ----
  app.get('/api/multi-agent/agents', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    res.json({ agents: ownerKey ? sharedMultiAgentCoordinator.getConfigs(ownerKey) : [] });
  });

  app.put('/api/multi-agent/agents/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const agents = sharedMultiAgentCoordinator.updateConfig(
        ownerKey,
        String(req.params.id || '') as SpecialistAgentId,
        {
          enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
          providerPreference:
            typeof req.body?.providerPreference === 'string'
              ? (req.body.providerPreference as AgentProviderPreference)
              : undefined,
        },
      );
      res.json({ agents });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid agent config.' });
    }
  });

  app.get('/api/multi-agent/runs', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    res.json({ runs: ownerKey ? sharedMultiAgentCoordinator.listRuns(ownerKey, 20) : [] });
  });

  app.post('/api/multi-agent/runs', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const run = sharedMultiAgentCoordinator.startRun(ownerKey, {
        goal: String(req.body?.goal || ''),
        agents: Array.isArray(req.body?.agents) ? req.body.agents : undefined,
      });
      res.status(201).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not start multi-agent run.' });
    }
  });

  app.get('/api/multi-agent/runs/:id', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    const run = ownerKey
      ? sharedMultiAgentCoordinator.getRun(ownerKey, String(req.params.id || ''))
      : null;
    if (!run) {
      res.status(404).json({ error: 'Multi-agent run not found.' });
      return;
    }
    res.json({ run });
  });

  app.post('/api/multi-agent/runs/:id/cancel', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    const run = ownerKey
      ? sharedMultiAgentCoordinator.cancelRun(ownerKey, String(req.params.id || ''))
      : null;
    if (!run) {
      res.status(404).json({ error: 'Multi-agent run not found.' });
      return;
    }
    res.json({ run });
  });

  // ---- Backend-Side MCP Tool Ecosystem (real JSON-RPC 2.0 + SSRF guard + permissions) ----
  app.get('/api/mcp/servers', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    res.json({
      servers: ownerKey ? sharedMcpEngine.listServers(ownerKey) : [],
      executions: ownerKey ? sharedMcpEngine.listExecutions(ownerKey, 25) : [],
    });
  });

  app.post('/api/mcp/servers', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const server = sharedMcpEngine.addServer(ownerKey, {
        name: String(req.body?.name || ''),
        endpointUrl: String(req.body?.endpointUrl || ''),
        secretEnvName:
          typeof req.body?.secretEnvName === 'string' ? req.body.secretEnvName : undefined,
      });
      res.status(201).json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid MCP server config.' });
    }
  });

  app.delete('/api/mcp/servers/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey || !sharedMcpEngine.removeServer(ownerKey, String(req.params.id || ''))) {
      res.status(404).json({ error: 'MCP server not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/mcp/servers/:id/discover', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const server = await sharedMcpEngine.discoverTools(ownerKey, String(req.params.id || ''));
    if (!server) {
      res.status(404).json({ error: 'MCP server not found.' });
      return;
    }
    res.json({ server });
  });

  app.patch('/api/mcp/servers/:id/tools/:toolName', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    const perm = req.body?.permission;
    if (perm !== 'allow' && perm !== 'ask_approval' && perm !== 'deny') {
      res.status(400).json({ error: 'Permission must be allow, ask_approval, or deny.' });
      return;
    }
    const server = ownerKey
      ? sharedMcpEngine.setToolPermission(
          ownerKey,
          String(req.params.id || ''),
          decodeURIComponent(String(req.params.toolName || '')),
          perm,
        )
      : null;
    if (!server) {
      res.status(404).json({ error: 'MCP tool not found.' });
      return;
    }
    res.json({ server });
  });

  app.post('/api/mcp/servers/:id/execute', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const outcome = await sharedMcpEngine.executeTool(ownerKey, {
      serverId: String(req.params.id || ''),
      toolName: String(req.body?.toolName || ''),
      args: req.body?.args && typeof req.body.args === 'object' ? req.body.args : {},
      approvedByUser: req.body?.approvedByUser === true,
    });
    res.status(outcome.status).json(outcome);
  });

  // ---- NEXORA SKY Real-Time Computer Control REST API ----
  app.get('/api/sky/state', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    res.json(sharedSkyEngine.getSnapshot(ownerKey, Boolean(getApiKey())));
  });

  app.get('/api/sky/status', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    res.json(sharedSkyEngine.getStatusSummary(ownerKey, Boolean(getApiKey())));
  });

  app.put('/api/sky/settings', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const settings = sharedSkyEngine.updateSettings(ownerKey, req.body);
    res.json({ settings });
  });

  app.post('/api/sky/devices/pair', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const rawPlatform = typeof req.body?.platform === 'string' ? req.body.platform : 'windows';
    const platform =
      rawPlatform === 'macos' ||
      rawPlatform === 'linux' ||
      rawPlatform === 'chrome_extension' ||
      rawPlatform === 'android'
        ? rawPlatform
        : 'windows';
    const defaultName =
      platform === 'chrome_extension'
        ? 'Chrome Extension'
        : platform === 'android'
          ? 'Android Phone'
          : 'Windows PC';
    const deviceName =
      typeof req.body?.deviceName === 'string' && req.body.deviceName.trim()
        ? req.body.deviceName.trim()
        : defaultName;
    const paired = sharedSkyEngine.pairDevice(ownerKey, { deviceName, platform });
    res.status(201).json(paired);
  });

  const handleRevokeSkyDevice = async (req: express.Request, res: express.Response) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session expired. Refresh the page and try again.' });
      return;
    }
    if (!sharedSkyEngine.revokeDevice(ownerKey, String(req.params.id || ''))) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    res.json({ deleted: true });
  };

  app.delete('/api/sky/devices/:id', handleRevokeSkyDevice);
  app.post('/api/sky/devices/:id/revoke', handleRevokeSkyDevice);

  // ---- NEXORA SKY Universal Autonomous Voice Control & History API ----
  app.get('/api/sky/voice/history', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    res.json({
      items: sharedVoiceHistoryStore.list(ownerKey, { query, limit }),
      supabaseConfigured: isSupabaseMemoryConfigured(),
      audioStored: false,
    });
  });

  const handleDeleteVoiceHistory = async (req: express.Request, res: express.Response) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, false);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session expired. Refresh and try again.' });
      return;
    }
    const deleted = sharedVoiceHistoryStore.remove(ownerKey, String(req.params.id || ''));
    if (!deleted) {
      res.status(404).json({ error: 'Voice history entry not found.' });
      return;
    }
    res.json({ deleted: true });
  };

  app.delete('/api/sky/voice/history/:id', handleDeleteVoiceHistory);
  app.post('/api/sky/voice/history/:id/delete', handleDeleteVoiceHistory);

  app.post('/api/sky/voice/stop', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const stoppedHistory = sharedVoiceHistoryStore.stopActive(ownerKey);
    sharedSkyEngine.stopSession(ownerKey, 'stopped', 'Stopped by user.');
    const tasks = sharedAgentEngine.listTasks(ownerKey, 10);
    for (const t of tasks) {
      if (t.status === 'pending' || t.status === 'awaiting_approval') {
        sharedAgentEngine.cancelTask(t.id, ownerKey);
      }
    }
    res.json({ stopped: true, record: stoppedHistory });
  });

  app.post('/api/sky/voice/confirm', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const recordId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const approved = Boolean(req.body?.approved);
    const record = recordId ? sharedVoiceHistoryStore.get(ownerKey, recordId) : null;
    if (!record || !record.pendingAction) {
      res.status(404).json({ error: 'Pending voice confirmation not found.' });
      return;
    }
    const now = new Date().toISOString();
    if (!approved) {
      const canceled = sharedVoiceHistoryStore.update(ownerKey, recordId, {
        status: 'stopped',
        completedAt: now,
        pendingAction: null,
        aiResponse: 'Canceled. No action was taken.',
        resultSummary: 'Canceled by user.',
        executionSteps: [
          ...record.executionSteps,
          { label: 'User canceled action', status: 'skipped' },
        ],
      });
      res.json({ record: canceled, spokenText: 'Okay, I canceled that action.' });
      return;
    }
    const kind = record.pendingAction.kind;
    let reply = 'Confirmed.';
    if (kind === 'send_message') {
      reply = record.pendingAction.messageText
        ? `Message approved. No external SMS or WhatsApp gateway is connected here, so please send this drafted message in your messaging app: "${record.pendingAction.messageText}".`
        : 'Message approved. No external messaging gateway is connected in this browser session, so you can finish sending from your messaging app.';
    } else if (kind === 'purchase') {
      reply = 'Confirmed, but for your safety NEXORA SKY never places financial orders directly from a browser session. Please complete checkout directly in the store app.';
    } else if (kind === 'delete_data') {
      reply = 'Confirmed. Please use Account or Settings deletion controls for permanent data removal.';
    }
    const updated = sharedVoiceHistoryStore.update(ownerKey, recordId, {
      status: 'completed',
      completedAt: now,
      pendingAction: null,
      aiResponse: reply,
      resultSummary: reply,
      executionSteps: [
        ...record.executionSteps,
        { label: 'Approved by user', status: 'completed', detail: kind },
      ],
    });
    res.json({ record: updated, spokenText: reply });
  });

  app.post('/api/sky/voice/command', async (req, res) => {
    if (!checkRateLimit(chatApiLimiter, req, res)) return;
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey, supabaseUser } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const commandText = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
    const hintLanguage = typeof req.body?.language === 'string' ? req.body.language.trim() : 'en-US';
    const platformInfo = typeof req.body?.platform === 'string' ? req.body.platform.slice(0, 120) : null;
    if (!commandText || commandText.length > 2000) {
      res.status(400).json({ error: 'Please speak or enter a command.' });
      return;
    }

    const classified = classifyVoiceCommand(commandText, hintLanguage);
    const steps: Array<{ label: string; status: 'pending' | 'running' | 'completed' | 'skipped' | 'failed'; detail?: string }> = [
      { label: 'Understood voice command', status: 'completed', detail: classified.taskName },
    ];

    const record = sharedVoiceHistoryStore.create({
      ownerKey,
      userId: supabaseUser?.userId ?? null,
      commandText,
      recognizedSpeech: commandText,
      taskName: classified.taskName,
      toolUsed: classified.toolUsed,
      language: classified.language,
      platformInfo,
      status: 'running',
      executionSteps: steps,
    });

    try {
      let spokenText = '';
      let aiResponse = '';
      let resultSummary = '';
      let openUrl: string | undefined;
      let openLabel: string | undefined;
      let generatedDocument: { title: string; filename: string; content: string } | undefined;
      let triggerImagePrompt: string | undefined;
      let agentTask: unknown;
      let finalStatus: 'completed' | 'stopped' | 'awaiting_confirmation' | 'failed' = 'completed';
      let pendingAction: {
        kind: 'send_message' | 'delete_data' | 'purchase';
        description: string;
        recipient?: string;
        messageText?: string;
      } | null = null;

      if (classified.intent === 'stop_task') {
        sharedVoiceHistoryStore.stopActive(ownerKey);
        sharedSkyEngine.stopSession(ownerKey, 'stopped', 'Stopped by voice command.');
        for (const t of sharedAgentEngine.listTasks(ownerKey, 10)) {
          if (t.status === 'pending' || t.status === 'awaiting_approval') {
            sharedAgentEngine.cancelTask(t.id, ownerKey);
          }
        }
        finalStatus = 'stopped';
        aiResponse =
          classified.language === 'te-IN'
            ? 'ప్రస్తుతం నడుస్తున్న టాస్క్ ఆపేశాను.'
            : 'I stopped the current task.';
        spokenText = aiResponse;
        resultSummary = 'Active tasks stopped.';
        steps.push({ label: 'Stopped active tasks', status: 'completed' });
      } else if (classified.sensitive && (classified.intent === 'send_message' || classified.intent === 'purchase' || classified.intent === 'delete_data')) {
        finalStatus = 'awaiting_confirmation';
        const description = classified.sensitiveReason || 'Please confirm before I proceed.';
        pendingAction = {
          kind: classified.intent,
          description,
          recipient: classified.recipient,
          messageText: classified.messageText,
        };
        aiResponse =
          classified.intent === 'send_message' && classified.recipient
            ? `I prepared a message${classified.recipient ? ` to ${classified.recipient}` : ''}${classified.messageText ? `: "${classified.messageText}"` : ''}. Please confirm before I continue.`
            : `${description} Tap Confirm or Cancel below.`;
        spokenText = aiResponse;
        resultSummary = 'Waiting for user confirmation.';
        steps.push({ label: 'Paused for explicit confirmation', status: 'pending', detail: description });
      } else if (classified.intent === 'open_website' && classified.targetUrl) {
        const snap = sharedSkyEngine.getSnapshot(ownerKey, Boolean(getApiKey()));
        const routed = routeNaturalSkyCommand(commandText, snap.connectors);
        openUrl = classified.targetUrl;
        openLabel = classified.targetSiteName || 'Website';
        if (
          routed &&
          snap.settings.enabled &&
          ((routed.target === 'chrome_extension' && snap.connectors.chromeExtension === 'connected') ||
            (routed.target === 'desktop_companion' && snap.connectors.windowsAgent === 'connected'))
        ) {
          if (snap.session.status !== 'active') {
            sharedSkyEngine.startSession(ownerKey, 'none');
          }
          sharedSkyEngine.recordPlannedTask(ownerKey, {
            commandText,
            sourceModality: 'voice',
            detectedLanguage: routed.detectedLanguage,
            summary: routed.summary,
            steps: routed.steps,
          });
          const viaLabel = routed.target === 'chrome_extension' ? 'Chrome Extension' : 'Windows Companion';
          aiResponse =
            classified.language === 'te-IN'
              ? `${viaLabel} ద్వారా ${openLabel} ఓపెన్ చేస్తున్నాను.`
              : `Sent request to open ${openLabel} via ${viaLabel}.`;
          resultSummary = `Dispatched ${openLabel} to ${viaLabel}.`;
          steps.push({ label: `Dispatched to ${viaLabel}`, status: 'completed', detail: openUrl });
        } else {
          aiResponse =
            classified.language === 'te-IN'
              ? `${openLabel} ఓపెన్ చేస్తున్నాను. బ్రౌజర్ పాప్-అప్ బ్లాక్ చేస్తే కింద ఉన్న బటన్‌ను ట్యాప్ చేయండి.`
              : `Opening ${openLabel}. If your browser blocks pop-ups, tap the open button below.`;
          resultSummary = `Prepared verified link to ${openLabel}.`;
          steps.push({ label: `Prepared ${openLabel}`, status: 'completed', detail: openUrl });
        }
        spokenText = aiResponse;
      } else if (classified.intent === 'open_app') {
        const snap = sharedSkyEngine.getSnapshot(ownerKey, Boolean(getApiKey()));
        const routed = routeNaturalSkyCommand(commandText, snap.connectors);
        const appLabel = classified.targetAppLabel || 'application';
        const targetConnector = routed?.target || 'desktop_companion';
        const targetConnected =
          targetConnector === 'android_companion'
            ? snap.connectors.androidAgent === 'connected'
            : targetConnector === 'chrome_extension'
              ? snap.connectors.chromeExtension === 'connected'
              : snap.connectors.windowsAgent === 'connected';
        if (targetConnected && snap.settings.enabled && (routed?.steps?.length || classified.targetAppId)) {
          if (snap.session.status !== 'active') {
            sharedSkyEngine.startSession(ownerKey, 'none');
          }
          sharedSkyEngine.recordPlannedTask(ownerKey, {
            commandText,
            sourceModality: 'voice',
            detectedLanguage: routed?.detectedLanguage || classified.language,
            summary: routed?.summary || `Open ${appLabel}`,
            steps: routed?.steps || [
              {
                id: `step_${crypto.randomUUID()}`,
                type: 'open_app',
                target: targetConnector,
                label: `Open ${appLabel}`,
                app: classified.targetAppId,
                sensitive: false,
                status: 'pending',
              },
            ],
          });
          const targetLabel =
            targetConnector === 'android_companion'
              ? 'Android Companion'
              : targetConnector === 'chrome_extension'
                ? 'Chrome Extension'
                : 'Windows Companion';
          aiResponse =
            classified.language === 'te-IN'
              ? `${targetLabel} ద్వారా ${appLabel} ఓపెన్ చేయమని పంపాను.`
              : `Sent request to open ${appLabel} on your connected ${targetLabel}.`;
          resultSummary = `Dispatched ${appLabel} launch to ${targetLabel}.`;
          steps.push({ label: `Sent to ${targetLabel}`, status: 'completed', detail: appLabel });
        } else {
          aiResponse =
            routed?.missingConnectorMessage ||
            (classified.language === 'te-IN'
              ? `బ్రౌజర్ నుంచి నేరుగా ${appLabel} వంటి నేటివ్ యాప్‌ను తెరవడం భద్రత కారణాల వల్ల సాధ్యం కాదు. Chrome Extension లేదా Windows కంప్యానియన్ కనెక్ట్ చేయండి.`
              : `A browser cannot directly launch native apps like ${appLabel} on your device without a connected Desktop or Android Companion.`);
          resultSummary = `Connector disconnected (${appLabel}).`;
          steps.push({ label: 'Checked connector status', status: 'skipped', detail: 'Requires connected companion' });
        }
        spokenText = aiResponse;
      } else if (classified.intent === 'read_messages') {
        aiResponse =
          'No messaging or email account is connected to this session yet. Connect Gmail in your account or check your device messaging app directly.';
        spokenText = aiResponse;
        resultSummary = 'No connected messaging provider.';
        steps.push({ label: 'Checked messaging access', status: 'skipped', detail: 'No account connected' });
      } else if (classified.intent === 'remember') {
        const memoryContent = (classified.memoryText || commandText).trim();
        if (isFounderOverwriteAttempt(memoryContent) || isProtectedPlatformIdentityFact(memoryContent)) {
          finalStatus = 'failed';
          aiResponse = 'Official platform identity records are locked and cannot be overwritten.';
          resultSummary = 'Blocked protected identity overwrite.';
          steps.push({ label: 'Protected record guard', status: 'failed' });
        } else if (supabaseUser) {
          const saved = await saveMemory(
            supabaseUser,
            {
              memoryType: 'long_term',
              category: 'voice_note',
              memoryKey: null,
              content: memoryContent,
              importance: 7,
              confidence: 0.95,
              sourceModality: 'voice',
              sourceConversationId: null,
              eventDate: null,
            },
            getAiClient(),
          );
          if (saved.error) {
            aiResponse = `Saved in your voice history, but cloud memory sync returned an error: ${sanitizeErrorMessage(saved.error)}`;
            resultSummary = 'Saved locally; cloud memory error.';
            steps.push({ label: 'Cloud memory sync', status: 'failed', detail: saved.error });
          } else {
            aiResponse =
              classified.language === 'te-IN'
                ? `సరే, ఇది గుర్తుపెట్టుకున్నాను: "${memoryContent}"`
                : `Got it. I saved this to your permanent memory: "${memoryContent}".`;
            resultSummary = 'Saved to permanent Supabase memory.';
            steps.push({ label: 'Saved to Supabase memory', status: 'completed' });
          }
        } else {
          aiResponse =
            classified.language === 'te-IN'
              ? `ఈ విషయాన్ని మీ వాయిస్ హిస్టరీలో సేవ్ చేశాను: "${memoryContent}". అన్ని డివైస్‌లలో గుర్తుండాలంటే Google తో సైన్ ఇన్ చేయండి.`
              : `I saved "${memoryContent}" in your voice history. Sign in to sync it to permanent cross-device memory.`;
          resultSummary = 'Saved in voice history (guest mode).';
          steps.push({ label: 'Saved to voice history', status: 'completed', detail: 'Sign in for cross-device memory' });
        }
        spokenText = aiResponse;
      } else if (classified.intent === 'search_conversations') {
        const searchQ = (classified.query || '').trim();
        const voiceMatches = sharedVoiceHistoryStore
          .list(ownerKey, { query: searchQ, limit: 6 })
          .filter((r) => r.id !== record.id);
        let memLines: string[] = [];
        if (supabaseUser && searchQ) {
          const memRes = await searchMemories(supabaseUser, { query: searchQ, limit: 4 }, getAiClient());
          memLines = (memRes.items || []).map((m) => m.content.slice(0, 120));
        }
        const combinedCount = voiceMatches.length + memLines.length;
        if (combinedCount === 0) {
          aiResponse = searchQ
            ? `I found no matching history or memories for "${searchQ}".`
            : 'Your voice history does not have earlier entries yet.';
        } else {
          const snippets = [
            ...voiceMatches.slice(0, 3).map((v) => v.taskName),
            ...memLines.slice(0, 2),
          ];
          aiResponse = `I found ${combinedCount} matching item${combinedCount === 1 ? '' : 's'}: ${snippets.join('; ')}.`;
        }
        spokenText = aiResponse;
        resultSummary = `Matched ${combinedCount} history record(s).`;
        steps.push({ label: 'Searched voice & memory history', status: 'completed', detail: `${combinedCount} matches` });
      } else if (classified.intent === 'manage_tasks') {
        const existing = sharedAgentEngine.listTasks(ownerKey, 6);
        if (existing.length === 0) {
          aiResponse = 'You have no active or queued background tasks right now. Say "start an autonomous task" followed by your goal to begin one.';
        } else {
          const summary = existing
            .slice(0, 4)
            .map((t) => `${t.goal.slice(0, 45)} (${t.status})`)
            .join('; ');
          aiResponse = `Here are your recent tasks: ${summary}.`;
        }
        spokenText = aiResponse;
        resultSummary = `Listed ${existing.length} task(s).`;
        steps.push({ label: 'Listed background tasks', status: 'completed', detail: `${existing.length} found` });
      } else if (classified.intent === 'autonomous_task') {
        const createdTask = sharedAgentEngine.createTask({
          ownerKey,
          goal: commandText,
          supabaseUserId: supabaseUser?.userId ?? null,
        });
        agentTask = createdTask;
        aiResponse = `Started autonomous background task: "${commandText.slice(0, 80)}". Eligible backend steps will continue running even if you briefly switch apps.`;
        spokenText = aiResponse;
        resultSummary = `Queued background task (${createdTask.id.slice(0, 8)}).`;
        steps.push({ label: 'Started backend background worker task', status: 'completed', detail: createdTask.id });
      } else if (classified.intent === 'generate_image') {
        triggerImagePrompt = commandText;
        aiResponse =
          classified.language === 'te-IN'
            ? 'మీ కోసం చిత్రం తయారు చేస్తున్నాను. దయచేసి కొద్దిగా వేచి ఉండండి.'
            : 'Generating your image now using the NEXORA image service.';
        spokenText = aiResponse;
        resultSummary = 'Dispatched image generation job.';
        steps.push({ label: 'Queued image generation', status: 'running' });
      } else if (classified.intent === 'create_document') {
        const client = getAiClient();
        if (!client) {
          finalStatus = 'failed';
          aiResponse = 'Document creation requires the backend AI service to be configured.';
          resultSummary = 'AI service unavailable.';
          steps.push({ label: 'Check AI service', status: 'failed' });
        } else {
          const docInteraction = await client.interactions.create({
            model: 'gemini-helium',
            input: `Write a clean, well-structured Markdown document fulfilling this voice request. Return ONLY the document body:\n\n${commandText}`,
            store: false,
          });
          const content = docInteraction.output_text?.trim() || `# Document\n\n${commandText}`;
          const title = commandText.slice(0, 60);
          generatedDocument = {
            title,
            filename: buildDocumentFilename(title),
            content,
          };
          aiResponse = `Created document "${title}". You can download it right below.`;
          resultSummary = `Generated ${generatedDocument.filename} (${content.length} chars).`;
          steps.push({ label: 'Generated Markdown document', status: 'completed', detail: generatedDocument.filename });
        }
        spokenText = aiResponse;
      } else {
        // search_web or natural conversation
        let liveSnippet = '';
        if (classified.intent === 'search_web' && classified.query) {
          try {
            const searchRes = await performLiveWebSearch(classified.query);
            if (searchRes?.results?.length) {
              liveSnippet = searchRes.results
                .slice(0, 4)
                .map((r) => `- ${r.title}: ${r.snippet} (${r.url})`)
                .join('\n');
              steps.push({ label: 'Searched live web', status: 'completed', detail: `${searchRes.results.length} sources` });
            }
          } catch {
            // Continue with AI answer
          }
        }
        const identityCtx = sharedPlatformIdentity.buildContextBlockForQuery(commandText);
        const client = getAiClient();
        if (!client) {
          finalStatus = 'failed';
          aiResponse = 'NEXORA AI backend service is not configured yet.';
          spokenText = aiResponse;
          resultSummary = 'AI unavailable.';
        } else {
          const sysLines = [
            BASE_SYSTEM_INSTRUCTION,
            'Voice reply rule: Reply concisely in 1-3 natural spoken sentences suitable for reading aloud. Match the user language exactly (Telugu when spoken in Telugu, Hindi when spoken in Hindi, English otherwise).',
            identityCtx || '',
            liveSnippet ? `Live search results:\n${liveSnippet}` : '',
          ]
            .filter(Boolean)
            .join('\n\n');
          const interaction = await client.interactions.create({
            model: 'gemini-helium',
            system_instruction: sysLines,
            input: commandText,
            store: false,
          });
          aiResponse = interaction.output_text?.trim() || 'I could not generate a reply right now.';
          spokenText = aiResponse;
          resultSummary = aiResponse.slice(0, 180);
          steps.push({ label: 'Generated spoken response', status: 'completed' });
        }
      }

      const updated = sharedVoiceHistoryStore.update(ownerKey, record.id, {
        status: finalStatus,
        completedAt: finalStatus === 'awaiting_confirmation' ? null : new Date().toISOString(),
        aiResponse,
        resultSummary,
        executionSteps: steps,
        pendingAction,
      });

      res.json({
        record: updated,
        spokenText,
        openUrl,
        openLabel,
        document: generatedDocument,
        triggerImagePrompt,
        agentTask,
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      const failed = sharedVoiceHistoryStore.update(ownerKey, record.id, {
        status: 'failed',
        completedAt: new Date().toISOString(),
        errorMessage: msg,
        aiResponse: `Sorry, I ran into an issue: ${msg}`,
        resultSummary: msg,
        executionSteps: [...steps, { label: 'Execution failed', status: 'failed', detail: msg }],
      });
      res.status(502).json({
        error: msg,
        record: failed,
        spokenText: `Sorry, something went wrong.`,
      });
    }
  });

  app.post('/api/sky/sessions/start', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      const screenSource = req.body?.screenSource === 'browser_share' ? 'browser_share' : 'none';
      const session = sharedSkyEngine.startSession(ownerKey, screenSource);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not start session.' });
    }
  });

  app.post('/api/sky/sessions/pause', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    res.json({ session: sharedSkyEngine.pauseSession(ownerKey) });
  });

  app.post('/api/sky/sessions/resume', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    try {
      res.json({ session: sharedSkyEngine.resumeSession(ownerKey) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not resume session.' });
    }
  });

  app.post('/api/sky/sessions/stop', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    res.json({ session: sharedSkyEngine.stopSession(ownerKey, 'stopped') });
  });

  app.post('/api/sky/sessions/emergency-stop', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    res.json({ session: sharedSkyEngine.stopSession(ownerKey, 'emergency_stopped') });
  });

  app.post('/api/sky/commands', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const commandText = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
    const sourceModality = req.body?.modality === 'voice' ? 'voice' : 'text';
    if (!commandText) {
      res.status(400).json({ error: 'Command text is required.' });
      return;
    }
    const snap = sharedSkyEngine.getSnapshot(ownerKey, Boolean(getApiKey()));
    if (!snap.settings.enabled) {
      res.status(400).json({ error: 'Enable NEXORA SKY in Settings first.' });
      return;
    }
    if (sourceModality === 'voice' && !snap.settings.voiceControl) {
      res.status(400).json({ error: 'Voice Control is disabled in NEXORA SKY Settings.' });
      return;
    }
    if (snap.session.status !== 'active') {
      res.status(400).json({ error: 'Start a NEXORA SKY session before sending commands.' });
      return;
    }

    let frameBase64: string | null = null;
    let frameMime: string | null = null;
    if (snap.settings.liveScreenUnderstanding) {
      if (typeof req.body?.frameBase64 === 'string' && req.body.frameBase64.length < 2_500_000) {
        frameBase64 = req.body.frameBase64;
        frameMime =
          typeof req.body?.frameMimeType === 'string' && /^image\/(jpeg|png|webp)$/.test(req.body.frameMimeType)
            ? req.body.frameMimeType
            : 'image/jpeg';
      } else {
        const latest = sharedSkyEngine.getLatestFrame(ownerKey);
        if (latest) {
          frameBase64 = latest.base64;
          frameMime = latest.mimeType;
        }
      }
    }

    try {
      // Fast-path deterministic Unified Action Router (no shell execution; exact connector routing).
      const routed = routeNaturalSkyCommand(commandText, snap.connectors);
      if (routed) {
        const task = sharedSkyEngine.recordPlannedTask(ownerKey, {
          commandText,
          sourceModality,
          detectedLanguage: routed.detectedLanguage,
          summary: routed.missingConnectorMessage || routed.summary,
          steps: routed.steps,
        });
        res.status(201).json({ task, planned: routed, routedBy: 'action_router' });
        return;
      }

      const planned = await planSkyCommandWithAi({
        aiClient: getAiClient(),
        commandText,
        screenFrameBase64: frameBase64,
        screenFrameMime: frameMime,
      });
      const task = sharedSkyEngine.recordPlannedTask(ownerKey, {
        commandText,
        sourceModality,
        detectedLanguage: planned.detectedLanguage,
        summary: planned.summary,
        steps: planned.steps,
      });
      res.status(201).json({ task, planned, routedBy: 'ai_planner' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to plan command.' });
    }
  });

  app.post('/api/sky/approvals/:id', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const approved = Boolean(req.body?.approved);
    const task = sharedSkyEngine.resolveApproval(ownerKey, String(req.params.id || ''), approved);
    if (!task) {
      res.status(404).json({ error: 'Approval request not found or already handled.' });
      return;
    }
    res.json({ task });
  });

  app.post('/api/sky/screen/explain', async (req, res) => {
    if (!req.headers.authorization && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    if (!ownerKey) {
      res.status(401).json({ error: 'Session required.' });
      return;
    }
    const snap = sharedSkyEngine.getSnapshot(ownerKey, Boolean(getApiKey()));
    if (!snap.settings.enabled || !snap.settings.liveScreenUnderstanding) {
      res.status(400).json({ error: 'Enable NEXORA SKY and Live Screen Understanding in Settings first.' });
      return;
    }
    let frameBase64 = typeof req.body?.frameBase64 === 'string' ? req.body.frameBase64.trim() : '';
    let mimeType =
      typeof req.body?.mimeType === 'string' && /^image\/(jpeg|png|webp)$/.test(req.body.mimeType)
        ? req.body.mimeType
        : 'image/jpeg';
    if (!frameBase64) {
      const latest = sharedSkyEngine.getLatestFrame(ownerKey);
      if (latest) {
        frameBase64 = latest.base64;
        mimeType = latest.mimeType;
      }
    }
    if (!frameBase64 || frameBase64.length > 2_500_000) {
      res.status(400).json({ error: 'Share your screen or connect the Windows Companion to explain the current screen.' });
      return;
    }
    try {
      const explanation = await explainScreenFrameWithAi({
        aiClient: getAiClient(),
        frameBase64,
        mimeType,
        question: typeof req.body?.question === 'string' ? req.body.question : undefined,
      });
      res.json({ explanation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to analyze screen.' });
    }
  });

  // ---- Unified NEXORA AI Control Center Live Diagnostics (NO simulated states) ----
  app.get('/api/control-center/diagnostics', async (req, res) => {
    const { ownerKey } = await resolveImageJobOwner(req, res, true);
    const [hermes, authProviders] = await Promise.all([
      probeHermesRuntime(),
      getSupabaseAuthProviders(),
    ]);
    const agentStatus = sharedAgentEngine.getStatus();
    const memoryStatus = getMemorySystemStatus(Boolean(getApiKey()));
    const mcpServers = ownerKey ? sharedMcpEngine.listServers(ownerKey) : [];
    const connectedMcp = mcpServers.filter((s) => s.status === 'CONNECTED').length;
    const providerSnap = sharedRouter.state.getSnapshot();
    const configuredProviders = providerSnap.providers.filter((p) => p.configured && p.enabled);

    res.json({
      checkedAt: new Date().toISOString(),
      hermes,
      supabase: {
        state: memoryStatus.configured ? 'CONNECTED' : 'NEEDS CONFIGURATION',
        authConfigured: authProviders.configured,
        googleSignIn: authProviders.googleEnabled ? 'CONNECTED' : 'NEEDS CONFIGURATION',
        persistenceMode: agentStatus.persistenceMode,
      },
      aiProviders: {
        state: configuredProviders.length > 0 ? 'CONNECTED' : 'NEEDS CONFIGURATION',
        activeCount: configuredProviders.length,
        names: configuredProviders.map((p) => p.displayName),
      },
      backgroundWorker: {
        state: agentStatus.workerRunning ? 'RUNNING' : 'DISCONNECTED',
        persistenceMode: agentStatus.persistenceMode,
        supabaseConfigured: agentStatus.supabaseConfigured,
      },
      mcp: {
        state:
          mcpServers.length === 0
            ? 'NEEDS CONFIGURATION'
            : connectedMcp > 0
              ? 'CONNECTED'
              : 'DISCONNECTED',
        totalServers: mcpServers.length,
        connectedServers: connectedMcp,
        totalTools: mcpServers.reduce((acc, s) => acc + s.tools.length, 0),
      },
      permanentMemory: {
        projects: ownerKey ? sharedBrainEngine.listProjects(ownerKey).length : 0,
        knowledge: ownerKey ? sharedBrainEngine.listKnowledge(ownerKey).length : 0,
        skills: ownerKey ? sharedBrainEngine.listSkills(ownerKey).length : 0,
      },
      multiAgent: {
        totalAgents: 8,
        activeRuns: ownerKey
          ? sharedMultiAgentCoordinator.listRuns(ownerKey, 50).filter((r) => r.status === 'RUNNING').length
          : 0,
      },
    });
  });

  // Private Admin-Only User Management & Internal Diagnostics (never exposed to ordinary users)
  app.get('/api/diagnostics/supabase', requireAdmin, (_req, res) => {
    res.json({
      checkedAt: new Date().toISOString(),
      env: buildEnvSummary(),
    });
  });

  app.post('/api/diagnostics/supabase/run', requireAdmin, async (req, res) => {
    try {
      const { report, rateLimited } = await runSupabaseDiagnostics({
        authHeader: req.headers.authorization,
      });
      res.status(rateLimited ? 429 : 200).json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Diagnostics failed unexpectedly.',
      });
    }
  });

  app.get('/api/admin/users', requireAdmin, async (_req, res) => {
    const srvKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
    const baseUrl = resolveSupabaseBaseUrl();
    if (!srvKey || !baseUrl) {
      res.json({ configured: false, total: 0, users: [] });
      return;
    }
    try {
      const authRes = await fetch(`${baseUrl}/auth/v1/admin/users?page=1&per_page=50`, {
        method: 'GET',
        headers: { apikey: srvKey, Authorization: `Bearer ${srvKey}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!authRes.ok) {
        res.status(502).json({ error: 'Could not load registered user records.' });
        return;
      }
      const json = (await authRes.json()) as {
        users?: Array<{
          id?: string;
          email?: string;
          created_at?: string;
          last_sign_in_at?: string | null;
          email_confirmed_at?: string | null;
          banned_until?: string | null;
        }>;
      };
      const users = (json.users || []).map((u) => ({
        id: String(u.id || ''),
        email: String(u.email || ''),
        createdAt: u.created_at || null,
        lastSignInAt: u.last_sign_in_at || null,
        emailConfirmed: Boolean(u.email_confirmed_at),
        status: u.banned_until ? 'suspended' : 'active',
      }));
      res.json({ configured: true, total: users.length, users });
    } catch {
      res.status(502).json({ error: 'Could not load registered user records.' });
    }
  });

  app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
    const srvKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
    const baseUrl = resolveSupabaseBaseUrl();
    const counts: Record<string, number | null> = {};
    if (srvKey && baseUrl) {
      await Promise.all(
        ['conversation_history', 'conversation_messages', 'user_memories', 'image_generations'].map(
          async (table) => {
            try {
              const r = await fetch(`${baseUrl}/rest/v1/${table}?select=id&limit=1`, {
                method: 'HEAD',
                headers: {
                  apikey: srvKey,
                  Authorization: `Bearer ${srvKey}`,
                  Prefer: 'count=exact',
                },
                signal: AbortSignal.timeout(5_000),
              });
              const cr = r.headers.get('content-range');
              const slash = cr ? cr.lastIndexOf('/') : -1;
              counts[table] = slash >= 0 ? Number(cr!.slice(slash + 1)) || 0 : null;
            } catch {
              counts[table] = null;
            }
          },
        ),
      );
    }
    res.json({
      checkedAt: new Date().toISOString(),
      configured: Boolean(srvKey && baseUrl),
      counts,
      agentWorkerRunning: sharedAgentEngine.getStatus().workerRunning,
    });
  });

  // Supabase Auth Bridge (publishable key only + HttpOnly refresh cookie + server-side profile/login sync)
  app.get('/api/supabase/auth/providers', async (_req, res) => {
    try {
      res.json(await getSupabaseAuthProviders());
    } catch {
      res.json({ configured: false, emailEnabled: true, googleEnabled: false });
    }
  });

  app.get('/api/supabase/auth/oauth/google', async (req, res) => {
    try {
      const providers = await getSupabaseAuthProviders();
      if (!providers.configured) {
        res.redirect('/?auth_error=not_configured');
        return;
      }
      if (!providers.googleEnabled) {
        res.redirect('/?auth_error=google_not_enabled');
        return;
      }
      const url = beginSupabaseGoogleOAuth(req, res);
      res.redirect(url);
    } catch {
      res.redirect('/?auth_error=google_start_failed');
    }
  });

  app.get('/api/supabase/auth/callback', async (req, res) => {
    try {
      const result = await completeSupabaseGoogleOAuthCallback(req, res);
      if (result.ok) {
        res.redirect('/?auth_status=signed_in');
      } else {
        const msg = encodeURIComponent(result.error || 'Google sign-in failed.');
        res.redirect(`/?auth_error=${msg}`);
      }
    } catch {
      res.redirect('/?auth_error=google_callback_failed');
    }
  });

  app.post('/api/supabase/auth/google/id-token', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    try {
      const session = await exchangeGoogleIdTokenForSupabase(req.body?.idToken, req, res);
      res.status(session.authenticated ? 200 : 400).json(session);
    } catch (err) {
      res.status(500).json({
        authenticated: false,
        configured: true,
        user: null,
        accessToken: null,
        expiresAt: null,
        error: err instanceof Error ? err.message : 'Google sign-in sync failed.',
      });
    }
  });

  app.get('/api/supabase/profile', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Sign in required.' });
      return;
    }
    try {
      const data = await fetchSupabaseProfileAndHistory(token);
      res.json(data);
    } catch {
      res.status(500).json({ error: 'Could not load profile history.' });
    }
  });

  app.get('/api/supabase/auth/session', async (req, res) => {
    try {
      const session = await restoreSupabaseSession(req, res);
      res.json(session);
    } catch {
      res.json({
        authenticated: false,
        configured: false,
        user: null,
        accessToken: null,
        expiresAt: null,
      });
    }
  });

  app.post('/api/supabase/auth/signin', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    try {
      const session = await signInSupabaseEmail(req.body?.email, req.body?.password, res, req);
      res.status(session.authenticated ? 200 : 400).json(session);
    } catch (err) {
      res.status(500).json({
        authenticated: false,
        configured: true,
        user: null,
        accessToken: null,
        expiresAt: null,
        error: err instanceof Error ? err.message : 'Sign-in failed.',
      });
    }
  });

  app.post('/api/supabase/auth/signup', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    try {
      const session = await signUpSupabaseEmail(req.body?.email, req.body?.password, res, req);
      res.status(session.authenticated || session.confirmationRequired ? 200 : 400).json(session);
    } catch (err) {
      res.status(500).json({
        authenticated: false,
        configured: true,
        user: null,
        accessToken: null,
        expiresAt: null,
        error: err instanceof Error ? err.message : 'Sign-up failed.',
      });
    }
  });

  app.post('/api/supabase/auth/signout', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    await signOutSupabaseSession(req, res);
    res.json({ ok: true });
  });

  app.post('/api/chat', async (req, res) => {
    if (!checkRateLimit(chatApiLimiter, req, res)) return;
    const body = req.body as {
      messages?: IncomingMessage[];
      customInstructions?: string;
      userName?: string;
      responseStyle?: 'balanced' | 'concise' | 'detailed';
      webSearchEnabled?: boolean;
      conversationId?: string;
      memoryEnabled?: boolean;
    };

    if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
      res.status(400).json({ error: 'Please provide at least one message.' });
      return;
    }

    const unifiedMessages: UnifiedChatMessage[] = body.messages
      .filter(
        (m): m is IncomingMessage =>
          Boolean(m) &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string',
      )
      .slice(-24)
      .map((m) => ({
        role: m.role,
        content: m.content.slice(0, 16_000),
        attachments:
          m.role === 'user' && Array.isArray(m.attachments)
            ? m.attachments
                .slice(0, 4)
                .filter(
                  (a): a is IncomingAttachment =>
                    Boolean(a) &&
                    typeof a.data === 'string' &&
                    typeof a.mimeType === 'string' &&
                    a.data.length <= 7_000_000,
                )
            : undefined,
      }));

    if (unifiedMessages.length === 0) {
      res.status(400).json({ error: 'No valid message content found.' });
      return;
    }

    const responseStyle: 'balanced' | 'concise' | 'detailed' =
      body.responseStyle === 'concise' || body.responseStyle === 'detailed'
        ? body.responseStyle
        : 'balanced';

    const styleNote =
      responseStyle === 'concise'
        ? 'Keep responses concise and direct.'
        : responseStyle === 'detailed'
          ? 'Provide thorough, well-structured responses with clear nuance.'
          : '';

    const lastUserMessage = [...unifiedMessages].reverse().find((m) => m.role === 'user');
    const lastUserText = lastUserMessage?.content || '';
    const liveIntents = detectLiveQueryIntents(lastUserText);

    // Optional authenticated Supabase permanent memory retrieval (shared across all AI providers)
    const memoryEnabled = body.memoryEnabled !== false && isSupabaseMemoryConfigured();
    const memoryUser = memoryEnabled
      ? await verifySupabaseUserToken(req.headers.authorization)
      : null;
    const conversationId =
      typeof body.conversationId === 'string' && isValidConversationId(body.conversationId)
        ? body.conversationId.trim()
        : `conv_${Date.now()}`;

    const contextTasks: Array<Promise<string | null>> = [
      buildLiveContextBlock(lastUserText),
      sharedPlatformIdentity.buildContextBlockForQuery(lastUserText),
    ];
    if (liveIntents.market) {
      contextTasks.push(fetchCompactMarketContext());
    }
    if (memoryUser && lastUserText.trim()) {
      contextTasks.push(
        retrieveWorkingMemory(memoryUser, lastUserText, getAiClient())
          .then((bundle) => buildWorkingMemoryPromptBlock(bundle) || null)
          .catch(() => null),
      );
      const brainBlock = sharedBrainEngine.buildPromptContextBlock(
        `user:${memoryUser.userId}`,
        lastUserText,
      );
      if (brainBlock) {
        contextTasks.push(Promise.resolve(brainBlock));
      }
    }
    if (body.webSearchEnabled && lastUserText.trim()) {
      contextTasks.push(
        performLiveWebSearch(lastUserText).then((searchRes) => {
          if (searchRes.results.length === 0) return null;
          const lines = [
            'LIVE WEB SEARCH RESULTS (cite exact markdown links & sources; never invent URLs):',
          ];
          for (const r of searchRes.results.slice(0, 7)) {
            lines.push(`- ${r.title} (${r.source}${r.publishedAt ? ` • ${r.publishedAt}` : ''}) — ${r.snippet} — ${r.url}`);
          }
          return lines.join('\n');
        }),
      );
    }

    const resolvedContexts = (await Promise.all(contextTasks)).filter(
      (c): c is string => Boolean(c),
    );

    const systemParts = [BASE_SYSTEM_INSTRUCTION];
    if (styleNote) systemParts.push(styleNote);
    if (typeof body.userName === 'string' && body.userName.trim()) {
      systemParts.push(`The user's display name is ${body.userName.trim().slice(0, 80)}.`);
    }
    if (typeof body.customInstructions === 'string' && body.customInstructions.trim()) {
      systemParts.push(`User preferences:\n${body.customInstructions.trim().slice(0, 1000)}`);
    }
    for (const ctxBlock of resolvedContexts) {
      systemParts.push(ctxBlock);
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(': connected\n\n');

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    const requestAbort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    });

    let assistantAccumulated = '';
    try {
      const outcome = await sharedRouter.routeChatStream(
        {
          messages: unifiedMessages,
          systemInstruction: systemParts.join('\n\n'),
          responseStyle,
          signal: requestAbort.signal,
        },
        {
          onDelta: (text) => {
            assistantAccumulated += text;
            if (!requestAbort.signal.aborted) {
              writeEvent({ type: 'delta', text });
            }
          },
        },
      );

      // Never expose provider names in normal chat SSE responses
      if (outcome.ok) {
        writeEvent({ type: 'done' });
        if (memoryUser && lastUserText.trim() && assistantAccumulated.trim()) {
          // Persist text turn + extract permanent memories asynchronously (never blocks response)
          void (async () => {
            await upsertConversation(memoryUser, {
              id: conversationId,
              title: lastUserText.slice(0, 64),
              lastMessagePreview: assistantAccumulated.slice(0, 180),
              sourceModality: 'text',
            });
            await saveMessage(memoryUser, {
              conversationId,
              role: 'user',
              content: lastUserText,
              modality: 'text',
              provider: outcome.providerId,
            });
            await saveMessage(memoryUser, {
              conversationId,
              role: 'assistant',
              content: assistantAccumulated,
              modality: 'text',
              provider: outcome.providerId,
            });
            if (!isFounderOverwriteAttempt(lastUserText) && !isProtectedPlatformIdentityFact(lastUserText)) {
              await extractAndSaveTurnMemories(memoryUser, getAiClient(), {
                conversationId,
                userText: lastUserText,
                assistantText: assistantAccumulated,
                modality: 'text',
                provider: outcome.providerId,
              });
            }
            if (unifiedMessages.length >= 5 && unifiedMessages.length % 6 === 5) {
              await generateAndSaveSummary(memoryUser, conversationId, getAiClient());
            }
          })().catch(() => {});
        }
      } else if (outcome.code !== 'aborted') {
        writeEvent({
          type: 'error',
          code: outcome.code,
          canRetry: outcome.canRetry,
          error: outcome.message,
        });
      }
    } catch (err) {
      if (!requestAbort.signal.aborted) {
        writeEvent({ type: 'error', error: sanitizeErrorMessage(err) });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post('/api/mcp/probe', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const check = await validateExternalUrl(rawUrl);
    if (!check.ok) {
      res.status(400).json({ reachable: false, error: check.reason });
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const startedAt = Date.now();
    try {
      // Send a minimal MCP initialize probe with no credentials
      const response = await fetch(check.url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'NEXORA AI', version: '1.0.0' },
          },
        }),
        signal: controller.signal,
        redirect: 'manual',
      });
      const latencyMs = Date.now() - startedAt;
      if (response.ok) {
        const contentType = response.headers.get('content-type') || '';
        let serverName: string | undefined;
        if (contentType.includes('application/json')) {
          try {
            const json = (await response.json()) as { result?: { serverInfo?: { name?: string } } };
            serverName = json?.result?.serverInfo?.name;
          } catch {
            // Keep serverName undefined if response body is not JSON-RPC
          }
        }
        res.json({
          reachable: true,
          status: response.status,
          latencyMs,
          serverName: typeof serverName === 'string' ? serverName.slice(0, 80) : undefined,
        });
        return;
      }
      res.json({
        reachable: false,
        status: response.status,
        latencyMs,
        error:
          response.status === 401 || response.status === 403
            ? 'Server requires authorization (HTTP ' + response.status + ').'
            : 'Endpoint responded with HTTP ' + response.status + '.',
      });
    } catch (err) {
      const msg = err instanceof Error && err.name === 'AbortError'
        ? 'Connection timed out after 5 seconds.'
        : 'Could not establish a connection to this MCP endpoint.';
      res.json({ reachable: false, error: msg });
    } finally {
      clearTimeout(timeout);
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const liveWss = new WebSocketServer({ noServer: true });
  const transcribeWss = new WebSocketServer({ noServer: true });
  const skyBrowserWss = new WebSocketServer({ noServer: true });
  const skyCompanionWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (url.pathname === '/api/live') {
        liveWss.handleUpgrade(request, socket, head, (ws) => {
          liveWss.emit('connection', ws, request);
        });
      } else if (url.pathname === '/api/transcribe-live') {
        transcribeWss.handleUpgrade(request, socket, head, (ws) => {
          transcribeWss.emit('connection', ws, request);
        });
      } else if (url.pathname === '/api/sky/ws') {
        skyBrowserWss.handleUpgrade(request, socket, head, (ws) => {
          skyBrowserWss.emit('connection', ws, request);
        });
      } else if (url.pathname === '/api/sky/companion') {
        skyCompanionWss.handleUpgrade(request, socket, head, (ws) => {
          skyCompanionWss.emit('connection', ws, request);
        });
      } else {
        // Ignore non-API upgrades (e.g. dev tooling)
      }
    } catch {
      socket.destroy();
    }
  });

  skyBrowserWss.on('connection', async (clientWs: WebSocket, req) => {
    try {
      const fakeRes = { setHeader: () => {}, getHeader: () => undefined } as unknown as express.Response;
      const reqUrl = new URL(req.url || '/api/sky/ws', `http://${req.headers.host || 'localhost'}`);
      const token = reqUrl.searchParams.get('token');
      if (token) {
        req.headers.authorization = `Bearer ${token}`;
      }
      const { ownerKey } = await resolveImageJobOwner(req as express.Request, fakeRes, false);
      if (!ownerKey) {
        clientWs.close(1008, 'Session required');
        return;
      }
      sharedSkyEngine.attachBrowserSocket(ownerKey, clientWs, Boolean(getApiKey()));
    } catch {
      clientWs.close(1011, 'Unable to initialize session');
    }
  });

  skyCompanionWss.on('connection', (companionWs: WebSocket, req) => {
    try {
      const reqUrl = new URL(req.url || '/api/sky/companion', `http://${req.headers.host || 'localhost'}`);
      const token = reqUrl.searchParams.get('token') || '';
      const auth = sharedSkyEngine.authenticateCompanionToken(token);
      if (!auth) {
        companionWs.close(1008, 'Invalid companion token');
        return;
      }
      sharedSkyEngine.attachCompanionSocket(auth.ownerKey, auth.device, companionWs, {
        osVersion: reqUrl.searchParams.get('os') || undefined,
        appVersion: reqUrl.searchParams.get('version') || undefined,
        role: reqUrl.searchParams.get('role') || auth.device.platform,
      });
    } catch {
      companionWs.close(1011, 'Companion auth error');
    }
  });

  // Real-time automatic multilingual voice-to-text transcription (/api/transcribe-live)
  transcribeWss.on('connection', async (clientWs: WebSocket) => {
    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const liveClient = getLiveAiClient();
    if (!liveClient) {
      sendJson({
        type: 'error',
        error: 'NEXORA AI voice typing is not configured yet.',
      });
      clientWs.close();
      return;
    }

    sendJson({ type: 'status', state: 'connecting' });

    let session: Awaited<ReturnType<typeof liveClient.live.connect>> | null = null;
    let isClosed = false;
    let endingTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingAudio: string[] = [];

    const cleanup = () => {
      if (isClosed) return;
      isClosed = true;
      if (endingTimer) {
        clearTimeout(endingTimer);
        endingTimer = null;
      }
      pendingAudio.length = 0;
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
      session = null;
    };

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);

    clientWs.on('message', (raw) => {
      if (isClosed) return;
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; data?: string };
        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0 && msg.data.length <= 200_000) {
          if (session) {
            session.sendRealtimeInput({
              audio: {
                data: msg.data,
                mimeType: 'audio/pcm;rate=16000',
              },
            });
          } else if (pendingAudio.length < 40) {
            // Buffer first ~1-2s spoken while upstream session finishes opening
            pendingAudio.push(msg.data);
          }
        } else if (msg.type === 'end') {
          if (session) {
            try {
              session.sendRealtimeInput({ audioStreamEnd: true });
            } catch {
              // Ignore if stream end unsupported
            }
          }
          // Brief grace period so the final utterance flushes before closing
          if (!endingTimer) {
            endingTimer = setTimeout(() => {
              sendJson({ type: 'status', state: 'ended' });
              cleanup();
              clientWs.close();
            }, 650);
          }
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    try {
      const opened = await liveClient.live.connect({
        model: 'gemini-3.5-transcribe-live',
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            // Empty array enables automatic multilingual detection & mid-speech switching
            languageCodes: [],
          },
        },
        callbacks: {
          onopen: () => {
            sendJson({ type: 'status', state: 'listening' });
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed) return;
            const content = message.serverContent as
              | {
                  interimInputTranscription?: { text?: string };
                  inputTranscription?: { text?: string };
                }
              | undefined;
            if (content?.interimInputTranscription?.text) {
              sendJson({ type: 'interim', text: content.interimInputTranscription.text });
            }
            if (content?.inputTranscription?.text) {
              sendJson({ type: 'final', text: content.inputTranscription.text });
            }
          },
          onerror: (err: unknown) => {
            sendJson({ type: 'error', error: sanitizeErrorMessage(err) });
          },
          onclose: () => {
            if (!isClosed) {
              sendJson({ type: 'status', state: 'ended' });
              cleanup();
              clientWs.close();
            }
          },
        },
      });

      if (isClosed) {
        opened.close();
        return;
      }

      session = opened;
      for (const chunk of pendingAudio) {
        session.sendRealtimeInput({
          audio: { data: chunk, mimeType: 'audio/pcm;rate=16000' },
        });
      }
      pendingAudio.length = 0;
      sendJson({ type: 'status', state: 'listening' });
    } catch (err) {
      sendJson({ type: 'error', error: sanitizeErrorMessage(err) });
      cleanup();
      clientWs.close();
    }
  });

  liveWss.on('connection', async (clientWs: WebSocket, req) => {
    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const liveClient = getLiveAiClient();
    if (!liveClient) {
      sendJson({
        type: 'error',
        error: 'NEXORA AI live voice service is not configured yet.',
      });
      clientWs.close();
      return;
    }

    const requestUrl = new URL(req.url || '/api/live', `http://${req.headers.host || 'localhost'}`);
    const requestedVoice = requestUrl.searchParams.get('voice') || 'Zephyr';
    const voiceName = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : 'Zephyr';
    const requestedConvId = requestUrl.searchParams.get('conversationId') || '';
    let liveConversationId = isValidConversationId(requestedConvId)
      ? requestedConvId
      : `voice_${Date.now()}`;
    let liveMemoryUser: VerifiedSupabaseUser | null = null;
    let voiceUserTranscript = '';
    let voiceAssistantTranscript = '';

    // Support initial auth token via query param (optional); preferred method is { type: 'auth', token } WS frame
    const initialToken = requestUrl.searchParams.get('authToken');
    let initialMemoryBlock = '';
    if (initialToken && isSupabaseMemoryConfigured()) {
      liveMemoryUser = await verifySupabaseUserToken(initialToken);
      if (liveMemoryUser) {
        const bundle = await retrieveWorkingMemory(liveMemoryUser, '', getAiClient()).catch(() => null);
        if (bundle) initialMemoryBlock = buildWorkingMemoryPromptBlock(bundle, 1800);
      }
    }

    sendJson({ type: 'status', state: 'connecting' });

    let liveSession: Awaited<ReturnType<typeof liveClient.live.connect>> | null = null;
    let isClosed = false;

    const cleanup = () => {
      if (isClosed) return;
      isClosed = true;
      try {
        liveSession?.close();
      } catch {
        // Ignore close errors
      }
      liveSession = null;
    };

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);

    const LIVE_VOICE_TOOLS: FunctionDeclaration[] = [
      {
        name: 'get_live_weather',
        description:
          'Fetches the real-time weather report, temperature, humidity, wind speed, rain chance, today high/low, and tomorrow forecast for any city worldwide.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            city: {
              type: Type.STRING,
              description: 'City name, e.g. Hyderabad, Vijayawada, Mumbai, New York, London.',
            },
          },
          required: ['city'],
        },
      },
      {
        name: 'get_live_news',
        description:
          'Fetches the latest live breaking news headlines from worldwide, India, Telugu, technology, business, or sports feeds, or searches a specific news topic.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            category: {
              type: Type.STRING,
              description: 'One of: world, india, telugu, technology, business, sports.',
            },
            query: {
              type: Type.STRING,
              description: 'Optional topic keyword to search live news.',
            },
          },
        },
      },
      {
        name: 'get_live_markets',
        description:
          'Fetches delayed live exchange quotes for Indian Stock Market (NIFTY 50, SENSEX, BANK NIFTY, Reliance, TCS, Infosys, HDFC Bank), US Stock Market (S&P 500, NASDAQ, Dow Jones, Apple, NVIDIA, Microsoft), Live Financial Trading (Gold, Silver, Crude Oil WTI, USD/INR, EUR/USD, Bitcoin, Ethereum), or a specific ticker symbol.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            region: {
              type: Type.STRING,
              description: 'One of: all, india, us, trading.',
            },
            symbol: {
              type: Type.STRING,
              description: 'Optional ticker symbol such as AAPL, NVDA, RELIANCE.NS, BTC-USD, GC=F.',
            },
          },
        },
      },
      {
        name: 'get_live_web_search',
        description:
          'Searches live news and reference knowledge on the web when the user asks about a current event, public figure, topic, or fact.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: 'Search query in English or simple keywords.',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'get_current_time',
        description:
          'Returns the current live date and time in India (IST), US Eastern/Pacific, and UTC.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      },
      {
        name: 'remember_memory',
        description:
          'Saves an important fact, preference, name, goal, project decision, or reminder into the authenticated user’s permanent Supabase memory.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            content: {
              type: Type.STRING,
              description: 'Concise fact or instruction to remember permanently.',
            },
            memoryType: {
              type: Type.STRING,
              description: 'One of: long_term, episodic, short_term.',
            },
            category: {
              type: Type.STRING,
              description: 'One of: profile, preference, instruction, project, decision, goal, task, event.',
            },
          },
          required: ['content'],
        },
      },
      {
        name: 'recall_memory',
        description:
          'Searches the authenticated user’s permanent Supabase memory, past conversations, and dated episodic summaries to answer questions about earlier discussions or personal preferences.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: 'Topic, preference, date phrase (e.g. yesterday, last week), or question to recall.',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'get_platform_identity',
        description:
          'Retrieves the official backend-stored Founder and Co-Founder identity record for NEXORA AI. Call this ONLY when the user explicitly asks who founded, created, co-founded, or owns NEXORA AI.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      },
    ];

    const runLiveTool = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      try {
        if (name === 'get_live_weather') {
          const city = typeof args.city === 'string' && args.city.trim() ? args.city.trim() : 'Hyderabad';
          sendJson({ type: 'toolStatus', label: `Checking weather in ${city}…` });
          const weather = await fetchFullWeatherDashboard(city);
          if (!weather) return { error: `No weather data found for ${city}.` };
          return {
            location: `${weather.location.name}, ${weather.location.region} ${weather.location.country}`.trim(),
            temperatureC: weather.current.temperatureC,
            feelsLikeC: weather.current.feelsLikeC,
            condition: weather.current.condition,
            humidityPct: weather.current.humidityPct,
            windKmh: weather.current.windKmh,
            rainChancePct: weather.current.rainProbabilityPct,
            todayMinC: weather.daily[0]?.minC,
            todayMaxC: weather.daily[0]?.maxC,
            tomorrow: weather.daily[1] || null,
            source: weather.source,
            updatedAt: weather.fetchedAt,
          };
        }
        if (name === 'get_live_news') {
          const rawCat = typeof args.category === 'string' ? args.category.toLowerCase().trim() : 'world';
          const allowedCats = new Set(['world', 'india', 'telugu', 'technology', 'business', 'sports']);
          const category = allowedCats.has(rawCat) ? rawCat : 'world';
          const query = typeof args.query === 'string' ? args.query.trim() : '';
          sendJson({
            type: 'toolStatus',
            label: query ? `Searching news for ${query}…` : `Fetching live ${category} news…`,
          });
          const feed = await fetchNewsFeed(category, query);
          return {
            category: feed.category,
            headlines: feed.articles.slice(0, 6).map((a) => ({
              title: a.title,
              source: a.source,
              publishedAt: a.publishedAt,
            })),
            source: feed.source,
            fetchedAt: feed.fetchedAt,
          };
        }
        if (name === 'get_live_markets') {
          const rawRegion = typeof args.region === 'string' ? args.region.toLowerCase().trim() : 'all';
          const region: 'all' | 'india' | 'us' | 'trading' =
            rawRegion === 'india' || rawRegion === 'us' || rawRegion === 'trading'
              ? rawRegion
              : 'all';
          const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : undefined;
          const labelMap = {
            all: 'Checking US & India markets…',
            india: 'Checking Indian stock market…',
            us: 'Checking US stock market…',
            trading: 'Checking live trading rates…',
          };
          sendJson({
            type: 'toolStatus',
            label: symbol ? `Looking up ${symbol.toUpperCase()}…` : labelMap[region],
          });
          let symbols: string[];
          if (symbol) {
            symbols = [symbol.toUpperCase()];
          } else if (region === 'india') {
            symbols = ['^NSEI', '^BSESN', '^NSEBANK', 'RELIANCE.NS', 'TCS.NS', 'INFY.NS', 'HDFCBANK.NS'];
          } else if (region === 'us') {
            symbols = ['^GSPC', '^IXIC', '^DJI', 'AAPL', 'NVDA', 'MSFT'];
          } else if (region === 'trading') {
            symbols = ['GC=F', 'SI=F', 'CL=F', 'INR=X', 'EURUSD=X', 'BTC-USD', 'ETH-USD'];
          } else {
            symbols = ['^NSEI', '^BSESN', '^NSEBANK', '^GSPC', '^IXIC', '^DJI', 'GC=F', 'CL=F', 'INR=X', 'BTC-USD'];
          }
          const snap = await fetchMarketSnapshot(symbols);
          return {
            note: 'Delayed exchange quotes (~15 min). Speak the exact numeric price and currency from quotes; never output placeholders or guarantee profits.',
            quotes: snap.quotes.map((q) => ({
              name: q.label,
              symbol: q.symbol,
              exchange: q.exchange,
              price: q.price,
              currency: q.currency,
              change: q.change,
              changePercent: q.changePercent,
              delayLabel: q.delayLabel,
              timestamp: q.marketTime,
            })),
          };
        }
        if (name === 'get_live_web_search') {
          const query = typeof args.query === 'string' ? args.query.trim() : '';
          sendJson({ type: 'toolStatus', label: `Searching live web…` });
          const search = await performLiveWebSearch(query);
          return {
            query: search.query,
            results: search.results.slice(0, 5).map((r) => ({
              title: r.title,
              source: r.source,
              snippet: r.snippet,
              publishedAt: r.publishedAt,
            })),
          };
        }
        if (name === 'get_current_time') {
          const now = new Date();
          const fmt = (tz: string) =>
            new Intl.DateTimeFormat('en-US', {
              timeZone: tz,
              weekday: 'short',
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
              hour12: true,
            }).format(now);
          return {
            indiaIST: fmt('Asia/Kolkata'),
            usEastern: fmt('America/New_York'),
            usPacific: fmt('America/Los_Angeles'),
            utc: fmt('UTC'),
          };
        }
        if (name === 'remember_memory') {
          if (!liveMemoryUser) {
            return { saved: false, reason: 'User is not signed in to permanent memory yet.' };
          }
          const content = typeof args.content === 'string' ? args.content.trim() : '';
          if (!content) return { saved: false, reason: 'Empty memory content.' };
          if (isFounderOverwriteAttempt(content) || isProtectedPlatformIdentityFact(content)) {
            return {
              saved: false,
              reason: 'Official platform identity records are locked and can only be updated by an authorized administrator.',
            };
          }
          sendJson({ type: 'toolStatus', label: 'Saving to memory…' });
          const res = await saveMemory(
            liveMemoryUser,
            {
              content,
              memoryType: isValidMemoryType(args.memoryType) ? args.memoryType : 'long_term',
              category: typeof args.category === 'string' ? args.category : 'general',
              importance: 8,
              confidence: 0.94,
              sourceModality: 'voice',
              sourceProvider: 'gemini-live',
              sourceConversationId: liveConversationId,
            },
            getAiClient(),
          );
          return { saved: res.action !== 'skipped', action: res.action };
        }
        if (name === 'recall_memory') {
          if (!liveMemoryUser) {
            return { found: false, reason: 'User is not signed in to permanent memory yet.' };
          }
          const query = typeof args.query === 'string' ? args.query.trim() : '';
          sendJson({ type: 'toolStatus', label: 'Recalling past memory…' });
          const bundle = await retrieveWorkingMemory(liveMemoryUser, query, getAiClient());
          const contextText = buildWorkingMemoryPromptBlock(bundle, 1800);
          return {
            found: bundle.totalItems > 0,
            searchMode: bundle.searchMode,
            memories: contextText || 'No matching memories found.',
          };
        }
        if (name === 'get_platform_identity') {
          const { identity } = await sharedPlatformIdentity.resolve();
          return {
            platform: identity.platformName,
            founder: identity.founder,
            coFounder: identity.coFounder,
            lockedFromChat: true,
          };
        }
        return { error: `Unknown tool: ${name}` };
      } catch (err) {
        return { error: sanitizeErrorMessage(err) };
      }
    };

    try {
      const session = await liveClient.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          tools: [{ functionDeclarations: LIVE_VOICE_TOOLS }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction:
            'You are NEXORA AI in real-time voice conversation mode. Speak warmly, naturally, and concisely in the exact language the user speaks (Telugu, English, Hindi, Tamil, Malayalam, Kannada, etc.). ' +
            'Your only brand identity is NEXORA AI; never mention any other AI brand or model name. ' +
            'You have LIVE TOOLS for real-time data: call get_live_weather for weather reports, get_live_news for breaking/world/India/Telugu/tech/business/sports news, get_live_markets for Indian stock market (NIFTY 50, SENSEX, BANK NIFTY, Indian stocks), US stock market (S&P 500, NASDAQ, Dow Jones, Apple, NVIDIA, Microsoft), and live financial trading (Gold, Silver, Crude Oil, USD/INR, EUR/USD, Bitcoin, Ethereum), get_live_web_search for current events/facts, and get_current_time for time/date. ' +
            'Always call the matching tool before stating live news, weather, stock prices, or trading rates. Mention that market quotes are delayed (~15 min) and never guarantee profits. ' +
            'You are also an encouraging Exercise, Fitness, Yoga, Stretching, and Daily Wellness Coach: when asked about workouts, exercises, home fitness, weight loss, posture (including when the user turns on the camera), warmups, or cool-downs, give clear, safe, step-by-step spoken routines right away.' +
            ' You also have remember_memory and recall_memory tools connected to the user’s shared permanent memory across voice and text conversations.' +
            ' Only if the user explicitly asks who founded, created, co-founded, or owns NEXORA AI, call get_platform_identity and answer naturally in the user’s language without volunteering those names otherwise.' +
            (initialMemoryBlock ? `\n\n${initialMemoryBlock}` : ''),
        },
        callbacks: {
          onopen: () => {
            // Final 'listening' event is sent right after liveSession is assigned below
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              voiceUserTranscript += content.inputTranscription.text;
              sendJson({ type: 'inputTranscript', text: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              voiceAssistantTranscript += content.outputTranscription.text;
              sendJson({ type: 'outputTranscript', text: content.outputTranscription.text });
            }
            if (content?.modelTurn?.parts?.length) {
              let hasAudio = false;
              for (const part of content.modelTurn.parts) {
                if (part.inlineData?.data) {
                  hasAudio = true;
                  sendJson({ type: 'audio', data: part.inlineData.data });
                }
              }
              if (hasAudio) {
                sendJson({ type: 'status', state: 'speaking' });
              }
            }
            if (message.toolCall?.functionCalls?.length) {
              const calls = message.toolCall.functionCalls;
              sendJson({ type: 'status', state: 'thinking' });
              void Promise.all(
                calls.map(async (call) => {
                  const callId = call.id || '';
                  const callName = call.name || '';
                  const callArgs =
                    call.args && typeof call.args === 'object'
                      ? (call.args as Record<string, unknown>)
                      : {};
                  const result = await runLiveTool(callName, callArgs);
                  return {
                    id: callId,
                    name: callName,
                    response: result,
                  };
                }),
              ).then((functionResponses) => {
                if (isClosed || !liveSession) return;
                try {
                  liveSession.sendToolResponse({ functionResponses });
                } catch {
                  // Ignore closed session tool send errors
                }
              });
            }
            if (content?.interrupted) {
              sendJson({ type: 'interrupted' });
              sendJson({ type: 'status', state: 'listening' });
            }
            if (content?.turnComplete) {
              const turnUser = scrubSensitiveMemoryText(voiceUserTranscript);
              const turnAssistant = scrubSensitiveMemoryText(voiceAssistantTranscript);
              voiceUserTranscript = '';
              voiceAssistantTranscript = '';
              if (liveMemoryUser && (turnUser || turnAssistant)) {
                const activeUser = liveMemoryUser;
                const convId = liveConversationId;
                void (async () => {
                  await upsertConversation(activeUser, {
                    id: convId,
                    title: turnUser ? turnUser.slice(0, 64) : 'Live voice conversation',
                    lastMessagePreview: (turnAssistant || turnUser).slice(0, 180),
                    sourceModality: 'voice',
                  });
                  if (turnUser) {
                    await saveMessage(activeUser, {
                      conversationId: convId,
                      role: 'user',
                      content: turnUser,
                      modality: 'voice',
                      provider: 'gemini-live',
                    });
                  }
                  if (turnAssistant) {
                    await saveMessage(activeUser, {
                      conversationId: convId,
                      role: 'assistant',
                      content: turnAssistant,
                      modality: 'voice',
                      provider: 'gemini-live',
                    });
                  }
                  if (turnUser) {
                    await extractAndSaveTurnMemories(activeUser, getAiClient(), {
                      conversationId: convId,
                      userText: turnUser,
                      assistantText: turnAssistant,
                      modality: 'voice',
                      provider: 'gemini-live',
                    });
                  }
                })().catch(() => {});
              }
              sendJson({ type: 'toolStatus', label: '' });
              sendJson({ type: 'turnComplete' });
              sendJson({ type: 'status', state: 'listening' });
            }
          },
          onerror: (err: unknown) => {
            sendJson({ type: 'error', error: sanitizeErrorMessage(err) });
          },
          onclose: () => {
            if (!isClosed) {
              sendJson({ type: 'status', state: 'ended' });
              clientWs.close();
            }
          },
        },
      });

      if (isClosed) {
        session.close();
        return;
      }
      liveSession = session;
      sendJson({ type: 'status', state: 'listening' });
    } catch (err) {
      sendJson({ type: 'error', error: sanitizeErrorMessage(err) });
      cleanup();
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (isClosed || !liveSession) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          mimeType?: string;
          text?: string;
          token?: string;
          conversationId?: string;
        };
        if (msg.type === 'auth' && typeof msg.token === 'string' && isSupabaseMemoryConfigured()) {
          if (typeof msg.conversationId === 'string' && isValidConversationId(msg.conversationId)) {
            liveConversationId = msg.conversationId.trim();
          }
          void verifySupabaseUserToken(msg.token).then(async (verified) => {
            if (!verified || isClosed) return;
            liveMemoryUser = verified;
            const bundle = await retrieveWorkingMemory(verified, '', getAiClient()).catch(() => null);
            const block = bundle ? buildWorkingMemoryPromptBlock(bundle, 1400) : '';
            if (block && liveSession && !isClosed) {
              try {
                liveSession.sendRealtimeInput({
                  text: `[System context — keep private, do not read aloud unless relevant]\n${block}`,
                });
              } catch {
                // Ignore if session closed before context injection
              }
            }
          });
        } else if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } else if (
          msg.type === 'video' &&
          typeof msg.data === 'string' &&
          msg.data.length > 0 &&
          msg.data.length <= 500_000
        ) {
          const safeMime =
            msg.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
          liveSession.sendRealtimeInput({
            video: {
              data: msg.data,
              mimeType: safeMime,
            },
          });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          voiceUserTranscript += msg.text.trim().slice(0, 2000);
          sendJson({ type: 'status', state: 'thinking' });
          liveSession.sendRealtimeInput({ text: msg.text.trim().slice(0, 2000) });
        } else if (msg.type === 'end') {
          cleanup();
          clientWs.close();
        }
      } catch {
        // Ignore malformed client frames
      }
    });
  });

  sharedRouter.startBackgroundRecoveryScheduler(5 * 60 * 1000);
  sharedAgentEngine.startWorker();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXORA AI server running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start NEXORA AI server:', err);
  process.exit(1);
});
