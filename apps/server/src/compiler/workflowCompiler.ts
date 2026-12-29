import { memoryOutput, type WorkflowMemoryStore } from "../runtime/workflowMemory";
import { boundJsonValue } from "../../../../src/runtime/boundedValue";
import { redact } from "../adapters/langGraphEventAdapter";
import { Annotation, END, START, StateGraph, MemorySaver, Overwrite, interrupt, type BaseCheckpointSaver } from "@langchain/langgraph";
import {
  nowIso,
  validateAgent,
  BRANCH_ROUTING_ERROR_CODE,
  ContractViolationError,
  createResultEnvelope,
  diagnosticsFromValidation,
  enforcePayloadBound,
  enforceSchema,
  extractDeliveryOutcome,
  migrateNodeContract,
  parseResultEnvelope,
  resolveBranchRoute,
  resolveEffectiveAgentStepConfig,
  resolveWorkflowArchetype,
  validateAgainstSchema,
  type AgentNodeConfig,
  type MemoryNodeConfig,
  type ParallelJoinNodeConfig,
  type AgentRecord,
  type AgentSessionState,
  type ApprovalNodeConfig,
  type BranchRouteReason,
  type ConsolidatedGapReport,
  type ToolNodeConfig,
  type ConditionNodeConfig,
  type HumanApprovalInterruptContext,
  type NodeContract,
  type NodeResultEnvelope,
  type NodeRetryPolicy,
  type ToolRecord,
  type WorkflowDefinition,
  type WorkflowNode,
  type WorkflowWorkPackage,
} from "@multi-agent/types";
import { AgentRuntime, AgentExecutionFailedError, type TrustedCredentialPrincipal } from "../../../../src/agents/runtime";
import type { MemoryAccessContext } from "../../../../src/memory/contracts";
import { mergeHistories, type ShortTermHistories } from "../../../../src/agents/runtime/shortTermMemory";
import { buildHandoff, type AgentHandoff } from "../../../../src/agents/runtime/handoff";
import {
  ALLOW_WORKFLOW_SCOPE,
  applyWorkingMemoryUpdates,
  mergeWorkingMemory,
  type WorkingMemoryEntries,
  type WorkingMemoryScopePolicy,
} from "../../../../src/agents/runtime/workingMemory";
import { validateWorkflow, type WorkflowValidationLimits } from "./validation";
import { ToolRuntime } from "../../../../src/tools";
import type { AgentToolRuntime } from "../../../../src/tools/toolRuntime";
import { AbortableSemaphore } from "../runtime/semaphore";
import { abortableDelay, abortError, coerceBranchCarrier, combineSignals, extractStructuredResultEnvelope, isGraphInterrupt, retryDelay, asToolInput } from "../runtime/execUtils";
import type { ConversationCoordinator } from "../runtime/conversation/conversationCoordinator";
import {
  executeWorkflowAgentWithCapture,
  type WorkflowConversationAttribution,
} from "../runtime/conversation/workflowConversationCapture";

export class UnsupportedPhase4NodeError extends Error {
  constructor(public readonly nodeId: string, node: WorkflowNode) {
    super(`Node "${nodeId}" type "${node.type}" is not supported in Phase 4`);
    this.name = "UnsupportedPhase4NodeError";
  }
}

export interface RuntimeState {
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  memory: Record<string, unknown>;
  sharedMemory?: Record<string, unknown>;
  shortTermHistories?: ShortTermHistories;
  handoffs?: Record<string, AgentHandoff>;
  /** Run-scoped structured knowledge; distinct from `memory` (workflow state). */
  workingMemory?: WorkingMemoryEntries;
  branch?: string;
  lastValue?: unknown;
  /** Structured result envelope produced by the most recently executed node. */
  lastOutcome?: NodeResultEnvelope;
  /** Structured result envelope per executed node, keyed by node id. */
  nodeOutcomes?: Record<string, NodeResultEnvelope>;
  nodeResults?: Record<string, unknown>;
  loopIterations?: Record<string, number>;
  reapprovedLoopRoutes?: Record<string, true>;
  /** Active CLI/API session continuation state keyed by effective sessionKey. */
  agentSessions?: Record<string, AgentSessionState>;
  /** Sticky once a human approval gate records `approved` for this run. */
  humanApproval?: "approved" | "needs_clarification" | null;
  approvedGateNodeId?: string;
  reviewRetry?: string | null;
  workPackageProgress?: WorkPackageProgress;
}

interface WorkPackageProgress {
  current: WorkflowWorkPackage;
  endIndex: number;
  completed: Array<{ id: string; result: unknown }>;
}

function workflowNodeDisplayName(node: WorkflowNode, _agent?: AgentRecord): string {
  return (node.config as { label?: string })?.label?.trim() || node.id;
}

function workflowAgentTurnNumber(state: RuntimeState, nodeId: string, retryAttempt: number): number {
  const iterations = state.loopIterations;
  if (iterations) {
    let loopTurn = 0;
    for (const [key, value] of Object.entries(iterations)) {
      if (typeof value !== "number" || value <= 0) continue;
      if (key === nodeId || key.endsWith(`->${nodeId}`) || key.startsWith(`${nodeId}->`)) {
        loopTurn = Math.max(loopTurn, value);
      }
    }
    if (loopTurn > 0) return loopTurn;
  }
  return retryAttempt;
}

const State = Annotation.Root({
  shortTermHistories: Annotation<ShortTermHistories>({ reducer: mergeHistories, default: () => ({}) }),
  input: Annotation<Record<string, unknown>>({ reducer: (_, next) => next, default: () => ({}) }),
  output: Annotation<Record<string, unknown>>({ reducer: (_, next) => next, default: () => ({}) }),
  sharedMemory: Annotation<Record<string, unknown>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  memory: Annotation<Record<string, unknown>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  branch: Annotation<string | undefined>({ reducer: (_, next) => next, default: () => undefined }),
  lastValue: Annotation<unknown>({ reducer: (_, next) => next, default: () => undefined }),
  lastOutcome: Annotation<NodeResultEnvelope | undefined>({ reducer: (_, next) => next, default: () => undefined }),
  nodeOutcomes: Annotation<Record<string, NodeResultEnvelope>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  nodeResults: Annotation<Record<string, unknown>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  handoffs: Annotation<Record<string, AgentHandoff>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  // Append/update keyed by stable entry id, so parallel branches merge instead of
  // overwriting each other.
  workingMemory: Annotation<WorkingMemoryEntries>({
    reducer: mergeWorkingMemory,
    default: () => ({}),
  }),
  loopIterations: Annotation<Record<string, number>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  reapprovedLoopRoutes: Annotation<Record<string, true>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  agentSessions: Annotation<Record<string, AgentSessionState>>({
    reducer: (current, next) => ({ ...current, ...next }),
    default: () => ({}),
  }),
  approvedGateNodeId: Annotation<string>(),
  reviewRetry: Annotation<string | null>(),
  workPackageProgress: Annotation<WorkPackageProgress>(),
  humanApproval: Annotation<"approved" | "needs_clarification" | null | undefined>({
    reducer: (current, next) => next ?? current,
    default: () => undefined,
  }),
});

export type CompiledWorkflow = ReturnType<StateGraph<typeof State["State"], typeof State["Node"]>["compile"]>;

export interface AgentExecutionEvent {
  type: string;
  timestamp: string;
  payload?: unknown;
  agentId?: string;
  nodeId?: string;
  runId?: string;
}

export interface CompileOptions {
  workflowMemory?: WorkflowMemoryStore;
  signal?: AbortSignal;
  runtime?: Pick<AgentRuntime, "execute">;
  memoryAccess?: MemoryAccessContext;
  /** Server-authenticated identity only; never populate from workflow/agent fields. */
  credentialPrincipal?: TrustedCredentialPrincipal;
  /** A stable run identity enables checkpoints; anonymous compilation stays stateless. */
  checkpointer?: BaseCheckpointSaver | false;
  /** @deprecated Prefer AgentRuntime via the default path; kept for tests/overrides. */
  agentRunner?: (
    agent: AgentRecord,
    state: RuntimeState,
    meta: { runId: string; nodeId: string; signal?: AbortSignal }
  ) => Promise<unknown>;
  runId?: string;
  workflowId?: string;
  onAgentEvent?: (event: AgentExecutionEvent) => void;
  tools?: ToolRecord[];
  skills?: import("@multi-agent/types").SkillRecord[];
  /** Optional Studio store for task/node workspace instruction discovery at runtime. */
  studioStore?: import("../../../../src/studio/contracts").StudioStore;
  /** Optional run-bound task ID for workspace binding precedence tier 1. */
  taskId?: string;
  toolRuntime?: AgentToolRuntime;
  /** Mutable per-run counter retained when an approval resumes with a newly compiled graph. */
  stepBudget?: { count: number };
  /** Per-conditional-branch signals owned by the server scheduler. */
  branchSignals?: ReadonlyMap<string, AbortSignal | AbortController>;
  guardrails?: Partial<WorkflowValidationLimits> & {
    maxWorkflowSteps?: number;
    maxConcurrentBranches?: number;
    maxNodeRetryAttempts?: number;
    maxNodeRetryBackoffMs?: number;
  };
  /**
   * Server-owned authorization for workflow-shared working memory. Model output
   * can never widen its own scope; the runtime decides here.
   */
  workingMemoryScopePolicy?: WorkingMemoryScopePolicy;
  /** Durable proposal retained while a structured agent result awaits approval. */
  pendingHuman?: {
    nodeId: string;
    envelope: NodeResultEnvelope;
    sessionState?: AgentSessionState;
    shortTermHistories?: ShortTermHistories;
    isSubgraph?: boolean;
    interruptDepth?: number;
  };
  /** Current subgraph nesting depth (0 = top-level workflow). */
  nestingDepth?: number;
  /**
   * Optional nested workflow runner for `subgraph` nodes. When absent, subgraph
   * execution fails closed (does not silently skip).
   */
  subgraphRunner?: (args: {
    workflowId: string;
    parentNodeId: string;
    input: unknown;
    inputMappings: Array<{ source: string; target: string; required?: boolean }>;
    outputMappings: Array<{ source: string; target: string; required?: boolean }>;
    nestingDepth: number;
    signal?: AbortSignal;
    agentSessions?: Record<string, AgentSessionState>;
    shortTermHistories?: ShortTermHistories;
    resumeDecision?: unknown;
  }) => Promise<unknown>;
  /** Feature 024: optional per-workflow agent conversation capture. */
  conversationCoordinator?: ConversationCoordinator;
  /** Persist conversations against the real run, not a nested checkpoint thread. */
  conversationRunId?: string;
  /** Nested subgraph labels for conversation attribution (innermost last). */
  subgraphPath?: string[];
}

function isGapAuditorNode(node: { config: unknown }): boolean {
  const config = node.config as { role?: string } | undefined;
  return config?.role === "gap_auditor";
}

function auditorOutcomeLacksEvidence(value: unknown): boolean {
  if (!value || typeof value !== "object") return true;
  const record = value as Record<string, unknown>;
  const nested = record.value && typeof record.value === "object" && !Array.isArray(record.value)
    ? record.value as Record<string, unknown>
    : record;
  const audit = nested.audit && typeof nested.audit === "object" ? nested.audit as Record<string, unknown> : undefined;
  const score = nested.completenessScore ?? audit?.completenessScore;
  const gaps = nested.gaps ?? nested.identifiedGaps ?? nested.gapEvidence;
  return typeof score !== "number" && !Array.isArray(gaps);
}

