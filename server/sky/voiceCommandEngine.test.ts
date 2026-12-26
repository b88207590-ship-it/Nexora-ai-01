import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyVoiceCommand,
  detectLanguageFromText,
  resolveSiteFromText,
} from './voiceCommandEngine.ts';
import { VoiceHistoryStore } from './voiceHistoryStore.ts';

test('detectLanguageFromText identifies Telugu, Hindi, and English accurately', () => {
  assert.equal(detectLanguageFromText('YouTube తెరవండి'), 'te-IN');
  assert.equal(detectLanguageFromText('यूट्यूब खोलो'), 'hi-IN');
  assert.equal(detectLanguageFromText('Open YouTube'), 'en-US');
});

test('classifyVoiceCommand routes universal intents and sensitive confirmations', () => {
  const ytEn = classifyVoiceCommand('Open YouTube');
  assert.equal(ytEn.intent, 'open_website');
  assert.equal(ytEn.targetUrl, 'https://www.youtube.com');
  assert.equal(ytEn.sensitive, false);

  const ytTe = classifyVoiceCommand('YouTube తెరవండి');
  assert.equal(ytTe.intent, 'open_website');
  assert.equal(ytTe.targetUrl, 'https://www.youtube.com');
  assert.equal(ytTe.language, 'te-IN');

  const msg = classifyVoiceCommand('Send a message to Ramesh saying I will be late');
  assert.equal(msg.intent, 'send_message');
  assert.equal(msg.sensitive, true);
  assert.equal(msg.recipient, 'Ramesh');
  assert.equal(msg.messageText, 'I will be late');

  const buy = classifyVoiceCommand('Buy headphones on Amazon');
  assert.equal(buy.intent, 'purchase');
  assert.equal(buy.sensitive, true);

  const del = classifyVoiceCommand('Delete all history');
  assert.equal(del.intent, 'delete_data');
  assert.equal(del.sensitive, true);

  const stop = classifyVoiceCommand('Stop the current task');
  assert.equal(stop.intent, 'stop_task');

  const stopTe = classifyVoiceCommand('ఆపేయ్');
  assert.equal(stopTe.intent, 'stop_task');

  const img = classifyVoiceCommand('Generate an image of a rose gold sunrise');
  assert.equal(img.intent, 'generate_image');

  const doc = classifyVoiceCommand('Create a document about healthy morning habits');
  assert.equal(doc.intent, 'create_document');

  const mem = classifyVoiceCommand('Remember that my project deadline is Friday');
  assert.equal(mem.intent, 'remember');
  assert.equal(mem.memoryText, 'my project deadline is Friday');

  const hist = classifyVoiceCommand('Search my previous conversations about Python');
  assert.equal(hist.intent, 'search_conversations');

  const auto = classifyVoiceCommand('Start an autonomous task to research AI trends');
  assert.equal(auto.intent, 'autonomous_task');
});

test('resolveSiteFromText rejects unsafe URL schemes', () => {
  assert.equal(resolveSiteFromText('open javascript:alert(1)'), null);
  assert.equal(resolveSiteFromText('open https://example.com/docs')?.url, 'https://example.com/docs');
});

test('VoiceHistoryStore persists records per owner, searches, stops, and deletes cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-voice-history-'));
  try {
    const store = new VoiceHistoryStore(dir);
    const created = store.create({
      ownerKey: 'sid:owner-a',
      userId: null,
      commandText: 'Open YouTube',
      recognizedSpeech: 'Open YouTube',
      taskName: 'Open YouTube',
      toolUsed: 'browser_launcher',
      language: 'en-US',
      status: 'running',
      audioStored: undefined as never,
    } as Parameters<typeof store.create>[0]);

    assert.equal(created.audioStored, false);
    assert.equal(store.list('sid:owner-b').length, 0);
    assert.equal(store.list('sid:owner-a').length, 1);

    const stopped = store.stopActive('sid:owner-a');
    assert.equal(stopped?.status, 'stopped');

    const reloaded = new VoiceHistoryStore(dir);
    assert.equal(reloaded.list('sid:owner-a', { query: 'youtube' }).length, 1);
    assert.equal(reloaded.list('sid:owner-a', { query: 'unrelated' }).length, 0);

    assert.equal(reloaded.remove('sid:owner-b', created.id), false);
    assert.equal(reloaded.remove('sid:owner-a', created.id), true);
    assert.equal(reloaded.list('sid:owner-a').length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
