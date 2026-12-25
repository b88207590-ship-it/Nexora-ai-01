import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguageFromText, joinTranscriptParts } from './languageDetect';

test('detects Telugu script accurately', () => {
  assert.deepEqual(detectLanguageFromText('నమస్కారం, మీరు ఎలా ఉన్నారు?'), {
    code: 'te-IN',
    label: 'తెలుగు',
  });
});

test('detects English text accurately', () => {
  assert.deepEqual(detectLanguageFromText('Hello, how are you?'), {
    code: 'en-US',
    label: 'English',
  });
});

test('detects Hindi (Devanagari), Tamil, Malayalam, and Kannada scripts', () => {
  assert.deepEqual(detectLanguageFromText('नमस्ते, आप कैसे हैं?'), {
    code: 'hi-IN',
    label: 'हिन्दी',
  });
  assert.deepEqual(detectLanguageFromText('வணக்கம், நீங்கள் எப்படி இருக்கிறீர்கள்?'), {
    code: 'ta-IN',
    label: 'தமிழ்',
  });
  assert.deepEqual(detectLanguageFromText('നമസ്കാരം, സുഖമാണോ?'), {
    code: 'ml-IN',
    label: 'മലയാളം',
  });
  assert.deepEqual(detectLanguageFromText('ನಮಸ್ಕಾರ, ನೀವು ಹೇಗಿದ್ದೀರಿ?'), {
    code: 'kn-IN',
    label: 'ಕನ್ನಡ',
  });
});

test('detects dominant language when user switches mid-stream', () => {
  assert.deepEqual(detectLanguageFromText('OK నేను ఇప్పుడు వెళ్తున్నాను'), {
    code: 'te-IN',
    label: 'తెలుగు',
  });
  assert.deepEqual(detectLanguageFromText('హాయ్ please explain this clearly'), {
    code: 'en-US',
    label: 'English',
  });
});

test('returns null for empty or punctuation-only text', () => {
  assert.equal(detectLanguageFromText(''), null);
  assert.equal(detectLanguageFromText('   ... ??? '), null);
});

test('joins base text, committed segments, and live interim cleanly', () => {
  assert.equal(
    joinTranscriptParts('Note:', 'నమస్కారం,', 'మీరు ఎలా'),
    'Note: నమస్కారం, మీరు ఎలా',
  );
  assert.equal(
    joinTranscriptParts('', 'Hello, how are you?', ''),
    'Hello, how are you?',
  );
  assert.equal(
    joinTranscriptParts('   ', '   ', 'నమస్కారం'),
    'నమస్కారం',
  );
});
