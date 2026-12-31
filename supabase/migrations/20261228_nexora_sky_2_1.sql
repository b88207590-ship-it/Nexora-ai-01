-- NEXORA SKY 2.1 — Continuous Voice Control, Screen Observation & Diagnostics Schema
-- Safe, idempotent, additive migration. Never drops or truncates existing tables.
-- Strict Row Level Security: every table enforces auth.uid() = user_id.

CREATE TABLE IF NOT EXISTS public.sky_agent_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_label text NOT NULL DEFAULT 'web',
  state text NOT NULL DEFAULT 'idle' CHECK (state IN (
    'off', 'starting', 'idle', 'listening', 'wake_detected',
    'understanding', 'planning', 'executing', 'verifying',
    'responding', 'recovering', 'paused', 'error', 'completed'
  )),
  active_app text,
  previous_app text,
  last_search_site text,
  last_search_query text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sky_audio_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_session_id uuid REFERENCES public.sky_agent_sessions(id) ON DELETE SET NULL,
  platform text NOT NULL DEFAULT 'web',
  language text NOT NULL DEFAULT 'en-IN',
  wake_word_enabled boolean NOT NULL DEFAULT false,
  wake_hits integer NOT NULL DEFAULT 0,
  wake_misses integer NOT NULL DEFAULT 0,
  restarts integer NOT NULL DEFAULT 0,
  device_changes integer NOT NULL DEFAULT 0,
  recoverable_errors integer NOT NULL DEFAULT 0,
  last_error_code text,
  last_error_message text,
  active boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sky_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_session_id uuid REFERENCES public.sky_agent_sessions(id) ON DELETE SET NULL,
  command_text text NOT NULL,
  language text NOT NULL DEFAULT 'en-IN',
  intent_kind text NOT NULL DEFAULT 'task_plan',
  source_modality text NOT NULL DEFAULT 'voice' CHECK (source_modality IN ('voice', 'text', 'shortcut')),
  active_app text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'running', 'awaiting_confirmation', 'completed', 'failed', 'canceled'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.sky_execution_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  command_id uuid REFERENCES public.sky_commands(id) ON DELETE CASCADE,
  step_index integer NOT NULL DEFAULT 0,
  step_kind text NOT NULL,
  title text NOT NULL,
  target text NOT NULL,
  capability text NOT NULL CHECK (capability IN ('implemented', 'requires_permission', 'requires_companion')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'running', 'awaiting_confirmation', 'completed', 'failed', 'canceled'
  )),
  verified boolean NOT NULL DEFAULT false,
  requires_confirmation boolean NOT NULL DEFAULT false,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.sky_screen_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_session_id uuid REFERENCES public.sky_agent_sessions(id) ON DELETE SET NULL,
  source_platform text NOT NULL DEFAULT 'web' CHECK (source_platform IN ('web', 'windows', 'android', 'chrome_extension')),
  status text NOT NULL DEFAULT 'stopped' CHECK (status IN ('sharing', 'paused', 'stopped', 'error')),
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  frames_retained boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sky_device_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_key text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('web', 'windows', 'macos', 'linux', 'android', 'ios', 'chrome_extension')),
  connection_status text NOT NULL DEFAULT 'offline' CHECK (connection_status IN ('online', 'offline', 'revoked')),
  active_app text,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_key)
);

CREATE TABLE IF NOT EXISTS public.sky_diagnostics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_session_id uuid REFERENCES public.sky_agent_sessions(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (category IN ('wake_word', 'microphone', 'execution', 'verification', 'screen_share', 'connector', 'recovery')),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warn', 'error')),
  code text,
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes for fast owner-scoped reads
CREATE INDEX IF NOT EXISTS idx_sky_agent_sessions_user ON public.sky_agent_sessions (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sky_audio_sessions_user ON public.sky_audio_sessions (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sky_commands_user ON public.sky_commands (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sky_execution_steps_cmd ON public.sky_execution_steps (command_id, step_index);
CREATE INDEX IF NOT EXISTS idx_sky_screen_sessions_user ON public.sky_screen_sessions (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sky_device_status_user ON public.sky_device_status (user_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_sky_diagnostics_user ON public.sky_diagnostics (user_id, created_at DESC);

-- Enable Row Level Security on all 7 tables
ALTER TABLE public.sky_agent_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sky_audio_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sky_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sky_execution_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sky_screen_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sky_device_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sky_diagnostics ENABLE ROW LEVEL SECURITY;

-- Idempotent RLS policies (owner-only read/write via auth.uid() = user_id)
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'sky_agent_sessions',
    'sky_audio_sessions',
    'sky_commands',
    'sky_execution_steps',
    'sky_screen_sessions',
    'sky_device_status',
    'sky_diagnostics'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = tbl || '_owner_select'
    ) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (auth.uid() = user_id)', tbl || '_owner_select', tbl);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = tbl || '_owner_insert'
    ) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (auth.uid() = user_id)', tbl || '_owner_insert', tbl);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = tbl || '_owner_update'
    ) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)', tbl || '_owner_update', tbl);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND policyname = tbl || '_owner_delete'
    ) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (auth.uid() = user_id)', tbl || '_owner_delete', tbl);
    END IF;
  END LOOP;
END
$$;
