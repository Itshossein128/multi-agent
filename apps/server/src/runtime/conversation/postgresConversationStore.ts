import type { ConversationEvent } from "@multi-agent/types";
import type { PgPool } from "../../../../../src/memory/infrastructure";
import { boundJsonValue, boundedBytesFromEnvironment } from "../../../../../src/runtime/boundedValue";
import { redact } from "../../adapters/langGraphEventAdapter";
import {
  currentOrganizationScope,
  organizationStorage,
  scopedDbClient,
  withOrganization,
} from "../../../../../src/studio/infrastructure/withOrganization";
import { log } from "../../logging";
import { asIso } from "../store/helpers";
import { randomUUID } from "node:crypto";
import type {
  AppendEventInput,
  AppendExchangeInput,
  ConversationLeaseClaim,
  ConversationListener,
  ConversationStoreContract,
  CreateApprovalInput,
  CreateConversationInput,
  StoredAgentConversation,
  StoredConversationApproval,
  StoredConversationEvent,
  StoredConversationExchange,
  SubmissionLookupResult,
} from "./contracts";
import { ConversationSubmissionIdConflictError } from "./contracts";
import { InMemoryConversationStore } from "./inMemoryConversationStore";

export interface PostgresConversationStoreOptions {
  recoveryPool?: PgPool;
  instanceId?: string;
  leaseDurationMs?: number;
  leaseRenewalIntervalMs?: number;
  maxPayloadBytes?: number;
}

class ConversationLeaseLostError extends Error {
  constructor(readonly conversationId: string) {
    super(`Execution lease lost for conversation ${conversationId}`);
    this.name = "ConversationLeaseLostError";
  }
}

/**
 * Write-through durable store: hot path stays in-memory (SSE/listeners),
 * mutations persist to Postgres. hydrate() rebuilds the cache after restart.
 */
export class PostgresConversationStore implements ConversationStoreContract {
  private readonly memory: InMemoryConversationStore;
  private writeChain: Promise<void> = Promise.resolve();
  private persistenceError?: Error;
  private readonly maxPayloadBytes: number;
  public readonly instanceId: string;
  public readonly leaseDurationMs: number;
  public readonly leaseRenewalIntervalMs: number;
  private leaseHeartbeatTimer?: NodeJS.Timeout;

  constructor(
    private readonly pool: PgPool,
    private readonly options: PostgresConversationStoreOptions = {},
  ) {
    this.instanceId = options.instanceId ?? randomUUID();
    this.leaseDurationMs = options.leaseDurationMs ?? 120_000;
    this.leaseRenewalIntervalMs =
      options.leaseRenewalIntervalMs !== undefined
        ? options.leaseRenewalIntervalMs
        : Math.min(30_000, Math.floor(this.leaseDurationMs / 3));
    this.maxPayloadBytes = options.maxPayloadBytes
      ?? boundedBytesFromEnvironment(process.env.RUN_EVENT_MAX_PAYLOAD_BYTES, 64 * 1024);
    this.memory = new InMemoryConversationStore({ maxEventPayloadBytes: this.maxPayloadBytes });
    if (this.leaseRenewalIntervalMs > 0) {
      this.startLeaseHeartbeat();
    }
  }

  private query(text: string, values?: unknown[]) {
    const client = scopedDbClient(this.pool);
    if (client) return client.query(text, values);
    const scope = currentOrganizationScope();
    return scope
      ? withOrganization(this.pool, scope.organizationId, scope.principalKind, (c) => c.query(text, values))
      : this.pool.query(text, values);
  }

  private startLeaseHeartbeat(): void {
    if (this.leaseRenewalIntervalMs <= 0 || this.leaseHeartbeatTimer) return;
    this.leaseHeartbeatTimer = setInterval(() => {
      void this.renewHeldLeases().catch(() => {});
    }, this.leaseRenewalIntervalMs);
    this.leaseHeartbeatTimer.unref?.();
  }

