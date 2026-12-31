import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  translateToAnthropicMessages,
  translateToOpenAiMessages,
  type ProviderAdapter,
} from './adapters.ts';
import { MultiBrainRouter } from './router.ts';
import {
  ProviderRegistryState,
  classifyProviderError,
  computeCooldownMs,
  maskApiKey,
  redactSecrets,
  sanitizeNexoraPublicError,
} from './routerState.ts';
import {
  DEFAULT_PROVIDER_ORDER,
  ProviderRequestError,
  type ProviderId,
  type RouterChatRequest,
} from './types.ts';

function makeTestState(
  configured: ProviderId[],
  options?: { minRestoreDwellMs?: number },
): ProviderRegistryState {
  const state = new ProviderRegistryState(options);
  for (const id of DEFAULT_PROVIDER_ORDER) {
    const active = configured.includes(id);
    state.updateConfig(id, { enabled: active });
    state.setMemoryKey(id, active ? `test-dummy-${id}` : '');
  }
  return state;
}

function makeFakeAdapter(
  id: ProviderId,
  handler: (
    request: RouterChatRequest,
    onDelta: (t: string) => void,
  ) => Promise<{ inputTokens: number; outputTokens: number }>,
  testHandler?: ProviderAdapter['testConnection'],
): ProviderAdapter {
  return {
    id,
    async streamChat({ request }, { onDelta }) {
      const usage = await handler(request, onDelta);
      return { usage };
    },
    async testConnection(params) {
      if (testHandler) return testHandler(params);
      return { ok: true, latencyMs: 12, detail: `Connected (${id})` };
    },
  };
}

function makeAdapters(
  overrides: Partial<Record<ProviderId, ProviderAdapter>>,
): Record<ProviderId, ProviderAdapter> {
  const base = {} as Record<ProviderId, ProviderAdapter>;
  for (const id of DEFAULT_PROVIDER_ORDER) {
    base[id] =
      overrides[id] ||
      makeFakeAdapter(id, async (_req, onDelta) => {
        onDelta(`Reply from ${id}`);
        return { inputTokens: 100, outputTokens: 20 };
      });
  }
  return base;
}

const sampleHistory: RouterChatRequest = {
  systemInstruction: 'You are NEXORA AI.',
  responseStyle: 'balanced',
  messages: [
    { role: 'user', content: 'Hi, my name is Ravi.' },
    { role: 'assistant', content: 'Hello Ravi! How can I help you?' },
    {
      role: 'user',
      content: 'What is my name and summarize this file.',
      attachments: [
        {
          name: 'notes.txt',
          mimeType: 'text/plain',
          data: Buffer.from('Quarterly roadmap summary.').toString('base64'),
        },
      ],
    },
  ],
};

