-- Enable pg_trgm for fuzzy trigram matching against entity names and keywords
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Sidecar search and indexing table for vertices stored in Apache AGE per-knowledge graphs.
-- Avoids dynamic per-label DDL on AGE internal tables while supporting GIN FTS, pg_trgm,
-- keyword/tag arrays, and future pgvector (vector(1024)) migration.
CREATE TABLE IF NOT EXISTS public.knowledge_node_index (
    knowledge_id VARCHAR(255) NOT NULL REFERENCES public.knowledge(id) ON DELETE CASCADE,
    node_id VARCHAR(255) NOT NULL,
    element_label VARCHAR(255) NOT NULL,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    value TEXT NOT NULL DEFAULT '',
    search_keywords TEXT[] NOT NULL DEFAULT '{}',
    semantic_tags TEXT[] NOT NULL DEFAULT '{}',
    source_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
    fts_vector tsvector NOT NULL DEFAULT ''::tsvector,
    embedding JSONB NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (knowledge_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_kni_knowledge_label
    ON public.knowledge_node_index (knowledge_id, element_label);

CREATE INDEX IF NOT EXISTS idx_kni_normalized_name_trgm
    ON public.knowledge_node_index USING GIN (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_kni_name_trgm
    ON public.knowledge_node_index USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_kni_search_keywords
    ON public.knowledge_node_index USING GIN (search_keywords);

CREATE INDEX IF NOT EXISTS idx_kni_semantic_tags
    ON public.knowledge_node_index USING GIN (semantic_tags);

CREATE INDEX IF NOT EXISTS idx_kni_fts_vector
    ON public.knowledge_node_index USING GIN (fts_vector);