  private async renewHeldLeases(): Promise<void> {
    if (this.persistenceError) return;
    if ((this.pool as { ended?: boolean; ending?: boolean }).ended
      || (this.pool as { ended?: boolean; ending?: boolean }).ending) {
      this.close();
      return;
    }
    const tenants = [...new Set(
      this.memory.listWithExecutionOwner(this.instanceId).map((conversation) => conversation.tenantId),
    )];
    for (const tenantId of tenants) {
      const scope = {
        organizationId: tenantId,
        principalKind: "service" as const,
        source: "conversation.heartbeat",
      };
      await organizationStorage.run(scope, () => this.renewTenantLeases(tenantId));
    }
  }

  private async renewTenantLeases(tenantId: string): Promise<void> {
    const ids = (await this.query(
      `UPDATE studio_agent_conversations
          SET execution_lease_expires_at = now() + ($1 || ' milliseconds')::interval,
              execution_heartbeat_at = now(),
              updated_at = now()
        WHERE tenant_id = $2
          AND execution_owner_id = $3
          AND execution_lease_expires_at > now()
        RETURNING id`,
      [this.leaseDurationMs, tenantId, this.instanceId],
    )).rows.map((row) => String(row.id));

    for (const id of ids) {
      this.memory.renewLease(id, this.instanceId, this.leaseDurationMs);
    }
  }

  close(): void {
    if (this.leaseHeartbeatTimer) {
      clearInterval(this.leaseHeartbeatTimer);
      this.leaseHeartbeatTimer = undefined;
    }
  }

  assertHealthy(): void {
    if (this.persistenceError) {
      throw new Error(`Conversation persistence is unavailable: ${this.persistenceError.message}`);
    }
  }

  async flush(): Promise<void> {
    await this.writeChain;
    this.assertHealthy();
  }

  private enqueueFor(conversationId: string, operation: () => Promise<void>): void {
    const ambient = currentOrganizationScope();
    const tenantId = this.memory.getConversation(conversationId)?.tenantId ?? ambient?.organizationId;
    const scope = tenantId
      ? Object.freeze({
        organizationId: tenantId,
        principalKind: ambient?.principalKind ?? ("service" as const),
        source: "conversation.persistence",
      })
      : undefined;
    this.writeChain = this.writeChain.then(async () => {
      if (this.persistenceError) return;
      await organizationStorage.run(scope, () =>
        scope
          ? withOrganization(this.pool, scope.organizationId, scope.principalKind, operation, { retryConnection: true })
          : operation(),
      );
    }).catch((error) => {
      if (error instanceof ConversationLeaseLostError) {
        log.warn("conversation.execution_lease_lost", { conversationId: error.conversationId, instanceId: this.instanceId });
        return;
      }
      if (!this.persistenceError) {
        this.persistenceError = error instanceof Error ? error : new Error(String(error));
      }
      console.error("Conversation persistence failed:", this.persistenceError.message);
    });
  }

  private requireOwnedUpdate(conversationId: string, result: { rowCount?: number | null }): void {
    if (result.rowCount === 0) throw new ConversationLeaseLostError(conversationId);
  }

  createConversation(input: CreateConversationInput): StoredAgentConversation {
    this.assertHealthy();
    const created = this.memory.createConversation(input);
    this.enqueueFor(created.id, () => this.persistConversationInsert(created));
    return created;
  }

  getConversation(conversationId: string): StoredAgentConversation | undefined {
    return this.memory.getConversation(conversationId);
  }

  listByRun(runId: string, tenantId?: string): StoredAgentConversation[] {
    return this.memory.listByRun(runId, tenantId);
  }

  updateConversation(
    conversationId: string,
    patch: Partial<StoredAgentConversation>,
  ): StoredAgentConversation | undefined {
    this.assertHealthy();
    const updated = this.memory.updateConversation(conversationId, patch);
    if (updated) {
      this.enqueueFor(conversationId, () => this.persistConversationUpdate(updated));
    }
    return updated;
  }

  findBySessionKey(
    runId: string,
    sessionKey: string,
    tenantId?: string,
  ): StoredAgentConversation | undefined {
    return this.memory.findBySessionKey(runId, sessionKey, tenantId);
  }

  appendExchange(input: AppendExchangeInput): StoredConversationExchange {
    this.assertHealthy();
    const exchange = this.memory.appendExchange(input);
    this.enqueueFor(input.conversationId, () => this.persistExchangeInsert(exchange));
    return exchange;
  }

