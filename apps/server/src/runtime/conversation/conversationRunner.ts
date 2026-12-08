/**
 * Direct conversation execution (Feature 024).
 * User exchanges run through AgentRuntime — never workflowCompiler / schema enforcement.
 */

import { createHash } from "node:crypto";
import {
  CONVERSATION_DEFAULTS,
  nowIso,
  uid,
  type AgentRecord,
  type AgentSessionState,
  type ConversationEvent,
  type ExchangePolicyDenial,
  type ExchangeToolActivity,
  type Run,
  type ToolRecord,
} from "@multi-agent/types";
import type { AgentRuntime } from "../../../../../src/agents/runtime/agentRuntime";
import type { AgentExecutionEvent } from "../../../../../src/agents/runtime/types";
import { classifySessionResumeError } from "../../../../../src/agents/runtime/sessionResumeErrors";
import { historyKey, type ShortTermHistories } from "../../../../../src/agents/runtime/shortTermMemory";
import { redact } from "../../adapters/langGraphEventAdapter";
import type { ToolRuntime } from "../../../../../src/tools";
import { resolveAgentToolsForRuntime } from "../../compiler/workflowCompiler";
import type { RunEntry } from "../store/contracts";
import type { ConversationCoordinator } from "./conversationCoordinator";
import type { ConversationPolicyService } from "./conversationPolicy";
import type { StoredAgentConversation, StoredConversationExchange } from "./contracts";

export interface ConversationRunnerDeps {
  coordinator: ConversationCoordinator;
  policy: ConversationPolicyService;
  runtime: Pick<AgentRuntime, "execute">;
  getAgent: (agentId: string, runId: string) => Promise<AgentRecord | null>;
  getTools?: (agent: AgentRecord, runEntry?: RunEntry) => Promise<ToolRecord[]>;
  getRun: (runId: string) => RunEntry | undefined;
  toolRuntime?: Pick<ToolRuntime, "execute">;
}

export interface StartFreshInput {
  run: Run;
  agentId: string;
  confirmed: boolean;
  sourceConversationId?: string;
  sourceNodeId?: string;
  tenantId: string;
  actorUserId: string;
  initialMessage?: string;
  submissionId?: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value ?? "");
  } catch {
    return String(value ?? "");
  }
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

export class ConversationRunner {
  private readonly aborts = new Map<string, AbortController>();
  private readonly pumping = new Set<string>();

  constructor(private readonly deps: ConversationRunnerDeps) {}

  async pump(conversationId: string): Promise<void> {
    if (this.pumping.has(conversationId)) return;
    this.pumping.add(conversationId);
    try {
      await this.deps.coordinator.withConversationLock(conversationId, async () => {
        for (;;) {
          const store = this.deps.coordinator.getStore();
          const exchanges = await store.listExchanges(conversationId);
          const active = exchanges.find((e) => e.status === "running" || e.status === "waiting_for_approval");
          if (active) return;

          const next = exchanges.find((e) => e.source === "user" && e.status === "queued");
          if (!next) return;

          const claimed = await store.claimLease(
            conversationId,
            this.deps.coordinator.getOwnerId(),
            120_000,
          );
          if (!claimed) return;

          await this.executeUserExchange(next);
        }
      });
    } finally {
      this.pumping.delete(conversationId);
    }
  }

