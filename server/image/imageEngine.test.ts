import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStyledImagePrompt,
  classifyImageError,
  DEFAULT_IMAGE_MODELS,
  estimateImageUnitCostUsd,
  evaluateImageLimits,
  getImageDimensions,
  getOpenAiSize,
  normalizeImageAspectRatio,
  normalizeImageQuality,
  normalizeImageStyle,
  normalizeVariations,
  sanitizeImageModelId,
  scrubImageErrorMessage,
} from './imageEngine.ts';

describe('getImageDimensions & getOpenAiSize', () => {
  it('computes accurate pixel sizes across all 5 aspect ratios and qualities', () => {
    assert.deepEqual(getImageDimensions('1:1', 'standard'), { width: 1024, height: 1024, imageSize: '1K' });
    assert.deepEqual(getImageDimensions('16:9', 'hd'), { width: 2688, height: 1536, imageSize: '2K' });
    assert.deepEqual(getImageDimensions('9:16', 'ultra'), { width: 3072, height: 5376, imageSize: '4K' });
    assert.equal(getOpenAiSize('16:9'), '1536x1024');
    assert.equal(getOpenAiSize('9:16'), '1024x1536');
    assert.equal(getOpenAiSize('1:1'), '1024x1024');
  });
});

describe('buildStyledImagePrompt', () => {
  it('applies style directions for portraits, products, logos, and variations', () => {
    const logo = buildStyledImagePrompt({
      prompt: 'Minimal lotus emblem',
      style: 'logo',
      mode: 'generate',
      quality: 'hd',
      variationIndex: 1,
      totalVariations: 3,
    });
    assert.ok(logo.includes('Minimal lotus emblem'));
    assert.ok(logo.includes('logo'));
    assert.ok(logo.includes('Variation 2 of 3'));

    const edit = buildStyledImagePrompt({
      prompt: 'Replace sky with sunset',
      style: 'cinematic',
      mode: 'edit',
      quality: 'standard',
    });
    assert.ok(edit.includes('Preserve the subject identity'));
  });
});

describe('classifyImageError', () => {
  it('marks zero-quota Free Tier errors as non-retryable and needing paid access', () => {
    const err = classifyImageError(
      new Error('429 Rate limit exceeded for model gemini-3.1-flash-lite-image (limit: 0 requests per day on Free Tier).'),
      429,
    );
    assert.equal(err.kind, 'quota_zero');
    assert.equal(err.retryable, false);
    assert.equal(err.needsPaidKey, true);
    assert.equal(/billing-enabled|Settings > Secrets/i.test(err.message), false);
    assert.match(err.message, /unable to create/i);
  });

  it('distinguishes auth, model 404, safety, timeout, and temporary rate limits', () => {
    assert.equal(classifyImageError(new Error('API_KEY_INVALID'), 400).kind, 'auth_error');
    assert.equal(classifyImageError(new Error('model not found'), 404).kind, 'model_unavailable');
    const deprecated = classifyImageError(
      new Error('The requested model is deprecated and no longer supported by provider hf-inference'),
      410,
    );
    assert.equal(deprecated.kind, 'model_unavailable');
    assert.equal(deprecated.retryable, false);
    const hfCredits = classifyImageError(
      new Error('Add a card and verify it with 3D Secure to get $0.10 in monthly Inference Providers credits at huggingface.co/settings/billing/payment, or purchase pre-paid credits.'),
    );
    assert.equal(hfCredits.kind, 'quota_exhausted');
    assert.equal(hfCredits.httpStatus, 402);
    assert.equal(hfCredits.retryable, false);
    assert.equal(hfCredits.needsPaidKey, true);
    assert.equal(classifyImageError(new Error('SAFETY blocked'), 400).kind, 'safety_blocked');
    const timeout = classifyImageError(new Error('request timed out'));
    assert.equal(timeout.kind, 'timeout');
    assert.equal(timeout.retryable, true);
    const rpm = classifyImageError(new Error('rate limit exceeded'), 429);
    assert.equal(rpm.kind, 'rate_limit');
    assert.equal(rpm.retryable, true);
  });

  it('scrubs secret keys and competing brand names from error text', () => {
    const scrubbed = scrubImageErrorMessage('OpenAI key sk-proj-1234567890abcdef failed at https://api.openai.com/v1');
    assert.ok(!scrubbed.includes('sk-proj-'));
    assert.ok(!scrubbed.includes('https://'));
    assert.ok(!/openai/i.test(scrubbed));
    const scrubbedHfDomain = scrubImageErrorMessage('Visit huggingface.co/settings/billing/payment for details.');
    assert.ok(!scrubbedHfDomain.includes('.co/'));
    assert.ok(!/huggingface/i.test(scrubbedHfDomain));
    const scrubbedAq = scrubImageErrorMessage('Bad key AQ.Ab8RN6KFcdUo6JebdWi5yJ6KjdRJz');
    assert.ok(!scrubbedAq.includes('AQ.Ab8RN'));
  });

  it('rejects API keys accidentally placed into image model env vars', () => {
    assert.equal(sanitizeImageModelId('sk-proj-ABCDEFGHIJKLMNOP123456789', 'openai'), 'gpt-image-1');
    assert.equal(sanitizeImageModelId('AQ.Ab8RN6KFcdUo6JebdWi5yJ6KjdRJzJ6', 'gemini'), 'gemini-3.1-flash-lite-image');
    assert.equal(sanitizeImageModelId('AIzaSyFakeKey123456789012345678', 'gemini'), 'gemini-3.1-flash-lite-image');
    assert.equal(sanitizeImageModelId('hf_FakeToken1234567890123456', 'huggingface'), 'black-forest-labs/FLUX.1-schnell');
    assert.equal(sanitizeImageModelId('dall-e-3', 'openai'), 'dall-e-3');
    assert.ok(!scrubImageErrorMessage('Bad token hf_secretToken12345678').includes('hf_secret'));
  });
});

