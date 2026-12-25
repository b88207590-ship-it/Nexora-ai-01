import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMemoryQuery,
  buildFallbackSummary,
  buildWorkingMemoryPromptBlock,
  computeMemoryDedupeHash,
  decideMemoryUpsertAction,
  extractHeuristicMemories,
  rankMemoriesHybrid,
  scrubSensitiveMemoryText,
} from './memoryEngine.ts';
import type { UserMemoryRecord, WorkingMemoryBundle } from './types.ts';

function makeMemory(overrides: Partial<UserMemoryRecord>): UserMemoryRecord {
  const now = '2026-12-23T10:00:00.000Z';
  return {
    id: overrides.id || 'mem-1',
    memory_type: overrides.memory_type || 'long_term',
    category: overrides.category || 'general',
    memory_key: overrides.memory_key ?? null,
    content: overrides.content || 'Sample memory',
    importance: overrides.importance ?? 5,
    confidence: overrides.confidence ?? 0.85,
    source_modality: overrides.source_modality || 'text',
    source_provider: overrides.source_provider ?? null,
    source_conversation_id: overrides.source_conversation_id ?? null,
    event_date: overrides.event_date ?? null,
    created_at: overrides.created_at || now,
    updated_at: overrides.updated_at || now,
    similarity: overrides.similarity,
    rank: overrides.rank,
  };
}

describe('scrubSensitiveMemoryText', () => {
  it('redacts API keys, Supabase keys, Bearer tokens, JWTs, and passwords', () => {
    const raw =
      'Key is AIzaSyABCDEF1234567890abcd and sk-proj-1234567890abcdef and sb_secret_1234567890xyz ' +
      'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c ' +
      'password=SuperSecretValue123';
    const cleaned = scrubSensitiveMemoryText(raw);
    assert.ok(!cleaned.includes('AIzaSyABCDEF'));
    assert.ok(!cleaned.includes('sk-proj-123456'));
    assert.ok(!cleaned.includes('sb_secret_123456'));
    assert.ok(!cleaned.includes('SuperSecretValue123'));
    assert.ok(!cleaned.includes('eyJhbGciOi'));
    assert.ok(cleaned.includes('[redacted'));
  });
});

describe('computeMemoryDedupeHash & decideMemoryUpsertAction', () => {
  it('produces identical hash for same keyed slot regardless of content', () => {
    const h1 = computeMemoryDedupeHash('u1', 'profile', 'user_name', 'User name is Ravi');
    const h2 = computeMemoryDedupeHash('u1', 'profile', 'user_name', 'User name is Ravi Kumar');
    assert.equal(h1, h2);
  });

  it('produces different hash for different users', () => {
    const h1 = computeMemoryDedupeHash('u1', 'profile', 'user_name', 'User name is Ravi');
    const h2 = computeMemoryDedupeHash('u2', 'profile', 'user_name', 'User name is Ravi');
    assert.notEqual(h1, h2);
  });

  it('skips exact duplicate and updates matching memory_key slot', () => {
    const existing = [
      makeMemory({ id: 'm1', category: 'profile', memory_key: 'user_name', content: "User's name is Ravi.", importance: 9 }),
    ];

    const dup = decideMemoryUpsertAction(existing, {
      memoryType: 'long_term',
      category: 'profile',
      memoryKey: 'user_name',
      content: "User's name is Ravi.",
      importance: 9,
      confidence: 0.9,
      sourceModality: 'text',
    });
    assert.equal(dup.action, 'skip');

    const update = decideMemoryUpsertAction(existing, {
      memoryType: 'long_term',
      category: 'profile',
      memoryKey: 'user_name',
      content: "User's name is Ravi Kumar.",
      importance: 10,
      confidence: 0.95,
      sourceModality: 'voice',
    });
    assert.equal(update.action, 'update');
    if (update.action === 'update') {
      assert.equal(update.targetId, 'm1');
      assert.equal(update.mergedImportance, 10);
    }
  });
});

describe('extractHeuristicMemories', () => {
  it('extracts name, language preference, project decision, and unfinished task in English', () => {
    const items = extractHeuristicMemories(
      'My name is Kiran. I prefer concise replies in Telugu. We decided to use Supabase pgvector for memory. Remind me to deploy the migration later.',
      'Got it!',
      'text',
      { conversationId: 'conv-1', provider: 'gemini' },
    );
    assert.ok(items.some((i) => i.memoryKey === 'user_name' && i.content.includes('Kiran')));
    assert.ok(items.some((i) => i.category === 'preference' && i.memoryType === 'long_term'));
    assert.ok(items.some((i) => i.category === 'decision' && i.memoryType === 'episodic'));
    assert.ok(items.some((i) => i.category === 'task'));
  });

  it('extracts Telugu name, explicit remember trigger, and language preference', () => {
    const items = extractHeuristicMemories(
      'నా పేరు శ్రీనివాస్. నాకు తెలుగులో చెప్పు మరియు ఇది గుర్తుంచుకో.',
      'తప్పకుండా గుర్తుంచుకుంటాను.',
      'voice',
    );
    assert.ok(items.some((i) => i.memoryKey === 'user_name' && i.content.includes('శ్రీనివాస్')));
    assert.ok(items.some((i) => i.category === 'instruction'));
    assert.ok(items.some((i) => i.category === 'preference'));
  });

  it('scrubs secrets from extracted memories', () => {
    const items = extractHeuristicMemories(
      'Remember my project key is AIzaSyFAKEKEY1234567890987654321 and I am building NEXORA AI.',
      'Okay',
      'text',
    );
    assert.ok(items.length > 0);
    for (const item of items) {
      assert.ok(!item.content.includes('AIzaSyFAKEKEY'));
    }
  });
});

