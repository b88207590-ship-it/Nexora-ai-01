-- =============================================================================
-- NEXORA AI — Autonomous Self-Development Engine (Additive, Idempotent Migration)
-- Builds on existing Learning Brain (20261229_nexora_autonomous_learning_brain.sql)
-- and Evolution Engine (20261230_nexora_evolution_engine.sql).
--
-- Creates ONLY the 9 Self-Development tables with strict RLS:
--   1. nexora_feature_discoveries
--   2. nexora_feature_proposals
--   3. nexora_development_tasks
--   4. nexora_code_versions
--   5. nexora_build_history
--   6. nexora_approval_requests
--   7. nexora_deployment_history
--   8. nexora_rollback_history
--   9. nexora_development_knowledge
--
-- Safe to run in Supabase SQL Editor. Never drops tables or deletes user data.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Ensure owner helper exists
CREATE OR REPLACE FUNCTION public.nexora_learning_is_owner()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce(lower(auth.jwt() ->> 'email'), '') IN (
    lower(coalesce(current_setting('app.settings.nexora_admin_email', true), 'b88207590@gmail.com'))
  );
$$;

-- 1. Discovered AI Features & Capabilities
CREATE TABLE IF NOT EXISTS public.nexora_feature_discoveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name text NOT NULL,
  capability_category text NOT NULL CHECK (capability_category IN (
    'ai_feature', 'api_integration', 'automation', 'coding',
    'ui_ux', 'creative_ai', 'productivity', 'security'
  )),
  title text NOT NULL,
  summary text NOT NULL,
  source_url text NOT NULL CHECK (source_url ~* '^https://'),
  content_hash text NOT NULL UNIQUE,
  verification_status text NOT NULL DEFAULT 'partially_verified' CHECK (
    verification_status IN ('verified', 'partially_verified', 'uncertain', 'owner_approved')
  ),
  confidence_score numeric(4,3) NOT NULL DEFAULT 0.550 CHECK (confidence_score >= 0 AND confidence_score <= 1),
  analyzed boolean NOT NULL DEFAULT false,
  discovered_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Analyzed Feature Proposals
CREATE TABLE IF NOT EXISTS public.nexora_feature_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discovery_id uuid REFERENCES public.nexora_feature_discoveries(id) ON DELETE SET NULL,
  dedupe_key text NOT NULL UNIQUE,
  title text NOT NULL,
  description text NOT NULL,
  how_it_works text NOT NULL DEFAULT '',
  why_nexora_needs_it text NOT NULL DEFAULT '',
  user_benefits text NOT NULL DEFAULT '',
  nexora_compatibility text NOT NULL DEFAULT '',
  required_apis jsonb NOT NULL DEFAULT '[]'::jsonb,
  development_effort text NOT NULL DEFAULT 'medium' CHECK (development_effort IN ('low', 'medium', 'high')),
  estimated_recurring_cost text NOT NULL DEFAULT '$0/month (uses existing free tier or local logic)',
  security_assessment text NOT NULL DEFAULT '',
  restricted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  meaningful_value boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'analyzing', 'in_development', 'pending_approval',
    'approved', 'rejected', 'changes_requested', 'deployed', 'rolled_back'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Autonomous Development Pipeline Tasks (isolated staging)
CREATE TABLE IF NOT EXISTS public.nexora_development_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid REFERENCES public.nexora_feature_proposals(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN (
    'design', 'code_generation', 'migration', 'backend',
    'frontend', 'testing', 'security_scan', 'build_candidate'
  )),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'skipped')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  log_summary text NOT NULL DEFAULT '',
  error_detail text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Isolated Code Version Snapshots (release candidates)
CREATE TABLE IF NOT EXISTS public.nexora_code_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid REFERENCES public.nexora_feature_proposals(id) ON DELETE SET NULL,
  version_tag text NOT NULL UNIQUE,
  base_version text NOT NULL DEFAULT '1.0.0',
  artifact_sha256 text NOT NULL,
  staging_dir text NOT NULL,
  changed_files jsonb NOT NULL DEFAULT '[]'::jsonb,
  development_summary text NOT NULL DEFAULT '',
  backend_changes text NOT NULL DEFAULT '',
  frontend_changes text NOT NULL DEFAULT '',
  migration_draft text NOT NULL DEFAULT '',
  security_scan_status text NOT NULL DEFAULT 'pending' CHECK (
    security_scan_status IN ('pending', 'passed_static', 'blocked_unsafe')
  ),
  security_findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL DEFAULT 'self_dev_engine',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Automated Build & Verification History
CREATE TABLE IF NOT EXISTS public.nexora_build_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_version_id uuid REFERENCES public.nexora_code_versions(id) ON DELETE SET NULL,
  version_tag text NOT NULL,
  target text NOT NULL CHECK (target IN ('web', 'android_check')),
  status text NOT NULL CHECK (status IN ('queued', 'running', 'passed', 'failed', 'blocked')),
  lint_passed boolean,
  tests_passed boolean,
  build_passed boolean,
  artifact_sha256 text,
  summary text NOT NULL DEFAULT '',
  output_tail text NOT NULL DEFAULT '',
  duration_ms integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- 6. Mandatory Owner Approval Requests
