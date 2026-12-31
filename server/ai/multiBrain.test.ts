import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MultiBrainOrchestrator,
  buildSynthesisPrompt,
  classifyUnifiedIntent,
} from './multiBrain.ts';
import type { ProviderAdapter } from './adapters.ts';
import {
  ProviderRegistryState,
  normalizeProviderApiKey,
  redactSecrets,
} from './routerState.ts';
import { ProviderRequestError, type ProviderId } from './types.ts';

function makeMockAdapters(handlers: Partial<Record<ProviderId, (text: string) => Promise<string>>>): Record<ProviderId, ProviderAdapter> {
  const make = (id: ProviderId): ProviderAdapter => ({
    id,
    async streamChat({ request }, callbacks) {
      const last = request.messages[request.messages.length - 1]?.content || '';
      const fn = handlers[id];
      if (!fn) throw new Error(`No handler for ${id}`);
      const out = await fn(last);
      callbacks.onDelta(out);
      return { usage: { inputTokens: 20, outputTokens: Math.max(5, Math.ceil(out.length / 4)) } };
    },
    async testConnection() {
      return { ok: true, latencyMs: 5, detail: 'ok' };
    },
  });
  return {
    claude: make('claude'),
    openai: make('openai'),
    gemini: make('gemini'),
  };
}

test('classifyUnifiedIntent routes video uploads with edit instructions to Claude video planner', () => {
  const res = classifyUnifiedIntent({
    text: 'Make this video cinematic and turn it into an Instagram Reel with subtitles',
    attachments: [{ name: 'clip.mp4', mimeType: 'video/mp4', data: '' }],
  });
  assert.equal(res.route, 'video_edit');
  assert.equal(res.primaryRole, 'claude');
  assert.equal(res.preferredOrder[0], 'claude');
  assert.equal(res.shouldFanOut3, false);
});

test('classifyUnifiedIntent routes non-edit video uploads to Gemini multimodal analysis', () => {
  const res = classifyUnifiedIntent({
    text: 'What is happening in this clip?',
    attachments: [{ name: 'meeting.mp4', mimeType: 'video/mp4', data: '' }],
  });
  assert.equal(res.route, 'multimodal_analysis');
  assert.equal(res.primaryRole, 'gemini');
});

test('classifyUnifiedIntent skips 3-way fan-out for simple greetings even in Multi-Brain mode', () => {
  const res = classifyUnifiedIntent({
    text: 'Hello',
    multiBrainEnabled: true,
  });
  assert.equal(res.route, 'general_chat');
  assert.equal(res.shouldFanOut3, false);
});

test('classifyUnifiedIntent enables 3-way fan-out for substantive Multi-Brain prompts', () => {
  const res = classifyUnifiedIntent({
    text: 'Compare PostgreSQL vs Firestore for a multi-tenant SaaS application',
    multiBrainEnabled: true,
  });
  assert.equal(res.route, 'multi_brain_synthesis');
  assert.equal(res.shouldFanOut3, true);
});

test('classifyUnifiedIntent routes writing prompts to Claude first', () => {
  const res = classifyUnifiedIntent({
    text: 'Draft a professional email asking a client to approve the launch timeline',
  });
  assert.equal(res.route, 'writing');
  assert.equal(res.primaryRole, 'claude');
});

test('MultiBrainOrchestrator fans out to all configured providers and synthesizes responses', async () => {
  const state = new ProviderRegistryState();
  state.setMemoryKey('claude', 'test-claude-key');
  state.setMemoryKey('openai', 'test-openai-key');
  state.setMemoryKey('gemini', 'test-gemini-key');

  const seen: string[] = [];
  const adapters = makeMockAdapters({
    claude: async (prompt) => {
      if (prompt.includes('Candidate Answer 1')) {
        seen.push('claude-synth');
        return 'Unified synthesis combining schema guarantees, latency, cost, and speed.';
      }
      seen.push('claude');
      return 'Claude draft: Focus on latency and strong schema guarantees.';
    },
    openai: async () => {
      seen.push('openai');
      return 'ChatGPT draft: Emphasize operational cost and developer speed.';
    },
    gemini: async () => {
      seen.push('gemini');
      return 'Gemini draft: Balance horizontal scaling with offline sync needs.';
    },
  });

  const orch = new MultiBrainOrchestrator(state, adapters);
  const out = await orch.execute({
    multiBrainEnabled: true,
    request: {
      messages: [{ role: 'user', content: 'Compare PostgreSQL and Firestore for a scalable web app.' }],
      systemInstruction: 'You are NEXORA AI.',
      responseStyle: 'balanced',
    },
  });

  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.meta.synthesized, true);
    assert.equal(out.meta.synthesizerProvider, 'claude');
    assert.match(out.text, /Unified synthesis/);
    assert.equal(out.meta.contributors.filter((c) => c.status === 'ok').length, 3);
  }
  assert.ok(seen.includes('claude'));
  assert.ok(seen.includes('openai'));
  assert.ok(seen.includes('gemini'));
  assert.ok(seen.includes('claude-synth'));
});