  abortExchange(exchangeId: string): boolean {
    const controller = this.aborts.get(exchangeId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  async executeUserExchange(exchange: StoredConversationExchange): Promise<void> {
    const store = this.deps.coordinator.getStore();
    const conversation = await store.getConversation(exchange.conversationId);
    if (!conversation) return;

    const abort = new AbortController();
    this.aborts.set(exchange.id, abort);

    const started = await store.updateExchange(exchange.id, {
      status: "running",
      startedAt: nowIso(),
      sessionIdBefore: conversation.latestSessionId,
    });
    if (!started) return;

    await this.deps.coordinator.emit({
      tenantId: exchange.tenantId,
      conversationId: exchange.conversationId,
      exchangeId: exchange.id,
      type: "exchange.started",
      payload: { sequence: exchange.sequence, source: "user" },
    });

    try {
      const agent = await this.deps.getAgent(conversation.agentId, exchange.runId);
      const continuity = this.deps.policy.currentAgentContinuityDenial(conversation, agent);
      if (continuity || !agent) {
        const code = continuity?.code ?? "AGENT_DELETED";
        const message = continuity?.message ?? "Agent deleted";
        await this.failExchange(started, code, message, [
          { code, category: "access", message, timestamp: nowIso() },
        ]);
        return;
      }

      if (Date.parse(conversation.retentionExpiresAt) <= Date.now()) {
        await this.failExchange(started, "POLICY_DENIED", "Session retention expired", [
          { code: "RETENTION_EXPIRED", category: "access", message: "Retention expired", timestamp: nowIso() },
        ]);
        return;
      }

      const runEntry = this.deps.getRun(exchange.runId);
      let tools = this.deps.getTools ? await this.deps.getTools(agent, runEntry) : [];
      if (!tools.length && runEntry?.toolsSnapshot?.length) {
        tools = resolveAgentToolsForRuntime(agent, runEntry.toolsSnapshot);
      }
      const toolActivity: ExchangeToolActivity[] = [];
      const policyDenials: ExchangePolicyDenial[] = [];
      let replyText = "";
      let sessionAfter: AgentSessionState | undefined;
      let shortTermHistories: ShortTermHistories = {};

      if (conversation.continuationKind === "studio_history" || agent.backend.type === "api") {
        shortTermHistories = await this.buildStudioHistory(conversation, exchange);
      }

      const resumeSession: AgentSessionState | undefined = conversation.latestSessionId
        ? {
            sessionId: conversation.latestSessionId,
            sessionKey: conversation.sessionKey ?? conversation.nodeId,
            provider: conversation.provider,
            agentId: conversation.agentId,
            nodeId: conversation.nodeId,
            turnCount: Math.max(1, conversation.exchangeCount),
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
          }
        : undefined;

      for await (const event of this.deps.runtime.execute({
        agent,
        input: exchange.message,
        runId: exchange.runId,
        nodeId: conversation.nodeId,
        signal: abort.signal,
        memoryAccess: runEntry?.memoryAccess,
        toolRuntime: this.deps.toolRuntime,
        credentialPrincipal: exchange.senderUserId
          ? { tenantId: exchange.tenantId, principalId: exchange.senderUserId }
          : undefined,
        resolvedTools: tools,
        directConversation: true,
        captureSession: true,
        sessionMode: agent.backend.type === "api" ? "node" : resumeSession ? "node" : "stateless",
        sessionKey: conversation.sessionKey ?? conversation.nodeId,
        resumeSession,
        resumePromptMode: "delta",
        shortTermHistories,
        onShortTermUpdate: (update) => {
          shortTermHistories = { ...shortTermHistories, ...update };
        },
        onSessionUpdate: (session) => {
          sessionAfter = session;
        },
      })) {
        await this.forwardExecutionEvent(conversation, started, event, toolActivity, (chunk) => {
          replyText = chunk;
        });
      }

      if (abort.signal.aborted) {
        await this.cancelRunning(started);
        return;
      }

      const sessionIdAfter = sessionAfter?.sessionId ?? conversation.latestSessionId;
      const chain = [...conversation.sessionIdChain];
      if (sessionIdAfter && chain[chain.length - 1] !== sessionIdAfter) chain.push(sessionIdAfter);

      await store.updateConversation(conversation.id, {
        latestSessionId: sessionIdAfter,
        sessionIdChain: chain,
        lastActivityAt: nowIso(),
        availabilityState: "active",
      });

      await store.updateExchange(exchange.id, {
        status: "completed",
        reply: String(redact(replyText)),
        toolActivity,
        policyDenials,
        sessionIdAfter,
        completedAt: nowIso(),
      });

      await this.deps.coordinator.emit({
        tenantId: exchange.tenantId,
        conversationId: exchange.conversationId,
        exchangeId: exchange.id,
        type: "exchange.completed",
        payload: { sequence: exchange.sequence },
      });
    } catch (error) {
      if (abort.signal.aborted) {
        await this.cancelRunning(started);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const kind = classifySessionResumeError({ message, stderr: message });
      if (kind === "SESSION_UNAVAILABLE") {
        await store.updateConversation(conversation.id, {
          availabilityState: "session_unavailable",
          availabilityReason: message.slice(0, 500),
        });
        await this.deps.policy.audit({
          organizationId: exchange.tenantId,
          actorUserId: exchange.senderUserId,
          action: "conversation.session_unavailable",
          details: { conversationId: conversation.id, runId: exchange.runId, exchangeId: exchange.id },
        });
        await this.failExchange(started, "SESSION_UNAVAILABLE", message);
      } else if (kind === "SESSION_BUSY") {
        await this.failExchange(started, "SESSION_BUSY", message);
      } else {
        await this.failExchange(started, "EXECUTION_FAILED", message);
      }
    } finally {
      this.aborts.delete(exchange.id);
      await store.releaseLease(conversation.id, this.deps.coordinator.getOwnerId());
    }
  }

  async startFreshConversation(input: StartFreshInput): Promise<{
    conversation: StoredAgentConversation;
    initialExchange?: StoredConversationExchange;
  }> {
    if (input.confirmed !== true) {
      throw Object.assign(new Error("CONFIRMATION_REQUIRED"), { code: "CONFIRMATION_REQUIRED", status: 400 });
    }
    const agent = await this.deps.getAgent(input.agentId, input.run.id);
    if (!agent) {
      throw Object.assign(new Error("AGENT_DELETED"), { code: "AGENT_DELETED", status: 409 });
    }

    const seed = await this.buildRunContextSeed({
      run: input.run,
      sourceConversationId: input.sourceConversationId,
    });
    const contextSeedHash = sha256Hex(seed);
    const stamp = nowIso();
    const conversation = await this.deps.coordinator.ensureWorkflowConversation({
      id: uid("conv"),
      tenantId: input.tenantId,
      runId: input.run.id,
      agentId: agent.id,
      agentName: agent.name,
      nodeId: input.sourceNodeId ?? `fresh:${agent.id}`,
      nodeName: agent.name,
      sessionMode: agent.backend.type === "api" ? "node" : "stateless",
      backendType: agent.backend.type,
      provider: providerFor(agent),
      continuationKind: continuationKindFor(agent),
      origin: "fresh_with_run_context",
      sourceConversationId: input.sourceConversationId,
      contextSeedHash,
      turnNumber: 1,
      availabilityState: continuationKindFor(agent) === "none" ? "provider_cannot_resume" : "active",
      lastActivityAt: stamp,
      retentionExpiresAt: new Date(Date.now() + CONVERSATION_DEFAULTS.retentionDays * 86_400_000).toISOString(),
    });

    // Seed exchange 0 as workflow context (not a user message).
    await this.deps.coordinator.recordWorkflowExchange({
      tenantId: input.tenantId,
      conversationId: conversation.id,
      runId: input.run.id,
      message: seed,
      status: "completed",
      reply: "Context seeded for a new conversation with Run context.",
      completedAt: stamp,
      startedAt: stamp,
    });

    await this.deps.policy.audit({
      organizationId: input.tenantId,
      actorUserId: input.actorUserId,
      action: "conversation.fresh_created",
      details: {
        conversationId: conversation.id,
        runId: input.run.id,
        sourceConversationId: input.sourceConversationId,
        contextSeedHash,
      },
    });

    let initialExchange: StoredConversationExchange | undefined;
    if (input.initialMessage?.trim() && input.submissionId) {
      const queued = await this.deps.coordinator.queueUserMessage({
        tenantId: input.tenantId,
        conversationId: conversation.id,
        runId: input.run.id,
        message: input.initialMessage,
        submissionId: input.submissionId,
        senderUserId: input.actorUserId,
      });
      initialExchange = queued.exchange;
      void this.pump(conversation.id);
    }

    return { conversation, initialExchange };
  }

  async buildRunContextSeed(input: {
    run: Run;
    sourceConversationId?: string;
  }): Promise<string> {
    const store = this.deps.coordinator.getStore();
    const parts: Record<string, unknown> = {
      runInput: input.run.input,
      runOutput: input.run.output,
    };
    if (input.sourceConversationId && !input.sourceConversationId.startsWith("legacy:")) {
      const exchanges = await store.listExchanges(input.sourceConversationId);
      const first = exchanges[0];
      if (first) {
        parts.sourcePrompt = first.message;
        parts.sourceReply = first.reply;
      }
    }
    const redacted = redact(parts);
    let serialized = JSON.stringify(redacted);
    const max = CONVERSATION_DEFAULTS.contextSeedMaxBytes;
    if (Buffer.byteLength(serialized, "utf8") > max) {
      serialized = Buffer.from(serialized, "utf8").subarray(0, max - 16).toString("utf8") + "…[truncated]";
    }
    return serialized;
  }

  private async buildStudioHistory(
    conversation: StoredAgentConversation,
    current: StoredConversationExchange,
  ): Promise<ShortTermHistories> {
    const store = this.deps.coordinator.getStore();
    const exchanges = await store.listExchanges(conversation.id);
    const key = historyKey({
      runId: conversation.runId,
      nodeId: conversation.nodeId,
      agent: { id: conversation.agentId, memory: { enabled: true, scope: "node" } } as AgentRecord,
      input: current.message,
      sessionMode: "node",
      sessionKey: conversation.sessionKey,
    });
    const entries = exchanges
      .filter((e) => e.id !== current.id && e.status === "completed")
      .map((e, index) => ({
        id: `${conversation.nodeId}:${index + 1}`,
        input: e.message,
        output: e.reply ?? "",
        ...(e.toolActivity.length
          ? { toolSummary: e.toolActivity.map((t) => `${t.name}:${t.status}`).join("\n") }
          : {}),
      }));
    return {
      [key]: {
        entries,
        maxEntries: 50,
        maxTokens: 32_768,
      },
    };
  }

  private async forwardExecutionEvent(
    conversation: StoredAgentConversation,
    exchange: StoredConversationExchange,
    event: AgentExecutionEvent,
    toolActivity: ExchangeToolActivity[],
    onReply: (text: string) => void,
  ): Promise<void> {
    if (event.type === "log") {
      const payload = event.payload as { channel?: string; thoughts?: string } | undefined;
      if (payload?.channel === "thinking" && payload.thoughts) {
        await this.deps.coordinator.emit({
          tenantId: conversation.tenantId,
          conversationId: conversation.id,
          exchangeId: exchange.id,
          type: "exchange.thinking",
          payload: { thoughts: String(redact(payload.thoughts)).slice(0, 4000) },
        });
      }
      return;
    }
    if (event.type === "tool.started") {
      const p = event.payload as { toolCallId?: string; toolId?: string; name?: string } | undefined;
      const activity: ExchangeToolActivity = {
        toolCallId: p?.toolCallId ?? uid("tool"),
        toolId: p?.toolId,
        name: p?.name ?? p?.toolId ?? "tool",
        status: "started",
        startedAt: nowIso(),
      };
      toolActivity.push(activity);
      await this.deps.coordinator.emit({
        tenantId: conversation.tenantId,
        conversationId: conversation.id,
        exchangeId: exchange.id,
        type: "exchange.tool_started",
        payload: { ...activity },
      });
      return;
    }
    if (event.type === "tool.completed" || event.type === "tool.failed") {
      const p = event.payload as { toolCallId?: string; error?: unknown; output?: unknown } | undefined;
      const existing = toolActivity.find((t) => t.toolCallId === p?.toolCallId) ?? toolActivity[toolActivity.length - 1];
      if (existing) {
        existing.status = event.type === "tool.completed" ? "completed" : "failed";
        existing.completedAt = nowIso();
        existing.summary = asText(redact(p?.output ?? p?.error ?? "")).slice(0, 500);
      }
      await this.deps.coordinator.emit({
        tenantId: conversation.tenantId,
        conversationId: conversation.id,
        exchangeId: exchange.id,
        type: event.type === "tool.completed" ? "exchange.tool_completed" : "exchange.tool_failed",
        payload: { toolCallId: existing?.toolCallId, status: existing?.status },
      });
      return;
    }
    if (event.type === "agent.completed" || event.type === "agent.output") {
      const payload = event.payload as { content?: unknown } | undefined;
      onReply(asText(payload?.content ?? event.payload));
    }
  }

  private async failExchange(
    exchange: StoredConversationExchange,
    errorCode: StoredConversationExchange["errorCode"],
    errorMessage: string,
    policyDenials: ExchangePolicyDenial[] = [],
  ): Promise<void> {
    const store = this.deps.coordinator.getStore();
    await store.updateExchange(exchange.id, {
      status: "failed",
      errorCode,
      errorMessage: String(redact(errorMessage)).slice(0, 2000),
      policyDenials,
      completedAt: nowIso(),
    });
    await this.deps.coordinator.emit({
      tenantId: exchange.tenantId,
      conversationId: exchange.conversationId,
      exchangeId: exchange.id,
      type: "exchange.failed",
      payload: { errorCode, errorMessage: String(redact(errorMessage)).slice(0, 500) },
    });
  }

  private async cancelRunning(exchange: StoredConversationExchange): Promise<void> {
    const store = this.deps.coordinator.getStore();
    await store.updateExchange(exchange.id, {
      status: "cancelled",
      completedAt: nowIso(),
    });
    await this.deps.coordinator.emit({
      tenantId: exchange.tenantId,
      conversationId: exchange.conversationId,
      exchangeId: exchange.id,
      type: "exchange.cancelled",
      payload: { sequence: exchange.sequence },
    });
  }
}

export type { ConversationEvent };
