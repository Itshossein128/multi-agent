/**
 * Agent Conversation policy tests (Feature 024 — T024).
 */

import { createAgentRecord, nowIso, uid, type AgentRecord, type Run } from "@multi-agent/types";
import { ConversationAccessError, ConversationPolicyService, conversationPolicyDepsFromRunStore } from "../apps/server/src/runtime/conversation";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";
import { permissionsForRole } from "../apps/server/src/auth/organizationPermissions";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { seedUs2 } from "./organizationUs2Fixtures";
import type { StoredAgentConversation } from "../apps/server/src/runtime/conversation/contracts";
import { createRunsRouter } from "../apps/server/src/api/runs";
import { ConversationApiService } from "../apps/server/src/api/runs/conversationApiService";
import {
  ConversationCoordinator,
  ConversationRunner,
  InMemoryConversationStore,
} from "../apps/server/src/runtime/conversation";

function principal(
  userId: string,
  tenantId = "org-a",
  role: "owner" | "admin" | "member" | "viewer" = "owner",
  extras: RequestPrincipal["permissions"] = [],
): RequestPrincipal {
  return {
    userId,
    tenantId,
    permissions: [...new Set([...permissionsForRole(role), ...extras])],
  };
}

/** Member who can read org runs (runs.read_all) but cannot steer conversations they did not start. */
function memberReader(): RequestPrincipal {
  return principal("member", "org-a", "member", ["runs.read_all"]);
}

function baseRun(ownerId = "owner"): Run {
  return {
    id: "run-policy",
    workflowId: "wf-1",
    status: "completed",
    startedAt: nowIso(),
    completedAt: nowIso(),
    tenantId: "org-a",
    ownerId,
    initiatorKind: "user",
    metadata: {},
  };
}

function conversationRecord(agent: AgentRecord): StoredAgentConversation {
  const stamp = nowIso();
  return {
    id: uid("conv"),
    tenantId: "org-a",
    runId: "run-policy",
    agentId: agent.id,
    agentName: agent.name,
    nodeId: "node-1",
    nodeName: "Node",
    sessionMode: "stateless",
    backendType: agent.backend.type as StoredAgentConversation["backendType"],
    provider: agent.backend.type === "cli" && "provider" in agent.backend ? String(agent.backend.provider) : agent.backend.type,
    continuationKind: "provider_session",
    origin: "workflow",
    turnNumber: 1,
    sessionIdChain: [],
    availabilityState: "active",
    exchangeCount: 1,
    lastActivityAt: stamp,
    retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    createdAt: stamp,
    updatedAt: stamp,
  };
}

