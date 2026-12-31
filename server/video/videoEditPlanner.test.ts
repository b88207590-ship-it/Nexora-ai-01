import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDeterministicVideoPlan,
  planVideoEdit,
  sanitizeVideoEditPlan,
} from './videoEditPlanner.ts';
import type { ProviderAdapter } from '../ai/adapters.ts';
import { ProviderRegistryState } from '../ai/routerState.ts';
import type { ProviderId } from '../ai/types.ts';

test('sanitizeVideoEditPlan clamps durations, speed, fades, and strips unsafe subtitle tags', () => {
  const plan = sanitizeVideoEditPlan(
    {
      title: '<b>Promo</b>',
      trimStartSec: -5,
      trimEndSec: 999,
      aspectRatio: '9:16',
      colorPreset: 'cinematic',
      speed: 10,
      fadeInSec: 99,
      fadeOutSec: 99,
      enhanceQuality: true,
      subtitles: [{ startSec: 0, endSec: 5, text: '<script>Hello\nWorld</script>' }],
    },
    10,
  );
  assert.equal(plan.trimStartSec, 0);
  assert.equal(plan.trimEndSec, 10);
  assert.equal(plan.aspectRatio, '9:16');
  assert.equal(plan.colorPreset, 'cinematic');
  assert.equal(plan.speed, 2);
  assert.ok(plan.fadeInSec <= 2.5);
  assert.ok(!plan.subtitles[0].text.includes('<'));
  assert.ok(!plan.subtitles[0].text.includes('\n'));
});

test('buildDeterministicVideoPlan parses Instagram Reel cinematic trim request', () => {
  const plan = buildDeterministicVideoPlan(
    'Create a cinematic Instagram Reel, trim first 2 seconds, add subtitle "NEXORA Launch"',
    12,
  );
  assert.equal(plan.aspectRatio, '9:16');
  assert.equal(plan.colorPreset, 'cinematic');
  assert.equal(plan.trimStartSec, 2);
  assert.equal(plan.enhanceQuality, true);
  assert.equal(plan.subtitles[0]?.text, 'NEXORA Launch');
});

test('planVideoEdit prefers Claude when ANTHROPIC_API_KEY is configured', async () => {
  const state = new ProviderRegistryState();
  state.setMemoryKey('claude', 'test-claude');
  state.setMemoryKey('gemini', 'test-gemini');

  const used: ProviderId[] = [];
  const make = (id: ProviderId): ProviderAdapter => ({
    id,
    async streamChat(_p, cb) {
      used.push(id);
      cb.onDelta(
        JSON.stringify({
          title: 'Claude Reel Cut',
          trimStartSec: 1,
          trimEndSec: 8,
          aspectRatio: '9:16',
          colorPreset: 'cinematic',
          speed: 1.0,
          fadeInSec: 0.5,
          fadeOutSec: 0.5,
          enhanceQuality: true,
          muteAudio: false,
          subtitles: [],
          explanation: 'Reframed to vertical 9:16 with cinematic grading.',
        }),
      );
      return { usage: { inputTokens: 100, outputTokens: 80 } };
    },
    async testConnection() {
      return { ok: true, latencyMs: 5, detail: 'ok' };
    },
  });

  const outcome = await planVideoEdit({
    instruction: 'Make this a cinematic Instagram Reel',
    probe: { durationSec: 10, width: 1920, height: 1080, hasAudio: true },
    providerState: state,
    adapters: { claude: make('claude'), gemini: make('gemini'), openai: make('openai') },
  });

  assert.equal(outcome.plannerUsed, 'claude');
  assert.deepEqual(used, ['claude']);
  assert.equal(outcome.plan.aspectRatio, '9:16');
  assert.equal(outcome.plan.trimStartSec, 1);
  assert.equal(outcome.plan.trimEndSec, 8);
});
