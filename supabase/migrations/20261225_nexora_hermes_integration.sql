-- ============================================================================
-- NEXORA AI — Hermes Agent Full Integration Migration (Safe & Idempotent)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- NEVER drops, truncates, or replaces existing tables or user data.
-- Reuses: profiles, user_memories, conversation_history, conversation_messages,
--   project_memory, knowledge_base, learned_skills, skill_versions,
--   agent_tasks, agent_task_steps, agent_approvals, agent_logs,
--   user_activity_logs, user_login_history, image_generations.
-- ============================================================================

-- 1. Extend existing learned_skills safely with enable/disable, trust level, and history
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'learned_skills'
  ) THEN
    ALTER TABLE public.learned_skills
      ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS trust_level text NOT NULL DEFAULT 'unverified'
        CHECK (trust_level IN ('unverified', 'user_approved', 'system_verified')),
      ADD COLUMN IF NOT EXISTS execution_history jsonb NOT NULL DEFAULT '[]'::jsonb;
  END IF;
END $$;

-- 2. Hermes External Runtime Metadata (NO API keys stored here — secrets stay in server env)
CREATE TABLE IF NOT EXISTS public.hermes_runtime_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'Primary Hermes Runtime' CHECK (char_length(label) BETWEEN 1 AND 120),
  endpoint_url text,
  status text NOT NULL DEFAULT 'NEEDS CONFIGURATION'
    CHECK (status IN ('CONNECTED', 'DISCONNECTED', 'NEEDS CONFIGURATION', 'FAILED')),
  discovered_models jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, label)
);
ALTER TABLE public.hermes_runtime_configs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own hermes config" ON public.hermes_runtime_configs;
CREATE POLICY "Users manage own hermes config" ON public.hermes_runtime_configs
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 3. Multi-Agent Per-User Configuration (8 specialized roles)
CREATE TABLE IF NOT EXISTS public.agent_configurations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id text NOT NULL CHECK (
    agent_id IN (
      'research',
      'coding',
      'memory',
      'planning',
      'execution',
      'security',
      'image_generation',
      'data_analysis'
    )
  ),
  enabled boolean NOT NULL DEFAULT true,
  provider_preference text NOT NULL DEFAULT 'auto'
    CHECK (provider_preference IN ('auto', 'gemini', 'openai', 'anthropic', 'hermes')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_configs_user ON public.agent_configurations (user_id);
ALTER TABLE public.agent_configurations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own agent configs" ON public.agent_configurations;
CREATE POLICY "Users manage own agent configs" ON public.agent_configurations
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 4. Multi-Agent Collaboration Runs & Logs
CREATE TABLE IF NOT EXISTS public.multi_agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  goal text NOT NULL CHECK (char_length(goal) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'RUNNING'
    CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED', 'NEEDS CONFIGURATION', 'CANCELED')),
  selected_agents jsonb NOT NULL DEFAULT '[]'::jsonb,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  security_verdict text CHECK (security_verdict IN ('APPROVED', 'NEEDS_REVIEW', 'BLOCKED')),
  final_summary text,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_multi_agent_runs_user_started
  ON public.multi_agent_runs (user_id, started_at DESC);
ALTER TABLE public.multi_agent_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own multi agent runs" ON public.multi_agent_runs;
DROP POLICY IF EXISTS "Users insert own multi agent runs" ON public.multi_agent_runs;
DROP POLICY IF EXISTS "Users update own multi agent runs" ON public.multi_agent_runs;
CREATE POLICY "Users read own multi agent runs" ON public.multi_agent_runs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own multi agent runs" ON public.multi_agent_runs FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own multi agent runs" ON public.multi_agent_runs FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.multi_agent_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.multi_agent_runs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_multi_agent_logs_run ON public.multi_agent_logs (run_id, created_at ASC);
ALTER TABLE public.multi_agent_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own multi agent logs" ON public.multi_agent_logs;
DROP POLICY IF EXISTS "Users insert own multi agent logs" ON public.multi_agent_logs;
CREATE POLICY "Users read own multi agent logs" ON public.multi_agent_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own multi agent logs" ON public.multi_agent_logs FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 5. Backend-Side MCP Servers, Discovered Tools & Execution Audit Logs
-- Stores secret_env_name POINTER only — NEVER plaintext tokens or keys!
CREATE TABLE IF NOT EXISTS public.mcp_servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  endpoint_url text NOT NULL,
  secret_env_name text,
  status text NOT NULL DEFAULT 'DISCONNECTED'
    CHECK (status IN ('CONNECTED', 'DISCONNECTED', 'FAILED', 'NEEDS CONFIGURATION')),
  protocol_version text,
  server_info_name text,
  last_error text,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_user ON public.mcp_servers (user_id, updated_at DESC);
ALTER TABLE public.mcp_servers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own mcp servers" ON public.mcp_servers;
CREATE POLICY "Users manage own mcp servers" ON public.mcp_servers
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.mcp_tools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES public.mcp_servers(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tool_name text NOT NULL CHECK (char_length(tool_name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  permission text NOT NULL DEFAULT 'ask_approval'
    CHECK (permission IN ('allow', 'ask_approval', 'deny')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, tool_name)
);
CREATE INDEX IF NOT EXISTS idx_mcp_tools_server ON public.mcp_tools (server_id);
ALTER TABLE public.mcp_tools ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own mcp tools" ON public.mcp_tools;
CREATE POLICY "Users manage own mcp tools" ON public.mcp_tools
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.mcp_tool_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id uuid REFERENCES public.mcp_servers(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('COMPLETED', 'FAILED', 'DENIED')),
  duration_ms integer NOT NULL DEFAULT 0,
  summary text NOT NULL DEFAULT '',
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mcp_exec_user_created
  ON public.mcp_tool_executions (user_id, created_at DESC);
ALTER TABLE public.mcp_tool_executions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own mcp executions" ON public.mcp_tool_executions;
DROP POLICY IF EXISTS "Users insert own mcp executions" ON public.mcp_tool_executions;
CREATE POLICY "Users read own mcp executions" ON public.mcp_tool_executions FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users insert own mcp executions" ON public.mcp_tool_executions FOR INSERT WITH CHECK (auth.uid() = user_id);
