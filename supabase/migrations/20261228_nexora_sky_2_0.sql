-- ============================================================================
-- NEXORA SKY 2.0 — Autonomous Agent Backend Schema (Safe & Idempotent)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- NEVER drops, truncates, or modifies existing NEXORA AI tables or data.
-- Privacy: NEVER stores continuous screen recordings or raw microphone audio.
-- Security: Stores SHA-256 token hashes ONLY; strict auth.uid() RLS enabled.
-- ============================================================================

-- 1. sky_sessions — Continuous autonomous voice/agent sessions
CREATE TABLE IF NOT EXISTS public.sky_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'idle'
    CHECK (status IN ('off', 'starting', 'idle', 'wake_detected', 'listening', 'understanding', 'planning', 'executing', 'verifying', 'recovering', 'speaking', 'paused', 'completed', 'error')),
  active_platform text,
  language text NOT NULL DEFAULT 'en-IN',
  active_command text,
  started_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  ended_at timestamptz,
  last_error text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky2_sessions_user_started ON public.sky_sessions (user_id, started_at DESC);
ALTER TABLE public.sky_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky_sessions" ON public.sky_sessions;
CREATE POLICY "Users manage own sky_sessions" ON public.sky_sessions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 2. sky_device_connections — Paired companions & Chrome Extension bridges
CREATE TABLE IF NOT EXISTS public.sky_device_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_name text NOT NULL CHECK (char_length(device_name) BETWEEN 1 AND 120),
  platform text NOT NULL
    CHECK (platform IN ('windows', 'macos', 'linux', 'android', 'ios', 'tablet', 'chrome_extension', 'web')),
  os_version text,
  app_version text,
  token_hash text UNIQUE,
  status text NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'revoked')),
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky2_devices_user ON public.sky_device_connections (user_id, updated_at DESC);
ALTER TABLE public.sky_device_connections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky_device_connections" ON public.sky_device_connections;
CREATE POLICY "Users manage own sky_device_connections" ON public.sky_device_connections
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 3. sky_command_history — Redacted command transcripts & outcomes (no audio blobs)
CREATE TABLE IF NOT EXISTS public.sky_command_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.sky_sessions(id) ON DELETE SET NULL,
  command_text text NOT NULL CHECK (char_length(command_text) BETWEEN 1 AND 2000),
  detected_language text NOT NULL DEFAULT 'en-IN',
  source_modality text NOT NULL DEFAULT 'voice' CHECK (source_modality IN ('voice', 'text', 'shortcut')),
  spoken_response text,
  status text NOT NULL DEFAULT 'completed'
    CHECK (status IN ('queued', 'running', 'awaiting_confirmation', 'completed', 'canceled', 'failed')),
  result_summary text,
  error_message text,
  audio_stored boolean NOT NULL DEFAULT false CHECK (audio_stored = false),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky2_history_user_created ON public.sky_command_history (user_id, created_at DESC);
ALTER TABLE public.sky_command_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky_command_history" ON public.sky_command_history;
CREATE POLICY "Users manage own sky_command_history" ON public.sky_command_history
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 4. sky_agent_tasks — Multi-step autonomous plans & background tasks
CREATE TABLE IF NOT EXISTS public.sky_agent_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.sky_sessions(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.sky_device_connections(id) ON DELETE SET NULL,
  command_text text NOT NULL CHECK (char_length(command_text) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'running', 'awaiting_confirmation', 'awaiting_companion', 'paused', 'completed', 'canceled', 'failed')),
  plan_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  current_step_index integer NOT NULL DEFAULT 0,
  requires_confirmation boolean NOT NULL DEFAULT false,
  result_summary text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky2_tasks_user_created ON public.sky_agent_tasks (user_id, created_at DESC);
ALTER TABLE public.sky_agent_tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky_agent_tasks" ON public.sky_agent_tasks;
CREATE POLICY "Users manage own sky_agent_tasks" ON public.sky_agent_tasks
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 5. sky_execution_logs — Step-level audit trail (no secrets, tokens, or screenshots)
CREATE TABLE IF NOT EXISTS public.sky_execution_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.sky_sessions(id) ON DELETE CASCADE,
  task_id uuid REFERENCES public.sky_agent_tasks(id) ON DELETE SET NULL,
  step_id text,
  action_type text NOT NULL,
  target_device text,
  target_label text NOT NULL DEFAULT '',
  sensitive boolean NOT NULL DEFAULT false,
  approval_status text NOT NULL DEFAULT 'auto_allowed'
    CHECK (approval_status IN ('auto_allowed', 'pending', 'approved', 'denied', 'blocked')),
  execution_status text NOT NULL DEFAULT 'queued'
    CHECK (execution_status IN ('queued', 'running', 'verifying', 'completed', 'failed', 'skipped', 'canceled', 'blocked')),
  message text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky2_logs_user_created ON public.sky_execution_logs (user_id, created_at DESC);
ALTER TABLE public.sky_execution_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own sky_execution_logs" ON public.sky_execution_logs;
DROP POLICY IF EXISTS "Users insert own sky_execution_logs" ON public.sky_execution_logs;
CREATE POLICY "Users read own sky_execution_logs" ON public.sky_execution_logs
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own sky_execution_logs" ON public.sky_execution_logs
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 6. sky_user_preferences — Per-user voice, wake-word, language & orb preferences
CREATE TABLE IF NOT EXISTS public.sky_user_preferences (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  sky_enabled boolean NOT NULL DEFAULT false,
  wake_word_enabled boolean NOT NULL DEFAULT false,
  wake_phrase text NOT NULL DEFAULT 'Hey Nexora',
  preferred_language text NOT NULL DEFAULT 'auto',
  voice_feedback_enabled boolean NOT NULL DEFAULT true,
  floating_orb_enabled boolean NOT NULL DEFAULT true,
  auto_collapse_panel boolean NOT NULL DEFAULT true,
  retain_audio boolean NOT NULL DEFAULT false CHECK (retain_audio = false),
  retain_screen_frames boolean NOT NULL DEFAULT false CHECK (retain_screen_frames = false),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sky_user_preferences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky_user_preferences" ON public.sky_user_preferences;
CREATE POLICY "Users manage own sky_user_preferences" ON public.sky_user_preferences
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 7. sky_permissions — Explicit granular safety & automation permissions
CREATE TABLE IF NOT EXISTS public.sky_permissions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  voice_control boolean NOT NULL DEFAULT true,
  screen_awareness boolean NOT NULL DEFAULT false,
  browser_control boolean NOT NULL DEFAULT true,
  desktop_control boolean NOT NULL DEFAULT false,
  mobile_control boolean NOT NULL DEFAULT false,
  whatsapp_prepare boolean NOT NULL DEFAULT true,
  instagram_automation boolean NOT NULL DEFAULT false,
  confirm_before_send boolean NOT NULL DEFAULT true,
  confirm_before_publish boolean NOT NULL DEFAULT true,
  confirm_before_delete boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sky_permissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky_permissions" ON public.sky_permissions;
CREATE POLICY "Users manage own sky_permissions" ON public.sky_permissions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
