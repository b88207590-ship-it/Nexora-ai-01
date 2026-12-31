-- Additive, non-breaking migration for NEXORA AI Voice Personality Settings & AI Model Registry

create table if not exists public.user_voice_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  personality_id text not null default 'nova',
  provider_voice_id text not null default 'Zephyr',
  speech_speed real not null default 1.0,
  speech_volume real not null default 1.0,
  mood_mode text not null default 'auto',
  manual_mood text not null default 'neutral',
  preferred_language text not null default 'auto',
  updated_at timestamptz not null default now()
);

alter table public.user_voice_settings enable row level security;

drop policy if exists "user_voice_settings_own_row" on public.user_voice_settings;
create policy "user_voice_settings_own_row"
  on public.user_voice_settings
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.ai_model_registry (
  provider_id text not null,
  model_id text not null,
  display_name text not null,
  status text not null default 'discovered',
  capabilities text[] not null default array['text'],
  last_seen_at timestamptz not null default now(),
  last_verified_at timestamptz,
  primary key (provider_id, model_id)
);

alter table public.ai_model_registry enable row level security;

drop policy if exists "ai_model_registry_service_only" on public.ai_model_registry;
create policy "ai_model_registry_service_only"
  on public.ai_model_registry
  for all
  using (false)
  with check (false);
