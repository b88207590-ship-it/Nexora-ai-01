import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SUPABASE_PROVIDER_FALLBACK_ORDER,
  buildSupabaseRouterHeaders,
  extractTextFromRouterPayload,
  getSupabaseAiRouterUrl,
  resolveSupabaseUrl,
  scrubRouterErrorText,
  sendChatToSupabaseRouter,
} from './supabaseRouter.ts';

const TEST_SUPABASE_URL = 'https://example-project.supabase.co';

describe('Supabase ai-router Edge Function client', () => {
  it('resolves explicit Supabase Project URL and ai-router Edge Function URL without hardcoded defaults', () => {
    assert.equal(resolveSupabaseUrl(undefined), '');
    assert.equal(resolveSupabaseUrl('   '), '');
    assert.equal(getSupabaseAiRouterUrl(undefined), '');
    assert.equal(
      resolveSupabaseUrl(`${TEST_SUPABASE_URL}///`),
      TEST_SUPABASE_URL,
    );
    assert.equal(
      resolveSupabaseUrl(`${TEST_SUPABASE_URL}/functions/v1/ai-router/`),
      TEST_SUPABASE_URL,
    );
    assert.equal(
      getSupabaseAiRouterUrl(`${TEST_SUPABASE_URL}/functions/v1/ai-router`),
      `${TEST_SUPABASE_URL}/functions/v1/ai-router`,
    );
    assert.equal(
      getSupabaseAiRouterUrl(`${TEST_SUPABASE_URL}/functions/v1`),
      `${TEST_SUPABASE_URL}/functions/v1/ai-router`,
    );
    assert.equal(
      getSupabaseAiRouterUrl(TEST_SUPABASE_URL),
      `${TEST_SUPABASE_URL}/functions/v1/ai-router`,
    );
    assert.deepEqual([...SUPABASE_PROVIDER_FALLBACK_ORDER], ['claude', 'openai', 'gemini']);
  });

  it('includes required Authorization and apikey headers', () => {
    const headers = buildSupabaseRouterHeaders('sb_publishable_test_key');
    assert.equal(headers['Content-Type'], 'application/json');
    assert.equal(headers.Authorization, 'Bearer sb_publishable_test_key');
    assert.equal(headers.apikey, 'sb_publishable_test_key');
  });

  it('parses NEXORA SSE, OpenAI SSE/JSON, Anthropic SSE/JSON, and generic JSON payloads', () => {
    assert.deepEqual(extractTextFromRouterPayload({ type: 'delta', text: 'Hi' }), { delta: 'Hi' });
    assert.deepEqual(
      extractTextFromRouterPayload({ choices: [{ delta: { content: 'Hello' } }] }),
      { delta: 'Hello' },
    );
    assert.deepEqual(
      extractTextFromRouterPayload({ choices: [{ message: { content: 'Done' } }] }),
      { delta: 'Done', done: true },
    );
    assert.deepEqual(
      extractTextFromRouterPayload({
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'Claude' },
      }),
      { delta: 'Claude' },
    );
    assert.deepEqual(extractTextFromRouterPayload({ reply: 'Answer' }), {
      delta: 'Answer',
      done: true,
    });
    assert.deepEqual(extractTextFromRouterPayload({ type: 'done' }), { done: true });
    assert.deepEqual(extractTextFromRouterPayload({ type: 'meta', brand: 'NEXORA AI' }), {
      meta: { brand: 'NEXORA AI' },
    });
    assert.deepEqual(
      extractTextFromRouterPayload({
        type: 'meta',
        providerId: 'claude',
        model: 'claude-sonnet-5-6',
        failedOver: true,
        attempted: ['gemini', 'claude'],
      }),
      {
        meta: {
          brand: 'NEXORA AI',
          providerId: 'claude',
          model: 'claude-sonnet-5-6',
          failedOver: true,
          attempted: ['gemini', 'claude'],
        },
      },
    );
    const err = extractTextFromRouterPayload({ type: 'error', error: 'OpenAI key invalid sk-proj-secret12345678' });
    assert.ok(err.error);
    assert.equal(/openai|sk-proj-/i.test(err.error || ''), false);
  });

  it('redacts secrets and brand names in error text', () => {
    const scrubbed = scrubRouterErrorText('Anthropic Claude failed with sb_secret_abc123 and AIzaSyD12345');
    assert.equal(/anthropic|claude|sb_secret_|AIzaSyD/i.test(scrubbed), false);
  });

  it('throws a clear configuration error when VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY is missing', async () => {
    await assert.rejects(
      () =>
        sendChatToSupabaseRouter({
          messages: [{ role: 'user', content: 'Hello' }],
          responseStyle: 'balanced',
          onDelta: () => {},
          config: {
            supabaseUrl: '',
            publishableKey: 'sb_publishable_demo',
          },
        }),
      /VITE_SUPABASE_URL/,
    );
    await assert.rejects(
      () =>
        sendChatToSupabaseRouter({
          messages: [{ role: 'user', content: 'Hello' }],
          responseStyle: 'balanced',
          onDelta: () => {},
          config: {
            supabaseUrl: TEST_SUPABASE_URL,
            publishableKey: '',
          },
        }),
      /VITE_SUPABASE_PUBLISHABLE_KEY/,
    );
  });

  it('sends POST with Authorization, apikey, and Claude -> OpenAI -> Gemini order to ai-router', async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    globalThis.fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers || {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ reply: 'Hello from NEXORA AI' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    try {
      const deltas: string[] = [];
      const res = await sendChatToSupabaseRouter({
        messages: [{ role: 'user', content: 'Hi' }],
        responseStyle: 'balanced',
        onDelta: (chunk) => deltas.push(chunk),
        config: {
          supabaseUrl: TEST_SUPABASE_URL,
          publishableKey: 'sb_publishable_demo',
        },
      });
      assert.equal(capturedUrl, `${TEST_SUPABASE_URL}/functions/v1/ai-router`);
      assert.equal(capturedHeaders.Authorization, 'Bearer sb_publishable_demo');
      assert.equal(capturedHeaders.apikey, 'sb_publishable_demo');
      assert.deepEqual(capturedBody.providerOrder, ['claude', 'openai', 'gemini']);
      assert.equal(res.error, null);
      assert.equal(res.text, 'Hello from NEXORA AI');
      assert.deepEqual(deltas, ['Hello from NEXORA AI']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('streams SSE chunks from ai-router without duplication', async () => {
    const originalFetch = globalThis.fetch;
    const ssePayload =
      'data: {"type":"delta","text":"Hello "}\n\n' +
      'data: {"choices":[{"delta":{"content":"world!"}}]}\n\n' +
      'data: {"type":"done"}\n\n';

    globalThis.fetch = async () =>
      new Response(ssePayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });

    try {
      const deltas: string[] = [];
      const res = await sendChatToSupabaseRouter({
        messages: [{ role: 'user', content: 'Hi' }],
        responseStyle: 'balanced',
        onDelta: (chunk) => deltas.push(chunk),
        config: {
          supabaseUrl: TEST_SUPABASE_URL,
          publishableKey: 'sb_publishable_demo',
        },
      });
      assert.equal(res.error, null);
      assert.equal(res.text, 'Hello world!');
      assert.deepEqual(deltas, ['Hello ', 'world!']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('falls back to /api/chat quickly when ai-router returns 502 and engages anti-stall cooldown', async () => {
    const { isSupabaseInCooldown, resetSupabaseRouterCooldown } = await import('./supabaseRouter.ts');
    resetSupabaseRouterCooldown();
    const originalFetch = globalThis.fetch;
    const calledUrls: string[] = [];

    globalThis.fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('supabase.co')) {
        return new Response(
          JSON.stringify({ success: false, error: 'Claude request failed' }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('data: {"type":"delta","text":"Fast reply!"}\n\ndata: {"type":"done"}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    try {
      const deltas1: string[] = [];
      const res1 = await sendChatToSupabaseRouter({
        messages: [{ role: 'user', content: 'Hi' }],
        responseStyle: 'balanced',
        enableLocalFallback: true,
        onDelta: (c) => deltas1.push(c),
        config: {
          supabaseUrl: TEST_SUPABASE_URL,
          publishableKey: 'sb_publishable_demo',
        },
      });
      assert.equal(res1.error, null);
      assert.equal(res1.text, 'Fast reply!');
      assert.equal(isSupabaseInCooldown(), true);
      assert.equal(calledUrls.length, 2);

      // Second call skips Supabase during cooldown and responds directly via /api/chat
      const res2 = await sendChatToSupabaseRouter({
        messages: [{ role: 'user', content: 'Hi again' }],
        responseStyle: 'balanced',
        enableLocalFallback: true,
        onDelta: () => {},
        config: {
          supabaseUrl: TEST_SUPABASE_URL,
          publishableKey: 'sb_publishable_demo',
        },
      });
      assert.equal(res2.error, null);
      assert.equal(res2.text, 'Fast reply!');
      assert.equal(calledUrls.length, 3);
      assert.equal(calledUrls[2], '/api/chat');
    } finally {
      globalThis.fetch = originalFetch;
      resetSupabaseRouterCooldown();
    }
  });
});