CREATE TABLE IF NOT EXISTS public.nexora_approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid REFERENCES public.nexora_feature_proposals(id) ON DELETE CASCADE,
  code_version_id uuid REFERENCES public.nexora_code_versions(id) ON DELETE SET NULL,
  build_id uuid REFERENCES public.nexora_build_history(id) ON DELETE SET NULL,
  feature_name text NOT NULL,
  description text NOT NULL,
  why_nexora_needs_it text NOT NULL,
  user_benefits text NOT NULL,
  preview_note text NOT NULL DEFAULT 'Isolated staging candidate ready for owner inspection.',
  development_summary text NOT NULL,
  code_change_summary text NOT NULL,
  backend_changes text NOT NULL,
  api_requirements jsonb NOT NULL DEFAULT '[]'::jsonb,
  estimated_recurring_cost text NOT NULL,
  security_assessment text NOT NULL,
  testing_results text NOT NULL,
  build_version text NOT NULL,
  artifact_sha256 text NOT NULL,
  rollback_plan text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'changes_requested')),
  owner_email text,
  owner_note text,
  unread boolean NOT NULL DEFAULT true,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 7. Production Deployment History
CREATE TABLE IF NOT EXISTS public.nexora_deployment_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_id uuid REFERENCES public.nexora_approval_requests(id) ON DELETE SET NULL,
  code_version_id uuid REFERENCES public.nexora_code_versions(id) ON DELETE SET NULL,
  build_id uuid REFERENCES public.nexora_build_history(id) ON DELETE SET NULL,
  version_tag text NOT NULL,
  previous_version_tag text NOT NULL,
  backup_sha256 text NOT NULL,
  verified_artifact_sha256 text NOT NULL,
  deployment_mode text NOT NULL CHECK (deployment_mode IN ('ci_cd_webhook', 'verified_staging_only')),
  status text NOT NULL CHECK (status IN ('verified_ready', 'deployed', 'failed', 'blocked')),
  verification_checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  log_summary text NOT NULL DEFAULT '',
  deployed_by text NOT NULL,
  deployed_at timestamptz NOT NULL DEFAULT now()
);

-- 8. Rollback History
CREATE TABLE IF NOT EXISTS public.nexora_rollback_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deployment_id uuid REFERENCES public.nexora_deployment_history(id) ON DELETE SET NULL,
  from_version_tag text NOT NULL,
  to_version_tag text NOT NULL,
  backup_sha256 text NOT NULL,
  reason text NOT NULL,
  triggered_by text NOT NULL,
  status text NOT NULL CHECK (status IN ('completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 9. Self-Development Engineering Knowledge Base
CREATE TABLE IF NOT EXISTS public.nexora_development_knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic text NOT NULL,
  category text NOT NULL,
  summary text NOT NULL,
  pattern_guidance text NOT NULL DEFAULT '',
  source_url text,
  content_hash text NOT NULL UNIQUE,
  verification_status text NOT NULL DEFAULT 'partially_verified' CHECK (
    verification_status IN ('verified', 'partially_verified', 'uncertain', 'owner_approved')
  ),
  confidence_score numeric(4,3) NOT NULL DEFAULT 0.600 CHECK (confidence_score >= 0 AND confidence_score <= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_nexora_feat_disc_date ON public.nexora_feature_discoveries (discovered_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_feat_prop_status ON public.nexora_feature_proposals (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_dev_tasks_prop ON public.nexora_development_tasks (proposal_id, created_at);
CREATE INDEX IF NOT EXISTS idx_nexora_builds_started ON public.nexora_build_history (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_approvals_status ON public.nexora_approval_requests (status, unread, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_deploys_at ON public.nexora_deployment_history (deployed_at DESC);

-- Enable Row Level Security on ALL 9 tables
ALTER TABLE public.nexora_feature_discoveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_feature_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_development_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_code_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_build_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_deployment_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_rollback_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_development_knowledge ENABLE ROW LEVEL SECURITY;

-- Owner-only RLS policies (service_role executes strictly on backend/Edge)
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'nexora_feature_discoveries',
    'nexora_feature_proposals',
    'nexora_development_tasks',
    'nexora_code_versions',
    'nexora_build_history',
    'nexora_approval_requests',
    'nexora_deployment_history',
    'nexora_rollback_history',
    'nexora_development_knowledge'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s_owner_all" ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "%s_owner_all" ON public.%I FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner())',
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- =============================================================================
-- OPTIONAL: Automated Supabase pg_cron Schedule (Run AFTER deploying Edge Function
-- `nexora-self-dev-worker` and saving `evolution_cron_secret` in Supabase Vault).
--
-- SELECT cron.schedule(
--   'nexora-self-dev-sync',
--   '30 */6 * * *',
--   $$
--   SELECT net.http_post(
--     url := 'https://jhvjozhlbglduqwvfpbv.supabase.co/functions/v1/nexora-self-dev-worker',
--     headers := jsonb_build_object(
--       'Content-Type', 'application/json',
--       'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'evolution_cron_secret' LIMIT 1)
--     ),
--     body := '{"action":"sync"}'::jsonb
--   );
--   $$
-- );
-- =============================================================================
