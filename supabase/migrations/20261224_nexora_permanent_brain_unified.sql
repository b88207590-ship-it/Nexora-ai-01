-- ============================================================================
-- NEXORA AI — Unified Permanent Brain, Self-Learning Skills & Admin Schema
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe & idempotent: NEVER drops, truncates, or replaces existing tables/data.
-- Reuses existing: user_memories, nexora_memory, conversation_history,
--   conversation_messages, conversation_summaries, memory_embeddings,
--   image_generations, generated_images, image_provider_settings,
--   image_provider_usage, and Storage bucket nexora-generated-images.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE OR REPLACE FUNCTION public.nexora_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 1. User Profiles (linked strictly to auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  display_name text NOT NULL DEFAULT '',
  avatar_url text,
  account_status text NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'suspended', 'pending')),
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users insert own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
CREATE POLICY "Users read own profile" ON public.profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users insert own profile" ON public.profiles FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY "Users update own profile" ON public.profiles FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- Automatically create a public.profiles row whenever a user signs up via Supabase Auth
CREATE OR REPLACE FUNCTION public.nexora_handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, display_name, avatar_url, account_status, last_login_at)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(
      NULLIF(NEW.raw_user_meta_data->>'full_name', ''),
      NULLIF(NEW.raw_user_meta_data->>'name', ''),
      split_part(COALESCE(NEW.email, 'member'), '@', 1)
    ),
    NULLIF(COALESCE(NEW.raw_user_meta_data->>'avatar_url', NEW.raw_user_meta_data->>'picture', ''), ''),
    'active',
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    last_login_at = now(),
    updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_auth_user_created_nexora_profile ON auth.users;
CREATE TRIGGER on_auth_user_created_nexora_profile
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.nexora_handle_new_auth_user();

-- 2. Project Memory (ongoing project context & progress)
CREATE TABLE IF NOT EXISTS public.project_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  summary text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 6000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'archived')),
  next_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_memory_user_updated ON public.project_memory (user_id, updated_at DESC);
