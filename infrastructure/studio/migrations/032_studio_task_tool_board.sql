ALTER TABLE studio_tasks ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid();

CREATE FUNCTION studio_advance_task_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision := OLD.revision;
  IF NEW IS DISTINCT FROM OLD THEN
    NEW.revision := gen_random_uuid();
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER studio_advance_task_revision BEFORE UPDATE ON studio_tasks
  FOR EACH ROW EXECUTE FUNCTION studio_advance_task_revision();

CREATE TABLE studio_task_tool_aliases (
  tenant_id text NOT NULL,
  alias text NOT NULL CHECK (length(alias) BETWEEN 1 AND 200),
  task_id text NOT NULL,
  PRIMARY KEY (tenant_id, alias)
);
ALTER TABLE studio_task_tool_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_task_tool_aliases FORCE ROW LEVEL SECURITY;
CREATE POLICY studio_task_tool_alias_scope ON studio_task_tool_aliases
  USING (tenant_id = studio_current_tenant_id())
  WITH CHECK (tenant_id = studio_current_tenant_id());
CREATE TRIGGER studio_fence_tenant_insert BEFORE INSERT ON studio_task_tool_aliases
  FOR EACH ROW EXECUTE FUNCTION studio_fence_tenant_insert();
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_task_tool_aliases TO studio_app, studio_worker;
