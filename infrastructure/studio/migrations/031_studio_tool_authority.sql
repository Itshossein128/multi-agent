CREATE TABLE studio_tool_policies (
  tenant_id text NOT NULL,
  agent_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  policy jsonb NOT NULL,
  PRIMARY KEY (tenant_id, agent_id)
);

CREATE TABLE studio_tool_receipts (
  tenant_id text NOT NULL,
  subject_kind text NOT NULL CHECK (subject_kind IN ('agent', 'user')),
  subject_id text NOT NULL,
  operation text NOT NULL,
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 200),
  fingerprint text NOT NULL,
  result jsonb,
  references_used jsonb NOT NULL DEFAULT '[]'::jsonb,
  committed_at timestamptz,
  PRIMARY KEY (tenant_id, subject_kind, subject_id, operation, request_id)
);

ALTER TABLE studio_tool_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_tool_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE studio_tool_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_tool_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY studio_tool_policy_scope ON studio_tool_policies
  USING (tenant_id = studio_current_tenant_id())
  WITH CHECK (tenant_id = studio_current_tenant_id());
CREATE POLICY studio_tool_receipt_scope ON studio_tool_receipts
  USING (tenant_id = studio_current_tenant_id())
  WITH CHECK (tenant_id = studio_current_tenant_id());

CREATE TRIGGER studio_fence_tenant_insert BEFORE INSERT ON studio_tool_policies
  FOR EACH ROW EXECUTE FUNCTION studio_fence_tenant_insert();
CREATE TRIGGER studio_fence_tenant_insert BEFORE INSERT ON studio_tool_receipts
  FOR EACH ROW EXECUTE FUNCTION studio_fence_tenant_insert();
GRANT SELECT, INSERT, UPDATE, DELETE ON studio_tool_policies, studio_tool_receipts TO studio_app, studio_worker;

CREATE UNIQUE INDEX studio_agents_tool_policy_tenant_id ON studio_agents(tenant_id, id);
ALTER TABLE studio_tool_policies ADD CONSTRAINT studio_tool_policy_agent
  FOREIGN KEY (tenant_id, agent_id) REFERENCES studio_agents(tenant_id, id) ON DELETE CASCADE;
