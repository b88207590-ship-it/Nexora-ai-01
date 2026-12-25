import type { ChatMessage, Conversation } from '../types';

export const MAX_TITLE_LENGTH = 120;
export const MAX_PREVIEW_LENGTH = 240;

/**
 * Generates a clean, readable conversation title from the user's first message.
 */
export function generateConversationTitle(firstMessage: string): string {
  const cleaned = firstMessage
    .replace(/\s+/g, ' ')
    .replace(/^[#>*\-\s"`']+/, '')
    .replace(/[`"']+$/, '')
    .trim();

  if (!cleaned) {
    return 'New conversation';
  }

  // Prefer the first sentence or clause when it is concise
  const sentenceBreak = cleaned.search(/[.!?\n]/);
  const candidate =
    sentenceBreak > 12 && sentenceBreak <= 56
      ? cleaned.slice(0, sentenceBreak).trim()
      : cleaned;

  if (candidate.length <= 52) {
    return capitalizeFirst(candidate);
  }

  const sliced = candidate.slice(0, 52);
  const lastSpace = sliced.lastIndexOf(' ');
  const trimmed = lastSpace > 24 ? sliced.slice(0, lastSpace) : sliced;
  return `${capitalizeFirst(trimmed.replace(/[,;:.\-]+$/, ''))}…`;
}

function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Produces a bounded single-line preview for chat history rows.
 */
export function createMessagePreview(content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_PREVIEW_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_PREVIEW_LENGTH - 1).trimEnd()}…`;
}

/**
 * Sanitizes manual conversation title edits to stay within blueprint boundaries.
 */
export function sanitizeTitle(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, MAX_TITLE_LENGTH);
}

/**
 * Sorts conversations with the most recently updated first.
 */
export function sortConversationsRecentFirst(conversations: Conversation[]): Conversation[] {
  return [...conversations].sort((a, b) => {
    const timeA = Date.parse(a.updatedAt) || 0;
    const timeB = Date.parse(b.updatedAt) || 0;
    if (timeB !== timeA) return timeB - timeA;
    return b.id.localeCompare(a.id);
  });
}

/**
 * Filters conversations by matching title, preview, or isolated message bodies.
 */
export function filterConversations(
  conversations: Conversation[],
  query: string,
  messagesByConversation?: Record<string, ChatMessage[]>,
): Conversation[] {
  const sorted = sortConversationsRecentFirst(conversations);
  const needle = query.trim().toLowerCase();
  if (!needle) return sorted;

  return sorted.filter((conv) => {
    if (conv.title.toLowerCase().includes(needle)) return true;
    if (conv.lastMessagePreview.toLowerCase().includes(needle)) return true;
    const msgs = messagesByConversation?.[conv.id];
    if (msgs && msgs.some((m) => m.content.toLowerCase().includes(needle))) return true;
    return false;
  });
}

/**
 * Formats an ISO timestamp into a quiet human-readable relative label.
 */
export function formatRelativeTime(isoString: string, nowMs: number = Date.now()): string {
  const targetMs = Date.parse(isoString);
  if (!Number.isFinite(targetMs)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - targetMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  const d = new Date(targetMs);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Validates an MCP server URL to ensure safe http/https formatting.
 */
export function validateMcpUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Enter a server URL.' };
  }
  if (trimmed.length > 512) {
    return { valid: false, normalized: '', error: 'URL must be 512 characters or fewer.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'Enter a valid URL starting with https:// or http://.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, normalized: '', error: 'Only http:// and https:// endpoints are supported.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

/**
 * Strictly isolates messages belonging to a specific conversation ID.
 */
export function selectConversationMessages(
  messagesByConversation: Record<string, ChatMessage[]>,
  conversationId: string | null,
): ChatMessage[] {
  if (!conversationId) return [];
  const bucket = messagesByConversation[conversationId];
  if (!Array.isArray(bucket)) return [];
  return bucket.filter((m) => m.conversationId === conversationId);
}

/**
 * Generates a Firestore-safe document ID matching ^[a-zA-Z0-9_\-]+$.
 */
export function createSafeId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${randomPart}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}
