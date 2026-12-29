/**
 * Workflow agent call wrapping for Feature 024 conversation capture.
 */

import {
  nowIso,
  uid,
  type AgentRecord,
  type AgentSessionState,
  type ExchangeOutput,
  type ExchangeToolActivity,
} from "@multi-agent/types";
import { getConversationRuntimeConfig } from "./conversationRuntimeConfig";
export type WorkflowAgentEvent = {
  type: string;
  timestamp?: string;
  payload?: unknown;
  agentId?: string;
  nodeId?: string;
  runId?: string;
};
import { historyKey, type ShortTermHistories } from "../../../../../src/agents/runtime/shortTermMemory";
import { redact } from "../../adapters/langGraphEventAdapter";
import type { ConversationCoordinator } from "./conversationCoordinator";
import type { StoredAgentConversation, StoredConversationExchange } from "./contracts";

export interface WorkflowConversationAttribution {
  tenantId?: string;
  nodeName: string;
  turnNumber?: number;
  branchKey?: string;
  fanoutItemIndex?: number;
  fanoutItemLabel?: string;
  subgraphPath?: string[];
}

function continuationKindFor(agent: AgentRecord): StoredAgentConversation["continuationKind"] {
  if (agent.backend.type === "api") return "studio_history";
  if (agent.backend.type === "cli") {
    const provider = agent.backend.provider;
    if (provider === "codex" || provider === "claude-code" || provider === "agy" || provider === "cursor") {
      return "provider_session";
    }
  }
  return "none";
}

function providerFor(agent: AgentRecord): string {
  return "provider" in agent.backend && agent.backend.provider
    ? String(agent.backend.provider)
    : agent.backend.type;
}

function asReplyText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "content" in value) {
    const content = (value as { content?: unknown }).content;
    if (typeof content === "string") return content;
    if (content !== undefined) return JSON.stringify(content);
  }
  return value !== undefined ? JSON.stringify(value) : "";
}

