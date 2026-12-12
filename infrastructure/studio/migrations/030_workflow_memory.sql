CREATE UNIQUE INDEX IF NOT EXISTS studio_workflows_tenant_id_uidx ON studio_workflows (tenant_id, id);

CREATE TABLE studio_workflow_memory (
  tenant_id text NOT NULL,
  workflow_id text NOT NULL,
  owner_id text NOT NULL,
  memory_key text NOT NULL CHECK (length(memory_key) BETWEEN 1 AND 256),
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workflow_id, owner_id, memory_key),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES studio_workflows (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE studio_workflow_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_workflow_memory FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_memory_tenant ON studio_workflow_memory
  USING (tenant_id = studio_current_tenant_id())
  WITH CHECK (tenant_id = studio_current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'studio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON studio_workflow_memory TO studio_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'studio_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON studio_workflow_memory TO studio_worker;
  END IF;
END $$;
