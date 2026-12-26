import { createHash } from "node:crypto";
import { Command, type BaseCheckpointSaver } from "@langchain/langgraph";
import { createResultEnvelope, nowIso, uid, type ApprovalDecisionRequest, type ApprovalRequest, type AgentRecord, type WorkflowDefinition } from "@multi-agent/types";
import type { RunStoreContract, RunEntry } from "./store/contracts";
import type { RuntimeGuardrails } from "./guardrails";
import { compileWorkflow, type CompileOptions, type AgentExecutionEvent } from "../compiler/workflowCompiler";
import type { RuntimeState } from "../compiler/workflowCompiler";
import type { StudioPrincipal, StudioStore } from "../../../../src/studio/contracts";
import type { ConversationCoordinator } from "./conversation/conversationCoordinator";

export interface ApprovalManagerDependencies {
  store: RunStoreContract;
  workflowMemory?: CompileOptions["workflowMemory"];
  checkpointers: Map<string, BaseCheckpointSaver>;
  pausedContext: Map<string, PausedContext>;
  branchControllers: Map<string, Map<string, AbortController>>;
  agentRuntime: Pick<import("../../../../src/agents/runtime").AgentRuntime, "execute">;
  toolRuntime?: Pick<import("../../../../src/tools").ToolRuntime, "execute">;
  guardrails: RuntimeGuardrails;
  credentialPrincipalForRun: (runId: string) => import("../../../../src/agents/runtime").TrustedCredentialPrincipal | undefined;
  appendAgentEvent: (runId: string, event: AgentExecutionEvent) => void;
  runGraph: (
    runId: string,
    compiled: ReturnType<typeof compileWorkflow>,
    input: unknown,
    workflow: WorkflowDefinition,
    agents: AgentRecord[],
    memoryAccess?: import("../../../../src/memory/contracts").MemoryAccessContext,
    tools?: import("@multi-agent/types").ToolRecord[],
    stepBudget?: { count: number },
    skills?: import("@multi-agent/types").SkillRecord[],
  ) => Promise<void>;
  signal: (runId: string) => AbortSignal | undefined;
  fail: (runId: string, error: unknown) => void;
  /** D-5 checkpoint: revalidate the run initiator before resuming after approval. */
  assertRunAccess?: (runId: string) => Promise<void>;
  /** Optional Studio store for nested subgraph resume after approval. */
  studioStore?: StudioStore;
  /** Resolve Studio principal for nested subgraph access on resume. */
  studioPrincipalForRun?: (runId: string) => StudioPrincipal | undefined;
  conversationCoordinator?: ConversationCoordinator;
}

export interface PausedContext {
  workflow: WorkflowDefinition;
  agents: AgentRecord[];
  tools?: import("@multi-agent/types").ToolRecord[];
  skills?: import("@multi-agent/types").SkillRecord[];
  memoryAccess?: import("../../../../src/memory/contracts").MemoryAccessContext;
  stepBudget?: { count: number };
  pendingHuman?: {
    nodeId: string;
    envelope: import("@multi-agent/types").NodeResultEnvelope;
    sessionState?: import("@multi-agent/types").AgentSessionState;
    shortTermHistories?: import("../../../../src/agents/runtime/shortTermMemory").ShortTermHistories;
    isSubgraph?: boolean;
    interruptDepth?: number;
  };
}

/**
 * Manages human approval lifecycle: recording requests, resolving decisions,
 * resuming paused workflows, and rearming timeout timers.
 */
export class ApprovalManager {
  private readonly reviewCheckpoints = new Map<string, Promise<boolean>>();
  constructor(private readonly deps: ApprovalManagerDependencies) {}

