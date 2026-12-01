-- Initialize Apache AGE extension for knosis (graphs are created per knowledge entity)
CREATE EXTENSION IF NOT EXISTS age;
LOAD 'age';

-- Set search_path so public tables come first and ag_catalog functions/types are available
SET search_path = public, ag_catalog, "$user";

DO $$
BEGIN
    EXECUTE format('ALTER DATABASE %I SET search_path = public, ag_catalog, "$user"', current_database());
END $$;
