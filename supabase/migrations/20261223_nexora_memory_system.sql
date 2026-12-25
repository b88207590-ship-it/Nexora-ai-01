-- ============================================================================
-- NEXORA AI — Permanent Memory System (PostgreSQL + pgvector + RLS)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe to run multiple times (idempotent). Does NOT drop existing data.
-- ============================================================================

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- 2. Shared updated_at trigger helper
CREATE OR REPLACE FUNCTION public.nexora_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- TABLE 1: user_memories
-- Stores Short-Term, Long-Term, Episodic & Working memory facts per user.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_type text NOT NULL CHECK (memory_type IN ('short_term', 'long_term', 'episodic', 'working')),
  category text NOT NULL DEFAULT 'general',
  memory_key text,
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  importance smallint NOT NULL DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  confidence real NOT NULL DEFAULT 0.85 CHECK (confidence >= 0 AND confidence <= 1),
  source_modality text NOT NULL DEFAULT 'text' CHECK (source_modality IN ('text', 'voice', 'system')),
  source_provider text,
  source_conversation_id text,
  event_date timestamptz,
  dedupe_hash text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  access_count integer NOT NULL DEFAULT 0,
  last_accessed_at timestamptz,
  search_tsv tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', coalesce(category, '') || ' ' || coalesce(memory_key, '') || ' ' || coalesce(content, ''))
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_memories_user_dedupe
  ON public.user_memories (user_id, dedupe_hash);
