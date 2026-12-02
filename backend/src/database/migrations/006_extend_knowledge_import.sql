ALTER TABLE public.knowledge_import
    ALTER COLUMN status SET DEFAULT 'pending';

ALTER TABLE public.knowledge_import
    ADD COLUMN IF NOT EXISTS progress JSONB NULL,
    ADD COLUMN IF NOT EXISTS diff_patch JSONB NULL,
    ADD COLUMN IF NOT EXISTS result_summary JSONB NULL,
    ADD COLUMN IF NOT EXISTS error_message TEXT NULL,
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_knowledge_import_knowledge_status
    ON public.knowledge_import (knowledge_id, status);
