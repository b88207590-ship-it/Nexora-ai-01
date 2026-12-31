import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackPhotoQuery,
  buildRetryHintSeconds,
  formatFallbackNotice,
  shouldFallbackToReferencePhoto,
} from './imageFallback.ts';

describe('shouldFallbackToReferencePhoto', () => {
  it('allows fallback on rate_limit, quota_zero, quota_exhausted, upstream_error, unconfigured, timeout', () => {
    for (const errorKind of [
      'rate_limit',
      'quota_zero',
      'quota_exhausted',
      'upstream_error',
      'unconfigured',
      'timeout',
      'model_unavailable',
      'auth_error',
    ]) {
      assert.equal(
        shouldFallbackToReferencePhoto({ errorKind, mode: 'generate', hasReferenceImage: false }),
        true,
        `expected fallback for ${errorKind}`,
      );
    }
  });

  it('blocks fallback on safety_blocked, invalid_request, duplicate_request, limit_reached', () => {
    for (const errorKind of ['safety_blocked', 'invalid_request', 'duplicate_request', 'limit_reached']) {
      assert.equal(
        shouldFallbackToReferencePhoto({ errorKind, mode: 'generate', hasReferenceImage: false }),
        false,
        `expected NO fallback for ${errorKind}`,
      );
    }
  });

  it('blocks fallback for edit/remove_bg/enhance, reference-image requests, and explicit forceAi', () => {
    assert.equal(
      shouldFallbackToReferencePhoto({ errorKind: 'rate_limit', mode: 'edit', hasReferenceImage: false }),
      false,
    );
    assert.equal(
      shouldFallbackToReferencePhoto({ errorKind: 'rate_limit', mode: 'remove_bg', hasReferenceImage: false }),
      false,
    );
    assert.equal(
      shouldFallbackToReferencePhoto({ errorKind: 'rate_limit', mode: 'generate', hasReferenceImage: true }),
      false,
    );
    assert.equal(
      shouldFallbackToReferencePhoto({
        errorKind: 'rate_limit',
        mode: 'generate',
        hasReferenceImage: false,
        forceAi: true,
      }),
      false,
    );
  });
});

describe('buildFallbackPhotoQuery', () => {
  it('strips poster/style/color filler words so real photo search finds the core subject', () => {
    assert.equal(
      buildFallbackPhotoQuery('Minimalist burgundy and cream geometric space exploration poster'),
      'space exploration',
    );
    assert.equal(
      buildFallbackPhotoQuery('Create a photorealistic 4K image of a modern jet engine'),
      'jet engine',
    );
    assert.equal(
      buildFallbackPhotoQuery('Design a vintage poster showing snow capped mountains in watercolor style'),
      'snow capped mountains',
    );
  });

  it('preserves non-ASCII prompts for translation during search', () => {
    const telugu = 'హైదరాబాద్ చార్మినార్ ఫోటో';
    assert.equal(buildFallbackPhotoQuery(telugu), telugu);
  });

  it('returns empty string for blank input', () => {
    assert.equal(buildFallbackPhotoQuery('   '), '');
  });
});

describe('formatFallbackNotice', () => {
  it('describes rate-limit substitution honestly with source and license attribution', () => {
    const notice = formatFallbackNotice({
      errorKind: 'rate_limit',
      source: 'Wikimedia Commons',
      license: 'CC',
    });
    assert.match(notice, /temporarily busy/i);
    assert.match(notice, /real reference photo/i);
    assert.match(notice, /Wikimedia Commons \(CC\)/);
  });

  it('does not claim AI generation succeeded', () => {
    const notice = formatFallbackNotice({ errorKind: 'quota_zero', source: 'Openverse' });
    assert.match(notice, /limit has been reached/i);
    assert.match(notice, /real reference photo/i);
  });
});

describe('buildRetryHintSeconds', () => {
  it('returns positive retry hints only for transient failures', () => {
    assert.equal(buildRetryHintSeconds('rate_limit'), 30);
    assert.equal(buildRetryHintSeconds('timeout'), 15);
    assert.equal(buildRetryHintSeconds('safety_blocked'), null);
  });
});
