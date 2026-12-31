-- Additive, non-breaking migration for NEXORA AI Historical Chat Import metadata
-- Preserves all existing tables, rows, and RLS policies.

alter table if exists public.conversation_history
  add column if not exists source_format text default 'live_chat',
  add column if not exists project_name text,
  add column if not exists external_id text,
  add column if not exists import_hash text,
  add column if not exists imported_at timestamptz;

create unique index if not exists idx_conversation_history_user_import_hash
  on public.conversation_history (user_id, import_hash)
  where import_hash is not null;

create index if not exists idx_conversation_history_project_name
  on public.conversation_history (user_id, project_name)
  where project_name is not null;

alter table if exists public.user_memories
  add column if not exists project_name text,
  add column if not exists evidence_quote text;

create index if not exists idx_user_memories_project_name
  on public.user_memories (user_id, project_name)
  where project_name is not null;
