/**
 * PostgreSQL conversation durability tests (Feature 024 — T044).
 */

import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createAgentRecord, createToolRecord, nowIso, uid } from "@multi-agent/types";
import {
  ConversationCoordinator,
  ConversationCoordinatorError,
  ConversationPolicyService,
  ConversationRunner,
  conversationPolicyDepsFromRunStore,
  InMemoryConversationStore,
  PostgresConversationStore,
  pruneExpiredConversationSessions,
  recoverInterruptedConversations,
} from "../apps/server/src/runtime/conversation";
import { PostgresRunStore } from "../apps/server/src/runtime/runStore";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { ConversationApiService } from "../apps/server/src/api/runs/conversationApiService";
import { PostgresStudioStore } from "../src/studio/infrastructure/postgres-studio-store";
import { createPgOrganizationScopeRunner } from "../src/studio/infrastructure/organizationJobScope";
import { PostgresBudgetStore } from "../apps/server/src/budgets/budgetStore";
import { RunBudgetController } from "../apps/server/src/budgets/runBudgetController";
import { BudgetedAgentRuntime } from "../apps/server/src/budgets/budgetedAgentRuntime";
import { seedUs2 } from "./organizationUs2Fixtures";
import { runStudioMigrations } from "../src/studio/infrastructure/migrate";
import { withOrganization } from "../src/studio/infrastructure/withOrganization";

const databaseUrl = process.env.MEMORY_TEST_DATABASE_URL;

const describePostgres = databaseUrl ? describe : describe.skip;

function conversationSeed(overrides: Record<string, unknown> = {}) {
  return {
    id: uid("conv"),
    tenantId: "org-conv-persist",
    runId: `run-${uid("pg")}`,
    agentId: "agent-1",
    agentName: "Persisted Agent",
    nodeId: "node-1",
    nodeName: "Node",
    sessionMode: "stateless" as const,
    backendType: "cli" as const,
    provider: "codex",
    continuationKind: "provider_session" as const,
    origin: "workflow" as const,
    turnNumber: 1,
    availabilityState: "active" as const,
    lastActivityAt: nowIso(),
    retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    ...overrides,
  };
}

