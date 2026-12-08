/**
 * Final-output attribution and legacy conversation synthesis (Feature 024).
 */

import {
  CONVERSATION_AVAILABILITY_COPY,
  nowIso,
  type AgentConversationSummary,
  type Run,
  type RunEvent,
  type WorkflowDefinition,
} from "@multi-agent/types";
import type { StoredAgentConversation } from "./contracts";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * Deterministically resolve the single final-output producer conversation.
 * Returns null on joins / zero producers / ambiguity.
 */
export function resolveDefaultConversationId(input: {
  conversations: StoredAgentConversation[];
  workflow?: WorkflowDefinition;
  events?: RunEvent[];
  run?: Run;
}): string | null {
  const { conversations, workflow, events = [] } = input;
  if (conversations.length === 0) return null;
  if (conversations.length === 1) return conversations[0]!.id;

  const outputNodes = (workflow?.nodes ?? []).filter((n) => n.type === "output");
  const completedNodeIds = new Set(
    events
      .filter((e) => e.type === "node.completed" || e.type === "agent.completed")
      .map((e) => {
        const payload = asRecord(e.payload);
        return typeof payload?.nodeId === "string" ? payload.nodeId : e.nodeId;
      })
      .filter((id): id is string => Boolean(id)),
  );

  const terminalOutputIds = outputNodes
    .map((n) => n.id)
    .filter((id) => completedNodeIds.has(id));

  // If no output node executed, fall back to last completed agent node.
  const seedNodeIds = terminalOutputIds.length
    ? terminalOutputIds
    : [...completedNodeIds].reverse();

  const producers = new Set<string>();
  for (const seed of seedNodeIds) {
    const upstream = walkUpstreamAgentProducers(seed, workflow, events, conversations);
    for (const id of upstream) producers.add(id);
    if (terminalOutputIds.length === 0 && producers.size > 0) break;
  }

  if (producers.size === 1) return [...producers][0]!;
  return null;
}

function walkUpstreamAgentProducers(
  nodeId: string,
  workflow: WorkflowDefinition | undefined,
  events: RunEvent[],
  conversations: StoredAgentConversation[],
): string[] {
  if (!workflow) {
    return conversations.filter((c) => c.nodeId === nodeId).map((c) => c.id);
  }

  const visited = new Set<string>();
  const queue = [nodeId];
  const producers: string[] = [];

  while (queue.length) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    const node = workflow.nodes.find((n) => n.id === current);
    if (!node) continue;

    if (node.type === "agent") {
      const matches = conversations.filter((c) => c.nodeId === current);
      for (const match of matches) producers.push(match.id);
      continue;
    }

    // Pass through output / join / condition — keep walking upstream edges that traversed.
    const inbound = (workflow.edges ?? []).filter((e) => e.target === current);
    for (const edge of inbound) {
      const traversed = events.some((ev) => {
        if (ev.type !== "edge.traversed") return false;
        const payload = asRecord(ev.payload);
        return payload?.edgeId === edge.id || (ev.nodeId === edge.source && payload?.target === edge.target);
      });
      // If no edge.traversed events exist, accept all inbound edges (best-effort).
      const anyTraverseEvents = events.some((ev) => ev.type === "edge.traversed");
      if (!anyTraverseEvents || traversed || inbound.length === 1) {
        queue.push(edge.source);
      }
    }
  }

  return producers;
}

/**
 * Synthesize read-only legacy descriptors when a Run has agent.started events
 * but no studio_agent_conversations rows.
 */
export function synthesizeLegacyConversations(input: {
  run: Run;
  events: RunEvent[];
}): AgentConversationSummary[] {
  const { run, events } = input;
  const started = events.filter((e) => e.type === "agent.started");
  const byKey = new Map<string, RunEvent>();
  for (const event of started) {
    const payload = asRecord(event.payload);
    const agentId = event.agentId ?? (typeof payload?.agentId === "string" ? payload.agentId : "unknown");
    const nodeId = event.nodeId ?? (typeof payload?.nodeId === "string" ? payload.nodeId : agentId);
    const key = `${nodeId}::${agentId}`;
    if (!byKey.has(key)) byKey.set(key, event);
  }

  const stamp = run.completedAt ?? run.startedAt ?? nowIso();
  return [...byKey.entries()].map(([key, event], index) => {
    const payload = asRecord(event.payload);
    const agentId = event.agentId ?? (typeof payload?.agentId === "string" ? payload.agentId : "unknown");
    const nodeId = event.nodeId ?? (typeof payload?.nodeId === "string" ? payload.nodeId : agentId);
    const agentName = typeof payload?.agentName === "string"
      ? payload.agentName
      : typeof payload?.name === "string"
        ? payload.name
        : agentId;
    const provider = typeof payload?.provider === "string" ? payload.provider : "unknown";
    const backendType = typeof payload?.backendType === "string"
      ? payload.backendType as AgentConversationSummary["backendType"]
      : "cli";

    return {
      id: `legacy:${run.id}:${key}:${index}`,
      runId: run.id,
      agentId,
      agentName,
      nodeId,
      nodeName: typeof payload?.nodeName === "string" ? payload.nodeName : nodeId,
      sessionMode: "stateless",
      backendType,
      provider,
      continuationKind: "none",
      origin: "workflow",
      turnNumber: 1,
      exchangeCount: 0,
      pendingUserCount: 0,
      inProgress: false,
      isFinalOutputProducer: false,
      legacyPlaceholder: true,
      availability: "no_conversation_recorded",
      availabilityMessage: CONVERSATION_AVAILABILITY_COPY.no_conversation_recorded,
      canSendMessage: false,
      canStartFresh: true,
      lastActivityAt: event.timestamp ?? stamp,
      retentionExpiresAt: stamp,
      createdAt: event.timestamp ?? stamp,
    } satisfies AgentConversationSummary;
  });
}

export function markFinalOutputProducer(
  summaries: AgentConversationSummary[],
  defaultConversationId: string | null,
): AgentConversationSummary[] {
  if (!defaultConversationId) {
    return summaries.map((s) => ({ ...s, isFinalOutputProducer: false }));
  }
  return summaries.map((s) => ({
    ...s,
    isFinalOutputProducer: s.id === defaultConversationId,
  }));
}
