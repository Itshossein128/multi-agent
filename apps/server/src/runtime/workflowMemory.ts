import type { MemoryNodeConfig } from "@multi-agent/types";
import type { PgPool } from "../../../../src/memory/infrastructure";
import { withOrganization } from "../../../../src/studio/infrastructure/withOrganization";
import { redact } from "../adapters/langGraphEventAdapter";

interface Operation {
  tenantId: string;
  workflowId: string;
  principalId: string;
  key: string;
  mode: MemoryNodeConfig["mode"];
  value: unknown;
  validate: (output: unknown) => void;
}

export function memoryOutput(mode: Operation["mode"], previous: unknown, value: unknown) {
  if (mode === "read_write") return { previous: previous ?? null, current: value };
  if (mode === "read") return previous === undefined ? { found: false } : previous;
  return value;
}

// Exact-key workflow state is separate from semantic agent recall and consolidation.
export class WorkflowMemoryStore {
  constructor(private readonly pool: PgPool) {}

  async execute({ tenantId, workflowId, principalId, key, mode, value, validate }: Operation) {
    const scope = [tenantId, workflowId, principalId, key];
    if (scope.some(part => !part?.trim())) throw new Error("Missing workflow memory scope.");
    const encoded = mode === "read" ? undefined : JSON.stringify(value);
    if (mode !== "read" && (!encoded || Buffer.byteLength(encoded) > 65536 ||
        JSON.stringify(redact(value)) !== encoded)) {
      throw new Error("Persistent memory requires bounded JSON without sensitive or truncated fields.");
    }
    return withOrganization(this.pool, tenantId, "service", async client => {
      // Serialize exchanges even on the first write, when no row exists to lock.
      if (mode !== "read") {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(scope)]);
      }
      const previous = mode === "write" ? undefined : (await client.query(
        `SELECT value FROM studio_workflow_memory
         WHERE tenant_id=$1 AND workflow_id=$2 AND owner_id=$3 AND memory_key=$4`, scope,
      )).rows[0]?.value;
      const output = memoryOutput(mode, previous, value);
      validate(output);
      if (mode !== "read") {
        await client.query(
          `INSERT INTO studio_workflow_memory (tenant_id,workflow_id,owner_id,memory_key,value)
           VALUES ($1,$2,$3,$4,$5::jsonb)
           ON CONFLICT (tenant_id,workflow_id,owner_id,memory_key)
           DO UPDATE SET value=excluded.value, updated_at=now()`, [...scope, encoded],
        );
      }
      return output;
    });
  }
}