  /** Show the review immediately, but never resume an unfinished parallel superstep. */
  beginParallelReview(runId: string): (ready: boolean) => void {
    let finish!: (ready: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    this.reviewCheckpoints.set(runId, pending);
    return ready => {
      if (this.reviewCheckpoints.get(runId) === pending) this.reviewCheckpoints.delete(runId);
      finish(ready);
    };
  }

  /** Record an interrupt item as a pending approval request. */
  handleApprovalRequested(runId: string, item: { id: string; value: unknown }) {
    const value = item.value as {
      nodeId: string;
      message: string;
      approvalType: "manual" | "timeout" | "required";
      timeoutSeconds: number;
      onTimeout?: string;
      context?: unknown;
      requiredRoles?: unknown;
      allowedDecisions?: unknown;
    };
    const stamp = nowIso();
    const interruptDepth =
      value.context && typeof value.context === "object" && typeof (value.context as { interruptDepth?: unknown }).interruptDepth === "number"
        ? (value.context as { interruptDepth: number }).interruptDepth
        : 0;
    let approvalId = interruptDepth > 0 ? `${item.id}:d${interruptDepth}` : item.id;
    if (this.deps.store.getApproval(runId, approvalId)) {
      approvalId = `${item.id}:${uid("apr")}`;
    }
    const request: ApprovalRequest = {
      id: approvalId,
      runId,
      nodeId: value.nodeId,
      status: "requested",
      message: value.message,
      requestedAt: stamp,
      context: value.context && typeof value.context === "object" ? value.context as Record<string, unknown> : undefined,
      metadata: {
        ...(Array.isArray(value.requiredRoles) ? { requiredRoles: value.requiredRoles } : {}),
        ...(Array.isArray(value.allowedDecisions) ? { allowedDecisions: value.allowedDecisions } : {}),
        ...(value.onTimeout ? { onTimeout: value.onTimeout } : {}),
        timeoutSeconds: value.timeoutSeconds,
        approvalType: value.approvalType,
      },
    };
    this.deps.store.addApproval(runId, request, value.timeoutSeconds);
    // Structured needs-human result survives the pause in persisted run state.
    const agentNeedsHuman = value.context && typeof value.context === "object"
      && (value.context as { kind?: string }).kind === "agent_needs_human"
      ? (value.context as { envelope?: import("@multi-agent/types").NodeResultEnvelope }).envelope
      : undefined;
    this.deps.store.update(runId, {
      status: "waiting_for_human",
      currentNodeId: value.nodeId,
      result: agentNeedsHuman ?? createResultEnvelope("needs_human", {
        needsHuman: { reason: String(value.message ?? "Human approval required").slice(0, 500) },
        error: { code: "AWAITING_APPROVAL", message: "Run is waiting for human approval.", retryable: false },
      }),
    });
    this.deps.store.append(runId, { id: uid("event"), runId, type: "run.paused", nodeId: value.nodeId, timestamp: stamp, sequence: 0, payload: { approvalId } });
    this.deps.store.append(runId, { id: uid("event"), runId, type: "human_approval.requested", nodeId: value.nodeId, timestamp: stamp, sequence: 0, payload: { approvalId, message: value.message, approvalType: value.approvalType, timeoutSeconds: value.timeoutSeconds } });
    if ((value.approvalType === "timeout" || value.approvalType === "required") && value.timeoutSeconds > 0) {
      const timer = setTimeout(() => {
        try {
          if (value.approvalType === "timeout") {
            this.resolveApproval(runId, approvalId, { decision: "approved" });
          } else if (value.approvalType === "required" || (value as { onTimeout?: string }).onTimeout === "fail_closed") {
            this.resolveApproval(runId, approvalId, { decision: "rejected", response: "Approval request timed out (fail-closed)" });
          }
        } catch { /* already resolved by a human in the meantime */ }
      }, value.timeoutSeconds * 1000);
      this.deps.store.setApprovalTimer(runId, approvalId, timer);
    }
  }

  /** Resolve a pending approval and resume the workflow graph. */
  resolveApproval(runId: string, approvalId: string, decision: ApprovalDecisionRequest) {
    const approval = this.deps.store.getApproval(runId, approvalId);
    if (!approval) throw new Error("Approval not found");

    const answerFingerprint = decision.clarificationAnswers?.length
      ? createHash("sha256")
          .update(JSON.stringify(
            [...decision.clarificationAnswers]
              .map((a) => ({ questionId: String(a.questionId).trim(), value: String(a.value).trim() }))
              .sort((a, b) => a.questionId.localeCompare(b.questionId)),
          ))
          .digest("hex")
      : undefined;

    // Idempotent clarification replay: same fingerprint already accepted.
    if (approval.status !== "requested") {
      const prior = (approval.metadata as { answerFingerprint?: string } | undefined)?.answerFingerprint;
      if (answerFingerprint && prior && prior === answerFingerprint) {
        return { idempotentReplay: true as const };
      }
      throw new Error("Approval has already been resolved.");
    }

    const status = this.deps.store.get(runId)?.run.status;
    if (status === "completed" || status === "failed" || status === "cancelled") {
      throw new Error("Cannot resolve an approval on a finished run.");
    }
    if (decision.decision === "needs_clarification") {
      const stamp = nowIso();
      const responseSummary = decision.response ?? "Needs clarification before any code modification.";
      this.deps.store.updateApproval(runId, approvalId, {
        status: "requested",
        response: responseSummary,
        metadata: { ...(approval.metadata ?? {}), decision: "needs_clarification", clarificationRequestedAt: stamp },
      });
      this.deps.store.append(runId, { id: uid("event"), runId, type: "human_approval.needs_clarification", nodeId: approval.nodeId, timestamp: stamp, sequence: 0, payload: { approvalId, decision: "needs_clarification", response: responseSummary } });
      this.deps.store.update(runId, { status: "waiting_for_human" });
      return { idempotentReplay: false as const };
    }

    this.deps.store.clearApprovalTimer(runId, approvalId);
    const stamp = nowIso();
    const metadata: Record<string, unknown> = { ...(approval.metadata ?? {}) };
    if (decision.clarificationAnswers?.length) {
      metadata.clarificationAnswers = decision.clarificationAnswers.map((a) => ({
        questionId: a.questionId,
        value: a.value,
        answeredAt: stamp,
      }));
      if (answerFingerprint) metadata.answerFingerprint = answerFingerprint;
    }
    const responseSummary = decision.response
      ?? (decision.clarificationAnswers?.length
        ? `Clarification answers submitted (${decision.clarificationAnswers.length})`
        : undefined);
    this.deps.store.updateApproval(runId, approvalId, {
      status: decision.decision,
      resolvedAt: stamp,
      response: responseSummary,
      metadata,
    });
    const decisionEvent = decision.decision === "approved" ? "human_approval.approved" : "human_approval.rejected";
    this.deps.store.append(runId, { id: uid("event"), runId, type: decisionEvent, nodeId: approval.nodeId, timestamp: stamp, sequence: 0, payload: { approvalId, decision: decision.decision, response: responseSummary, hasClarificationAnswers: Boolean(decision.clarificationAnswers?.length) } });
    this.deps.store.append(runId, { id: uid("event"), runId, type: "human_approval.resolved", nodeId: approval.nodeId, timestamp: stamp, sequence: 0, payload: { approvalId, decision: decision.decision, response: responseSummary } });
    this.deps.store.append(runId, { id: uid("event"), runId, type: "run.resumed", nodeId: approval.nodeId, timestamp: stamp, sequence: 0, payload: { approvalId } });
    this.deps.store.update(runId, { status: "running", result: undefined });
    void this.continueAfterApproval(runId, decision);
    return { idempotentReplay: false as const };
  }

  /** Re-arm timeout approvals after process restart when remaining time can be computed. */
  rearmApprovalTimers(runId: string) {
    for (const approval of this.deps.store.listApprovals(runId)) {
      if (approval.status !== "requested") continue;
      const timeoutSeconds = Number((approval.metadata as { timeoutSeconds?: number })?.timeoutSeconds
        ?? this.deps.store.get(runId)?.events.find((event) => event.type === "human_approval.requested" && (event.payload as { approvalId?: string }).approvalId === approval.id)?.payload?.timeoutSeconds);
      if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) continue;
      const elapsedMs = Date.now() - Date.parse(approval.requestedAt);
      const remaining = Math.max(0, timeoutSeconds * 1000 - elapsedMs);
      const timer = setTimeout(() => {
        try { this.resolveApproval(runId, approval.id, { decision: "approved" }); } catch { /* already resolved */ }
      }, remaining);
      this.deps.store.setApprovalTimer(runId, approval.id, timer);
    }
  }

