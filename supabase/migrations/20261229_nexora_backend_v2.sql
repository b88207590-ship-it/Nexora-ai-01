-- =============================================================================
-- NEXORA AI — Advanced Backend Intelligence Expansion V2 (Additive Migration)
-- Adds owner-isolated tables, indexes, and strict RLS for all 10 V2 systems:
--   1. Adaptive Intelligence profiles & feedback
--   2. Knowledge Acquisition sources
--   3. Source Intelligence provenance & claims
--   4. Decision Policy versions & decision audit logs
--   5. Event Intelligence log (idempotency-enforced)
--   6. AI Resource Governor usage ledger
--   7. Self-Diagnostic records (admin/service-role only)
--   8. Continuity & Recovery snapshots + migration registry
-- =============================================================================

create extension if not exists pgcrypto;

-- 1. Adaptive Intelligence: versioned user-approved preference profiles
create table if not exists public.nexora_v2_adaptive_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  version integer not null,
  response_format text not null default 'balanced',
  preferred_language text not null default 'auto',
  tone text not null default 'warm',
  approved_preferences jsonb not null default '[]'::jsonb,
  note text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, version)
);
create index if not exists idx_nexora_v2_adaptive_user
  on public.nexora_v2_adaptive_profiles (user_id, version desc);

create table if not exists public.nexora_v2_feedback_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  strategy_key text not null,
  succeeded boolean not null,
  rating smallint check (rating is null or (rating >= 1 and rating <= 5)),
  feedback_note text,
  created_at timestamptz not null default now()
);
create index if not exists idx_nexora_v2_feedback_user
  on public.nexora_v2_feedback_events (user_id, created_at desc);

-- 2. Knowledge Acquisition: authorized document index with dedupe hash & freshness
create table if not exists public.nexora_v2_knowledge_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  source_label text not null,
  source_url text,
  content_hash text not null,
  content_preview text not null default '',
  structured_facts jsonb not null default '[]'::jsonb,
  freshness_days integer not null default 30 check (freshness_days >= 1 and freshness_days <= 365),
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, content_hash)
);
create index if not exists idx_nexora_v2_knowledge_user
  on public.nexora_v2_knowledge_sources (user_id, updated_at desc);

-- 3. Source Intelligence: provenance & reliability references
create table if not exists public.nexora_v2_source_claims (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_url text,
  source_title text not null,
  claim text not null,
  kind text not null check (kind in ('verified_fact', 'reported_claim', 'assumption')),
  reliability_score numeric(3,2) not null default 0.45 check (reliability_score >= 0 and reliability_score <= 1),
  retrieved_at timestamptz not null default now()
);
create index if not exists idx_nexora_v2_source_claims_user
  on public.nexora_v2_source_claims (user_id, retrieved_at desc);

-- 4. Decision Policy versions & audit logs
create table if not exists public.nexora_v2_policy_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  version integer not null,
  max_auto_risk text not null default 'low' check (max_auto_risk in ('low', 'medium')),
  block_unknown_tools boolean not null default true,
  reason text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, version)
);

create table if not exists public.nexora_v2_decision_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  policy_version integer not null,
  action_summary text not null,
  decision text not null check (decision in ('allow', 'require_confirmation', 'block')),
  risk_level text not null check (risk_level in ('low', 'medium', 'high', 'critical')),
  reasons jsonb not null default '[]'::jsonb,
  decided_at timestamptz not null default now()
);
create index if not exists idx_nexora_v2_decisions_user
  on public.nexora_v2_decision_logs (user_id, decided_at desc);

-- 5. Event Intelligence log with per-owner idempotency key
create table if not exists public.nexora_v2_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null,
  event_type text not null check (event_type in ('schedule', 'database', 'task_complete', 'webhook', 'file_upload', 'notification')),
  topic text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null check (status in ('processed', 'failed', 'duplicate')),
  attempts smallint not null default 1,
  error_message text,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (user_id, idempotency_key)
);
create index if not exists idx_nexora_v2_events_user
  on public.nexora_v2_events (user_id, created_at desc);

-- 6. AI Resource Governor usage ledger
create table if not exists public.nexora_v2_usage_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider_class text not null check (provider_class in ('primary', 'secondary', 'tertiary')),
  model_tier text not null check (model_tier in ('economical', 'standard', 'reasoning')),
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  latency_ms integer not null default 0 check (latency_ms >= 0),
  estimated_cost_usd numeric(10,5),
  pricing_verified boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_nexora_v2_usage_user_day
  on public.nexora_v2_usage_ledger (user_id, created_at desc);

-- 7. Self-Diagnostic records (strictly service-role / admin only; zero public reads)
create table if not exists public.nexora_v2_diagnostic_records (
  id uuid primary key default gen_random_uuid(),
  severity text not null check (severity in ('info', 'warn', 'critical')),
  component text not null check (component in ('ai_router', 'database', 'integration', 'workflow', 'runtime')),
  message text not null,
  latency_ms integer,
  retry_recommended boolean not null default false,
  admin_notified boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_nexora_v2_diag_created
  on public.nexora_v2_diagnostic_records (created_at desc);

-- 8. Continuity & Recovery backup metadata & migration registry
create table if not exists public.nexora_v2_backup_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null,
  version integer not null,
  sha256 text not null,
  size_bytes bigint not null default 0,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, version)
);
create index if not exists idx_nexora_v2_backups_user
  on public.nexora_v2_backup_snapshots (user_id, version desc);

create table if not exists public.nexora_v2_migration_registry (
  name text primary key,
  applied_note text not null default '',
  tracked_at timestamptz not null default now()
);

-- Enable Row Level Security on ALL V2 tables
alter table public.nexora_v2_adaptive_profiles enable row level security;
alter table public.nexora_v2_feedback_events enable row level security;
alter table public.nexora_v2_knowledge_sources enable row level security;
alter table public.nexora_v2_source_claims enable row level security;
alter table public.nexora_v2_policy_versions enable row level security;
alter table public.nexora_v2_decision_logs enable row level security;
alter table public.nexora_v2_events enable row level security;
alter table public.nexora_v2_usage_ledger enable row level security;
alter table public.nexora_v2_diagnostic_records enable row level security;
alter table public.nexora_v2_backup_snapshots enable row level security;
alter table public.nexora_v2_migration_registry enable row level security;

-- Owner-only RLS policies for user-scoped tables
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'nexora_v2_adaptive_profiles',
    'nexora_v2_feedback_events',
    'nexora_v2_knowledge_sources',
    'nexora_v2_source_claims',
    'nexora_v2_policy_versions',
    'nexora_v2_decision_logs',
    'nexora_v2_events',
    'nexora_v2_usage_ledger',
    'nexora_v2_backup_snapshots'
  ] loop
    execute format('drop policy if exists "%s_owner_all" on public.%I', tbl, tbl);
    execute format(
      'create policy "%s_owner_all" on public.%I for all using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      tbl,
      tbl
    );
  end loop;
end $$;

-- No anon/authenticated policies on nexora_v2_diagnostic_records or
-- nexora_v2_migration_registry: accessible strictly via server-side service role.
-- Retention guideline: prune diagnostic/usage/event rows older than 90 days via scheduled job.
