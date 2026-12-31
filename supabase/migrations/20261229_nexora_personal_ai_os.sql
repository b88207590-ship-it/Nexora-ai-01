-- =============================================================================
-- NEXORA AI — Personal AI Operating System (Additive, Idempotent Migration)
-- Adds owner-isolated tables for backend mission orchestration, reusable
-- workflows, user permissions, security events, file intelligence index, and
-- project decisions with strict Row Level Security (auth.uid() = user_id).
-- =============================================================================

create extension if not exists pgcrypto;

-- 1. Unified Mission State (user-facing progress only; never stores internal prompts/keys)
create table if not exists public.nexora_os_missions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  goal text not null,
  status text not null default 'running'
    check (status in ('running', 'awaiting_approval', 'completed', 'failed', 'canceled')),
  progress_percent integer not null default 0 check (progress_percent >= 0 and progress_percent <= 100),
  steps_json jsonb not null default '[]'::jsonb,
  pending_approval_json jsonb,
  answer text,
  verification_note text,
  citations_json jsonb not null default '[]'::jsonb,
  error_message text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_nexora_os_missions_user_updated
  on public.nexora_os_missions (user_id, updated_at desc);

-- 2. Reusable Workflow Automation Definitions & Schedules
create table if not exists public.nexora_os_workflows (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  schedule_cron text,
  steps_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_nexora_os_workflows_user
  on public.nexora_os_workflows (user_id, updated_at desc);

-- 3. Workflow Execution History & Checkpoints
create table if not exists public.nexora_os_workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references public.nexora_os_workflows(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  goal_input text not null,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'awaiting_approval', 'completed', 'failed', 'canceled')),
  current_step_index integer not null default 0,
  step_results_json jsonb not null default '[]'::jsonb,
  approval_decision text check (approval_decision in ('pending', 'approved', 'denied')),
  final_summary text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists idx_nexora_os_workflow_runs_user
  on public.nexora_os_workflow_runs (user_id, started_at desc);

-- 4. Per-User Autonomous Permission Policies
create table if not exists public.nexora_os_permissions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  auto_allow_read_only boolean not null default true,
  auto_allow_public_urls boolean not null default true,
  require_confirm_message boolean not null default true,
  require_confirm_call boolean not null default true,
  require_confirm_payment boolean not null default true,
  require_confirm_delete boolean not null default true,
  require_confirm_publish boolean not null default true,
  require_confirm_settings boolean not null default true,
  require_confirm_sensitive_data boolean not null default true,
  require_confirm_memory_write boolean not null default true,
  updated_at timestamptz not null default now()
);

-- 5. Security Guardian Audit Log (redacted summaries only)
create table if not exists public.nexora_os_security_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('url', 'file', 'action', 'permission', 'sandbox')),
  severity text not null check (severity in ('info', 'warn', 'critical')),
  outcome text not null check (outcome in ('allowed', 'confirmation_required', 'blocked', 'denied')),
  summary text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_nexora_os_security_events_user
  on public.nexora_os_security_events (user_id, created_at desc);

-- 6. Universal File Intelligence Index (summaries & structured facts, no raw secrets)
create table if not exists public.nexora_os_file_index (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_name text not null,
  detected_type text not null,
  size_bytes bigint not null default 0,
  summary text not null default '',
  structured_info_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_nexora_os_file_index_user
  on public.nexora_os_file_index (user_id, created_at desc);

-- 7. Important Decisions & Project Relationships (Smart Memory Graph extension)
create table if not exists public.nexora_os_decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_ref text,
  title text not null,
  rationale text not null default '',
  status text not null default 'active' check (status in ('active', 'superseded', 'reverted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_nexora_os_decisions_user
  on public.nexora_os_decisions (user_id, updated_at desc);

-- Enable Row Level Security on all new tables
alter table public.nexora_os_missions enable row level security;
alter table public.nexora_os_workflows enable row level security;
alter table public.nexora_os_workflow_runs enable row level security;
alter table public.nexora_os_permissions enable row level security;
alter table public.nexora_os_security_events enable row level security;
alter table public.nexora_os_file_index enable row level security;
alter table public.nexora_os_decisions enable row level security;

-- Owner-only RLS policies (idempotent drop+create)
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'nexora_os_missions',
    'nexora_os_workflows',
    'nexora_os_workflow_runs',
    'nexora_os_permissions',
    'nexora_os_security_events',
    'nexora_os_file_index',
    'nexora_os_decisions'
  ] loop
    execute format('drop policy if exists "%s_owner_all" on public.%I', tbl, tbl);
    execute format(
      'create policy "%s_owner_all" on public.%I for all using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      tbl,
      tbl
    );
  end loop;
end $$;

-- Updated-at trigger helper
create or replace function public.nexora_os_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_nexora_os_missions_updated on public.nexora_os_missions;
create trigger trg_nexora_os_missions_updated
  before update on public.nexora_os_missions
  for each row execute function public.nexora_os_touch_updated_at();

drop trigger if exists trg_nexora_os_workflows_updated on public.nexora_os_workflows;
create trigger trg_nexora_os_workflows_updated
  before update on public.nexora_os_workflows
  for each row execute function public.nexora_os_touch_updated_at();

drop trigger if exists trg_nexora_os_workflow_runs_updated on public.nexora_os_workflow_runs;
create trigger trg_nexora_os_workflow_runs_updated
  before update on public.nexora_os_workflow_runs
  for each row execute function public.nexora_os_touch_updated_at();

drop trigger if exists trg_nexora_os_permissions_updated on public.nexora_os_permissions;
create trigger trg_nexora_os_permissions_updated
  before update on public.nexora_os_permissions
  for each row execute function public.nexora_os_touch_updated_at();

drop trigger if exists trg_nexora_os_decisions_updated on public.nexora_os_decisions;
create trigger trg_nexora_os_decisions_updated
  before update on public.nexora_os_decisions
  for each row execute function public.nexora_os_touch_updated_at();
