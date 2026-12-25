-- ============================================================================
-- NEXORA AI — Generated Images Gallery & Private Storage (Supabase)
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe to run multiple times (idempotent). Does NOT drop existing data.
-- ============================================================================

-- 1. Metadata table for user-generated images
CREATE TABLE IF NOT EXISTS public.generated_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  image_url text NOT NULL DEFAULT '',
  storage_path text NOT NULL,
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 4000),
  provider text NOT NULL CHECK (provider IN ('gemini', 'openai', 'compatible')),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
  style text NOT NULL DEFAULT 'photorealistic',
  aspect_ratio text NOT NULL DEFAULT '1:1' CHECK (aspect_ratio IN ('1:1', '16:9', '9:16', '4:3', '3:4')),
  width integer NOT NULL DEFAULT 1024 CHECK (width BETWEEN 64 AND 16384),
  height integer NOT NULL DEFAULT 1024 CHECK (height BETWEEN 64 AND 16384),
  quality text NOT NULL DEFAULT 'standard' CHECK (quality IN ('standard', 'hd', 'ultra')),
  mode text NOT NULL DEFAULT 'generate' CHECK (mode IN ('generate', 'edit', 'variation')),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_generated_images_user_created
  ON public.generated_images (user_id, created_at DESC);

ALTER TABLE public.generated_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own generated images" ON public.generated_images;
DROP POLICY IF EXISTS "Users insert own generated images" ON public.generated_images;
DROP POLICY IF EXISTS "Users delete own generated images" ON public.generated_images;

CREATE POLICY "Users read own generated images" ON public.generated_images
  FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users insert own generated images" ON public.generated_images
  FOR INSERT WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users delete own generated images" ON public.generated_images
  FOR DELETE USING (auth.uid() = user_id);

-- 2. Private Storage bucket for generated image binaries
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'nexora-generated-images',
  'nexora-generated-images',
  false,
  15728640,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- 3. Folder-scoped Storage RLS policies (users only access <auth.uid()>/...)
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
