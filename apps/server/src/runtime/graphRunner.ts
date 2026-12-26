import type { EpisodeService, EpisodeExtractionInput, EpisodeExtractionResult } from "../../../../src/memory/application";
import { runEpisodeNamespace } from "../../../../src/memory/application/access";
import { log } from "../logging";
import type { AgentRecord, ConditionNodeConfig, ParallelJoinNodeConfig, WorkflowDefinition } from "@multi-agent/types";
import { createResultEnvelope, extractDeliveryOutcome, nowIso, uid, type NodeResultEnvelope } from "@multi-agent/types";
import { LangGraphEventAdapter } from "../adapters/langGraphEventAdapter";
import type { RunStoreContract } from "./store/contracts";
import type { ApprovalManager, PausedContext } from "./approvalManager";
import type { BaseCheckpointSaver } from "@langchain/langgraph";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface CompiledResult {
  graph: any;
  agentByNode: Map<string, unknown>;
  issues: unknown[];
}

/**
 * Handles graph event streaming: reads LangGraph events, dispatches
 * approval interrupts, and finalizes run output or pause state.
 */
export class GraphRunner {
  constructor(
    private readonly store: RunStoreContract,
    private readonly pausedContext: Map<string, PausedContext>,
    private readonly checkpointers: Map<string, BaseCheckpointSaver>,
    private readonly episodeService?: EpisodeService,
    private readonly onEpisodicMemoryPersisted?: (runId: string, input: EpisodeExtractionInput, access: import("../../../../src/memory/contracts").MemoryAccessContext, result: EpisodeExtractionResult) => void,
    private readonly onEpisodicMemoryReady?: (runId: string, input: EpisodeExtractionInput, access: import("../../../../src/memory/contracts").MemoryAccessContext) => Promise<boolean>,
  ) {}

