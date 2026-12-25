import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateConversationTitle,
  filterConversations,
  sortConversationsRecentFirst,
  sanitizeTitle,
  validateMcpUrl,
  selectConversationMessages,
  formatRelativeTime,
  createSafeId,
} from './chatUtils';
import type { ChatMessage, Conversation } from '../types';

test('generateConversationTitle produces concise, capitalized titles', () => {
  assert.equal(generateConversationTitle('plan a quiet weekend in kyoto'), 'Plan a quiet weekend in kyoto');
  assert.equal(generateConversationTitle('   '), 'New conversation');
  assert.equal(
    generateConversationTitle('Explain quantum entanglement. Include a brief analogy for beginners.'),
    'Explain quantum entanglement',
  );
  const longTitle = generateConversationTitle(
    'Design an exceptionally minimal personal finance workflow that tracks monthly subscriptions without cluttering the screen',
  );
  assert.ok(longTitle.endsWith('…'));
  assert.ok(longTitle.length <= 53);
});

test('sanitizeTitle trims whitespace and enforces length limit', () => {
  assert.equal(sanitizeTitle('   My   chat   '), 'My chat');
  assert.equal(sanitizeTitle(''), '');
  assert.equal(sanitizeTitle('a'.repeat(180)).length, 120);
});

test('sortConversationsRecentFirst orders descending by updatedAt', () => {
  const items: Conversation[] = [
    { id: 'c1', ownerId: 'u', title: 'Old', lastMessagePreview: '', messageCount: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'c2', ownerId: 'u', title: 'Newest', lastMessagePreview: '', messageCount: 2, createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-03T12:00:00Z' },
    { id: 'c3', ownerId: 'u', title: 'Middle', lastMessagePreview: '', messageCount: 1, createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T09:00:00Z' },
  ];
  assert.deepEqual(sortConversationsRecentFirst(items).map((c) => c.id), ['c2', 'c3', 'c1']);
});

test('filterConversations searches title, preview, and message text', () => {
  const convs: Conversation[] = [
    { id: 'c1', ownerId: 'u', title: 'Architecture Notes', lastMessagePreview: 'Glass layout draft', messageCount: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'c2', ownerId: 'u', title: 'Dinner Ideas', lastMessagePreview: 'Saffron risotto', messageCount: 1, createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' },
  ];
  const msgs: Record<string, ChatMessage[]> = {
    c1: [{ id: 'm1', conversationId: 'c1', role: 'user', content: 'Use burgundy palette tokens', createdAt: '2026-01-01T00:00:00Z' }],
    c2: [{ id: 'm2', conversationId: 'c2', role: 'user', content: 'Recipe for two', createdAt: '2026-01-02T00:00:00Z' }],
  };
  assert.deepEqual(filterConversations(convs, 'burgundy', msgs).map((c) => c.id), ['c1']);
  assert.deepEqual(filterConversations(convs, 'saffron', msgs).map((c) => c.id), ['c2']);
  assert.deepEqual(filterConversations(convs, '   ', msgs).map((c) => c.id), ['c2', 'c1']);
});

test('selectConversationMessages strictly isolates conversations', () => {
  const map: Record<string, ChatMessage[]> = {
    a: [
      { id: 'm1', conversationId: 'a', role: 'user', content: 'Hello A', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm2', conversationId: 'b', role: 'user', content: 'Leaked B', createdAt: '2026-01-01T00:00:01Z' },
    ],
  };
  const selected = selectConversationMessages(map, 'a');
  assert.equal(selected.length, 1);
  assert.equal(selected[0].content, 'Hello A');
  assert.deepEqual(selectConversationMessages(map, null), []);
});

test('validateMcpUrl enforces http/https only', () => {
  assert.equal(validateMcpUrl('https://mcp.example.com/sse').valid, true);
  assert.equal(validateMcpUrl('javascript:alert(1)').valid, false);
  assert.equal(validateMcpUrl('ftp://example.com').valid, false);
  assert.equal(validateMcpUrl('').valid, false);
});

test('formatRelativeTime returns readable labels', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  assert.equal(formatRelativeTime('2026-12-22T11:59:45Z', now), 'Just now');
  assert.equal(formatRelativeTime('2026-12-22T11:45:00Z', now), '15m ago');
  assert.equal(formatRelativeTime('2026-12-22T09:00:00Z', now), '3h ago');
  assert.equal(formatRelativeTime('2026-12-21T10:00:00Z', now), 'Yesterday');
});

test('createSafeId matches strict Firestore ID regex', () => {
  const id = createSafeId('conv');
  assert.match(id, /^[a-zA-Z0-9_-]+$/);
  assert.ok(id.length <= 128);
});
