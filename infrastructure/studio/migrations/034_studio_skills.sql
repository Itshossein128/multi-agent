CREATE TABLE IF NOT EXISTS studio_skills (
  id text PRIMARY KEY CHECK (length(id) > 0),
  tenant_id text NULL,
  owner_id text NULL,
  is_system boolean NOT NULL DEFAULT false,
  slug text NOT NULL CHECK (length(slug) > 0 AND length(slug) <= 64),
  name text NOT NULL CHECK (length(name) > 0),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((is_system AND tenant_id IS NULL) OR (NOT is_system AND tenant_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS studio_skills_tenant_slug_uidx
  ON studio_skills (tenant_id, slug)
  WHERE tenant_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS studio_skills_system_slug_uidx
  ON studio_skills (slug)
  WHERE is_system = true;

CREATE UNIQUE INDEX IF NOT EXISTS studio_skills_tenant_id_uidx
  ON studio_skills (tenant_id, id)
  WHERE tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS studio_skills_tenant_updated_idx
  ON studio_skills (tenant_id, updated_at DESC);

ALTER TABLE studio_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_skills FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS studio_skills_select ON studio_skills;
CREATE POLICY studio_skills_select ON studio_skills
  FOR SELECT
  USING (is_system OR tenant_id = studio_current_tenant_id());

DROP POLICY IF EXISTS studio_skills_insert ON studio_skills;
CREATE POLICY studio_skills_insert ON studio_skills
  FOR INSERT
  WITH CHECK (NOT is_system AND tenant_id = studio_current_tenant_id());

DROP POLICY IF EXISTS studio_skills_update ON studio_skills;
CREATE POLICY studio_skills_update ON studio_skills
  FOR UPDATE
  USING (NOT is_system AND tenant_id = studio_current_tenant_id())
  WITH CHECK (NOT is_system AND tenant_id = studio_current_tenant_id());

DROP POLICY IF EXISTS studio_skills_delete ON studio_skills;
CREATE POLICY studio_skills_delete ON studio_skills
  FOR DELETE
  USING (NOT is_system AND tenant_id = studio_current_tenant_id());

DROP TRIGGER IF EXISTS studio_fence_tenant_insert ON studio_skills;
CREATE TRIGGER studio_fence_tenant_insert
  BEFORE INSERT ON studio_skills
  FOR EACH ROW EXECUTE FUNCTION studio_fence_tenant_insert();

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'studio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'studio_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_worker;
  END IF;
END $$;

ALTER TABLE studio_runs
  ADD COLUMN IF NOT EXISTS skills_snapshot jsonb NULL;
