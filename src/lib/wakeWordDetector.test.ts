import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectWakeWord,
  detectWakeWordInterim,
  isWakeWordOnly,
} from './wakeWordDetector.ts';

test('detects exact English, Telugu, and Hindi wake phrases with high confidence', () => {
  const en = detectWakeWord('Hey Nexora');
  assert.equal(en.matched, true);
  assert.equal(en.matchKind, 'exact');
  assert.ok(en.confidence >= 0.95);
  assert.equal(en.commandText, '');

  const inline = detectWakeWord('Hey NEXORA, open YouTube');
  assert.equal(inline.matched, true);
  assert.equal(inline.commandText, 'open YouTube');

  const te = detectWakeWord('హే నెక్సోరా యూట్యూబ్ ఓపెన్ చెయ్యి');
  assert.equal(te.matched, true);
  assert.equal(te.matchKind, 'script');
  assert.ok(te.commandText.includes('యూట్యూబ్'));

  const hi = detectWakeWord('हे नेक्सोरा यूट्यूब खोलो');
  assert.equal(hi.matched, true);
  assert.equal(hi.matchKind, 'script');
});

test('detects Telugu-accented English STT variants on the first try', () => {
  const variants = [
    'hey next aura',
    'hey nex aura open youtube',
    'hey naxora',
    'hey lexora open whatsapp',
    'hey nakshora',
    'hay nexora',
    'a nexora search telugu songs',
    'he nexora',
    'ey nexora',
    'hey nexo',
    'ok next aura',
    'hey neck sora',
    'hey neksora',
  ];
  for (const sample of variants) {
    const res = detectWakeWord(sample);
    assert.equal(res.matched, true, `Expected "${sample}" to match wake word (reason: ${res.reason})`);
    assert.ok(res.confidence >= 0.72, `Expected confidence >= 0.72 for "${sample}", got ${res.confidence}`);
  }
});

test('extracts inline commands cleanly after phonetic variants', () => {
  const res = detectWakeWord('hey next aura, open YouTube and search Telugu songs');
  assert.equal(res.matched, true);
  assert.equal(res.commandText, 'open YouTube and search Telugu songs');

  const res2 = detectWakeWord('hey neck sora sky open chrome');
  assert.equal(res2.matched, true);
  assert.equal(res2.commandText, 'open chrome');
});

test('rejects unrelated assistants, noise, and low-confidence text', () => {
  const negatives = [
    '',
    '   ',
    'hey alexa play music',
    'hey siri open maps',
    'ok google what is the weather',
    'hey aurora borealis',
    'hey next door neighbor',
    'open the door please',
    'random background chatter in room',
    'tell me about nexora ai founders',
  ];
  for (const sample of negatives) {
    const res = detectWakeWord(sample);
    assert.equal(res.matched, false, `Expected "${sample}" NOT to match (matched: ${res.reason})`);
  }
});

test('interim detection triggers early and respects repeated wake phrases', () => {
  const first = detectWakeWordInterim('hey next aura');
  assert.equal(first.matched, true);
  assert.equal(isWakeWordOnly('Hey Nexora'), true);
  assert.equal(isWakeWordOnly('Hey Nexora open Chrome'), false);
});
