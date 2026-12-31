import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ProviderAdapter } from './adapters.ts';
import { MultiBrainRouter } from './router.ts';
import { ProviderRegistryState, sanitizeNexoraPublicError } from './routerState.ts';
import { DEFAULT_PROVIDER_ORDER, ProviderRequestError, type ProviderId } from './types.ts';
import { scrubRouterErrorText } from '../../src/lib/supabaseRouter.ts';

const FORBIDDEN_PUBLIC_TERMS =
  /\b(anthropic|claude|openai|chatgpt|gpt-?\d|gemini|google\s*ai|vertex|supabase|pollinations|hugging\s*face|huggingface|cloudflare|hf_token|api[_\s-]?key|settings\s*>\s*secrets|could not respond right now|cloud is not responding|provider connection failed)\b/i;

function makeState(configured: ProviderId[]): ProviderRegistryState {
  const state = new ProviderRegistryState();
  for (const id of DEFAULT_PROVIDER_ORDER) {
    const active = configured.includes(id);
    state.updateConfig(id, { enabled: active });
    state.setMemoryKey(id, active ? `dummy-key-${id}` : '');
  }
  return state;
}

function makeAdapter(
  id: ProviderId,
  fn: (onDelta: (t: string) => void) => Promise<void>,
): ProviderAdapter {
  return {
    id,
    async streamChat(_params, { onDelta }) {
      await fn(onDelta);
      return { usage: { inputTokens: 12, outputTokens: 8 } };
    },
    async testConnection() {
      return { ok: true, latencyMs: 10, detail: 'ok' };
    },
  };
}

describe('Hidden AI provider architecture & friendly failure handling', () => {
  it('scrubs provider, cloud, secret, and raw technical strings from both backend and frontend sanitizers', () => {
    const samples = [
      'Anthropic Claude failed with invalid API key sk-ant-secret1234567890',
      'OpenAI GPT-6.2 HTTP 429 quota exceeded',
      'Supabase Edge Function returned 502 Bad Gateway',
      'NEXORA AI could not respond right now.',
      'Cloud is not responding',
      'Provider connection failed',
      'fetch failed ECONNREFUSED 127.0.0.1:443',
      'Pollinations / Hugging Face HF_TOKEN missing in Settings > Secrets',
      'Image vision analyze timeout after 45s',
    ];

    for (const raw of samples) {
      const serverMsg = sanitizeNexoraPublicError(raw);
      const clientMsg = scrubRouterErrorText(raw);
      assert.equal(FORBIDDEN_PUBLIC_TERMS.test(serverMsg), false, `Server leaked: ${serverMsg}`);
      assert.equal(FORBIDDEN_PUBLIC_TERMS.test(clientMsg), false, `Client leaked: ${clientMsg}`);
      assert.ok(serverMsg.length > 8);
      assert.ok(clientMsg.length > 8);
    }
  });

  it('recovers automatically when primary model is unavailable (404) and secondary is healthy', async () => {
    const state = makeState(['claude', 'openai', 'gemini']);
    const router = new MultiBrainRouter(state, {
      claude: makeAdapter('claude', async () => {
        throw new ProviderRequestError('Model not found', { status: 404, kind: 'unsupported_model' });
      }),
      openai: makeAdapter('openai', async (onDelta) => {
        onDelta('Hello! How can I help you today?');
      }),
      gemini: makeAdapter('gemini', async (onDelta) => {
        onDelta('Backup reply');
      }),
    });

    let out = '';
    const outcome = await router.routeChatStream(
      {
        messages: [{ role: 'user', content: 'Hi' }],
        systemInstruction: 'You are NEXORA AI.',
        responseStyle: 'balanced',
      },
      { onDelta: (d) => (out += d) },
    );

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.providerId, 'openai');
      assert.deepEqual(outcome.attempted, ['claude', 'openai']);
      assert.equal(outcome.failedOver, true);
    }
    assert.equal(out, 'Hello! How can I help you today?');
  });

  it('returns friendly zero-leak message when all providers fail or none are configured', async () => {
    const emptyState = makeState([]);
    const emptyRouter = new MultiBrainRouter(emptyState);
    const res = await emptyRouter.routeChatStream(
      {
        messages: [{ role: 'user', content: 'Hello' }],
        systemInstruction: 'You are NEXORA AI.',
        responseStyle: 'balanced',
      },
      { onDelta: () => {} },
    );
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(FORBIDDEN_PUBLIC_TERMS.test(res.message), false, `Leaked: ${res.message}`);
      assert.match(res.message, /trouble responding/i);
    }

    const visionRes = await emptyRouter.routeChatStream(
      {
        messages: [
          {
            role: 'user',
            content: 'What is in this image?',
            attachments: [{ name: 'test.png', mimeType: 'image/png', data: 'aGVsbG8=' }],
          },
        ],
        systemInstruction: 'You are NEXORA AI.',
        responseStyle: 'balanced',
      },
      { onDelta: () => {} },
    );
    assert.equal(visionRes.ok, false);
    if (!visionRes.ok) {
      assert.equal(FORBIDDEN_PUBLIC_TERMS.test(visionRes.message), false);
      assert.match(visionRes.message, /analyze that image/i);
    }
  });
});
