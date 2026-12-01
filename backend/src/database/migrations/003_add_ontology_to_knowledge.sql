ALTER TABLE public.knowledge
    ADD COLUMN IF NOT EXISTS ontology_id VARCHAR(255)
    REFERENCES public.ontology(id);
