CREATE TABLE studio_topic_queues (
  tenant_id text NOT NULL,
  workflow_id text NOT NULL,
  owner_id text NOT NULL,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workflow_id, owner_id),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES studio_workflows (tenant_id, id) ON DELETE CASCADE
);

-- A workflow may write shared files. Only one owner can dispatch it at a time.
CREATE UNIQUE INDEX studio_topic_queues_active ON studio_topic_queues (tenant_id, workflow_id)
  WHERE state->>'status' IN ('previewing','running','pausing');

ALTER TABLE studio_topic_queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_topic_queues FORCE ROW LEVEL SECURITY;
CREATE POLICY topic_queues_tenant ON studio_topic_queues
  USING (tenant_id = studio_current_tenant_id())
  WITH CHECK (tenant_id = studio_current_tenant_id());
CREATE TRIGGER studio_fence_tenant_insert BEFORE INSERT ON studio_topic_queues
  FOR EACH ROW EXECUTE FUNCTION studio_fence_tenant_insert();

-- As with run recovery, discovery only exposes organization IDs to the worker.
DO $migration$
BEGIN
  EXECUTE format($ddl$
    CREATE FUNCTION studio_topic_queue_organizations() RETURNS TABLE(tenant_id text)
    LANGUAGE sql SECURITY DEFINER SET search_path = %I, pg_catalog
    AS $body$
      SELECT DISTINCT tenant_id FROM studio_topic_queues
      WHERE state->>'status' IN ('previewing','running','pausing')
    $body$
  $ddl$, current_schema());
  REVOKE ALL ON FUNCTION studio_topic_queue_organizations() FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION studio_topic_queue_organizations() TO studio_worker;
  GRANT SELECT, INSERT, UPDATE, DELETE ON studio_topic_queues TO studio_app, studio_worker;
END
$migration$;
