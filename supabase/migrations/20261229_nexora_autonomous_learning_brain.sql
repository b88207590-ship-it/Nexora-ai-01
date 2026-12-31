-- NEXORA AI Autonomous Learning Brain — Additive, Idempotent Migration
-- Safe to run in Supabase SQL Editor. Never drops or modifies existing tables or data.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Owner check helper (matches verified administrator email stored on JWT or profile)
CREATE OR REPLACE FUNCTION public.nexora_learning_is_owner()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce(lower(auth.jwt() ->> 'email'), '') IN (
    lower(coalesce(current_setting('app.settings.nexora_admin_email', true), 'b88207590@gmail.com'))
  );
$$;

-- 1. Permanent Knowledge Base (strictly separated from personal memories)
CREATE TABLE IF NOT EXISTS public.nexora_knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  content text NOT NULL,
  category text NOT NULL CHECK (category IN (
    'AI', 'Technology', 'Programming', 'Robotics', 'Science', 'Mathematics',
    'Languages', 'Communication', 'Business', 'Productivity', 'Cybersecurity', 'Automation'
  )),
  knowledge_kind text NOT NULL DEFAULT 'verified_technical' CHECK (knowledge_kind IN (
    'personal_memory', 'project_memory', 'general_knowledge',
    'verified_technical', 'temporary_research', 'owner_instruction'
  )),
  verification_status text NOT NULL DEFAULT 'uncertain' CHECK (
    verification_status IN ('verified', 'partially_verified', 'uncertain', 'owner_approved')
  ),
  confidence_score numeric(4,3) NOT NULL DEFAULT 0.500 CHECK (confidence_score >= 0 AND confidence_score <= 1),
  providers_consulted jsonb NOT NULL DEFAULT '[]'::jsonb,
  disagreements jsonb NOT NULL DEFAULT '[]'::jsonb,
  content_hash text NOT NULL,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (content_hash)
);

-- 2. Learning Sessions History
CREATE TABLE IF NOT EXISTS public.nexora_learning_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic text NOT NULL,
  category text NOT NULL,
  trigger_mode text NOT NULL DEFAULT 'manual' CHECK (trigger_mode IN ('manual', 'scheduled', 'council')),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('running', 'completed', 'skipped', 'failed')),
  providers_consulted jsonb NOT NULL DEFAULT '[]'::jsonb,
  providers_unavailable jsonb NOT NULL DEFAULT '[]'::jsonb,
  entries_saved integer NOT NULL DEFAULT 0,
  duplicates_skipped integer NOT NULL DEFAULT 0,
  confidence_score numeric(4,3) NOT NULL DEFAULT 0,
  summary text NOT NULL DEFAULT '',
  error_detail text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- 3. Verified Sources linked to knowledge entries
CREATE TABLE IF NOT EXISTS public.nexora_knowledge_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_id uuid REFERENCES public.nexora_knowledge(id) ON DELETE CASCADE,
  source_title text NOT NULL,
  source_url text,
  provider_id text,
  source_type text NOT NULL DEFAULT 'documentation' CHECK (
    source_type IN ('ai_provider', 'documentation', 'web_search', 'owner_input')
  ),
  verified_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Learning Queue (authorized topics for background research)
CREATE TABLE IF NOT EXISTS public.nexora_learning_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic text NOT NULL,
  category text NOT NULL,
  priority integer NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 5),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'in_progress', 'completed', 'paused', 'failed')),
  authorized_by_owner boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Learned Skill Registry (sandbox-verified before production use)
CREATE TABLE IF NOT EXISTS public.nexora_skill_registry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'Productivity',
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'sandbox' CHECK (status IN ('sandbox', 'pending_approval', 'approved', 'rejected', 'rolled_back')),
  instructions text NOT NULL,
  safety_passed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Owner-Approved Improvement Proposals
CREATE TABLE IF NOT EXISTS public.nexora_improvement_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  change_scope text NOT NULL CHECK (change_scope IN (
    'production_code', 'dependency', 'database_schema', 'authentication',
    'api_provider', 'external_integration', 'spending', 'sensitive_data',
    'computer_control', 'prompt_or_skill'
  )),
  problem_identified text NOT NULL,
  proposed_solution text NOT NULL,
  expected_benefits text NOT NULL,
  risks text NOT NULL,
  required_resources text NOT NULL,
  estimated_cost text NOT NULL DEFAULT '$0 (free tier)',
  implementation_plan jsonb NOT NULL DEFAULT '[]'::jsonb,
  test_results text NOT NULL DEFAULT 'Not tested yet',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'rolled_back')),
  owner_note text,
  previous_snapshot jsonb,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 7. Sandbox Experiment Results & Rollback Version History
