-- ============================================================================
-- NEXORA AI — Phase 1: Persistent Autonomous Agent System (Supabase PostgreSQL)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe to run multiple times (idempotent). Preserves all existing tables/data.
-- ============================================================================

-- 1. Top-level Autonomous Agent Tasks
CREATE TABLE IF NOT EXISTS public.agent_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  goal text NOT NULL CHECK (char_length(goal) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'awaiting_approval', 'completed', 'failed', 'canceled')),
  provider_used text,
  model_used text,
  current_step_index integer NOT NULL DEFAULT 0 CHECK (current_step_index >= 0),
  total_steps integer NOT NULL DEFAULT 0 CHECK (total_steps >= 0),
  result_summary text,
  error_message text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_user_created
  ON public.agent_tasks (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_active_status
  ON public.agent_tasks (status, updated_at ASC)
  WHERE status IN ('pending', 'running', 'awaiting_approval');

-- 2. Ordered Steps per Agent Task
CREATE TABLE IF NOT EXISTS public.agent_task_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  step_index integer NOT NULL CHECK (step_index >= 0),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 240),
  tool_name text NOT NULL CHECK (
    tool_name IN (
      'web_search',
      'weather_lookup',
      'news_digest',
      'market_snapshot',
      'synthesize',
      'save_memory',
      'external_action'
    )
  ),
  tool_input jsonb NOT NULL DEFAULT '{}'::jsonb,
  requires_approval boolean NOT NULL DEFAULT false,
  permission_scope text NOT NULL DEFAULT 'read'
    CHECK (permission_scope IN ('read', 'memory_write', 'external_action')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'awaiting_approval', 'completed', 'rejected', 'failed', 'skipped')),
  output_summary text,
  output_data jsonb,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, step_index)
);

CREATE INDEX IF NOT EXISTS idx_agent_task_steps_task
  ON public.agent_task_steps (task_id, step_index ASC);

-- 3. Explicit User Approval Records for Sensitive Actions
CREATE TABLE IF NOT EXISTS public.agent_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  step_id uuid NOT NULL REFERENCES public.agent_task_steps(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action_title text NOT NULL,
  permission_scope text NOT NULL CHECK (permission_scope IN ('memory_write', 'external_action')),
  proposed_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (step_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_approvals_user_pending
  ON public.agent_approvals (user_id, created_at DESC)
  WHERE status = 'pending';

-- 4. Append-Only Execution Audit Logs
CREATE TABLE IF NOT EXISTS public.agent_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.agent_tasks(id) ON DELETE CASCADE,
  step_id uuid REFERENCES public.agent_task_steps(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_logs_task_created
  ON public.agent_logs (task_id, created_at ASC);

-- 5. Row Level Security (strict owner isolation on every table)
ALTER TABLE public.agent_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_task_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own agent tasks" ON public.agent_tasks;
DROP POLICY IF EXISTS "Users create own agent tasks" ON public.agent_tasks;
DROP POLICY IF EXISTS "Users update own agent tasks" ON public.agent_tasks;
DROP POLICY IF EXISTS "Users delete own agent tasks" ON public.agent_tasks;
CREATE POLICY "Users read own agent tasks" ON public.agent_tasks FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users create own agent tasks" ON public.agent_tasks FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own agent tasks" ON public.agent_tasks FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own agent tasks" ON public.agent_tasks FOR DELETE USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users read own agent steps" ON public.agent_task_steps;
DROP POLICY IF EXISTS "Users create own agent steps" ON public.agent_task_steps;
DROP POLICY IF EXISTS "Users update own agent steps" ON public.agent_task_steps;
CREATE POLICY "Users read own agent steps" ON public.agent_task_steps FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users create own agent steps" ON public.agent_task_steps FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own agent steps" ON public.agent_task_steps FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users read own agent approvals" ON public.agent_approvals;
DROP POLICY IF EXISTS "Users create own agent approvals" ON public.agent_approvals;
DROP POLICY IF EXISTS "Users update own agent approvals" ON public.agent_approvals;
CREATE POLICY "Users read own agent approvals" ON public.agent_approvals FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users create own agent approvals" ON public.agent_approvals FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own agent approvals" ON public.agent_approvals FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users read own agent logs" ON public.agent_logs;
DROP POLICY IF EXISTS "Users create own agent logs" ON public.agent_logs;
CREATE POLICY "Users read own agent logs" ON public.agent_logs FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users create own agent logs" ON public.agent_logs FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 6. Keep updated_at current on agent_tasks
CREATE OR REPLACE FUNCTION public.nexora_touch_agent_task_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agent_tasks_updated_at ON public.agent_tasks;
CREATE TRIGGER trg_agent_tasks_updated_at
  BEFORE UPDATE ON public.agent_tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.nexora_touch_agent_task_updated_at();
