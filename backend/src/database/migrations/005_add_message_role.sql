ALTER TABLE public.message
    ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';

ALTER TABLE public.message
    DROP CONSTRAINT IF EXISTS message_role_check;

ALTER TABLE public.message
    ADD CONSTRAINT message_role_check CHECK (role IN ('user', 'assistant'));