  getExchange(exchangeId: string): StoredConversationExchange | undefined {
    return this.memory.getExchange(exchangeId);
  }

  listExchanges(conversationId: string): StoredConversationExchange[] {
    return this.memory.listExchanges(conversationId);
  }

  findBySubmissionId(
    conversationId: string,
    submissionId: string,
    contentHash?: string,
  ): SubmissionLookupResult {
    return this.memory.findBySubmissionId(conversationId, submissionId, contentHash);
  }

  countPendingUserExchanges(conversationId: string): number {
    return this.memory.countPendingUserExchanges(conversationId);
  }

  countActiveUserExchanges(runId: string, tenantId?: string): number {
    return this.memory.countActiveUserExchanges(runId, tenantId);
  }

  updateExchange(
    exchangeId: string,
    patch: Partial<StoredConversationExchange>,
  ): StoredConversationExchange | undefined {
    this.assertHealthy();
    const updated = this.memory.updateExchange(exchangeId, patch);
    if (updated) {
      this.enqueueFor(updated.conversationId, () => this.persistExchangeUpdate(updated));
    }
    return updated;
  }

  appendEvent(input: AppendEventInput): ConversationEvent {
    this.assertHealthy();
    const event = this.memory.appendEvent(input);
    const stored: StoredConversationEvent = {
      id: event.id,
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      exchangeId: input.exchangeId,
      sequence: event.sequence,
      type: event.type,
      payload: event.payload,
      timestamp: event.timestamp,
    };
    this.enqueueFor(input.conversationId, () => this.persistEventInsert(stored));
    return event;
  }

  listEventsAfter(conversationId: string, afterSequence = 0): ConversationEvent[] {
    return this.memory.listEventsAfter(conversationId, afterSequence);
  }

  subscribe(conversationId: string, listener: ConversationListener): () => void {
    return this.memory.subscribe(conversationId, listener);
  }

  addApproval(input: CreateApprovalInput): StoredConversationApproval {
    this.assertHealthy();
    const approval = this.memory.addApproval(input);
    this.enqueueFor(input.conversationId, () => this.persistApprovalInsert(approval));
    return approval;
  }

  getApproval(approvalId: string): StoredConversationApproval | undefined {
    return this.memory.getApproval(approvalId);
  }

  listApprovals(conversationId: string, exchangeId?: string): StoredConversationApproval[] {
    return this.memory.listApprovals(conversationId, exchangeId);
  }

  updateApproval(
    approvalId: string,
    patch: Partial<StoredConversationApproval>,
  ): StoredConversationApproval | undefined {
    this.assertHealthy();
    const updated = this.memory.updateApproval(approvalId, patch);
    if (updated) {
      this.enqueueFor(updated.conversationId, () => this.persistApprovalUpdate(updated));
    }
    return updated;
  }

  async claimLease(
    conversationId: string,
    ownerId: string,
    leaseDurationMs: number,
  ): Promise<ConversationLeaseClaim | null> {
    this.assertHealthy();
    const before = this.memory.getConversation(conversationId);
    const claim = this.memory.claimLease(conversationId, ownerId, leaseDurationMs);
    if (!claim) return null;
    const tenantId = before?.tenantId ?? this.memory.getConversation(conversationId)?.tenantId;
    try {
      await this.persistLeaseClaim(conversationId, ownerId, claim, tenantId);
    } catch (error) {
      if (before) {
        this.memory.updateConversation(conversationId, {
          executionOwnerId: before.executionOwnerId,
          executionLeaseExpiresAt: before.executionLeaseExpiresAt,
          executionHeartbeatAt: before.executionHeartbeatAt,
        });
      } else {
        this.memory.releaseLease(conversationId, ownerId);
      }
      if (error instanceof ConversationLeaseLostError) return null;
      throw error;
    }
    return claim;
  }

