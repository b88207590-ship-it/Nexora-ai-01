import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildResponseReport,
  detectSpeechLang,
  stripMarkdownForSpeech,
  toggleResponseReaction,
} from './responseActions.ts';

describe('responseActions', () => {
  it('toggles like and dislike mutually exclusively', () => {
    assert.equal(toggleResponseReaction(null, 'like'), 'like');
    assert.equal(toggleResponseReaction('like', 'like'), null);
    assert.equal(toggleResponseReaction('like', 'dislike'), 'dislike');
    assert.equal(toggleResponseReaction('dislike', 'dislike'), null);
    assert.equal(toggleResponseReaction('dislike', 'like'), 'like');
  });

  it('strips markdown formatting cleanly for Read Aloud', () => {
    const cleaned = stripMarkdownForSpeech(
      '### Hello **NEXORA AI**\nVisit [Docs](https://example.com) and run ```js\nconsole.log(1)\n```',
    );
    assert.equal(cleaned, 'Hello NEXORA AI Visit Docs and run Code block omitted.');
  });

  it('detects Telugu, Hindi, and English speech language codes', () => {
    assert.equal(detectSpeechLang('నమస్కారం, ఎలా ఉన్నారు?'), 'te-IN');
    assert.equal(detectSpeechLang('नमस्ते आप कैसे हैं'), 'hi-IN');
    assert.equal(detectSpeechLang('Hello, how can I help?'), 'en-US');
  });

  it('builds a bounded response report record', () => {
    const report = buildResponseReport({
      messageId: 'msg-123',
      content: 'A'.repeat(400),
      reason: 'inaccurate',
      note: '  Needs updated data  ',
    });
    assert.equal(report.messageId, 'msg-123');
    assert.equal(report.reason, 'inaccurate');
    assert.equal(report.note, 'Needs updated data');
    assert.equal(report.excerpt.length, 240);
  });
});