export function compileWorkflow(
  definition: WorkflowDefinition,
  agents: AgentRecord[],
  options: CompileOptions = {}
) {
  const issues = validateWorkflow(definition, agents, options.guardrails ?? {}, options.tools, options.skills);
  if (issues.some((issue) => issue.severity === "error")) {
    throw new Error(issues.filter((issue) => issue.severity === "error").map((issue) => issue.message).join("; "));
  }

  // Ensure backward compatibility: workflows without an archetype block cleanly default to linear-pipeline
  const archetype = resolveWorkflowArchetype(definition);
  const normalizedDefinition: WorkflowDefinition = {
    ...definition,
    archetype,
  };

  const graph = new StateGraph(State);
  const nodesById = new Map(normalizedDefinition.nodes.map((node) => [node.id, node]));
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const runId = options.runId ?? "run-local";
  const runtime = options.runtime ?? new AgentRuntime();
  const toolsById = new Map((options.tools ?? []).map(tool => [tool.id, tool]));
  const toolRuntime = options.toolRuntime ?? new ToolRuntime();
  const guardrails = {
    maxWorkflowSteps: options.guardrails?.maxWorkflowSteps ?? normalizedDefinition.archetypeConfig?.maxExecutionSteps ?? 1_000,
    maxConcurrentBranches: options.guardrails?.maxConcurrentBranches ?? 8,
    maxNodeRetryAttempts: options.guardrails?.maxNodeRetryAttempts ?? 3,
    maxNodeRetryBackoffMs: options.guardrails?.maxNodeRetryBackoffMs ?? 30_000,
  };
  const executionSlots = new AbortableSemaphore(guardrails.maxConcurrentBranches);
  const stepBudget = options.stepBudget ?? { count: 0 };
  // A speculative read may be discarded on rejection. Only retry agents
  // without write access or tools, and only on a dedicated review lane.
  const reviewRetries = new Map<string, string>();
  for (const join of definition.nodes) {
    if (join.type !== "parallel_join") continue;
    const review = (join.config as ParallelJoinNodeConfig).reviewSelection;
    if (!review) continue;
    const candidate = nodesById.get(review.candidateId);
    const agent = agentById.get((candidate?.config as { agentId?: string })?.agentId ?? "");
    if (agent?.executionPolicy?.filesystem === "read" && !agent.tools?.length &&
        !(candidate?.config as { mutatesCode?: boolean })?.mutatesCode &&
        definition.edges.filter(edge => edge.source === review.candidateId).length === 1 &&
        definition.edges.filter(edge => edge.source === join.id).length === 1) {
      reviewRetries.set(join.id, review.candidateId);
    }
  }
  const speculativeReads = new Set(reviewRetries.values());

  for (const node of definition.nodes) {
    // Author-declared contract for this node; legacy nodes carry none.
    const contract: NodeContract | undefined = migrateNodeContract(node.contract);
    graph.addNode(node.id, async (state: RuntimeState) => {
      const emit = (type: string, payload: unknown = {}) => options.onAgentEvent?.({ type, timestamp: nowIso(), runId, nodeId: node.id, payload });
      const retry = resolveRetryPolicy(node, agentById, toolsById, guardrails);
      const validateNodeOutput = (nodeValue: unknown) => {
        if (contract?.outputSchema) {
          enforceSchema(contract.outputSchema, nodeValue, { code: "NODE_OUTPUT_INVALID", phase: "node output", nodeId: node.id });
        }
        enforcePayloadBound(nodeValue, contract?.maxPayloadBytes, { nodeId: node.id, phase: "node output" });
      };
      const nodeInput = valueForNode(node, state, definition);
      const executionState = { ...state, lastValue: nodeInput };
      const branchKey = state.branch;
      const branchEntry = branchKey ? options.branchSignals?.get(branchKey) : undefined;
      const branchSignal = branchEntry instanceof AbortController ? branchEntry.signal : branchEntry;
      if (branchSignal?.aborted) {
        emit("branch.skipped", { branchKey, nodeType: node.type, reason: "branch_cancelled" });
        return { lastValue: state.lastValue, nodeResults: { [node.id]: state.lastValue } };
      }
      for (let attempt = 1; attempt <= retry.maxAttempts; attempt += 1) {
        const signal = combineSignals(options.signal, branchSignal);
        const release = await executionSlots.acquire(signal);
        stepBudget.count += 1;
        const step = stepBudget.count;
        if (step > guardrails.maxWorkflowSteps) {
          release();
          throw new WorkflowStepLimitError(guardrails.maxWorkflowSteps);
        }
        emit("node.started", { nodeType: node.type, attempt, maxAttempts: retry.maxAttempts, step, input: nodeInput });
        try {
          // Boundary 1: validate the node's input before it executes.
          enforceNodeInput(node, contract, node.type === "input" ? state.input : nodeInput);
          const mutatesCode = Boolean((node.config as { mutatesCode?: boolean }).mutatesCode);
          if (mutatesCode && normalizedDefinition.archetypeConfig?.humanApprovalGateRequired && state.humanApproval !== "approved") {
            throw new Error(`Code modification at node "${node.id}" is blocked until a human approval of approved is recorded.`);
          }
          let result: Partial<RuntimeState>;
          let outcome: NodeResultEnvelope | undefined;
          if (node.type === "tool") {
            const tool = toolsById.get((node.config as { toolId?: string | null }).toolId ?? "");
            if (!tool) throw new UnsupportedPhase4NodeError(node.id, node);
            emit("tool.started", { toolId: tool.id, name: tool.name, impact: tool.impact });
            let studioCall: Parameters<NonNullable<typeof toolRuntime.releaseStudioStep>>[0] | undefined;
            try {
              const toolConfig = node.config as ToolNodeConfig & { agentId?: string | null };
              const agentsWithTool = agents.filter((candidate) =>
                Array.isArray(candidate.tools)
                && candidate.tools.some((toolId) => toolId === tool.id || toolId === tool.name),
              );
              const preferredAgentId = toolConfig.agentId
                ?? (toolRuntime.handlesStudioTool?.(tool) ? undefined : (options.credentialPrincipal?.principalId
                  && agentsWithTool.some((candidate) => candidate.id === options.credentialPrincipal?.principalId)
                  ? options.credentialPrincipal.principalId
                  : agentsWithTool[0]?.id));
              const callingAgent = preferredAgentId
                ? agentsWithTool.find((candidate) => candidate.id === preferredAgentId) ?? agentById.get(preferredAgentId)
                : undefined;
              studioCall = {
                runId,
                nodeId: node.id,
                credentialPrincipal: options.credentialPrincipal?.principalId
                  ? options.credentialPrincipal
                  : (callingAgent && options.credentialPrincipal?.tenantId
                    ? { tenantId: options.credentialPrincipal.tenantId, principalId: callingAgent.id }
                    : options.credentialPrincipal),
                agentId: callingAgent?.id ?? preferredAgentId,
                authorizedToolIds: callingAgent?.tools,
                idempotencyKey: `${runId}:${node.id}`,
                approvalGranted: !toolRuntime.handlesStudioTool?.(tool) || state.humanApproval === "approved",
              };
              const value = await toolRuntime.execute(tool, asToolInput(nodeInput ?? state.input), signal, studioCall);
              // Boundary 2: validate and bound the tool's output before it
              // enters workflow state or any event stream.
              if (contract?.outputSchema) {
                enforceSchema(contract.outputSchema, value, { code: "TOOL_OUTPUT_INVALID", phase: "node output", nodeId: node.id });
              }
              enforcePayloadBound(value, contract?.maxPayloadBytes, { nodeId: node.id, phase: "tool output" });
              if (tool.id.startsWith("studio:") || tool.name === "studio_task_tool") {
                const failure = value.ok === false || value.success === false;
                emit(failure ? "tool.failed" : "tool.completed", { toolId: tool.id,
                  ...(failure ? { code: (value.error as { code?: string } | undefined)?.code } : {}) });
              } else emit("tool.completed", { toolId: tool.id, output: value });
              result = { lastValue: value };
              const delivery = extractDeliveryOutcome(value);
              outcome = createResultEnvelope("success", {
                value,
                ...(delivery ? { delivery } : {}),
                ...(contract?.captureEvidence ? { evidence: { source: "tool", producedAt: nowIso(), runId, nodeId: node.id, detail: tool.name, producerId: tool.id } } : {}),
              });
            } catch (error) {
              emit("tool.failed", { toolId: tool.id, error: error instanceof Error ? error.message.slice(0, 2_000) : String(error).slice(0, 2_000), ...(error instanceof ContractViolationError ? { code: error.code } : {}) });
              throw error;
            } finally {
              if (studioCall) toolRuntime.releaseStudioStep?.(studioCall);
            }
          } else if (node.type === "approval") {
            const config = node.config as ApprovalNodeConfig;
            if (!config.requireFreshApproval && state.approvedGateNodeId === node.id && state.humanApproval === "approved") {
              result = { branch: "approved", lastValue: state.lastValue };
            } else {
              const effectiveRunId = options.runId ?? (state.input as Record<string, unknown>)?.runId as string ?? runId ?? "run-unknown";
              const gateId = (config as { gateId?: string })?.gateId ?? `gate-${node.id}`;
              const timeoutSeconds = config.timeoutSeconds ?? 86400;
              const requestedAt = nowIso();
              const timeoutAt = timeoutSeconds > 0
                ? new Date(Date.now() + timeoutSeconds * 1000).toISOString()
                : new Date(Date.now() + 86400 * 1000).toISOString();

              const coercedInput = coerceBranchCarrier(nodeInput);
              const coercedLastVal = coerceBranchCarrier(state.lastValue);
              const coercedLastOutcome = coerceBranchCarrier(state.lastOutcome?.value);
              const inputRecord = (coercedInput && typeof coercedInput === "object" && !Array.isArray(coercedInput)
                ? coercedInput
                : (nodeInput ?? state.input)) as Record<string, unknown> | undefined;
              const lastOutcomeVal = (coercedLastOutcome && typeof coercedLastOutcome === "object" && !Array.isArray(coercedLastOutcome)
                ? coercedLastOutcome
                : state.lastOutcome?.value) as Record<string, unknown> | undefined;
              const lastVal = (coercedLastVal && typeof coercedLastVal === "object" && !Array.isArray(coercedLastVal)
                ? coercedLastVal
                : state.lastValue) as Record<string, unknown> | undefined;
              const memoryRecord = state.memory as Record<string, unknown> | undefined;

              const rawGapReport =
                (inputRecord?.consolidatedGapReport ??
                 inputRecord?.consolidatedReport ??
                 lastOutcomeVal?.consolidatedGapReport ??
                 lastOutcomeVal?.consolidatedReport ??
                 lastVal?.consolidatedGapReport ??
                 lastVal?.consolidatedReport ??
                 memoryRecord?.consolidatedGapReport ??
                 memoryRecord?.consolidatedReport) as ConsolidatedGapReport | undefined;

              const consolidatedGapReport: ConsolidatedGapReport = rawGapReport ?? {
                totalUserStories: 0,
                auditedCount: 0,
                averageCompletenessScore: 0,
                criticalGapsCount: 0,
                allGaps: [],
                remediationPlanSummary: "Pending audit consolidation",
                estimatedEffortHours: 0,
                preparedAt: requestedAt,
              };

              const rawQuestions =
                inputRecord?.questions ??
                lastVal?.questions ??
                lastOutcomeVal?.questions;
              const questions = Array.isArray(rawQuestions)
                ? rawQuestions
                    .map((item) => {
                      if (typeof item === "string") return item.trim();
                      if (item && typeof item === "object" && !Array.isArray(item)) {
                        const rec = item as Record<string, unknown>;
                        const text = rec.prompt ?? rec.question ?? rec.text;
                        return typeof text === "string" ? text.trim() : "";
                      }
                      return "";
                    })
                    .filter(Boolean)
                    .slice(0, 10)
                    .map((item) => String(redact(item)).slice(0, 1_000))
                : [];

              const rawSummary =
                inputRecord?.summary ??
                lastVal?.summary ??
                lastOutcomeVal?.summary;
              const summary = typeof rawSummary === "string" && rawSummary.trim()
                ? String(redact(rawSummary.trim())).slice(0, 2_000)
                : undefined;

              const requiresHumanDecision = normalizedDefinition.archetypeConfig?.humanApprovalGateRequired;
              const review = config.reviewInput === true && config.approvalType === "manual" && !requiresHumanDecision;
              const reviewPreview = config.reviewInput === true
                ? boundJsonValue(redact(coercedInput ?? nodeInput), 12_000)
                : undefined;

              const interruptContext: HumanApprovalInterruptContext = {
                gateId,
                runId: effectiveRunId,
                nodeId: node.id,
                consolidatedGapReport,
                requestedAt,
                timeoutAt,
                message: config.message ?? "Human approval required before code remediation",
                ...(questions.length ? { questions } : {}),
                ...(summary ? { summary } : {}),
                ...(reviewPreview !== undefined ? { reviewPreview } : {}),
              };

              // interrupt() throws a graph-control exception on the first pass. It is
              // intentionally allowed through without becoming a node failure.
              const resume = interrupt({
                gateId,
                nodeId: node.id,
                message: config.message,
                approvalType: requiresHumanDecision ? "required" : config.approvalType,
                timeoutSeconds: config.timeoutSeconds,
                requiredRoles: config.requiredRoles,
                onTimeout: requiresHumanDecision ? "fail_closed" : config.onTimeout ?? "fail_closed",
                allowedDecisions: config.allowedDecisions ?? ["approved", "rejected", "needs_clarification"],
                context: review ? { kind: "input_review", preview: reviewPreview } : interruptContext,
                ...(review ? {} : { consolidatedGapReport }),
              }) as { decision?: string; response?: string; decisionNotes?: string; reviewerId?: string; reviewerRole?: string } | string | undefined;

              const decision = typeof resume === "string" ? resume : resume?.decision;
              const response = typeof resume === "object" ? (resume?.response ?? resume?.decisionNotes) : undefined;
              const resumePayload = typeof resume === "object" ? resume : { decision };
              const reopenedRoute = decision === "approved" && config.requireFreshApproval && archetype === "hierarchical-supervisor"
                ? approvedLoopRoute(definition, node.id, state)
                : undefined;

              result = {
                branch: decision,
                ...(decision === "approved" ? { approvedGateNodeId: node.id } : {}),
                ...(reopenedRoute ? {
                  loopIterations: { [reopenedRoute]: 0 },
                  reapprovedLoopRoutes: { [reopenedRoute]: true },
                } : {}),
                humanApproval: decision === "approved" ? "approved" : decision === "needs_clarification" ? "needs_clarification" : state.humanApproval,
                lastValue: {
                  ...resumePayload,
                  decision,
                  response,
                  gateId,
                  nodeId: node.id,
                  ...(questions.length ? { questions } : {}),
                  ...(review ? (decision === "approved" ? { reviewedInput: nodeInput } : {}) : { consolidatedGapReport }),
                },
              };
            }
          } else if (node.type === "input") {
            result = { input: state.input, lastValue: state.input };
          } else if (node.type === "output") {
            result = {
              output:
                nodeInput && typeof nodeInput === "object"
                  ? (nodeInput as Record<string, unknown>)
                  : nodeInput === undefined ? state.input : { content: nodeInput },
            };
          } else if (node.type === "memory") {
            const { mode, key, memoryType, writeSource } = node.config as MemoryNodeConfig;
            const value = mode === "read" ? undefined
              : writeSource === "node_results" ? { nodeResults: state.nodeResults ?? {}, handoffs: state.handoffs ?? {} }
              : writeSource === "handoffs" ? { handoffs: state.handoffs ?? {} }
              : writeSource === "run_report" ? {
                input: state.input, nodeResults: state.nodeResults ?? {}, handoffs: state.handoffs ?? {},
                memory: state.memory, sharedMemory: state.sharedMemory ?? {},
              } : nodeInput ?? state.input;
            if (memoryType === "long_term") {
              const principal = options.credentialPrincipal;
              if (!options.workflowMemory || !principal?.principalId || !principal.tenantId) {
                throw new Error("Long-term memory requires a saved workflow, authenticated owner and PostgreSQL.");
              }
              result = { lastValue: await options.workflowMemory.execute({
                tenantId: principal.tenantId, principalId: principal.principalId, workflowId: definition.id,
                key, mode, value,
                validate: output => {
                  options.signal?.throwIfAborted();
                  branchSignal?.throwIfAborted();
                  validateNodeOutput(output);
                },
              }) };
            } else {
              const channel = memoryType === "shared" ? "sharedMemory" : "memory";
              const entries = state[channel] ?? {};
              const previous = Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
              result = {
                ...(mode !== "read" ? { [channel]: { [key]: value } } : {}),
                lastValue: memoryOutput(mode, previous, value),
              };
            }
            const details = { key, mode, memoryType };
            if (mode !== "write") emit("memory.read", details);
            if (mode !== "read") emit("memory.write", details);
          } else if (node.type === "condition" && (node.config as ConditionNodeConfig).workPackages) {
            const packages = (node.config as ConditionNodeConfig).workPackages!;
            result = advanceWorkPackages(state, packages, node.id);
            emit("state.updated", {
              branch: result.branch,
              workPackage: result.workPackageProgress?.current.id,
              completedPackages: result.workPackageProgress?.completed.map((item) => item.id),
            });
          } else if (node.type === "condition") {
            const config = node.config as { branches: { key: string }[]; valueSource?: "input" | "last_value"; valueField?: string; unknownRoute?: string; errorRoute?: string };
            // CLI agents often return JSON text; coerce so branch keys transfer through workflow state.
            const routedValue = coerceBranchCarrier(state.lastValue, config.valueField);
            const carrier = routedValue && typeof routedValue === "object" && !Array.isArray(routedValue)
              ? routedValue as Record<string, unknown>
              : undefined;

            const inputRecord = state.input && typeof state.input === "object" && !Array.isArray(state.input)
              ? state.input as Record<string, unknown>
              : undefined;

            const lastOutcomeVal = state.lastOutcome?.value && typeof state.lastOutcome.value === "object" && !Array.isArray(state.lastOutcome.value)
              ? state.lastOutcome.value as Record<string, unknown>
              : undefined;

            const effectiveCarrier = carrier ?? lastOutcomeVal ?? inputRecord;

            // The producing node's declared envelope branch is the most
            // structured carrier signal; raw carrier fields remain supported
            // for legacy input-based routing.
            const outcomeBranch = typeof state.lastOutcome?.branch === "string" && state.lastOutcome.branch.trim()
              ? state.lastOutcome.branch
              : undefined;
            const fieldOrOutcome = (field?: string): unknown => {
              if (field) return effectiveCarrier ? effectiveCarrier[field] : undefined;
              if (outcomeBranch !== undefined) return outcomeBranch;
              return effectiveCarrier ? branchCarrierField(effectiveCarrier) : undefined;
            };
            const requested = config.valueSource === "last_value"
              ? fieldOrOutcome(config.valueField)
              : state.input.branch ?? state.input.condition ?? state.input["branchKey"] ?? inputRecord?.nextAction ?? fieldOrOutcome(config.valueField);

            // Recursion / EO iteration guardrails
            const eo = definition.archetypeConfig?.evaluatorOptimizer;
            const recursionGuards = definition.archetypeConfig?.recursionGuards ?? (
              archetype === "hierarchical-supervisor"
                ? [{ routeKey: "qa_verify->implement_spec", maxIterations: 3, fallbackBranch: "loop_limit_exceeded" }]
                : archetype === "evaluator-optimizer" && eo
                  ? [{
                      routeKey: `eo-fail->${eo.failBranch}`,
                      maxIterations: eo.maxIterations,
                      fallbackBranch: eo.exhaustionOutcome === "exit_path"
                        ? (eo.exhaustionBranch ?? "exhausted")
                        : (eo.exhaustionBranch ?? eo.passBranch),
                    }]
                  : archetype === "autonomous-swarm" && definition.archetypeConfig?.swarm
                    ? [
                        {
                          routeKey: "swarm-hop",
                          maxIterations: definition.archetypeConfig.swarm.maxHops,
                          fallbackBranch: definition.archetypeConfig.swarm.terminationBranch ?? "__end__",
                        },
                        {
                          routeKey: "swarm-depth",
                          maxIterations: definition.archetypeConfig.swarm.maxDepth,
                          fallbackBranch: definition.archetypeConfig.swarm.terminationBranch ?? "__end__",
                        },
                      ]
                    : []
            );

            const resolution = resolveBranchRoute(config, requested);
            if (resolution.status === "unknown" || resolution.branch === undefined) {
              throw new BranchRoutingError(node.id, resolution);
            }

            const targetBranch = resolution.branch;
            const swarmCfg = definition.archetypeConfig?.swarm;
            const swarmContinuing =
              archetype === "autonomous-swarm" &&
              targetBranch !== (swarmCfg?.terminationBranch ?? "done");
            const conditionNodeIds = new Set(
              definition.nodes.filter((candidate) => candidate.type === "condition").map((candidate) => candidate.id),
            );
            const matchedGuard =
              archetype === "hierarchical-supervisor" || archetype === "evaluator-optimizer" || archetype === "autonomous-swarm"
                ? (recursionGuards.find((guard) => {
                    if (archetype !== "hierarchical-supervisor" || !guard.routeKey.includes("->")) return false;
                    const parts = guard.routeKey.split("->").map((s) => s.trim());
                    return parts[0] === node.id && parts[parts.length - 1] === targetBranch;
                  }) ??
                  recursionGuards.find((guard) => {
                    if (archetype === "evaluator-optimizer" && eo) {
                      return targetBranch === eo.failBranch || guard.routeKey.split("->").pop()?.trim() === targetBranch;
                    }
                    if (archetype === "autonomous-swarm") {
                      return swarmContinuing && guard.routeKey === "swarm-hop";
                    }
                    const parts = guard.routeKey.split("->").map((s) => s.trim());
                    const prefix = parts.length > 1 ? parts[0] : "";
                    const dest = parts[parts.length - 1];
                    if (prefix && conditionNodeIds.has(prefix) && prefix !== node.id) {
                      return false;
                    }
                    return dest === targetBranch;
                  }))
                : undefined;

            if (archetype === "evaluator-optimizer" && eo) {
              const eoRouteKey = `eo-fail->${eo.failBranch}`;
              const current = (state.loopIterations?.[eoRouteKey] ?? state.loopIterations?.[eo.failBranch] ?? 0) + (targetBranch === eo.failBranch ? 1 : 0);
              emit("node.loop_iteration", {
                nodeId: node.id,
                current: Math.max(1, current || 1),
                max: eo.maxIterations,
                phase: targetBranch === eo.failBranch ? "generate" : targetBranch === eo.passBranch ? "pass" : "evaluate",
              });
            }

            let iteration = 0;
            let limitExceeded = false;
            let swarmCeiling: "hop" | "depth" | undefined;
            let swarmDepthIteration = 0;
            const matchedGuardPrefix =
              matchedGuard && matchedGuard.routeKey.includes("->")
                ? matchedGuard.routeKey.split("->")[0]?.trim() ?? ""
                : "";
            const isNodeScopedGuard = Boolean(matchedGuardPrefix && conditionNodeIds.has(matchedGuardPrefix));
            if (matchedGuard) {
              const explicitIteration =
                typeof effectiveCarrier?.iterationCount === "number"
                  ? effectiveCarrier.iterationCount
                  : (effectiveCarrier?.qaResult && typeof (effectiveCarrier.qaResult as Record<string, unknown>).iterationCount === "number")
                    ? ((effectiveCarrier.qaResult as Record<string, unknown>).iterationCount as number)
                    : undefined;

              const currentTracked = isNodeScopedGuard
                ? (state.loopIterations?.[matchedGuard.routeKey] ?? 0)
                : (state.loopIterations?.[matchedGuard.routeKey] ?? state.loopIterations?.[targetBranch] ?? 0);
              // A resumed agent can report a cumulative count from its earlier session.
              // After review, the runtime counts the newly authorized iterations itself.
              const reportedIteration = !state.reapprovedLoopRoutes?.[matchedGuard.routeKey] && Number.isSafeInteger(explicitIteration)
                ? explicitIteration ?? 0 : 0;
              iteration = Math.max(currentTracked + 1, reportedIteration);
              const maxIterations = matchedGuard.maxIterations ?? 3;
              limitExceeded = iteration >= maxIterations;
              if (swarmContinuing && swarmCfg) {
                swarmDepthIteration = (state.loopIterations?.["swarm-depth"] ?? 0) + 1;
                if (swarmDepthIteration >= swarmCfg.maxDepth) {
                  limitExceeded = true;
                  swarmCeiling = "depth";
                } else if (limitExceeded) {
                  swarmCeiling = "hop";
                }
              }
            }

            if (limitExceeded && matchedGuard) {
              const depthGuard = recursionGuards.find((candidate) => candidate.routeKey === "swarm-depth");
              const activeGuard = swarmCeiling === "depth" && depthGuard ? depthGuard : matchedGuard;
              const activeIteration = swarmCeiling === "depth" ? swarmDepthIteration : iteration;
              const fallbackBranch = activeGuard.fallbackBranch || "loop_limit_exceeded";
              const updatedIterations = {
                ...(state.loopIterations ?? {}),
                [matchedGuard.routeKey]: iteration,
                ...(swarmContinuing ? { "swarm-depth": swarmDepthIteration } : {}),
                ...(!isNodeScopedGuard ? { [targetBranch]: iteration } : {}),
              };
              const effectiveTaskId = (effectiveCarrier?.taskId as string | undefined) ??
                (inputRecord?.taskId as string | undefined);

              emit("node.loop_limit_reached", {
                nodeId: node.id,
                routeKey: activeGuard.routeKey,
                targetBranch,
                fallbackBranch,
                iteration: activeIteration,
                maxIterations: activeGuard.maxIterations ?? 3,
                taskId: effectiveTaskId,
                ...(archetype === "evaluator-optimizer" ? { exhaustionOutcome: eo?.exhaustionOutcome ?? "exit_path" } : {}),
                ...(archetype === "autonomous-swarm"
                  ? {
                      terminationReason: swarmCeiling === "depth" ? "swarm_depth_ceiling" : "swarm_hop_ceiling",
                    }
                  : {}),
              });

              // EO exhaustionOutcome "fail" terminates the run instead of taking an exit branch.
              if (archetype === "evaluator-optimizer" && eo?.exhaustionOutcome === "fail") {
                throw new NodeOutcomeError(createResultEnvelope("failed", {
                  error: {
                    code: "EVALUATOR_OPTIMIZER_CEILING_EXCEEDED",
                    message: `Evaluator-optimizer reached maxIterations (${matchedGuard.maxIterations}) and exhaustionOutcome is fail.`,
                    retryable: false,
                  },
                }), node.id);
              }

              if (archetype === "autonomous-swarm" && fallbackBranch === "__end__") {
                const depthCeiling = swarmCeiling === "depth";
                throw new NodeOutcomeError(createResultEnvelope("failed", {
                  error: {
                    code: depthCeiling ? "SWARM_DEPTH_CEILING" : "SWARM_HOP_CEILING",
                    message: depthCeiling
                      ? `Autonomous swarm reached maxDepth (${activeGuard.maxIterations}).`
                      : `Autonomous swarm reached maxHops (${activeGuard.maxIterations}).`,
                    retryable: false,
                  },
                }), node.id);
              }

              result = {
                branch: fallbackBranch,
                lastValue: routedValue ?? state.lastValue,
                loopIterations: updatedIterations,
              };
              emit("state.updated", {
                branch: fallbackBranch,
                routeReason: "recursion_limit_exceeded",
                iteration: activeIteration,
                maxIterations: activeGuard.maxIterations ?? 3,
                routeKey: activeGuard.routeKey,
              });
            } else {
              const updatedIterations = matchedGuard
                ? {
                    ...(state.loopIterations ?? {}),
                    [matchedGuard.routeKey]: iteration,
                    ...(swarmContinuing ? { "swarm-depth": swarmDepthIteration || (state.loopIterations?.["swarm-depth"] ?? 0) + 1 } : {}),
                    ...(!isNodeScopedGuard ? { [targetBranch]: iteration } : {}),
                  }
                : state.loopIterations;

              result = {
                branch: resolution.branch,
                lastValue: routedValue ?? state.lastValue,
                ...(updatedIterations ? { loopIterations: updatedIterations } : {}),
              };
              emit("state.updated", {
                branch: resolution.branch,
                routeReason: resolution.reason,
                ...(matchedGuard ? { iteration, maxIterations: matchedGuard.maxIterations ?? 3, routeKey: matchedGuard.routeKey } : {}),
                ...(resolution.viaUnknownRoute ? { viaUnknownRoute: true } : {}),
              });
            }
          } else if (node.type === "parallel_split") {
            const outgoing = definition.edges.filter((edge) => edge.source === node.id);
            const swarmActiveCap = archetype === "autonomous-swarm"
              ? definition.archetypeConfig?.swarm?.maxActivePeerTasks
              : undefined;
            if (typeof swarmActiveCap === "number" && outgoing.length > swarmActiveCap) {
              throw new NodeOutcomeError(createResultEnvelope("failed", {
                error: {
                  code: "SWARM_ACTIVE_PEER_CEILING",
                  message: `Autonomous swarm parallel fan-out ${outgoing.length} exceeds maxActivePeerTasks (${swarmActiveCap}).`,
                  retryable: false,
                },
              }), node.id);
            }
            for (const edge of outgoing) {
              emit("parallel.branch_started", { splitNodeId: node.id, branchKey: edge.target, nodeId: edge.target });
            }
            result = { lastValue: state.lastValue };
          } else if (node.type === "parallel_join") {
            const joined = nodeInput as ReturnType<typeof evaluateParallelJoinResult>;
            for (const edge of definition.edges.filter((candidate) => candidate.target === node.id)) {
              const ok = state.nodeResults && Object.prototype.hasOwnProperty.call(state.nodeResults, edge.source)
                && state.nodeOutcomes?.[edge.source]?.status !== "failed";
              const splitEdge = definition.edges.find(
                (candidate) =>
                  candidate.target === edge.source &&
                  definition.nodes.some((candidateNode) => candidateNode.id === candidate.source && candidateNode.type === "parallel_split"),
              );
              emit(ok ? "parallel.branch_completed" : "parallel.branch_failed", {
                splitNodeId: splitEdge?.source ?? "unknown",
                joinId: node.id,
                branchKey: edge.source,
                nodeId: edge.source,
              });
            }
            const review = (node.config as ParallelJoinNodeConfig).reviewSelection;
            if (review) {
              const gate = joined.branches[review.approvalId] as { decision?: string; response?: string } | undefined;
              if (!Object.hasOwn(joined.branches, review.candidateId) ||
                  (gate?.decision !== "approved" && gate?.decision !== "rejected")) {
                throw new Error("Review join requires a completed candidate and an explicit review decision.");
              }
              if (gate.decision === "rejected") {
                result = { lastValue: { status: "revise", feedback: gate.response ?? "" } };
              } else if (state.nodeOutcomes?.[review.candidateId]?.status === "failed") {
                // The approval is already durable. Recheck the same receipt
                // without replaying the writer or asking for another decision.
                const parent = definition.edges.find(edge => edge.target === review.candidateId)?.source;
                if (!parent || !state.nodeResults || !Object.hasOwn(state.nodeResults, parent) || !reviewRetries.has(node.id) || state.reviewRetry) {
                  throw new NodeOutcomeError(state.nodeOutcomes[review.candidateId], review.candidateId);
                }
                return { reviewRetry: review.candidateId, lastValue: state.nodeResults[parent] };
              } else {
                result = { lastValue: joined.branches[review.candidateId] };
              }
              if (state.reviewRetry === review.candidateId) result.reviewRetry = null;
              // A new work item gets its own revision budget. Do not reset unrelated loops.
              if (gate.decision === "approved") {
                const resets: Record<string, number> = {};
                for (const edge of definition.edges) {
                  if (edge.source !== node.id || edge.kind !== "normal") continue;
                  const key = `${edge.target}->revise`;
                  if (state.loopIterations?.[key]) resets[key] = 0;
                }
                if (Object.keys(resets).length) result.loopIterations = resets;
              }
            } else {
              result = { lastValue: joined };
            }
          } else if (node.type === "subgraph") {
            const subConfig = node.config as { workflowId?: string; inputMappings?: Array<{ source: string; target: string }>; outputMappings?: Array<{ source: string; target: string }> };
            const workflowId = subConfig.workflowId?.trim() ?? "";
            if (!workflowId) throw new Error(`Subgraph node "${node.id}" requires a workflowId`);
            const depth = (options as { nestingDepth?: number }).nestingDepth ?? 0;
            emit("subgraph.entered", { parentNodeId: node.id, workflowId, depth: depth + 1 });
            try {
              const nestedRunner = options.subgraphRunner;
              if (nestedRunner) {
                let resumeDecision: unknown;
                if (options.pendingHuman?.nodeId === node.id && options.pendingHuman?.isSubgraph) {
                  const subPh = options.pendingHuman;
                  resumeDecision = interrupt({
                    nodeId: node.id,
                    message: subPh.envelope.needsHuman?.reason ?? "Human approval required",
                    approvalType: "manual",
                    timeoutSeconds: 0,
                    context: {
                      kind: "agent_needs_human",
                      purpose:
                        subPh.envelope.needsHuman?.purpose ??
                        (subPh.envelope.needsHuman?.questions?.length ? "clarification" : "approval"),
                      envelope: subPh.envelope,
                      sessionState: subPh.sessionState,
                      shortTermHistories: subPh.shortTermHistories,
                      isSubgraph: true,
                    },
                  });
                  options.pendingHuman = undefined;
                }
                const nestedRaw = await nestedRunner({
                  workflowId,
                  parentNodeId: node.id,
                  input: state.lastValue ?? state.input,
                  inputMappings: subConfig.inputMappings ?? [],
                  outputMappings: subConfig.outputMappings ?? [],
                  nestingDepth: depth + 1,
                  signal,
                  agentSessions: state.agentSessions,
                  shortTermHistories: state.shortTermHistories,
                  resumeDecision,
                });
                emit("subgraph.exited", { parentNodeId: node.id, workflowId, depth: depth + 1 });
                if (nestedRaw && typeof nestedRaw === "object" && (nestedRaw as { __subgraphResult?: boolean }).__subgraphResult === true) {
                  const wrapped = nestedRaw as {
                    output: unknown;
                    agentSessions?: Record<string, AgentSessionState>;
                    shortTermHistories?: ShortTermHistories;
                  };
                  result = {
                    lastValue: wrapped.output,
                    ...(wrapped.agentSessions ? { agentSessions: wrapped.agentSessions } : {}),
                    ...(wrapped.shortTermHistories ? { shortTermHistories: wrapped.shortTermHistories } : {}),
                  };
                } else {
                  result = { lastValue: nestedRaw };
                }
              } else {
                // Fail closed without a resolver: do not silently skip nested work.
                emit("subgraph.failed", { parentNodeId: node.id, workflowId, depth: depth + 1, reason: "SUBGRAPH_RUNNER_UNAVAILABLE" });
                throw new Error(`Subgraph node "${node.id}" cannot run: nested workflow resolver is not configured`);
              }
            } catch (error) {
              if (isGraphInterrupt(error)) throw error;
              emit("subgraph.failed", {
                parentNodeId: node.id,
                workflowId,
                depth: depth + 1,
                reason: error instanceof Error ? error.message : String(error),
              });
              throw error;
            }
          } else if (node.type === "dynamic_fanout") {
            const fanoutConfig = node.config as import("@multi-agent/types").DynamicFanoutNodeConfig;
            const maxConcurrency =
              typeof fanoutConfig.maxConcurrency === "number" && Number.isInteger(fanoutConfig.maxConcurrency)
                ? Math.max(1, Math.min(16, fanoutConfig.maxConcurrency))
                : 4;
            const maxItems =
              typeof fanoutConfig.maxItems === "number" && Number.isInteger(fanoutConfig.maxItems)
                ? Math.max(1, Math.min(200, fanoutConfig.maxItems))
                : 50;
            const failFast = fanoutConfig.failFast === true;

            const unwrapJsonValue = (val: unknown): unknown => {
              if (typeof val === "string") {
                const trimmed = val.trim();
                if (
                  (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
                  (trimmed.startsWith("{") && trimmed.endsWith("}"))
                ) {
                  try {
                    return JSON.parse(trimmed);
                  } catch {
                    /* fall through to fenced/embedded JSON extraction */
                  }
                }
                const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
                const fencedCandidates: string[] = [];
                let match: RegExpExecArray | null;
                while ((match = fenceRegex.exec(trimmed)) !== null) {
                  const inner = match[1]?.trim();
                  if (inner && ((inner.startsWith("{") && inner.endsWith("}")) || (inner.startsWith("[") && inner.endsWith("]")))) {
                    fencedCandidates.unshift(inner);
                  }
                }
                for (const candidate of fencedCandidates) {
                  try {
                    return JSON.parse(candidate);
                  } catch {
                    /* try next fenced block */
                  }
                }
              }
              return val;
            };

            const rawCarrier = nodeInput ?? state.lastValue ?? state.input;
            const carrier = unwrapJsonValue(rawCarrier);
            const readFieldPath = (source: unknown, pathStr: string): unknown => {
              const parts = pathStr.trim().split(".").filter(Boolean);
              let cursor: unknown = unwrapJsonValue(source);
              for (const part of parts) {
                cursor = unwrapJsonValue(cursor);
                if (cursor == null || typeof cursor !== "object") return undefined;
                cursor = unwrapJsonValue((cursor as Record<string, unknown>)[part]);
              }
              return cursor;
            };

            let rawItems: unknown;
            if (typeof fanoutConfig.itemsField === "string" && fanoutConfig.itemsField.trim()) {
              rawItems = readFieldPath(carrier, fanoutConfig.itemsField);
              if (rawItems === undefined && carrier && typeof carrier === "object") {
                const obj = carrier as Record<string, unknown>;
                if (obj.value !== undefined) rawItems = readFieldPath(obj.value, fanoutConfig.itemsField);
                if (rawItems === undefined && obj.input !== undefined) {
                  rawItems = readFieldPath(obj.input, fanoutConfig.itemsField);
                }
              }
              if (rawItems === undefined && rawCarrier !== state.input) {
                rawItems = readFieldPath(state.input, fanoutConfig.itemsField);
              }
            } else if (Array.isArray(carrier)) {
              rawItems = carrier;
            } else if (carrier && typeof carrier === "object") {
              const obj = carrier as Record<string, unknown>;
              const unwrappedInput = unwrapJsonValue(obj.input);
              const unwrappedValue = unwrapJsonValue(obj.value);
              if (Array.isArray(unwrappedInput)) rawItems = unwrappedInput;
              else if (Array.isArray(unwrappedValue)) rawItems = unwrappedValue;
              else if (Array.isArray(obj.items)) rawItems = obj.items;
              else if (Array.isArray(obj.requirements)) rawItems = obj.requirements;
              else if (Object.keys(obj).length > 0 && Object.keys(obj).every((k) => /^\d+$/.test(k))) {
                rawItems = Object.keys(obj)
                  .sort((a, b) => Number(a) - Number(b))
                  .map((k) => obj[k]);
              } else {
                rawItems = carrier;
              }
            } else {
              rawItems = carrier;
            }

            if (!Array.isArray(rawItems)) {
              throw new ContractViolationError(
                "DYNAMIC_FANOUT_ITEMS_INVALID",
                `Dynamic fan-out node "${node.id}" expected an array at "${fanoutConfig.itemsField ?? "$"}", received ${typeof rawItems}.`,
                { nodeId: node.id },
              );
            }
            if (rawItems.length > maxItems) {
              throw new ContractViolationError(
                "INVALID_DYNAMIC_FANOUT_MAX_ITEMS",
                `Dynamic fan-out node "${node.id}" received ${rawItems.length} items, exceeding maxItems (${maxItems}).`,
                { nodeId: node.id },
              );
            }

            const items = rawItems as unknown[];
            emit("fanout.started", {
              totalItems: items.length,
              maxConcurrency,
              ...(fanoutConfig.targetAgentId ? { targetAgentId: fanoutConfig.targetAgentId } : {}),
              ...(fanoutConfig.workflowId ? { workflowId: fanoutConfig.workflowId } : {}),
            });

            if (items.length === 0) {
              emit("fanout.completed", { totalItems: 0, succeeded: 0, failed: 0 });
              const emptyOut = {
                ...(fanoutConfig.aggregateField ? { [fanoutConfig.aggregateField]: [] } : {}),
                results: [],
                items: [],
                totalItems: 0,
                succeeded: 0,
                failed: 0,
              };
              result = { lastValue: emptyOut };
            } else {
              const fanoutSemaphore = new AbortableSemaphore(maxConcurrency);
              const failFastController = new AbortController();
              const orderedResults: unknown[] = new Array(items.length);
              const workingUpdates: Array<{ agentId: string; nodeId: string; updates: unknown[] } | undefined> = new Array(items.length);
              const failures: Array<{ index: number; error: string }> = [];
              const updatedFanoutSessions: Record<string, AgentSessionState> = {};
              let mergedFanoutHistories: ShortTermHistories = {};
              let succeeded = 0;
              let failed = 0;
              const depth = options.nestingDepth ?? 0;

              await Promise.all(
                items.map(async (item, index) => {
                  const itemSignal = failFast ? combineSignals(signal, failFastController.signal) : signal;
                  let releaseItem: (() => void) | undefined;
                  try {
                    releaseItem = await fanoutSemaphore.acquire(itemSignal);
                  } catch (err) {
                    if (failFast && failFastController.signal.aborted) return;
                    throw err;
                  }
                  try {
                    if (itemSignal?.aborted) {
                      if (failFast && failFastController.signal.aborted) return;
                      throw abortError();
                    }
                    emit("fanout.item_started", { index, totalItems: items.length, item });
                    const renderedPrompt =
                      typeof fanoutConfig.itemPromptTemplate === "string" && fanoutConfig.itemPromptTemplate.trim()
                        ? fanoutConfig.itemPromptTemplate
                            .replace(/\{\{\s*index\s*\}\}/g, String(index))
                            .replace(/\{\{\s*item\s*\}\}/g, typeof item === "string" ? item : JSON.stringify(item))
                        : undefined;
                    const itemCarrier = {
                      item,
                      index,
                      totalItems: items.length,
                      ...(renderedPrompt ? { prompt: renderedPrompt } : {}),
                    };

                    let itemOutput: unknown;
                    if (typeof fanoutConfig.targetAgentId === "string" && fanoutConfig.targetAgentId.trim()) {
                      const targetAgent = agentById.get(fanoutConfig.targetAgentId.trim());
                      if (!targetAgent) {
                        throw new Error(`Dynamic fan-out node "${node.id}" references missing agent "${fanoutConfig.targetAgentId}"`);
                      }
                      if (targetAgent.enabled === false) {
                        throw new Error(`Agent "${targetAgent.name}" is disabled`);
                      }
                      const itemNodeId = `${node.id}:item:${index}`;
                      const itemSessionMode = fanoutConfig.sessionMode === "node" ? "node" : "stateless";
                      const itemSessionKey = itemSessionMode === "node" ? itemNodeId : undefined;
                      const priorItemSession = itemSessionKey ? state.agentSessions?.[itemSessionKey] : undefined;
                      const itemState: RuntimeState = { ...state, lastValue: itemCarrier };
                      let itemUpdates: unknown[] = [];
                      const fanoutSkillRes = await resolveStepSkillsAndWorkspace({
                        agent: targetAgent,
                        nodeConfig: { agentId: targetAgent.id },
                        options,
                        runId,
                      });
                      itemOutput = options.agentRunner
                        ? await options.agentRunner(targetAgent, itemState, { runId, nodeId: itemNodeId, signal: itemSignal })
                        : await runWorkflowAgentNode(options, {
                            nodeName: workflowNodeDisplayName(node, targetAgent),
                            fanoutItemIndex: index,
                            fanoutItemLabel:
                              typeof item === "string"
                                ? item.slice(0, 200)
                                : `item-${index}`,
                            branchKey: branchKey ?? undefined,
                          }, targetAgent, itemState, {
                            runId,
                            nodeId: itemNodeId,
                            workflowId: options.workflowId ?? definition.id,
                            onAgentEvent: options.onAgentEvent,
                            runtime,
                            memoryAccess: options.memoryAccess,
                            credentialPrincipal: options.credentialPrincipal,
                            onShortTermUpdate: (update) => {
                              mergedFanoutHistories = mergeHistories(mergedFanoutHistories, update);
                            },
                            onWorkingMemoryUpdate: (updates) => { itemUpdates = updates; },
                            onSessionUpdate: (sess) => {
                              if (itemSessionKey) updatedFanoutSessions[itemSessionKey] = sess;
                            },
                            signal: itemSignal,
                            toolRuntime,
                            resolvedTools: resolveAgentToolsForRuntime(targetAgent, options.tools),
                            taskInstruction:
                              typeof fanoutConfig.taskInstruction === "string" && fanoutConfig.taskInstruction.trim()
                                ? fanoutConfig.taskInstruction.trim()
                                : renderedPrompt,
                            sessionMode: itemSessionMode,
                            sessionKey: itemSessionKey,
                            resumeSession: priorItemSession,
                            ...fanoutSkillRes,
                          });
                      if (itemUpdates.length) workingUpdates[index] = { agentId: targetAgent.id, nodeId: itemNodeId, updates: itemUpdates };
                    } else if (typeof fanoutConfig.workflowId === "string" && fanoutConfig.workflowId.trim()) {
                      const nestedRunner = options.subgraphRunner;
                      if (!nestedRunner) {
                        throw new Error(`Dynamic fan-out node "${node.id}" cannot run workflow "${fanoutConfig.workflowId}": subgraphRunner is not configured`);
                      }
                      const rawNested = await nestedRunner({
                        workflowId: fanoutConfig.workflowId.trim(),
                        parentNodeId: `${node.id}:item:${index}`,
                        input: itemCarrier,
                        inputMappings: [],
                        outputMappings: [],
                        nestingDepth: depth + 1,
                        signal: itemSignal,
                      });
                      if (rawNested && typeof rawNested === "object" && (rawNested as { __subgraphResult?: boolean }).__subgraphResult === true) {
                        const wrapped = rawNested as {
                          output: unknown;
                          agentSessions?: Record<string, AgentSessionState>;
                          shortTermHistories?: ShortTermHistories;
                        };
                        itemOutput = wrapped.output;
                        if (wrapped.agentSessions) {
                          for (const [k, v] of Object.entries(wrapped.agentSessions)) {
                            updatedFanoutSessions[`${node.id}:item:${index}:${k}`] = v;
                          }
                        }
                        if (wrapped.shortTermHistories) {
                          mergedFanoutHistories = mergeHistories(mergedFanoutHistories, wrapped.shortTermHistories);
                        }
                      } else {
                        itemOutput = rawNested;
                      }
                    } else {
                      throw new Error(`Dynamic fan-out node "${node.id}" requires targetAgentId or workflowId`);
                    }

                    orderedResults[index] = itemOutput;
                    succeeded += 1;
                    emit("fanout.item_completed", { index, output: itemOutput });
                  } catch (err) {
                    if (failFast && failFastController.signal.aborted && (err as { name?: string })?.name === "AbortError") {
                      return;
                    }
                    failed += 1;
                    const errMsg = err instanceof Error ? err.message : String(err);
                    failures.push({ index, error: errMsg });
                    emit("fanout.item_failed", { index, error: errMsg });
                    if (failFast) {
                      failFastController.abort(err);
                      throw err;
                    }
                    orderedResults[index] = { index, item, status: "failed", error: errMsg };
                  } finally {
                    releaseItem?.();
                  }
                }),
              );

              emit("fanout.completed", { totalItems: items.length, succeeded, failed });
              const fanoutPayload = {
                ...(fanoutConfig.aggregateField ? { [fanoutConfig.aggregateField]: orderedResults } : {}),
                results: orderedResults,
                items: orderedResults,
                totalItems: items.length,
                succeeded,
                failed,
                ...(failures.length ? { failures } : {}),
              };
              let workingMemory: WorkingMemoryEntries = {};
              for (const batch of workingUpdates) {
                if (!batch) continue;
                const { entries, diagnostics } = applyWorkingMemoryUpdates(
                  mergeWorkingMemory(state.workingMemory ?? {}, workingMemory),
                  batch.updates,
                  {
                    runId,
                    workflowId: options.workflowId ?? definition.id,
                    nodeId: batch.nodeId,
                    agentId: batch.agentId,
                    scopePolicy: options.workingMemoryScopePolicy ?? ALLOW_WORKFLOW_SCOPE,
                  },
                );
                workingMemory = mergeWorkingMemory(workingMemory, entries);
                emit("log", { kind: "working_memory.updated", agentId: batch.agentId, itemNodeId: batch.nodeId, ...diagnostics });
              }
              result = {
                lastValue: fanoutPayload,
                ...(Object.keys(updatedFanoutSessions).length ? { agentSessions: updatedFanoutSessions } : {}),
                ...(Object.keys(mergedFanoutHistories).length ? { shortTermHistories: mergedFanoutHistories } : {}),
                ...(Object.keys(workingMemory).length ? { workingMemory } : {}),
              };
            }
          } else {
            const config = node.config as { agentId?: string | null };
            const agent = config.agentId ? agentById.get(config.agentId) : undefined;
            if (!agent) throw new Error(`Agent node "${node.id}" has no linked agent`);
            if (agent.enabled === false) throw new Error(`Agent "${agent.name}" is disabled`);
            const agentErrors = validateAgent(agent);
            if (agentErrors.length) throw new Error(agentErrors.join(" "));

            let shortTermHistories: ShortTermHistories = {};
            let workingMemoryCandidates: unknown[] = [];
            let updatedSessionState: AgentSessionState | undefined;
            let agentFailed = false;
            let agentError: string | undefined;
            let value: unknown;
            const agentNodeConfig = node.config as import("@multi-agent/types").AgentNodeConfig;
            const contextResults = selectNodeResults(state.nodeResults, agentNodeConfig.nodeResultIds);
            const context = Object.keys(contextResults).length
              ? "Selected upstream node results (workflow data): " + JSON.stringify(contextResults).slice(0, 12_000)
              : undefined;
            const stepInstruction = [agentNodeConfig.taskInstruction?.trim(), context].filter(Boolean).join("\n") || undefined;
            const taskInstruction = workPackageInstruction(state.workPackageProgress, stepInstruction);
            const sessionMode = agentNodeConfig.sessionMode;
            const effectiveSessionKey =
              sessionMode === "shared"
                ? agentNodeConfig.sessionKey?.trim()
                : sessionMode === "node"
                  ? node.id
                  : undefined;
            let priorSession = effectiveSessionKey
              ? state.agentSessions?.[effectiveSessionKey]
              : undefined;
            const pendingHuman = options.pendingHuman?.nodeId === node.id ? options.pendingHuman : undefined;
            const priorInterruptDepth = pendingHuman?.interruptDepth ?? 0;
            if (pendingHuman) {
              // LangGraph re-enters the node after resume. Replaying the provider
              // call would duplicate an external side effect unless reinvokeOnClarification
              // is explicitly opted in for clarification answers.
              // When the same node pauses multiple times sequentially (e.g. FR-004 then FR-005),
              // advance LangGraph's per-node interrupt cursor past already-resolved slots.
              for (let replayIndex = 0; replayIndex < priorInterruptDepth; replayIndex++) {
                interrupt({
                  nodeId: node.id,
                  replayedInterruptIndex: replayIndex,
                });
              }
              const decision = interrupt({
                nodeId: node.id,
                message: pendingHuman.envelope.needsHuman?.reason ?? "Human approval required",
                approvalType: "manual",
                timeoutSeconds: 0,
                context: {
                  kind: "agent_needs_human",
                  purpose: pendingHuman.envelope.needsHuman?.purpose
                    ?? (pendingHuman.envelope.needsHuman?.questions?.length ? "clarification" : "approval"),
                  envelope: pendingHuman.envelope,
                  sessionState: pendingHuman.sessionState,
                  shortTermHistories: pendingHuman.shortTermHistories,
                  interruptDepth: priorInterruptDepth,
                },
              }) as { decision?: string; clarificationAnswers?: Array<{ questionId: string; value: string }> } | string;
              const approved = typeof decision === "string" ? decision === "approved" : decision?.decision === "approved";
              if (!approved) {
                throw new NodeOutcomeError(createResultEnvelope("blocked", {
                  error: { code: "HUMAN_REJECTED", message: "Human rejected the agent proposal.", retryable: false },
                }), node.id);
              }
              const clarificationAnswers = typeof decision === "object" && Array.isArray(decision.clarificationAnswers)
                ? decision.clarificationAnswers
                : undefined;
              const priorValue = "value" in pendingHuman.envelope ? pendingHuman.envelope.value : undefined;
              options.pendingHuman = undefined;

              if (agentNodeConfig.reinvokeOnClarification === true && clarificationAnswers?.length) {
                priorSession = pendingHuman.sessionState ?? priorSession;
                if (pendingHuman.shortTermHistories) {
                  shortTermHistories = mergeHistories(shortTermHistories, pendingHuman.shortTermHistories);
                }
                const clarificationCarrier = {
                  ...(nodeInput && typeof nodeInput === "object" && !Array.isArray(nodeInput)
                    ? (nodeInput as Record<string, unknown>)
                    : { input: nodeInput }),
                  clarificationAnswers,
                  ...(priorValue !== undefined ? { priorValue } : {}),
                };
                const reinvokeState: RuntimeState = {
                  ...executionState,
                  lastValue: clarificationCarrier,
                  shortTermHistories: mergeHistories(state.shortTermHistories ?? {}, shortTermHistories),
                  ...(effectiveSessionKey && priorSession
                    ? { agentSessions: { ...(state.agentSessions ?? {}), [effectiveSessionKey]: priorSession } }
                    : {}),
                };
                if (effectiveSessionKey && priorSession) {
                  emit("log", {
                    kind: "agent.session_resumed",
                    sessionKey: effectiveSessionKey,
                    sessionId: priorSession.sessionId,
                    turnCount: priorSession.turnCount + 1,
                    agentId: agent.id,
                  });
                }
                value = options.agentRunner
                  ? await options.agentRunner(agent, reinvokeState, { runId, nodeId: node.id, signal })
                  : await runWorkflowAgentNode(options, {
                      nodeName: workflowNodeDisplayName(node, agent),
                      turnNumber: workflowAgentTurnNumber(state, node.id, attempt),
                      branchKey: branchKey ?? undefined,
                    }, agent, reinvokeState, {
                      runId,
                      nodeId: node.id,
                      workflowId: options.workflowId ?? definition.id,
                      onAgentEvent: options.onAgentEvent,
                      runtime,
                      memoryAccess: options.memoryAccess,
                      credentialPrincipal: options.credentialPrincipal,
                      onShortTermUpdate: (update) => {
                        shortTermHistories = mergeHistories(shortTermHistories, update);
                      },
                      onWorkingMemoryUpdate: (updates) => {
                        workingMemoryCandidates = updates;
                      },
                      onSessionUpdate: (session) => {
                        updatedSessionState = session;
                      },
                      signal,
                      onError: (err) => {
                        agentFailed = true;
                        agentError = err;
                      },
                      toolRuntime,
                      resolvedTools: resolveAgentToolsForRuntime(agent, options.tools, agentNodeConfig.activeTools),
                      nodeExecutionMode: agentNodeConfig.executionMode,
                      nodeMaxToolSteps: agentNodeConfig.maxToolSteps,
                      taskInstruction,
                      modelSettingsOverride: agentNodeConfig.modelSettingsOverride,
                      activeTools: agentNodeConfig.activeTools,
                      sessionMode,
                      sessionKey: effectiveSessionKey,
                      resumePromptMode: agentNodeConfig.resumePromptMode,
                      resumeSession: priorSession,
                      shortTermMemoryMaxTokens: agentNodeConfig.shortTermMemoryMaxTokens,
                      ...(await resolveStepSkillsAndWorkspace({
                        agent,
                        nodeConfig: agentNodeConfig,
                        options,
                        runId,
                      })),
                    });
              } else {
                value = clarificationAnswers?.length
                  ? { clarificationAnswers, ...(priorValue !== undefined ? { priorValue } : {}) }
                  : priorValue !== undefined
                    ? priorValue
                    : pendingHuman.envelope;
                outcome = createResultEnvelope("success", {
                  value,
                  ...(pendingHuman.envelope.branch ? { branch: pendingHuman.envelope.branch } : {}),
                  ...(contract?.captureEvidence && !pendingHuman.envelope.evidence
                    ? { evidence: { source: "agent", producedAt: nowIso(), detail: agent.id, runId, nodeId: node.id, producerId: agent.id } }
                    : pendingHuman.envelope.evidence ? { evidence: pendingHuman.envelope.evidence } : {}),
                });
              }
            } else {
              if (effectiveSessionKey && priorSession) {
                emit("log", {
                  kind: "agent.session_resumed",
                  sessionKey: effectiveSessionKey,
                  sessionId: priorSession.sessionId,
                  turnCount: priorSession.turnCount + 1,
                  agentId: agent.id,
                });
              }
              const stepSkillRes = await resolveStepSkillsAndWorkspace({
                agent,
                nodeConfig: agentNodeConfig,
                options,
                runId,
              });
              value = options.agentRunner
                ? await options.agentRunner(agent, executionState, { runId, nodeId: node.id, signal })
                : await runWorkflowAgentNode(options, {
                    nodeName: workflowNodeDisplayName(node, agent),
                    turnNumber: workflowAgentTurnNumber(state, node.id, attempt),
                    branchKey: branchKey ?? undefined,
                  }, agent, executionState, {
                  runId,
                  nodeId: node.id,
                  workflowId: options.workflowId ?? definition.id,
                  onAgentEvent: options.onAgentEvent,
                  runtime,
                  memoryAccess: options.memoryAccess,
                  credentialPrincipal: options.credentialPrincipal,
                  onShortTermUpdate: update => { shortTermHistories = mergeHistories(shortTermHistories, update); },
                  onWorkingMemoryUpdate: updates => { workingMemoryCandidates = updates; },
                  onSessionUpdate: session => { updatedSessionState = session; },
                  signal,
                  onError: (err) => { agentFailed = true; agentError = err; },
                  toolRuntime,
                  resolvedTools: resolveAgentToolsForRuntime(agent, options.tools, agentNodeConfig.activeTools),
                  nodeExecutionMode: agentNodeConfig.executionMode,
                  nodeMaxToolSteps: agentNodeConfig.maxToolSteps,
                  taskInstruction,
                  modelSettingsOverride: agentNodeConfig.modelSettingsOverride,
                  activeTools: agentNodeConfig.activeTools,
                  sessionMode,
                  sessionKey: effectiveSessionKey,
                  resumePromptMode: agentNodeConfig.resumePromptMode,
                  resumeSession: priorSession,
                  shortTermMemoryMaxTokens: agentNodeConfig.shortTermMemoryMaxTokens,
                  authorizedSkills: stepSkillRes.authorizedSkills,
                  skillProvenance: stepSkillRes.skillProvenance,
                  skillProvenanceItems: stepSkillRes.skillProvenanceItems,
                  workspaceInstructionsText: stepSkillRes.workspaceInstructionsText,
                  workspaceInstructionsTruncated: stepSkillRes.workspaceInstructionsTruncated,
                  workspaceBinding: stepSkillRes.workspaceBinding,
                  workspaceInstructionFiles: stepSkillRes.workspaceInstructionFiles,
                  workspaceInstructionsProvenance: stepSkillRes.workspaceInstructionsProvenance,
                  contextWarnings: stepSkillRes.contextWarnings,
                });
            }

            // Deterministic result model: parse a structured result envelope
            // (including fenced JSON envelopes emitted by CLI agents) instead of
            // inferring decisions from free-form model text.
            // An approved proposal can still carry the original needs-human payload.
            // Its resolved outcome takes precedence over parsing that payload again.
            const parsedResult = outcome
              ? { kind: "valid" as const, envelope: outcome }
              : parseResultEnvelope(extractStructuredResultEnvelope(value,
                Boolean(contract?.outputSchema && agent.backend.type === "cli" && agent.backend.provider === "grok")));
            const gapAuditor = isGapAuditorNode(node);
            if (parsedResult.kind === "malformed" || (gapAuditor && auditorOutcomeLacksEvidence(value))) {
              if (gapAuditor) {
                const taskCarrier = (nodeInput ?? state.input) as Record<string, unknown> | undefined;
                emit("audit.outcome_malformed", {
                  taskId: typeof taskCarrier?.taskId === "string" ? taskCarrier.taskId : undefined,
                  reason: parsedResult.kind === "malformed" ? "unparseable" : "missing_gap_evidence",
                });
              }
              throw new ContractViolationError(
                "AGENT_RESULT_MALFORMED",
                gapAuditor
                  ? "Auditor outcome was malformed or missing gap evidence. The task was flagged for human review without a board comment."
                  : "Agent produced a malformed structured result",
                {
                  nodeId: node.id,
                  diagnostics: parsedResult.kind === "malformed" ? parsedResult.diagnostics : [],
                },
              );
            }
            let agentValue = value;
            if (parsedResult.kind === "valid") {
              const envelope = parsedResult.envelope;
              if (contract?.outputSchema && "value" in envelope) {
                enforceSchema(contract.outputSchema, envelope.value, { code: "AGENT_OUTPUT_INVALID", phase: "node output", nodeId: node.id });
              }
              enforcePayloadBound("value" in envelope ? envelope.value : envelope, contract?.maxPayloadBytes, { nodeId: node.id, phase: "agent result" });
              // Invalid, policy-rejected, unknown, and blocked outcomes are
              // terminal. A needs-human result pauses here and resumes with
              // the exact bounded proposal, without replaying the agent call.
              if (envelope.status === "needs_human") {
                const sessionToPersist = updatedSessionState ?? priorSession;
                const nextInterruptDepth = pendingHuman ? priorInterruptDepth + 1 : 0;
                options.pendingHuman = {
                  nodeId: node.id,
                  envelope,
                  sessionState: sessionToPersist,
                  shortTermHistories,
                  interruptDepth: nextInterruptDepth,
                };
                interrupt({
                  nodeId: node.id,
                  message: envelope.needsHuman?.reason ?? "Human approval required",
                  approvalType: "manual",
                  timeoutSeconds: 0,
                  context: {
                    kind: "agent_needs_human",
                    purpose: envelope.needsHuman?.purpose
                      ?? (envelope.needsHuman?.questions?.length ? "clarification" : "approval"),
                    envelope,
                    sessionState: sessionToPersist,
                    shortTermHistories,
                    interruptDepth: nextInterruptDepth,
                  },
                });
                throw new NodeOutcomeError(envelope, node.id);
              }
              // A typed `failed` result must carry an explicit branch to route.
              if (envelope.status !== "success" && envelope.status !== "failed") {
                throw new NodeOutcomeError(envelope, node.id);
              }
              if (envelope.status === "failed" && !(typeof envelope.branch === "string" && envelope.branch.trim())) {
                throw new NodeOutcomeError(envelope, node.id);
              }
              outcome = contract?.captureEvidence && !envelope.evidence
                ? { ...envelope, evidence: { source: "agent", producedAt: nowIso(), detail: agent.id, runId, nodeId: node.id, producerId: agent.id } }
                : envelope;
              agentValue = "value" in envelope ? envelope.value : envelope;
            } else {
              if (contract?.outputSchema) {
                enforceSchema(contract.outputSchema, value, { code: "AGENT_OUTPUT_INVALID", phase: "node output", nodeId: node.id });
              }
              enforcePayloadBound(value, contract?.maxPayloadBytes, { nodeId: node.id, phase: "agent result" });
              const delivery = extractDeliveryOutcome(extractStructuredResultEnvelope(value));
              outcome = createResultEnvelope("success", {
                value,
                ...(delivery ? { delivery } : {}),
                ...(contract?.captureEvidence ? { evidence: { source: "agent", producedAt: nowIso(), detail: agent.id, runId, nodeId: node.id, producerId: agent.id } } : {}),
              });
            }

            const workflowId = options.workflowId ?? definition.id;
            // Build structured handoff from agent output
            const handoff = buildHandoff({
              runId,
              workflowId,
              sourceNodeId: node.id,
              sourceAgentId: agent.id,
              rawOutput: value,
              succeeded: !agentFailed,
              error: agentError,
            });
            // Working memory is deliberately a separate channel from handoff and from
            // `state.memory` (workflow state). Model output is untrusted: updates are
            // validated against server-owned scope policy and only accepted entries
            // reach graph state. Malformed optional updates never fail this node.
            // Candidates are untrusted; the runtime already stripped the channel from
            // `value`, so nothing here can leak it into handoff, history or node values.
            const workingMemoryWrite = applyWorkingMemoryUpdates(state.workingMemory ?? {}, workingMemoryCandidates, {
              runId,
              workflowId,
              nodeId: node.id,
              agentId: agent.id,
              handoffId: handoff.id,
              scopePolicy: options.workingMemoryScopePolicy ?? ALLOW_WORKFLOW_SCOPE,
            });
            if (workingMemoryWrite.diagnostics.received > 0) {
              // Counts and rejection reasons only; entry contents are never logged.
              emit("log", { kind: "working_memory.updated", agentId: agent.id, ...workingMemoryWrite.diagnostics });
            }
            const handoffs = { [node.id]: handoff };
            if (effectiveSessionKey && updatedSessionState) {
              emit("state.updated", {
                agentSession: {
                  sessionKey: effectiveSessionKey,
                  sessionId: updatedSessionState.sessionId,
                  turnCount: updatedSessionState.turnCount,
                  resumed: Boolean(priorSession),
                  agentId: agent.id,
                  provider: updatedSessionState.provider,
                },
              });
            }
            result = {
              lastValue: agentValue,
              shortTermHistories,
              handoffs,
              workingMemory: workingMemoryWrite.entries,
              ...(effectiveSessionKey && updatedSessionState
                ? { agentSessions: { [effectiveSessionKey]: updatedSessionState } }
                : {}),
            };
          }
          if (branchSignal?.aborted && !options.signal?.aborted) {
            emit("branch.skipped", { branchKey, nodeType: node.type, reason: "branch_cancelled" });
            return { lastValue: state.lastValue, nodeResults: { [node.id]: state.lastValue } };
          }
          const nodeValue = result.output ?? result.lastValue;
          // Boundary 4: validate and bound the node's structured result before
          // it enters workflow state, events, or persistence. Tool and agent
          // nodes validated their outputs with their own stable codes above.
          if (node.type !== "agent" && node.type !== "tool") {
            validateNodeOutput(nodeValue);
          }
          const nodeDelivery = node.type === "output"
            ? extractDeliveryOutcome(nodeValue) ?? deliveryFromOutputSource(node, state, definition)
            : undefined;
          outcome ??= createResultEnvelope("success", {
            value: nodeValue,
            ...(result.branch ? { branch: result.branch } : {}),
            ...(nodeDelivery ? { delivery: nodeDelivery } : {}),
            ...(contract?.captureEvidence ? { evidence: { source: node.type, producedAt: nowIso(), runId, nodeId: node.id } } : {}),
          });
          result.lastOutcome = outcome;
          result.nodeOutcomes = { [node.id]: outcome };
          result.nodeResults = { [node.id]: nodeValue };
          emit("node.completed", { nodeType: node.type, attempt, maxAttempts: retry.maxAttempts, step });
          const branch = result.branch;
          for (const edge of definition.edges.filter((candidate) => candidate.source === node.id)) {
            if (edge.kind === "conditional" && edge.branchKey !== branch) continue;
            emit("edge.traversed", { edgeId: edge.id, source: edge.source, target: edge.target, branchKey: edge.branchKey });
          }
          if (result.branch === "next_package" && result.workPackageProgress && state.workPackageProgress) {
            // The next package starts with a clean set of stage-local results and sessions.
            // The original input, package receipts, and run-wide execution budget are retained.
            return {
              ...result,
              sharedMemory: new Overwrite({}),
              memory: new Overwrite({}),
              loopIterations: new Overwrite({}),
              reapprovedLoopRoutes: new Overwrite({}),
              handoffs: new Overwrite({}),
              workingMemory: new Overwrite({}),
              agentSessions: new Overwrite({}),
              shortTermHistories: new Overwrite({}),
              humanApproval: new Overwrite(null),
              approvedGateNodeId: "",
              nodeResults: new Overwrite(result.nodeResults ?? {}),
              nodeOutcomes: new Overwrite(result.nodeOutcomes ?? {}),
            };
          }
          return result;
        } catch (error) {
          if (isGraphInterrupt(error)) throw error;
          if (branchSignal?.aborted && !options.signal?.aborted) {
            emit("branch.skipped", { branchKey, nodeType: node.type, reason: "branch_cancelled" });
            return { lastValue: state.lastValue, nodeResults: { [node.id]: state.lastValue } };
          }
          const terminalContractFailure = error instanceof ContractViolationError || error instanceof BranchRoutingError || error instanceof NodeOutcomeError;
          const terminal = terminalContractFailure || attempt >= retry.maxAttempts || Boolean(signal?.aborted);
          // Diagnostics stay machine-readable, bounded, and value-free.
          const message = (error instanceof Error ? error.message : String(error)).slice(0, 2_000);
          const failureCode = terminalContractFailure ? (error as { code?: string }).code : undefined;
          const failureDiagnostics = terminalContractFailure ? (error as { diagnostics?: unknown[] }).diagnostics : undefined;
          if (terminal && !signal?.aborted && speculativeReads.has(node.id) && state.reviewRetry !== node.id &&
              (error instanceof AgentExecutionFailedError || (error instanceof ContractViolationError &&
                (error.code === "AGENT_OUTPUT_INVALID" || error.code === "AGENT_RESULT_MALFORMED")))) {
            const code = failureCode ?? "AGENT_EXECUTION_FAILED";
            emit("node.failed", { nodeType: node.type, error: message, code, step, attempt, terminal: false, deferredToReview: true });
            // Replace any prior iteration's result. The failed outcome, never
            // model-provided text, distinguishes this from a usable candidate.
            return {
              nodeResults: { [node.id]: null },
              nodeOutcomes: { [node.id]: createResultEnvelope("failed", {
                error: { code, message: "Review candidate unavailable.", retryable: true },
              }) },
            };
          }
          emit("node.failed", {
            nodeType: node.type,
            error: message,
            attempt,
            maxAttempts: retry.maxAttempts,
            terminal,
            step,
            ...(failureCode ? { code: failureCode } : {}),
            ...(Array.isArray(failureDiagnostics) && failureDiagnostics.length ? { diagnostics: failureDiagnostics } : {}),
          });
          if (terminal) throw error;
          const delayMs = retryDelay(retry, attempt, guardrails.maxNodeRetryBackoffMs);
          emit("node.retrying", { nodeType: node.type, attempt, nextAttempt: attempt + 1, maxAttempts: retry.maxAttempts, delayMs, reason: message });
          release();
          await abortableDelay(delayMs, signal);
        } finally {
          release();
        }
      }
      throw new Error(`Node "${node.id}" exhausted its retry budget`);
    });
  }

  for (const edge of definition.edges) {
    const source = nodesById.get(edge.source);
    if (source?.type === "condition" || edge.kind === "conditional") continue;
    const retryCandidate = reviewRetries.get(edge.source);
    if (retryCandidate) {
      (graph as { addConditionalEdges: (...args: unknown[]) => void }).addConditionalEdges(
        edge.source, (state: RuntimeState) => state.reviewRetry === retryCandidate ? "retry" : "continue",
        { retry: retryCandidate, continue: edge.target },
      );
      continue;
    }
    // Dynamic workflow node ids are not in the static StateGraph type map.
    (graph as { addEdge: (a: string, b: string) => void }).addEdge(edge.source, edge.target);
  }
  for (const node of definition.nodes.filter((candidate) => candidate.type === "condition" || candidate.type === "approval")) {
    const outgoing = definition.edges.filter((edge) => edge.source === node.id && edge.kind === "conditional");
    // A plain (non-conditional) edge out of an approval node already routes via the addEdge loop above.
    if (!outgoing.length) continue;
    const destinations: Record<string, string> = {};
    for (const edge of outgoing) destinations[edge.branchKey] = edge.target;
    (graph as { addConditionalEdges: (...args: unknown[]) => void }).addConditionalEdges(
      node.id,
      (state: RuntimeState) => state.branch ?? "__end__",
      { ...destinations, __end__: END }
    );
  }
  const input = definition.nodes.find((node) => node.type === "input");
  const output = definition.nodes.find((node) => node.type === "output");
  if (input) (graph as { addEdge: (a: string, b: string) => void }).addEdge(START, input.id);
  if (output) (graph as { addEdge: (a: string, b: string) => void }).addEdge(output.id, END);
  const compiled = graph.compile({ checkpointer: options.runId ? (options.checkpointer ?? new MemorySaver()) : undefined });
  return {
    graph: options.runId ? compiled.withConfig({ configurable: { thread_id: runId } }) : compiled,
    agentByNode: new Map(
      definition.nodes
        .filter((node) => node.type === "agent")
        .map((node) => [node.id, agentById.get((node.config as { agentId?: string | null }).agentId ?? "")])
    ),
    issues,
  };
}

function advanceWorkPackages(state: RuntimeState, packages: WorkflowWorkPackage[], nodeId: string): Partial<RuntimeState> {
  const progress = state.workPackageProgress;
  if (!progress) {
    const startIndex = packages.findIndex((item) => item.id === (state.input.startPackage ?? packages[0].id));
    const endIndex = packages.findIndex((item) => item.id === (state.input.endPackage ?? packages[packages.length - 1].id));
    if (startIndex < 0 || endIndex < startIndex) {
      throw new NodeOutcomeError(createResultEnvelope("blocked", { error: {
        code: "INVALID_WORK_PACKAGE_RANGE",
        message: "startPackage and endPackage must select an ordered range from the configured work packages.",
        retryable: false,
      } }), nodeId);
    }
    return {
      branch: "next_package",
      lastValue: { workPackage: packages[startIndex] },
      workPackageProgress: { current: packages[startIndex], endIndex, completed: [] },
    };
  }

  const receipt = coerceBranchCarrier(state.lastValue, "status") as {
    status?: unknown;
    workPackage?: unknown;
    blockers?: unknown;
    reason?: unknown;
    summary?: unknown;
  } | undefined;
  if (receipt?.status !== "completed" || receipt.workPackage !== progress.current.id) {
    const details: string[] = [];
    if (typeof receipt?.status === "string" && receipt.status.trim()) {
      details.push(`reported status: ${receipt.status.trim()}`);
    }
    if (Array.isArray(receipt?.blockers)) {
      const blockerText = receipt.blockers
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .slice(0, 3)
        .join("; ");
      if (blockerText) details.push(`blockers: ${blockerText}`);
    }
    if (typeof receipt?.reason === "string" && receipt.reason.trim()) {
      details.push(`reason: ${receipt.reason.trim()}`);
    } else if (typeof receipt?.summary === "string" && receipt.summary.trim() && details.length <= 1) {
      details.push(receipt.summary.trim().slice(0, 280));
    }
    const suffix = details.length > 0 ? ` (${details.join(" — ")})` : "";
    throw new NodeOutcomeError(createResultEnvelope("blocked", { error: {
      code: "WORK_PACKAGE_COMPLETION_UNVERIFIED",
      message: `Work package ${progress.current.id} did not return its completion receipt. The next package was not started.${suffix}`,
      retryable: true,
    } }), nodeId);
  }
  const completed = [...progress.completed, { id: progress.current.id, result: receipt }];
  const nextIndex = packages.findIndex((item) => item.id === progress.current.id) + 1;
  if (nextIndex > progress.endIndex) {
    return {
      branch: "packages_complete",
      lastValue: { status: "completed", workPackages: completed },
      workPackageProgress: { ...progress, completed },
    };
  }
  return {
    branch: "next_package",
    lastValue: { workPackage: packages[nextIndex], previousPackage: completed.at(-1) },
    workPackageProgress: { ...progress, current: packages[nextIndex], completed },
  };
}

function workPackageInstruction(progress?: WorkPackageProgress, instruction?: string): string | undefined {
  if (!progress) return instruction;
  const { id, promptPath } = progress.current;
  return `CURRENT WORK PACKAGE: ${id}. Its source prompt is ${promptPath}. Apply this stage only to ${id}, using the feature artifacts created for that package. Use prior packages as dependencies. The workflow itself schedules the next package.\n\n${instruction ?? ""}`;
}

export class WorkflowStepLimitError extends Error {
  constructor(public readonly limit: number) {
    super(`Workflow exceeded the server-owned ${limit}-step execution limit`);
    this.name = "WorkflowStepLimitError";
  }
}

/**
 * Fail-closed condition routing failure. Raised whenever the requested branch
 * is missing, malformed, not declared, incorrectly typed, ambiguous, or
 * otherwise unresolvable and no unknown/error route was declared. The runtime
 * never substitutes the first configured branch.
 */
export class BranchRoutingError extends Error {
  readonly code = BRANCH_ROUTING_ERROR_CODE;
  readonly nodeId: string;
  readonly reason: BranchRouteReason;
  readonly diagnostics: { code: string; message: string; path?: string }[];
  readonly envelope: NodeResultEnvelope;

  constructor(nodeId: string, resolution: { reason: BranchRouteReason }) {
    // Never include the requested value: it may carry model output or secrets.
    super(`${BRANCH_ROUTING_ERROR_CODE}: node "${nodeId}" could not resolve a declared branch (reason: ${resolution.reason})`);
    this.name = "BranchRoutingError";
    this.nodeId = nodeId;
    this.reason = resolution.reason;
    this.diagnostics = [{ code: BRANCH_ROUTING_ERROR_CODE, message: `branch resolution failed: ${resolution.reason}`, path: "$.branch" }];
    this.envelope = createResultEnvelope("unknown", {
      error: { code: BRANCH_ROUTING_ERROR_CODE, message: `Branch resolution failed (${resolution.reason})`, retryable: false },
      diagnostics: this.diagnostics,
    });
  }
}

/**
 * A node produced a deterministic structured outcome that terminates the run:
 * blocked execution, needs-human approval without an approval node, a typed
 * failure with no explicit route, or an invalid/policy/unknown envelope.
 * The envelope is preserved as the run's structured result.
 */
export class NodeOutcomeError extends Error {
  readonly code: string;
  readonly nodeId: string;
  readonly envelope: NodeResultEnvelope;
  readonly diagnostics: { code: string; message: string; path?: string }[];

  constructor(envelope: NodeResultEnvelope, nodeId: string) {
    const fallbackByStatus: Record<string, string> = {
      blocked: "NODE_BLOCKED",
      needs_human: "NEEDS_HUMAN",
      failed: "NODE_FAILED",
      validation_failed: "RESULT_VALIDATION_FAILED",
      policy_rejected: "RESULT_POLICY_REJECTED",
      unknown: "RESULT_UNKNOWN",
    };
    const code = envelope.error?.code ?? fallbackByStatus[envelope.status] ?? "NODE_FAILED";
    const message = envelope.error?.message ?? envelope.needsHuman?.reason ?? `Node "${nodeId}" produced a ${envelope.status} structured result`;
    super(`${code}: ${message}`.slice(0, 1_000));
    this.name = "NodeOutcomeError";
    this.code = code;
    this.nodeId = nodeId;
    // Preserve the producer's envelope; only attach a machine-readable error
    // code when the producer did not declare one.
    this.envelope = envelope.error ? envelope : { ...envelope, error: { code, message, retryable: false } };
    this.diagnostics = envelope.diagnostics ?? [{ code, message: `structured result status: ${envelope.status}`, path: "$.status" }];
  }
}

/** Enforce a node's declared input contract before execution. */
function enforceNodeInput(node: WorkflowNode, contract: NodeContract | undefined, carrier: unknown): void {
  if (!contract) return;
  if (contract.inputSchema) {
    const code = node.type === "tool" ? "TOOL_INPUT_INVALID" : node.type === "agent" ? "AGENT_INPUT_INVALID" : "NODE_INPUT_INVALID";
    enforceSchema(contract.inputSchema, carrier, { code, phase: "node input", nodeId: node.id });
  }
  enforcePayloadBound(carrier, contract.maxPayloadBytes, { nodeId: node.id, phase: "node input" });
}

/** Raw branch-carrier field lookup (no prose inference; strings only upstream). */
function branchCarrierField(value: Record<string, unknown>): unknown {
  return value.branch ?? value.branchKey ?? value.verdict ?? value.status ?? value.nextAction;
}

/** Identify the exhausted route that reached this gate, including checkpoints made before route resets. */
function approvedLoopRoute(definition: WorkflowDefinition, gateId: string, state: RuntimeState): string | undefined {
  const candidates = definition.archetypeConfig?.recursionGuards?.filter((guard) => {
    if (!guard.routeKey.includes("->") || (state.loopIterations?.[guard.routeKey] ?? 0) < (guard.maxIterations ?? 3)) return false;
    const parts = guard.routeKey.split("->").map((part) => part.trim());
    const conditionId = parts[0];
    const guardedBranch = parts[parts.length - 1];
    const condition = definition.nodes.find((node) => node.id === conditionId && node.type === "condition");
    const fallback = guard.fallbackBranch || "loop_limit_exceeded";
    if (!condition || state.branch !== fallback || state.nodeOutcomes?.[conditionId]?.branch !== fallback) return false;
    if (!definition.edges.some((edge) => edge.source === conditionId && edge.target === gateId
      && edge.kind === "conditional" && edge.branchKey === fallback)) return false;

    const config = condition.config as ConditionNodeConfig;
    const value = coerceBranchCarrier(state.lastValue, config.valueField);
    const carrier = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
    const fromValue = config.valueField ? carrier?.[config.valueField] : carrier && branchCarrierField(carrier);
    const requested = config.valueSource === "last_value"
      ? fromValue
      : state.input.branch ?? state.input.condition ?? state.input.branchKey ?? state.input.nextAction ?? fromValue;
    return requested === undefined || resolveBranchRoute(config, requested).branch === guardedBranch;
  });
  return candidates?.length === 1 ? candidates[0].routeKey : undefined;
}

export { coerceBranchCarrier } from "../runtime/execUtils";

function deliveryFromOutputSource(node: WorkflowNode, state: RuntimeState, definition: WorkflowDefinition) {
  if ((node.config as { inputMode?: string }).inputMode === "last_value") {
    return state.lastOutcome?.delivery;
  }
  const sources = definition.edges
    .filter((edge) => edge.target === node.id && state.nodeOutcomes?.[edge.source])
    .map((edge) => edge.source);
  const completed = [...new Set(sources)];
  return completed.length === 1 ? state.nodeOutcomes?.[completed[0]]?.delivery : undefined;
}

function selectNodeResults(
  results: Record<string, unknown> = {},
  nodeIds: readonly string[] = [],
): Record<string, unknown> {
  return Object.fromEntries(
    nodeIds.filter((id) => Object.hasOwn(results, id)).map((id) => [id, results[id]]),
  );
}

function valueForNode(node: WorkflowNode, state: RuntimeState, definition: WorkflowDefinition): unknown {
  if (node.type === "tool") {
    const nodeIds = (node.config as ToolNodeConfig).nodeResultIds;
    if (nodeIds?.length) return { nodeResults: selectNodeResults(state.nodeResults, nodeIds) };
  }
  // Routers in a loop must observe the immediately preceding value. Join nodes,
  // however, receive every completed predecessor keyed by stable node id.
  if (node.type === "condition" || node.type === "input" || node.type === "parallel_split" || node.type === "dynamic_fanout") return state.lastValue;
  const incomingEdges = definition.edges.filter((edge) => edge.target === node.id);
  // Output nodes can explicitly select the active route. This is needed for
  // workflows where gate nodes also point to the output, while ordinary output
  // nodes retain join semantics for parallel fan-in.
  if (node.type === "output" && (node.config as { inputMode?: string }).inputMode === "last_value") return state.lastValue;
  if (node.type === "agent") {
    const agentCfg = node.config as import("@multi-agent/types").AgentNodeConfig;
    if (
      agentCfg.inputMode === "last_value" ||
      (agentCfg.inputMode === undefined && (agentCfg.sessionMode === "node" || agentCfg.sessionMode === "shared"))
    ) {
      return state.lastValue;
    }
  }
  const incoming = incomingEdges.map((edge) => edge.source);
  if (incoming.length < 2 && node.type !== "parallel_join") return state.lastValue;
  const results = state.nodeResults ?? {};
  const branches = Object.fromEntries(
    incoming.filter((source) => Object.prototype.hasOwnProperty.call(results, source)).map((source) => [source, results[source]]),
  );
  if (node.type === "parallel_join") {
    return evaluateParallelJoinResult(node, incoming, results);
  }
  return Object.keys(branches).length > 1 ? { branches } : state.lastValue;
}

/** Parallel join carrier evaluation (exported for topology unit tests). */
export function evaluateParallelJoinResult(
  node: WorkflowNode,
  incoming: string[],
  results: Record<string, unknown>,
): { branches: Record<string, unknown>; failed?: Record<string, { code: string; message: string }>; timedOut?: string[]; partial: boolean } {
  const branches = Object.fromEntries(
    incoming.filter((source) => Object.prototype.hasOwnProperty.call(results, source)).map((source) => [source, results[source]]),
  );
  const joinConfig = node.config as { joinPolicy?: string; requiredBranchKeys?: string[]; branchTimeoutMs?: number };
  const joinPolicy = joinConfig.joinPolicy ?? "all_success";
  const required = joinConfig.requiredBranchKeys ?? incoming;
  const failed: Record<string, { code: string; message: string }> = {};
  const timedOut: string[] = [];
  const timeoutMs = typeof joinConfig.branchTimeoutMs === "number" && joinConfig.branchTimeoutMs > 0
    ? joinConfig.branchTimeoutMs
    : undefined;
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(results, key)) {
      // Without per-branch wall clocks at join barrier, missing required lanes
      // are attributed as timed out when branchTimeoutMs is configured; otherwise missing/failed.
      if (timeoutMs !== undefined) {
        timedOut.push(key);
        failed[key] = { code: "PARALLEL_BRANCH_TIMEOUT", message: `Required parallel branch "${key}" exceeded branchTimeoutMs (${timeoutMs}).` };
      } else {
        failed[key] = { code: "PARALLEL_BRANCH_MISSING", message: `Required parallel branch "${key}" did not complete.` };
      }
    }
  }
  const partial = Object.keys(failed).length > 0;
  if (joinPolicy === "all_success" && partial) {
    throw new NodeOutcomeError(createResultEnvelope("failed", {
      value: { branches, failed, timedOut, partial: true },
      error: { code: "PARALLEL_JOIN_FAILED", message: "Parallel join requires all_success but one or more branches failed.", retryable: false },
    }), node.id);
  }
  return {
    branches,
    ...(partial ? { failed, timedOut, partial: true as const } : { partial: false as const }),
  };
}

