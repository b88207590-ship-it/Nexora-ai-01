import { GoogleGenAI } from '@google/genai';
import {
  classifyProviderError,
  estimateTokensFromText,
  parseRetryAfterMs,
} from './routerState.ts';
import {
  PROVIDER_DEFINITIONS,
  ProviderRequestError,
  type IncomingAttachment,
  type ProviderId,
  type RouterChatRequest,
  type TokenUsage,
  type UnifiedChatMessage,
} from './types.ts';

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ALLOWED_TEXT_DOC_MIME = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]);

const CHAT_TIMEOUT_MS = 45_000;
const TEST_TIMEOUT_MS = 12_000;

export interface StreamCallbacks {
  onDelta: (text: string) => void;
}

export interface ProviderStreamResult {
  usage: TokenUsage;
}

export type ProviderTestOutcome =
  | { ok: true; latencyMs: number; detail: string }
  | { ok: false; error: string; kind: ProviderRequestError['kind']; status?: number };

export interface ProviderAdapter {
  id: ProviderId;
  streamChat: (
    params: {
      apiKey: string;
      model: string;
      request: RouterChatRequest;
    },
    callbacks: StreamCallbacks,
  ) => Promise<ProviderStreamResult>;
  testConnection: (params: {
    apiKey: string;
    model: string;
  }) => Promise<ProviderTestOutcome>;
}

function safeDecodeTextAttachment(att: IncomingAttachment): string | null {
  if (!ALLOWED_TEXT_DOC_MIME.has(att.mimeType)) return null;
  try {
    return Buffer.from(att.data, 'base64').toString('utf8').slice(0, 20_000);
  } catch {
    return null;
  }
}

function estimatePromptTokens(request: RouterChatRequest): number {
  let chars = request.systemInstruction.length;
  for (const m of request.messages) {
    chars += m.content.length;
    if (m.attachments?.length) {
      chars += m.attachments.length * 400;
    }
  }
  return Math.max(1, Math.ceil(chars / 4));
}

function combineAbortSignals(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void; isTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Request timed out.'));
  }, timeoutMs);

  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    isTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

function buildErrorFromResponse(
  status: number,
  bodyText: string,
  retryAfterHeader: string | null,
): ProviderRequestError {
  let message = bodyText.slice(0, 300);
  try {
    const json = JSON.parse(bodyText) as {
      error?: { message?: string; type?: string; code?: string } | string;
      message?: string;
    };
    if (typeof json.error === 'string') {
      message = json.error;
    } else if (json.error?.message) {
      message = `${json.error.code || json.error.type ? `[${json.error.code || json.error.type}] ` : ''}${json.error.message}`;
    } else if (json.message) {
      message = json.message;
    }
  } catch {
    // Keep truncated raw text
  }
  const kind = classifyProviderError(status, message);
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
  return new ProviderRequestError(message || `HTTP ${status}`, { status, kind, retryAfterMs });
}

function wrapFetchError(err: unknown, isTimeout: boolean, callerAborted: boolean): never {
  if (err instanceof ProviderRequestError) throw err;
  if (callerAborted) throw err;
  const raw = err instanceof Error ? err.message : String(err);
  if (isTimeout) {
    throw new ProviderRequestError('Provider request timed out.', { kind: 'timeout' });
  }
  const kind = classifyProviderError(undefined, raw);
  throw new ProviderRequestError(raw || 'Network error', { kind });
}

