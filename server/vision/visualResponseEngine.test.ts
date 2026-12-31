import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMultimodalGuidanceBlock,
  classifyUploadedImageIntent,
  hasImageAttachments,
  hasImageInLastUserTurn,
  hasImageInPriorTurns,
  isModelVisionCapable,
  normalizeImageAttachment,
  pruneMessagesForVisionContext,
  shouldIncludeVisualExplanation,
  shouldRetrieveReferencePhotos,
} from './visualResponseEngine.ts';
import type { UnifiedChatMessage } from '../ai/types.ts';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('visualResponseEngine', () => {
  it('normalizes data URL image attachments and jpg alias cleanly', () => {
    const normalized = normalizeImageAttachment({
      name: 'photo.jpg',
      mimeType: 'image/jpg',
      data: `data:image/jpeg;base64,${TINY_PNG_B64}`,
    });
    assert.ok(normalized);
    assert.equal(normalized.mimeType, 'image/jpeg');
    assert.equal(normalized.data, TINY_PNG_B64);
  });

  it('rejects empty or oversized image payloads', () => {
    assert.equal(normalizeImageAttachment({ name: 'x.png', mimeType: 'image/png', data: '' }), null);
    assert.equal(
      normalizeImageAttachment({
        name: 'huge.png',
        mimeType: 'image/png',
        data: 'a'.repeat(7_500_000),
      }),
      null,
    );
  });

  it('detects images in current turn vs prior follow-up turns', () => {
    const messages: UnifiedChatMessage[] = [
      {
        role: 'user',
        content: 'What is in this screenshot?',
        attachments: [{ name: 's.png', mimeType: 'image/png', data: TINY_PNG_B64 }],
      },
      { role: 'assistant', content: 'I see a login error.' },
      { role: 'user', content: 'Which button fixes it?' },
    ];
    assert.equal(hasImageAttachments(messages), true);
    assert.equal(hasImageInLastUserTurn(messages), false);
    assert.equal(hasImageInPriorTurns(messages), true);
    assert.equal(classifyUploadedImageIntent('Which button fixes it?', false, true), 'screenshot_debug');
    assert.equal(classifyUploadedImageIntent('Tell me more about it', false, true), 'followup_image');
  });

  it('retains only the most recent N image-bearing user turns', () => {
    const messages: UnifiedChatMessage[] = [
      {
        role: 'user',
        content: 'First photo',
        attachments: [{ name: '1.png', mimeType: 'image/png', data: TINY_PNG_B64 }],
      },
      { role: 'assistant', content: 'Noted.' },
      {
        role: 'user',
        content: 'Second photo',
        attachments: [{ name: '2.png', mimeType: 'image/png', data: TINY_PNG_B64 }],
      },
      { role: 'assistant', content: 'Noted.' },
      {
        role: 'user',
        content: 'Third photo',
        attachments: [{ name: '3.png', mimeType: 'image/png', data: TINY_PNG_B64 }],
      },
    ];
    const pruned = pruneMessagesForVisionContext(messages, 2);
    assert.equal(pruned[0].attachments, undefined);
    assert.ok(pruned[0].content.includes('outside the active visual context window'));
    assert.equal(pruned[2].attachments?.length, 1);
    assert.equal(pruned[4].attachments?.length, 1);
  });

  it('enforces the Golden Rule: text-only for greetings, calculations, and short definitions', () => {
    assert.equal(shouldIncludeVisualExplanation('hi', false).kind, 'none');
    assert.equal(shouldIncludeVisualExplanation('Hello!', false).kind, 'none');
    assert.equal(shouldIncludeVisualExplanation('25 * 4 + 10', false).kind, 'none');
    assert.equal(shouldIncludeVisualExplanation('What is photosynthesis?', false).kind, 'none');
    assert.equal(shouldIncludeVisualExplanation('Thanks a lot!', false).kind, 'none');
  });

  it('recommends diagram, comparison, or steps only when genuinely helpful', () => {
    assert.equal(shouldIncludeVisualExplanation('Draw a flowchart of how OAuth works', false).kind, 'diagram');
    assert.equal(shouldIncludeVisualExplanation('Compare React vs Vue for dashboards', false).kind, 'comparison');
    assert.equal(shouldIncludeVisualExplanation('Step by step guide to fix this Wi-Fi issue', false).kind, 'steps');
    assert.equal(shouldIncludeVisualExplanation('How do I fix this error?', true).kind, 'steps');
  });

  it('builds honest missing-image guidance when user refers to an unattached image', () => {
    const block = buildMultimodalGuidanceBlock(
      [{ role: 'user', content: 'What does this screenshot say?' }],
      'What does this screenshot say?',
    );
    assert.ok(block.includes('NO image is attached'));
    assert.ok(block.includes('Do NOT pretend'));
  });

  it('builds selective diagram guidance and visual restraint block accurately', () => {
    const diagBlock = buildMultimodalGuidanceBlock(
      [{ role: 'user', content: 'Explain the architecture pipeline with a diagram' }],
      'Explain the architecture pipeline with a diagram',
    );
    assert.ok(diagBlock.includes('```diagram'));

    const greetingBlock = buildMultimodalGuidanceBlock(
      [{ role: 'user', content: 'hello' }],
      'hello',
    );
    assert.ok(greetingBlock.includes('VISUAL RESTRAINT RULE'));
    assert.ok(!greetingBlock.includes('```diagram'));
  });

  it('respects explicit supportsVision flags during routing', () => {
    assert.equal(isModelVisionCapable('gemini', 'gemini-3.5-flash-lite', true), true);
    assert.equal(isModelVisionCapable('openai', 'text-only-model', false), false);
  });

  it('selectively triggers reference photo retrieval only for real-world visual subjects', () => {
    assert.equal(shouldRetrieveReferencePhotos('hi', false).retrieve, false);
    assert.equal(shouldRetrieveReferencePhotos('2 + 2', false).retrieve, false);
    assert.equal(shouldRetrieveReferencePhotos('Write a python function to sort an array', false).retrieve, false);
    assert.equal(shouldRetrieveReferencePhotos('Explain this jet engine', true).retrieve, false);

    const jet = shouldRetrieveReferencePhotos('Explain how a jet engine works with visuals', false);
    assert.equal(jet.retrieve, true);
    assert.ok(jet.query.toLowerCase().includes('jet engine'));

    const heart = shouldRetrieveReferencePhotos('Show me the anatomy of a human heart', false);
    assert.equal(heart.retrieve, true);

    const charminarTe = shouldRetrieveReferencePhotos('చార్మినార్ గురించి చెప్పు ఫోటోలు ఇచ్చి', false);
    assert.equal(charminarTe.retrieve, true);
    assert.ok(charminarTe.query.includes('చార్మినార్'));

    const biryaniTanglish = shouldRetrieveReferencePhotos('Hyderabad biryani gurinchi cheppu', false);
    assert.equal(biryaniTanglish.retrieve, true);
    assert.ok(biryaniTanglish.query.toLowerCase().includes('biryani'));
  });
});
