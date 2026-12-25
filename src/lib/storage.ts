import {
  DEFAULT_PREFERENCES,
  type ChatMessage,
  type Conversation,
  type McpServerConfig,
  type UserPreferences,
} from '../types';

const CONVERSATIONS_KEY = 'nexora_guest_conversations_v1';
const MESSAGES_PREFIX = 'nexora_guest_messages_v1_';
const PREFERENCES_KEY = 'nexora_guest_preferences_v1';
const MCP_KEY = 'nexora_guest_mcp_v1';

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function loadGuestConversations(): Conversation[] {
  const items = safeReadJson<Conversation[]>(CONVERSATIONS_KEY, []);
  return Array.isArray(items) ? items : [];
}

export function saveGuestConversations(conversations: Conversation[]): void {
  safeWriteJson(CONVERSATIONS_KEY, conversations);
}

export function loadGuestMessages(conversationId: string): ChatMessage[] {
  const items = safeReadJson<ChatMessage[]>(`${MESSAGES_PREFIX}${conversationId}`, []);
  if (!Array.isArray(items)) return [];
  return items.filter((m) => m.conversationId === conversationId);
}

export function saveGuestMessages(conversationId: string, messages: ChatMessage[]): void {
  const isolated = messages
    .filter((m) => m.conversationId === conversationId)
    .map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      role: m.role,
      content: m.content,
      createdAt: m.createdAt,
      // Omit large base64 attachment payloads from localStorage to stay under browser quota
      attachments: m.attachments?.map((a) => ({
        id: a.id,
        name: a.name,
        mimeType: a.mimeType,
        size: a.size,
        data: '',
      })),
    }));
  safeWriteJson(`${MESSAGES_PREFIX}${conversationId}`, isolated);
}

export function deleteGuestMessages(conversationId: string): void {
  try {
    window.localStorage.removeItem(`${MESSAGES_PREFIX}${conversationId}`);
  } catch {
    // Ignore
  }
}

export function loadGuestPreferences(): UserPreferences {
  const stored = safeReadJson<Partial<UserPreferences>>(PREFERENCES_KEY, {});
  return {
    displayName: typeof stored.displayName === 'string' && stored.displayName.trim()
      ? stored.displayName.slice(0, 120)
      : DEFAULT_PREFERENCES.displayName,
    responseStyle:
      stored.responseStyle === 'concise' || stored.responseStyle === 'detailed'
        ? stored.responseStyle
        : 'balanced',
    customInstructions:
      typeof stored.customInstructions === 'string'
        ? stored.customInstructions.slice(0, 1000)
        : '',
    voiceName: stored.voiceName || DEFAULT_PREFERENCES.voiceName,
  };
}

export function saveGuestPreferences(prefs: UserPreferences): void {
  safeWriteJson(PREFERENCES_KEY, prefs);
}

export function loadGuestMcpServers(): McpServerConfig[] {
  const list = safeReadJson<McpServerConfig[]>(MCP_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function saveGuestMcpServers(servers: McpServerConfig[]): void {
  safeWriteJson(MCP_KEY, servers);
}

export function clearAllGuestData(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('nexora_guest_')) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore
  }
}