function resolveRetryPolicy(
  node: WorkflowNode,
  agents: Map<string, AgentRecord>,
  tools: Map<string, ToolRecord>,
  limits: { maxNodeRetryAttempts: number; maxNodeRetryBackoffMs: number },
): Required<NodeRetryPolicy> {
  const requested = node.retryPolicy;
  let eligible = false;
  if (node.type === "agent") {
    const agentId = (node.config as { agentId?: string | null }).agentId ?? "";
    const agent = agents.get(agentId);
    eligible = Boolean(agent && agent.backend.type !== "cli" && Array.isArray(agent.tools) && agent.tools.length === 0);
  } else if (node.type === "tool") {
    const toolId = (node.config as { toolId?: string | null }).toolId ?? "";
    const tool = tools.get(toolId);
    eligible = Boolean(tool && tool.impact === "read-only" && tool.metadata?.idempotent === true);
  }
  if (!requested || !eligible) return { maxAttempts: 1, backoffMs: 0, backoffMultiplier: 1 };
  return {
    maxAttempts: Math.max(1, Math.min(limits.maxNodeRetryAttempts, Math.floor(requested.maxAttempts))),
    backoffMs: Math.max(0, Math.min(limits.maxNodeRetryBackoffMs, Math.floor(requested.backoffMs))),
    backoffMultiplier: Math.max(1, Math.min(4, requested.backoffMultiplier ?? 2)),
  };
}