/** Translates shared NEXORA history to OpenAI Chat Completions format. */
export function translateToOpenAiMessages(
  messages: UnifiedChatMessage[],
  systemInstruction: string,
  opts: { supportsVision: boolean; systemRole: 'system' | 'developer' },
): Array<{ role: string; content: string | Array<Record<string, unknown>> }> {
  const out: Array<{ role: string; content: string | Array<Record<string, unknown>> }> = [];
  if (systemInstruction.trim()) {
    out.push({ role: opts.systemRole, content: systemInstruction.trim() });
  }

  for (const msg of messages.slice(-24)) {
    if (msg.role === 'assistant') {
      out.push({ role: 'assistant', content: msg.content.slice(0, 16_000) || ' ' });
      continue;
    }

    const validAtts = Array.isArray(msg.attachments) ? msg.attachments.slice(0, 4) : [];
    const hasImages =
      opts.supportsVision &&
      validAtts.some(
        (a) => ALLOWED_IMAGE_MIME.has(a.mimeType) && a.data.length > 0 && a.data.length <= 7_000_000,
      );

    if (!hasImages) {
      const textParts: string[] = [];
      for (const att of validAtts) {
        const decoded = safeDecodeTextAttachment(att);
        if (decoded !== null) {
          textParts.push(`[Attached file: ${String(att.name || 'file').slice(0, 100)}]\n${decoded}`);
        } else if (ALLOWED_IMAGE_MIME.has(att.mimeType)) {
          textParts.push(
            `[Attached image "${String(att.name || 'image').slice(0, 100)}" omitted: active model does not support vision]`,
          );
        } else if (att.mimeType === 'application/pdf') {
          textParts.push(
            `[Attached PDF "${String(att.name || 'document.pdf').slice(0, 100)}" omitted: active model does not accept raw PDF binaries]`,
          );
        }
      }
      if (msg.content.trim()) {
        textParts.push(msg.content.slice(0, 16_000));
      }
      out.push({ role: 'user', content: textParts.join('\n\n') || ' ' });
      continue;
    }

    const contentBlocks: Array<Record<string, unknown>> = [];
    for (const att of validAtts) {
      if (ALLOWED_IMAGE_MIME.has(att.mimeType) && att.data.length > 0 && att.data.length <= 7_000_000) {
        contentBlocks.push({
          type: 'image_url',
          image_url: { url: `data:${att.mimeType};base64,${att.data}` },
        });
      } else {
        const decoded = safeDecodeTextAttachment(att);
        if (decoded !== null) {
          contentBlocks.push({
            type: 'text',
            text: `[Attached file: ${String(att.name || 'file').slice(0, 100)}]\n${decoded}`,
          });
        } else if (att.mimeType === 'application/pdf') {
          contentBlocks.push({
            type: 'text',
            text: `[Attached PDF "${String(att.name || 'document.pdf').slice(0, 100)}" omitted: active model does not accept raw PDF binaries]`,
          });
        }
      }
    }
    if (msg.content.trim() || contentBlocks.length === 0) {
      contentBlocks.push({ type: 'text', text: msg.content.slice(0, 16_000) || ' ' });
    }
    out.push({ role: 'user', content: contentBlocks });
  }

  return out;
}

/** Translates shared NEXORA history to Anthropic Messages API format. */
export function translateToAnthropicMessages(
  messages: UnifiedChatMessage[],
): Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> {
  const out: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = [];
  for (const msg of messages.slice(-24)) {
    const blocks: Array<Record<string, unknown>> = [];
    if (msg.role === 'user' && Array.isArray(msg.attachments)) {
      for (const att of msg.attachments.slice(0, 4)) {
        if (!att || typeof att.data !== 'string' || att.data.length > 7_000_000) continue;
        if (ALLOWED_IMAGE_MIME.has(att.mimeType) && att.data.length > 0) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: att.mimeType, data: att.data },
          });
        } else if (att.mimeType === 'application/pdf' && att.data.length > 0) {
          blocks.push({
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: att.data },
          });
        } else {
          const decoded = safeDecodeTextAttachment(att);
          if (decoded !== null) {
            blocks.push({
              type: 'text',
              text: `[Attached file: ${String(att.name || 'file').slice(0, 100)}]\n${decoded}`,
            });
          }
        }
      }
    }
    const text = msg.content.slice(0, 16_000);
    if (text || blocks.length === 0) {
      blocks.push({ type: 'text', text: text || ' ' });
    }
    out.push({ role: msg.role, content: blocks });
  }
  return out;
}