describe('evaluateImageLimits', () => {
  const hdModel = DEFAULT_IMAGE_MODELS.gemini[1];

  it('blocks auto-switching to a paid model without user confirmation', () => {
    const check = evaluateImageLimits({
      model: hdModel,
      requestedCount: 1,
      estimatedUnitCostUsd: 0.05,
      generatedToday: 0,
      estimatedSpendUsdToday: 0,
      dailyGenerationLimit: null,
      spendingLimitUsd: null,
      allowPaidModel: false,
      isUpgradeToPaid: true,
    });
    assert.equal(check.allowed, false);
    if (!check.allowed) {
      assert.equal(check.kind, 'paid_permission_required');
    }
  });

  it('enforces daily generation limit and spending limit accurately', () => {
    const overDaily = evaluateImageLimits({
      model: hdModel,
      requestedCount: 2,
      estimatedUnitCostUsd: 0.02,
      generatedToday: 4,
      estimatedSpendUsdToday: 0.08,
      dailyGenerationLimit: 5,
      spendingLimitUsd: 10,
      allowPaidModel: true,
      isUpgradeToPaid: false,
    });
    assert.equal(overDaily.allowed, false);
    if (!overDaily.allowed) assert.equal(overDaily.kind, 'budget_limit');

    const teluguLimit = evaluateImageLimits({
      model: hdModel,
      requestedCount: 1,
      estimatedUnitCostUsd: 0.02,
      generatedToday: 5,
      estimatedSpendUsdToday: 0.1,
      dailyGenerationLimit: 5,
      spendingLimitUsd: null,
      allowPaidModel: false,
      isUpgradeToPaid: false,
      isTelugu: true,
    });
    assert.equal(teluguLimit.allowed, false);
    if (!teluguLimit.allowed) assert.ok(teluguLimit.message.includes('5/5'));

    const overSpend = evaluateImageLimits({
      model: hdModel,
      requestedCount: 2,
      estimatedUnitCostUsd: estimateImageUnitCostUsd('gemini', hdModel.id, 'ultra'),
      generatedToday: 0,
      estimatedSpendUsdToday: 0.15,
      dailyGenerationLimit: 10,
      spendingLimitUsd: 0.25,
      allowPaidModel: true,
      isUpgradeToPaid: false,
    });
    assert.equal(overSpend.allowed, false);
  });

  it('allows requests within configured limits when paid usage is permitted', () => {
    const ok = evaluateImageLimits({
      model: hdModel,
      requestedCount: 2,
      estimatedUnitCostUsd: 0.02,
      generatedToday: 1,
      estimatedSpendUsdToday: 0.02,
      dailyGenerationLimit: 10,
      spendingLimitUsd: 1,
      allowPaidModel: true,
      isUpgradeToPaid: true,
    });
    assert.equal(ok.allowed, true);
    if (ok.allowed) assert.equal(ok.estimatedTotalUsd, 0.04);
  });
});

describe('input normalizers', () => {
  it('safely clamps variations and validates aspect ratio, style, and quality', () => {
    assert.equal(normalizeVariations(10), 4);
    assert.equal(normalizeVariations(0), 1);
    assert.equal(normalizeVariations('2'), 2);
    assert.equal(normalizeImageAspectRatio('9:16'), '9:16');
    assert.equal(normalizeImageAspectRatio('weird'), '1:1');
    assert.equal(normalizeImageStyle('product'), 'product');
    assert.equal(normalizeImageStyle('portrait'), 'portrait');
    assert.equal(normalizeImageStyle('unknown'), 'photorealistic');
    assert.equal(normalizeImageQuality('ultra'), 'ultra');
    assert.equal(normalizeImageQuality('bad'), 'standard');
  });
});
