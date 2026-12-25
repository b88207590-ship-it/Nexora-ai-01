-- ============================================================================
-- NEXORA AI — Free-First Multi-Provider Image Generation System (Supabase)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe to run multiple times (idempotent). Preserves all existing tables/data.
-- ============================================================================

-- 1. User generated image records & history
CREATE TABLE IF NOT EXISTS public.image_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 4000),
  provider text NOT NULL CHECK (provider IN ('gemini', 'huggingface', 'openai', 'compatible')),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
  image_url text NOT NULL DEFAULT '',
  storage_path text NOT NULL DEFAULT '',
  aspect_ratio text NOT NULL DEFAULT '1:1' CHECK (aspect_ratio IN ('1:1', '16:9', '9:16', '4:3', '3:4')),
  quality text NOT NULL DEFAULT 'standard' CHECK (quality IN ('standard', 'hd', 'ultra')),
  style text NOT NULL DEFAULT 'photorealistic',
  mode text NOT NULL DEFAULT 'generate' CHECK (mode IN ('generate', 'edit', 'variation', 'enhance', 'remove_bg')),
  width integer NOT NULL DEFAULT 1024 CHECK (width BETWEEN 64 AND 16384),
  height integer NOT NULL DEFAULT 1024 CHECK (height BETWEEN 64 AND 16384),
  request_hash text,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_image_generations_user_created
  ON public.image_generations (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_image_generations_user_hash_created
  ON public.image_generations (user_id, request_hash, created_at DESC)
  WHERE request_hash IS NOT NULL;

ALTER TABLE public.image_generations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own image generations" ON public.image_generations;
DROP POLICY IF EXISTS "Users insert own image generations" ON public.image_generations;
DROP POLICY IF EXISTS "Users delete own image generations" ON public.image_generations;

CREATE POLICY "Users read own image generations" ON public.image_generations
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users insert own image generations" ON public.image_generations
  FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users delete own image generations" ON public.image_generations
  FOR DELETE USING (auth.uid() = user_id);

-- 2. Provider usage & observed response log (no fake quota numbers)
CREATE TABLE IF NOT EXISTS public.image_provider_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('gemini', 'huggingface', 'openai', 'compatible')),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
  request_status text NOT NULL CHECK (request_status IN ('success', 'quota_exhausted', 'rate_limit', 'auth_error', 'model_unavailable', 'timeout', 'failed')),
  http_status integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_image_provider_usage_user_created
  ON public.image_provider_usage (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_image_provider_usage_provider_created
  ON public.image_provider_usage (provider, created_at DESC);

ALTER TABLE public.image_provider_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own image provider usage" ON public.image_provider_usage;
DROP POLICY IF EXISTS "Users insert own image provider usage" ON public.image_provider_usage;

CREATE POLICY "Users read own image provider usage" ON public.image_provider_usage
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users insert own image provider usage" ON public.image_provider_usage
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- 3. Non-secret provider routing settings (NEVER store API keys in this table)
CREATE TABLE IF NOT EXISTS public.image_provider_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_name text NOT NULL UNIQUE CHECK (provider_name IN ('gemini', 'huggingface', 'openai', 'compatible')),
  enabled boolean NOT NULL DEFAULT true,
  priority integer NOT NULL DEFAULT 10 CHECK (priority BETWEEN 1 AND 100),
  model_name text NOT NULL CHECK (char_length(model_name) BETWEEN 2 AND 120),
  free_first_eligible boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.image_provider_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users read provider settings" ON public.image_provider_settings;

CREATE POLICY "Authenticated users read provider settings" ON public.image_provider_settings
  FOR SELECT TO authenticated USING (true);

-- Seed non-secret free-first routing defaults (safe to re-run)
INSERT INTO public.image_provider_settings (provider_name, enabled, priority, model_name, free_first_eligible)
VALUES
  ('gemini', true, 1, 'gemini-3.1-flash-lite-image', true),
  ('huggingface', true, 2, 'black-forest-labs/FLUX.1-schnell', true),
  ('openai', false, 3, 'gpt-image-1', false),
  ('compatible', false, 4, 'default-image', false)
ON CONFLICT (provider_name) DO NOTHING;

-- 4. Private Storage bucket for generated image binaries
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'nexora-generated-images',
  'nexora-generated-images',
  false,
  15728640,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- 5. Folder-scoped Storage RLS policies (users only access <auth.uid()>/...)
DROP POLICY IF EXISTS "Users view own image files" ON storage.objects;
DROP POLICY IF EXISTS "Users upload own image files" ON storage.objects;
DROP POLICY IF EXISTS "Users delete own image files" ON storage.objects;

CREATE POLICY "Users view own image files" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'nexora-generated-images'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Users upload own image files" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'nexora-generated-images'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Users delete own image files" ON storage.objects
  FOR DELETE USING (
    bucket_id = 'nexora-generated-images'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