test('MultiBrainOrchestrator retries transient failure and fails over honestly', async () => {
  const state = new ProviderRegistryState();
  state.setMemoryKey('claude', 'test-claude-key');
  state.setMemoryKey('openai', 'test-openai-key');
  state.setMemoryKey('gemini', '');

  let claudeCalls = 0;
  const adapters = makeMockAdapters({
    claude: async () => {
      claudeCalls += 1;
      throw new ProviderRequestError('Temporary overload', { kind: 'transient', status: 503 });
    },
    openai: async () => 'Recovered cleanly via OpenAI.',
  });

  const orch = new MultiBrainOrchestrator(state, adapters);
  const out = await orch.execute({
    multiBrainEnabled: false,
    request: {
      messages: [{ role: 'user', content: 'Write an email announcing our v2 product launch tomorrow.' }],
      systemInstruction: 'You are NEXORA AI.',
      responseStyle: 'balanced',
    },
  });

  assert.equal(claudeCalls, 2); // initial + 1 transient retry
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.text, 'Recovered cleanly via OpenAI.');
    assert.equal(out.meta.primaryProvider, 'openai');
  }
});

test('buildSynthesisPrompt includes candidate answers without leaking keys', () => {
  const prompt = buildSynthesisPrompt('Test Q', [
    { providerId: 'claude', text: 'Answer A' },
    { providerId: 'openai', text: 'Answer B' },
  ]);
  assert.match(prompt, /Candidate Answer 1 \(Claude\)/);
  assert.match(prompt, /Candidate Answer 2 \(ChatGPT\)/);
  assert.match(prompt, /Answer A/);
  assert.match(prompt, /Answer B/);
});

test('normalizeProviderApiKey strips quotes, whitespace, and leading Bearer prefix', () => {
  assert.equal(normalizeProviderApiKey('  "sk-ant-test-123" \n'), 'sk-ant-test-123');
  assert.equal(normalizeProviderApiKey("Bearer 'sk-proj-abc\nxyz'"), 'sk-proj-abcxyz');
  assert.equal(normalizeProviderApiKey(''), '');
});

test('redactSecrets strips asterisk-masked OpenAI key fragments', () => {
  const scrubbed = redactSecrets('Incorrect API key provided: sk-proj-***********b-UA');
  assert.ok(!scrubbed.includes('sk-proj-'));
  assert.match(scrubbed, /\[redacted\]/);
});

test('MultiBrainOrchestrator honors strict individual provider selection without faking success', async () => {
  const state = new ProviderRegistryState();
  state.setMemoryKey('claude', 'bad-key');
  state.setMemoryKey('gemini', 'good-key');
  const adapters = makeMockAdapters({
    claude: async () => {
      throw new ProviderRequestError('invalid x-api-key', { kind: 'invalid_key', status: 401 });
    },
    gemini: async () => 'Gemini answered.',
  });
  const orch = new MultiBrainOrchestrator(state, adapters);
  const out = await orch.execute({
    multiBrainEnabled: false,
    selectedProvider: 'claude',
    request: {
      messages: [{ role: 'user', content: 'Say hi from Claude.' }],
      systemInstruction: 'You are NEXORA AI.',
      responseStyle: 'concise',
    },
  });
  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.equal(/ANTHROPIC_API_KEY|claude|openai|gemini/i.test(out.error), false);
    assert.match(out.error, /trouble responding/i);
    assert.equal(out.meta.mode, 'single');
    assert.equal(out.meta.primaryProvider, 'claude');
  }
});

test('MultiBrainOrchestrator survives 2 failed providers in 3-model parallel mode', async () => {
  const state = new ProviderRegistryState();
  state.setMemoryKey('claude', 'bad-claude');
  state.setMemoryKey('openai', 'bad-openai');
  state.setMemoryKey('gemini', 'ok-gemini');
  const adapters = makeMockAdapters({
    claude: async () => {
      throw new ProviderRequestError('invalid x-api-key', { kind: 'invalid_key', status: 401 });
    },
    openai: async () => {
      throw new ProviderRequestError('Incorrect API key provided: sk-proj-***123', {
        kind: 'invalid_key',
        status: 401,
      });
    },
    gemini: async () => 'Live Gemini answer.',
  });
  const orch = new MultiBrainOrchestrator(state, adapters);
  const out = await orch.execute({
    multiBrainEnabled: true,
    request: {
      messages: [{ role: 'user', content: 'Compare PostgreSQL vs Firestore for a multi-tenant web app.' }],
      systemInstruction: 'You are NEXORA AI.',
      responseStyle: 'balanced',
    },
  });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal(out.text, 'Live Gemini answer.');
    assert.equal(out.meta.contributors.filter((c) => c.status === 'failed').length, 2);
    assert.equal(out.meta.contributors.filter((c) => c.status === 'ok').length, 1);
    const openaiErr = out.meta.contributors.find((c) => c.providerId === 'openai')?.error || '';
    assert.ok(!openaiErr.includes('sk-proj-'));
  }
});