describe('NEXORA 3-provider router (Claude -> OpenAI -> Gemini) & auto-recovery', () => {
  it('uses Claude as primary, OpenAI secondary, Gemini backup', async () => {
    const state = makeTestState(['claude', 'openai', 'gemini']);
    assert.deepEqual(state.getCandidateOrder(), ['claude', 'openai', 'gemini']);
    assert.equal(state.getConfig('claude').model, 'claude-sonnet-5-6');
    assert.equal(state.getConfig('openai').model, 'gpt-6.2-sol');
    assert.equal(state.getConfig('gemini').model, 'gemini-3.5-flash-lite');

    const router = new MultiBrainRouter(state, makeAdapters({}));
    let text = '';
    const outcome = await router.routeChatStream(sampleHistory, { onDelta: (c) => (text += c) });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.providerId, 'claude');
      assert.equal(outcome.failedOver, false);
      assert.deepEqual(outcome.attempted, ['claude']);
    }
    assert.equal(text, 'Reply from claude');
    assert.equal(state.getActiveProviderId(), 'claude');
  });

  it('fails over from Claude to OpenAI and preserves full conversation memory', async () => {
    const state = makeTestState(['claude', 'openai', 'gemini']);
    const receivedByOpenAi: RouterChatRequest[] = [];
    const router = new MultiBrainRouter(
      state,
      makeAdapters({
        claude: makeFakeAdapter('claude', async () => {
          throw new ProviderRequestError('HTTP 503 Service Unavailable', {
            status: 503,
            kind: 'transient',
          });
        }),
        openai: makeFakeAdapter('openai', async (req, onDelta) => {
          receivedByOpenAi.push(req);
          onDelta('Your name is Ravi.');
          return { inputTokens: 120, outputTokens: 10 };
        }),
      }),
    );

    let text = '';
    const outcome = await router.routeChatStream(sampleHistory, { onDelta: (c) => (text += c) });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.providerId, 'openai');
      assert.equal(outcome.failedOver, true);
      assert.deepEqual(outcome.attempted, ['claude', 'openai']);
    }
    assert.equal(text, 'Your name is Ravi.');
    assert.equal(state.getActiveProviderId(), 'openai');
    assert.equal(receivedByOpenAi.length, 1);
    assert.equal(receivedByOpenAi[0].messages.length, 3);
    assert.equal(receivedByOpenAi[0].messages[0].content, 'Hi, my name is Ravi.');
    assert.equal(receivedByOpenAi[0].systemInstruction, 'You are NEXORA AI.');
  });

  it('fails over from Claude -> OpenAI -> Gemini when Claude and OpenAI hit quota/rate limits', async () => {
    const state = makeTestState(['claude', 'openai', 'gemini']);
    const router = new MultiBrainRouter(
      state,
      makeAdapters({
        claude: makeFakeAdapter('claude', async () => {
          throw new ProviderRequestError('Credit balance is too low', {
            status: 402,
            kind: 'billing_exhausted',
          });
        }),
        openai: makeFakeAdapter('openai', async () => {
          throw new ProviderRequestError('Too many requests', {
            status: 429,
            kind: 'rate_limit',
            retryAfterMs: 30_000,
          });
        }),
      }),
    );

    let text = '';
    const outcome = await router.routeChatStream(sampleHistory, { onDelta: (c) => (text += c) });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.providerId, 'gemini');
      assert.deepEqual(outcome.attempted, ['claude', 'openai', 'gemini']);
    }
    assert.equal(text, 'Reply from gemini');
    assert.equal(state.getActiveProviderId(), 'gemini');

    const snap = state.getSnapshot();
    const claude = snap.providers.find((p) => p.id === 'claude')!;
    const openai = snap.providers.find((p) => p.id === 'openai')!;
    assert.equal(claude.metrics.health, 'exhausted');
    assert.equal(openai.metrics.health, 'cooldown');
    assert.ok(snap.alerts.some((a) => a.providerId === 'claude' && a.kind === 'exhausted'));
    assert.equal(snap.errorLogs.length, 2);
  });

  it('retries transiently-failed provider once if all providers fail transiently', async () => {
    const state = makeTestState(['claude', 'openai', 'gemini']);
    let claudeAttempts = 0;
    const router = new MultiBrainRouter(
      state,
      makeAdapters({
        claude: makeFakeAdapter('claude', async (_req, onDelta) => {
          claudeAttempts += 1;
          if (claudeAttempts === 1) {
            throw new ProviderRequestError('Temporary 503', { status: 503, kind: 'transient' });
          }
          onDelta('Recovered on retry');
          return { inputTokens: 10, outputTokens: 10 };
        }),
        openai: makeFakeAdapter('openai', async () => {
          throw new ProviderRequestError('Network reset', { kind: 'network' });
        }),
        gemini: makeFakeAdapter('gemini', async () => {
          throw new ProviderRequestError('Timed out', { kind: 'timeout' });
        }),
      }),
    );

    let text = '';
    const outcome = await router.routeChatStream(sampleHistory, { onDelta: (c) => (text += c) });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.providerId, 'claude');
      assert.deepEqual(outcome.attempted, ['claude', 'openai', 'gemini', 'claude']);
    }
    assert.equal(text, 'Recovered on retry');
  });

  it('automatically recovers and restores Claude after cooldown + anti-flapping dwell window', async () => {
    const state = makeTestState(['claude', 'openai', 'gemini'], { minRestoreDwellMs: 60_000 });
    let claudeProbes = 0;
    const router = new MultiBrainRouter(
      state,
      makeAdapters({
        claude: makeFakeAdapter(
          'claude',
          async () => {
            throw new ProviderRequestError('Rate limit exceeded', {
              status: 429,
              kind: 'rate_limit',
              retryAfterMs: 15_000,
            });
          },
          async () => {
            claudeProbes += 1;
            return { ok: true, latencyMs: 15, detail: 'Connected (claude-sonnet-5-6)' };
          },
        ),
      }),
    );

    const outcome = await router.routeChatStream(sampleHistory, { onDelta: () => {} });
    assert.equal(outcome.ok, true);
    if (outcome.ok) assert.equal(outcome.providerId, 'openai');
    assert.equal(state.getActiveProviderId(), 'openai');

    const switchTime = Date.parse(state.getSnapshot().lastSwitchAt!);

    const duringCooldown = await router.runRecoveryHealthChecks(false, switchTime + 5_000);
    assert.equal(duringCooldown.checked.length, 0);
    assert.equal(claudeProbes, 0);

    const beforeDwell = await router.runRecoveryHealthChecks(false, switchTime + 20_000);
    assert.equal(beforeDwell.checked.length, 1);
    assert.equal(beforeDwell.checked[0].ok, true);
    assert.equal(beforeDwell.checked[0].restoredAsActive, false);
    assert.equal(state.getActiveProviderId(), 'openai');
    assert.equal(state.getCandidateOrder(switchTime + 25_000)[0], 'openai');

    const afterDwell = await router.runRecoveryHealthChecks(true, switchTime + 65_000);
    const claudeCheck = afterDwell.checked.find((c) => c.providerId === 'claude');
    assert.equal(claudeCheck?.ok, true);
    assert.equal(claudeCheck?.restoredAsActive, true);
    assert.equal(state.getActiveProviderId(), 'claude');
    assert.equal(state.getCandidateOrder(switchTime + 65_000)[0], 'claude');
  });

  it('distinguishes 401 invalid_key, 403 permission_error, and 404 unsupported_model and never auto-probes them', async () => {
    assert.equal(classifyProviderError(401, 'Invalid API key'), 'invalid_key');
    assert.equal(classifyProviderError(403, 'Permission denied for project'), 'permission_error');
    assert.equal(classifyProviderError(404, 'Model gpt-old does not exist'), 'unsupported_model');
    assert.equal(classifyProviderError(402, 'Payment required'), 'billing_exhausted');
    assert.equal(classifyProviderError(429, 'exceeded your current quota, credit balance'), 'billing_exhausted');
    assert.equal(classifyProviderError(429, 'Rate limit reached, requests per minute'), 'rate_limit');
    assert.equal(classifyProviderError(503, 'Overloaded'), 'transient');

    const state = makeTestState(['gemini', 'claude', 'openai']);
    state.recordFailure('openai', 'invalid_key', 'Bad key sk-proj-secretkey123456', undefined, 1_000, 401);
    state.recordFailure('claude', 'permission_error', 'Forbidden project', undefined, 1_000, 403);
    state.recordFailure('gemini', 'unsupported_model', 'Model not found', undefined, 1_000, 404);

    assert.deepEqual(state.getRecoverableProvidersForProbe(10_000_000, false), []);
    assert.deepEqual(state.getCandidateOrder(10_000_000), []);

    const snap = state.getSnapshot(10_000_000);
    assert.equal(snap.alerts.some((a) => a.kind === 'invalid_key'), true);
    assert.equal(snap.alerts.some((a) => a.kind === 'permission_error'), true);
    assert.equal(snap.alerts.some((a) => a.kind === 'unsupported_model'), true);
    assert.equal(JSON.stringify(snap.errorLogs).includes('sk-proj-secretkey'), false);

    assert.ok(computeCooldownMs('billing_exhausted', 1) > computeCooldownMs('rate_limit', 1));
    assert.ok(computeCooldownMs('rate_limit', 2) > computeCooldownMs('rate_limit', 1));
  });

  it('never silently duplicates text if a stream fails mid-response', async () => {
    const state = makeTestState(['openai', 'claude']);
    state.setPriorityOrder(['openai', 'claude', 'gemini']);
    let claudeCalled = false;
    const router = new MultiBrainRouter(
      state,
      makeAdapters({
        openai: makeFakeAdapter('openai', async (_req, onDelta) => {
          onDelta('Partial answer...');
          throw new ProviderRequestError('Connection reset', { kind: 'network' });
        }),
        claude: makeFakeAdapter('claude', async (_req, onDelta) => {
          claudeCalled = true;
          onDelta('Duplicate answer');
          return { inputTokens: 10, outputTokens: 10 };
        }),
      }),
    );

    let text = '';
    const outcome = await router.routeChatStream(sampleHistory, { onDelta: (c) => (text += c) });
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.code, 'stream_interrupted');
      assert.equal(outcome.canRetry, true);
    }
    assert.equal(claudeCalled, false);
    assert.equal(text, 'Partial answer...');
  });

  it('skips a provider that has reached its spending limit and respects autoSwitch off', async () => {
    const state = makeTestState(['openai', 'claude']);
    state.setPriorityOrder(['openai', 'claude', 'gemini']);
    state.updateConfig('openai', { spendingLimitUsd: 0.001 });
    state.recordSuccess('openai', 'gpt-6.2-sol', { inputTokens: 2000, outputTokens: 1000 });
    assert.equal(state.isOverSpendingLimit('openai'), true);
    assert.deepEqual(state.getCandidateOrder(), ['claude']);

    const state2 = makeTestState(['openai', 'claude']);
    state2.setPriorityOrder(['openai', 'claude', 'gemini']);
    state2.setAutoSwitch(false);
    let claudeCalled = false;
    const router2 = new MultiBrainRouter(
      state2,
      makeAdapters({
        openai: makeFakeAdapter('openai', async () => {
          throw new ProviderRequestError('Rate limit', { status: 429, kind: 'rate_limit' });
        }),
        claude: makeFakeAdapter('claude', async () => {
          claudeCalled = true;
          return { inputTokens: 10, outputTokens: 10 };
        }),
      }),
    );
    const outcome = await router2.routeChatStream(sampleHistory, { onDelta: () => {} });
    assert.equal(outcome.ok, false);
    assert.equal(claudeCalled, false);
  });

  it('redacts secrets, scrubs competing brand names, and translates modalities safely', () => {
    const redacted = redactSecrets(
      'Failed with Bearer sk-proj-abc1234567890xyz, x-api-key: sk-ant-xyz987654321 and AIzaSyD1234567890',
    );
    assert.equal(redacted.includes('sk-proj-'), false);
    assert.equal(redacted.includes('sk-ant-'), false);
    assert.equal(redacted.includes('AIzaSyD'), false);

    const scrubbed = sanitizeNexoraPublicError(
      'OpenAI GPT-6.2-sol Claude Sonnet 5.6 Gemini 3.5 returned error',
    );
    assert.equal(/openai|gpt|claude|gemini|anthropic/i.test(scrubbed), false);

    const imgMessages = [
      {
        role: 'user' as const,
        content: 'Describe this',
        attachments: [{ name: 'pic.png', mimeType: 'image/png', data: 'aGVsbG8=' }],
      },
    ];
    const openAiMsgs = translateToOpenAiMessages(imgMessages, 'System note', {
      supportsVision: true,
      systemRole: 'system',
    });
    assert.equal(openAiMsgs[0].role, 'system');
    assert.ok(Array.isArray(openAiMsgs[1].content));

    const anthropicMsgs = translateToAnthropicMessages(imgMessages);
    assert.equal(anthropicMsgs[0].role, 'user');
    assert.equal(anthropicMsgs[0].content[0].type, 'image');
  });

  it('masks API keys safely and supports removing session overrides without leaking secrets', () => {
    assert.equal(maskApiKey(''), null);
    assert.equal(maskApiKey('short'), '••••••••');
    assert.equal(maskApiKey('AIzaSySecretKeyValue1234'), '••••1234');
    assert.equal(maskApiKey('  "Bearer sk-proj-ABCDEF9876" '), '••••9876');

    const state = new ProviderRegistryState();
    const secret = 'sk-ant-api03-SuperSecretValueXYZ9';
    state.setMemoryKey('claude', secret);
    const snap = state.getSnapshot();
    const claude = snap.providers.find((p) => p.id === 'claude')!;
    assert.equal(claude.maskedKey, '••••XYZ9');
    assert.equal(JSON.stringify(snap).includes(secret), false);
    assert.equal(JSON.stringify(snap).includes('SuperSecret'), false);

    const removed = state.removeMemoryKey('claude');
    assert.equal(removed.removedMemoryKey, true);
  });
});
