/**
 * Agent Conversations integration tests (Feature 024 — T014, T035, T039).
 */

import {
  CONVERSATION_AVAILABILITY_COPY,
  CONVERSATION_DEFAULTS,
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  nowIso,
  uid,
  type AgentRecord,
  type Run,
} from "@multi-agent/types";
import { ApiError } from "../apps/server/src/api/shared/http";
import { ConversationApiService } from "../apps/server/src/api/runs/conversationApiService";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";
import { permissionsForRole } from "../apps/server/src/auth/organizationPermissions";
import {
  ConversationCoordinator,
  ConversationPolicyService,
  ConversationRunner,
  InMemoryConversationStore,
  conversationPolicyDepsFromRunStore,
  executeWorkflowAgentWithCapture,
  resolveDefaultConversationId,
  synthesizeLegacyConversations,
} from "../apps/server/src/runtime/conversation";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { seedUs2 } from "./organizationUs2Fixtures";
import { classifySessionResumeError } from "../src/agents/runtime/sessionResumeErrors";
import type { AgentRuntime } from "../src/agents/runtime/agentRuntime";

function principal(
  userId: string,
  tenantId = "org-a",
  role: "owner" | "admin" | "member" = "owner",
): RequestPrincipal {
  return {
    userId,
    tenantId,
    permissions: permissionsForRole(role),
  };
}

function baseRun(overrides: Partial<Run> = {}): Run {
  return {
    id: "run-conv-1",
    workflowId: "wf-1",
    status: "completed",
    startedAt: nowIso(),
    completedAt: nowIso(),
    tenantId: "org-a",
    ownerId: "owner",
    initiatorKind: "user",
    metadata: {},
    ...overrides,
  };
}

function codexAgent(name = "Writer"): AgentRecord {
  return createAgentRecord({
    name,
    backend: { type: "cli", provider: "codex" },
  });
}

function apiAgent(name = "Reviewer"): AgentRecord {
  return createAgentRecord({
    name,
    backend: { type: "api", provider: "openai", model: "gpt-4o" },
  });
}

function buildHarness(options?: {
  agents?: AgentRecord[];
  runtimeExecute?: Pick<AgentRuntime, "execute">["execute"];
}) {
  const agents = new Map((options?.agents ?? [codexAgent()]).map((a) => [a.id, a]));
  const runStore = new InMemoryRunStore();
  const conversationStore = new InMemoryConversationStore();
  const studioStore = new InMemoryStudioStore();
  const policy = new ConversationPolicyService(
    conversationPolicyDepsFromRunStore(runStore, studioStore),
  );

  let runner!: ConversationRunner;
  const coordinator = new ConversationCoordinator({
    store: conversationStore,
    onPump: (conversationId) => {
      void runner.pump(conversationId);
    },
  });

  const runtime = {
    execute:
      options?.runtimeExecute
      ?? (async function* offlineReply() {
        yield {
          type: "agent.completed" as const,
          timestamp: nowIso(),
          agentId: "",
          nodeId: "",
          runId: "",
          payload: { content: "Offline direct reply." },
        };
      }),
  };

  runner = new ConversationRunner({
    coordinator,
    policy,
    runtime,
    getAgent: async (agentId) => agents.get(agentId) ?? null,
    getRun: (runId) => runStore.get(runId),
  });

  const api = new ConversationApiService({
    runStore,
    conversationStore,
    coordinator,
    policy,
    runner,
    getAgent: async (agentId) => agents.get(agentId) ?? null,
  });

  return { runStore, conversationStore, coordinator, policy, runner, api, agents, studioStore };
}

async function seedOrg(studioStore: InMemoryStudioStore, org = "org-a") {
  await seedUs2(studioStore, org);
}