async function readOpenAiSseStream(
  response: Response,
  callbacks: StreamCallbacks,
): Promise<{ outputText: string; usage: TokenUsage | null }> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new ProviderRequestError('Empty response stream from provider.', { kind: 'transient' });
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let outputText = '';
  let usage: TokenUsage | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payloadStr = line.slice(5).trim();
      if (!payloadStr || payloadStr === '[DONE]') continue;

      let parsed: {
        error?: { message?: string };
        choices?: Array<{
          delta?: { content?: string | Array<{ type?: string; text?: string }> };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      try {
        parsed = JSON.parse(payloadStr) as typeof parsed;
      } catch {
        continue;
      }

      if (parsed.error?.message) {
        const kind = classifyProviderError(undefined, parsed.error.message);
        throw new ProviderRequestError(parsed.error.message, { kind });
      }

      const deltaContent = parsed.choices?.[0]?.delta?.content;
      if (typeof deltaContent === 'string' && deltaContent) {
        outputText += deltaContent;
        callbacks.onDelta(deltaContent);
      } else if (Array.isArray(deltaContent)) {
        for (const part of deltaContent) {
          if (part?.type === 'text' && typeof part.text === 'string' && part.text) {
            outputText += part.text;
            callbacks.onDelta(part.text);
          }
        }
      }

      if (parsed.usage) {
        usage = {
          inputTokens: Number(parsed.usage.prompt_tokens) || 0,
          outputTokens: Number(parsed.usage.completion_tokens) || 0,
        };
      }
    }
  }

  // Flush any trailing SSE line received without a final newline
  if (buffer.trim()) {
    const line = buffer.trim();
    if (line.startsWith('data:')) {
      const payloadStr = line.slice(5).trim();
      if (payloadStr && payloadStr !== '[DONE]') {
        try {
          const parsed = JSON.parse(payloadStr) as {
            choices?: Array<{ delta?: { content?: string | Array<{ type?: string; text?: string }> } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const deltaContent = parsed.choices?.[0]?.delta?.content;
          if (typeof deltaContent === 'string' && deltaContent) {
            outputText += deltaContent;
            callbacks.onDelta(deltaContent);
          } else if (Array.isArray(deltaContent)) {
            for (const part of deltaContent) {
              if (part?.type === 'text' && typeof part.text === 'string' && part.text) {
                outputText += part.text;
                callbacks.onDelta(part.text);
              }
            }
          }
          if (parsed.usage) {
            usage = {
              inputTokens: Number(parsed.usage.prompt_tokens) || 0,
              outputTokens: Number(parsed.usage.completion_tokens) || 0,
            };
          }
        } catch {
          // Ignore incomplete final frame
        }
      }
    }
  }

  return { outputText, usage };
}

/** Anthropic Claude Messages API — https://api.anthropic.com/v1/messages (Secondary #2) */
export const claudeAdapter: ProviderAdapter = {
  id: 'claude',
  async streamChat({ apiKey, model, request }, callbacks) {
    const messages = translateToAnthropicMessages(request.messages);
    const { signal, cleanup, isTimeout } = combineAbortSignals(request.signal, CHAT_TIMEOUT_MS);

    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: request.responseStyle === 'detailed' ? 4096 : 2048,
          system: request.systemInstruction.trim() || undefined,
          messages,
          stream: true,
        }),
        signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw buildErrorFromResponse(res.status, text, res.headers.get('retry-after'));
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new ProviderRequestError('Empty response stream from provider.', { kind: 'transient' });
      }
      const decoder = new TextDecoder();
      let buffer = '';
      let outputText = '';
      let inputTokens = 0;
      let outputTokens = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr) continue;
          let evt: {
            type?: string;
            error?: { message?: string };
            delta?: { type?: string; text?: string };
            message?: { usage?: { input_tokens?: number } };
            usage?: { output_tokens?: number };
          };
          try {
            evt = JSON.parse(payloadStr) as typeof evt;
          } catch {
            continue;
          }

          if (evt.type === 'error' && evt.error?.message) {
            throw new ProviderRequestError(evt.error.message, {
              kind: classifyProviderError(undefined, evt.error.message),
            });
          }
          if (evt.type === 'message_start' && evt.message?.usage?.input_tokens) {
            inputTokens = Number(evt.message.usage.input_tokens) || 0;
          }
          if (
            evt.type === 'content_block_delta' &&
            evt.delta?.type === 'text_delta' &&
            evt.delta.text
          ) {
            outputText += evt.delta.text;
            callbacks.onDelta(evt.delta.text);
          }
          if (evt.type === 'message_delta' && evt.usage?.output_tokens) {
            outputTokens = Number(evt.usage.output_tokens) || 0;
          }
        }
      }

      // Flush any trailing SSE line received without a final newline
      if (buffer.trim()) {
        const line = buffer.trim();
        if (line.startsWith('data:')) {
          const payloadStr = line.slice(5).trim();
          if (payloadStr) {
            try {
              const evt = JSON.parse(payloadStr) as {
                type?: string;
                delta?: { type?: string; text?: string };
                usage?: { output_tokens?: number };
              };
              if (
                evt.type === 'content_block_delta' &&
                evt.delta?.type === 'text_delta' &&
                evt.delta.text
              ) {
                outputText += evt.delta.text;
                callbacks.onDelta(evt.delta.text);
              }
              if (evt.type === 'message_delta' && evt.usage?.output_tokens) {
                outputTokens = Number(evt.usage.output_tokens) || 0;
              }
            } catch {
              // Ignore incomplete final frame
            }
          }
        }
      }

      if (!outputText) {
        throw new ProviderRequestError('Provider returned an empty response.', { kind: 'transient' });
      }

      return {
        usage: {
          inputTokens: inputTokens || estimatePromptTokens(request),
          outputTokens: outputTokens || estimateTokensFromText(outputText),
        },
      };
    } catch (err) {
      wrapFetchError(err, isTimeout(), Boolean(request.signal?.aborted));
    } finally {
      cleanup();
    }
  },

  async testConnection({ apiKey, model }) {
    const startedAt = Date.now();
    const { signal, cleanup, isTimeout } = combineAbortSignals(undefined, TEST_TIMEOUT_MS);
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
        }),
        signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = buildErrorFromResponse(res.status, text, res.headers.get('retry-after'));
        return { ok: false, error: err.message, kind: err.kind, status: err.status };
      }
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: `Connected (${model})`,
      };
    } catch (err) {
      const kind = isTimeout()
        ? 'timeout'
        : classifyProviderError(undefined, err instanceof Error ? err.message : String(err));
      return {
        ok: false,
        error: isTimeout()
          ? 'Connection timed out.'
          : err instanceof Error
            ? err.message
            : 'Network error.',
        kind,
      };
    } finally {
      cleanup();
    }
  },
};

