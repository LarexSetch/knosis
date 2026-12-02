ALTER TABLE public.knowledge_import
    ADD COLUMN IF NOT EXISTS checkpoint JSONB NULL;