  /** Re-compile and resume the workflow after an approval is resolved. */
  private async continueAfterApproval(runId: string, decision: ApprovalDecisionRequest) {
    const pending = this.reviewCheckpoints.get(runId);
    if (pending && (!await pending || this.deps.signal(runId)?.aborted)) return;
    const context = this.deps.pausedContext.get(runId);
    const checkpointer = this.deps.checkpointers.get(runId);
    if (!context || !checkpointer) { this.deps.fail(runId, new Error("Run is not resumable.")); return; }
    // Resume checkpoint (D-5): a removed initiator stops here with
    // ORGANIZATION_ACCESS_REVOKED instead of continuing execution.
    if (this.deps.assertRunAccess) {
      try {
        await this.deps.assertRunAccess(runId);
      } catch (error) {
        this.deps.fail(runId, error);
        return;
      }
    }
    this.deps.pausedContext.delete(runId);
    try {
      const taskId = this.deps.store.get(runId)?.run.taskId;
      const compileOptionsBase = {
        workflowMemory: this.deps.workflowMemory,
        runId,
        runtime: this.deps.agentRuntime,
        toolRuntime: this.deps.toolRuntime,
        checkpointer,
        memoryAccess: context.memoryAccess,
        credentialPrincipal: this.deps.credentialPrincipalForRun(runId),
        signal: this.deps.signal(runId),
        workflowId: context.workflow.id,
        tools: context.tools,
        skills: context.skills,
        ...(this.deps.studioStore ? { studioStore: this.deps.studioStore } : {}),
        ...(taskId ? { taskId } : {}),
        stepBudget: context.stepBudget,
        pendingHuman: context.pendingHuman,
        guardrails: {
          maxWorkflowSteps: this.deps.guardrails.maxWorkflowSteps,
          maxConcurrentBranches: this.deps.guardrails.maxConcurrentBranches,
          maxNodeRetryAttempts: this.deps.guardrails.maxNodeRetryAttempts,
          maxNodeRetryBackoffMs: this.deps.guardrails.maxNodeRetryBackoffMs,
          maxNodes: this.deps.guardrails.maxNodes,
          maxEdges: this.deps.guardrails.maxEdges,
          maxBranches: this.deps.guardrails.maxBranches,
          supportedToolCategories: this.deps.guardrails.supportedToolCategories,
          allowToolSideEffects: this.deps.guardrails.allowToolSideEffects,
          knownWorkflowIds: this.deps.guardrails.knownWorkflowIds,
          resolveWorkflowDefinition: this.deps.guardrails.resolveWorkflowDefinition,
        },
        branchSignals: this.deps.branchControllers.get(runId),
        onAgentEvent: (event: AgentExecutionEvent) => { this.deps.appendAgentEvent(runId, event); },
        conversationCoordinator: this.deps.conversationCoordinator,
      } satisfies CompileOptions;
      const studioPrincipal = this.deps.studioPrincipalForRun?.(runId);
      const compiled = compileWorkflow(context.workflow, context.agents, {
        ...compileOptionsBase,
        ...(this.deps.studioStore && studioPrincipal
          ? {
              subgraphRunner: (await import("../compiler/subgraphRunner")).createStudioSubgraphRunner({
                studioStore: this.deps.studioStore,
                principal: studioPrincipal,
                agents: context.agents,
                tools: context.tools,
                skills: context.skills,
                baseOptions: compileOptionsBase,
              }),
            }
          : {}),
      });
      await this.deps.runGraph(runId, compiled, new Command({ resume: decision }), context.workflow, context.agents, context.memoryAccess, context.tools, context.stepBudget, context.skills);
    } catch (error) { this.deps.fail(runId, error); }
  }
}
