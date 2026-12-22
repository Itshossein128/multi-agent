import type { BaseCheckpointSaver } from "@langchain/langgraph";
import {
  assertNoCredentials,
  enforcePayloadBound,
  enforceSchema,
  migrateNodeContract,
  validateAgainstSchema,
  type CheckpointIncompatibilityReason,
  type ConditionNodeConfig,
  type ForkRejectionCode,
  type NodeResultEnvelope,
  type RunCheckpointEntry,
  type ToolNodeConfig,
  type WorkflowDefinition,
  type WorkflowNode,
} from "@multi-agent/types";
import type { ShortTermHistories } from "../../../../src/agents/runtime/shortTermMemory";

type CheckpointTuple = NonNullable<Awaited<ReturnType<BaseCheckpointSaver["getTuple"]>>>;
type Checkpoint = CheckpointTuple["checkpoint"];
type CheckpointMetadata = NonNullable<CheckpointTuple["metadata"]>;

export interface RetryCheckpointResumeResult {
  resumed: true;
  sourceRunId: string;
  checkpointId: string;
  nextNodes: string[];
  completedNodeOutcomes: Record<string, NodeResultEnvelope>;
  priorStepCount: number;
}

export interface RetryCheckpointFallbackResult {
  resumed: false;
  reason:
    | "no_checkpoint"
    | "no_pending_nodes"
    | "at_input_node"
    | "workflow_topology_changed"
    | "clone_failed";
  error?: string;
}

export type RetryCheckpointResult = RetryCheckpointResumeResult | RetryCheckpointFallbackResult;

interface InspectableCompiledGraph {
  getState: (config: { configurable: { thread_id: string; checkpoint_id?: string } }) => Promise<{
    next?: unknown;
    values?: unknown;
  }>;
}

function scheduledNodes(state: { next?: unknown }): string[] {
  return Array.isArray(state.next)
    ? state.next.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
}

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null) return value;
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value)) as T;
    } catch {
      return value;
    }
  }
}

/**
 * Remap shortTermHistories keys whose first tuple element is `sourceRunId` so
 * the retried run reads and continues the prior run's short-term turn history.
 */
export function remapShortTermHistoriesRunId(
  histories: unknown,
  sourceRunId: string,
  targetRunId: string,
): ShortTermHistories | undefined {
  if (!histories || typeof histories !== "object" || Array.isArray(histories)) return undefined;
  const remapped: ShortTermHistories = {};
  for (const [key, entry] of Object.entries(histories as ShortTermHistories)) {
    let nextKey = key;
    try {
      const parsed = JSON.parse(key);
      if (Array.isArray(parsed) && parsed.length >= 2 && parsed[0] === sourceRunId) {
        parsed[0] = targetRunId;
        nextKey = JSON.stringify(parsed);
      }
    } catch {
      // Non-JSON custom key; keep as-is.
    }
    remapped[nextKey] = cloneValue(entry);
  }
  return remapped;
}

function extractCompletedNodeOutcomes(
  channelValues: Record<string, unknown> | undefined,
  nextNodes: readonly string[],
): Record<string, NodeResultEnvelope> {
  const outcomes = channelValues?.nodeOutcomes;
  if (!outcomes || typeof outcomes !== "object" || Array.isArray(outcomes)) return {};
  const nextSet = new Set(nextNodes);
  const completed: Record<string, NodeResultEnvelope> = {};
  for (const [nodeId, raw] of Object.entries(outcomes as Record<string, unknown>)) {
    if (nextSet.has(nodeId)) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const envelope = raw as NodeResultEnvelope;
    if (envelope.status === "failed" || envelope.status === "policy_rejected") continue;
    completed[nodeId] = cloneValue(envelope);
  }
  return completed;
}

/**
 * Inspect `sourceRunId`'s latest LangGraph checkpoint and, if it can safely
 * resume against `workflow`, clone it into `targetRunId` (clearing `__error__`
 * and `__interrupt__` writes) so `streamEvents(null, { thread_id: targetRunId })`
 * resumes directly at the failed/interrupted node(s).
 */