  private async persistLeaseClaim(
    conversationId: string,
    ownerId: string,
    claim: ConversationLeaseClaim,
    tenantId?: string,
  ): Promise<void> {
    const ambient = currentOrganizationScope();
    const scope = tenantId
      ? Object.freeze({
        organizationId: tenantId,
        principalKind: ambient?.principalKind ?? ("service" as const),
        source: "conversation.lease",
      })
      : undefined;
    const operation = async () => {
      const result = await this.query(
        `UPDATE studio_agent_conversations
            SET execution_owner_id = $2,
                execution_lease_expires_at = $3::timestamptz,
                execution_heartbeat_at = $4::timestamptz,
                updated_at = now()
          WHERE id = $1
            AND tenant_id = $5
            AND (
              execution_owner_id IS NULL
              OR execution_lease_expires_at <= now()
              OR execution_owner_id = $2
            )`,
        [conversationId, ownerId, claim.leaseExpiresAt, claim.heartbeatAt, tenantId],
      );
      if (result.rowCount === 0) {
        throw new ConversationLeaseLostError(conversationId);
      }
    };
    await organizationStorage.run(scope, () =>
      scope
        ? withOrganization(this.pool, scope.organizationId, scope.principalKind, operation)
        : operation(),
    );
  }

  renewLease(
    conversationId: string,
    ownerId: string,
    leaseDurationMs: number,
  ): ConversationLeaseClaim | null {
    this.assertHealthy();
    const claim = this.memory.renewLease(conversationId, ownerId, leaseDurationMs);
    if (!claim) return null;
    this.enqueueFor(conversationId, async () => {
      const result = await this.query(
        `UPDATE studio_agent_conversations
            SET execution_lease_expires_at = $3::timestamptz,
                execution_heartbeat_at = $4::timestamptz,
                updated_at = now()
          WHERE id = $1 AND execution_owner_id = $2 AND execution_lease_expires_at > now()`,
        [conversationId, ownerId, claim.leaseExpiresAt, claim.heartbeatAt],
      );
      this.requireOwnedUpdate(conversationId, result);
    });
    return claim;
  }

  releaseLease(conversationId: string, ownerId: string): boolean {
    this.assertHealthy();
    if (!this.memory.releaseLease(conversationId, ownerId)) return false;
    this.enqueueFor(conversationId, async () => {
      await this.query(
        `UPDATE studio_agent_conversations
            SET execution_owner_id = NULL,
                execution_lease_expires_at = NULL,
                execution_heartbeat_at = NULL,
                updated_at = now()
          WHERE id = $1 AND execution_owner_id = $2`,
        [conversationId, ownerId],
      );
    });
    return true;
  }

  listExpiredLeaseConversationIds(now = new Date()): string[] {
    return this.memory.listExpiredLeaseConversationIds(now);
  }

  listByRetention(now = new Date()): Promise<string[]> | string[] {
    return this.memory.listByRetention(now);
  }

  async hydrate(): Promise<void> {
    const scope = currentOrganizationScope();
    if (!scope && this.options.recoveryPool) {
      const tenants = await this.options.recoveryPool.query("SELECT tenant_id FROM studio_recovery_organizations()");
      for (const row of tenants.rows) {
        await withOrganization(this.pool, String(row.tenant_id), "service", () => this.hydrate());
      }
      return;
    }

    const conversations = scope
      ? await this.query("SELECT * FROM studio_agent_conversations WHERE tenant_id = $1 ORDER BY created_at ASC", [scope.organizationId])
      : await this.query("SELECT * FROM studio_agent_conversations ORDER BY created_at ASC");
    for (const row of conversations.rows) {
      const conversation = conversationFromRow(row);
      const exchanges = (await this.query(
        "SELECT * FROM studio_agent_conversation_exchanges WHERE conversation_id = $1 ORDER BY sequence ASC",
        [conversation.id],
      )).rows.map(exchangeFromRow);
      const events = (await this.query(
        "SELECT * FROM studio_agent_conversation_events WHERE conversation_id = $1 ORDER BY sequence ASC",
        [conversation.id],
      )).rows.map(eventFromRow);
      const approvals = (await this.query(
        "SELECT * FROM studio_agent_conversation_approvals WHERE conversation_id = $1 ORDER BY requested_at ASC",
        [conversation.id],
      )).rows.map(approvalFromRow);
      this.memory.restoreFromPersistence(conversation, exchanges, events, approvals);
    }
  }