describe("agent conversations (T014, T035, T039)", () => {
  it("captures workflow agent output into a conversation without mutating run events", async () => {
    const agent = codexAgent("Agent Two");
    const { runStore, coordinator, conversationStore } = buildHarness({ agents: [agent] });
    const run = baseRun();
    runStore.create(run);

    const eventsBefore = runStore.events(run.id).length;

    await executeWorkflowAgentWithCapture(
      coordinator,
      {
        tenantId: run.tenantId!,
        nodeName: "Write",
        turnNumber: 1,
      },
      agent,
      {
        runId: run.id,
        nodeId: "node-2",
        workflowId: "wf-1",
        sessionMode: "stateless",
        carrier: { topic: "tags" },
        taskInstruction: "Emit your tag.",
      },
      {},
      async () => "tag-alpha",
    );

    const conversations = await conversationStore.listByRun(run.id, run.tenantId);
    expect(conversations).toHaveLength(1);
    expect(conversations[0]?.continuationKind).toBe("provider_session");
    expect(conversations[0]?.agentName).toBe("Agent Two");

    const exchanges = await conversationStore.listExchanges(conversations[0]!.id);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]?.source).toBe("workflow");
    expect(exchanges[0]?.reply).toBe("tag-alpha");
    expect(exchanges[0]?.status).toBe("completed");

    expect(runStore.events(run.id).length).toBe(eventsBefore);
    expect(runStore.get(run.id)?.run.output).toBeUndefined();
  });

  it("records studio_history continuation for API-backed agents", async () => {
    const agent = apiAgent();
    const { runStore, coordinator, conversationStore } = buildHarness({ agents: [agent] });
    runStore.create(baseRun());

    await executeWorkflowAgentWithCapture(
      coordinator,
      { tenantId: "org-a", nodeName: "Review" },
      agent,
      {
        runId: "run-conv-1",
        nodeId: "api-node",
        workflowId: "wf-1",
        sessionMode: "node",
        carrier: {},
      },
      {},
      async () => ({ answer: "Studio-managed" }),
    );

    const conversation = (await conversationStore.listByRun("run-conv-1", "org-a"))[0];
    expect(conversation?.continuationKind).toBe("studio_history");
    expect(conversation?.backendType).toBe("api");
  });

  it("lists conversations with idempotency, availability, and legacy synthesis", async () => {
    const agent = codexAgent();
    const { runStore, api, studioStore } = buildHarness({ agents: [agent] });
    await seedOrg(studioStore);

    const run = baseRun();
    runStore.create(run);
    const conversation = await api.getStore().createConversation({
      id: uid("conv"),
      tenantId: run.tenantId!,
      runId: run.id,
      agentId: agent.id,
      agentName: agent.name,
      nodeId: "n1",
      nodeName: "N1",
      sessionMode: "stateless",
      backendType: "cli",
      provider: "codex",
      continuationKind: "provider_session",
      origin: "workflow",
      turnNumber: 1,
      availabilityState: "active",
      lastActivityAt: nowIso(),
      retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      exchangeCount: 1,
    });

    const initiator = principal("owner");
    const first = await api.submitMessage(
      run.id,
      conversation.id,
      { message: "hello", submissionId: "sub-1" },
      initiator,
    );
    expect(first.idempotentReplay).toBe(false);
    expect(first.httpStatus).toBe(202);

    const replay = await api.submitMessage(
      run.id,
      conversation.id,
      { message: "hello", submissionId: "sub-1" },
      initiator,
    );
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.httpStatus).toBe(200);

    const legacyRun = baseRun({ id: "run-legacy", status: "completed" });
    runStore.create(legacyRun);
    runStore.append(legacyRun.id, {
      id: uid("evt"),
      sequence: 1,
      type: "agent.started",
      timestamp: nowIso(),
      agentId: "legacy-agent",
      nodeId: "legacy-node",
      payload: { agentName: "Legacy", provider: "codex" },
    } as never);

    const legacyList = await api.listConversations(legacyRun.id, initiator);
    expect(legacyList.conversations).toHaveLength(1);
    expect(legacyList.conversations[0]?.legacyPlaceholder).toBe(true);
    expect(legacyList.conversations[0]?.availability).toBe("no_conversation_recorded");
    expect(legacyList.defaultConversationId).toBeNull();

    await expect(
      api.submitMessage(
        legacyRun.id,
        legacyList.conversations[0]!.id,
        { message: "nope", submissionId: "sub-x" },
        initiator,
      ),
    ).rejects.toMatchObject({
      name: "ApiError",
      details: expect.objectContaining({ code: "CONVERSATION_NOT_CONTINUABLE" }),
    });
  });

  it("resolves default conversation attribution for single vs ambiguous producers", () => {
    const workflow = createEmptyDefinition("parallel");
    const agentNodeA = createNode("agent", { x: 0, y: 0 }, { agentId: "a1" });
    const agentNodeB = createNode("agent", { x: 1, y: 0 }, { agentId: "a2" });
    const output = createNode("output", { x: 2, y: 0 });
    workflow.nodes.push(agentNodeA, agentNodeB, output);
    workflow.edges.push(
      createEdge({ source: agentNodeA.id, target: output.id, branchKey: "left" }),
      createEdge({ source: agentNodeB.id, target: output.id, branchKey: "right" }),
    );

    const convA = {
      id: "conv-a",
      nodeId: agentNodeA.id,
      runId: "run-1",
      tenantId: "org-a",
    } as never;
    const convB = {
      id: "conv-b",
      nodeId: agentNodeB.id,
      runId: "run-1",
      tenantId: "org-a",
    } as never;

    expect(
      resolveDefaultConversationId({
        conversations: [convA, convB],
        workflow,
        events: [
          { type: "node.completed", nodeId: output.id, payload: { nodeId: output.id } } as never,
          { type: "node.completed", nodeId: agentNodeA.id, payload: { nodeId: agentNodeA.id } } as never,
          { type: "node.completed", nodeId: agentNodeB.id, payload: { nodeId: agentNodeB.id } } as never,
        ],
      }),
    ).toBeNull();

    expect(resolveDefaultConversationId({ conversations: [convA] })).toBe("conv-a");
  });

  it("surfaces multi-agent identification metadata on conversation summaries", async () => {
    const agent = codexAgent("Fanout Writer");
    const { runStore, api, studioStore } = buildHarness({ agents: [agent] });
    await seedOrg(studioStore);

    const run = baseRun({ id: "run-multi" });
    runStore.create(run);

    const conversation = await api.getStore().createConversation({
      id: uid("conv"),
      tenantId: run.tenantId!,
      runId: run.id,
      agentId: agent.id,
      agentName: agent.name,
      nodeId: "fanout-node",
      nodeName: "Fanout",
      sessionMode: "node",
      backendType: "cli",
      provider: "codex",
      continuationKind: "provider_session",
      origin: "workflow",
      turnNumber: 2,
      branchKey: "approved",
      fanoutItemIndex: 1,
      fanoutItemLabel: "Item B",
      subgraphPath: ["parent", "child"],
      availabilityState: "active",
      lastActivityAt: nowIso(),
      retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      exchangeCount: 0,
    });

    const listed = await api.listConversations(run.id, principal("owner"));
    const summary = listed.conversations.find((c) => c.id === conversation.id);
    expect(summary).toMatchObject({
      turnNumber: 2,
      branchKey: "approved",
      fanoutItemIndex: 1,
      fanoutItemLabel: "Item B",
      subgraphPath: ["parent", "child"],
    });
    expect(CONVERSATION_DEFAULTS.maxPendingPerConversation).toBe(5);
    expect(synthesizeLegacyConversations({ run, events: [] })).toEqual([]);
  });

  it("requires confirmed:true to start a fresh conversation", async () => {
    const agent = codexAgent();
    const { runStore, api, studioStore } = buildHarness({ agents: [agent] });
    await seedOrg(studioStore);
    runStore.create(baseRun());

    await expect(
      api.startFresh("run-conv-1", { agentId: agent.id, confirmed: false as unknown as true }, principal("owner")),
    ).rejects.toMatchObject({ name: "ApiError", details: expect.objectContaining({ code: "CONFIRMATION_REQUIRED" }) });

    const created = await api.startFresh(
      "run-conv-1",
      { agentId: agent.id, confirmed: true, submissionId: "fresh-sub" },
      principal("owner"),
    );
    expect(created.conversation.origin).toBe("fresh_with_run_context");
    expect(created.conversation.canSendMessage).toBe(true);
  });

  it("marks conversation session_unavailable on SESSION_UNAVAILABLE without auto-fallback", async () => {
    expect(classifySessionResumeError({ message: "session not found: deadbeef" })).toBe("SESSION_UNAVAILABLE");
    expect(classifySessionResumeError({ message: "session is busy" })).toBe("SESSION_BUSY");

    const agent = codexAgent();
    const conversationStore = new InMemoryConversationStore();
    const runStore = new InMemoryRunStore();
    const studioStore = new InMemoryStudioStore();
    const policy = new ConversationPolicyService(
      conversationPolicyDepsFromRunStore(runStore, studioStore),
    );
    const coordinator = new ConversationCoordinator({ store: conversationStore });
    const runner = new ConversationRunner({
      coordinator,
      policy,
      runtime: {
        execute: async function* failing() {
          throw new Error("session not found: deadbeef");
        },
      },
      getAgent: async () => agent,
      getRun: (runId) => runStore.get(runId),
    });
    runStore.create(baseRun());

    const conversation = await coordinator.ensureWorkflowConversation({
      id: uid("conv"),
      tenantId: "org-a",
      runId: "run-conv-1",
      agentId: agent.id,
      agentName: agent.name,
      nodeId: "n1",
      nodeName: "N1",
      sessionMode: "stateless",
      backendType: "cli",
      provider: "codex",
      continuationKind: "provider_session",
      origin: "workflow",
      turnNumber: 1,
      availabilityState: "active",
      latestSessionId: "sess-old",
      sessionIdChain: ["sess-old"],
      lastActivityAt: nowIso(),
      retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const queued = await coordinator.queueUserMessage({
      tenantId: "org-a",
      conversationId: conversation.id,
      runId: "run-conv-1",
      message: "resume please",
      submissionId: "sub-unavail",
      senderUserId: "owner",
    });

    await runner.pump(conversation.id);
    // onPump may race with this explicit pump; wait for terminal status.
    let exchange = await conversationStore.getExchange(queued.exchange.id);
    for (let i = 0; i < 20 && exchange && (exchange.status === "queued" || exchange.status === "running"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      await runner.pump(conversation.id);
      exchange = await conversationStore.getExchange(queued.exchange.id);
    }
    expect(exchange?.status).toBe("failed");
    expect(exchange?.errorCode).toBe("SESSION_UNAVAILABLE");

    const updated = await conversationStore.getConversation(conversation.id);
    expect(updated?.availabilityState).toBe("session_unavailable");

    const availability = policy.resolveAvailabilityState({
      conversation: updated!,
      canWrite: true,
      agent,
      inProgress: false,
    });
    expect(availability.availability).toBe("session_unavailable");
    expect(availability.canSendMessage).toBe(false);
    expect(availability.availabilityMessage).toBe(CONVERSATION_AVAILABILITY_COPY.session_unavailable);
  });

  it("maps ApiError details for policy failures", async () => {
    const agent = codexAgent();
    const { api, runStore } = buildHarness({ agents: [agent] });
    runStore.create(baseRun());
    const conversation = await api.getStore().createConversation({
      id: uid("conv"),
      tenantId: "org-a",
      runId: "run-conv-1",
      agentId: agent.id,
      agentName: agent.name,
      nodeId: "n1",
      nodeName: "N1",
      sessionMode: "stateless",
      backendType: "cli",
      provider: "codex",
      continuationKind: "provider_session",
      origin: "workflow",
      turnNumber: 1,
      availabilityState: "session_unavailable",
      lastActivityAt: nowIso(),
      retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      exchangeCount: 0,
    });

    await expect(
      api.submitMessage(
        "run-conv-1",
        conversation.id,
        { message: "blocked", submissionId: "sub-blocked" },
        principal("owner"),
      ),
    ).rejects.toBeInstanceOf(ApiError);
  });
});