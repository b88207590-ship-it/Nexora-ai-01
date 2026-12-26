-- ============================================================================
-- NEXORA SKY — Real-Time Computer Control Backend Schema (Safe & Idempotent)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- NEVER drops, truncates, or modifies existing NEXORA AI tables or data.
-- Privacy: NEVER stores continuous screen recordings or microphone audio.
-- Security: Stores SHA-256 device token hashes ONLY; RLS enabled on all tables.
-- ============================================================================

-- 1. Registered Desktop Companion Devices (Windows 10/11 first, macOS ready)
CREATE TABLE IF NOT EXISTS public.nexora_sky_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_name text NOT NULL CHECK (char_length(device_name) BETWEEN 1 AND 120),
  platform text NOT NULL DEFAULT 'windows' CHECK (platform IN ('windows', 'macos', 'linux')),
  os_version text,
  app_version text,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'revoked')),
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky_devices_user ON public.nexora_sky_devices (user_id, updated_at DESC);
ALTER TABLE public.nexora_sky_devices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own sky devices" ON public.nexora_sky_devices;
DROP POLICY IF EXISTS "Users update own sky devices" ON public.nexora_sky_devices;
DROP POLICY IF EXISTS "Users delete own sky devices" ON public.nexora_sky_devices;
CREATE POLICY "Users read own sky devices" ON public.nexora_sky_devices FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users update own sky devices" ON public.nexora_sky_devices FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own sky devices" ON public.nexora_sky_devices FOR DELETE USING (auth.uid() = user_id);

-- 2. Ephemeral Session Metadata (NO video/audio blobs retained)
CREATE TABLE IF NOT EXISTS public.nexora_sky_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id uuid REFERENCES public.nexora_sky_devices(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('idle', 'active', 'paused', 'stopped', 'emergency_stopped')),
  screen_source text NOT NULL DEFAULT 'none'
    CHECK (screen_source IN ('none', 'companion', 'browser_share')),
  started_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  ended_at timestamptz,
  summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky_sessions_user_started ON public.nexora_sky_sessions (user_id, started_at DESC);
ALTER TABLE public.nexora_sky_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky sessions" ON public.nexora_sky_sessions;
CREATE POLICY "Users manage own sky sessions" ON public.nexora_sky_sessions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 3. Planned & Executed Computer Control Tasks
CREATE TABLE IF NOT EXISTS public.nexora_sky_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES public.nexora_sky_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  command_text text NOT NULL CHECK (char_length(command_text) BETWEEN 1 AND 2000),
  source_modality text NOT NULL DEFAULT 'text' CHECK (source_modality IN ('text', 'voice')),
  detected_language text,
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'awaiting_approval', 'awaiting_companion', 'running', 'paused', 'completed', 'failed', 'canceled')),
  plan_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  result_summary text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky_tasks_user_created ON public.nexora_sky_tasks (user_id, created_at DESC);
ALTER TABLE public.nexora_sky_tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky tasks" ON public.nexora_sky_tasks;
CREATE POLICY "Users manage own sky tasks" ON public.nexora_sky_tasks
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 4. Allowlisted Action Audit Logs (NO raw passwords, tokens, or screenshots)
CREATE TABLE IF NOT EXISTS public.nexora_sky_action_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid REFERENCES public.nexora_sky_sessions(id) ON DELETE CASCADE,
  task_id uuid REFERENCES public.nexora_sky_tasks(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action_type text NOT NULL,
  target_label text NOT NULL DEFAULT '',
  sensitive boolean NOT NULL DEFAULT false,
  approval_status text NOT NULL DEFAULT 'auto_allowed'
    CHECK (approval_status IN ('auto_allowed', 'pending', 'approved', 'denied', 'blocked')),
  execution_status text NOT NULL DEFAULT 'queued'
    CHECK (execution_status IN ('queued', 'sent', 'completed', 'failed', 'skipped', 'blocked')),
  message text NOT NULL DEFAULT '',
  cursor_x numeric,
  cursor_y numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sky_action_logs_user_created ON public.nexora_sky_action_logs (user_id, created_at DESC);
ALTER TABLE public.nexora_sky_action_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own sky action logs" ON public.nexora_sky_action_logs;
DROP POLICY IF EXISTS "Users insert own sky action logs" ON public.nexora_sky_action_logs;
CREATE POLICY "Users read own sky action logs" ON public.nexora_sky_action_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own sky action logs" ON public.nexora_sky_action_logs FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 5. Per-User Granular Permission Grants
CREATE TABLE IF NOT EXISTS public.nexora_sky_permissions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  voice_control boolean NOT NULL DEFAULT true,
  screen_understanding boolean NOT NULL DEFAULT true,
  mouse_control boolean NOT NULL DEFAULT true,
  keyboard_control boolean NOT NULL DEFAULT true,
  browser_automation boolean NOT NULL DEFAULT true,
  file_management boolean NOT NULL DEFAULT true,
  desktop_app_control boolean NOT NULL DEFAULT true,
  ask_before_sensitive boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.nexora_sky_permissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky permissions" ON public.nexora_sky_permissions;
CREATE POLICY "Users manage own sky permissions" ON public.nexora_sky_permissions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 6. Per-User NEXORA SKY Settings (Safe default: enabled = false)
CREATE TABLE IF NOT EXISTS public.nexora_sky_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  auto_start_on_open boolean NOT NULL DEFAULT false,
  live_action_visualization boolean NOT NULL DEFAULT true,
  retain_screen_frames boolean NOT NULL DEFAULT false,
  retain_voice_audio boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.nexora_sky_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own sky settings" ON public.nexora_sky_settings;
CREATE POLICY "Users manage own sky settings" ON public.nexora_sky_settings
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