  /**
   * Stream a compiled graph to completion (or pause), processing events
   * and detecting approval interrupts along the way.
   */
  async runGraph(
    runId: string,
    compiled: CompiledResult,
    input: unknown,
    workflow: WorkflowDefinition,
    agents: AgentRecord[],
    approvalManager: ApprovalManager,
    memoryAccess?: import("../../../../src/memory/contracts").MemoryAccessContext,
    tools?: import("@multi-agent/types").ToolRecord[],
    stepBudget?: { count: number },
    signal?: AbortSignal,
    branchControllers?: Map<string, AbortController>,
    recursionLimit?: number,
    skills?: import("@multi-agent/types").SkillRecord[],
  ) {
    const adapter = new LangGraphEventAdapter();
    const packageCount = workflow.nodes.find((node) => node.type === "condition" &&
      (node.config as ConditionNodeConfig).workPackages)?.config as ConditionNodeConfig | undefined;
    // Repeating the lifecycle consumes supersteps for each package. The
    // compiler's run-wide step budget and the individual route guards still apply.
    const runRecursionLimit = Math.min(10_000, (recursionLimit ?? 100) * (packageCount?.workPackages?.length ?? 1));
    const stream = await compiled.graph.streamEvents(input as never, { version: "v3", streamMode: ["tasks", "updates", "values", "messages"], signal, recursionLimit: runRecursionLimit, configurable: { thread_id: runId } } as never);
    let output: Record<string, unknown> | undefined;
    let nodeOutcomes: Record<string, NodeResultEnvelope> | undefined;
    let streamHandoffs: Record<string, unknown> | undefined;
    let streamWorkingMemory: Record<string, unknown> | undefined;
    let pendingHuman: PausedContext["pendingHuman"];
    let finishReview: ((ready: boolean) => void) | undefined;
    let checkpointReady = false;
    let state: unknown;
    try {
      for await (const raw of stream as AsyncIterable<unknown>) {
        const rawRecord = raw as { method?: string; params?: { data?: unknown; node?: string } };
        if (rawRecord.method === "updates" && rawRecord.params?.node === "__interrupt__") {
          const values = (rawRecord.params.data as { values?: { id: string; value: unknown }[] } | undefined)?.values ?? [];
          for (const item of values) {
            const payload = item.value as {
              nodeId?: string;
              context?: {
                kind?: string;
                envelope?: NodeResultEnvelope;
                sessionState?: import("@multi-agent/types").AgentSessionState;
                shortTermHistories?: import("../../../../src/agents/runtime/shortTermMemory").ShortTermHistories;
                isSubgraph?: boolean;
                interruptDepth?: number;
              };
            };
            if (payload.nodeId && !finishReview && workflow.nodes.some(node => node.type === "parallel_join" &&
                (node.config as ParallelJoinNodeConfig).reviewSelection?.approvalId === payload.nodeId)) {
              finishReview = approvalManager.beginParallelReview(runId);
            }
            approvalManager.handleApprovalRequested(runId, item);
            if (payload.context?.kind === "agent_needs_human" && payload.nodeId && payload.context.envelope) {
              pendingHuman = {
                nodeId: payload.nodeId,
                envelope: payload.context.envelope,
                ...(payload.context.sessionState ? { sessionState: payload.context.sessionState } : {}),
                ...(payload.context.shortTermHistories ? { shortTermHistories: payload.context.shortTermHistories } : {}),
                ...(payload.context.isSubgraph ? { isSubgraph: true } : {}),
                ...(typeof payload.context.interruptDepth === "number" ? { interruptDepth: payload.context.interruptDepth } : {}),
              };
            }
          }
          continue;
        }
        if (rawRecord.method === "values" && rawRecord.params?.data && typeof rawRecord.params.data === "object") {
          const values = rawRecord.params.data as { output?: Record<string, unknown>; nodeOutcomes?: Record<string, NodeResultEnvelope> };
          if (values.output) output = values.output;
          if (values.nodeOutcomes) nodeOutcomes = values.nodeOutcomes;
          for (const event of adapter.adapt(raw, runId, workflow, agents)) {
            if (event.type === "agent.completed" && event.payload) {
              const payload = event.payload as Record<string, unknown>;
              if (payload.handoffs && typeof payload.handoffs === "object") {
                if (!streamHandoffs) streamHandoffs = {};
                Object.assign(streamHandoffs, payload.handoffs);
              }
            }
          }
        }
        for (const event of adapter.adapt(raw, runId, workflow, agents)) {
          if (!event.type.startsWith("agent.")) this.store.append(runId, event);
        }
      }
      this.store.signal(runId)?.throwIfAborted();
      state = await compiled.graph.getState({ configurable: { thread_id: runId } } as never);
      const stateSnapshot = state as { next?: string[]; tasks?: Array<{ interrupts?: unknown[] }> };
      const hasPendingInterrupt = Boolean(
        stateSnapshot.tasks?.some((task) => Array.isArray(task.interrupts) && task.interrupts.length > 0),
      );
      if ((stateSnapshot.next?.length ?? 0) > 0 || hasPendingInterrupt) {
        const context = { workflow, agents, tools, skills, memoryAccess, stepBudget, ...(pendingHuman ? { pendingHuman } : {}) };
        this.pausedContext.set(runId, context);
        this.store.setPausedContext?.(runId, context);
        checkpointReady = true;
        return;
      }
    } finally {
      finishReview?.(checkpointReady);
    }
    if (this.store.listApprovals(runId).some(approval => approval.status === "requested")) {
      throw new Error("Workflow ended with an unresolved approval and no resumable checkpoint.");
    }
    this.pausedContext.delete(runId);
    this.checkpointers.delete(runId);
    this.store.setPausedContext?.(runId, null);
    // The output node's structured result is the run's deterministic result;
    // fall back to a synthesized success envelope carrying the raw output.
    const outputNodeId = workflow.nodes.find((node) => node.type === "output")?.id;
    const outputOutcome = outputNodeId ? nodeOutcomes?.[outputNodeId] : undefined;
    const deliveryOutcome = outputOutcome?.delivery ?? extractDeliveryOutcome(output);
    const result = outputOutcome?.status === "success"
      ? (deliveryOutcome && !outputOutcome.delivery ? { ...outputOutcome, delivery: deliveryOutcome } : outputOutcome)
      : createResultEnvelope("success", {
          value: output,
          ...(deliveryOutcome ? { delivery: deliveryOutcome } : {}),
          ...(outputOutcome?.evidence ? { evidence: outputOutcome.evidence } : {}),
        });
    this.store.update(runId, {
      status: "completed",
      completedAt: nowIso(),
      output,
      result,
    });
    this.store.append(runId, {
      id: uid("event"), runId, type: "run.completed", timestamp: nowIso(), sequence: 0,
      payload: {
        output,
        resultStatus: result.status,
        ...(deliveryOutcome ? { deliveryOutcome } : {}),
      },
    });

    // Episodic memory extraction on successful completion
    const entry = this.store.get(runId);
    const effectiveAccess = memoryAccess ?? entry?.memoryAccess;
    const namespace = runEpisodeNamespace(effectiveAccess);
    if (this.episodeService && effectiveAccess && namespace) {
      this.store.markEpisodicMemoryPending?.(runId);
      try {
        const stateValues = (state as any)?.values;
        let handoffs = stateValues?.handoffs ?? streamHandoffs;
        let workingMemory = stateValues?.workingMemory ?? streamWorkingMemory;

        if ((!handoffs || Object.keys(handoffs).length === 0) && output && typeof output === "object" && (output as any).handoffs) {
          handoffs = (output as any).handoffs;
        }

        const primaryAgentId = agents[0]?.id ?? "unknown";

        // Check handoffs
        let hasHandoffDecisionsOrWarnings = false;
        if (handoffs) {
          const hList = Object.values(handoffs) as Array<Record<string, unknown>>;
          hasHandoffDecisionsOrWarnings = hList.some(h => (Array.isArray(h.warnings) && h.warnings.length > 0) || (Array.isArray(h.decisions) && h.decisions.length > 0));
        }

        // If no handoff warnings/decisions, check node outcomes for agent completed payload handoffs
        if (!hasHandoffDecisionsOrWarnings && nodeOutcomes) {
          const synthesizedHandoffs: Record<string, unknown> = {};
          for (const [nodeId, outcome] of Object.entries(nodeOutcomes)) {
            const agentNode = workflow.nodes.find(n => n.id === nodeId && n.type === "agent");
            if (agentNode && outcome.status === "success" && outcome.value) {
              const val = outcome.value as Record<string, unknown>;
              synthesizedHandoffs[nodeId] = {
                id: `synthetic-handoff-${nodeId}`,
                version: 1,
                sourceNodeId: nodeId,
                sourceAgentId: (agentNode.config as any)?.agentId ?? primaryAgentId,
                status: "success",
                summary: typeof val.content === "string" ? val.content : JSON.stringify(val),
                findings: [],
                decisions: [{ decision: "Executed agent task" }],
                assumptions: [],
                remainingWork: [],
                warnings: [],
              };
            }
          }
          if (Object.keys(synthesizedHandoffs).length > 0) {
            handoffs = synthesizedHandoffs;
          }
        }
        const extractionInput: EpisodeExtractionInput = {
          runId,
          workflowId: workflow.id,
          nodeId: outputNodeId ?? "output",
          agentId: primaryAgentId,
          task: entry?.run.input ?? input,
          output,
          succeeded: true,
          handoffs,
          workingMemory,
          startedAt: entry?.run.startedAt,
          completedAt: entry?.run.completedAt,
          approvals: entry?.approvals?.map(a => ({ decision: a.status })),
          namespace,
        };

        // PostgreSQL deployments persist work intent before executing it.  The
        // run remains successful if the supplementary enqueue cannot be done.
        if (this.onEpisodicMemoryReady && await this.onEpisodicMemoryReady(runId, extractionInput, effectiveAccess)) return;

        const epResult = await this.episodeService.processRun(extractionInput, effectiveAccess);
        this.store.setEpisodicMemoryStatus?.(runId, epResult.reason === "persistence_failed" || epResult.reason === "extraction_failed" ? "failed" : "processed");
        log.info("memory.episodic.extracted", { runId, created: epResult.created, reason: epResult.reason, memoryId: epResult.memoryId });
        if (epResult.reason !== "persistence_failed" && epResult.reason !== "extraction_failed") this.onEpisodicMemoryPersisted?.(runId, extractionInput, effectiveAccess, epResult);
      } catch (err) {
        this.store.setEpisodicMemoryStatus?.(runId, "failed");
        log.warn("memory.episodic.extraction_failed", { runId, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
}