/**
 * Resolve effective step tools for ReAct injection:
 * - `activeTools` omitted ⇒ agent.tools ∩ registry ∩ enabled
 * - `activeTools: []` ⇒ no tools
 * - nonempty ⇒ that subset ∩ agent.tools ∩ registry ∩ enabled (never expands beyond agent allowlist)
 */
export function resolveAgentToolsForRuntime(
  agent: AgentRecord,
  registryTools: ToolRecord[] | undefined,
  activeTools?: string[]
): ToolRecord[] {
  if (!registryTools?.length) return [];
  const byId = new Map(registryTools.map((tool) => [tool.id, tool]));
  const allowed: string[] = [];
  for (const toolId of agent.tools ?? []) {
    const tool = byId.get(toolId);
    if (tool && tool.enabled !== false) allowed.push(toolId);
  }
  const selected =
    activeTools === undefined
      ? allowed
      : activeTools.length === 0
        ? []
        : activeTools.filter((id) => allowed.includes(id));
  const resolved: ToolRecord[] = [];
  for (const toolId of selected) {
    const tool = byId.get(toolId);
    if (tool && tool.enabled !== false) resolved.push(tool);
  }
  return resolved;
}

async function runAgentThroughRuntime(
  agent: AgentRecord,
  state: RuntimeState,
  meta: {
    runId: string;
    nodeId: string;
    workflowId: string;
    signal?: AbortSignal;
    runtime: Pick<AgentRuntime, "execute">;
    memoryAccess?: MemoryAccessContext;
    credentialPrincipal?: TrustedCredentialPrincipal;
    onShortTermUpdate: (update: ShortTermHistories) => void;
    onWorkingMemoryUpdate?: (updates: unknown[]) => void;
    onSessionUpdate?: (session: AgentSessionState) => void;
    onAgentEvent?: (event: AgentExecutionEvent) => void;
    onError?: (error: string) => void;
    toolRuntime?: AgentToolRuntime;
    resolvedTools?: ToolRecord[];
    nodeExecutionMode?: import("@multi-agent/types").AgentExecutionMode;
    nodeMaxToolSteps?: number;
    taskInstruction?: string;
    modelSettingsOverride?: import("@multi-agent/types").AgentModelSettings;
    activeTools?: string[];
    sessionMode?: import("@multi-agent/types").AgentSessionMode;
    sessionKey?: string;
    resumePromptMode?: import("@multi-agent/types").AgentResumePromptMode;
    resumeSession?: AgentSessionState;
    shortTermMemoryMaxTokens?: number;
    authorizedSkills?: import("@multi-agent/types").SkillRecord[];
    skillProvenance?: import("@multi-agent/types").InstructionProvenanceStatus;
    skillProvenanceItems?: Array<{
      id: string;
      slug: string;
      name: string;
      version: number;
      provenance: import("@multi-agent/types").InstructionProvenanceStatus;
      source: "studio";
    }>;
    workspaceInstructionsText?: string;
    workspaceInstructionsTruncated?: boolean;
    workspaceBinding?: { source: "workspace" | "agent_root" | "unbound"; workspaceId?: string | null };
    workspaceInstructionFiles?: import("@multi-agent/types").WorkspaceInstructionFile[];
    workspaceInstructionsProvenance?: import("@multi-agent/types").InstructionProvenanceStatus;
    contextWarnings?: string[];
  }
): Promise<unknown> {
  let lastContent: unknown;
  for await (const event of meta.runtime.execute({
    agent,
    input: state.lastValue ?? state.input,
    runId: meta.runId,
    nodeId: meta.nodeId,
    workflowId: meta.workflowId,
    signal: meta.signal,
    memoryAccess: meta.memoryAccess,
    credentialPrincipal: meta.credentialPrincipal,
    shortTermHistories: state.shortTermHistories ?? {},
    onShortTermUpdate: meta.onShortTermUpdate,
    onWorkingMemoryUpdate: meta.onWorkingMemoryUpdate,
    onSessionUpdate: meta.onSessionUpdate,
    onBackgroundEvent: meta.onAgentEvent,
    context: {
      memory: state.memory,
      branch: state.branch,
      previousOutput: state.lastValue,
      workflowInput: state.input,
      nodeResults: state.nodeResults ?? {},
      agentSessions: state.agentSessions ?? {},
    },
    // Preserve the immutable workflow input as first-class context. Node
    // handoffs intentionally use lastValue, but that value may be replaced by
    // a memory read, condition, or another agent's output.
    runtimeState: {
      workflowInput: state.input,
      ...(Object.keys(state.sharedMemory ?? {}).length ? { sharedMemory: state.sharedMemory } : {}),
      nodeResults: state.nodeResults ?? {},
    },
    handoffs: state.handoffs,
    workingMemory: state.workingMemory ?? {},
    toolRuntime: meta.toolRuntime,
    resolvedTools: meta.resolvedTools,
    nodeExecutionMode: meta.nodeExecutionMode,
    nodeMaxToolSteps: meta.nodeMaxToolSteps,
    taskInstruction: meta.taskInstruction,
    modelSettingsOverride: meta.modelSettingsOverride,
    activeTools: meta.activeTools,
    sessionMode: meta.sessionMode,
    sessionKey: meta.sessionKey,
    resumePromptMode: meta.resumePromptMode,
    resumeSession: meta.resumeSession,
    shortTermMemoryMaxTokens: meta.shortTermMemoryMaxTokens,
    authorizedSkills: meta.authorizedSkills,
    skillProvenance: meta.skillProvenance,
    skillProvenanceItems: meta.skillProvenanceItems,
    workspaceInstructionsText: meta.workspaceInstructionsText,
    workspaceInstructionsTruncated: meta.workspaceInstructionsTruncated,
    workspaceBinding: meta.workspaceBinding,
    workspaceInstructionFiles: meta.workspaceInstructionFiles,
    workspaceInstructionsProvenance: meta.workspaceInstructionsProvenance,
    contextWarnings: meta.contextWarnings,
    captureSession: true,
  })) {
    meta.onAgentEvent?.(event);
    if (event.type === "agent.completed" || event.type === "agent.output") {
      const payload = event.payload as { content?: unknown } | undefined;
      lastContent = payload && "content" in payload ? payload.content : event.payload;
    }
    if (event.type === "agent.failed") {
      const errorMsg = (event.payload as { error?: string })?.error ?? "Agent execution failed";
      meta.onError?.(errorMsg);
      throw new AgentExecutionFailedError(errorMsg);
    }
  }
  return lastContent;
}

