import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { PgPool } from "../../memory/infrastructure";
import { hashMigrationSql, migrationChecksumMatches } from "../../memory/infrastructure/migrate";

type LegacySchemaRequirements = Record<string, readonly string[]>;

// Older local databases were created before the migration ledger existed.
// Reconcile only a complete, recognizable schema; never treat a partial schema
// as migrated because that could hide a destructive or incomplete upgrade.
const LEGACY_SCHEMA_REQUIREMENTS: Record<string, LegacySchemaRequirements> = {
  "001_studio_entities.sql": {
    studio_workflows: ["id", "name", "definition", "created_at", "updated_at"],
    studio_agents: ["id", "name", "record", "created_at", "updated_at"],
    studio_tools: ["id", "name", "record", "created_at", "updated_at"],
  },
  "002_runs.sql": {
    studio_runs: ["id", "workflow_id", "status", "started_at", "metadata"],
    studio_run_events: ["run_id", "sequence", "event", "created_at"],
    studio_approvals: ["id", "run_id", "node_id", "status", "message", "requested_at"],
  },
  "003_tasks.sql": {
    studio_tasks: ["id", "title", "description", "priority", "status", "dependencies", "retry_count", "paused", "created_at", "updated_at"],
  },
  "004_ownership.sql": {
    studio_workflows: ["owner_id", "tenant_id"],
    studio_agents: ["owner_id", "tenant_id", "is_system"],
    studio_tools: ["owner_id", "tenant_id", "is_system"],
    studio_tasks: ["owner_id", "tenant_id"],
    studio_runs: ["owner_id", "tenant_id"],
  },
  "005_users.sql": {
    studio_users: ["id", "email", "password_hash", "tenant_id", "status", "created_at", "updated_at"],
  },
  "006_task_domain.sql": {
    studio_tasks: ["workflow_id", "assigned_agents", "started_at", "completed_at", "parent_task_id", "run_id", "last_error", "metadata"],
  },
  "007_run_tool_snapshot.sql": {
    studio_runs: ["tools_snapshot"],
  },
  "011_projects_workspaces.sql": {
    studio_projects: ["id", "tenant_id", "name", "description", "status", "settings", "created_at", "updated_at", "owner_id"],
    studio_workspaces: ["id", "tenant_id", "name", "description", "status", "settings", "created_at", "updated_at", "owner_id"],
    studio_tasks: ["workspace_id"],
    studio_task_projects: ["tenant_id", "task_id", "project_id"],
  },
  "017_project_workspace_hierarchy.sql": {
    studio_organizations: ["id", "name", "description", "config", "owner_id", "created_at", "updated_at"],
    studio_projects: ["name_source"],
    studio_workspaces: ["project_id", "name_source", "settings_overrides"],
    studio_tasks: ["project_id", "workspace_id"],
    studio_project_repositories: ["id", "tenant_id", "project_id", "name", "source", "default_branch", "status", "created_at", "updated_at"],
    studio_workspace_repositories: ["workspace_id", "project_repository_id", "branch", "created_at", "updated_at"],
    studio_workspace_repo_states: [
      "tenant_id",
      "project_id",
      "workspace_id",
      "workspace_key",
      "project_repository_id",
      "branch",
      "storage_path",
      "has_uncommitted_changes",
      "availability",
      "updated_at",
    ],
  },
};

async function reconcileLegacySchema(client: { query(text: string, values?: any[]): Promise<{ rows: any[] }> }, migrationName: string): Promise<boolean> {
  const requirements = LEGACY_SCHEMA_REQUIREMENTS[migrationName];
  if (!requirements) return false;

  const tableNames = Object.keys(requirements);
  const result = await client.query(
    `SELECT table_name, json_agg(column_name) AS columns
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = ANY($1::text[])
      GROUP BY table_name`,
    [tableNames],
  );
  const columnsByTable = new Map<string, Set<string>>(
    result.rows.map((row) => [row.table_name, new Set<string>(row.columns)]),
  );
  const existingTables = tableNames.filter((tableName) => columnsByTable.has(tableName));
  const complete = Object.entries(requirements).every(([tableName, columns]) => {
    const actual = columnsByTable.get(tableName);
    return actual && columns.every((column) => actual.has(column));
  });

  if (!existingTables.length) return false;
  if (!complete) {
    // Later migrations are intentionally idempotent and can finish a schema
    // that is still being created in this same transaction.
    if (["004_ownership.sql", "005_users.sql", "006_task_domain.sql", "007_run_tool_snapshot.sql", "011_projects_workspaces.sql", "017_project_workspace_hierarchy.sql"].includes(migrationName)) return false;
    throw new Error(`Studio migration ${migrationName} found an existing but incomplete schema; inspect it and create a reviewed migration before retrying`);
  }
  return true;
}

/** Explicit operator action only. Never called from a store constructor or server startup. */
export async function runStudioMigrations(pool: PgPool, options: { directory?: string } = {}): Promise<string[]> {
  const directory = options.directory ?? resolve(process.cwd(), "infrastructure/studio/migrations");
  const names = [
    "001_studio_entities.sql",
    "002_runs.sql",
    "003_tasks.sql",
    "004_ownership.sql",
    "005_users.sql",
    "006_task_domain.sql",
    "007_run_tool_snapshot.sql",
    "008_run_result.sql",
    "009_run_memory_access.sql",
    "010_procedural_memory_status.sql",
    "011_projects_workspaces.sql",
    "012_event_routines_triggers.sql",
    "013_event_routines_hardening.sql",
    "014_organization_goals.sql",
    "015_cost_budgets.sql",
    "016_run_execution_leases.sql",
    "017_project_workspace_hierarchy.sql",
    "018_organization_foundation.sql",
    "019_tenant_constraints.sql",
    "020_rls_prerequisites.sql",
    "021_run_initiator.sql",
    "022_tenant_composite_constraints.sql",
    "023_rls_prerequisites_complete.sql",
    "024_enable_rls.sql",
    "025_run_provenance.sql",
    "026_recovery_organizations.sql",
    "027_deletion_fence.sql",
    "028_organization_lifecycle.sql",
    "029_agent_conversations.sql",
    "030_workflow_memory.sql",
    "031_studio_tool_authority.sql",
    "032_studio_task_tool_board.sql",
    "034_studio_skills.sql",
    "035_topic_queues.sql",
  ];
  const migrations = await Promise.all(names.map(async (name) => {
    const sql = await readFile(resolve(directory, name), "utf8");
    return { name, sql, checksum: hashMigrationSql(sql) };
  }));
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('studio-entity-migrations', 0))");
    await client.query("CREATE TABLE IF NOT EXISTS studio_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    for (const migration of migrations) {
      const existing = await client.query("SELECT checksum FROM studio_migrations WHERE name = $1", [migration.name]);
      if (existing.rows.length) {
        if (!migrationChecksumMatches(existing.rows[0].checksum, migration.sql)) {
          throw new Error(`Studio migration checksum mismatch: ${migration.name}`);
        }
        continue;
      }
      if (await reconcileLegacySchema(client, migration.name)) {
        await client.query("INSERT INTO studio_migrations (name, checksum) VALUES ($1, $2)", [migration.name, migration.checksum]);
        applied.push(migration.name);
        continue;
      }
      await client.query(migration.sql);
      await client.query("INSERT INTO studio_migrations (name, checksum) VALUES ($1, $2)", [migration.name, migration.checksum]);
      applied.push(migration.name);
    }
    await client.query("COMMIT");
    return applied;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* Preserve original failure. */ }
    throw error;
  } finally {
    client.release();
  }
}
