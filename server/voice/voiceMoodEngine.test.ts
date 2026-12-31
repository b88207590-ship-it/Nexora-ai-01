import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VOICE_PERSONALITIES,
  VoicePreferencesStore,
  buildConversationalMoodPromptBlock,
  computeEffectiveSpeechParams,
  detectConversationalMood,
  resolveVoicePersonality,
} from './voiceMoodEngine.ts';

describe('voiceMoodEngine', () => {
  it('maps Nova, Atlas, Luna, and Orion to real provider voice IDs', () => {
    assert.equal(resolveVoicePersonality('nova').providerVoiceId, 'Zephyr');
    assert.equal(resolveVoicePersonality('atlas').providerVoiceId, 'Charon');
    assert.equal(resolveVoicePersonality('luna').providerVoiceId, 'Aoede');
    assert.equal(resolveVoicePersonality('orion').providerVoiceId, 'Fenrir');
    assert.ok(VOICE_PERSONALITIES.length >= 6);
  });

  it('detects conversational moods in English and Telugu without claiming certainty', () => {
    assert.equal(detectConversationalMood('I am so excited! Finally did it!').mood, 'excited');
    assert.equal(detectConversationalMood('Feeling really sad and disappointed today').mood, 'sad');
    assert.equal(detectConversationalMood('I am frustrated with this bug').mood, 'angry');
    assert.equal(detectConversationalMood('నేను చాలా సంతోషంగా ఉన్నాను').mood, 'happy');
    assert.equal(detectConversationalMood('chala happy ga undi bro').mood, 'happy');
    assert.equal(detectConversationalMood('tension ga undi em cheyyali').mood, 'stressed');
    assert.equal(detectConversationalMood('నాకు చాలా టెన్షన్ గా ఉంది').mood, 'stressed');
    assert.equal(detectConversationalMood('badha ga undi today').mood, 'sad');
    assert.equal(detectConversationalMood('kopam ostundi ee bug valla').mood, 'angry');
    assert.equal(detectConversationalMood('nidra ostundi tired ga undi').mood, 'tired');
    assert.equal(detectConversationalMood('haha bro just kidding').mood, 'playful');
    assert.equal(detectConversationalMood('Why does gravity bend light?').mood, 'curious');
    assert.equal(detectConversationalMood('ok').mood, 'neutral');
  });

  it('builds silent automatic mood-swing prompt guidance without announcing labels', () => {
    const sadBlock = buildConversationalMoodPromptBlock(detectConversationalMood('Feeling really sad today'));
    assert.ok(sadBlock.includes('AUTOMATIC MOOD-SWING ADAPTATION'));
    assert.ok(sadBlock.includes('empathetic'));
    assert.ok(sadBlock.includes('NEVER say "I detected your mood"'));

    const stressedBlock = buildConversationalMoodPromptBlock(detectConversationalMood('టెన్షన్ గా ఉంది'));
    assert.ok(stressedBlock.includes('reassuring'));

    const neutralBlock = buildConversationalMoodPromptBlock(detectConversationalMood('ok'));
    assert.ok(neutralBlock.includes('mood swings'));
  });

  it('CRITICAL: never changes selected voice identity across any mood', () => {
    const base = {
      personalityId: 'atlas' as const,
      speed: 1.0,
      volume: 1.0,
      moodMode: 'auto' as const,
      manualMood: 'neutral' as const,
    };
    const excited = computeEffectiveSpeechParams(base, 'This is awesome! Woohoo!');
    const sad = computeEffectiveSpeechParams(base, 'I am feeling very sad and lonely');
    const angry = computeEffectiveSpeechParams(base, 'I am so angry right now');

    assert.equal(excited.voice.providerVoiceId, 'Charon');
    assert.equal(sad.voice.providerVoiceId, 'Charon');
    assert.equal(angry.voice.providerVoiceId, 'Charon');
    assert.ok(excited.playbackRate > sad.playbackRate);
    assert.ok(angry.playbackRate < excited.playbackRate);
  });

  it('respects manual mood override and off mode', () => {
    const manual = computeEffectiveSpeechParams(
      {
        personalityId: 'luna',
        speed: 1.0,
        volume: 0.9,
        moodMode: 'manual',
        manualMood: 'serious',
      },
      'Yay I am super excited!',
    );
    assert.equal(manual.mood.mood, 'serious');
    assert.equal(manual.voice.providerVoiceId, 'Aoede');

    const off = computeEffectiveSpeechParams(
      {
        personalityId: 'luna',
        speed: 1.0,
        volume: 0.9,
        moodMode: 'off',
        manualMood: 'excited',
      },
      'I am furious and angry!',
    );
    assert.equal(off.mood.mood, 'neutral');
  });

  it('persists voice settings across store restarts and isolates owners', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-voice-test-'));
    try {
      const store1 = new VoicePreferencesStore(dir, 'voices.json');
      store1.save('fb:alice', {
        personalityId: 'orion',
        speed: 1.15,
        volume: 0.85,
        moodMode: 'manual',
        manualMood: 'calm',
        preferredLanguage: 'te-IN',
      });

      // Simulate restart
      const store2 = new VoicePreferencesStore(dir, 'voices.json');
      const alice = store2.get('fb:alice');
      assert.equal(alice.personalityId, 'orion');
      assert.equal(alice.providerVoiceId, 'Fenrir');
      assert.equal(alice.speed, 1.15);
      assert.equal(alice.volume, 0.85);
      assert.equal(alice.moodMode, 'manual');
      assert.equal(alice.manualMood, 'calm');
      assert.equal(alice.preferredLanguage, 'te-IN');

      const bob = store2.get('fb:bob');
      assert.equal(bob.personalityId, 'nova');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