describe('analyzeMemoryQuery', () => {
  const fixedNow = new Date('2026-12-23T12:00:00.000Z');

  it('parses yesterday window in English and Telugu', () => {
    const en = analyzeMemoryQuery('What did we discuss yesterday about Supabase?', fixedNow);
    assert.ok(en.fromDate?.startsWith('2026-12-22T00:00:00'));
    assert.ok(en.toDate?.startsWith('2026-12-22T23:59:59'));
    assert.equal(en.memoryTypeHint, 'episodic');
    assert.equal(en.isMemoryRecallQuestion, true);
    assert.ok(en.keywords.includes('supabase'));

    const te = analyzeMemoryQuery('నిన్న మనం ఏం మాట్లాడాము?', fixedNow);
    assert.ok(te.fromDate?.startsWith('2026-12-22T00:00:00'));
    assert.equal(te.isMemoryRecallQuestion, true);
  });

  it('parses last week and explicit ISO date', () => {
    const week = analyzeMemoryQuery('Show tasks from last week', fixedNow);
    assert.ok(week.fromDate);
    assert.ok(Date.parse(week.fromDate!) < fixedNow.getTime() - 6 * 24 * 60 * 60 * 1000);

    const exact = analyzeMemoryQuery('What happened on 2026-12-10 regarding API?', fixedNow);
    assert.equal(exact.fromDate, '2026-12-10T00:00:00.000Z');
    assert.equal(exact.toDate, '2026-12-10T23:59:59.999Z');
  });
});

describe('rankMemoriesHybrid & buildWorkingMemoryPromptBlock', () => {
  it('boosts dual-matched memories and deduplicates by id', () => {
    const now = new Date('2026-12-23T12:00:00.000Z');
    const vecHits = [
      makeMemory({ id: 'a', content: 'Supabase memory schema uses pgvector', similarity: 0.88, importance: 8 }),
      makeMemory({ id: 'b', content: 'User likes dark rose UI', similarity: 0.65, importance: 6 }),
    ];
    const ftsHits = [
      makeMemory({ id: 'a', content: 'Supabase memory schema uses pgvector', rank: 0.9, importance: 8 }),
      makeMemory({ id: 'c', content: 'Deploy SQL migration first', rank: 0.5, importance: 7 }),
    ];
    const ranked = rankMemoriesHybrid(vecHits, ftsHits, now, 5);
    assert.equal(ranked.length, 3);
    assert.equal(ranked[0].id, 'a');
  });

  it('builds bounded Working Memory prompt uniting all memory layers', () => {
    const bundle: WorkingMemoryBundle = {
      query: 'supabase',
      searchMode: 'hybrid',
      longTerm: [makeMemory({ id: '1', category: 'profile', content: "User's name is Kiran." })],
      episodic: [makeMemory({ id: '2', memory_type: 'episodic', content: 'Decided to reuse Supabase project.', event_date: '2026-12-22T00:00:00.000Z' })],
      shortTerm: [makeMemory({ id: '3', memory_type: 'short_term', source_modality: 'voice', content: 'Asked about morning workout routine.' })],
      summaries: [
        {
          id: 's1',
          conversation_id: 'c1',
          summary: 'Configured Supabase memory tables.',
          key_facts: ['Uses pgvector'],
          decisions: ['Reuse existing Supabase'],
          open_tasks: ['Run SQL migration'],
          updated_at: '2026-12-22T15:00:00.000Z',
        },
      ],
      historicalMessages: [
        {
          id: 'msg1',
          conversation_id: 'c1',
          role: 'user',
          content: 'Please remember my name is Kiran',
          modality: 'voice',
          provider: 'gemini',
          created_at: '2026-12-22T14:00:00.000Z',
        },
      ],
      totalItems: 5,
    };

    const block = buildWorkingMemoryPromptBlock(bundle, 2000);
    assert.ok(block.includes('PERMANENT USER MEMORY'));
    assert.ok(block.includes('Kiran'));
    assert.ok(block.includes('[voice]'));
    assert.ok(block.includes('Run SQL migration'));
    assert.ok(block.length <= 2000);
  });

  it('returns empty string when memory bundle has no items', () => {
    const empty: WorkingMemoryBundle = {
      query: 'hi',
      searchMode: 'none',
      longTerm: [],
      episodic: [],
      shortTerm: [],
      summaries: [],
      historicalMessages: [],
      totalItems: 0,
    };
    assert.equal(buildWorkingMemoryPromptBlock(empty), '');
  });

  it('creates fallback conversation summary with decisions and open tasks', () => {
    const result = buildFallbackSummary([
      { role: 'user', content: 'My project is NEXORA AI and we decided to use Supabase.' },
      { role: 'assistant', content: 'Sounds great!' },
      { role: 'user', content: 'Todo: still need to run the SQL migration.' },
    ]);
    assert.ok(result.summary.includes('NEXORA AI'));
    assert.equal(result.decisions.length, 1);
    assert.equal(result.openTasks.length, 1);
  });
});
