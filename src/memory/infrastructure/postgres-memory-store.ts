import { randomUUID } from "node:crypto";
import type { Memory, MemoryNamespace, MemoryStore, MemoryStoreQuery } from "../contracts";
import { MemoryValidationError } from "../contracts";
import { bounds, MemoryDuplicateError, MemoryVersionConflictError, validateEmbedding, validateMemory, validateScope } from "./storage-utils";
import { scopedDbClient } from "../../studio/infrastructure/withOrganization";


/** Structural node-postgres compatible boundary; infrastructure owns no driver dependency. */
export interface PgQueryable { query(text: string, values?: any[]): Promise<{ rows: any[]; rowCount: number | null }> }
export interface PgClient extends PgQueryable { release(): void }
export interface PgPool extends PgQueryable { connect(): Promise<PgClient> }
export interface PostgresMemoryStoreOptions { vectorEnabled?: boolean }

// Every field has an explicit column. JSONB is reserved for structured data, source and metadata.
const fields = {
  id: "id", tenantId: "tenant_id", kind: "kind", visibility: "visibility", content: "content", subject: "subject",
  structuredData: "structured_data", situation: "situation", action: "action", result: "result", lesson: "lesson", success: "success",
  title: "title", procedure: "procedure", trigger: "trigger", importance: "importance", confidence: "confidence", source: "source",
  status: "status", supersedesMemoryId: "supersedes_memory_id", supersededByMemoryId: "superseded_by_memory_id",
  replacesMemoryId: "replaces_memory_id", replacedByMemoryId: "replaced_by_memory_id",
  validFrom: "valid_from", validUntil: "valid_until", observedAt: "observed_at", temporalScope: "temporal_scope", transition: "transition",
  createdAt: "created_at", updatedAt: "updated_at", expiresAt: "expires_at", embedding: "embedding", metadata: "metadata",
  idempotencyKey: "idempotency_key", contentHash: "content_hash", version: "version", lastAccessedAt: "last_accessed_at",
  accessCount: "access_count", reinforcementCount: "reinforcement_count",
} as const;
const jsonFields = new Set(["structuredData", "source", "metadata", "transition"]);
const entries = Object.entries(fields) as [keyof typeof fields, string][];
const columns = [...entries.map(([, column]) => column), "namespace_scope", "namespace_id", "embedding_provider", "embedding_model", "embedding_dimensions", "embedding_version"];
function values(memory: Memory): unknown[] {
  return [...entries.map(([key]) => memory[key] == null ? null : jsonFields.has(key) ? JSON.stringify(memory[key]) : memory[key]),
    memory.namespace.scope, memory.namespace.id, memory.embeddingMetadata?.provider ?? null, memory.embeddingMetadata?.model ?? null, memory.embeddingMetadata?.dimensions ?? null, memory.embeddingMetadata?.version ?? null];
}
function decode(row: Record<string, any>): Memory {
  const memory: Record<string, unknown> = {};
  for (const [key, column] of entries) if (row[column] != null) memory[key] = row[column] instanceof Date ? row[column].toISOString() : row[column];
  memory.namespace = { scope: row.namespace_scope, id: row.namespace_id };
  if (row.embedding_provider != null) memory.embeddingMetadata = { provider: row.embedding_provider, model: row.embedding_model, dimensions: row.embedding_dimensions, version: row.embedding_version };
  return memory as unknown as Memory;
}