function boundChars(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

function workflowPromptMessage(input: {
  taskInstruction?: string;
  carrier: unknown;
}): { message: string; messageTruncated: boolean } {
  const instruction = input.taskInstruction?.trim();
  const payload = redact(input.carrier);
  const parts: string[] = [];
  if (instruction) parts.push(instruction);
  if (payload !== undefined) {
    if (typeof payload === "string") {
      if (payload.trim()) parts.push(payload.trim());
    } else {
      const json = JSON.stringify(payload, null, 2);
      parts.push(instruction ? `\`\`\`json\n${json}\n\`\`\`` : json);
    }
  }
  const combined = parts.join("\n\n");
  const bounded = boundChars(combined, getConversationRuntimeConfig().maxMessageChars);
  return { message: bounded.text, messageTruncated: bounded.truncated };
}

function buildStudioHistories(
  exchanges: StoredConversationExchange[],
  agent: AgentRecord,
  nodeId: string,
  runId: string,
  workflowId: string,
): ShortTermHistories | undefined {
  const entries = exchanges
    .filter((exchange) => exchange.status === "completed" && exchange.message)
    .map((exchange, index) => ({
      id: `${nodeId}:conv:${index + 1}`,
      input: exchange.message,
      output: exchange.reply ?? "",
      ...(exchange.toolActivity.length
        ? { toolSummary: exchange.toolActivity.map((t) => `${t.name}:${t.status}`).join("\n") }
        : {}),
    }));
  if (!entries.length) return undefined;
  const key = historyKey({
    agent,
    nodeId,
    runId,
    workflowId,
    input: entries[entries.length - 1]?.input ?? "",
    sessionMode: "node",
  });
  return {
    [key]: {
      entries,
      maxEntries: Math.min(100, entries.length + 5),
      maxTokens: 16384,
    },
  };
}

function trackToolEvent(
  event: WorkflowAgentEvent,
  toolActivity: ExchangeToolActivity[],
): void {
  if (event.type === "tool.started") {
    const p = event.payload as Record<string, unknown> | undefined;
    toolActivity.push({
      toolCallId: String(p?.toolCallId ?? uid("tool")),
      toolId: typeof p?.toolId === "string" ? p.toolId : undefined,
      name: String(p?.name ?? p?.toolId ?? "tool"),
      status: "started",
      startedAt: event.timestamp ?? nowIso(),
    });
    return;
  }
  if (event.type === "tool.completed" || event.type === "tool.failed") {
    const p = event.payload as Record<string, unknown> | undefined;
    const toolCallId = String(p?.toolCallId ?? "");
    const activity = toolActivity.find((item) => item.toolCallId === toolCallId);
    if (activity) {
      activity.status = event.type === "tool.completed" ? "completed" : "failed";
      activity.completedAt = event.timestamp ?? nowIso();
      if (event.type === "tool.failed") activity.summary = String(p?.error ?? "failed");
    }
  }
}

async function maybeMarkNoSessionCreated(
  coordinator: ConversationCoordinator,
  conversation: StoredAgentConversation,
  exchange: StoredConversationExchange,
  sessionIdAfter: string | undefined,
): Promise<void> {
  if (conversation.continuationKind !== "provider_session") return;
  if (exchange.sequence !== 1) return;
  const effectiveSession = sessionIdAfter ?? conversation.latestSessionId;
  if (effectiveSession) return;

  await coordinator.getStore().updateConversation(conversation.id, {
    availabilityState: "no_session_created",
    availabilityReason: "Provider session was not created on the first workflow exchange.",
    lastActivityAt: nowIso(),
  });
  await coordinator.emit({
    tenantId: conversation.tenantId,
    conversationId: conversation.id,
    type: "conversation.updated",
    payload: {
      availability: "no_session_created",
      availabilityMessage: "No provider session was created for this conversation.",
    },
  });
}

async function patchConversationSession(
  coordinator: ConversationCoordinator,
  conversation: StoredAgentConversation,
  session: AgentSessionState,
): Promise<void> {
  const chain = [...conversation.sessionIdChain];
  if (session.sessionId && session.sessionId !== conversation.latestSessionId) {
    chain.push(session.sessionId);
  }
  await coordinator.getStore().updateConversation(conversation.id, {
    latestSessionId: session.sessionId,
    sessionIdChain: chain,
    lastActivityAt: nowIso(),
  });
}

export interface WorkflowAgentRunHooks {
  onSessionUpdate?: (session: AgentSessionState) => void;
  onAgentEvent?: (event: WorkflowAgentEvent) => void;
  resumeSession?: AgentSessionState;
  shortTermHistories?: ShortTermHistories;
}

/**
 * Wraps a workflow agent invocation with optional conversation FIFO capture.
 * When coordinator is absent, runs execute() unchanged (still expects captureSession upstream).
 */
export async function executeWorkflowAgentWithCapture<T>(
  coordinator: ConversationCoordinator | undefined,
  attribution: WorkflowConversationAttribution,
  agent: AgentRecord,
  input: {
    runId: string;
    conversationRunId?: string;
    nodeId: string;
    workflowId: string;
    sessionMode?: import("@multi-agent/types").AgentSessionMode;
    sessionKey?: string;
    taskInstruction?: string;
    carrier: unknown;
    signal?: AbortSignal;
  },
  hooks: WorkflowAgentRunHooks,
  execute: (patched: WorkflowAgentRunHooks) => Promise<T>,
): Promise<T> {
  if (!coordinator || !attribution.tenantId?.trim()) {
    return execute(hooks);
  }

  const tenantId = attribution.tenantId.trim();
  const sessionMode = input.sessionMode ?? "stateless";
  const reusedSession = sessionMode === "node" || sessionMode === "shared";
  const persistedRunId = input.conversationRunId ?? input.runId;
  // Sibling workflows may use the same node/session key. Keep provider and
  // short-term-history keys local to the child, scope only the stored lookup.
  const storedSessionKey = input.sessionKey && persistedRunId !== input.runId
    ? JSON.stringify([input.runId, input.sessionKey])
    : input.sessionKey;

  let conversation = await coordinator.ensureWorkflowConversation({
    id: uid("conv"),
    tenantId,
    runId: persistedRunId,
    agentId: agent.id,
    agentName: agent.name,
    nodeId: input.nodeId,
    nodeName: attribution.nodeName,
    sessionKey: storedSessionKey,
    sessionMode,
    backendType: agent.backend.type as StoredAgentConversation["backendType"],
    provider: providerFor(agent),
    continuationKind: continuationKindFor(agent),
    origin: "workflow",
    turnNumber: attribution.turnNumber ?? 1,
    branchKey: attribution.branchKey,
    fanoutItemIndex: attribution.fanoutItemIndex,
    fanoutItemLabel: attribution.fanoutItemLabel,
    subgraphPath: attribution.subgraphPath,
    availabilityState: continuationKindFor(agent) === "none" ? "provider_cannot_resume" : "active",
    lastActivityAt: nowIso(),
    retentionExpiresAt: new Date(
      Date.now() + getConversationRuntimeConfig().retentionDays * 86_400_000,
    ).toISOString(),
  });

  const { message, messageTruncated } = workflowPromptMessage({
    taskInstruction: input.taskInstruction,
    carrier: input.carrier,
  });

  let exchange: StoredConversationExchange;
  if (reusedSession) {
    exchange = await coordinator.acquireWorkflowTurn(conversation.id, {
      tenantId,
      runId: persistedRunId,
      message,
      messageTruncated,
      workflowInvocationId: `${input.nodeId}:${nowIso()}`,
      signal: input.signal,
    });
    const refreshedConversation = await coordinator.getStore().getConversation(conversation.id);
    if (refreshedConversation) conversation = refreshedConversation;
  } else {
    await coordinator.acquireImmediateLease(conversation.id);
    exchange = await coordinator.recordWorkflowExchange({
      tenantId,
      conversationId: conversation.id,
      runId: persistedRunId,
      message,
      messageTruncated,
      workflowInvocationId: `${input.nodeId}:${nowIso()}`,
      status: "running",
    });
  }

  const sessionIdBefore = conversation.latestSessionId;
  let sessionIdAfter = sessionIdBefore;
  const toolActivity: ExchangeToolActivity[] = [];

  let resumeSession = hooks.resumeSession;
  if (conversation.latestSessionId) {
    resumeSession = {
      ...(resumeSession ?? {
        sessionKey: input.sessionKey ?? input.nodeId,
        provider: providerFor(agent),
        agentId: agent.id,
        nodeId: input.nodeId,
        turnCount: Math.max(0, conversation.exchangeCount),
        createdAt: conversation.createdAt,
        updatedAt: nowIso(),
      }),
      sessionId: conversation.latestSessionId,
      updatedAt: nowIso(),
    };
  }

  let shortTermHistories = hooks.shortTermHistories;
  if (conversation.continuationKind === "studio_history") {
    const priorExchanges = await coordinator.getStore().listExchanges(conversation.id);
    shortTermHistories = buildStudioHistories(
      priorExchanges.filter((item) => item.id !== exchange.id),
      agent,
      input.nodeId,
      input.runId,
      input.workflowId,
    ) ?? shortTermHistories;
  }

  const patched: WorkflowAgentRunHooks = {
    ...hooks,
    resumeSession,
    shortTermHistories,
    onSessionUpdate: (session) => {
      sessionIdAfter = session.sessionId;
      void patchConversationSession(coordinator, conversation, session);
      hooks.onSessionUpdate?.(session);
    },
    onAgentEvent: (event) => {
      trackToolEvent(event, toolActivity);
      hooks.onAgentEvent?.(event);
    },
  };

  try {
    const result = await execute(patched);
    const rawReply = asReplyText(result);
    const boundedReply = boundChars(rawReply, getConversationRuntimeConfig().maxMessageChars);
    const output: ExchangeOutput | undefined =
      result && typeof result === "object" ? { raw: redact(result) } : undefined;

    await coordinator.completeWorkflowExchange(exchange.id, {
      reply: boundedReply.text,
      replyTruncated: boundedReply.truncated,
      output,
      toolActivity,
      sessionIdBefore,
      sessionIdAfter,
      status: "completed",
    });

    const refreshed = await coordinator.getStore().getConversation(conversation.id);
    if (refreshed) {
      const chain = [...refreshed.sessionIdChain];
      if (sessionIdAfter && sessionIdAfter !== sessionIdBefore && !chain.includes(sessionIdAfter)) {
        chain.push(sessionIdAfter);
      }
      await coordinator.getStore().updateConversation(conversation.id, {
        latestSessionId: sessionIdAfter ?? refreshed.latestSessionId,
        sessionIdChain: chain,
        lastActivityAt: nowIso(),
      });
      await maybeMarkNoSessionCreated(coordinator, refreshed, exchange, sessionIdAfter);
    }
    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await coordinator.completeWorkflowExchange(exchange.id, {
      status: "failed",
      errorCode: "EXECUTION_FAILED",
      errorMessage,
      toolActivity,
      sessionIdBefore,
      sessionIdAfter,
    });
    await maybeMarkNoSessionCreated(coordinator, conversation, exchange, sessionIdAfter);
    throw error;
  } finally {
    await coordinator.releaseWorkflowTurn(conversation.id);
  }
}
