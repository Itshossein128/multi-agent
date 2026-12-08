/**
 * Direct conversation execution (Feature 024).
 * User exchanges run through AgentRuntime — never workflowCompiler / schema enforcement.
 */

import { createHash } from "node:crypto";
import {
  nowIso,
  uid,
  type AgentRecord,
  type AgentSessionState,
  type ConversationEvent,
  type ExchangeErrorCode,
  type ExchangeOutput,
  type ExchangePolicyDenial,
  type ExchangeToolActivity,
  type Run,
  type ToolRecord,
} from "@multi-agent/types";
import type { AgentRuntime } from "../../../../../src/agents/runtime/agentRuntime";
import {
  asyncLocalOrganizationScopeRunner,
  type OrganizationScopeRunner,
} from "../../../../../src/studio/infrastructure/organizationJobScope";
import type { AgentExecutionEvent } from "../../../../../src/agents/runtime/types";
import { classifySessionResumeError } from "../../../../../src/agents/runtime/sessionResumeErrors";
import { ExecutionPolicyError } from "../../../../../src/agents/runtime/executionPolicy";
import {
  SandboxBoundaryViolationError,
  SandboxHostProtectionViolationError,
} from "../../../../../src/security/types";
import { historyKey, type ShortTermHistories } from "../../../../../src/agents/runtime/shortTermMemory";
import { redact } from "../../adapters/langGraphEventAdapter";
import type { ToolRuntime } from "../../../../../src/tools";
import { resolveAgentToolsForRuntime } from "../../compiler/workflowCompiler";
import type { RunEntry } from "../store/contracts";
import type { ConversationCoordinator } from "./conversationCoordinator";
import type { ConversationPolicyService } from "./conversationPolicy";
import {
  toApprovalView,
  toExchangeView,
  type StoredAgentConversation,
  type StoredConversationExchange,
} from "./contracts";
import { getConversationRuntimeConfig } from "./conversationRuntimeConfig";

export interface ConversationRunnerDeps {
  coordinator: ConversationCoordinator;
  policy: ConversationPolicyService;
  runtime: Pick<AgentRuntime, "execute">;
  getAgent: (agentId: string, runId: string) => Promise<AgentRecord | null>;
  getTools?: (agent: AgentRecord, runEntry?: RunEntry) => Promise<ToolRecord[]>;
  getRun: (runId: string) => RunEntry | undefined;
  toolRuntime?: Pick<ToolRuntime, "execute">;
  scopeRunner?: OrganizationScopeRunner;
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

type ApprovalPauseInfo = {
  toolId?: string;
  toolCallId?: string;
  message: string;
};

type ForwardEventResult = { pause?: ApprovalPauseInfo };

function isApprovalRequiredToolFailure(payload: Record<string, unknown> | undefined): boolean {
  const code = typeof payload?.code === "string" ? payload.code : "";
  const error = asText(payload?.error);
  return code === "TOOL_POLICY_REJECTED" && /requires server approval/i.test(error);
}

function createApprovalGrantedToolRuntime(
  base: Pick<ToolRuntime, "execute"> | undefined,
  grantedToolIds: ReadonlySet<string>,
): Pick<ToolRuntime, "execute"> | undefined {
  if (!base) return undefined;
  return {
    execute: (tool, input, parentSignal, context) =>
      base.execute(tool, input, parentSignal, {
        ...context,
        approvalGranted:
          Boolean(context?.approvalGranted)
          || (tool.id ? grantedToolIds.has(tool.id) : false)
          || grantedToolIds.has(tool.name),
      }),
  };
}

function collectReportedPaths(replyText: string, agentPayload: unknown): string[] {
  const paths = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim()) paths.add(value.trim());
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string" && item.trim()) paths.add(item.trim());
      }
    }
  };
  if (agentPayload && typeof agentPayload === "object") {
    const record = agentPayload as Record<string, unknown>;
    add(record.reported_paths);
    add(record.reportedPaths);
    const content = record.content;
    if (content && typeof content === "object") {
      add((content as Record<string, unknown>).reported_paths);
      add((content as Record<string, unknown>).reportedPaths);
    }
  }
  try {
    const parsed = JSON.parse(replyText) as Record<string, unknown>;
    add(parsed.reported_paths);
    add(parsed.reportedPaths);
  } catch {
    // plain-text replies
  }
  const wroteMatch = replyText.match(/wrote=([^\n]+)/i);
  if (wroteMatch?.[1]) {
    for (const segment of wroteMatch[1].split(",")) {
      const trimmed = segment.trim();
      if (trimmed) paths.add(trimmed);
    }
  }
  return [...paths];
}

