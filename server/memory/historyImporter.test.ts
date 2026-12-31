import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HistoricalMemoryVault,
  extractProjectNameFromText,
  parseHistoricalChatExport,
} from './historyImporter.ts';

function makeTempVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-vault-test-'));
  return {
    dir,
    vault: new HistoricalMemoryVault(dir, 'test_vault.json'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('parseHistoricalChatExport', () => {
  it('parses ChatGPT conversations.json mapping tree and preserves original timestamps', () => {
    const sample = [
      {
        id: 'cgpt-1',
        title: 'NEXORA AI Architecture',
        create_time: 1735000000,
        update_time: 1735000100,
        mapping: {
          n2: {
            message: {
              author: { role: 'assistant' },
              create_time: 1735000020,
              content: { parts: ['Understood. We will use Supabase pgvector.'] },
            },
          },
          n1: {
            message: {
              author: { role: 'user' },
              create_time: 1735000010,
              content: { parts: ['We decided to use Supabase pgvector for NEXORA AI permanent memory.'] },
            },
          },
        },
      },
    ];

    const parsed = parseHistoricalChatExport(sample);
    assert.equal(parsed.detectedFormat, 'chatgpt_json');
    assert.equal(parsed.conversations.length, 1);
    assert.equal(parsed.conversations[0].projectName, 'NEXORA AI');
    assert.equal(parsed.conversations[0].messages.length, 2);
    assert.equal(parsed.conversations[0].messages[0].role, 'user');
    assert.ok(parsed.conversations[0].createdAt.startsWith('2024-12-24'));
  });

  it('parses Claude export JSON and scrubs secrets', () => {
    const sample = [
      {
        uuid: 'cl-1',
        name: 'Design Settings',
        created_at: '2026-11-01T09:00:00.000Z',
        chat_messages: [
          {
            uuid: 'm1',
            sender: 'human',
            text: 'Keep the dark palette #1D1015 and never expose sk-ant-SECRETKEY1234567890.',
            created_at: '2026-11-01T09:00:00.000Z',
          },
          {
            uuid: 'm2',
            sender: 'assistant',
            text: 'Confirmed, palette locked and secret redacted.',
            created_at: '2026-11-01T09:01:00.000Z',
          },
        ],
      },
    ];

    const parsed = parseHistoricalChatExport(sample);
    assert.equal(parsed.detectedFormat, 'claude_json');
    assert.equal(parsed.conversations[0].messages.length, 2);
    assert.ok(!parsed.conversations[0].messages[0].content.includes('sk-ant-SECRETKEY'));
    assert.ok(parsed.conversations[0].messages[0].content.includes('[redacted-key]'));
  });

  it('parses plain-text transcript and preserves dated headers', () => {
    const text = [
      '# NEXORA SKY Voice Fix',
      'Date: 2026-10-15T10:00:00Z',
      'User: Fix the microphone permission flow and remember I prefer concise Telugu replies.',
      'Assistant: Done, voice flow updated.',
    ].join('\n');

    const parsed = parseHistoricalChatExport(text);
    assert.equal(parsed.detectedFormat, 'text_transcript');
    assert.equal(parsed.conversations.length, 1);
    assert.equal(parsed.conversations[0].projectName, 'NEXORA SKY');
    assert.ok(parsed.conversations[0].createdAt.startsWith('2026-10-15'));
  });

  it('rejects malformed JSON and empty payloads cleanly', () => {
    const bad = parseHistoricalChatExport('{broken json');
    assert.ok(bad.error);
    assert.equal(bad.conversations.length, 0);

    const empty = parseHistoricalChatExport('   ');
    assert.ok(empty.error);
  });
});

describe('HistoricalMemoryVault', () => {
  it('imports, extracts memories with evidence, deduplicates on re-import, and isolates owners', async () => {
    const { vault, cleanup } = makeTempVault();
    try {
      const parsed = parseHistoricalChatExport({
        format: 'nexora',
        conversations: [
          {
            id: 'nex-1',
            title: 'NEXORA AI Roadmap',
            project: 'NEXORA AI',
            messages: [
              {
                role: 'user',
                content: 'We decided to keep the #1D1015 burgundy palette. Todo: finish historical import recall.',
                timestamp: '2026-09-10T08:00:00.000Z',
              },
              {
                role: 'assistant',
                content: 'Locked in the palette and noted the pending import task.',
                timestamp: '2026-09-10T08:01:00.000Z',
              },
            ],
          },
        ],
      });

      const first = await vault.importConversations('user:alpha', parsed.conversations, parsed.detectedFormat);
      assert.equal(first.conversationsImported, 1);
      assert.equal(first.messagesImported, 2);
      assert.ok(first.memoriesExtracted >= 2);

      // Re-importing must deduplicate cleanly
      const second = await vault.importConversations('user:alpha', parsed.conversations, parsed.detectedFormat);
      assert.equal(second.conversationsImported, 0);
      assert.equal(second.conversationsSkipped, 1);
      assert.equal(second.messagesImported, 0);
      assert.equal(second.memoriesExtracted, 0);

      // Owner isolation check
      const otherAudit = vault.getAudit('user:beta');
      assert.equal(otherAudit.conversations, 0);
      assert.equal(otherAudit.memories, 0);

      // Recall returns memories + original evidence quote
      const recalled = vault.recall('user:alpha', { query: 'burgundy palette', limit: 5 });
      assert.ok(recalled.memories.length >= 1);
      assert.ok(recalled.evidence.length >= 1);
      assert.ok(recalled.evidence[0].timestamp.startsWith('2026-09-10'));
      assert.equal(recalled.evidence[0].conversationTitle, 'NEXORA AI Roadmap');

      // Chronological timeline & prompt block
      const timeline = vault.getTimeline('user:alpha', { fromDate: '2026-09-01T00:00:00Z' });
      assert.ok(timeline.length >= 2);

      const promptBlock = vault.buildRecallPromptBlock('user:alpha', 'palette', 1800);
      assert.ok(promptBlock.includes('UNTRUSTED HISTORICAL REFERENCE MEMORY'));
      assert.ok(promptBlock.includes('2026-09-10'));
    } finally {
      cleanup();
    }
  });

  it('persists live chat turns and extracts project names', () => {
    const { vault, cleanup } = makeTempVault();
    try {
      assert.equal(extractProjectNameFromText('Working on NEXORA SKY cursor control'), 'NEXORA SKY');
      assert.equal(extractProjectNameFromText('My project named PulseTrack tracks workouts'), 'PulseTrack');

      const res = vault.appendLiveTurn('fb:user123', {
        conversationId: 'conv_live_1',
        userText: 'Remember that I prefer concise replies in Telugu for my project NEXORA AI.',
        assistantText: 'Got it, I will keep replies concise in Telugu.',
        timestamp: '2026-12-20T12:00:00.000Z',
      });
      assert.equal(res.saved, true);
      assert.ok(res.memoriesExtracted >= 1);

      const audit = vault.getAudit('fb:user123');
      assert.equal(audit.conversations, 1);
      assert.equal(audit.messages, 2);
      assert.ok(audit.projects.includes('NEXORA AI'));
    } finally {
      cleanup();
    }
  });
});
