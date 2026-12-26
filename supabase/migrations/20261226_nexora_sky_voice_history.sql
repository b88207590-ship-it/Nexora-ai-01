-- NEXORA SKY — Universal Autonomous Voice Assistant History
-- Stores voice interaction transcripts and task execution metadata per authenticated user.
-- Raw microphone audio is NEVER stored by default (audio_stored = false).

create table if not exists public.nexora_sky_voice_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  command_text text not null,
  recognized_speech text not null,
  ai_response text not null default '',
  task_name text not null,
  execution_steps jsonb not null default '[]'::jsonb,
  tool_used text not null default 'assistant',
  language text not null default 'en-US',
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  status text not null check (
    status in ('running', 'awaiting_confirmation', 'completed', 'stopped', 'failed')
  ),
  error_message text,
  result_summary text,
  platform_info text,
  audio_stored boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_nexora_sky_voice_history_user_created
  on public.nexora_sky_voice_history (user_id, created_at desc);

create index if not exists idx_nexora_sky_voice_history_search
  on public.nexora_sky_voice_history
  using gin (to_tsvector('simple', coalesce(command_text, '') || ' ' || coalesce(task_name, '') || ' ' || coalesce(ai_response, '')));

alter table public.nexora_sky_voice_history enable row level security;

drop policy if exists "Users read own voice history" on public.nexora_sky_voice_history;
create policy "Users read own voice history"
  on public.nexora_sky_voice_history
  for select
  using (auth.uid() = user_id);

drop policy if exists "Users insert own voice history" on public.nexora_sky_voice_history;
create policy "Users insert own voice history"
  on public.nexora_sky_voice_history
  for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users update own voice history" on public.nexora_sky_voice_history;
create policy "Users update own voice history"
  on public.nexora_sky_voice_history
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users delete own voice history" on public.nexora_sky_voice_history;
create policy "Users delete own voice history"
  on public.nexora_sky_voice_history
  for delete
  using (auth.uid() = user_id);
