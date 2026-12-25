import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ImageGenerationRouter } from './imageRouter.ts';
import type { ImageProviderAdapter } from './imageProviders.ts';
import type { GeneratedImageArtifact, ImageProviderId } from './types.ts';

function fakeArtifact(provider: ImageProviderId, model: string): GeneratedImageArtifact {
  return {
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
    mimeType: 'image/png',
    width: 1024,
    height: 1024,
    provider,
    model,
    aspectRatio: '1:1',
    quality: 'standard',
    style: 'photorealistic',
    mode: 'generate',
  };
}

function makeAdapter(
  id: ImageProviderId,
  configured: boolean,
  impl: ImageProviderAdapter['generate'],
): ImageProviderAdapter {
  return {
    id,
    isConfigured: () => configured,
    generate: impl,
  };
}

describe('ImageGenerationRouter (free-first multi-provider)', () => {
  it('succeeds on primary provider and marks quota as unknown when headers absent', async () => {
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async ({ model }) => ({
        images: [fakeArtifact('gemini', model)],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      })),
      huggingface: makeAdapter('huggingface', true, async () => {
        throw new Error('Should not be called');
      }),
      pollinations: makeAdapter('pollinations', false, async () => {
        throw new Error('Should not be called');
      }),
      openai: makeAdapter('openai', true, async () => {
        throw new Error('Paid provider must never be auto-called');
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Unconfigured');
      }),
    });

    const status = router.getPublicStatus(true);
    assert.equal(status.dailyGenerationLimit, null);
    assert.equal(status.remainingToday, null);

    const outcome = await router.generateImages({
      prompt: 'A quiet lake at dawn',
      style: 'photorealistic',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'u1',
    });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.provider, 'gemini');
      assert.equal(outcome.quotaInfo.source, 'unknown');
    }
  });

  it('automatically falls back to huggingface when primary returns 429 quota exceeded', async () => {
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async () => {
        throw Object.assign(new Error('429 limit: 0 requests per day on Free Tier'), { status: 429 });
      }),
      huggingface: makeAdapter('huggingface', true, async ({ model }) => ({
        images: [fakeArtifact('huggingface', model)],
        quotaInfo: { remainingRequests: 12, limitRequests: 50, resetAt: null, source: 'provider_header' },
      })),
      pollinations: makeAdapter('pollinations', false, async () => {
        throw new Error('Should not be called');
      }),
      openai: makeAdapter('openai', true, async () => {
        throw new Error('Paid provider must never be auto-called');
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Unconfigured');
      }),
    });

    const outcome = await router.generateImages({
      prompt: 'Snowy mountains',
      style: 'cinematic',
      aspectRatio: '16:9',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'u2',
    });
    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.provider, 'huggingface');
      assert.equal(outcome.quotaInfo.remainingRequests, 12);
    }
  });

  it('skips missing fallback key cleanly and never silently switches to paid OpenAI', async () => {
    let openaiCalled = false;
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async () => {
        throw Object.assign(new Error('401 API_KEY_INVALID'), { status: 401 });
      }),
      huggingface: makeAdapter('huggingface', false, async () => {
        throw new Error('Not configured');
      }),
      pollinations: makeAdapter('pollinations', false, async () => {
        throw new Error('Disabled in this test');
      }),
      openai: makeAdapter('openai', true, async ({ model }) => {
        openaiCalled = true;
        return {
          images: [fakeArtifact('openai', model)],
          quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
        };
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Not configured');
      }),
    });

    const outcome = await router.generateImages({
      prompt: 'Minimal ceramic vase',
      style: 'product',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'u3',
    });
    assert.equal(outcome.ok, false);
    assert.equal(openaiCalled, false);
  });

  it('retries temporary 503 error safely once and falls back to alternate model on 404', async () => {
    let geminiCalls = 0;
    const hfModelsTried: string[] = [];
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async () => {
        geminiCalls++;
        throw Object.assign(new Error('Service unavailable'), { status: 503 });
      }),
      huggingface: makeAdapter('huggingface', true, async ({ model }) => {
        hfModelsTried.push(model);
        if (hfModelsTried.length === 1) {
          throw Object.assign(new Error('model not found'), { status: 404 });
        }
        return {
          images: [fakeArtifact('huggingface', model)],
          quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
        };
      }),
      pollinations: makeAdapter('pollinations', false, async () => {
        throw new Error('Not needed');
      }),
      openai: makeAdapter('openai', false, async () => {
        throw new Error('Not configured');
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Not configured');
      }),
    });

    const outcome = await router.generateImages({
      prompt: 'Golden hour forest',
      style: 'photorealistic',
      aspectRatio: '4:3',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'u4',
    });
    assert.equal(geminiCalls, 2); // 1 initial + max 1 bounded retry
    assert.equal(hfModelsTried.length, 2); // tried fallback compatible model after 404
    assert.equal(outcome.ok, true);
    if (outcome.ok) assert.equal(outcome.provider, 'huggingface');
  });

  it('falls back to alternate model when Hugging Face returns 410 deprecated model error', async () => {
    const hfModelsTried: string[] = [];
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', false, async () => {
        throw new Error('Unconfigured');
      }),
      huggingface: makeAdapter('huggingface', true, async ({ model }) => {
        hfModelsTried.push(model);
        if (hfModelsTried.length === 1) {
          throw Object.assign(
            new Error('The requested model is deprecated and no longer supported by provider hf-inference'),
            { status: 410 },
          );
        }
        return {
          images: [fakeArtifact('huggingface', model)],
          quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
        };
      }),
      pollinations: makeAdapter('pollinations', false, async () => {
        throw new Error('Not needed');
      }),
      openai: makeAdapter('openai', false, async () => {
        throw new Error('Unconfigured');
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Unconfigured');
      }),
    });

    const outcome = await router.generateImages({
      prompt: 'Vibrant peacock in rain',
      style: 'photorealistic',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'u410',
    });
    assert.equal(hfModelsTried.length, 2);
    assert.equal(outcome.ok, true);
    if (outcome.ok) assert.equal(outcome.provider, 'huggingface');
  });

  it('falls back to keyless free pollinations when gemini has 0 quota and huggingface has no credits', async () => {
    let pollinationsCalls = 0;
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async () => {
        throw Object.assign(new Error('429 limit: 0 requests per day on Free Tier'), { status: 429 });
      }),
      huggingface: makeAdapter('huggingface', true, async () => {
        throw Object.assign(new Error('Add a card to get monthly credits'), { status: 402 });
      }),
      pollinations: makeAdapter('pollinations', true, async ({ model }) => {
        pollinationsCalls++;
        return {
          images: [fakeArtifact('pollinations', model)],
          quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
        };
      }),
      openai: makeAdapter('openai', true, async () => {
        throw new Error('Paid provider must never be auto-called');
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Unconfigured');
      }),
    });

    const outcome = await router.generateImages({
      prompt: 'Peaceful temple sunrise',
      style: 'photorealistic',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 3,
      userKey: 'u-free',
    });
    assert.equal(outcome.ok, true);
    assert.equal(pollinationsCalls, 1); // capped to 1 image to respect free rate limit
    if (outcome.ok) assert.equal(outcome.provider, 'pollinations');
  });

  it('blocks duplicate rapid requests and rejects paid provider selection without confirmation', async () => {
    const router = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async ({ model }) => ({
        images: [fakeArtifact('gemini', model)],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      })),
      huggingface: makeAdapter('huggingface', true, async ({ model }) => ({
        images: [fakeArtifact('huggingface', model)],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      })),
      pollinations: makeAdapter('pollinations', true, async ({ model }) => ({
        images: [fakeArtifact('pollinations', model)],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      })),
      openai: makeAdapter('openai', true, async ({ model }) => ({
        images: [fakeArtifact('openai', model)],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      })),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Unconfigured');
      }),
    });

    const first = await router.generateImages({
      prompt: 'Duplicate prompt test',
      style: 'logo',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'dup-user',
    });
    assert.equal(first.ok, true);

    const dup = await router.generateImages({
      prompt: 'Duplicate prompt test',
      style: 'logo',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'dup-user',
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.error.kind, 'duplicate_request');

    const paidBlocked = await router.generateImages({
      prompt: 'Explicit paid provider test',
      style: 'photorealistic',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      provider: 'openai',
      allowPaidModel: false,
      userKey: 'paid-user',
    });
    assert.equal(paidBlocked.ok, false);
    if (!paidBlocked.ok) assert.equal(paidBlocked.error.kind, 'paid_permission_required');
  });

  it('requires reference image and compatible HF provider for background removal', async () => {
    const routerNoHf = new ImageGenerationRouter({
      gemini: makeAdapter('gemini', true, async ({ model }) => ({
        images: [fakeArtifact('gemini', model)],
        quotaInfo: { remainingRequests: null, limitRequests: null, resetAt: null, source: 'unknown' },
      })),
      huggingface: makeAdapter('huggingface', false, async () => {
        throw new Error('Not configured');
      }),
      pollinations: makeAdapter('pollinations', true, async () => {
        throw new Error('Should not be called for remove_bg');
      }),
      openai: makeAdapter('openai', false, async () => {
        throw new Error('Not configured');
      }),
      compatible: makeAdapter('compatible', false, async () => {
        throw new Error('Not configured');
      }),
    });

    const missingRef = await routerNoHf.generateImages({
      prompt: 'Remove background',
      style: 'product',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'remove_bg',
      variations: 1,
      userKey: 'bg-user',
    });
    assert.equal(missingRef.ok, false);
    if (!missingRef.ok) assert.equal(missingRef.error.kind, 'invalid_request');

    const noProvider = await routerNoHf.generateImages({
      prompt: 'Remove background',
      style: 'product',
      aspectRatio: '1:1',
      quality: 'standard',
      mode: 'remove_bg',
      variations: 1,
      referenceImage: { data: 'abc', mimeType: 'image/png' },
      userKey: 'bg-user-2',
    });
    assert.equal(noProvider.ok, false);
    if (!noProvider.ok) assert.equal(noProvider.error.kind, 'unconfigured');
  });
});
