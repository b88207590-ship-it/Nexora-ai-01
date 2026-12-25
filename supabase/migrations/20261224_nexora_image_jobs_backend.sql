-- ============================================================================
-- NEXORA AI — Backend-Only Image Discovery & Generation Job Queue (Supabase)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe to run multiple times (idempotent). Preserves all existing tables/data.
-- ============================================================================

-- 1. Extend image_generations to cover free photo discovery & job tracking
ALTER TABLE public.image_generations
  DROP CONSTRAINT IF EXISTS image_generations_provider_check;

ALTER TABLE public.image_generations
  ADD CONSTRAINT image_generations_provider_check
  CHECK (provider IN ('gemini', 'huggingface', 'pollinations', 'free_photo', 'openai', 'compatible'));

ALTER TABLE public.image_generations
  DROP CONSTRAINT IF EXISTS image_generations_mode_check;

ALTER TABLE public.image_generations
  ADD CONSTRAINT image_generations_mode_check
  CHECK (mode IN ('generate', 'edit', 'variation', 'enhance', 'remove_bg', 'search'));

ALTER TABLE public.image_generations
  DROP CONSTRAINT IF EXISTS image_generations_status_check;

ALTER TABLE public.image_generations
  ADD CONSTRAINT image_generations_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'failed'));

ALTER TABLE public.image_generations
  ADD COLUMN IF NOT EXISTS source_label text,
  ADD COLUMN IF NOT EXISTS license text,
  ADD COLUMN IF NOT EXISTS photo_url text,
  ADD COLUMN IF NOT EXISTS query_used text,
  ADD COLUMN IF NOT EXISTS job_id uuid;

-- 2. Extend image_provider_usage & image_provider_settings constraints
ALTER TABLE public.image_provider_usage
  DROP CONSTRAINT IF EXISTS image_provider_usage_provider_check;

ALTER TABLE public.image_provider_usage
  ADD CONSTRAINT image_provider_usage_provider_check
  CHECK (provider IN ('gemini', 'huggingface', 'pollinations', 'free_photo', 'openai', 'compatible'));

ALTER TABLE public.image_provider_settings
  DROP CONSTRAINT IF EXISTS image_provider_settings_provider_name_check;

ALTER TABLE public.image_provider_settings
  ADD CONSTRAINT image_provider_settings_provider_name_check
  CHECK (provider_name IN ('gemini', 'huggingface', 'pollinations', 'free_photo', 'openai', 'compatible'));

INSERT INTO public.image_provider_settings (provider_name, enabled, priority, model_name, free_first_eligible)
VALUES
  ('gemini', true, 1, 'gemini-3.1-flash-lite-image', true),
  ('huggingface', true, 2, 'black-forest-labs/FLUX.1-schnell', true),
  ('pollinations', true, 3, 'default-free', true),
  ('free_photo', true, 4, 'openverse-wikimedia', true),
  ('openai', false, 10, 'gpt-image-1', false),
  ('compatible', false, 11, 'default-image', false)
ON CONFLICT (provider_name) DO NOTHING;

-- 3. Background job orchestration table (pending -> processing -> completed | failed)
CREATE TABLE IF NOT EXISTS public.image_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  job_type text NOT NULL CHECK (job_type IN ('discover', 'generate', 'edit', 'variation', 'enhance', 'remove_bg')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 4000),
  translated_prompt text,
  aspect_ratio text NOT NULL DEFAULT '1:1' CHECK (aspect_ratio IN ('1:1', '16:9', '9:16', '4:3', '3:4')),
  style text NOT NULL DEFAULT 'photorealistic',
  quality text NOT NULL DEFAULT 'standard' CHECK (quality IN ('standard', 'hd', 'ultra')),
  variations integer NOT NULL DEFAULT 1 CHECK (variations BETWEEN 1 AND 4),
  requested_provider text,
  provider_used text,
  model_used text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  exclude_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  result_image_id uuid REFERENCES public.image_generations(id) ON DELETE SET NULL,
  result_payload jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_image_jobs_user_created
  ON public.image_jobs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_image_jobs_status_created
  ON public.image_jobs (status, created_at ASC)
  WHERE status IN ('pending', 'processing');

ALTER TABLE public.image_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own image jobs" ON public.image_jobs;
DROP POLICY IF EXISTS "Users create own image jobs" ON public.image_jobs;
DROP POLICY IF EXISTS "Users update own image jobs" ON public.image_jobs;
DROP POLICY IF EXISTS "Users delete own image jobs" ON public.image_jobs;

CREATE POLICY "Users read own image jobs" ON public.image_jobs
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users create own image jobs" ON public.image_jobs
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- Only allow authenticated user to cancel their own pending jobs; worker uses service role
CREATE POLICY "Users update own image jobs" ON public.image_jobs
  FOR UPDATE USING (auth.uid() = user_id AND status = 'pending')
  WITH CHECK (auth.uid() = user_id AND status IN ('pending', 'failed'));

CREATE POLICY "Users delete own image jobs" ON public.image_jobs
  FOR DELETE USING (auth.uid() = user_id);

-- Add FK from image_generations.job_id -> image_jobs.id safely if missing
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_image_generations_job_id'
  ) THEN
    ALTER TABLE public.image_generations
      ADD CONSTRAINT fk_image_generations_job_id
      FOREIGN KEY (job_id) REFERENCES public.image_jobs(id) ON DELETE SET NULL;
  END IF;
END $$;

-- 4. Automatic updated_at trigger for image_jobs
CREATE OR REPLACE FUNCTION public.touch_image_jobs_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_image_jobs_updated_at ON public.image_jobs;
CREATE TRIGGER trg_touch_image_jobs_updated_at
  BEFORE UPDATE ON public.image_jobs
  FOR EACH ROW EXECUTE FUNCTION public.touch_image_jobs_updated_at();

-- 5. Private Storage bucket & folder-scoped RLS (idempotent safety check)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'nexora-generated-images',
  'nexora-generated-images',
  false,
  15728640,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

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