ALTER TABLE public.project_memory ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own project memory" ON public.project_memory;
CREATE POLICY "Users read own project memory" ON public.project_memory FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own project memory" ON public.project_memory FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own project memory" ON public.project_memory FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own project memory" ON public.project_memory FOR DELETE USING (auth.uid() = user_id);
DROP TRIGGER IF EXISTS trg_project_memory_updated_at ON public.project_memory;
CREATE TRIGGER trg_project_memory_updated_at BEFORE UPDATE ON public.project_memory
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- 3. Self-Learning Knowledge Base (retrieval-only; distinguishes verification trust levels)
CREATE TABLE IF NOT EXISTS public.knowledge_base (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 8000),
  category text NOT NULL DEFAULT 'general',
  verification_status text NOT NULL DEFAULT 'user_provided'
    CHECK (verification_status IN ('user_provided', 'verified', 'uncertain')),
  confidence real NOT NULL DEFAULT 0.7 CHECK (confidence >= 0 AND confidence <= 1),
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_conversation_id text,
  source_task_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_knowledge_base_user_updated ON public.knowledge_base (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_base_user_status ON public.knowledge_base (user_id, verification_status);
ALTER TABLE public.knowledge_base ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own knowledge" ON public.knowledge_base FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own knowledge" ON public.knowledge_base FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own knowledge" ON public.knowledge_base FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own knowledge" ON public.knowledge_base FOR DELETE USING (auth.uid() = user_id);
DROP TRIGGER IF EXISTS trg_knowledge_base_updated_at ON public.knowledge_base;
CREATE TRIGGER trg_knowledge_base_updated_at BEFORE UPDATE ON public.knowledge_base
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- 4. Learned Skills & Skill Versioning
CREATE TABLE IF NOT EXISTS public.learned_skills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  trigger_pattern text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  workflow_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  current_version integer NOT NULL DEFAULT 1,
  success_count integer NOT NULL DEFAULT 0,
  failure_count integer NOT NULL DEFAULT 0,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_learned_skills_user_updated ON public.learned_skills (user_id, updated_at DESC);
ALTER TABLE public.learned_skills ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own skills" ON public.learned_skills FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own skills" ON public.learned_skills FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own skills" ON public.learned_skills FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own skills" ON public.learned_skills FOR DELETE USING (auth.uid() = user_id);
DROP TRIGGER IF EXISTS trg_learned_skills_updated_at ON public.learned_skills;
CREATE TRIGGER trg_learned_skills_updated_at BEFORE UPDATE ON public.learned_skills
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

CREATE TABLE IF NOT EXISTS public.skill_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  skill_id uuid NOT NULL REFERENCES public.learned_skills(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  version_number integer NOT NULL,
  workflow_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  change_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (skill_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_skill_versions_skill ON public.skill_versions (skill_id, version_number DESC);
ALTER TABLE public.skill_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own skill versions" ON public.skill_versions FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own skill versions" ON public.skill_versions FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 5. File & Document Metadata
CREATE TABLE IF NOT EXISTS public.file_metadata (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  mime_type text NOT NULL DEFAULT 'application/octet-stream',
  size_bytes bigint NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  storage_bucket text NOT NULL DEFAULT 'nexora-generated-images',
  storage_path text NOT NULL,
  conversation_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_file_metadata_user_created ON public.file_metadata (user_id, created_at DESC);
ALTER TABLE public.file_metadata ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own files" ON public.file_metadata FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own files" ON public.file_metadata FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own files" ON public.file_metadata FOR DELETE USING (auth.uid() = user_id);

-- 6. User Activity & Login History (users read own; server inserts via service role)
CREATE TABLE IF NOT EXISTS public.user_activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action_type text NOT NULL,
  entity_type text,
  entity_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_activity_user_created ON public.user_activity_logs (user_id, created_at DESC);
ALTER TABLE public.user_activity_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own activity" ON public.user_activity_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own activity" ON public.user_activity_logs FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.user_login_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  auth_method text NOT NULL DEFAULT 'email',
  event_type text NOT NULL DEFAULT 'sign_in' CHECK (event_type IN ('sign_in', 'sign_up', 'sign_out')),
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_login_history_user_created ON public.user_login_history (user_id, created_at DESC);
ALTER TABLE public.user_login_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own login history" ON public.user_login_history FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own login history" ON public.user_login_history FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 7. AI Provider Usage & Scheduled Background Jobs
CREATE TABLE IF NOT EXISTS public.ai_provider_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  provider text NOT NULL,
  model text NOT NULL,
  modality text NOT NULL DEFAULT 'chat' CHECK (modality IN ('chat', 'image', 'voice', 'agent', 'embedding')),
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  estimated_cost_usd numeric(12,6) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'failed', 'rate_limited')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_usage_user_created ON public.ai_provider_usage (user_id, created_at DESC);
ALTER TABLE public.ai_provider_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own ai usage" ON public.ai_provider_usage FOR SELECT USING (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.scheduled_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  job_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  schedule_cron text,
  run_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'paused')),
  last_error text,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_user_status ON public.scheduled_jobs (user_id, status, run_at ASC);
ALTER TABLE public.scheduled_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read own scheduled jobs" ON public.scheduled_jobs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own scheduled jobs" ON public.scheduled_jobs FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own scheduled jobs" ON public.scheduled_jobs FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own scheduled jobs" ON public.scheduled_jobs FOR DELETE USING (auth.uid() = user_id);
DROP TRIGGER IF EXISTS trg_scheduled_jobs_updated_at ON public.scheduled_jobs;
CREATE TRIGGER trg_scheduled_jobs_updated_at BEFORE UPDATE ON public.scheduled_jobs
  FOR EACH ROW EXECUTE FUNCTION public.nexora_set_updated_at();

-- Note: Pair with the two additive migrations already in supabase/migrations/:
--   1. 20261224_nexora_health_repair.sql (image_generations columns + image_jobs)
--   2. 20261224_nexora_autonomous_agent.sql (agent_tasks, agent_task_steps, agent_approvals, agent_logs)