  private boundJsonPersist(value: unknown): string {
    return JSON.stringify(boundJsonValue(redact(value), this.maxPayloadBytes) ?? null);
  }

  private async persistConversationInsert(conversation: StoredAgentConversation): Promise<void> {
    await this.query(
      `INSERT INTO studio_agent_conversations (
         id, tenant_id, run_id, agent_id, agent_name, node_id, node_name, session_key, session_mode,
         backend_type, provider, continuation_kind, origin, source_conversation_id, context_seed_hash,
         turn_number, branch_key, fanout_item_index, fanout_item_label, subgraph_path, latest_session_id,
         session_id_chain, availability_state, availability_reason, exchange_count, last_activity_at,
         retention_expires_at, execution_owner_id, execution_lease_expires_at, execution_heartbeat_at,
         created_at, updated_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22::jsonb,
         $23,$24,$25,$26::timestamptz,$27::timestamptz,$28,$29::timestamptz,$30::timestamptz,$31::timestamptz,$32::timestamptz
       )
       ON CONFLICT (id) DO UPDATE SET
         agent_name = EXCLUDED.agent_name,
         latest_session_id = EXCLUDED.latest_session_id,
         session_id_chain = EXCLUDED.session_id_chain,
         availability_state = EXCLUDED.availability_state,
         availability_reason = EXCLUDED.availability_reason,
         exchange_count = EXCLUDED.exchange_count,
         last_activity_at = EXCLUDED.last_activity_at,
         retention_expires_at = EXCLUDED.retention_expires_at,
         execution_owner_id = EXCLUDED.execution_owner_id,
         execution_lease_expires_at = EXCLUDED.execution_lease_expires_at,
         execution_heartbeat_at = EXCLUDED.execution_heartbeat_at,
         updated_at = now()`,
      conversationParams(conversation),
    );
  }

  private async persistConversationUpdate(conversation: StoredAgentConversation): Promise<void> {
    await this.query(
      `UPDATE studio_agent_conversations SET
         session_key = $2,
         latest_session_id = $3,
         session_id_chain = $4::jsonb,
         availability_state = $5,
         availability_reason = $6,
         exchange_count = $7,
         last_activity_at = $8::timestamptz,
         retention_expires_at = $9::timestamptz,
         execution_owner_id = $10,
         execution_lease_expires_at = $11::timestamptz,
         execution_heartbeat_at = $12::timestamptz,
         turn_number = $13,
         updated_at = now()
       WHERE id = $1`,
      [
        conversation.id,
        conversation.sessionKey ?? null,
        conversation.latestSessionId ?? null,
        JSON.stringify(conversation.sessionIdChain ?? []),
        conversation.availabilityState,
        conversation.availabilityReason ?? null,
        conversation.exchangeCount,
        conversation.lastActivityAt,
        conversation.retentionExpiresAt,
        conversation.executionOwnerId ?? null,
        conversation.executionLeaseExpiresAt ?? null,
        conversation.executionHeartbeatAt ?? null,
        conversation.turnNumber,
      ],
    );
  }

  private async persistExchangeInsert(exchange: StoredConversationExchange): Promise<void> {
    try {
      await this.query(
        `INSERT INTO studio_agent_conversation_exchanges (
           id, tenant_id, conversation_id, run_id, sequence, source, sender_user_id, sender_display_name,
           workflow_invocation_id, submission_id, content_hash, message, message_truncated, status, reply,
           reply_truncated, output, tool_activity, policy_denials, error_code, error_message, session_id_before,
           session_id_after, submitted_at, started_at, completed_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19::jsonb,$20,$21,$22,$23,
           $24::timestamptz,$25::timestamptz,$26::timestamptz
         )
         ON CONFLICT (conversation_id, sequence) DO NOTHING`,
        exchangeParams(exchange, this.maxPayloadBytes),
      );
    } catch (err: unknown) {
      const pgErr = err as { code?: string; constraint?: string };
      if (pgErr.code !== "23505" || !exchange.submissionId) throw err;
      const existing = await this.query(
        `SELECT * FROM studio_agent_conversation_exchanges
          WHERE conversation_id = $1 AND submission_id = $2 LIMIT 1`,
        [exchange.conversationId, exchange.submissionId],
      );
      const row = existing.rows[0];
      if (!row) throw err;
      const stored = exchangeFromRow(row);
      if (stored.contentHash && exchange.contentHash && stored.contentHash !== exchange.contentHash) {
        throw new ConversationSubmissionIdConflictError(exchange.conversationId, exchange.submissionId!);
      }
    }
  }