CREATE INDEX IF NOT EXISTS idx_user_memories_user_type_imp
  ON public.user_memories (user_id, memory_type, importance DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_memories_user_event_date
  ON public.user_memories (user_id, event_date DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_user_memories_user_updated
  ON public.user_memories (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_memories_user_key
  ON public.user_memories (user_id, memory_key) WHERE memory_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_user_memories_fts
  ON public.user_memories USING GIN (search_tsv);

DROP TRIGGER IF EXISTS trg_user_memories_updated_at ON public.user_memories;
CREATE TRIGGER trg_user_memories_updated_at
  BEFORE UPDATE ON public.user_memories
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- ============================================================================
-- TABLE 2: conversation_history
-- Paginated conversation index per authenticated user.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.conversation_history (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New conversation',
  last_message_preview text NOT NULL DEFAULT '',
  message_count integer NOT NULL DEFAULT 0,
  source_modality text NOT NULL DEFAULT 'text' CHECK (source_modality IN ('text', 'voice', 'mixed')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conversation_history_user_updated
  ON public.conversation_history (user_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_conversation_history_updated_at ON public.conversation_history;
CREATE TRIGGER trg_conversation_history_updated_at
  BEFORE UPDATE ON public.conversation_history
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- ============================================================================
-- TABLE 3: conversation_messages
-- Full text & voice conversation turns shared across all AI providers.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.conversation_messages (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES public.conversation_history(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL CHECK (char_length(content) <= 32000),
  modality text NOT NULL DEFAULT 'text' CHECK (modality IN ('text', 'voice')),
  provider text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  search_tsv tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', coalesce(content, ''))
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_conv_created
  ON public.conversation_messages (user_id, conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_conversation_messages_user_created
  ON public.conversation_messages (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversation_messages_fts
  ON public.conversation_messages USING GIN (search_tsv);

-- ============================================================================
-- TABLE 4: conversation_summaries
-- Episodic summaries capturing key facts, decisions, dates, and open tasks.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.conversation_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id text NOT NULL REFERENCES public.conversation_history(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 8000),
  key_facts jsonb NOT NULL DEFAULT '[]'::jsonb,
  decisions jsonb NOT NULL DEFAULT '[]'::jsonb,
  open_tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  period_start timestamptz,
  period_end timestamptz,
  search_tsv tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', coalesce(summary, ''))
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_summaries_user_conv
  ON public.conversation_summaries (user_id, conversation_id);
CREATE INDEX IF NOT EXISTS idx_conversation_summaries_user_updated
  ON public.conversation_summaries (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversation_summaries_fts
  ON public.conversation_summaries USING GIN (search_tsv);

DROP TRIGGER IF EXISTS trg_conversation_summaries_updated_at ON public.conversation_summaries;
CREATE TRIGGER trg_conversation_summaries_updated_at
  BEFORE UPDATE ON public.conversation_summaries
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- ============================================================================
-- TABLE 5: memory_embeddings
-- 768-dim pgvector embeddings for semantic similarity memory search.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.memory_embeddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  memory_id uuid REFERENCES public.user_memories(id) ON DELETE CASCADE,
  message_id text REFERENCES public.conversation_messages(id) ON DELETE CASCADE,
  summary_id uuid REFERENCES public.conversation_summaries(id) ON DELETE CASCADE,
  content_preview text NOT NULL DEFAULT '',
  embedding_model text NOT NULL DEFAULT 'gemini-embedding-2',
  embedding vector(768) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memory_embeddings_one_target CHECK (
    (memory_id IS NOT NULL)::int + (message_id IS NOT NULL)::int + (summary_id IS NOT NULL)::int = 1
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_embeddings_memory_id
  ON public.memory_embeddings (memory_id) WHERE memory_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_embeddings_message_id
  ON public.memory_embeddings (message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_embeddings_summary_id
  ON public.memory_embeddings (summary_id) WHERE summary_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_memory_embeddings_user_id
  ON public.memory_embeddings (user_id);
CREATE INDEX IF NOT EXISTS idx_memory_embeddings_hnsw
  ON public.memory_embeddings USING hnsw (embedding vector_cosine_ops);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS) — Users can ONLY access their own data
-- ============================================================================
ALTER TABLE public.user_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memory_embeddings ENABLE ROW LEVEL SECURITY;

-- user_memories policies
DROP POLICY IF EXISTS "Users read own memories" ON public.user_memories;
DROP POLICY IF EXISTS "Users insert own memories" ON public.user_memories;
DROP POLICY IF EXISTS "Users update own memories" ON public.user_memories;
DROP POLICY IF EXISTS "Users delete own memories" ON public.user_memories;
CREATE POLICY "Users read own memories" ON public.user_memories
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own memories" ON public.user_memories
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own memories" ON public.user_memories
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own memories" ON public.user_memories
  FOR DELETE USING (auth.uid() = user_id);

-- conversation_history policies
DROP POLICY IF EXISTS "Users read own conversations" ON public.conversation_history;
DROP POLICY IF EXISTS "Users insert own conversations" ON public.conversation_history;
DROP POLICY IF EXISTS "Users update own conversations" ON public.conversation_history;
DROP POLICY IF EXISTS "Users delete own conversations" ON public.conversation_history;
CREATE POLICY "Users read own conversations" ON public.conversation_history
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own conversations" ON public.conversation_history
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own conversations" ON public.conversation_history
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own conversations" ON public.conversation_history
  FOR DELETE USING (auth.uid() = user_id);

-- conversation_messages policies
DROP POLICY IF EXISTS "Users read own messages" ON public.conversation_messages;
DROP POLICY IF EXISTS "Users insert own messages" ON public.conversation_messages;
DROP POLICY IF EXISTS "Users update own messages" ON public.conversation_messages;
DROP POLICY IF EXISTS "Users delete own messages" ON public.conversation_messages;
CREATE POLICY "Users read own messages" ON public.conversation_messages
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own messages" ON public.conversation_messages
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own messages" ON public.conversation_messages
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own messages" ON public.conversation_messages
  FOR DELETE USING (auth.uid() = user_id);

-- conversation_summaries policies
DROP POLICY IF EXISTS "Users read own summaries" ON public.conversation_summaries;
DROP POLICY IF EXISTS "Users insert own summaries" ON public.conversation_summaries;
DROP POLICY IF EXISTS "Users update own summaries" ON public.conversation_summaries;
DROP POLICY IF EXISTS "Users delete own summaries" ON public.conversation_summaries;
CREATE POLICY "Users read own summaries" ON public.conversation_summaries
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own summaries" ON public.conversation_summaries
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own summaries" ON public.conversation_summaries
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own summaries" ON public.conversation_summaries
  FOR DELETE USING (auth.uid() = user_id);

-- memory_embeddings policies
DROP POLICY IF EXISTS "Users read own embeddings" ON public.memory_embeddings;
DROP POLICY IF EXISTS "Users insert own embeddings" ON public.memory_embeddings;
DROP POLICY IF EXISTS "Users update own embeddings" ON public.memory_embeddings;
DROP POLICY IF EXISTS "Users delete own embeddings" ON public.memory_embeddings;
CREATE POLICY "Users read own embeddings" ON public.memory_embeddings
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own embeddings" ON public.memory_embeddings
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own embeddings" ON public.memory_embeddings
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own embeddings" ON public.memory_embeddings
  FOR DELETE USING (auth.uid() = user_id);

-- ============================================================================
-- SQL SEARCH FUNCTIONS (SECURITY INVOKER — RLS always enforced!)
-- ============================================================================

-- 1. Semantic vector similarity search over user_memories
CREATE OR REPLACE FUNCTION public.match_user_memories(
  query_embedding vector(768),
  match_count integer DEFAULT 8,
  min_similarity double precision DEFAULT 0.35,
  filter_type text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  memory_type text,
  category text,
  memory_key text,
  content text,
  importance smallint,
  confidence real,
  source_modality text,
  source_provider text,
  source_conversation_id text,
  event_date timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  similarity double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    m.id,
    m.memory_type,
    m.category,
    m.memory_key,
    m.content,
    m.importance,
    m.confidence,
    m.source_modality,
    m.source_provider,
    m.source_conversation_id,
    m.event_date,
    m.created_at,
    m.updated_at,
    1 - (e.embedding <=> query_embedding) AS similarity
  FROM public.memory_embeddings e
  JOIN public.user_memories m ON m.id = e.memory_id
  WHERE e.memory_id IS NOT NULL
    AND m.user_id = auth.uid()
    AND (filter_type IS NULL OR m.memory_type = filter_type)
    AND (1 - (e.embedding <=> query_embedding)) >= min_similarity
  ORDER BY e.embedding <=> query_embedding ASC
  LIMIT LEAST(GREATEST(match_count, 1), 30);
$$;

-- 2. Full-text + date-filtered keyword fallback search over user_memories
CREATE OR REPLACE FUNCTION public.search_user_memories_fts(
  search_query text,
  match_count integer DEFAULT 10,
  filter_type text DEFAULT NULL,
  from_date timestamptz DEFAULT NULL,
  to_date timestamptz DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  memory_type text,
  category text,
  memory_key text,
  content text,
  importance smallint,
  confidence real,
  source_modality text,
  source_provider text,
  source_conversation_id text,
  event_date timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  rank double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    m.id,
    m.memory_type,
    m.category,
    m.memory_key,
    m.content,
    m.importance,
    m.confidence,
    m.source_modality,
    m.source_provider,
    m.source_conversation_id,
    m.event_date,
    m.created_at,
    m.updated_at,
    CASE
      WHEN nullif(trim(coalesce(search_query, '')), '') IS NULL THEN (m.importance::double precision / 10.0)
      ELSE ts_rank_cd(m.search_tsv, websearch_to_tsquery('simple', search_query))::double precision
    END AS rank
  FROM public.user_memories m
  WHERE m.user_id = auth.uid()
    AND (filter_type IS NULL OR m.memory_type = filter_type)
    AND (from_date IS NULL OR coalesce(m.event_date, m.updated_at) >= from_date)
    AND (to_date IS NULL OR coalesce(m.event_date, m.updated_at) <= to_date)
    AND (
      nullif(trim(coalesce(search_query, '')), '') IS NULL
      OR m.search_tsv @@ websearch_to_tsquery('simple', search_query)
      OR m.content ILIKE '%' || left(trim(search_query), 60) || '%'
    )
  ORDER BY rank DESC, m.importance DESC, m.updated_at DESC
  LIMIT LEAST(GREATEST(match_count, 1), 40);
$$;

-- 3. Historical conversation messages search (cross-conversation, date-filterable)
CREATE OR REPLACE FUNCTION public.search_conversation_messages_fts(
  search_query text,
  match_count integer DEFAULT 8,
  from_date timestamptz DEFAULT NULL,
  to_date timestamptz DEFAULT NULL
)
RETURNS TABLE (
  id text,
  conversation_id text,
  role text,
  content text,
  modality text,
  provider text,
  created_at timestamptz,
  rank double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    cm.id,
    cm.conversation_id,
    cm.role,
    cm.content,
    cm.modality,
    cm.provider,
    cm.created_at,
    CASE
      WHEN nullif(trim(coalesce(search_query, '')), '') IS NULL THEN 0.1::double precision
      ELSE ts_rank_cd(cm.search_tsv, websearch_to_tsquery('simple', search_query))::double precision
    END AS rank
  FROM public.conversation_messages cm
  WHERE cm.user_id = auth.uid()
    AND (from_date IS NULL OR cm.created_at >= from_date)
    AND (to_date IS NULL OR cm.created_at <= to_date)
    AND (
      nullif(trim(coalesce(search_query, '')), '') IS NULL
      OR cm.search_tsv @@ websearch_to_tsquery('simple', search_query)
      OR cm.content ILIKE '%' || left(trim(search_query), 60) || '%'
    )
  ORDER BY rank DESC, cm.created_at DESC
  LIMIT LEAST(GREATEST(match_count, 1), 30);
$$;

-- 4. Conversation summaries search
CREATE OR REPLACE FUNCTION public.search_conversation_summaries_fts(
  search_query text,
  match_count integer DEFAULT 5,
  from_date timestamptz DEFAULT NULL,
  to_date timestamptz DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  conversation_id text,
  summary text,
  key_facts jsonb,
  decisions jsonb,
  open_tasks jsonb,
  updated_at timestamptz,
  rank double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    cs.id,
    cs.conversation_id,
    cs.summary,
    cs.key_facts,
    cs.decisions,
    cs.open_tasks,
    cs.updated_at,
    CASE
      WHEN nullif(trim(coalesce(search_query, '')), '') IS NULL THEN 0.1::double precision
      ELSE ts_rank_cd(cs.search_tsv, websearch_to_tsquery('simple', search_query))::double precision
    END AS rank
  FROM public.conversation_summaries cs
  WHERE cs.user_id = auth.uid()
    AND (from_date IS NULL OR cs.updated_at >= from_date)
    AND (to_date IS NULL OR cs.updated_at <= to_date)
    AND (
      nullif(trim(coalesce(search_query, '')), '') IS NULL
      OR cs.search_tsv @@ websearch_to_tsquery('simple', search_query)
      OR cs.summary ILIKE '%' || left(trim(search_query), 60) || '%'
    )
  ORDER BY rank DESC, cs.updated_at DESC
  LIMIT LEAST(GREATEST(match_count, 1), 20);
$$;

-- Grant execution to authenticated users only (anon cannot query private memories)
GRANT EXECUTE ON FUNCTION public.match_user_memories TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_user_memories_fts TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_conversation_messages_fts TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_conversation_summaries_fts TO authenticated;
