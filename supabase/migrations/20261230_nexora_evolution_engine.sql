-- =============================================================================
-- NEXORA AI — Autonomous Evolution Engine (Additive, Idempotent Migration)
-- Reuses existing Learning Brain tables from 20261229_nexora_autonomous_learning_brain.sql:
--   nexora_knowledge, nexora_learning_sessions, nexora_knowledge_sources,
--   nexora_learning_queue, nexora_skill_registry, nexora_improvement_proposals,
--   nexora_experiment_results, nexora_feature_registry, nexora_user_feedback
--
-- Creates ONLY missing Evolution Engine tables with strict RLS:
--   1. nexora_evolution_config
--   2. nexora_learning_sources
--   3. nexora_background_jobs
--   4. nexora_learning_history
--   5. nexora_ai_updates
--   6. nexora_bug_reports
--   7. nexora_audit_logs
--
-- Safe to run in Supabase SQL Editor. Never drops tables or deletes user data.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Ensure owner helper exists (reuses exact definition from Learning Brain migration)
CREATE OR REPLACE FUNCTION public.nexora_learning_is_owner()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce(lower(auth.jwt() ->> 'email'), '') IN (
    lower(coalesce(current_setting('app.settings.nexora_admin_email', true), 'b88207590@gmail.com'))
  );
$$;

-- Safely widen nexora_knowledge.category check constraint (if table exists)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'nexora_knowledge'
  ) THEN
    ALTER TABLE public.nexora_knowledge DROP CONSTRAINT IF EXISTS nexora_knowledge_category_check;
    ALTER TABLE public.nexora_knowledge ADD CONSTRAINT nexora_knowledge_category_check CHECK (
      category IN (
        'AI', 'Technology', 'Programming', 'Coding', 'Creative', 'Design',
        'Video', 'Graphics', 'VFX', 'Robotics', 'Science', 'Mathematics',
        'Languages', 'Multilingual', 'Communication', 'Business',
        'Productivity', 'Cybersecurity', 'Automation'
      )
    );
  END IF;
END $$;

-- 1. Single-row Backend Control Configuration
CREATE TABLE IF NOT EXISTS public.nexora_evolution_config (
  id text PRIMARY KEY CHECK (id = 'default'),
  learning_enabled boolean NOT NULL DEFAULT false,
  scheduler_enabled boolean NOT NULL DEFAULT false,
  bug_monitoring_enabled boolean NOT NULL DEFAULT true,
  radar_enabled boolean NOT NULL DEFAULT false,
  daily_job_limit integer NOT NULL DEFAULT 12 CHECK (daily_job_limit BETWEEN 1 AND 100),
  interval_minutes integer NOT NULL DEFAULT 60 CHECK (interval_minutes BETWEEN 15 AND 1440),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.nexora_evolution_config (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

-- 2. Trusted Public Learning Sources Registry (HTTPS allowlist)
CREATE TABLE IF NOT EXISTS public.nexora_learning_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  domain text NOT NULL CHECK (domain IN (
    'ai_research', 'coding', 'creative', 'communication', 'tech_radar', 'security'
  )),
  url text NOT NULL UNIQUE CHECK (url ~* '^https://'),
  source_type text NOT NULL DEFAULT 'official_docs' CHECK (
    source_type IN ('official_docs', 'changelog', 'research', 'rss', 'security_advisory', 'owner_reference')
  ),
  schedule_hours integer NOT NULL DEFAULT 24 CHECK (schedule_hours BETWEEN 1 AND 720),
  enabled boolean NOT NULL DEFAULT true,
  last_checked_at timestamptz,
  last_status text NOT NULL DEFAULT 'never_run' CHECK (
    last_status IN ('never_run', 'ok', 'unchanged', 'failed', 'blocked')
  ),
  last_content_hash text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Persistent Background Job Queue (dedupe + retry + quota safe)
CREATE TABLE IF NOT EXISTS public.nexora_background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL CHECK (job_type IN (
    'source_research', 'ai_radar', 'coding_intelligence', 'creative_intelligence',
    'communication_intelligence', 'bug_scan', 'self_improvement'
  )),
  domain text NOT NULL CHECK (domain IN (
    'ai_research', 'coding', 'creative', 'communication', 'tech_radar', 'bug_detection', 'self_improvement'
  )),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text NOT NULL UNIQUE,
  priority integer NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 5),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'running', 'completed', 'failed', 'skipped', 'canceled')
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  last_error text,
  result_summary text,
  created_by text NOT NULL DEFAULT 'scheduler',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Learning History Log (links optionally to existing nexora_learning_sessions)
