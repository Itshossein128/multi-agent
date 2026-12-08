/**
 * Foundation tests for Agent Conversations (Feature 024).
 */

import {
  CONVERSATION_AVAILABILITY_COPY,
  CONVERSATION_DEFAULTS,
  nowIso,
  uid,
} from "@multi-agent/types";
import {
  ConversationCoordinator,
  ConversationCoordinatorError,
  ConversationPolicyService,
  InMemoryConversationStore,
  exchangeContentHash,
  resolveDefaultConversationId,
  synthesizeLegacyConversations,
} from "../apps/server/src/runtime/conversation";
import { classifySessionResumeError } from "../src/agents/runtime/sessionResumeErrors";

describe("agent conversations foundation", () => {
  it("classifies session resume errors", () => {
    expect(classifySessionResumeError({ message: "session not found: abc" })).toBe("SESSION_UNAVAILABLE");
    expect(classifySessionResumeError({ message: "session is busy / locked" })).toBe("SESSION_BUSY");
    expect(classifySessionResumeError({ message: "quota exceeded" })).toBeNull();
  });

  it("queues user messages with idempotency and queue bound", async () => {
    const store = new InMemoryConversationStore();
    const coordinator = new ConversationCoordinator({
      store,
      maxPendingPerConversation: 2,
    });
    const conversation = await coordinator.ensureWorkflowConversation({
      id: uid("conv"),
      tenantId: "org-1",
      runId: "run-1",
      agentId: "agent-1",
      agentName: "Writer",
      nodeId: "n1",
      nodeName: "Write",
      sessionMode: "stateless",
      backendType: "cli",
      provider: "codex",
      continuationKind: "provider_session",
      origin: "workflow",
      turnNumber: 1,
      availabilityState: "active",
      lastActivityAt: nowIso(),
      retentionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const first = await coordinator.queueUserMessage({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-1",
      message: "hello",
      submissionId: "sub-1",
      senderUserId: "user-1",
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.exchange.contentHash).toBe(exchangeContentHash("hello"));

    const replay = await coordinator.queueUserMessage({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-1",
      message: "hello",
      submissionId: "sub-1",
      senderUserId: "user-1",
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.exchange.id).toBe(first.exchange.id);

    await expect(
      coordinator.queueUserMessage({
        tenantId: "org-1",
        conversationId: conversation.id,
        runId: "run-1",
        message: "different",
        submissionId: "sub-1",
        senderUserId: "user-1",
      }),
    ).rejects.toMatchObject({ code: "SUBMISSION_ID_CONFLICT" });

    await coordinator.queueUserMessage({
      tenantId: "org-1",
      conversationId: conversation.id,
      runId: "run-1",
      message: "second",
      submissionId: "sub-2",
      senderUserId: "user-1",
    });

    await expect(
      coordinator.queueUserMessage({
        tenantId: "org-1",
        conversationId: conversation.id,
        runId: "run-1",
        message: "third",
        submissionId: "sub-3",
        senderUserId: "user-1",
      }),
    ).rejects.toBeInstanceOf(ConversationCoordinatorError);
  });

  it("resolves availability precedence and legacy synthesis", () => {
    const policy = new ConversationPolicyService({
      canAccessRun: () => true,
      getRun: () => undefined,
    });
    const retentionExpired = policy.resolveAvailabilityState({
      conversation: {
        availabilityState: "active",
        continuationKind: "provider_session",
        retentionExpiresAt: new Date(Date.now() - 1000).toISOString(),
        backendType: "cli",
        provider: "codex",
        agentId: "a1",
      },
      canWrite: true,
      agent: {
        id: "a1",
        name: "A",
        backend: { type: "cli", provider: "codex" },
      } as never,
    });
    expect(retentionExpired.availability).toBe("retention_expired");
    expect(retentionExpired.availabilityMessage).toBe(CONVERSATION_AVAILABILITY_COPY.retention_expired);

    const legacy = synthesizeLegacyConversations({
      run: { id: "run-legacy", tenantId: "org-1", status: "completed" } as never,
      events: [
        {
          id: "e1",
          sequence: 1,
          type: "agent.started",
          timestamp: nowIso(),
          agentId: "agent-x",
          nodeId: "node-x",
          payload: { provider: "codex", agentName: "Legacy Agent" },
        } as never,
      ],
    });
    expect(legacy).toHaveLength(1);
    expect(legacy[0]?.availability).toBe("no_conversation_recorded");
    expect(legacy[0]?.legacyPlaceholder).toBe(true);
    expect(legacy[0]?.canSendMessage).toBe(false);

    expect(resolveDefaultConversationId({
      conversations: [
        {
          id: "c1",
          nodeId: "n1",
        } as never,
      ],
    })).toBe("c1");

    expect(CONVERSATION_DEFAULTS.maxPendingPerConversation).toBe(5);
  });
});
