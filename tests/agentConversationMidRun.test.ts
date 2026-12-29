/**
 * Mid-run conversation steering tests (Feature 024 — T030).
 */

import { CONVERSATION_AVAILABILITY_COPY, createAgentRecord, nowIso, uid } from "@multi-agent/types";
import {
  ConversationCoordinator,
  ConversationCoordinatorError,
  ConversationPolicyService,
  ConversationRunner,
  InMemoryConversationStore,
  conversationPolicyDepsFromRunStore,
  executeWorkflowAgentWithCapture,
  recoverInterruptedConversations,
} from "../apps/server/src/runtime/conversation";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { seedUs2 } from "./organizationUs2Fixtures";

function conversationInput(conversationId: string) {
  const stamp = nowIso();
  return {
    id: conversationId,
    tenantId: "org-a",
    runId: "run-mid",
    agentId: "agent-1",
    agentName: "Worker",
    nodeId: "node-1",
    nodeName: "Worker Node",
    sessionMode: "node" as const,
    sessionKey: "node-1",
    backendType: "cli" as const,
    provider: "codex",
    continuationKind: "provider_session" as const,
    origin: "workflow" as const,
    turnNumber: 1,
    availabilityState: "active" as const,
    lastActivityAt: stamp,
    retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
}

describe("agent conversation mid-run steering (T030)", () => {
  it("persists nested conversations and exchanges on the parent run with isolated child sessions", async () => {
    const agent = createAgentRecord({ name: "Worker", backend: { type: "cli", provider: "codex" } });
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({ store });
    for (const index of [0, 1, 0]) {
      const child = `workers:item:${index}`;
      await executeWorkflowAgentWithCapture(coordinator,
        { tenantId: "org-a", nodeName: "writer", subgraphPath: [child] }, agent,
        { runId: `run-parent:sub:${child}`, conversationRunId: "run-parent", workflowId: "worker",
          nodeId: "writer", sessionMode: "node", sessionKey: "writer", carrier: {} },
        {}, async () => "done");
    }
    const conversations = store.listByRun("run-parent", "org-a");
    expect(conversations).toHaveLength(2);
    expect(conversations.map(c => store.listExchanges(c.id).length).sort()).toEqual([1, 2]);
    for (const conversation of conversations) {
      expect(store.listExchanges(conversation.id).every(e => e.runId === "run-parent")).toBe(true);
    }
  });

  it("waits for the active user turn before a reused workflow turn and hands off its updated session", async () => {
    const agent = createAgentRecord({ name: "Worker", backend: { type: "cli", provider: "codex" } });
    const studio = new InMemoryStudioStore();
    await seedUs2(studio);
    const runs = new InMemoryRunStore();
    runs.create({ id: "run-mid", workflowId: "wf-1", status: "running", startedAt: nowIso(), tenantId: "org-a", ownerId: "owner", initiatorKind: "user", metadata: {} });
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({ store });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const active = new Promise<void>(resolve => { started = resolve; });
    const runner = new ConversationRunner({ coordinator, policy: new ConversationPolicyService(conversationPolicyDepsFromRunStore(runs, studio)), getAgent: async () => agent, getRun: id => runs.get(id),
      runtime: { execute: async function* (input) {
        expect(input.resumeSession?.sessionId).toBe("session-before");
        started();
        await gate;
        input.onSessionUpdate?.({ ...input.resumeSession!, sessionId: "session-after", updatedAt: nowIso() });
        yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: agent.id, nodeId: "node-1", runId: "run-mid", payload: { content: "user done" } };
      } },
    });
    const conv = await coordinator.ensureWorkflowConversation({ ...conversationInput(uid("fifo")), agentId: agent.id, latestSessionId: "session-before", sessionIdChain: ["session-before"] });
    await coordinator.queueUserMessage({ tenantId: "org-a", runId: "run-mid", conversationId: conv.id, message: "user turn", submissionId: "fifo-user", senderUserId: "owner" });
    const user = runner.pump(conv.id);
    await active;
    let workflowStarted = false;
    const workflow = executeWorkflowAgentWithCapture(coordinator, { tenantId: "org-a", nodeName: "step" }, agent,
      { runId: "run-mid", nodeId: "node-1", workflowId: "wf-1", sessionMode: "node", sessionKey: "node-1", carrier: {}, taskInstruction: "workflow turn" }, {},
      async hooks => { workflowStarted = true; expect(hooks.resumeSession?.sessionId).toBe("session-after"); return "workflow done"; });
    for (let i = 0; i < 50 && store.listExchanges(conv.id).length < 2; i++) await new Promise(resolve => setImmediate(resolve));
    expect(store.listExchanges(conv.id).map(item => [item.source, item.status])).toEqual([["user", "running"], ["workflow", "queued"]]);
    expect(workflowStarted).toBe(false);
    release();
    await user;
    await workflow;
    expect(store.listExchanges(conv.id).map(item => [item.source, item.status])).toEqual([["user", "completed"], ["workflow", "completed"]]);
  });
  it("still accepts user messages when a workflow call is in progress (call_in_progress)", async () => {
    const store = new InMemoryConversationStore();
    const pumped: string[] = [];
    const coordinator = new ConversationCoordinator({
      store,
      maxPendingPerConversation: 5,
      onPump: (conversationId) => {
        pumped.push(conversationId);
      },
    });

    const conversation = await coordinator.ensureWorkflowConversation(conversationInput(uid("conv")));
    await coordinator.acquireImmediateLease(conversation.id);
    const workflowExchange = await coordinator.recordWorkflowExchange({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "workflow prompt",
      status: "running",
    });

    expect(workflowExchange.status).toBe("running");

    const queued = await coordinator.queueUserMessage({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "steer while running",
      submissionId: "sub-mid-1",
      senderUserId: "owner",
    });
    expect(queued.exchange.status).toBe("queued");
    expect(pumped).toContain(conversation.id);

    const exchanges = await store.listExchanges(conversation.id);
    const inProgress = exchanges.some((e) => e.status === "running");
    expect(inProgress).toBe(true);

    const availabilityMessage = CONVERSATION_AVAILABILITY_COPY.call_in_progress;
    expect(availabilityMessage.length).toBeGreaterThan(10);
  });

  it("pumps queued user messages after workflow release (FIFO)", async () => {
    const store = new InMemoryConversationStore();
    const pumped: string[] = [];
    const coordinator = new ConversationCoordinator({
      store,
      onPump: (conversationId) => {
        pumped.push(`pump:${conversationId}`);
      },
    });

    const conversation = await coordinator.ensureWorkflowConversation(conversationInput(uid("conv")));
    await coordinator.acquireImmediateLease(conversation.id);
    const workflow = await coordinator.recordWorkflowExchange({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "slow workflow turn",
      status: "running",
    });

    await coordinator.queueUserMessage({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "first user message",
      submissionId: "sub-fifo-1",
      senderUserId: "owner",
    });
    await coordinator.queueUserMessage({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "second user message",
      submissionId: "sub-fifo-2",
      senderUserId: "owner",
    });

    await coordinator.completeWorkflowExchange(workflow.id, { status: "completed", reply: "done" });
    await coordinator.releaseWorkflowTurn(conversation.id);

    expect(pumped.filter((entry) => entry === `pump:${conversation.id}`).length).toBeGreaterThanOrEqual(2);

    const userExchanges = (await store.listExchanges(conversation.id))
      .filter((exchange) => exchange.source === "user")
      .sort((a, b) => a.sequence - b.sequence);
    expect(userExchanges.map((e) => e.sequence)).toEqual([userExchanges[0]!.sequence, userExchanges[1]!.sequence]);
    expect(userExchanges[0]?.message).toBe("first user message");
    expect(userExchanges[1]?.message).toBe("second user message");
  });

  it("cancels a queued user exchange and resumes pumping", async () => {
    const store = new InMemoryConversationStore();
    const pumped: string[] = [];
    const coordinator = new ConversationCoordinator({
      store,
      onPump: (conversationId) => {
        pumped.push(conversationId);
      },
    });

    const conversation = await coordinator.ensureWorkflowConversation(conversationInput(uid("conv")));
    const queued = await coordinator.queueUserMessage({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "please cancel",
      submissionId: "sub-cancel",
      senderUserId: "owner",
    });

    const cancelled = await coordinator.cancelExchange(queued.exchange.id);
    expect(cancelled.exchange.status).toBe("cancelled");
    expect(pumped).toContain(conversation.id);

    const replay = await coordinator.cancelExchange(queued.exchange.id);
    expect(replay.statusCode).toBe(200);

    await expect(coordinator.cancelExchange(uid("missing"))).rejects.toBeInstanceOf(ConversationCoordinatorError);
  });

  it("keeps user exchanges independent when the run is cancelled", async () => {
    const agent = createAgentRecord({
      name: "Worker",
      backend: { type: "cli", provider: "codex" },
    });
    const runStore = new InMemoryRunStore();
    const studioStore = new InMemoryStudioStore();
    await seedUs2(studioStore, "org-a");
    runStore.create({
      id: "run-mid",
      workflowId: "wf-1",
      status: "cancelled",
      startedAt: nowIso(),
      completedAt: nowIso(),
      tenantId: "org-a",
      ownerId: "owner",
      initiatorKind: "user",
      metadata: {},
    });
    const store = new InMemoryConversationStore();
    const policy = new ConversationPolicyService(conversationPolicyDepsFromRunStore(runStore, studioStore));
    const coordinator = new ConversationCoordinator({ store, onPump: () => undefined });
    const runner = new ConversationRunner({
      coordinator,
      policy,
      runtime: {
        execute: async function* reply() {
          yield {
            type: "agent.completed" as const,
            timestamp: nowIso(),
            agentId: agent.id,
            nodeId: "node-1",
            runId: "run-mid",
            payload: { content: "Still answering after cancel." },
          };
        },
      },
      getAgent: async () => agent,
      getRun: (runId) => runStore.get(runId),
    });

    const conversation = await coordinator.ensureWorkflowConversation({
      ...conversationInput(uid("conv-cancel")),
      agentId: agent.id,
      agentName: agent.name,
      latestSessionId: "sess-mid-cancel",
      sessionIdChain: ["sess-mid-cancel"],
    });
    const queued = await coordinator.queueUserMessage({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      message: "continue after run cancel",
      submissionId: "sub-after-cancel",
      senderUserId: "owner",
    });
    await runner.pump(conversation.id);
    let exchange = await store.getExchange(queued.exchange.id);
    for (let i = 0; i < 30 && exchange && (exchange.status === "queued" || exchange.status === "running"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      exchange = await store.getExchange(queued.exchange.id);
    }
    expect(exchange?.status).toBe("completed");
    expect(exchange?.reply).toContain("Still answering");
  });

  it("interrupts waiting_for_approval exchanges and cancels pending approvals on recovery", async () => {
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({ store, ownerId: "recovery-owner" });
    const conversation = await coordinator.ensureWorkflowConversation(conversationInput(uid("conv-recover")));
    const exchange = store.appendExchange({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      runId: conversation.runId,
      source: "user",
      senderUserId: "owner",
      message: "needs approval",
      status: "waiting_for_approval",
      submissionId: "sub-approval",
    });
    await store.addApproval({
      tenantId: conversation.tenantId,
      runId: conversation.runId,
      conversationId: conversation.id,
      exchangeId: exchange.id,
      message: "Approve?",
    });
    await store.updateConversation(conversation.id, {
      executionOwnerId: "dead-owner",
      executionLeaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
    });

    const recovery = await recoverInterruptedConversations({
      store,
      coordinator,
      ownerId: "recovery-owner",
    });
    expect(recovery.interrupted).toContain(exchange.id);
    const updated = await store.getExchange(exchange.id);
    expect(updated?.status).toBe("interrupted");
    const events = await store.listEventsAfter(conversation.id, 0);
    expect(events.some((event) => event.type === "exchange.interrupted")).toBe(true);
    const approvals = await store.listApprovals(conversation.id, exchange.id);
    expect(approvals[0]?.status).toBe("cancelled");
  });
});