function buildExchangeOutput(replyText: string, agentPayload: unknown): ExchangeOutput | undefined {
  const reportedPaths = collectReportedPaths(replyText, agentPayload);
  const raw = agentPayload ?? (replyText.trim() ? { text: replyText } : undefined);
  if (!reportedPaths.length && raw === undefined) return undefined;
  return {
    ...(reportedPaths.length ? { reportedPaths } : {}),
    raw: raw === undefined ? undefined : redact(raw),
  };
}

function classifyExchangeExecutionError(error: unknown): {
  errorCode: ExchangeErrorCode;
  message: string;
  policyDenials: ExchangePolicyDenial[];
  accessDenied: boolean;
  auditPolicy: boolean;
} {
  const message = error instanceof Error ? error.message : String(error);
  const stamp = nowIso();
  if (error instanceof SandboxBoundaryViolationError || error instanceof SandboxHostProtectionViolationError) {
    return {
      errorCode: "WORKSPACE_BOUNDARY_VIOLATION",
      message,
      policyDenials: [{ code: "WORKSPACE_BOUNDARY_VIOLATION", category: "workspace", message, timestamp: stamp }],
      accessDenied: false,
      auditPolicy: true,
    };
  }
  if (error instanceof ExecutionPolicyError) {
    return {
      errorCode: "POLICY_DENIED",
      message,
      policyDenials: [{ code: "EXECUTION_POLICY", category: "access", message, timestamp: stamp }],
      accessDenied: false,
      auditPolicy: true,
    };
  }
  if (/BUDGET_EXCEEDED/i.test(message)) {
    return {
      errorCode: "BUDGET_EXCEEDED",
      message,
      policyDenials: [{ code: "BUDGET_EXCEEDED", category: "budget", message, timestamp: stamp }],
      accessDenied: false,
      auditPolicy: true,
    };
  }
  if (
    (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
    || /timed?\s*out/i.test(message)
  ) {
    return {
      errorCode: "TIMEOUT",
      message,
      policyDenials: [{ code: "TIMEOUT", category: "access", message, timestamp: stamp }],
      accessDenied: false,
      auditPolicy: true,
    };
  }
  if (/ORGANIZATION_ACCESS_REVOKED|ACCESS_REVOKED/i.test(message)) {
    return {
      errorCode: "ACCESS_REVOKED",
      message,
      policyDenials: [{ code: "ACCESS_REVOKED", category: "access", message, timestamp: stamp }],
      accessDenied: true,
      auditPolicy: false,
    };
  }
  if (/policy/i.test(message) && !/BUDGET_EXCEEDED/i.test(message)) {
    return {
      errorCode: "POLICY_DENIED",
      message,
      policyDenials: [{ code: "POLICY_DENIED", category: "access", message, timestamp: stamp }],
      accessDenied: false,
      auditPolicy: true,
    };
  }
  return {
    errorCode: "EXECUTION_FAILED",
    message,
    policyDenials: [],
    accessDenied: false,
    auditPolicy: false,
  };
}

export class ConversationRunner {
  private readonly aborts = new Map<string, AbortController>();
  private readonly cancelledExchanges = new Set<string>();
  private readonly pumping = new Set<string>();
  private readonly approvalDecisions = new Map<string, {
    exchangeId: string;
    resolve: (decision: "approved" | "rejected") => void;
    reject: (error: unknown) => void;
  }>();

  constructor(private readonly deps: ConversationRunnerDeps) {}

  notifyApprovalResolved(approvalId: string, decision: "approved" | "rejected"): void {
    const entry = this.approvalDecisions.get(approvalId);
    if (!entry) return;
    this.approvalDecisions.delete(approvalId);
    entry.resolve(decision);
  }

  cancelApprovalWaitersForExchange(exchangeId: string): void {
    for (const [approvalId, entry] of this.approvalDecisions.entries()) {
      if (entry.exchangeId !== exchangeId) continue;
      this.approvalDecisions.delete(approvalId);
      entry.reject(new Error("EXCHANGE_CANCELLED"));
    }
  }

  private waitForApprovalDecision(
    approvalId: string,
    exchangeId: string,
    signal: AbortSignal,
  ): Promise<"approved" | "rejected"> {
    return new Promise<"approved" | "rejected">((resolve, reject) => {
      this.approvalDecisions.set(approvalId, { exchangeId, resolve, reject });
      const onAbort = () => {
        this.approvalDecisions.delete(approvalId);
        reject(new Error("ABORTED"));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async pump(conversationId: string): Promise<void> {
    if (this.pumping.has(conversationId)) return;
    this.pumping.add(conversationId);
    try {
      await this.deps.coordinator.withConversationLock(conversationId, async () => {
        for (;;) {
          await this.deps.coordinator.promoteWorkflowQueue(conversationId);
          const store = this.deps.coordinator.getStore();
          const exchanges = await store.listExchanges(conversationId);
          const active = exchanges.find((e) => e.status === "running" || e.status === "waiting_for_approval");
          if (active) return;

          const next = exchanges
            .filter((e) => e.status === "queued" && e.source === "user")
            .sort((a, b) => a.sequence - b.sequence)[0];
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
    this.cancelApprovalWaitersForExchange(exchangeId);
    const controller = this.aborts.get(exchangeId);
    if (!controller) return false;
    this.cancelledExchanges.add(exchangeId);
    controller.abort();
    return true;
  }

  private runDbScoped<T>(tenantId: string, source: string, fn: () => Promise<T>): Promise<T> {
    const normalized = tenantId.trim();
    if (!normalized) return fn();
    const runner = this.deps.scopeRunner ?? asyncLocalOrganizationScopeRunner;
    return runner({ organizationId: normalized, principalKind: "service", source }, fn);
  }

  async executeUserExchange(exchange: StoredConversationExchange): Promise<void> {
    return asyncLocalOrganizationScopeRunner(
      { organizationId: exchange.tenantId, principalKind: "service", source: "conversation-exchange" },
      () => this.executeScopedExchange(exchange),
    );
  }

  private async executeScopedExchange(exchange: StoredConversationExchange): Promise<void> {
    const store = this.deps.coordinator.getStore();
    const conversation = await store.getConversation(exchange.conversationId);
    if (!conversation) return;

    let abort = new AbortController();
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

    let runForAudit: Run | undefined;
    try {
      const runEntry = this.deps.getRun(exchange.runId);
      if (!runEntry) {
        await this.failExchange(started, "ACCESS_REVOKED", "Run not found", [
          { code: "ACCESS_REVOKED", category: "access", message: "Run not found", timestamp: nowIso() },
        ]);
        return;
      }
      runForAudit = runEntry.run;

      const senderUserId = exchange.senderUserId?.trim();
      if (!senderUserId) {
        await this.failExchange(started, "ACCESS_REVOKED", "Missing sender", [
          { code: "ACCESS_REVOKED", category: "access", message: "Missing sender", timestamp: nowIso() },
        ]);
        return;
      }

      const accessDenial = await this.deps.policy.evaluateWriteAccessForUser(
        senderUserId,
        exchange.tenantId,
        runEntry.run,
      );
      if (accessDenial) {
        await this.deps.policy.auditAccessDenied(
          { userId: senderUserId, tenantId: exchange.tenantId },
          runEntry.run,
          accessDenial,
          {
            runId: exchange.runId,
            conversationId: conversation.id,
            exchangeId: exchange.id,
          },
        );
        await this.failExchange(started, "ACCESS_REVOKED", "Access revoked", [
          { code: "ACCESS_REVOKED", category: "access", message: accessDenial, timestamp: nowIso() },
        ]);
        return;
      }

      const agent = await this.runDbScoped(
        exchange.tenantId,
        "conversation.load_agent",
        () => this.deps.getAgent(conversation.agentId, exchange.runId),
      );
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

      if (
        conversation.continuationKind === "provider_session"
        && conversation.origin === "workflow"
        && !conversation.latestSessionId
      ) {
        await this.failExchange(started, "SESSION_UNAVAILABLE", "No provider session exists for this conversation", [
          {
            code: "NO_SESSION_CREATED",
            category: "access",
            message: "No provider session exists for this conversation",
            timestamp: nowIso(),
          },
        ]);
        return;
      }

      let tools = this.deps.getTools
        ? await this.runDbScoped(
            exchange.tenantId,
            "conversation.load_tools",
            () => this.deps.getTools!(agent, runEntry),
          )
        : [];
      if (!tools.length && runEntry?.toolsSnapshot?.length) {
        tools = resolveAgentToolsForRuntime(agent, runEntry.toolsSnapshot);
      }
      const toolActivity: ExchangeToolActivity[] = [];
      const policyDenials: ExchangePolicyDenial[] = [];
      let replyText = "";
      let agentPayload: unknown;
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

      let executionInput = exchange.message;
      if (
        conversation.origin === "fresh_with_run_context"
        && agent.backend.type === "cli"
        && !conversation.latestSessionId
      ) {
        const priorExchanges = await store.listExchanges(conversation.id);
        const seedExchange = priorExchanges.find((item) => item.source === "workflow" && item.status === "completed");
        const priorUserCount = priorExchanges.filter((item) => item.source === "user" && item.id !== exchange.id).length;
        if (seedExchange && priorUserCount === 0) {
          executionInput = `${seedExchange.message}\n\n---\n\nUser message:\n${exchange.message}`;
        }
      }

      const grantedToolIds = new Set<string>();
      for (;;) {
        let pauseInfo: ApprovalPauseInfo | undefined;
        replyText = "";
        agentPayload = undefined;

        for await (const event of this.deps.runtime.execute({
          agent,
          input: executionInput,
          runId: exchange.runId,
          nodeId: conversation.nodeId,
          signal: abort.signal,
          memoryAccess: runEntry?.memoryAccess,
          toolRuntime: createApprovalGrantedToolRuntime(this.deps.toolRuntime, grantedToolIds),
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
          const forwarded = await this.forwardExecutionEvent(conversation, started, event, toolActivity, (chunk, payload) => {
            replyText = chunk;
            agentPayload = payload;
          });
          if (forwarded.pause) {
            pauseInfo = forwarded.pause;
            abort.abort();
            break;
          }
        }

        if (abort.signal.aborted && !pauseInfo) {
          await this.cancelRunning(started);
          return;
        }

        if (!pauseInfo) break;

        if (this.cancelledExchanges.has(exchange.id)) return;
        abort = new AbortController();
        this.aborts.set(exchange.id, abort);

        const approval = await store.addApproval({
          tenantId: exchange.tenantId,
          runId: exchange.runId,
          conversationId: conversation.id,
          exchangeId: exchange.id,
          message: pauseInfo.message,
          toolId: pauseInfo.toolId,
          context: {
            toolCallId: pauseInfo.toolCallId,
            category: "approval",
          },
        });

        // Register before publishing the approval so a fast decision cannot be lost.
        const approvalDecision = this.waitForApprovalDecision(approval.id, exchange.id, abort.signal);
        // Cancellation can arrive before the approval is visible to the caller.
        void approvalDecision.catch(() => undefined);

        await store.updateExchange(exchange.id, { status: "waiting_for_approval" });
        const approvalView = toApprovalView(approval);
        const waitingExchange = (await store.getExchange(exchange.id)) ?? started;
        await this.deps.coordinator.emit({
          tenantId: exchange.tenantId,
          conversationId: conversation.id,
          exchangeId: exchange.id,
          type: "exchange.approval_requested",
          payload: {
            approval: approvalView,
            exchange: toExchangeView(waitingExchange, [approvalView]),
          },
        });
        await this.deps.policy.audit({
          organizationId: exchange.tenantId,
          actorUserId: exchange.senderUserId,
          action: "conversation.approval_requested",
          details: {
            runId: exchange.runId,
            conversationId: conversation.id,
            exchangeId: exchange.id,
            approvalId: approval.id,
            toolId: pauseInfo.toolId,
          },
        });

        let decision: "approved" | "rejected";
        try {
          decision = await approvalDecision;
        } catch {
          if (!this.cancelledExchanges.has(exchange.id)) await this.cancelRunning(started);
          return;
        }

        if (decision === "rejected") {
          return;
        }

        if (pauseInfo.toolId) grantedToolIds.add(pauseInfo.toolId);
        if (pauseInfo.toolCallId) grantedToolIds.add(pauseInfo.toolCallId);

        await store.updateExchange(exchange.id, { status: "running" });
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

      const output = buildExchangeOutput(replyText, agentPayload);
      await store.updateExchange(exchange.id, {
        status: "completed",
        reply: String(redact(replyText)),
        output,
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
      const classified = classifyExchangeExecutionError(error);
      const auditRun = runForAudit ?? this.deps.getRun(exchange.runId)?.run;
      const auditPrincipal = exchange.senderUserId
        ? { userId: exchange.senderUserId, tenantId: exchange.tenantId }
        : undefined;
      const auditContext = {
        runId: exchange.runId,
        conversationId: conversation.id,
        exchangeId: exchange.id,
      };
      if (auditRun && classified.auditPolicy) {
        await this.deps.policy.auditPolicyDenied(
          auditPrincipal,
          auditRun,
          classified.errorCode,
          auditContext,
          { message: classified.message },
        );
      } else if (auditRun && classified.accessDenied) {
        await this.deps.policy.auditAccessDenied(
          auditPrincipal,
          auditRun,
          classified.errorCode,
          auditContext,
        );
      }

      if (classified.policyDenials.length > 0) {
        await this.failExchange(started, classified.errorCode, classified.message, classified.policyDenials);
        await this.deps.coordinator.emit({
          tenantId: exchange.tenantId,
          conversationId: exchange.conversationId,
          exchangeId: exchange.id,
          type: "exchange.policy_denied",
          payload: { denial: classified.policyDenials[classified.policyDenials.length - 1] },
        });
        return;
      }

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
      this.cancelledExchanges.delete(exchange.id);
      const latest = await store.getExchange(exchange.id);
      if (latest?.status !== "waiting_for_approval") {
        await store.releaseLease(conversation.id, this.deps.coordinator.getOwnerId());
      }
    }
  }

  async startFreshConversation(input: StartFreshInput): Promise<{
    conversation: StoredAgentConversation;
    initialExchange?: StoredConversationExchange;
  }> {
    if (input.confirmed !== true) {
      throw Object.assign(new Error("CONFIRMATION_REQUIRED"), { code: "CONFIRMATION_REQUIRED", status: 400 });
    }
    const agent = await this.runDbScoped(
      input.tenantId,
      "conversation.fresh_load_agent",
      () => this.deps.getAgent(input.agentId, input.run.id),
    );
    if (!agent) {
      throw Object.assign(new Error("AGENT_DELETED"), { code: "AGENT_DELETED", status: 409 });
    }

    const store = this.deps.coordinator.getStore();
    if (input.sourceConversationId && !input.sourceConversationId.startsWith("legacy:")) {
      const existingFresh = (await store.listByRun(input.run.id, input.tenantId)).find((conversation) =>
        conversation.origin === "fresh_with_run_context"
        && conversation.agentId === agent.id
        && conversation.sourceConversationId === input.sourceConversationId,
      );
      if (existingFresh) {
        let initialExchange: StoredConversationExchange | undefined;
        if (input.initialMessage?.trim() && input.submissionId) {
          const queued = await this.deps.coordinator.queueUserMessage({
            tenantId: input.tenantId,
            conversationId: existingFresh.id,
            runId: input.run.id,
            message: input.initialMessage,
            submissionId: input.submissionId,
            senderUserId: input.actorUserId,
          });
          initialExchange = queued.exchange;
          void this.pump(existingFresh.id);
        }
        return { conversation: existingFresh, initialExchange };
      }
    }

    const bounds = getConversationRuntimeConfig();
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
      retentionExpiresAt: new Date(Date.now() + bounds.retentionDays * 86_400_000).toISOString(),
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
    const max = getConversationRuntimeConfig().contextSeedMaxBytes;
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
    onReply: (text: string, payload: unknown) => void,
  ): Promise<ForwardEventResult> {
    if (event.type === "log") {
      const payload = event.payload as { channel?: string; thoughts?: string } | undefined;
      if (payload?.channel === "thinking" && payload.thoughts) {
        const thoughts = String(redact(payload.thoughts)).slice(0, 4000);
        await this.deps.coordinator.emit({
          tenantId: conversation.tenantId,
          conversationId: conversation.id,
          exchangeId: exchange.id,
          type: "exchange.thinking",
          payload: { thoughts, text: thoughts },
        });
      }
      return {};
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
        payload: { tool: activity, toolActivity: activity },
      });
      return {};
    }
    if (event.type === "tool.completed" || event.type === "tool.failed") {
      const p = event.payload as Record<string, unknown> | undefined;
      const existing = toolActivity.find((t) => t.toolCallId === p?.toolCallId) ?? toolActivity[toolActivity.length - 1];
      if (existing) {
        existing.status = event.type === "tool.completed" ? "completed" : "failed";
        existing.completedAt = nowIso();
        existing.summary = asText(redact(p?.output ?? p?.error ?? "")).slice(0, 500);
      }
      if (event.type === "tool.failed" && isApprovalRequiredToolFailure(p)) {
        return {
          pause: {
            toolId: typeof p?.toolId === "string" ? p.toolId : undefined,
            toolCallId: typeof p?.toolCallId === "string" ? p.toolCallId : undefined,
            message: asText(p?.error),
          },
        };
      }
      const activity = existing ?? {
        toolCallId: typeof p?.toolCallId === "string" ? p.toolCallId : uid("tool"),
        toolId: typeof p?.toolId === "string" ? p.toolId : undefined,
        name: typeof p?.name === "string" ? p.name : "tool",
        status: event.type === "tool.completed" ? "completed" : "failed",
        startedAt: nowIso(),
        completedAt: nowIso(),
      } satisfies ExchangeToolActivity;
      await this.deps.coordinator.emit({
        tenantId: conversation.tenantId,
        conversationId: conversation.id,
        exchangeId: exchange.id,
        type: event.type === "tool.completed" ? "exchange.tool_completed" : "exchange.tool_failed",
        payload: { tool: activity, toolActivity: activity },
      });
      return {};
    }
    if (event.type === "agent.completed" || event.type === "agent.output") {
      const payload = event.payload as { content?: unknown } | undefined;
      const resolvedPayload = payload?.content !== undefined ? payload : event.payload;
      onReply(asText(payload?.content ?? event.payload), resolvedPayload);
    }
    return {};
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
