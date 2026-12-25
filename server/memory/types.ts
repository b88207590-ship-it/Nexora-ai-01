export type MemoryType = 'short_term' | 'long_term' | 'episodic' | 'working';

export type MemoryModality = 'text' | 'voice' | 'system';

export type ConversationModality = 'text' | 'voice' | 'mixed';

export interface UserMemoryRecord {
  id: string;
  user_id?: string;
  memory_type: MemoryType;
  category: string;
  memory_key: string | null;
  content: string;
  importance: number;
  confidence: number;
  source_modality: MemoryModality;
  source_provider: string | null;
  source_conversation_id: string | null;
  event_date: string | null;
  dedupe_hash?: string;
  metadata?: Record<string, unknown>;
  access_count?: number;
  last_accessed_at?: string | null;
  created_at: string;
  updated_at: string;
  similarity?: number;
  rank?: number;
  score?: number;
}

export interface MemoryCandidate {
  memoryType: MemoryType;
  category: string;
  memoryKey?: string | null;
  content: string;
  importance: number;
  confidence: number;
  sourceModality: MemoryModality;
  sourceProvider?: string | null;
  sourceConversationId?: string | null;
  eventDate?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ConversationHistoryRecord {
  id: string;
  user_id?: string;
  title: string;
  last_message_preview: string;
  message_count: number;
  source_modality: ConversationModality;
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessageRecord {
  id: string;
  conversation_id: string;
  user_id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  modality: 'text' | 'voice';
  provider: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
  rank?: number;
}

export interface ConversationSummaryRecord {
  id: string;
  conversation_id: string;
  user_id?: string;
  summary: string;
  key_facts: string[];
  decisions: string[];
  open_tasks: string[];
  period_start?: string | null;
  period_end?: string | null;
  created_at?: string;
  updated_at: string;
  rank?: number;
}

export interface WorkingMemoryBundle {
  query: string;
  searchMode: 'hybrid' | 'fts' | 'none';
  longTerm: UserMemoryRecord[];
  episodic: UserMemoryRecord[];
  shortTerm: UserMemoryRecord[];
  summaries: ConversationSummaryRecord[];
  historicalMessages: ConversationMessageRecord[];
  totalItems: number;
}

export interface MemorySearchParams {
  query?: string;
  memoryType?: MemoryType;
  category?: string;
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

export interface MemoryStatus {
  configured: boolean;
  supabaseUrl: string;
  hasPublishableKey: boolean;
  hasServiceRoleKey: boolean;
  embeddingsConfigured: boolean;
  embeddingModel: string;
  embeddingDimensions: number;
  mode: 'supabase_pgvector' | 'supabase_fts_only' | 'not_configured';
  tables: string[];
  message: string;
}

export interface VerifiedSupabaseUser {
  userId: string;
  email: string;
  token: string;
}

export interface QueryAnalysis {
  originalQuery: string;
  cleanQuery: string;
  keywords: string[];
  fromDate: string | null;
  toDate: string | null;
  memoryTypeHint: MemoryType | null;
  isMemoryRecallQuestion: boolean;
}