describe("agent conversation policy (T024)", () => {
  let studioStore: InMemoryStudioStore;
  let runStore: InMemoryRunStore;
  let policy: ConversationPolicyService;
  let agent: AgentRecord;

  beforeEach(async () => {
    studioStore = new InMemoryStudioStore();
    await seedUs2(studioStore, "org-a");
    runStore = new InMemoryRunStore();
    policy = new ConversationPolicyService(conversationPolicyDepsFromRunStore(runStore, studioStore));
    agent = createAgentRecord({
      name: "Policy Agent",
      backend: { type: "cli", provider: "codex" },
    });
    runStore.create(baseRun("owner"));
  });

  it("allows run initiator write access", async () => {
    const run = await policy.assertCanWrite(principal("owner"), "run-policy");
    expect(run.ownerId).toBe("owner");
  });

  it("allows organization admin and owner even when not initiator", async () => {
    await expect(policy.assertCanWrite(principal("admin", "org-a", "admin"), "run-policy")).resolves.toBeDefined();
    await expect(policy.assertCanWrite(principal("owner", "org-a", "owner"), "run-policy")).resolves.toBeDefined();
  });

  it("denies non-initiator member with 403", async () => {
    await expect(policy.assertCanWrite(memberReader(), "run-policy")).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });

  it("records conversation.access_denied audit entries on write denial", async () => {
    const before = (await studioStore.listOrganizationAudit("org-a")).length;
    await expect(
      policy.assertCanWrite(memberReader(), "run-policy", {
        runId: "run-policy",
        conversationId: "conv-audit",
      }),
    ).rejects.toBeInstanceOf(ConversationAccessError);

    const audits = await studioStore.listOrganizationAudit("org-a");
    expect(audits.length).toBeGreaterThan(before);
    expect(audits.some((entry) => entry.action === "conversation.access_denied")).toBe(true);
    expect(
      audits.find((entry) => entry.action === "conversation.access_denied")?.details,
    ).toMatchObject({ runId: "run-policy", conversationId: "conv-audit" });
  });

  it("resolves not_permitted availability when principal cannot write", () => {
    const result = policy.resolveAvailabilityState({
      conversation: conversationRecord(agent),
      canWrite: false,
      agent,
      inProgress: false,
    });
    expect(result.availability).toBe("not_permitted");
    expect(result.canSendMessage).toBe(false);
  });

  it("resolves agent_deleted and agent_provider_changed availability", () => {
    const record = conversationRecord(agent);

    const deleted = policy.resolveAvailabilityState({
      conversation: record,
      canWrite: true,
      agent: null,
      inProgress: false,
    });
    expect(deleted.availability).toBe("agent_deleted");
    expect(deleted.canStartFresh).toBe(false);

    const changedAgent: AgentRecord = {
      ...createAgentRecord({
        backend: { type: "cli", provider: "claude-code" },
      }),
      id: agent.id,
    };
    const providerChanged = policy.resolveAvailabilityState({
      conversation: record,
      canWrite: true,
      agent: changedAgent,
      inProgress: false,
    });
    expect(providerChanged.availability).toBe("agent_provider_changed");
    expect(providerChanged.canSendMessage).toBe(false);
  });

  it("rejects conversation message submission by non-initiator member", async () => {
    const conversationStore = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({ store: conversationStore });
    const runner = new ConversationRunner({
      coordinator,
      policy,
      runtime: { execute: async function* noop() { yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId: "run-policy", payload: { content: "ok" } }; } },
      getAgent: async () => agent,
      getRun: (runId) => runStore.get(runId),
    });
    const api = new ConversationApiService({
      runStore,
      conversationStore,
      coordinator,
      policy,
      runner,
      getAgent: async () => agent,
      studioStore,
    });
    const record = conversationRecord(agent);
    conversationStore.createConversation(record);

    await expect(
      api.submitMessage(
        "run-policy",
        record.id,
        { message: "blocked", submissionId: "sub-rbac" },
        memberReader(),
      ),
    ).rejects.toMatchObject({ status: 403, details: expect.objectContaining({ code: "FORBIDDEN" }) });
  });

  it.each(["approved", "rejected", "cancelled"] as const)(
    "pauses for approval and handles %s without changing the run",
    async (decision) => {
      const store = new InMemoryConversationStore();
      const coordinator = new ConversationCoordinator({ store });
      let executions = 0;
      const runner = new ConversationRunner({
        coordinator, policy, getAgent: async () => agent,
        getRun: (id) => runStore.get(id),
        runtime: { execute: async function* (input) {
          executions++;
          expect(input.signal?.aborted).toBe(false);
          if (executions === 1) {
            yield { type: "tool.failed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId: "run-policy", payload: { code: "TOOL_POLICY_REJECTED", error: "Tool requires server approval", toolId: "tool-1", toolCallId: "call-1" } };
          } else {
            yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId: "run-policy", payload: { content: "done" } };
          }
        } },
      });
      const api = new ConversationApiService({ runStore, conversationStore: store, coordinator, policy, runner, studioStore, getAgent: async () => agent });
      const record = { ...conversationRecord(agent), latestSessionId: "session-1", sessionIdChain: ["session-1"] };
      store.createConversation(record);
      const before = structuredClone(runStore.get("run-policy")!.run);
      const { exchange } = await coordinator.queueUserMessage({ tenantId: "org-a", runId: "run-policy", conversationId: record.id, message: "run tool", submissionId: "submit-approval", senderUserId: "owner" });
      const execution = runner.executeUserExchange(exchange);
      for (let i = 0; i < 100 && !store.listEventsAfter(record.id).some((event) => event.type === "exchange.approval_requested"); i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const approvals = store.listApprovals(record.id, exchange.id);
      expect(approvals).toHaveLength(1);
      expect(store.getExchange(exchange.id)?.status).toBe("waiting_for_approval");
      if (decision === "cancelled") {
        await api.cancelExchange("run-policy", record.id, exchange.id, principal("owner"));
      } else {
        await api.resolveApproval("run-policy", record.id, exchange.id, approvals[0]!.id, { decision }, principal("owner"));
      }
      await execution;
      const result = store.getExchange(exchange.id);
      expect(result?.status).toBe(decision === "approved" ? "completed" : decision === "rejected" ? "failed" : "cancelled");
      if (decision === "rejected") expect(result?.errorCode).toBe("APPROVAL_REJECTED");
      expect(executions).toBe(decision === "approved" ? 2 : 1);
      expect(store.getApproval(approvals[0]!.id)?.status).toBe(decision);
      if (decision === "cancelled") expect(store.listEventsAfter(record.id).filter((event) => event.type === "exchange.cancelled")).toHaveLength(1);
      expect(runStore.get("run-policy")!.run).toEqual(before);
    },
  );

  it("returns 404 for outsider conversation list via HTTP router", async () => {
    const conversationStore = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({ store: conversationStore });
    const runner = new ConversationRunner({
      coordinator,
      policy,
      runtime: { execute: async function* noop() { yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId: "run-policy", payload: { content: "ok" } }; } },
      getAgent: async () => agent,
      getRun: (runId) => runStore.get(runId),
    });
    const api = new ConversationApiService({
      runStore,
      conversationStore,
      coordinator,
      policy,
      runner,
      getAgent: async () => agent,
      studioStore,
    });
    const { app } = createRunsRouter(
      undefined as never,
      async () => null,
      studioStore,
      async () => ({ userId: "outsider", tenantId: "org-a", permissions: [] }),
      api,
    );
    const response = await app.request("http://local/runs/run-policy/conversations", {
      headers: { "x-organization-id": "org-a" },
    });
    expect(response.status).toBe(404);
  });

  it("enforces HTTP admin and owner writes, cross-run isolation, and access revocation at execution", async () => {
    runStore.create({ ...baseRun("owner"), id: "run-other" });
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({ store });
    let executions = 0;
    const runner = new ConversationRunner({ coordinator, policy, getAgent: async () => agent, getRun: id => runStore.get(id),
      runtime: { execute: async function* () { executions++; yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId: "run-policy", payload: { content: "ok" } }; } },
    });
    const api = new ConversationApiService({ runStore, conversationStore: store, coordinator, policy, runner, studioStore, getAgent: async () => agent });
    const pump = jest.spyOn(runner, "pump").mockResolvedValue(undefined);
    const conv = { ...conversationRecord(agent), latestSessionId: "session-1", sessionIdChain: ["session-1"] };
    store.createConversation(conv);
    let actor = principal("admin", "org-a", "admin");
    const { app } = createRunsRouter({ getStore: () => runStore } as never, async () => null, studioStore, async () => actor, api);
    const base = `http://local/run-policy/conversations/${conv.id}`;
    const headers = { "x-organization-id": "org-a", "content-type": "application/json" };
    const adminResponse = await app.request(`${base}/messages`, { method: "POST", headers, body: JSON.stringify({ message: "admin", submissionId: "admin-message" }) });
    expect(adminResponse.status).toBe(202);
    actor = principal("owner");
    const ownerResponse = await app.request(`${base}/messages`, { method: "POST", headers, body: JSON.stringify({ message: "owner", submissionId: "owner-message" }) });
    expect(ownerResponse.status).toBe(202);
    const exchanges = store.listExchanges(conv.id);
    const wrongBase = `http://local/run-other/conversations/${conv.id}`;
    expect((await app.request(`${wrongBase}/events`, { headers })).status).toBe(404);
    expect((await app.request(`${wrongBase}/exchanges/${exchanges[0]!.id}/cancel`, { method: "POST", headers })).status).toBe(404);
    expect(store.getExchange(exchanges[0]!.id)?.status).toBe("queued");
    const membership = await studioStore.getMembership("org-a", "admin");
    await studioStore.saveMembership({ ...membership!, role: "viewer" });
    pump.mockRestore();
    await runner.pump(conv.id);
    expect(store.getExchange(exchanges[0]!.id)).toMatchObject({ status: "failed", errorCode: "ACCESS_REVOKED" });
    expect(store.getExchange(exchanges[1]!.id)?.status).toBe("completed");
    expect(executions).toBe(1);
  });
});
