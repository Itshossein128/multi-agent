-- Org-scoped custom catalog for manually entered providers, models, and reasoning efforts.
-- Never store credentials or secrets in this table.

CREATE TABLE IF NOT EXISTS studio_agent_custom_catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL REFERENCES studio_organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('provider', 'model', 'reasoningEffort')),
  provider text NULL CHECK (provider IS NULL OR char_length(btrim(provider)) BETWEEN 1 AND 128),
  value text NOT NULL CHECK (char_length(btrim(value)) BETWEEN 1 AND 128),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS studio_agent_custom_catalog_unique_idx
  ON studio_agent_custom_catalog (organization_id, kind, coalesce(lower(provider), ''), value);

CREATE INDEX IF NOT EXISTS studio_agent_custom_catalog_org_idx
  ON studio_agent_custom_catalog (organization_id);

ALTER TABLE studio_agent_custom_catalog ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS studio_agent_custom_catalog_tenant_isolation ON studio_agent_custom_catalog;
CREATE POLICY studio_agent_custom_catalog_tenant_isolation
  ON studio_agent_custom_catalog
  USING (
    current_setting('app.organization_id', true) IS NULL
    OR current_setting('app.organization_id', true) = ''
    OR organization_id = current_setting('app.organization_id', true)
  );