  private async persistExchangeUpdate(exchange: StoredConversationExchange): Promise<void> {
    await this.query(
      `UPDATE studio_agent_conversation_exchanges SET
         status = $2,
         reply = $3,
         reply_truncated = $4,
         output = $5::jsonb,
         tool_activity = $6::jsonb,
         policy_denials = $7::jsonb,
         error_code = $8,
         error_message = $9,
         session_id_before = $10,
         session_id_after = $11,
         started_at = $12::timestamptz,
         completed_at = $13::timestamptz
       WHERE id = $1`,
      [
        exchange.id,
        exchange.status,
        exchange.reply ?? null,
        exchange.replyTruncated,
        exchange.output ? JSON.stringify(boundJsonValue(redact(exchange.output), this.maxPayloadBytes)) : null,
        JSON.stringify(boundJsonValue(redact(exchange.toolActivity ?? []), this.maxPayloadBytes)),
        JSON.stringify(boundJsonValue(redact(exchange.policyDenials ?? []), this.maxPayloadBytes)),
        exchange.errorCode ?? null,
        exchange.errorMessage ? String(redact(exchange.errorMessage)).slice(0, 12_000) : null,
        exchange.sessionIdBefore ?? null,
        exchange.sessionIdAfter ?? null,
        exchange.startedAt ?? null,
        exchange.completedAt ?? null,
      ],
    );
    const conversation = this.memory.getConversation(exchange.conversationId);
    if (conversation) {
      await this.persistConversationUpdate(conversation);
    }
  }

  private async persistEventInsert(event: StoredConversationEvent): Promise<void> {
    await this.query(
      `INSERT INTO studio_agent_conversation_events (
         id, tenant_id, conversation_id, exchange_id, sequence, type, payload, timestamp
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::timestamptz)
       ON CONFLICT (conversation_id, sequence) DO NOTHING`,
      [
        event.id,
        event.tenantId,
        event.conversationId,
        event.exchangeId ?? null,
        event.sequence,
        event.type,
        this.boundJsonPersist(event.payload ?? {}),
        event.timestamp,
      ],
    );
  }

  private async persistApprovalInsert(approval: StoredConversationApproval): Promise<void> {
    await this.query(
      `INSERT INTO studio_agent_conversation_approvals (
         id, tenant_id, run_id, conversation_id, exchange_id, status, message, tool_id, context,
         reviewer_id, reviewer_role, response, requested_at, resolved_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13::timestamptz,$14::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         response = EXCLUDED.response,
         reviewer_id = EXCLUDED.reviewer_id,
         reviewer_role = EXCLUDED.reviewer_role,
         resolved_at = EXCLUDED.resolved_at`,
      approvalParams(approval, this.maxPayloadBytes),
    );
  }

  private async persistApprovalUpdate(approval: StoredConversationApproval): Promise<void> {
    await this.query(
      `UPDATE studio_agent_conversation_approvals SET
         status = $2,
         response = $3,
         reviewer_id = $4,
         reviewer_role = $5,
         resolved_at = $6::timestamptz,
         context = $7::jsonb
       WHERE id = $1`,
      [
        approval.id,
        approval.status,
        approval.response ?? null,
        approval.reviewerId ?? null,
        approval.reviewerRole ?? null,
        approval.resolvedAt ?? null,
        approval.context ? this.boundJsonPersist(approval.context) : null,
      ],
    );
  }
}

