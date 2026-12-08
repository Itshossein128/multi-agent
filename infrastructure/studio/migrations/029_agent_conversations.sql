-- Migration 029: Agent Conversations (Feature 024)
-- Durable conversation / exchange / event / approval tables with tenant RLS.
-- User exchanges never mutate studio_runs or studio_run_events.

CREATE TABLE IF NOT EXISTS studio_agent_conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES studio_runs(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  node_id TEXT NOT NULL,
  node_name TEXT NOT NULL,
  session_key TEXT,
  session_mode TEXT NOT NULL DEFAULT 'stateless',
  backend_type TEXT NOT NULL,
  provider TEXT NOT NULL,
  continuation_kind TEXT NOT NULL DEFAULT 'none',
  origin TEXT NOT NULL DEFAULT 'workflow',
  source_conversation_id TEXT REFERENCES studio_agent_conversations(id) ON DELETE SET NULL,
  context_seed_hash TEXT,
  turn_number INTEGER NOT NULL DEFAULT 1,
  branch_key TEXT,
  fanout_item_index INTEGER,
  fanout_item_label TEXT,
  subgraph_path JSONB,
  latest_session_id TEXT,
  session_id_chain JSONB NOT NULL DEFAULT '[]'::jsonb,
  availability_state TEXT NOT NULL DEFAULT 'active',
  availability_reason TEXT,
  exchange_count INTEGER NOT NULL DEFAULT 0,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  retention_expires_at TIMESTAMPTZ NOT NULL,
  execution_owner_id TEXT,
  execution_lease_expires_at TIMESTAMPTZ,
  execution_heartbeat_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_conv_tenant_run
  ON studio_agent_conversations (tenant_id, run_id, created_at);

CREATE INDEX IF NOT EXISTS idx_agent_conv_run_session_key
  ON studio_agent_conversations (tenant_id, run_id, session_key)
  WHERE session_key IS NOT NULL AND origin = 'workflow';

CREATE INDEX IF NOT EXISTS idx_agent_conv_lease
  ON studio_agent_conversations (execution_lease_expires_at)
  WHERE execution_owner_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_conv_retention
  ON studio_agent_conversations (retention_expires_at)
  WHERE latest_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS studio_agent_conversation_exchanges (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES studio_agent_conversations(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES studio_runs(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  source TEXT NOT NULL,
  sender_user_id TEXT,
  sender_display_name TEXT,
  workflow_invocation_id TEXT,
  submission_id TEXT,
  content_hash TEXT,
  message TEXT NOT NULL,
  message_truncated BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL,
  reply TEXT,
  reply_truncated BOOLEAN NOT NULL DEFAULT false,
  output JSONB,
  tool_activity JSONB NOT NULL DEFAULT '[]'::jsonb,
  policy_denials JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code TEXT,
  error_message TEXT,
  session_id_before TEXT,
  session_id_after TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  UNIQUE (conversation_id, sequence)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_exch_submission_id
  ON studio_agent_conversation_exchanges (conversation_id, submission_id)
  WHERE submission_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_exch_conv_status
  ON studio_agent_conversation_exchanges (conversation_id, status, sequence);

CREATE INDEX IF NOT EXISTS idx_agent_exch_run_active
  ON studio_agent_conversation_exchanges (tenant_id, run_id, source, status)
  WHERE source = 'user' AND status IN ('queued', 'running', 'waiting_for_approval');

CREATE TABLE IF NOT EXISTS studio_agent_conversation_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES studio_agent_conversations(id) ON DELETE CASCADE,
  exchange_id TEXT REFERENCES studio_agent_conversation_exchanges(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, sequence)
);

CREATE TABLE IF NOT EXISTS studio_agent_conversation_approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES studio_runs(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES studio_agent_conversations(id) ON DELETE CASCADE,
  exchange_id TEXT NOT NULL REFERENCES studio_agent_conversation_exchanges(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'requested',
  message TEXT NOT NULL,
  tool_id TEXT,
  context JSONB,
  reviewer_id TEXT,
  reviewer_role TEXT,
  response TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_conv_apr_run_status
  ON studio_agent_conversation_approvals (tenant_id, run_id, status);

-- Forced tenant RLS (matches migrations 020 / 024 patterns)
DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'studio_agent_conversations',
    'studio_agent_conversation_exchanges',
    'studio_agent_conversation_events',
    'studio_agent_conversation_approvals'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);

    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_select', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_insert', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_update', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_delete', tbl);

    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (tenant_id = studio_current_tenant_id())',
      tbl || '_tenant_select', tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (tenant_id = studio_current_tenant_id())',
      tbl || '_tenant_insert', tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (tenant_id = studio_current_tenant_id()) WITH CHECK (tenant_id = studio_current_tenant_id())',
      tbl || '_tenant_update', tbl
    );
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR DELETE USING (tenant_id = studio_current_tenant_id())',
      tbl || '_tenant_delete', tbl
    );
  END LOOP;
END $$;

-- Role grants for studio_app / studio_worker (best-effort; roles may be absent in some envs)
DO $$
BEGIN
  BEGIN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      studio_agent_conversations,
      studio_agent_conversation_exchanges,
      studio_agent_conversation_events,
      studio_agent_conversation_approvals
    TO studio_app;
  EXCEPTION WHEN undefined_object THEN NULL;
            WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      studio_agent_conversations,
      studio_agent_conversation_exchanges,
      studio_agent_conversation_events,
      studio_agent_conversation_approvals
    TO studio_worker;
  EXCEPTION WHEN undefined_object THEN NULL;
            WHEN insufficient_privilege THEN NULL;
  END;
END $$;