/** OpenAI Chat Completions API — https://api.openai.com/v1/chat/completions (Primary #1) */
export const openaiAdapter: ProviderAdapter = {
  id: 'openai',
  async streamChat({ apiKey, model, request }, callbacks) {
    const def = PROVIDER_DEFINITIONS.openai;
    const modelMeta = def.models.find((m) => m.id === model) || def.models[0];
    const messages = translateToOpenAiMessages(request.messages, request.systemInstruction, {
      supportsVision: modelMeta.supportsVision,
      systemRole: 'system',
    });

    const { signal, cleanup, isTimeout } = combineAbortSignals(request.signal, CHAT_TIMEOUT_MS);
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw buildErrorFromResponse(res.status, text, res.headers.get('retry-after'));
      }

      const { outputText, usage } = await readOpenAiSseStream(res, callbacks);
      if (!outputText) {
        throw new ProviderRequestError('Provider returned an empty response.', { kind: 'transient' });
      }

      return {
        usage: usage || {
          inputTokens: estimatePromptTokens(request),
          outputTokens: estimateTokensFromText(outputText),
        },
      };
    } catch (err) {
      wrapFetchError(err, isTimeout(), Boolean(request.signal?.aborted));
    } finally {
      cleanup();
    }
  },

  async testConnection({ apiKey, model }) {
    const startedAt = Date.now();
    const { signal, cleanup, isTimeout } = combineAbortSignals(undefined, TEST_TIMEOUT_MS);
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          // Modern GPT-6 / GPT-5 endpoints use max_completion_tokens
          max_completion_tokens: 16,
          stream: false,
        }),
        signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = buildErrorFromResponse(res.status, text, res.headers.get('retry-after'));
        return { ok: false, error: err.message, kind: err.kind, status: err.status };
      }
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: `Connected (${model})`,
      };
    } catch (err) {
      const kind = isTimeout()
        ? 'timeout'
        : classifyProviderError(undefined, err instanceof Error ? err.message : String(err));
      return {
        ok: false,
        error: isTimeout()
          ? 'Connection timed out.'
          : err instanceof Error
            ? err.message
            : 'Network error.',
        kind,
      };
    } finally {
      cleanup();
    }
  },
};

const geminiClientCache = new Map<string, GoogleGenAI>();

function getGeminiClient(apiKey: string): GoogleGenAI {
  const cached = geminiClientCache.get(apiKey);
  if (cached) return cached;
  const created = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  if (geminiClientCache.size > 4) {
    geminiClientCache.clear();
  }
  geminiClientCache.set(apiKey, created);
  return created;
}