function conversationFromRow(row: Record<string, unknown>): StoredAgentConversation {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    runId: String(row.run_id),
    agentId: String(row.agent_id),
    agentName: String(row.agent_name),
    nodeId: String(row.node_id),
    nodeName: String(row.node_name),
    sessionKey: row.session_key ? String(row.session_key) : undefined,
    sessionMode: String(row.session_mode) as StoredAgentConversation["sessionMode"],
    backendType: String(row.backend_type) as StoredAgentConversation["backendType"],
    provider: String(row.provider),
    continuationKind: String(row.continuation_kind) as StoredAgentConversation["continuationKind"],
    origin: String(row.origin) as StoredAgentConversation["origin"],
    sourceConversationId: row.source_conversation_id ? String(row.source_conversation_id) : undefined,
    contextSeedHash: row.context_seed_hash ? String(row.context_seed_hash) : undefined,
    turnNumber: Number(row.turn_number ?? 1),
    branchKey: row.branch_key ? String(row.branch_key) : undefined,
    fanoutItemIndex: row.fanout_item_index === null || row.fanout_item_index === undefined
      ? undefined
      : Number(row.fanout_item_index),
    fanoutItemLabel: row.fanout_item_label ? String(row.fanout_item_label) : undefined,
    subgraphPath: Array.isArray(row.subgraph_path) ? row.subgraph_path.map(String) : undefined,
    latestSessionId: row.latest_session_id ? String(row.latest_session_id) : undefined,
    sessionIdChain: Array.isArray(row.session_id_chain) ? row.session_id_chain.map(String) : [],
    availabilityState: String(row.availability_state) as StoredAgentConversation["availabilityState"],
    availabilityReason: row.availability_reason ? String(row.availability_reason) : undefined,
    exchangeCount: Number(row.exchange_count ?? 0),
    lastActivityAt: asIso(row.last_activity_at),
    retentionExpiresAt: asIso(row.retention_expires_at),
    executionOwnerId: row.execution_owner_id ? String(row.execution_owner_id) : undefined,
    executionLeaseExpiresAt: row.execution_lease_expires_at ? asIso(row.execution_lease_expires_at) : undefined,
    executionHeartbeatAt: row.execution_heartbeat_at ? asIso(row.execution_heartbeat_at) : undefined,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  };
}

function exchangeFromRow(row: Record<string, unknown>): StoredConversationExchange {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    conversationId: String(row.conversation_id),
    runId: String(row.run_id),
    sequence: Number(row.sequence),
    source: String(row.source) as StoredConversationExchange["source"],
    senderUserId: row.sender_user_id ? String(row.sender_user_id) : undefined,
    senderDisplayName: row.sender_display_name ? String(row.sender_display_name) : undefined,
    workflowInvocationId: row.workflow_invocation_id ? String(row.workflow_invocation_id) : undefined,
    submissionId: row.submission_id ? String(row.submission_id) : undefined,
    contentHash: row.content_hash ? String(row.content_hash) : undefined,
    message: String(row.message ?? ""),
    messageTruncated: row.message_truncated === true,
    status: String(row.status) as StoredConversationExchange["status"],
    reply: row.reply ? String(row.reply) : undefined,
    replyTruncated: row.reply_truncated === true,
    output: (row.output as StoredConversationExchange["output"]) ?? undefined,
    toolActivity: (row.tool_activity as StoredConversationExchange["toolActivity"]) ?? [],
    policyDenials: (row.policy_denials as StoredConversationExchange["policyDenials"]) ?? [],
    errorCode: row.error_code ? String(row.error_code) as StoredConversationExchange["errorCode"] : undefined,
    errorMessage: row.error_message ? String(row.error_message) : undefined,
    sessionIdBefore: row.session_id_before ? String(row.session_id_before) : undefined,
    sessionIdAfter: row.session_id_after ? String(row.session_id_after) : undefined,
    submittedAt: asIso(row.submitted_at),
    startedAt: row.started_at ? asIso(row.started_at) : undefined,
    completedAt: row.completed_at ? asIso(row.completed_at) : undefined,
  };
}

function eventFromRow(row: Record<string, unknown>): StoredConversationEvent {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    conversationId: String(row.conversation_id),
    exchangeId: row.exchange_id ? String(row.exchange_id) : undefined,
    sequence: Number(row.sequence),
    type: String(row.type) as StoredConversationEvent["type"],
    payload: (row.payload as Record<string, unknown>) ?? {},
    timestamp: asIso(row.timestamp),
  };
}

