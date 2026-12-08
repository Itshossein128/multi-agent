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
    expect(deleted.canStartFresh).toBe(true);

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
});