export async function resolveStepSkillsAndWorkspace(params: {
  agent: AgentRecord;
  nodeConfig: AgentNodeConfig;
  options: Pick<CompileOptions, "credentialPrincipal" | "skills" | "tools" | "studioStore" | "taskId">;
  runId: string;
}): Promise<{
  authorizedSkills: import("@multi-agent/types").SkillRecord[];
  skillProvenance: import("@multi-agent/types").InstructionProvenanceStatus;
  skillProvenanceItems: Array<{
    id: string;
    slug: string;
    name: string;
    version: number;
    provenance: import("@multi-agent/types").InstructionProvenanceStatus;
    source: "studio";
  }>;
  workspaceInstructionsText?: string;
  workspaceInstructionsTruncated?: boolean;
  workspaceBinding: { source: "workspace" | "agent_root" | "unbound"; workspaceId?: string | null };
  workspaceInstructionFiles: import("@multi-agent/types").WorkspaceInstructionFile[];
  workspaceInstructionsProvenance: import("@multi-agent/types").InstructionProvenanceStatus;
  contextWarnings: string[];
}> {
  const { agent, nodeConfig, options } = params;
  const warnings: string[] = [];
  const callerTenantId = options.credentialPrincipal?.tenantId;
  const registrySkills = (options.skills ?? []).filter(
    (s) => s.isSystem === true || (Boolean(callerTenantId) && Boolean(s.tenantId) && s.tenantId === callerTenantId),
  );
  const effective = resolveEffectiveAgentStepConfig({
    agent,
    nodeConfig,
    registryTools: options.tools ?? [],
    registrySkills,
  });

  const authorizedSkills = effective.readSkillEnabled ? effective.skills : [];
  const skillProvenance: import("@multi-agent/types").InstructionProvenanceStatus =
    effective.skillIds.length === 0
      ? "disabled"
      : effective.readSkillEnabled
        ? "available_on_demand"
        : "not_loaded_by_backend";

  const registryById = new Map(registrySkills.map((s) => [s.id, s]));
  const effectiveSkillIdSet = new Set(effective.skillIds);
  const skillProvenanceItems: Array<{
    id: string;
    slug: string;
    name: string;
    version: number;
    provenance: import("@multi-agent/types").InstructionProvenanceStatus;
    source: "studio";
  }> = [];
  for (const skillId of agent.skills ?? []) {
    const skill = registryById.get(skillId);
    const active = effectiveSkillIdSet.has(skillId) && Boolean(skill && skill.enabled !== false);
    const itemProvenance: import("@multi-agent/types").InstructionProvenanceStatus = !active
      ? "disabled"
      : effective.readSkillEnabled
        ? "available_on_demand"
        : "not_loaded_by_backend";
    skillProvenanceItems.push({
      id: skill?.id ?? skillId,
      slug: skill?.slug ?? skillId,
      name: skill?.name ?? skillId,
      version: skill?.version ?? 1,
      provenance: itemProvenance,
      source: "studio",
    });
  }

  // Server-side workspace binding precedence:
  // 1. Run/task-bound workspace -> 2. Node-pinned workspaceId -> 3. Agent executionPolicy.workspaceRoot -> 4. Unbound
  const wantWorkspaceDiscovery =
    effective.includeWorkspaceInstructions || agent.backend.type === "cli";
  if (!wantWorkspaceDiscovery) {
    return {
      authorizedSkills,
      skillProvenance,
      skillProvenanceItems,
      workspaceBinding: { source: "unbound", workspaceId: null },
      workspaceInstructionFiles: [],
      workspaceInstructionsProvenance: "not_loaded_by_backend",
      contextWarnings: warnings,
    };
  }

  const { WorkspaceInstructionDiscoveryService } = await import("../studio/workspaceInstructionDiscoveryService");
  const studioPrincipal = options.credentialPrincipal
    ? { userId: options.credentialPrincipal.principalId, tenantId: options.credentialPrincipal.tenantId }
    : undefined;

  let workspaceBinding: { source: "workspace" | "agent_root" | "unbound"; workspaceId?: string | null } = {
    source: "unbound",
    workspaceId: null,
  };
  let files: import("@multi-agent/types").WorkspaceInstructionFile[] = [];
  let workspaceInstructionsText: string | undefined;
  let workspaceInstructionsTruncated = false;

  try {
    const discovery = new WorkspaceInstructionDiscoveryService(options.studioStore);
    let resolvedWorkspaceId: string | null | undefined;
    let resolvedProjectId: string | undefined;
    let explicitWorkspaceRejected = false;

    if (options.studioStore && studioPrincipal) {
      if (options.taskId) {
        const task = await options.studioStore.getTask(options.taskId, studioPrincipal);
        if (task) {
          resolvedProjectId = task.projectId;
          resolvedWorkspaceId = task.workspaceId ?? null;
        }
      }
      if (!resolvedWorkspaceId && !resolvedProjectId && nodeConfig.workspaceId) {
        const ws = await options.studioStore.getWorkspace(nodeConfig.workspaceId, studioPrincipal);
        if (!ws) {
          explicitWorkspaceRejected = true;
          warnings.push(`Pinned workspace "${nodeConfig.workspaceId}" is unavailable or belongs to another organization.`);
        } else {
          resolvedWorkspaceId = ws.id;
          resolvedProjectId = ws.projectId;
        }
      }
    } else if (nodeConfig.workspaceId) {
      explicitWorkspaceRejected = true;
      warnings.push(`Pinned workspace "${nodeConfig.workspaceId}" could not be verified without organization context.`);
    }

    if (resolvedWorkspaceId && options.studioStore && studioPrincipal) {
      workspaceBinding = { source: "workspace", workspaceId: resolvedWorkspaceId };
      if (agent.backend.type === "cli") {
        const result = await discovery.discoverWorkspace(resolvedWorkspaceId, studioPrincipal);
        files = result.files;
        warnings.push(...result.warnings);
      } else if (effective.includeWorkspaceInstructions) {
        const injectTargets = await discovery.resolveWorkspaceTargets(resolvedWorkspaceId, studioPrincipal);
        const injected = discovery.loadInjectedAgentsMd("workspace", injectTargets, studioPrincipal.tenantId, resolvedWorkspaceId);
        workspaceInstructionsText = injected.text || undefined;
        workspaceInstructionsTruncated = injected.truncated;
        files = injected.files;
        warnings.push(...injected.warnings);
      }
    } else if (resolvedProjectId && options.studioStore && studioPrincipal) {
      workspaceBinding = { source: "workspace", workspaceId: null };
      if (agent.backend.type === "cli") {
        const result = await discovery.discoverDefaultProjectWorkspace(resolvedProjectId, studioPrincipal);
        files = result.files;
        warnings.push(...result.warnings);
      } else if (effective.includeWorkspaceInstructions) {
        const injectTargets = await discovery.resolveDefaultProjectTargets(resolvedProjectId, studioPrincipal);
        const injected = discovery.loadInjectedAgentsMd("workspace", injectTargets, studioPrincipal.tenantId, null);
        workspaceInstructionsText = injected.text || undefined;
        workspaceInstructionsTruncated = injected.truncated;
        files = injected.files;
        warnings.push(...injected.warnings);
      }
    } else if (!explicitWorkspaceRejected && agent.executionPolicy?.workspaceRoot) {
      workspaceBinding = { source: "agent_root", workspaceId: null };
      const tenantForScan = studioPrincipal?.tenantId ?? callerTenantId ?? "";
      if (agent.backend.type === "cli") {
        const result = discovery.discoverAgentRoot(agent.executionPolicy.workspaceRoot, tenantForScan);
        files = result.files;
        warnings.push(...result.warnings);
      } else if (effective.includeWorkspaceInstructions) {
        const injected = discovery.loadInjectedAgentsMd(
          "agent_root",
          [{ repositoryName: "Workspace Root", rootDir: agent.executionPolicy.workspaceRoot, mode: "agent_root" }],
          tenantForScan,
        );
        workspaceInstructionsText = injected.text || undefined;
        workspaceInstructionsTruncated = injected.truncated;
        files = injected.files;
        warnings.push(...injected.warnings);
      }
    }
  } catch (err) {
    warnings.push(err instanceof Error ? err.message : "Workspace instruction discovery failed.");
  }

  const provider = ("provider" in agent.backend && agent.backend.provider)
    ? agent.backend.provider
    : agent.backend.type;
  const workspaceInstructionsProvenance: import("@multi-agent/types").InstructionProvenanceStatus =
    agent.backend.type === "cli"
      ? files.some((f) => f.discoveredForProviders.includes(provider))
        ? "auto_discovered_by_cli"
        : "not_loaded_by_backend"
      : workspaceInstructionsText
        ? "injected_by_studio"
        : "not_loaded_by_backend";

  return {
    authorizedSkills,
    skillProvenance,
    skillProvenanceItems,
    workspaceInstructionsText,
    workspaceInstructionsTruncated,
    workspaceBinding,
    workspaceInstructionFiles: files,
    workspaceInstructionsProvenance,
    contextWarnings: warnings,
  };
}