function approvalFromRow(row: Record<string, unknown>): StoredConversationApproval {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    runId: String(row.run_id),
    conversationId: String(row.conversation_id),
    exchangeId: String(row.exchange_id),
    status: String(row.status) as StoredConversationApproval["status"],
    message: String(row.message ?? ""),
    toolId: row.tool_id ? String(row.tool_id) : undefined,
    context: (row.context as Record<string, unknown>) ?? undefined,
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : undefined,
    reviewerRole: row.reviewer_role ? String(row.reviewer_role) : undefined,
    response: row.response ? String(row.response) : undefined,
    requestedAt: asIso(row.requested_at),
    resolvedAt: row.resolved_at ? asIso(row.resolved_at) : undefined,
  };
}

function conversationParams(conversation: StoredAgentConversation): unknown[] {
  return [
    conversation.id,
    conversation.tenantId,
    conversation.runId,
    conversation.agentId,
    conversation.agentName,
    conversation.nodeId,
    conversation.nodeName,
    conversation.sessionKey ?? null,
    conversation.sessionMode,
    conversation.backendType,
    conversation.provider,
    conversation.continuationKind,
    conversation.origin,
    conversation.sourceConversationId ?? null,
    conversation.contextSeedHash ?? null,
    conversation.turnNumber,
    conversation.branchKey ?? null,
    conversation.fanoutItemIndex ?? null,
    conversation.fanoutItemLabel ?? null,
    conversation.subgraphPath ? JSON.stringify(conversation.subgraphPath) : null,
    conversation.latestSessionId ?? null,
    JSON.stringify(conversation.sessionIdChain ?? []),
    conversation.availabilityState,
    conversation.availabilityReason ?? null,
    conversation.exchangeCount,
    conversation.lastActivityAt,
    conversation.retentionExpiresAt,
    conversation.executionOwnerId ?? null,
    conversation.executionLeaseExpiresAt ?? null,
    conversation.executionHeartbeatAt ?? null,
    conversation.createdAt,
    conversation.updatedAt,
  ];
}

function exchangeParams(exchange: StoredConversationExchange, maxPayloadBytes: number): unknown[] {
  return [
    exchange.id,
    exchange.tenantId,
    exchange.conversationId,
    exchange.runId,
    exchange.sequence,
    exchange.source,
    exchange.senderUserId ?? null,
    exchange.senderDisplayName ?? null,
    exchange.workflowInvocationId ?? null,
    exchange.submissionId ?? null,
    exchange.contentHash ?? null,
    exchange.message,
    exchange.messageTruncated,
    exchange.status,
    exchange.reply ?? null,
    exchange.replyTruncated,
    exchange.output ? JSON.stringify(boundJsonValue(redact(exchange.output), maxPayloadBytes)) : null,
    JSON.stringify(boundJsonValue(redact(exchange.toolActivity ?? []), maxPayloadBytes)),
    JSON.stringify(boundJsonValue(redact(exchange.policyDenials ?? []), maxPayloadBytes)),
    exchange.errorCode ?? null,
    exchange.errorMessage ? String(redact(exchange.errorMessage)).slice(0, 12_000) : null,
    exchange.sessionIdBefore ?? null,
    exchange.sessionIdAfter ?? null,
    exchange.submittedAt,
    exchange.startedAt ?? null,
    exchange.completedAt ?? null,
  ];
}

function approvalParams(approval: StoredConversationApproval, maxPayloadBytes: number): unknown[] {
  return [
    approval.id,
    approval.tenantId,
    approval.runId,
    approval.conversationId,
    approval.exchangeId,
    approval.status,
    String(redact(approval.message)).slice(0, 12_000),
    approval.toolId ?? null,
    approval.context ? JSON.stringify(boundJsonValue(redact(approval.context), maxPayloadBytes)) : null,
    approval.reviewerId ?? null,
    approval.reviewerRole ?? null,
    approval.response ? String(redact(approval.response)).slice(0, 12_000) : null,
    approval.requestedAt,
    approval.resolvedAt ?? null,
  ];
}
