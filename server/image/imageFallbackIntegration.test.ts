import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildFallbackPhotoQuery,
  formatFallbackNotice,
  shouldFallbackToReferencePhoto,
} from './imageFallback.ts';
import { ImageGenerationRouter } from './imageRouter.ts';
import type { ImageProviderAdapter } from './imageProviders.ts';
import type { ImageProviderId } from './types.ts';

function makeRateLimitedAdapter(id: ImageProviderId, message = '429 Too Many Requests'): ImageProviderAdapter {
  return {
    id,
    isConfigured: () => true,
    generate: async () => {
      throw Object.assign(new Error(message), { status: 429 });
    },
  };
}

describe('Image generation rate-limit -> public reference photo fallback suite', () => {
  it('classifies all-provider 429 rate limits as fallback-eligible without exposing secrets or provider names', async () => {
    const router = new ImageGenerationRouter({
      gemini: makeRateLimitedAdapter('gemini', 'RESOURCE_EXHAUSTED rate limit exceeded'),
      huggingface: makeRateLimitedAdapter('huggingface', 'Too many requests'),
      pollinations: makeRateLimitedAdapter('pollinations', 'Free image generator cooling down (45s)'),
      openai: makeRateLimitedAdapter('openai', 'Too many requests'),
      compatible: makeRateLimitedAdapter('compatible', 'Too many requests'),
    });

    const outcome = await router.generateImages({
      prompt: 'Minimalist burgundy and cream geometric space exploration poster',
      rawPrompt: 'Minimalist burgundy and cream geometric space exploration poster',
      style: 'poster',
      aspectRatio: '3:4',
      quality: 'standard',
      mode: 'generate',
      variations: 1,
      userKey: 'test-rate-limit-user',
    });

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.error.kind, 'rate_limit');
      assert.equal(outcome.error.httpStatus, 429);
      assert.equal(
        shouldFallbackToReferencePhoto({
          errorKind: outcome.error.kind,
          mode: 'generate',
          hasReferenceImage: false,
        }),
        true,
      );
      // Verify no provider/secret jargon leaks in user-facing error message
      assert.equal(
        /gemini|openai|anthropic|claude|pollinations|hugging\s*face|api[_ ]?key|settings\s*>\s*secrets|hf_token/i.test(
          outcome.error.message,
        ),
        false,
      );
    }
  });

  it('retrieves a relevant public reference photo automatically with honest attribution when rate-limited', async () => {
    const rawPrompt = 'Minimalist burgundy and cream geometric lighthouse poster';
    const fallbackQuery = buildFallbackPhotoQuery(rawPrompt);
    assert.equal(fallbackQuery, 'lighthouse');

    const { searchFreeWatermarkFreePhoto, hasValidImageHeader } = await import('./freePhotoSearch.ts');
    const photo = await searchFreeWatermarkFreePhoto({
      query: fallbackQuery,
      aspectRatio: '3:4',
      skipAiRewrite: true,
    });

    assert.ok(photo, 'Expected a real watermark-free public reference photo for lighthouse');
    assert.ok(photo.data.length > 1000, 'Expected non-empty base64 image data');
    assert.ok(photo.photoUrl.startsWith('https://'), 'Expected HTTPS photo URL');
    const decoded = Buffer.from(photo.data, 'base64');
    assert.equal(hasValidImageHeader(decoded), true, 'Expected valid JPEG/PNG/WebP header bytes');

    const notice = formatFallbackNotice({
      errorKind: 'rate_limit',
      source: photo.source,
      license: photo.license,
    });
    assert.match(notice, /real reference photo/i);
    assert.match(notice, /temporarily busy/i);
    assert.equal(/AI Generated|gemini|openai|claude|anthropic/i.test(notice), false);
  });

  it('strips poster/style filler words consistently across space, architecture, and nature prompts', () => {
    assert.equal(
      buildFallbackPhotoQuery('Minimalist burgundy and cream geometric space exploration poster'),
      'space exploration',
    );
    assert.equal(
      buildFallbackPhotoQuery('Create a cinematic 4K photo of a modern jet engine'),
      'jet engine',
    );
    assert.equal(
      buildFallbackPhotoQuery('Design a vintage poster depicting golden gate bridge'),
      'golden gate bridge',
    );
  });

  it('never falls back on safety_blocked, invalid_request, or image editing requests', () => {
    assert.equal(
      shouldFallbackToReferencePhoto({
        errorKind: 'safety_blocked',
        mode: 'generate',
        hasReferenceImage: false,
      }),
      false,
    );
    assert.equal(
      shouldFallbackToReferencePhoto({
        errorKind: 'invalid_request',
        mode: 'generate',
        hasReferenceImage: false,
      }),
      false,
    );
    assert.equal(
      shouldFallbackToReferencePhoto({
        errorKind: 'rate_limit',
        mode: 'edit',
        hasReferenceImage: true,
      }),
      false,
    );
  });
});