describe("agent conversation durability behaviors (T044 in-memory)", () => {
  it("rejects duplicate submissionId with different content and caps the queue", async () => {
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({
      store,
      maxPendingPerConversation: 5,
    });
    const conversation = await coordinator.ensureWorkflowConversation(conversationSeed({
      tenantId: "org-1",
      runId: "run-fifo",
    }));

    const first = await coordinator.queueUserMessage({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-fifo",
      message: "hello",
      submissionId: "sub-dup",
      senderUserId: "user-1",
    });
    expect(first.idempotentReplay).toBe(false);

    const trials = await Promise.all(
      Array.from({ length: 50 }, () =>
        coordinator.queueUserMessage({
          tenantId: "org-1",
          conversationId: conversation.id,
          runId: "run-fifo",
          message: "hello",
          submissionId: "sub-dup",
          senderUserId: "user-1",
        }),
      ),
    );
    expect(trials.every((result) => result.idempotentReplay && result.exchange.id === first.exchange.id)).toBe(true);

    await expect(
      coordinator.queueUserMessage({
        tenantId: "org-1",
        conversationId: conversation.id,
        runId: "run-fifo",
        message: "different",
        submissionId: "sub-dup",
        senderUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "SUBMISSION_ID_CONFLICT", status: 409 });

    for (let i = 1; i <= 4; i += 1) {
      await coordinator.queueUserMessage({
        tenantId: "org-1",
        conversationId: conversation.id,
        runId: "run-fifo",
        message: `msg-${i}`,
        submissionId: `sub-${i}`,
        senderUserId: "user-1",
      });
    }

    await expect(
      coordinator.queueUserMessage({
        tenantId: "org-1",
        conversationId: conversation.id,
        runId: "run-fifo",
        message: "overflow",
        submissionId: "sub-overflow",
        senderUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "CONVERSATION_QUEUE_FULL", status: 429 });

    const queued = store.listExchanges(conversation.id)
      .filter((exchange) => exchange.source === "user" && exchange.status === "queued")
      .map((exchange) => exchange.message);
    expect(queued).toEqual(["hello", "msg-1", "msg-2", "msg-3", "msg-4"]);
  });

  it("cancels queued exchanges and recovers interrupted running exchanges on lease expiry", async () => {
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({
      store,
      ownerId: "owner-a",
      leaseDurationMs: 60_000,
    });
    const conversation = await coordinator.ensureWorkflowConversation(conversationSeed({
      tenantId: "org-1",
      runId: "run-recover",
      latestSessionId: "sess-1",
    }));

    const queued = await coordinator.queueUserMessage({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-recover",
      message: "queued later",
      submissionId: "sub-q",
      senderUserId: "user-1",
    });
    const cancelled = await coordinator.cancelExchange(queued.exchange.id);
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.exchange.status).toBe("cancelled");

    const running = store.appendExchange({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-recover",
      source: "user",
      status: "running",
      message: "in flight",
      submissionId: "sub-run",
      senderUserId: "user-1",
    });
    await store.claimLease(conversation.id, "dead-owner", 1);
    store.updateConversation(conversation.id, {
      executionLeaseExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    });

    const nextQueued = await coordinator.queueUserMessage({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-recover",
      message: "after restart",
      submissionId: "sub-after",
      senderUserId: "user-1",
    });

    const pumped: string[] = [];
    const recovery = await recoverInterruptedConversations({
      store,
      coordinator: new ConversationCoordinator({ store, ownerId: "owner-b" }),
      ownerId: "owner-b",
      pump: async (id) => {
        pumped.push(id);
      },
    });

    expect(recovery.interrupted).toContain(running.id);
    expect(store.getExchange(running.id)?.status).toBe("interrupted");
    expect(store.getExchange(running.id)?.errorCode).toBe("SERVER_RESTART");
    expect(recovery.resumed).toContain(conversation.id);
    expect(pumped).toEqual([conversation.id]);
    expect(store.getExchange(nextQueued.exchange.id)?.status).toBe("queued");

    store.updateConversation(conversation.id, {
      retentionExpiresAt: new Date(Date.now() - 1_000).toISOString(),
      latestSessionId: "sess-1",
    });
    const pruned = await pruneExpiredConversationSessions(store);
    expect(pruned).toBe(1);
    expect(store.getConversation(conversation.id)?.latestSessionId).toBeUndefined();
    expect(store.getConversation(conversation.id)?.availabilityReason).toBe("retention_expired");
  });
});

describePostgres("agent conversation PostgreSQL persistence (T044)", () => {
  let admin: Pool;
  let pool: Pool;
  let schema: string;
  const tenantId = "org-conv-persist";
  const otherTenantId = "org-conv-other";

  beforeAll(async () => {
    if (!databaseUrl) return;
    schema = `agent_conv_${randomUUID().replace(/-/g, "")}`;
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema},public`,
      max: 4,
    });
    await runStudioMigrations(pool);
  }, 60_000);

  afterAll(async () => {
    if (!databaseUrl) return;
    await pool?.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }, 30_000);

  async function seedRun(runId: string, ownerTenantId = tenantId): Promise<void> {
    await withOrganization(pool, ownerTenantId, "service", async () => {
      const runStore = new PostgresRunStore(pool);
      runStore.create(
        {
          id: runId,
          workflowId: "wf-1",
          status: "completed",
          startedAt: nowIso(),
          metadata: {},
          tenantId: ownerTenantId,
          ownerId: "owner",
        },
        undefined,
        undefined,
        { userId: "owner", tenantId: ownerTenantId },
      );
      await runStore.flush();
    });
  }

  it("hydrates conversations and exchanges written through PostgresConversationStore", async () => {
    const runId = `run-${uid("pg")}`;
    const conversationId = uid("conv");
    const exchangeMessage = "persisted exchange message";
    await seedRun(runId);

    await withOrganization(pool, tenantId, "service", async () => {
      const writer = new PostgresConversationStore(pool);
      const conversation = writer.createConversation(conversationSeed({
        id: conversationId,
        tenantId,
        runId,
      }));
      writer.appendExchange({
        tenantId,
        conversationId: conversation.id,
        runId,
        source: "workflow",
        status: "completed",
        message: exchangeMessage,
        reply: "persisted reply",
        startedAt: nowIso(),
        completedAt: nowIso(),
      });
      await writer.flush();
      writer.close();
    });

    await withOrganization(pool, tenantId, "service", async () => {
      const reader = new PostgresConversationStore(pool);
      await reader.hydrate();

      const conversation = reader.getConversation(conversationId);
      expect(conversation?.runId).toBe(runId);
      expect(conversation?.agentName).toBe("Persisted Agent");

      const exchanges = reader.listExchanges(conversationId);
      expect(exchanges).toHaveLength(1);
      expect(exchanges[0]?.message).toBe(exchangeMessage);
      expect(exchanges[0]?.reply).toBe("persisted reply");

      reader.close();
    });

    await withOrganization(pool, otherTenantId, "service", async () => {
      const reader = new PostgresConversationStore(pool);
      await reader.hydrate();
      expect(reader.getConversation(conversationId)).toBeUndefined();
      reader.close();
    });
  });

  it("enforces RLS tenant isolation for conversation rows under studio_app", async () => {
    const runId = `run-${uid("rls")}`;
    const conversationId = uid("conv-rls");
    await seedRun(runId);

    await withOrganization(pool, tenantId, "service", async () => {
      const writer = new PostgresConversationStore(pool);
      writer.createConversation(conversationSeed({
        id: conversationId,
        tenantId,
        runId,
      }));
      await writer.flush();
      writer.close();
    });

    await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO studio_app`);
    await admin.query(`GRANT ALL ON ALL TABLES IN SCHEMA "${schema}" TO studio_app`);
    await admin.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${schema}" TO studio_app`);
    await admin.query(`GRANT studio_app TO CURRENT_USER`);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE studio_app");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [otherTenantId]);
      await client.query("SELECT set_config('app.principal_kind', 'user', true)");
      const outsider = await client.query(
        "SELECT id FROM studio_agent_conversations WHERE id = $1",
        [conversationId],
      );
      expect(outsider.rows).toHaveLength(0);

      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const owner = await client.query(
        "SELECT id FROM studio_agent_conversations WHERE id = $1",
        [conversationId],
      );
      expect(owner.rows).toHaveLength(1);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    } finally {
      client.release();
    }
  });

  it("scopes background exchanges per query and commits approvals while waiting", async () => {
    await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO studio_app`);
    await admin.query(`GRANT ALL ON ALL TABLES IN SCHEMA "${schema}" TO studio_app`);
    await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${schema}" TO studio_app`);
    await admin.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${schema}" TO studio_app`);
    await admin.query("GRANT studio_app TO CURRENT_USER");
    const org = `org-${uid("scope")}`;
    const runId = `run-${uid("scope")}`;
    for (const user of ["owner", "admin", "member", "viewer"]) {
      await pool.query("INSERT INTO studio_users (id,email,password_hash,status) VALUES ($1,$2,'hash','active') ON CONFLICT (id) DO NOTHING", [user, `${user}-scope@test.local`]);
    }
    const setup = new PostgresStudioStore(pool);
    await withOrganization(pool, org, "service", () => seedUs2(setup, org));
    await seedRun(runId, org);
    const agent = { ...createAgentRecord({ name: "Shared", backend: { type: "cli", provider: "codex" } }), tenantId: org };
    const tool = { ...createToolRecord({ name: "Shared tool" }), tenantId: org };
    for (const [table, item] of [["studio_agents", agent], ["studio_tools", tool]] as const) {
      await pool.query(`INSERT INTO ${table} (id,name,record,owner_id,tenant_id,is_system,created_at,updated_at) VALUES ($1,$2,$3::jsonb,'another-member',$4,false,$5,$6)`, [item.id, item.name, JSON.stringify(item), org, item.createdAt, item.updatedAt]);
    }
    const appPool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public -c role=studio_app`, max: 4 });
    const store = new PostgresConversationStore(appPool, { leaseRenewalIntervalMs: 0 });
    const studio = new PostgresStudioStore(appPool);
    const pgScopeRunner = createPgOrganizationScopeRunner(appPool);
    const scopeSources: string[] = [];
    const scopeRunner: typeof pgScopeRunner = (scope, fn) => {
      scopeSources.push(scope.source);
      return pgScopeRunner(scope, fn);
    };
    const budgets = new RunBudgetController(new PostgresBudgetStore(appPool));
    try {
      const runs = new InMemoryRunStore();
      const run = { id: runId, workflowId: "wf-1", status: "completed" as const, startedAt: nowIso(), metadata: { cost: 0 }, tenantId: org, ownerId: "owner", initiatorKind: "user" as const };
      runs.create(run);
      const policy = new ConversationPolicyService(conversationPolicyDepsFromRunStore(runs, studio, scopeRunner));
      const coordinator = new ConversationCoordinator({ store });
      const conversation = await coordinator.ensureWorkflowConversation(conversationSeed({ tenantId: org, runId, agentId: agent.id, latestSessionId: "session-1" }));
      const { exchange } = await coordinator.queueUserMessage({ tenantId: org, runId, conversationId: conversation.id, message: "run", submissionId: "submission", senderUserId: "owner" });
      await store.flush();
      let calls = 0;
      const innerRuntime = { execute: async function* (input: { resolvedTools?: Array<{ id: string }> }) {
        expect(input.resolvedTools?.some(item => item.id === tool.id)).toBe(true);
        calls++;
        yield { type: "agent.started" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId, payload: {} };
        if (calls === 1) yield { type: "tool.failed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId, payload: { code: "TOOL_POLICY_REJECTED", error: "requires server approval", toolId: tool.id } };
        else yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId, payload: { content: "done" } };
      } };
      const budgetedRuntime = new BudgetedAgentRuntime(innerRuntime, budgets, runs, studio, scopeRunner);
      const runner = new ConversationRunner({ coordinator, policy, scopeRunner, getRun: id => runs.get(id),
        getAgent: id => studio.getAgent(id, { userId: "owner", tenantId: org, principalKind: "service" }),
        getTools: () => studio.listTools({ userId: "owner", tenantId: org, principalKind: "service" }),
        runtime: budgetedRuntime,
      });
      const api = new ConversationApiService({ runStore: runs, conversationStore: store, coordinator, policy, runner, studioStore: studio, getAgent: id => studio.getAgent(id, { userId: "owner", tenantId: org, principalKind: "service" }) });
      const execution = runner.executeUserExchange(exchange);
      for (let i = 0; i < 200 && !store.listEventsAfter(conversation.id).some(event => event.type === "exchange.approval_requested"); i++) await new Promise(resolve => setTimeout(resolve, 10));
      const approval = store.listApprovals(conversation.id, exchange.id)[0];
      expect(approval).toBeDefined();
      await store.flush();
      const visible = await withOrganization(appPool, org, "service", client => client.query("SELECT id FROM studio_agent_conversation_approvals WHERE id=$1", [approval!.id]));
      expect(visible.rows).toHaveLength(1);
      const hidden = await withOrganization(appPool, otherTenantId, "service", client => client.query("SELECT id FROM studio_agent_conversation_approvals WHERE id=$1", [approval!.id]));
      expect(hidden.rows).toHaveLength(0);
      const hiddenAgent = await withOrganization(appPool, otherTenantId, "service", () => studio.getAgent(agent.id, { userId: "owner", tenantId: org, principalKind: "service" }));
      expect(hiddenAgent).toBeNull();
      const audit = await withOrganization(appPool, org, "service", client => client.query("SELECT action FROM studio_organization_audit WHERE organization_id=$1 AND action='conversation.approval_requested'", [org]));
      expect(audit.rows).toHaveLength(1);
      await withOrganization(appPool, org, "user", () => api.resolveApproval(runId, conversation.id, exchange.id, approval!.id, { decision: "approved" }, { userId: "owner", tenantId: org, permissions: ["runs.execute"] }));
      await execution;
      await store.flush();
      expect(store.getExchange(exchange.id)?.status).toBe("completed");
      expect(calls).toBe(2);
      expect(scopeSources).toEqual(expect.arrayContaining([
        "conversation.policy_check",
        "conversation.load_agent",
        "conversation.load_tools",
        "conversation.audit",
      ]));
      expect(runs.get(runId)?.run.metadata).toEqual({ cost: 0 });
    } finally { store.close(); await appPool.end(); }
  }, 30_000);

  it("persists submission conflicts and recovers interrupted exchanges after hydrate", async () => {
    const runId = `run-${uid("lease")}`;
    const conversationId = uid("conv-lease");
    await seedRun(runId);

    await withOrganization(pool, tenantId, "service", async () => {
      const store = new PostgresConversationStore(pool, {
        instanceId: "instance-a",
        leaseRenewalIntervalMs: 0,
      });
      const coordinator = new ConversationCoordinator({
        store,
        ownerId: "instance-a",
        maxPendingPerConversation: 5,
      });
      await coordinator.ensureWorkflowConversation(conversationSeed({
        id: conversationId,
        tenantId,
        runId,
        latestSessionId: "sess-persist",
      }));

      const first = await coordinator.queueUserMessage({
        tenantId,
        conversationId,
        runId,
        message: "same",
        submissionId: "sub-persist",
        senderUserId: "user-1",
      });
      const replay = await coordinator.queueUserMessage({
        tenantId,
        conversationId,
        runId,
        message: "same",
        submissionId: "sub-persist",
        senderUserId: "user-1",
      });
      expect(replay.idempotentReplay).toBe(true);
      expect(replay.exchange.id).toBe(first.exchange.id);

      await expect(
        coordinator.queueUserMessage({
          tenantId,
          conversationId,
          runId,
          message: "changed",
          submissionId: "sub-persist",
          senderUserId: "user-1",
        }),
      ).rejects.toBeInstanceOf(ConversationCoordinatorError);

      store.updateExchange(first.exchange.id, { status: "running", startedAt: nowIso() });
      await store.claimLease(conversationId, "dead-owner", 1);
      store.updateConversation(conversationId, {
        executionOwnerId: "dead-owner",
        executionLeaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
      });
      await store.flush();
      store.close();
    });

    await withOrganization(pool, tenantId, "service", async () => {
      const store = new PostgresConversationStore(pool, {
        instanceId: "instance-b",
        leaseRenewalIntervalMs: 0,
      });
      await store.hydrate();
      const coordinator = new ConversationCoordinator({ store, ownerId: "instance-b" });
      const recovery = await recoverInterruptedConversations({
        store,
        coordinator,
        ownerId: "instance-b",
      });
      expect(recovery.interrupted.length).toBeGreaterThan(0);
      const exchanges = store.listExchanges(conversationId);
      const interrupted = exchanges.find((exchange) => exchange.status === "interrupted");
      expect(interrupted?.errorCode).toBe("SERVER_RESTART");
      await store.flush();
      store.close();
    });
  });
});

(!databaseUrl ? describe : describe.skip)("agent conversation persistence skip notice", () => {
  it("skips PostgreSQL suite when MEMORY_TEST_DATABASE_URL is unset", () => {
    expect(databaseUrl).toBeUndefined();
  });
});