function buildGeminiInteractionInput(messages: UnifiedChatMessage[]) {
  return messages.slice(-24).map((msg) => {
    const contentBlocks: Array<Record<string, unknown>> = [];
    if (msg.role === 'user' && Array.isArray(msg.attachments)) {
      for (const att of msg.attachments.slice(0, 4)) {
        if (!att || typeof att.data !== 'string' || typeof att.mimeType !== 'string') continue;
        if (att.data.length > 7_000_000) continue;
        if (ALLOWED_IMAGE_MIME.has(att.mimeType)) {
          contentBlocks.push({ type: 'image', mime_type: att.mimeType, data: att.data });
        } else if (att.mimeType === 'application/pdf') {
          contentBlocks.push({ type: 'document', mime_type: 'application/pdf', data: att.data });
        } else {
          const decoded = safeDecodeTextAttachment(att);
          if (decoded !== null) {
            contentBlocks.push({
              type: 'text',
              text: `[Attached file: ${String(att.name || 'file').slice(0, 100)}]\n${decoded}`,
            });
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

/** Google Gemini via official @google/genai Interactions API (Third Backup #3) */
export const geminiAdapter: ProviderAdapter = {
  id: 'gemini',
  async streamChat({ apiKey, model, request }, callbacks) {
    const client = getGeminiClient(apiKey);
    const recent = request.messages.slice(-24);
    const isSinglePlainText =
      recent.length === 1 &&
      recent[0].role === 'user' &&
      (!recent[0].attachments || recent[0].attachments.length === 0);
    const interactionInput = isSinglePlainText
      ? recent[0].content.slice(0, 16_000) || ' '
      : buildGeminiInteractionInput(recent);
    const supportsMinimalThinking =
      model.includes('flash-lite') || model.includes('helium');
    const thinkingLevel =
      request.responseStyle === 'detailed'
        ? 'medium'
        : supportsMinimalThinking
          ? 'minimal'
          : 'low';
    const { signal, cleanup, isTimeout } = combineAbortSignals(request.signal, CHAT_TIMEOUT_MS);
    let outputText = '';
    try {
      const generationConfig =
        model.startsWith('gemini-2.5') ? undefined : { thinking_level: thinkingLevel };
      const stream = await client.interactions.create(
        {
          model,
          input: interactionInput as never,
          system_instruction: request.systemInstruction,
          ...(generationConfig ? { generation_config: generationConfig as never } : {}),
          stream: true,
          store: false,
        },
        {
          timeout: CHAT_TIMEOUT_MS,
          maxRetries: 0,
          signal,
        } as never,
      );

      let streamErrorMessage = '';
      for await (const event of stream) {
        if (signal.aborted) break;
        const ev = event as {
          event_type?: string;
          delta?: { type?: string; text?: string };
          error?: { message?: string };
          interaction?: { status?: string };
        };
        if (
          (ev.event_type === 'step.delta' || ev.event_type === 'content.delta') &&
          ev.delta?.type === 'text' &&
          ev.delta.text
        ) {
          outputText += ev.delta.text;
          callbacks.onDelta(ev.delta.text);
        } else if (ev.event_type === 'error' || ev.event_type === 'interaction.failed') {
          streamErrorMessage = ev.error?.message || 'Upstream stream ended with an error.';
        }
      }

      if (isTimeout() && !outputText) {
        throw new ProviderRequestError('Provider request timed out.', { kind: 'timeout' });
      }

      if (streamErrorMessage && !request.signal?.aborted) {
        throw new ProviderRequestError(streamErrorMessage, { kind: 'transient' });
      }

      if (!outputText && !request.signal?.aborted) {
        throw new ProviderRequestError('Provider returned an empty response.', { kind: 'transient' });
      }

      return {
        usage: {
          inputTokens: estimatePromptTokens(request),
          outputTokens: estimateTokensFromText(outputText),
        },
      };
    } catch (err) {
      if (isTimeout()) {
        throw new ProviderRequestError('Provider request timed out.', { kind: 'timeout' });
      }
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : undefined;
      const raw = err instanceof Error ? err.message : String(err);
      const kind = classifyProviderError(status, raw);
      console.warn(`[NEXORA Gemini] model=${model} status=${status ?? 'none'} kind=${kind}`);
      throw new ProviderRequestError(raw, { status, kind });
    } finally {
      cleanup();
    }
  },

  async testConnection({ apiKey, model }) {
    const startedAt = Date.now();
    const { signal, cleanup, isTimeout } = combineAbortSignals(undefined, TEST_TIMEOUT_MS);
    try {
      const client = getGeminiClient(apiKey);
      const interaction = await client.interactions.create(
        {
          model,
          input: 'Reply with OK.',
          generation_config: { thinking_level: 'minimal' } as never,
          store: false,
        },
        {
          timeout: TEST_TIMEOUT_MS,
          maxRetries: 0,
          signal,
        } as never,
      );
      if (!interaction) {
        return { ok: false, error: 'No response returned.', kind: 'transient' };
      }
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        detail: `Connected (${model})`,
      };
    } catch (err) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : undefined;
      const raw = isTimeout() ? 'Connection timed out.' : err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: raw.slice(0, 180),
        kind: isTimeout() ? 'timeout' : classifyProviderError(status, raw),
        status,
      };
    } finally {
      cleanup();
    }
  },
};

export const DEFAULT_ADAPTERS: Record<ProviderId, ProviderAdapter> = {
  claude: claudeAdapter,
  openai: openaiAdapter,
  gemini: geminiAdapter,
};