type WorkflowAgentCallMeta = Parameters<typeof runAgentThroughRuntime>[2];

async function runWorkflowAgentNode(
  options: CompileOptions,
  attribution: Omit<WorkflowConversationAttribution, "subgraphPath" | "tenantId">,
  agent: AgentRecord,
  state: RuntimeState,
  meta: WorkflowAgentCallMeta,
): Promise<unknown> {
  return executeWorkflowAgentWithCapture(
    options.conversationCoordinator,
    {
      ...attribution,
      subgraphPath: options.subgraphPath,
      tenantId: options.credentialPrincipal?.tenantId,
    },
    agent,
    {
      runId: meta.runId,
      conversationRunId: options.conversationRunId,
      nodeId: meta.nodeId,
      workflowId: meta.workflowId,
      sessionMode: meta.sessionMode,
      sessionKey: meta.sessionKey,
      taskInstruction: meta.taskInstruction,
      carrier: state.lastValue ?? state.input,
      signal: meta.signal,
    },
    {
      onSessionUpdate: meta.onSessionUpdate,
      onAgentEvent: meta.onAgentEvent
        ? (event) => { meta.onAgentEvent!(event as never); }
        : undefined,
      resumeSession: meta.resumeSession,
      shortTermHistories: state.shortTermHistories,
    },
    (hooks) => runAgentThroughRuntime(
      agent,
      {
        ...state,
        shortTermHistories: hooks.shortTermHistories ?? state.shortTermHistories,
      },
      {
        ...meta,
        onSessionUpdate: hooks.onSessionUpdate,
        onAgentEvent: hooks.onAgentEvent
          ? (event) => { hooks.onAgentEvent!(event as never); }
          : undefined,
        resumeSession: hooks.resumeSession,
      },
    ),
  );
}