export async function cloneCheckpointForRetry(params: {
  checkpointer: BaseCheckpointSaver;
  sourceRunId: string;
  targetRunId: string;
  workflow: WorkflowDefinition;
  compiledGraph: InspectableCompiledGraph;
  sourceErrorCode?: string;
}): Promise<RetryCheckpointResult> {
  const { checkpointer, sourceRunId, targetRunId, workflow, compiledGraph, sourceErrorCode } = params;
  try {
    let tuple = await checkpointer.getTuple({ configurable: { thread_id: sourceRunId } });
    if (!tuple?.checkpoint) {
      return { resumed: false, reason: "no_checkpoint" };
    }

    let nextNodes = scheduledNodes(await compiledGraph.getState({ configurable: { thread_id: sourceRunId } }));
    let rerunReceiptProducer = false;
    const sequenceNode = workflow.nodes.find((node) => node.id === nextNodes[0] && node.type === "condition" &&
      (node.config as ConditionNodeConfig).workPackages);
    const parentId = tuple.parentConfig?.configurable?.checkpoint_id;
    if (sourceErrorCode === "WORK_PACKAGE_COMPLETION_UNVERIFIED" && nextNodes.length === 1 &&
        sequenceNode && typeof parentId === "string") {
      const parentConfig = { configurable: { thread_id: sourceRunId, checkpoint_id: parentId } };
      const parent = await checkpointer.getTuple(parentConfig);
      const parentNodes = scheduledNodes(await compiledGraph.getState(parentConfig));
      const producer = workflow.nodes.find((node) => node.id === parentNodes[0] && node.type === "agent");
      if (parent && parentNodes.length === 1 && producer && workflow.edges.some((edge) =>
        edge.source === producer.id && edge.target === sequenceNode.id && edge.kind === "normal"
      )) {
        // Replaying the sequence router alone would revalidate the same stale receipt.
        tuple = parent;
        nextNodes = parentNodes;
        rerunReceiptProducer = true;
      }
    }
    const deliveryVerifier = workflow.nodes.find((node) =>
      node.id === "node-verify-delivery-completion" && node.type === "tool");
    const capture = workflow.nodes.find((node) =>
      node.id === "node-capture-delivery-completion" && node.type === "memory");
    const producer = workflow.nodes.find((node) =>
      node.id === "node-stage8-knowledge-sync" && node.type === "agent");
    if (nextNodes.length === 1 && deliveryVerifier?.id === nextNodes[0] && capture && producer &&
        workflow.edges.some((edge) => edge.source === producer.id && edge.target === capture.id && edge.kind === "normal") &&
        workflow.edges.some((edge) => edge.source === capture.id && edge.target === deliveryVerifier.id && edge.kind === "normal")) {
      // A completion check cannot repair an incomplete receipt. Replay its
      // producer and the capture step, keeping the completed QA checkpoint.
      let previous = tuple.parentConfig;
      for (let depth = 0; depth < 4 && previous; depth++) {
        const checkpointId = previous.configurable?.checkpoint_id;
        if (typeof checkpointId !== "string") break;
        const config = { configurable: { thread_id: sourceRunId, checkpoint_id: checkpointId } };
        const candidate = await checkpointer.getTuple(config);
        if (!candidate) break;
        const pending = scheduledNodes(await compiledGraph.getState(config));
        if (pending.length === 1 && pending[0] === producer.id) {
          tuple = candidate;
          nextNodes = pending;
          rerunReceiptProducer = true;
          break;
        }
        previous = candidate.parentConfig;
      }
    }

    if (nextNodes.length === 0) {
      return { resumed: false, reason: "no_pending_nodes" };
    }

    const validNodeIds = new Set(workflow.nodes.map((node) => node.id));
    if (!nextNodes.every((nodeId) => validNodeIds.has(nodeId))) {
      return { resumed: false, reason: "workflow_topology_changed" };
    }

    // If nothing after the input node has run yet, starting fresh is identical and cleaner.
    const inputNodeIds = new Set(workflow.nodes.filter((node) => node.type === "input").map((node) => node.id));
    const step = typeof tuple.metadata?.step === "number" ? tuple.metadata.step : 0;
    if (step < 0 || nextNodes.every((nodeId) => inputNodeIds.has(nodeId))) {
      return { resumed: false, reason: "at_input_node" };
    }

    const clonedChannelValues = cloneValue(
      (tuple.checkpoint.channel_values ?? {}) as Record<string, unknown>,
    );
    const remappedHistories = remapShortTermHistoriesRunId(
      clonedChannelValues.shortTermHistories,
      sourceRunId,
      targetRunId,
    );
    if (remappedHistories) {
      clonedChannelValues.shortTermHistories = remappedHistories;
    }

    const clonedCheckpoint: Checkpoint = {
      ...cloneValue(tuple.checkpoint),
      channel_values: clonedChannelValues,
    };

    const metadata: CheckpointMetadata = tuple.metadata
      ? cloneValue(tuple.metadata)
      : { source: "loop", step: Math.max(0, step), parents: {} };

    const targetConfig = await checkpointer.put(
      { configurable: { thread_id: targetRunId, checkpoint_ns: "" } },
      clonedCheckpoint,
      metadata,
      clonedCheckpoint.channel_versions ?? {},
    );

    // Preserve completed sibling writes from the interrupted superstep, while
    // dropping `__error__` (failed task marker) and `__interrupt__` (stale pause).
    if (!rerunReceiptProducer && Array.isArray(tuple.pendingWrites) && tuple.pendingWrites.length > 0) {
      const writesByTask = new Map<string, Array<[string, unknown]>>();
      for (const [taskId, channel, value] of tuple.pendingWrites) {
        if (channel === "__error__" || channel === "__interrupt__") continue;
        const list = writesByTask.get(taskId) ?? [];
        list.push([channel, cloneValue(value)]);
        writesByTask.set(taskId, list);
      }
      for (const [taskId, writes] of writesByTask) {
        await checkpointer.putWrites(targetConfig, writes, taskId);
      }
    }

    const completedNodeOutcomes = extractCompletedNodeOutcomes(clonedChannelValues, nextNodes);
    const priorStepCount = Math.max(Object.keys(completedNodeOutcomes).length, Math.max(0, step));

    return {
      resumed: true,
      sourceRunId,
      checkpointId: clonedCheckpoint.id,
      nextNodes,
      completedNodeOutcomes,
      priorStepCount,
    };
  } catch (error) {
    return {
      resumed: false,
      reason: "clone_failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export class ForkCheckpointError extends Error {
  constructor(
    public readonly code: ForkRejectionCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ForkCheckpointError";
  }
}

export interface ForkCheckpointCloneResult {
  checkpointId: string;
  nextNodes: string[];
  completedNodeOutcomes: Record<string, NodeResultEnvelope>;
  priorStepCount: number;
  nodeId: string;
  attempt: number;
  nodeLabel: string;
}

function nodeLabel(node: WorkflowNode | undefined, fallback: string): string {
  const label = node && typeof (node.config as { label?: unknown }).label === "string"
    ? String((node.config as { label?: string }).label).trim()
    : "";
  return label || fallback;
}

function incomingBoundary(workflow: WorkflowDefinition, nodeId: string): string {
  return workflow.edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => `${edge.source}->${edge.target}:${edge.kind}:${edge.branchKey ?? ""}`)
    .sort()
    .join("|");
}

function evaluateTopologyCompatibility(
  live: WorkflowDefinition,
  snapshot: WorkflowDefinition | undefined,
  nodeId: string,
  nextNodes: readonly string[],
  completedNodeIds: readonly string[],
): { compatible: boolean; reason?: CheckpointIncompatibilityReason; message?: string } {
  const liveNode = live.nodes.find((node) => node.id === nodeId);
  const snapshotNode = snapshot?.nodes.find((node) => node.id === nodeId);
  if (!liveNode) {
    return { compatible: false, reason: "node_removed", message: `Step "${nodeId}" is no longer present in the saved workflow.` };
  }
  if (snapshotNode && snapshotNode.type !== liveNode.type) {
    return { compatible: false, reason: "node_type_changed", message: `Step "${nodeId}" changed type since this run executed.` };
  }
  const liveIds = new Set(live.nodes.map((node) => node.id));
  if (!nextNodes.every((id) => liveIds.has(id))) {
    return { compatible: false, reason: "workflow_topology_changed", message: "Scheduled next steps from this checkpoint no longer exist in the saved workflow." };
  }
  const required = (liveNode.config as ToolNodeConfig).nodeResultIds ?? [];
  if (required.some((id) => !liveIds.has(id) || (completedNodeIds.length > 0 && !completedNodeIds.includes(id) && id !== nodeId))) {
    return { compatible: false, reason: "upstream_boundary_changed", message: "Required upstream results for this step are missing or unreachable." };
  }
  if (snapshot && incomingBoundary(snapshot, nodeId) !== incomingBoundary(live, nodeId)) {
    return { compatible: false, reason: "upstream_boundary_changed", message: "Incoming connections around this fork step changed since the parent run executed." };
  }
  return { compatible: true };
}

async function collectCheckpointTuples(checkpointer: BaseCheckpointSaver, runId: string) {
  const tuples: CheckpointTuple[] = [];
  const iterable = checkpointer.list({ configurable: { thread_id: runId } }) as AsyncIterable<CheckpointTuple>;
  for await (const tuple of iterable) {
    if (tuple?.checkpoint) tuples.push(tuple);
  }
  return tuples.reverse();
}

export async function listForkableCheckpoints(params: {
  checkpointer: BaseCheckpointSaver;
  sourceRunId: string;
  liveWorkflow: WorkflowDefinition;
  snapshotWorkflow?: WorkflowDefinition;
  compiledGraph: InspectableCompiledGraph;
  redactPreview: (value: unknown) => unknown;
}): Promise<RunCheckpointEntry[]> {
  const { checkpointer, sourceRunId, liveWorkflow, snapshotWorkflow, compiledGraph, redactPreview } = params;
  const tuples = await collectCheckpointTuples(checkpointer, sourceRunId);
  const attempts = new Map<string, number>();
  const entries: RunCheckpointEntry[] = [];
  for (const tuple of tuples) {
    const checkpointId = String(tuple.checkpoint.id ?? tuple.config?.configurable?.checkpoint_id ?? "");
    if (!checkpointId) continue;
    let nextNodes: string[] = [];
    try {
      nextNodes = scheduledNodes(await compiledGraph.getState({
        configurable: { thread_id: sourceRunId, checkpoint_id: checkpointId },
      }));
    } catch {
      continue;
    }
    const nodeId = nextNodes[0];
    if (!nodeId) continue;
    const attempt = (attempts.get(nodeId) ?? 0) + 1;
    attempts.set(nodeId, attempt);
    const channelValues = (tuple.checkpoint.channel_values ?? {}) as Record<string, unknown>;
    const completedNodeIds = Object.keys(extractCompletedNodeOutcomes(channelValues, nextNodes));
    const liveNode = liveWorkflow.nodes.find((node) => node.id === nodeId) ?? snapshotWorkflow?.nodes.find((node) => node.id === nodeId);
    const compatibility = evaluateTopologyCompatibility(liveWorkflow, snapshotWorkflow, nodeId, nextNodes, completedNodeIds);
    const step = typeof tuple.metadata?.step === "number" ? tuple.metadata.step : 0;
    entries.push({
      checkpointId,
      nodeId,
      nodeLabel: nodeLabel(liveNode, nodeId),
      nodeType: liveNode?.type ?? "agent",
      attempt,
      step,
      createdAt: typeof tuple.checkpoint.ts === "string" ? tuple.checkpoint.ts : undefined,
      completedNodeIds,
      compatible: compatibility.compatible,
      ...(compatibility.reason ? { incompatibilityReason: compatibility.reason } : {}),
      ...(compatibility.message ? { incompatibilityMessage: compatibility.message } : {}),
      entryInputPreview: redactPreview(channelValues.lastValue ?? channelValues.input ?? null),
    });
  }
  return entries;
}

export async function assertCheckpointForkable(params: {
  checkpointer: BaseCheckpointSaver;
  sourceRunId: string;
  checkpointId?: string;
  nodeId: string;
  attempt?: number;
  liveWorkflow: WorkflowDefinition;
  snapshotWorkflow?: WorkflowDefinition;
  compiledGraph: InspectableCompiledGraph;
  entryPayloadOverride?: unknown;
}): Promise<{ match: RunCheckpointEntry; tuple: CheckpointTuple }> {
  const { checkpointer, sourceRunId, liveWorkflow, snapshotWorkflow, compiledGraph } = params;
  const listed = await listForkableCheckpoints({
    checkpointer,
    sourceRunId,
    liveWorkflow,
    snapshotWorkflow,
    compiledGraph,
    redactPreview: (value) => value,
  });
  const match = params.checkpointId
    ? listed.find((entry) => entry.checkpointId === params.checkpointId)
    : listed.filter((entry) => entry.nodeId === params.nodeId && (params.attempt ? entry.attempt === params.attempt : true)).at(-1);
  if (!match) {
    throw new ForkCheckpointError("CHECKPOINT_MISSING", "No persisted checkpoint was found for this step.", {
      reason: "CHECKPOINT_MISSING",
      recoveryActions: ["restart_from_start", "test_this_step"],
    });
  }
  if (match.nodeId !== params.nodeId) {
    throw new ForkCheckpointError("CHECKPOINT_MISSING", "The selected checkpoint does not belong to this step.", {
      reason: "CHECKPOINT_MISSING",
      recoveryActions: ["restart_from_start", "test_this_step"],
    });
  }
  if (!match.compatible) {
    throw new ForkCheckpointError("WORKFLOW_TOPOLOGY_CHANGED", match.incompatibilityMessage ?? "The workflow topology changed around this fork boundary.", {
      reason: match.incompatibilityReason ?? "workflow_topology_changed",
      recoveryActions: ["restart_from_start", "test_this_step"],
    });
  }
  if (params.entryPayloadOverride !== undefined) {
    try {
      assertNoCredentials(params.entryPayloadOverride);
    } catch (error) {
      throw new ForkCheckpointError("FORK_ENTRY_CONTRACT_VIOLATION", error instanceof Error ? error.message : "Entry payload override contains credentials.", {
        diagnostics: [],
      });
    }
    const liveNode = liveWorkflow.nodes.find((node) => node.id === params.nodeId);
    const contract = migrateNodeContract(liveNode?.contract);
    if (contract?.maxPayloadBytes !== undefined) {
      try {
        enforcePayloadBound(params.entryPayloadOverride, contract.maxPayloadBytes, { nodeId: params.nodeId, phase: "input" });
      } catch (error) {
        throw new ForkCheckpointError("FORK_ENTRY_CONTRACT_VIOLATION", error instanceof Error ? error.message : "Entry payload override exceeds the declared bound.", {
          diagnostics: (error as { diagnostics?: unknown }).diagnostics ?? [],
        });
      }
    }
    if (contract?.inputSchema) {
      try {
        enforceSchema(contract.inputSchema, params.entryPayloadOverride, {
          code: "FORK_ENTRY_CONTRACT_VIOLATION",
          phase: "fork input",
          nodeId: params.nodeId,
        });
      } catch (error) {
        const result = validateAgainstSchema(contract.inputSchema, params.entryPayloadOverride);
        throw new ForkCheckpointError("FORK_ENTRY_CONTRACT_VIOLATION", "Entry payload override failed the step contract.", {
          diagnostics: (error as { diagnostics?: unknown }).diagnostics ?? result.issues,
        });
      }
    }
  }

  const tuple = await checkpointer.getTuple({
    configurable: { thread_id: sourceRunId, checkpoint_id: match.checkpointId },
  });
  if (!tuple?.checkpoint) {
    throw new ForkCheckpointError("CHECKPOINT_EXPIRED", "The selected checkpoint is no longer readable.", {
      reason: "CHECKPOINT_EXPIRED",
      recoveryActions: ["restart_from_start", "test_this_step"],
    });
  }
  return { match, tuple };
}

export async function cloneCheckpointForFork(params: {
  checkpointer: BaseCheckpointSaver;
  sourceRunId: string;
  targetRunId: string;
  checkpointId?: string;
  nodeId: string;
  attempt?: number;
  liveWorkflow: WorkflowDefinition;
  snapshotWorkflow?: WorkflowDefinition;
  compiledGraph: InspectableCompiledGraph;
  entryPayloadOverride?: unknown;
}): Promise<ForkCheckpointCloneResult> {
  const { checkpointer, sourceRunId, targetRunId, liveWorkflow, compiledGraph } = params;
  const { match, tuple } = await assertCheckpointForkable(params);

  const nextNodes = scheduledNodes(await compiledGraph.getState({
    configurable: { thread_id: sourceRunId, checkpoint_id: match.checkpointId },
  }));
  const clonedChannelValues = cloneValue((tuple.checkpoint.channel_values ?? {}) as Record<string, unknown>);
  if (params.entryPayloadOverride !== undefined) {
    clonedChannelValues.lastValue = cloneValue(params.entryPayloadOverride);
    const liveNode = liveWorkflow.nodes.find((node) => node.id === params.nodeId);
    if (liveNode?.type === "input") clonedChannelValues.input = cloneValue(params.entryPayloadOverride);
  }
  const remappedHistories = remapShortTermHistoriesRunId(clonedChannelValues.shortTermHistories, sourceRunId, targetRunId);
  if (remappedHistories) clonedChannelValues.shortTermHistories = remappedHistories;

  const completedNodeOutcomes = extractCompletedNodeOutcomes(clonedChannelValues, nextNodes);
  const approvedGateNodeId = typeof clonedChannelValues.approvedGateNodeId === "string" ? clonedChannelValues.approvedGateNodeId : undefined;
  if (!approvedGateNodeId || !Object.prototype.hasOwnProperty.call(completedNodeOutcomes, approvedGateNodeId)) {
    clonedChannelValues.humanApproval = undefined;
    clonedChannelValues.approvedGateNodeId = undefined;
  }

  if (clonedChannelValues.agentSessions && typeof clonedChannelValues.agentSessions === "object" && !Array.isArray(clonedChannelValues.agentSessions)) {
    const sessions = { ...(clonedChannelValues.agentSessions as Record<string, unknown>) };
    for (const key of Object.keys(sessions)) {
      if (key === params.nodeId || !completedNodeOutcomes[key]) delete sessions[key];
    }
    clonedChannelValues.agentSessions = sessions;
  }

  const clonedCheckpoint: Checkpoint = {
    ...cloneValue(tuple.checkpoint),
    channel_values: clonedChannelValues,
  };
  const metadata: CheckpointMetadata = tuple.metadata
    ? cloneValue(tuple.metadata)
    : { source: "loop", step: Math.max(0, match.step), parents: {} };
  const targetConfig = await checkpointer.put(
    { configurable: { thread_id: targetRunId, checkpoint_ns: "" } },
    clonedCheckpoint,
    metadata,
    clonedCheckpoint.channel_versions ?? {},
  );
  if (Array.isArray(tuple.pendingWrites) && tuple.pendingWrites.length > 0) {
    const writesByTask = new Map<string, Array<[string, unknown]>>();
    for (const [taskId, channel, value] of tuple.pendingWrites) {
      if (channel === "__error__" || channel === "__interrupt__") continue;
      const list = writesByTask.get(taskId) ?? [];
      list.push([channel, cloneValue(value)]);
      writesByTask.set(taskId, list);
    }
    for (const [taskId, writes] of writesByTask) {
      await checkpointer.putWrites(targetConfig, writes, taskId);
    }
  }

  return {
    checkpointId: match.checkpointId,
    nextNodes: nextNodes.length ? nextNodes : [params.nodeId],
    completedNodeOutcomes,
    priorStepCount: Math.max(Object.keys(completedNodeOutcomes).length, Math.max(0, match.step)),
    nodeId: match.nodeId,
    attempt: match.attempt,
    nodeLabel: match.nodeLabel,
  };
}