CREATE TABLE IF NOT EXISTS public.nexora_learning_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid REFERENCES public.nexora_background_jobs(id) ON DELETE SET NULL,
  session_id uuid,
  domain text NOT NULL CHECK (domain IN (
    'ai_research', 'coding', 'creative', 'communication', 'tech_radar', 'bug_detection', 'self_improvement'
  )),
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  source_url text,
  verification_status text NOT NULL DEFAULT 'partially_verified' CHECK (
    verification_status IN ('verified', 'partially_verified', 'uncertain', 'owner_approved')
  ),
  confidence_score numeric(4,3) NOT NULL DEFAULT 0.500 CHECK (confidence_score >= 0 AND confidence_score <= 1),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'unchanged', 'skipped', 'failed')),
  duration_ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. AI & Technology Radar Verified Updates
CREATE TABLE IF NOT EXISTS public.nexora_ai_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  domain text NOT NULL DEFAULT 'tech_radar' CHECK (domain IN (
    'ai_research', 'coding', 'creative', 'communication', 'tech_radar', 'security'
  )),
  provider_name text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  source_url text NOT NULL CHECK (source_url ~* '^https://'),
  content_hash text NOT NULL UNIQUE,
  verification_status text NOT NULL DEFAULT 'partially_verified' CHECK (
    verification_status IN ('verified', 'partially_verified', 'uncertain', 'owner_approved')
  ),
  confidence_score numeric(4,3) NOT NULL DEFAULT 0.550 CHECK (confidence_score >= 0 AND confidence_score <= 1),
  published_at timestamptz,
  discovered_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Backend Bug Detection Reports (never auto-modifies production code!)
CREATE TABLE IF NOT EXISTS public.nexora_bug_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL UNIQUE,
  source text NOT NULL DEFAULT 'backend_runtime',
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  title text NOT NULL,
  route_or_module text NOT NULL DEFAULT 'unknown',
  root_cause text NOT NULL DEFAULT '',
  redacted_stack_trace text NOT NULL DEFAULT '',
  candidate_fix text NOT NULL DEFAULT '',
  staging_test_status text NOT NULL DEFAULT 'pending' CHECK (
    staging_test_status IN ('pending', 'passed_static', 'blocked_unsafe', 'skipped')
  ),
  staging_test_summary text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'acknowledged', 'proposal_created', 'resolved', 'ignored')
  ),
  proposal_id uuid,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- 7. Append-Only Security & Autonomous Audit Logs
CREATE TABLE IF NOT EXISTS public.nexora_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor text NOT NULL CHECK (actor IN ('owner', 'scheduler', 'edge_worker', 'system')),
  actor_email text,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'blocked', 'failed', 'denied')),
  detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Performance & Deduplication Indexes