export class PostgresMemoryStore implements MemoryStore {
  private active = true;
  constructor(private readonly pool: PgPool, private readonly options: PostgresMemoryStoreOptions = {}, private readonly client?: PgClient) {}
  private async query(sql: string, parameters: unknown[] = []) {
    if (!this.active) throw new Error("Memory transaction is closed");
    try { return await (this.client ?? scopedDbClient(this.pool) ?? this.pool).query(sql, parameters); }
    catch (error) { if ((error as { code?: string }).code === "23505") throw new MemoryDuplicateError(); throw error; }
  }
  async transaction<T>(key: string, operation: (store: MemoryStore) => Promise<T>): Promise<T> {
    if (!this.active) throw new Error("Memory transaction is closed");
    if (!key) throw new MemoryValidationError("Memory transaction key is required");
    if (this.client) throw new MemoryValidationError("Nested PostgreSQL memory transactions are unsupported");
    const scoped = scopedDbClient(this.pool);
    if (scoped) {
      const sp = `memory_tx_${randomUUID().replace(/-/g, "")}`;
      await scoped.query(`SAVEPOINT ${sp}`);
      try {
        await scoped.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
        const result = await operation(this);
        await scoped.query(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (err) {
        try { await scoped.query(`ROLLBACK TO SAVEPOINT ${sp}`); } catch { /* ignore */ }
        throw err;
      }
    }
    const client = await this.pool.connect();
    const store = new PostgresMemoryStore(this.pool, this.options, client);
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      const result = await operation(store);
      await client.query("COMMIT");
      return result;
    } catch (error) { try { await client.query("ROLLBACK"); } catch { /* Preserve the operation error. */ } throw error; }
    finally { store.active = false; client.release(); }
  }
  async insert(memory: Memory): Promise<void> {
    validateMemory(memory);
    await this.query(`INSERT INTO studio_memories (${columns.map(c => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`, values(memory));
  }
  /** Inserts work intent through the same client/transaction as a memory mutation. */
  async scheduleLifecycleJob(input: { kind: "procedural_learning" | "consolidation"; idempotencyKey: string; tenantId: string; namespace: MemoryNamespace; runId?: string; memoryId?: string }): Promise<void> {
    if (!this.client && !scopedDbClient(this.pool)) throw new MemoryValidationError("Lifecycle jobs require a memory transaction");
    await this.query(`INSERT INTO studio_memory_jobs (id,job_kind,handler_version,idempotency_key,tenant_id,namespace_scope,namespace_id,run_id,memory_id)
      VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (tenant_id,job_kind,handler_version,idempotency_key) DO NOTHING`, [randomUUID(), input.kind, input.idempotencyKey, input.tenantId, input.namespace.scope, input.namespace.id, input.runId ?? null, input.memoryId ?? null]);
  }
  async update(memory: Memory, expectedVersion: number): Promise<void> {
    validateMemory(memory);
    if (memory.version !== expectedVersion + 1) throw new MemoryVersionConflictError();
    const data = values(memory);
    const bind = (value: unknown) => { data.push(value); return `$${data.length}`; };
    const where = `tenant_id = ${bind(memory.tenantId)} AND id = ${bind(memory.id)} AND namespace_scope = ${bind(memory.namespace.scope)} AND namespace_id = ${bind(memory.namespace.id)} AND version = ${bind(expectedVersion)}`;
    const result = await this.query(`UPDATE studio_memories SET ${columns.map((c, i) => `"${c}" = $${i + 1}`).join(", ")} WHERE ${where}`, data);
    if (!result.rowCount) throw new MemoryVersionConflictError();
  }
  async get(tenantId: string, id: string): Promise<Memory | null> {
    validateScope(tenantId);
    const result = await this.query("SELECT * FROM studio_memories WHERE tenant_id = $1 AND id = $2", [tenantId, id]);
    return result.rows.length ? decode(result.rows[0]) : null;
  }
  async delete(tenantId: string, id: string): Promise<void> {
    validateScope(tenantId);
    await this.query("DELETE FROM studio_memories WHERE tenant_id = $1 AND id = $2", [tenantId, id]);
  }
  async deleteTenantMemories(tenantId: string): Promise<void> {
    validateScope(tenantId);
    await this.query("DELETE FROM studio_memories WHERE tenant_id = $1", [tenantId]);
    await this.query("DELETE FROM studio_memory_jobs WHERE tenant_id = $1", [tenantId]);
  }
  async search(query: MemoryStoreQuery): Promise<Memory[]> {
    validateScope(query.tenantId, query.namespaces);
    const { limit, offset } = bounds(query); validateEmbedding(query.embedding, query.embeddingMetadata);
    if (!query.namespaces.length) return [];
    const parameters: unknown[] = [];
    const bind = (value: unknown) => { parameters.push(value); return `$${parameters.length}`; };
    const clauses = [`tenant_id = ${bind(query.tenantId)}`, `(${query.namespaces.map(n => `(namespace_scope = ${bind(n.scope)} AND namespace_id = ${bind(n.id)})`).join(" OR ")})`, `status = ${bind(query.status ?? "active")}`];
    if (!query.includeExpired) clauses.push("(expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)");
    if (query.kinds) clauses.push(`kind = ANY(${bind(query.kinds)}::text[])`);
    if (query.filters) {
      // Nonempty containment must reference the indexed column directly. Keep
      // NULL metadata matching an empty object filter, as the test adapter does.
      const metadata = Object.keys(query.filters).length ? "metadata" : "COALESCE(metadata, '{}'::jsonb)";
      clauses.push(`${metadata} @> ${bind(JSON.stringify(query.filters))}::jsonb`);
    }
    if (query.contentHash !== undefined) clauses.push(`content_hash = ${bind(query.contentHash)}`);
    if (query.idempotencyKey !== undefined) clauses.push(`idempotency_key = ${bind(query.idempotencyKey)}`);
    if (query.subject !== undefined) clauses.push(`subject = ${bind(query.subject)}`);
    if (query.recallTerms) {
      // Escape LIKE metacharacters, including underscores in identifiers.
      const patterns = query.recallTerms.map(term => "%" + term.replace(/[\\%_]/g, "\\$&") + "%");
      clauses.push(`translate(lower(normalize(concat_ws(' ', content, subject, title, trigger, situation,
        action, result, lesson, procedure, structured_data::text, metadata::text), NFKC)), 'يك', 'یک')
        LIKE ANY(${bind(patterns)}::text[])`);
    }
    let order = "updated_at DESC, id ASC", prefix = "";
    if (query.embedding) {
      if (!this.options.vectorEnabled) throw new MemoryValidationError("Vector search requires the optional pgvector migration and vectorEnabled");
      const meta = query.embeddingMetadata!;
      clauses.push("embedding_vector IS NOT NULL", `embedding_provider = ${bind(meta.provider)}`, `embedding_model = ${bind(meta.model)}`, `embedding_dimensions = ${bind(meta.dimensions)}`, `embedding_version = ${bind(meta.version)}`);
      const distance = `embedding_vector <=> ${bind(JSON.stringify(query.embedding))}::vector`;
      // pgvector stores float32. Leave boundary ties for the exact application check.
      if (query.minSimilarity !== undefined) clauses.push(`${distance} <= ${bind(1 - query.minSimilarity + 1e-6)}`);
      order = `${distance}, ${order}`;
      // Materialization forces an exact scan over the filtered set, even if an ANN index exists.
      prefix = `WITH candidates AS MATERIALIZED (SELECT * FROM studio_memories WHERE ${clauses.join(" AND ")}) `;
    } else if (query.text) clauses.push(`strpos(lower(content), lower(${bind(query.text)})) > 0`);
    const sql = `${prefix}SELECT * FROM ${prefix ? "candidates" : `studio_memories WHERE ${clauses.join(" AND ")}`} ORDER BY ${order} LIMIT ${bind(limit)} OFFSET ${bind(offset)}`;
    return (await this.query(sql, parameters)).rows.map(decode);
  }
  async listNamespaces(limit = 1000): Promise<Array<{ tenantId: string; namespace: MemoryNamespace }>> {
    const result = await this.query(`SELECT DISTINCT tenant_id, namespace_scope, namespace_id FROM studio_memories ORDER BY tenant_id, namespace_scope, namespace_id LIMIT $1`, [limit]);
    return result.rows.map(row => ({ tenantId: String(row.tenant_id), namespace: { scope: row.namespace_scope, id: String(row.namespace_id) } as MemoryNamespace }));
  }
  async deleteNamespace(tenantId: string, namespace: MemoryNamespace): Promise<number> {
    validateScope(tenantId, [namespace]);
    return (await this.query("DELETE FROM studio_memories WHERE tenant_id = $1 AND namespace_scope = $2 AND namespace_id = $3", [tenantId, namespace.scope, namespace.id])).rowCount ?? 0;
  }
  async deleteExpired(tenantId: string, namespace: MemoryNamespace, before = new Date(), limit = 500): Promise<number> {
    validateScope(tenantId, [namespace]);
    return (await this.query(`WITH expired AS (SELECT tenant_id, id FROM studio_memories WHERE tenant_id = $1 AND namespace_scope = $2 AND namespace_id = $3 AND expires_at <= $4 ORDER BY expires_at, id LIMIT $5 FOR UPDATE SKIP LOCKED)
      DELETE FROM studio_memories m USING expired e WHERE m.tenant_id = e.tenant_id AND m.id = e.id`, [tenantId, namespace.scope, namespace.id, before, bounds({ limit }).limit])).rowCount ?? 0;
  }
}