CREATE TABLE IF NOT EXISTS public.nexora_experiment_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid REFERENCES public.nexora_improvement_proposals(id) ON DELETE SET NULL,
  title text NOT NULL,
  experiment_type text NOT NULL CHECK (experiment_type IN ('prompt', 'skill', 'workflow', 'code_check', 'retrieval', 'automation')),
  candidate_content text NOT NULL,
  baseline_score numeric(4,3) NOT NULL DEFAULT 0.500,
  candidate_score numeric(4,3) NOT NULL DEFAULT 0.500,
  safety_passed boolean NOT NULL DEFAULT false,
  safety_findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'passed' CHECK (status IN ('passed', 'failed', 'blocked')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Authoritative NEXORA Self-Knowledge Feature Registry
CREATE TABLE IF NOT EXISTS public.nexora_feature_registry (
  feature_key text PRIMARY KEY,
  feature_name text NOT NULL,
  description text NOT NULL,
  implementation_status text NOT NULL CHECK (
    implementation_status IN ('operational', 'partial', 'requires_credentials', 'requires_agent', 'removed', 'unavailable')
  ),
  frontend_available boolean NOT NULL DEFAULT false,
  backend_available boolean NOT NULL DEFAULT false,
  required_permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  required_api_connections jsonb NOT NULL DEFAULT '[]'::jsonb,
  known_limitations jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_successful_test timestamptz,
  operational_summary text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 9. User Feedback & Adaptive Tone Preferences (never overrides personal memories)
CREATE TABLE IF NOT EXISTS public.nexora_user_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  category text NOT NULL DEFAULT 'general' CHECK (category IN ('incorrect_answer', 'missing_capability', 'failed_task', 'feature_request', 'praise', 'general')),
  message text NOT NULL,
  related_feature text,
  rating integer CHECK (rating BETWEEN 1 AND 5),
  tone_override text,
  learning_consent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes for fast retrieval and deduplication
CREATE INDEX IF NOT EXISTS idx_nexora_knowledge_category ON public.nexora_knowledge(category);
CREATE INDEX IF NOT EXISTS idx_nexora_knowledge_status ON public.nexora_knowledge(verification_status);
CREATE INDEX IF NOT EXISTS idx_nexora_proposals_status ON public.nexora_improvement_proposals(status);
CREATE INDEX IF NOT EXISTS idx_nexora_queue_status ON public.nexora_learning_queue(status, priority);
CREATE INDEX IF NOT EXISTS idx_nexora_sessions_started ON public.nexora_learning_sessions(started_at DESC);

-- Enable Row Level Security across all new tables
ALTER TABLE public.nexora_knowledge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_learning_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_knowledge_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_learning_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_skill_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_improvement_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_experiment_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_feature_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_user_feedback ENABLE ROW LEVEL SECURITY;

-- Policies (Owner-only for autonomous brain controls; authenticated users can submit their own feedback)
DROP POLICY IF EXISTS nexora_knowledge_owner_all ON public.nexora_knowledge;
CREATE POLICY nexora_knowledge_owner_all ON public.nexora_knowledge
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_learning_sessions_owner_all ON public.nexora_learning_sessions;
CREATE POLICY nexora_learning_sessions_owner_all ON public.nexora_learning_sessions
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_knowledge_sources_owner_all ON public.nexora_knowledge_sources;
CREATE POLICY nexora_knowledge_sources_owner_all ON public.nexora_knowledge_sources
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_learning_queue_owner_all ON public.nexora_learning_queue;
CREATE POLICY nexora_learning_queue_owner_all ON public.nexora_learning_queue
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_skill_registry_owner_all ON public.nexora_skill_registry;
CREATE POLICY nexora_skill_registry_owner_all ON public.nexora_skill_registry
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_proposals_owner_all ON public.nexora_improvement_proposals;
CREATE POLICY nexora_proposals_owner_all ON public.nexora_improvement_proposals
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_experiments_owner_all ON public.nexora_experiment_results;
CREATE POLICY nexora_experiments_owner_all ON public.nexora_experiment_results
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_feature_registry_read ON public.nexora_feature_registry;
CREATE POLICY nexora_feature_registry_read ON public.nexora_feature_registry
  FOR SELECT USING (auth.role() = 'authenticated' OR public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_feature_registry_owner_write ON public.nexora_feature_registry;
CREATE POLICY nexora_feature_registry_owner_write ON public.nexora_feature_registry
  FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_feedback_user_insert ON public.nexora_user_feedback;
CREATE POLICY nexora_feedback_user_insert ON public.nexora_user_feedback
  FOR INSERT WITH CHECK (auth.uid() = user_id OR public.nexora_learning_is_owner());

DROP POLICY IF EXISTS nexora_feedback_owner_read ON public.nexora_user_feedback;
CREATE POLICY nexora_feedback_owner_read ON public.nexora_user_feedback
  FOR SELECT USING (auth.uid() = user_id OR public.nexora_learning_is_owner());
