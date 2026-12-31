export type MemoryType = 'short_term' | 'long_term' | 'episodic' | 'working';

export interface MemoryItem {
  id: string;
  memory_type: MemoryType;
  category: string;
  memory_key: string | null;
  content: string;
  importance: number;
  confidence: number;
  source_modality: 'text' | 'voice' | 'system';
  source_provider: string | null;
  source_conversation_id: string | null;
  event_date: string | null;
  created_at: string;
  updated_at: string;
  similarity?: number;
  score?: number;
}

export interface MemoryStatusResponse {
  ready?: boolean;
  configured?: boolean;
  mode?: 'supabase_pgvector' | 'supabase_fts_only' | 'not_configured';
}

export interface MemoryConversationSummary {
  id: string;
  conversation_id: string;
  summary: string;
  key_facts: string[];
  decisions: string[];
  open_tasks: string[];
  updated_at: string;
}

export interface PaginatedConversationRow {
  id: string;
  title: string;
  last_message_preview: string;
  message_count: number;
  source_modality: 'text' | 'voice' | 'mixed';
  created_at: string;
  updated_at: string;
}

export interface PaginatedMessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  modality: 'text' | 'voice';
  provider: string | null;
  created_at: string;
}

function authHeaders(accessToken: string): Record<string, string> {
  const token = accessToken.trim();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

export async function getMemoryStatus(): Promise<MemoryStatusResponse> {
  const res = await fetch('/api/memory/status');
  if (!res.ok) {
    throw new Error('Could not check memory backend status.');
  }
  return (await res.json()) as MemoryStatusResponse;
}

export async function listUserMemories(
  accessToken: string,
  opts: {
    type?: MemoryType;
    category?: string;
    fromDate?: string;
    toDate?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<{ items: MemoryItem[]; limit: number; offset: number }> {
  const params = new URLSearchParams();
  if (opts.type) params.set('type', opts.type);
  if (opts.category) params.set('category', opts.category);
  if (opts.fromDate) params.set('from', opts.fromDate);
  if (opts.toDate) params.set('to', opts.toDate);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));

  const res = await fetch(`/api/memory?${params.toString()}`, {
    headers: authHeaders(accessToken),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not load memories.');
  }
  return (await res.json()) as { items: MemoryItem[]; limit: number; offset: number };
}

export async function saveUserMemory(
  accessToken: string,
  payload: {
    content: string;
    memoryType?: MemoryType;
    category?: string;
    memoryKey?: string | null;
    importance?: number;
    eventDate?: string | null;
    sourceModality?: 'text' | 'voice';
    sourceConversationId?: string | null;
  },
): Promise<{ action: 'inserted' | 'updated' | 'skipped'; item: MemoryItem | null }> {
  const res = await fetch('/api/memory', {
    method: 'POST',
    headers: authHeaders(accessToken),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not save memory.');
  }
  return (await res.json()) as { action: 'inserted' | 'updated' | 'skipped'; item: MemoryItem | null };
}

export async function searchUserMemories(
  accessToken: string,
  payload: {
    query: string;
    memoryType?: MemoryType;
    fromDate?: string;
    toDate?: string;
    limit?: number;
  },
): Promise<{ items: MemoryItem[]; searchMode: 'hybrid' | 'fts' | 'none' }> {
  const res = await fetch('/api/memory/search', {
    method: 'POST',
    headers: authHeaders(accessToken),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not search memories.');
  }
  return (await res.json()) as { items: MemoryItem[]; searchMode: 'hybrid' | 'fts' | 'none' };
}

export async function updateUserMemory(
  accessToken: string,
  id: string,
  patch: {
    content?: string;
    memoryType?: MemoryType;
    category?: string;
    importance?: number;
  },
): Promise<{ item: MemoryItem }> {
  const res = await fetch(`/api/memory/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders(accessToken),
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not update memory.');
  }
  return (await res.json()) as { item: MemoryItem };
}

export async function deleteUserMemory(
  accessToken: string,
  id: string,
): Promise<{ deleted: boolean }> {
  const res = await fetch(`/api/memory/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(accessToken),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not delete memory.');
  }
  return (await res.json()) as { deleted: boolean };
}

export async function listMemoryConversations(
  accessToken: string,
  limit = 25,
  offset = 0,
): Promise<{ items: PaginatedConversationRow[]; limit: number; offset: number }> {
  const res = await fetch(`/api/memory/conversations?limit=${limit}&offset=${offset}`, {
    headers: authHeaders(accessToken),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not load conversations.');
  }
  return (await res.json()) as { items: PaginatedConversationRow[]; limit: number; offset: number };
}

export async function renameMemoryConversation(
  accessToken: string,
  conversationId: string,
  title: string,
): Promise<void> {
  const res = await fetch(`/api/memory/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    headers: authHeaders(accessToken),
    body: JSON.stringify({ title }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not rename conversation.');
  }
}

export async function deleteMemoryConversation(
  accessToken: string,
  conversationId: string,
): Promise<void> {
  const res = await fetch(`/api/memory/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    headers: authHeaders(accessToken),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not delete conversation.');
  }
}

export async function listMemoryConversationMessages(
  accessToken: string,
  conversationId: string,
  limit = 50,
  offset = 0,
): Promise<{ items: PaginatedMessageRow[]; limit: number; offset: number }> {
  const res = await fetch(
    `/api/memory/conversations/${encodeURIComponent(conversationId)}/messages?limit=${limit}&offset=${offset}`,
    { headers: authHeaders(accessToken) },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not load conversation messages.');
  }
  return (await res.json()) as { items: PaginatedMessageRow[]; limit: number; offset: number };
}

export async function saveMemoryConversationMessage(
  accessToken: string,
  conversationId: string,
  payload: {
    id?: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    title?: string;
    lastMessagePreview?: string;
    modality?: 'text' | 'voice';
  },
): Promise<{ ok: boolean; id: string | null }> {
  const res = await fetch(
    `/api/memory/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      headers: authHeaders(accessToken),
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not save conversation message.');
  }
  return (await res.json()) as { ok: boolean; id: string | null };
}

export async function createConversationSummary(
  accessToken: string,
  conversationId: string,
): Promise<{ summary: MemoryConversationSummary }> {
  const res = await fetch(
    `/api/memory/conversations/${encodeURIComponent(conversationId)}/summary`,
    {
      method: 'POST',
      headers: authHeaders(accessToken),
    },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Could not generate conversation summary.');
  }
  return (await res.json()) as { summary: MemoryConversationSummary };
}