CREATE INDEX IF NOT EXISTS idx_nexora_bg_jobs_due
  ON public.nexora_background_jobs (status, priority, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_nexora_learning_history_created
  ON public.nexora_learning_history (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_ai_updates_discovered
  ON public.nexora_ai_updates (discovered_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_bug_reports_status
  ON public.nexora_bug_reports (status, severity, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_nexora_audit_logs_created
  ON public.nexora_audit_logs (created_at DESC);

-- Enable Row Level Security on ALL new tables
ALTER TABLE public.nexora_evolution_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_learning_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_learning_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_ai_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_bug_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nexora_audit_logs ENABLE ROW LEVEL SECURITY;

-- Owner-only RLS policies (service_role bypasses RLS strictly on backend/Edge)
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'nexora_evolution_config',
    'nexora_learning_sources',
    'nexora_background_jobs',
    'nexora_learning_history',
    'nexora_ai_updates',
    'nexora_bug_reports'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s_owner_all" ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "%s_owner_all" ON public.%I FOR ALL USING (public.nexora_learning_is_owner()) WITH CHECK (public.nexora_learning_is_owner())',
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- Audit logs: owner can read only (append-only via service_role backend/Edge)
DROP POLICY IF EXISTS nexora_audit_logs_owner_read ON public.nexora_audit_logs;
CREATE POLICY nexora_audit_logs_owner_read ON public.nexora_audit_logs
  FOR SELECT USING (public.nexora_learning_is_owner());

-- Seed trusted official public sources (idempotent)
INSERT INTO public.nexora_learning_sources (name, domain, url, source_type, schedule_hours) VALUES
  ('OpenAI Platform Changelog', 'ai_research', 'https://platform.openai.com/docs/changelog', 'changelog', 24),
  ('Google Gemini API Docs', 'ai_research', 'https://ai.google.dev/gemini-api/docs/changelog', 'changelog', 24),
  ('Anthropic Release Notes', 'ai_research', 'https://docs.anthropic.com/en/release-notes/api', 'changelog', 24),
  ('Perplexity API Docs', 'ai_research', 'https://docs.perplexity.ai/changelog/changelog', 'changelog', 48),
  ('Google AI Blog', 'tech_radar', 'https://blog.google/technology/ai/rss/', 'rss', 24),
  ('Meta AI Research', 'ai_research', 'https://ai.meta.com/blog/', 'research', 48),
  ('Microsoft AI News', 'tech_radar', 'https://blogs.microsoft.com/ai/', 'research', 48),
  ('MDN Web Docs Release Notes', 'coding', 'https://developer.mozilla.org/en-US/docs/MDN/Community/Whats_in_the_news', 'official_docs', 72),
  ('TypeScript Releases', 'coding', 'https://www.typescriptlang.org/docs/handbook/release-notes/overview.html', 'official_docs', 72),
  ('React Blog', 'coding', 'https://react.dev/blog', 'official_docs', 72),
  ('Python What''s New', 'coding', 'https://docs.python.org/3/whatsnew/index.html', 'official_docs', 168),
  ('Supabase Changelog', 'coding', 'https://supabase.com/changelog', 'changelog', 24),
  ('Android Developers Blog', 'coding', 'https://android-developers.googleblog.com/', 'official_docs', 72),
  ('OWASP Top Ten Security', 'security', 'https://owasp.org/www-project-top-ten/', 'security_advisory', 168),
  ('Blender Release Notes', 'creative', 'https://www.blender.org/download/releases/', 'official_docs', 168),
  ('FFmpeg Documentation', 'creative', 'https://ffmpeg.org/ffmpeg.html', 'official_docs', 168),
  ('W3C Design & Accessibility', 'creative', 'https://www.w3.org/WAI/standards-guidelines/', 'official_docs', 168),
  ('MDN Internationalization (Telugu/Multilingual)', 'communication', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl', 'official_docs', 168)
ON CONFLICT (url) DO NOTHING;

-- =============================================================================
-- OPTIONAL: Automated Supabase pg_cron Schedule (Run AFTER deploying Edge Function
-- `nexora-evolution-worker` and storing secret in Supabase Vault).
-- NEVER hardcode secret tokens inside SQL!
--
-- 1. Enable extensions in Supabase Dashboard -> Database -> Extensions:
--      pg_cron, pg_net
-- 2. Store secret in Supabase Vault:
--      SELECT vault.create_secret('<YOUR_STRONG_RANDOM_SECRET>', 'evolution_cron_secret');
-- 3. Schedule hourly background tick (runs even when no browser is open):
--
-- SELECT cron.schedule(
--   'nexora-evolution-hourly-tick',
--   '0 * * * *',
--   $$
--   SELECT net.http_post(
--     url := 'https://jhvjozhlbglduqwvfpbv.supabase.co/functions/v1/nexora-evolution-worker',
--     headers := jsonb_build_object(
--       'Content-Type', 'application/json',
--       'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'evolution_cron_secret' LIMIT 1)
--     ),
--     body := '{"action":"tick"}'::jsonb
--   );
--   $$
-- );
-- =============================================================================
