-- ============================================================================
-- NEXORA AI — Protected Backend Platform Identity Knowledge Table
-- Target: Existing Supabase Project (jhvjozhlbglduqwvfpbv)
-- Safe & Idempotent: NEVER drops, truncates, or alters existing tables.
-- Security: Strictly server-side only (service_role). Public/anon and regular
--   authenticated browser sessions cannot read or modify this table directly.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.nexora_platform_knowledge (
  key text PRIMARY KEY CHECK (char_length(key) BETWEEN 2 AND 80),
  category text NOT NULL DEFAULT 'platform_identity',
  payload jsonb NOT NULL,
  locked_from_chat boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL DEFAULT 'system_seed',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enable Row Level Security with NO public/authenticated policies (deny-by-default).
ALTER TABLE public.nexora_platform_knowledge ENABLE ROW LEVEL SECURITY;

-- Explicitly revoke direct access from browser roles (anon / authenticated).
REVOKE ALL ON public.nexora_platform_knowledge FROM PUBLIC;
REVOKE ALL ON public.nexora_platform_knowledge FROM anon;
REVOKE ALL ON public.nexora_platform_knowledge FROM authenticated;

-- Grant full server-side control exclusively to service_role.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.nexora_platform_knowledge TO service_role;

-- Seed the official immutable-by-chat founder identity record idempotently.
INSERT INTO public.nexora_platform_knowledge (key, category, payload, locked_from_chat, updated_by)
VALUES (
  'official_founders',
  'platform_identity',
  '{
    "platformName": "NEXORA AI",
    "founder": {
      "name": "BENNY",
      "role": "Founder & Creator of NEXORA AI"
    },
    "coFounder": {
      "name": "DEVADAJAJU",
      "role": "Co-Founder of NEXORA AI"
    },
    "ceo": {
      "name": "ADITYA VISHNU",
      "role": "CEO of NEXORA AI"
    }
  }'::jsonb,
  true,
  'system_seed'
)
ON CONFLICT (key) DO NOTHING;
