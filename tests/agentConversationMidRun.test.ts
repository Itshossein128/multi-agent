/**
 * Mid-run conversation steering tests (Feature 024 — T030).
 */

import { CONVERSATION_AVAILABILITY_COPY, nowIso, uid } from "@multi-agent/types";
import {
  ConversationCoordinator,
  ConversationCoordinatorError,
  InMemoryConversationStore,
} from "../apps/server/src/runtime/conversation";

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
});