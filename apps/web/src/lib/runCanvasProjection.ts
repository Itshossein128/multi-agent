import { parseResultEnvelope, type RunEvent } from "@multi-agent/types";
import type {
  CanvasNodeLiveStatus,
  InvokedSkillView,
  NodeContextProvenanceView,
  NodeExecutionAttemptView,
  NodeExecutionView,
  NodeLiveTelemetry,
  NodeLlmUsageSummary,
  NodeToolCallView,
  RunCanvasProjectionApi,
  RunCanvasProjectionInput,
} from "../components/workflow/live/liveCanvas.types";
import { projectThinkingAttempts } from "./thinkingProjection";

const statuses: Record<string, CanvasNodeLiveStatus> = {
  "node.started": "running", "node.retrying": "running", "agent.started": "running", "llm.started": "running", "tool.started": "running",
  "node.completed": "completed", "agent.completed": "completed", "tool.completed": "completed",
  "node.failed": "failed", "agent.failed": "failed", "llm.failed": "failed", "tool.failed": "failed", "node.loop_limit_reached": "failed",
  "parallel.branch_failed": "failed", "subgraph.failed": "failed", "node.loop_iteration": "running",
  "parallel.branch_started": "running", "parallel.branch_completed": "completed",
  "subgraph.entered": "running", "subgraph.exited": "completed",
  "human_approval.requested": "waiting_human", "human_approval.rejection_halt": "failed", "branch.skipped": "skipped", "run.paused": "waiting_human",
};

const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting_for_human"]);
const TERMINAL_RUN_EVENTS = new Set(["run.completed", "run.failed", "run.cancelled"]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function extractUsageNumbers(usage: unknown): {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
} {
  const u = record(usage);
  const promptTokens =
    finiteNumber(u.promptTokens) ??
    finiteNumber(u.prompt_tokens) ??
    finiteNumber(u.inputTokens) ??
    finiteNumber(u.input_tokens);
  const completionTokens =
    finiteNumber(u.completionTokens) ??
    finiteNumber(u.completion_tokens) ??
    finiteNumber(u.outputTokens) ??
    finiteNumber(u.output_tokens);
  const explicitTotal =
    finiteNumber(u.totalTokens) ??
    finiteNumber(u.total_tokens);
  const totalTokens =
    explicitTotal ??
    (promptTokens !== undefined || completionTokens !== undefined
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined);
  return { promptTokens, completionTokens, totalTokens };
}

export interface TelemetryAccumulator {
  activeTools: Map<string, { name: string; toolId?: string }>;
  toolCallCount: number;
  isThinking: boolean;
  tokens: number;
  hasTokens: boolean;
  durationMs: number;
  hasDuration: boolean;
  model?: string;
  fanoutSummary?: { total: number; completed: number; failed: number };
}

function ensureTelemetry(map: Map<string, TelemetryAccumulator>, nodeId: string): TelemetryAccumulator {
  let acc = map.get(nodeId);
  if (!acc) {
    acc = {
      activeTools: new Map(),
      toolCallCount: 0,
      isThinking: false,
      tokens: 0,
      hasTokens: false,
      durationMs: 0,
      hasDuration: false,
    };
    map.set(nodeId, acc);
  }
  return acc;
}

export interface CanvasProjectionAccumulator {
  nodeStatus: Map<string, CanvasNodeLiveStatus>;
  nodeLifecycle: Set<string>;
  traversedEdgeIds: Set<string>;
  telemetryAccByNode: Map<string, TelemetryAccumulator>;
  iterationByNodeId: Record<string, { current: number; max: number; phase?: string }>;
  parallelBranchesBySplitId: Record<string, Array<{ branchKey: string; nodeId?: string; status: "pending" | "running" | "completed" | "failed" | "timed_out" }>>;
  subgraphFrames: Array<{ parentNodeId: string; workflowId: string; depth: number; status: "running" | "exited" | "failed" }>;
  swarmTerminationReason?: string;
  hasTerminalRunEvent: boolean;
}

export function createCanvasProjectionAccumulator(): CanvasProjectionAccumulator {
  return {
    nodeStatus: new Map(),
    nodeLifecycle: new Set(),
    traversedEdgeIds: new Set(),
    telemetryAccByNode: new Map(),
    iterationByNodeId: {},
    parallelBranchesBySplitId: {},
    subgraphFrames: [],
    hasTerminalRunEvent: false,
  };
}

export function cloneCanvasProjectionAccumulator(source: CanvasProjectionAccumulator): CanvasProjectionAccumulator {
  const telemetryAccByNode = new Map<string, TelemetryAccumulator>();
  for (const [id, acc] of source.telemetryAccByNode) {
    telemetryAccByNode.set(id, {
      ...acc,
      activeTools: new Map(acc.activeTools),
      ...(acc.fanoutSummary ? { fanoutSummary: { ...acc.fanoutSummary } } : {}),
    });
  }
  const iterationByNodeId: CanvasProjectionAccumulator["iterationByNodeId"] = {};
  for (const [id, value] of Object.entries(source.iterationByNodeId)) {
    iterationByNodeId[id] = { ...value };
  }
  const parallelBranchesBySplitId: CanvasProjectionAccumulator["parallelBranchesBySplitId"] = {};
  for (const [id, branches] of Object.entries(source.parallelBranchesBySplitId)) {
    parallelBranchesBySplitId[id] = branches.map((branch) => ({ ...branch }));
  }
  return {
    nodeStatus: new Map(source.nodeStatus),
    nodeLifecycle: new Set(source.nodeLifecycle),
    traversedEdgeIds: new Set(source.traversedEdgeIds),
    telemetryAccByNode,
    iterationByNodeId,
    parallelBranchesBySplitId,
    subgraphFrames: source.subgraphFrames.map((frame) => ({ ...frame })),
    swarmTerminationReason: source.swarmTerminationReason,
    hasTerminalRunEvent: source.hasTerminalRunEvent,
  };
}

export function applyCanvasProjectionEvent(accumulator: CanvasProjectionAccumulator, event: RunEvent): void {
  const { nodeStatus, nodeLifecycle, traversedEdgeIds, telemetryAccByNode, iterationByNodeId, parallelBranchesBySplitId, subgraphFrames } = accumulator;
  if (TERMINAL_RUN_EVENTS.has(event.type)) {
    accumulator.hasTerminalRunEvent = true;
  }
  const payload = event.payload ?? {};
  const nodeId = event.nodeId || (typeof payload.nodeId === "string" ? payload.nodeId : undefined);
  if (event.type === "edge.traversed" && typeof payload.edgeId === "string")
    traversedEdgeIds.add(payload.edgeId);
  if (nodeId && (event.type === "node.started" || event.type === "node.retrying")) {
    nodeLifecycle.add(nodeId);
    const acc = ensureTelemetry(telemetryAccByNode, nodeId);
    acc.activeTools.clear();
    acc.isThinking = false;
  }
  // Nested work completing does not complete its still-running enclosing node.
  const nestedCompletion = nodeId && nodeLifecycle.has(nodeId) && (event.type === "agent.completed" || event.type === "tool.completed");
  if (nodeId && statuses[event.type] && !nestedCompletion)
    nodeStatus.set(nodeId, statuses[event.type]);

  if (nodeId) {
    if (event.type === "tool.started") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const callId =
        typeof payload.toolCallId === "string"
          ? payload.toolCallId
          : typeof payload.callId === "string"
            ? payload.callId
            : event.id;
      const toolId = event.toolId ?? (typeof payload.toolId === "string" ? payload.toolId : undefined);
      const toolName =
        typeof payload.name === "string" && payload.name.trim()
          ? payload.name.trim()
          : typeof payload.toolName === "string" && payload.toolName.trim()
            ? payload.toolName.trim()
            : toolId ?? "tool";
      acc.activeTools.set(callId, { name: toolName, toolId });
      acc.toolCallCount += 1;
      acc.isThinking = false;
    } else if (event.type === "tool.completed" || event.type === "tool.failed") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const explicitId =
        typeof payload.toolCallId === "string"
          ? payload.toolCallId
          : typeof payload.callId === "string"
            ? payload.callId
            : undefined;
      if (explicitId && acc.activeTools.has(explicitId)) {
        acc.activeTools.delete(explicitId);
      } else if (event.parentEventId && acc.activeTools.has(event.parentEventId)) {
        acc.activeTools.delete(event.parentEventId);
      } else {
        const toolId = event.toolId ?? (typeof payload.toolId === "string" ? payload.toolId : undefined);
        const entries = [...acc.activeTools.entries()].reverse();
        const match =
          (toolId ? entries.find(([, entry]) => entry.toolId === toolId || entry.name === toolId) : undefined) ??
          entries[0];
        if (match) acc.activeTools.delete(match[0]);
      }
    } else if (event.type === "llm.completed") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const usage = extractUsageNumbers(payload.usage);
      if (usage.totalTokens !== undefined) {
        acc.tokens += usage.totalTokens;
        acc.hasTokens = true;
      }
      const duration = finiteNumber(payload.durationMs);
      if (duration !== undefined) {
        acc.durationMs += duration;
        acc.hasDuration = true;
      }
      if (typeof payload.model === "string" && payload.model.trim()) {
        acc.model = payload.model.trim();
      }
      acc.isThinking = false;
    } else if (event.type === "log" && payload.channel === "thinking") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const status = payload.thinkingStatus;
      if (status === "none" || payload.final === true) {
        acc.isThinking = false;
      } else {
        const chunk = payload.thoughts ?? payload.delta ?? payload.text ?? payload.content;
        if (typeof chunk === "string" && chunk.trim().length > 0) {
          acc.isThinking = true;
        }
      }
    } else if (
      event.type === "node.completed" ||
      event.type === "node.failed" ||
      event.type === "agent.completed" ||
      event.type === "agent.failed" ||
      event.type === "llm.failed"
    ) {
      const acc = telemetryAccByNode.get(nodeId);
      if (acc) {
        acc.isThinking = false;
        acc.activeTools.clear();
      }
    } else if (event.type === "fanout.started") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const total = finiteNumber(payload.totalItems) ?? finiteNumber(payload.total) ?? 0;
      acc.fanoutSummary = { total, completed: 0, failed: 0 };
      if (!nodeStatus.has(nodeId)) {
        nodeStatus.set(nodeId, "running");
      }
    } else if (event.type === "fanout.item_started") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const total = finiteNumber(payload.totalItems) ?? finiteNumber(payload.total) ?? 0;
      if (!acc.fanoutSummary) {
        acc.fanoutSummary = { total, completed: 0, failed: 0 };
      } else if (total > acc.fanoutSummary.total) {
        acc.fanoutSummary.total = total;
      }
    } else if (event.type === "fanout.item_completed") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      if (!acc.fanoutSummary) {
        acc.fanoutSummary = { total: 0, completed: 0, failed: 0 };
      }
      acc.fanoutSummary.completed += 1;
      const seen = acc.fanoutSummary.completed + acc.fanoutSummary.failed;
      if (seen > acc.fanoutSummary.total) acc.fanoutSummary.total = seen;
    } else if (event.type === "fanout.item_failed") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      if (!acc.fanoutSummary) {
        acc.fanoutSummary = { total: 0, completed: 0, failed: 0 };
      }
      acc.fanoutSummary.failed += 1;
      const seen = acc.fanoutSummary.completed + acc.fanoutSummary.failed;
      if (seen > acc.fanoutSummary.total) acc.fanoutSummary.total = seen;
    } else if (event.type === "fanout.completed") {
      const acc = ensureTelemetry(telemetryAccByNode, nodeId);
      const total = finiteNumber(payload.totalItems) ?? finiteNumber(payload.total) ?? acc.fanoutSummary?.total ?? 0;
      const completed = finiteNumber(payload.succeeded) ?? finiteNumber(payload.completed) ?? acc.fanoutSummary?.completed ?? 0;
      const failed = finiteNumber(payload.failed) ?? acc.fanoutSummary?.failed ?? 0;
      acc.fanoutSummary = { total, completed, failed };
      if (!nodeLifecycle.has(nodeId)) {
        nodeStatus.set(nodeId, failed > 0 && completed === 0 ? "failed" : "completed");
      }
    }
  }

  if (event.type === "node.loop_iteration" && nodeId) {
    iterationByNodeId[nodeId] = {
      current: Number(payload.current) || 0,
      max: Number(payload.max) || 0,
      ...(typeof payload.phase === "string" ? { phase: payload.phase } : {}),
    };
  }
  if (event.type === "node.loop_limit_reached" && typeof payload.terminationReason === "string") {
    accumulator.swarmTerminationReason = payload.terminationReason;
  }
  if (event.type.startsWith("parallel.branch_")) {
    const splitId = typeof payload.splitNodeId === "string" ? payload.splitNodeId : "unknown";
    const branchKey = typeof payload.branchKey === "string" ? payload.branchKey : nodeId ?? "branch";
    const status =
      event.type === "parallel.branch_started" ? "running" :
      event.type === "parallel.branch_completed" ? "completed" :
      event.type === "parallel.branch_failed" ? "failed" : "pending";
    const list = parallelBranchesBySplitId[splitId] ?? (parallelBranchesBySplitId[splitId] = []);
    const existing = list.find((entry) => entry.branchKey === branchKey);
    if (existing) existing.status = status;
    else list.push({ branchKey, nodeId: nodeId ?? undefined, status });
  }
  if (event.type.startsWith("subgraph.")) {
    const parentNodeId = typeof payload.parentNodeId === "string" ? payload.parentNodeId : nodeId ?? "subgraph";
    const workflowId = typeof payload.workflowId === "string" ? payload.workflowId : "";
    const depth = Number(payload.depth) || 0;
    const status = event.type === "subgraph.entered" ? "running" : event.type === "subgraph.exited" ? "exited" : "failed";
    const existing = subgraphFrames.find((frame) => frame.parentNodeId === parentNodeId && frame.workflowId === workflowId);
    if (existing) existing.status = status;
    else subgraphFrames.push({ parentNodeId, workflowId, depth, status });
  }
}

export function finalizeCanvasProjection(
  accumulator: CanvasProjectionAccumulator,
  options: { run?: RunCanvasProjectionInput["run"]; approvals?: RunCanvasProjectionInput["approvals"]; isHistorical?: boolean } = {},
): ReturnType<RunCanvasProjectionApi["projectRunCanvas"]> {
  const { run, approvals = [], isHistorical = false } = options;
  const nodeStatus = new Map(accumulator.nodeStatus);
  const waitingApprovalNodeIds = new Set<string>();
  const runActive = !accumulator.hasTerminalRunEvent &&
    (isHistorical || !run || ACTIVE_RUN_STATUSES.has(run.status));
  if (runActive && !isHistorical) {
    if (run?.status === "waiting_for_human" && run.currentNodeId)
      nodeStatus.set(run.currentNodeId, "waiting_human");
    for (const approval of approvals)
      if (approval.status === "requested") nodeStatus.set(approval.nodeId, "waiting_human");
  }
  for (const [id, status] of nodeStatus) {
    // Cancellation can end a run without a final event for each active node.
    if (!runActive && (status === "running" || status === "waiting_human"))
      nodeStatus.set(id, "stopped");
    else if (status === "waiting_human")
      waitingApprovalNodeIds.add(id);
  }

  const nodeTelemetry = new Map<string, NodeLiveTelemetry>();
  for (const [id, acc] of accumulator.telemetryAccByNode) {
    const isRunning = runActive && nodeStatus.get(id) === "running";
    const activeEntries = [...acc.activeTools.values()];
    const activeTool = isRunning && activeEntries.length > 0 ? activeEntries[activeEntries.length - 1].name : undefined;
    nodeTelemetry.set(id, {
      ...(activeTool ? { activeTool } : {}),
      toolCallCount: acc.toolCallCount,
      isThinking: isRunning && acc.isThinking,
      ...(acc.hasTokens ? { tokens: acc.tokens } : {}),
      ...(acc.hasDuration ? { durationMs: acc.durationMs } : {}),
      ...(acc.model ? { model: acc.model } : {}),
      ...(acc.fanoutSummary ? { fanoutSummary: { ...acc.fanoutSummary } } : {}),
    });
  }

  return {
    nodeStatus,
    traversedEdgeIds: new Set(accumulator.traversedEdgeIds),
    waitingApprovalNodeIds,
    topologyHints: {
      iterationByNodeId: { ...accumulator.iterationByNodeId },
      parallelBranchesBySplitId: Object.fromEntries(
        Object.entries(accumulator.parallelBranchesBySplitId).map(([id, branches]) => [id, branches.map((branch) => ({ ...branch }))]),
      ),
      subgraphFrames: accumulator.subgraphFrames.map((frame) => ({ ...frame })),
      ...(accumulator.swarmTerminationReason ? { swarmTerminationReason: accumulator.swarmTerminationReason } : {}),
    },
    nodeTelemetry,
    runActive,
  };
}

export const projectRunCanvas: RunCanvasProjectionApi["projectRunCanvas"] = ({ events, run, approvals = [], isHistorical = false }) => {
  const accumulator = createCanvasProjectionAccumulator();
  const sortedEvents = [...events].sort((a, b) => a.sequence - b.sequence);
  for (const event of sortedEvents) applyCanvasProjectionEvent(accumulator, event);
  return finalizeCanvasProjection(accumulator, { run, approvals, isHistorical });
};

// Stream content arrives through log/state/memory events. llm.completed is not
// decisive for the enclosing node; these events never invalidate graph status.
export const isStatusChangingEvent: RunCanvasProjectionApi["isStatusChangingEvent"] = type =>
  type in statuses || type === "edge.traversed" || type.startsWith("human_approval.") || type.startsWith("run.");

/** Events that update live canvas chrome or inline telemetry without reacting to every text chunk. */
export function isCanvasProjectionEvent(event: RunEvent): boolean {
  if (isStatusChangingEvent(event.type)) return true;
  if (event.type === "llm.completed") return true;
  if (event.type.startsWith("fanout.")) return true;
  if (event.type === "log" && event.payload?.channel === "thinking") return true;
  return false;
}

export const filterTrayEvents: RunCanvasProjectionApi["filterTrayEvents"] = (events, filter) =>
  events.filter(event => filter === "all" || (filter === "error" ? event.type.endsWith("failed") || event.type === "node.loop_limit_reached" : event.type.startsWith(`${filter}.`)));

export const edgeLiveStyle: RunCanvasProjectionApi["edgeLiveStyle"] = (_edge, traversed, runActive = true) => ({
  traversed,
  liveAnimated: traversed && runActive,
});

/** Include child events with explicit parent association and dynamic fan-out items; never cross unrelated node identities. */
export function selectNodeEvents(events: readonly RunEvent[], nodeId: string): RunEvent[] {
  const selected = new Set<string>();
  const fanoutPrefix = `${nodeId}:item:`;
  return [...events].sort((a, b) => a.sequence - b.sequence).filter(event => {
    const declaredNode = event.nodeId || event.payload.nodeId;
    const state = record(event.payload.state);
    const nodeEvidence = record(event.payload.nodeOutcomes)[nodeId] !== undefined || record(state.nodeOutcomes)[nodeId] !== undefined;
    const matchesDeclared =
      declaredNode === nodeId ||
      (typeof declaredNode === "string" && declaredNode.startsWith(fanoutPrefix));
    const matches = matchesDeclared || (!declaredNode && (nodeEvidence || (!!event.parentEventId && selected.has(event.parentEventId))));
    if (matches) selected.add(event.id);
    return matches;
  });
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("");
  const item = record(value);
  return typeof item.text === "string" ? item.text : typeof item.content === "string" ? item.content : "";
}

function parseContextProvenance(payload: Record<string, unknown>): NodeContextProvenanceView | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const ws = record(payload.workspaceInstructions);
  const sk = record(payload.skills);
  const binding = record(payload.workspaceBinding);
  const wsFiles = Array.isArray(ws.files) ? (ws.files as NodeContextProvenanceView["workspaceInstructions"]["files"]) : [];
  const skillItems = Array.isArray(sk.items) ? (sk.items as NodeContextProvenanceView["skills"]["items"]) : [];
  return {
    backendType: typeof payload.backendType === "string" ? payload.backendType : "unknown",
    provider: typeof payload.provider === "string" ? payload.provider : "unknown",
    executionMode: typeof payload.executionMode === "string" ? payload.executionMode : "single_turn",
    workspaceBinding: {
      source:
        binding.source === "workspace" || binding.source === "agent_root" || binding.source === "unbound"
          ? binding.source
          : "unbound",
      workspaceId: typeof binding.workspaceId === "string" ? binding.workspaceId : null,
    },
    workspaceInstructions: {
      provenance: (typeof ws.provenance === "string" ? ws.provenance : "not_loaded_by_backend") as NodeContextProvenanceView["workspaceInstructions"]["provenance"],
      byteSize: typeof ws.byteSize === "number" ? ws.byteSize : 0,
      tokenCount: typeof ws.tokenCount === "number" ? ws.tokenCount : 0,
      truncated: ws.truncated === true,
      files: wsFiles,
    },
    skills: {
      provenance: (typeof sk.provenance === "string" ? sk.provenance : "disabled") as NodeContextProvenanceView["skills"]["provenance"],
      catalogByteSize: typeof sk.catalogByteSize === "number" ? sk.catalogByteSize : 0,
      tokenCount: typeof sk.tokenCount === "number" ? sk.tokenCount : 0,
      truncated: sk.truncated === true,
      items: skillItems,
    },
    warnings: Array.isArray(payload.warnings)
      ? payload.warnings.filter((w): w is string => typeof w === "string")
      : [],
  };
}

function extractInvokedSkill(event: RunEvent): InvokedSkillView | undefined {
  if (event.type !== "tool.completed" && event.type !== "tool.failed") return undefined;
  const payload = record(event.payload);
  const isReadSkill =
    payload.toolName === "read_skill" ||
    event.toolId === "studio:read_skill" ||
    payload.toolId === "studio:read_skill";
  if (!isReadSkill) return undefined;
  const skill = record(payload.skill);
  const slug = typeof skill.slug === "string" ? skill.slug : "";
  if (!slug) return undefined;
  return {
    slug,
    ...(typeof skill.id === "string" ? { id: skill.id } : {}),
    ...(typeof skill.version === "number" ? { version: skill.version } : {}),
    ok: skill.ok !== undefined ? skill.ok === true : event.type === "tool.completed",
    toolCallId: typeof payload.toolCallId === "string" ? payload.toolCallId : event.id,
    sequence: event.sequence,
  };
}

export const buildNodeExecutionView: RunCanvasProjectionApi["buildNodeExecutionView"] = (nodeId, input, node) => {
  const events = selectNodeEvents(input.events, nodeId);
  const scopedEvents = events.map(event => event.nodeId ? event : { ...event, nodeId });
  const view: NodeExecutionView = {
    nodeId, liveStatus: projectRunCanvas({ ...input, events: scopedEvents }).nodeStatus.get(nodeId) ?? "idle",
    attemptCount: 0, attempts: [], streamText: "", thoughtsText: "", thinkingAttempts: [], toolCalls: [], invokedSkills: [], events,
    approval: input.approvals?.find(approval => approval.nodeId === nodeId && approval.status === "requested"),
    input: node?.type === "input" ? input.run?.input : undefined,
  };
  const invokedSkills: InvokedSkillView[] = [];
  const tools = new Map<string, NodeToolCallView>();
  const toolEventIds = new Map<string, string>();
  let promptTokensTotal = 0;
  let hasPromptTokens = false;
  let completionTokensTotal = 0;
  let hasCompletionTokens = false;
  let totalTokensTotal = 0;
  let hasTotalTokens = false;
  let llmDurationTotal = 0;
  let hasLlmDuration = false;
  let llmModel: string | undefined;

  const starts = [...input.events].sort((a, b) => a.sequence - b.sequence).filter(event => event.type === "node.started");
  const step = starts.findIndex(event => event.nodeId === nodeId);
  if (step >= 0) view.stepIndex = step + 1;
  for (const event of events) {
    const payload = event.payload;
    if (event.type === "node.started" || event.type === "node.retrying") {
      view.attemptCount++;
      view.completedAt = undefined;
      view.error = undefined;
      view.contractViolation = undefined;
      view.result = undefined;
    }
    if ((event.type === "node.started" || event.type === "agent.started" || event.type === "tool.started") && !view.startedAt) view.startedAt = event.timestamp;
    if (payload.input !== undefined && !event.type.startsWith("tool.")) view.input = payload.input;
    if (event.type === "node.started" && typeof payload.step === "number" && view.attemptCount === 1) view.stepIndex = payload.step;
    if (event.type === "node.completed" || (event.type === "node.failed" && payload.terminal !== false)) view.completedAt = event.timestamp;
    if (event.type.endsWith("failed") || event.type === "node.loop_limit_reached") {
      view.error = typeof payload.error === "string" ? payload.error : text(record(payload.error).message) || "Execution failed";
      if (payload.contractViolation !== undefined) view.contractViolation = payload.contractViolation;
      else if (payload.code || payload.diagnostics) view.contractViolation = { code: payload.code, diagnostics: payload.diagnostics };
    }
    if (event.type === "llm.completed") {
      const usage = extractUsageNumbers(payload.usage);
      if (usage.promptTokens !== undefined) {
        promptTokensTotal += usage.promptTokens;
        hasPromptTokens = true;
      }
      if (usage.completionTokens !== undefined) {
        completionTokensTotal += usage.completionTokens;
        hasCompletionTokens = true;
      }
      if (usage.totalTokens !== undefined) {
        totalTokensTotal += usage.totalTokens;
        hasTotalTokens = true;
      }
      const duration = finiteNumber(payload.durationMs);
      if (duration !== undefined) {
        llmDurationTotal += duration;
        hasLlmDuration = true;
      }
      if (typeof payload.model === "string" && payload.model.trim()) {
        llmModel = payload.model.trim();
      }
    }
    if (event.type.startsWith("tool.")) {
      const explicitId = typeof payload.toolCallId === "string" ? payload.toolCallId : typeof payload.callId === "string" ? payload.callId : undefined;
      const toolId = event.toolId ?? (typeof payload.toolId === "string" ? payload.toolId : undefined);
      const parentCall = event.parentEventId ? toolEventIds.get(event.parentEventId) : undefined;
      const active = [...tools.values()].reverse().find(call => call.status === "running" && call.toolId === toolId);
      const id = explicitId ?? parentCall ?? (event.type !== "tool.started" ? active?.id : undefined) ?? event.id;
      const call = tools.get(id) ?? { id, toolId, status: "unknown" };
      if (payload.arguments !== undefined || payload.input !== undefined) call.arguments = payload.arguments !== undefined ? payload.arguments : payload.input;
      if (event.type === "tool.started") { call.status = "running"; call.startedAt = event.timestamp; }
      if (event.type === "tool.completed" || event.type === "tool.failed") {
        call.status = event.type === "tool.completed" ? "completed" : "failed";
        call.completedAt = event.timestamp;
        call.result = payload.result !== undefined ? payload.result : payload.output;
        if (typeof payload.error === "string") call.error = payload.error;
        const invoked = extractInvokedSkill(event);
        if (invoked) invokedSkills.push(invoked);
      }
      tools.set(id, call); toolEventIds.set(event.id, id);
    } else if (event.type === "agent.context_resolved") {
      const parsed = parseContextProvenance(payload);
      if (parsed) view.contextProvenance = parsed;
    } else {
      const state = record(payload.state);
      const candidate = payload.result ?? payload.envelope ?? payload.outcome ?? record(payload.nodeOutcomes)[nodeId] ?? record(state.nodeOutcomes)[nodeId];
      const parsed = parseResultEnvelope(candidate);
      if (parsed.kind === "valid") view.result = parsed.envelope;
      else if (parsed.kind === "malformed") view.contractViolation = parsed.diagnostics;
    }
    if (event.type !== "agent.context_resolved" && (event.type === "log" || event.type.startsWith("agent.") || event.type.startsWith("llm."))) {
      const content = text(payload.delta ?? payload.chunk ?? payload.content ?? payload.text ?? payload.output);
      // Completion payloads are snapshots, not another copy of streamed chunks.
      if (event.type.endsWith("completed")) {
        if (content) view.streamText = content;
      } else view.streamText += content;
    }
  }
  const recordStopped = input.events.some((item) => item.type === "log" && item.payload.eventLimitReached === true);
  view.thinkingAttempts = projectThinkingAttempts(events, input.run?.status, recordStopped);
  view.thoughtsText = view.thinkingAttempts.length > 0 ? view.thinkingAttempts[view.thinkingAttempts.length - 1].text : "";
  view.toolCalls = [...tools.values()];
  view.toolCallCount = view.toolCalls.length;
  view.invokedSkills = invokedSkills;
  if (hasPromptTokens || hasCompletionTokens || hasTotalTokens || hasLlmDuration || llmModel) {
    const summary: NodeLlmUsageSummary = {
      ...(hasPromptTokens ? { promptTokens: promptTokensTotal } : {}),
      ...(hasCompletionTokens ? { completionTokens: completionTokensTotal } : {}),
      ...(hasTotalTokens ? { totalTokens: totalTokensTotal } : {}),
      ...(llmModel ? { model: llmModel } : {}),
      ...(hasLlmDuration ? { durationMs: llmDurationTotal } : {}),
    };
    view.llmUsage = summary;
  }
  if (view.startedAt && view.completedAt) {
    const duration = Date.parse(view.completedAt) - Date.parse(view.startedAt);
    if (Number.isFinite(duration)) view.durationMs = Math.max(0, duration);
  }
  view.attempts = partitionNodeAttempts(nodeId, events, input, node, recordStopped);
  view.activeAttemptNumber = view.attempts.at(-1)?.attempt;
  if (view.input === undefined) {
    const reconstructed = view.attempts.at(-1)?.input ?? reconstructRecordedInput(nodeId, input.events, node, input.run?.input);
    if (reconstructed !== undefined) view.input = reconstructed;
  }
  return view;
};

function lastValueBefore(events: readonly RunEvent[], sequence: number): unknown {
  let lastValue: unknown;
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (event.sequence >= sequence) break;
    if (event.type !== "log") continue;
    const data = record(event.payload.data);
    const values = record(data.values);
    if (values.lastValue !== undefined) lastValue = values.lastValue;
    else if (event.payload.lastValue !== undefined) lastValue = event.payload.lastValue;
  }
  return lastValue;
}

function reconstructRecordedInput(
  nodeId: string,
  events: readonly RunEvent[],
  node: import("@multi-agent/types").WorkflowNode | undefined,
  runInput: unknown,
  beforeSequence?: number,
): unknown {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const start = [...ordered].reverse().find((event) =>
    (event.nodeId === nodeId || event.payload.nodeId === nodeId)
    && (event.type === "node.started" || event.type === "node.retrying")
    && (beforeSequence === undefined || event.sequence <= beforeSequence),
  );
  if (!start) return node?.type === "input" ? runInput : undefined;
  const reconstructed = lastValueBefore(ordered, start.sequence);
  if (reconstructed !== undefined) return reconstructed;
  return node?.type === "input" ? runInput : undefined;
}

function isAttemptBoundary(event: RunEvent, hasOpenAttempt: boolean): boolean {
  if (event.type === "node.started" || event.type === "node.retrying") return true;
  return event.type === "node.loop_iteration" && !hasOpenAttempt;
}

function partitionNodeAttempts(
  nodeId: string,
  events: RunEvent[],
  input: import("../components/workflow/live/liveCanvas.types").RunCanvasProjectionInput,
  node: import("@multi-agent/types").WorkflowNode | undefined,
  recordStopped: boolean,
): NodeExecutionAttemptView[] {
  const buckets: RunEvent[][] = [];
  let open = false;
  for (const event of events) {
    if (isAttemptBoundary(event, open) || buckets.length === 0) {
      buckets.push([]);
      open = true;
    }
    buckets[buckets.length - 1]!.push(event);
    if (event.type === "node.completed" || event.type === "node.failed" || event.type === "node.loop_limit_reached") {
      open = false;
    }
  }
  return buckets
    .filter((bucket) => bucket.length > 0)
    .map((bucket, index) => {
      const attemptNumber = index + 1;
      const scopedThinking = projectThinkingAttempts(bucket, input.run?.status, recordStopped).at(-1);
      const thinkingAttempt = scopedThinking ? { ...scopedThinking, attempt: attemptNumber } : undefined;
      const isolated = buildAttemptView(nodeId, bucket, input, node, attemptNumber, thinkingAttempt);
      const start = bucket[0]!;
      const end = bucket[bucket.length - 1]!;
      const startEventIndex = Math.max(0, input.events.findIndex((event) => event.id === start.id));
      const endEventIndex = Math.max(startEventIndex, input.events.findIndex((event) => event.id === end.id));
      return {
        ...isolated,
        startEventIndex,
        endEventIndex,
        startSequence: start.sequence,
        endSequence: end.sequence,
      };
    });
}

function buildAttemptView(
  nodeId: string,
  events: RunEvent[],
  input: import("../components/workflow/live/liveCanvas.types").RunCanvasProjectionInput,
  node: import("@multi-agent/types").WorkflowNode | undefined,
  attempt: number,
  thinkingAttempt: import("../components/workflow/live/liveCanvas.types").ThinkingAttemptView | undefined,
): Omit<NodeExecutionAttemptView, "startEventIndex" | "endEventIndex" | "startSequence" | "endSequence"> {
  const scopedEvents = events.map((event) => (event.nodeId ? event : { ...event, nodeId }));
  const status = projectRunCanvas({ ...input, events: scopedEvents, isHistorical: input.isHistorical }).nodeStatus.get(nodeId) ?? "idle";
  let streamText = "";
  let startedAt: string | undefined;
  let completedAt: string | undefined;
  let stepIndex: number | undefined;
  let attemptInput: unknown = node?.type === "input" ? input.run?.input : undefined;
  let result: NodeExecutionAttemptView["result"];
  let error: string | undefined;
  let contractViolation: unknown;
  let routingBranch: string | undefined;
  const tools = new Map<string, NodeToolCallView>();
  const toolEventIds = new Map<string, string>();
  let contextProvenance: NodeContextProvenanceView | undefined;
  const invokedSkills: InvokedSkillView[] = [];
  let promptTokensTotal = 0;
  let hasPromptTokens = false;
  let completionTokensTotal = 0;
  let hasCompletionTokens = false;
  let totalTokensTotal = 0;
  let hasTotalTokens = false;
  let llmDurationTotal = 0;
  let hasLlmDuration = false;
  let llmModel: string | undefined;

  for (const event of events) {
    const payload = event.payload;
    if ((event.type === "node.started" || event.type === "agent.started" || event.type === "tool.started") && !startedAt) {
      startedAt = event.timestamp;
    }
    if (payload.input !== undefined && !event.type.startsWith("tool.")) attemptInput = payload.input;
    if (event.type === "node.started" && typeof payload.step === "number") stepIndex = payload.step;
  }
  if (attemptInput === undefined) {
    const startSequence = events.find((event) => event.type === "node.started" || event.type === "node.retrying")?.sequence;
    const reconstructed = reconstructRecordedInput(nodeId, input.events, node, input.run?.input, startSequence);
    if (reconstructed !== undefined) attemptInput = reconstructed;
  }
  for (const event of events) {
    const payload = event.payload;
    if (event.type === "node.completed" || (event.type === "node.failed" && payload.terminal !== false)) completedAt = event.timestamp;
    if (event.type.endsWith("failed") || event.type === "node.loop_limit_reached") {
      error = typeof payload.error === "string" ? payload.error : text(record(payload.error).message) || "Execution failed";
      if (payload.contractViolation !== undefined) contractViolation = payload.contractViolation;
      else if (payload.code || payload.diagnostics) contractViolation = { code: payload.code, diagnostics: payload.diagnostics };
    }
    if (event.type === "edge.traversed" && typeof payload.branchKey === "string") routingBranch = payload.branchKey;
    if (typeof payload.branch === "string" && payload.branch.trim()) routingBranch = payload.branch.trim();
    if (event.type === "llm.completed") {
      const usage = extractUsageNumbers(payload.usage);
      if (usage.promptTokens !== undefined) {
        promptTokensTotal += usage.promptTokens;
        hasPromptTokens = true;
      }
      if (usage.completionTokens !== undefined) {
        completionTokensTotal += usage.completionTokens;
        hasCompletionTokens = true;
      }
      if (usage.totalTokens !== undefined) {
        totalTokensTotal += usage.totalTokens;
        hasTotalTokens = true;
      }
      const duration = finiteNumber(payload.durationMs);
      if (duration !== undefined) {
        llmDurationTotal += duration;
        hasLlmDuration = true;
      }
      if (typeof payload.model === "string" && payload.model.trim()) llmModel = payload.model.trim();
    }
    if (event.type.startsWith("tool.")) {
      const explicitId = typeof payload.toolCallId === "string" ? payload.toolCallId : typeof payload.callId === "string" ? payload.callId : undefined;
      const toolId = event.toolId ?? (typeof payload.toolId === "string" ? payload.toolId : undefined);
      const parentCall = event.parentEventId ? toolEventIds.get(event.parentEventId) : undefined;
      const active = [...tools.values()].reverse().find((call) => call.status === "running" && call.toolId === toolId);
      const id = explicitId ?? parentCall ?? (event.type !== "tool.started" ? active?.id : undefined) ?? event.id;
      const call = tools.get(id) ?? { id, toolId, status: "unknown" as const };
      if (payload.arguments !== undefined || payload.input !== undefined) call.arguments = payload.arguments !== undefined ? payload.arguments : payload.input;
      if (event.type === "tool.started") {
        call.status = "running";
        call.startedAt = event.timestamp;
      }
      if (event.type === "tool.completed" || event.type === "tool.failed") {
        call.status = event.type === "tool.completed" ? "completed" : "failed";
        call.completedAt = event.timestamp;
        call.result = payload.result !== undefined ? payload.result : payload.output;
        if (typeof payload.error === "string") call.error = payload.error;
        const invoked = extractInvokedSkill(event);
        if (invoked) invokedSkills.push(invoked);
      }
      tools.set(id, call);
      toolEventIds.set(event.id, id);
    } else if (event.type === "agent.context_resolved") {
      const parsed = parseContextProvenance(payload);
      if (parsed) contextProvenance = parsed;
    } else {
      const state = record(payload.state);
      const candidate = payload.result ?? payload.envelope ?? payload.outcome ?? record(payload.nodeOutcomes)[nodeId] ?? record(state.nodeOutcomes)[nodeId];
      const parsed = parseResultEnvelope(candidate);
      if (parsed.kind === "valid") result = parsed.envelope;
      else if (parsed.kind === "malformed") contractViolation = parsed.diagnostics;
    }
    if (event.type !== "agent.context_resolved" && (event.type === "log" || event.type.startsWith("agent.") || event.type.startsWith("llm."))) {
      const content = text(payload.delta ?? payload.chunk ?? payload.content ?? payload.text ?? payload.output);
      if (event.type.endsWith("completed")) {
        if (content) streamText = content;
      } else streamText += content;
    }
  }

  const durationMs =
    startedAt && completedAt
      ? Math.max(0, Date.parse(completedAt) - Date.parse(startedAt))
      : undefined;
  const llmUsage =
    hasPromptTokens || hasCompletionTokens || hasTotalTokens || hasLlmDuration || llmModel
      ? {
          ...(hasPromptTokens ? { promptTokens: promptTokensTotal } : {}),
          ...(hasCompletionTokens ? { completionTokens: completionTokensTotal } : {}),
          ...(hasTotalTokens ? { totalTokens: totalTokensTotal } : {}),
          ...(llmModel ? { model: llmModel } : {}),
          ...(hasLlmDuration ? { durationMs: llmDurationTotal } : {}),
        }
      : undefined;

  return {
    attempt,
    status,
    ...(stepIndex !== undefined ? { stepIndex } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(durationMs !== undefined && Number.isFinite(durationMs) ? { durationMs } : {}),
    ...(attemptInput !== undefined ? { input: attemptInput } : {}),
    streamText,
    ...(thinkingAttempt ? { thinkingAttempt } : {}),
    toolCalls: [...tools.values()],
    ...(contextProvenance ? { contextProvenance } : {}),
    invokedSkills,
    ...(routingBranch ? { routingBranch } : {}),
    ...(llmUsage ? { llmUsage } : {}),
    ...(result ? { result } : {}),
    ...(error ? { error } : {}),
    ...(contractViolation !== undefined ? { contractViolation } : {}),
    approval: input.approvals?.find((approval) => approval.nodeId === nodeId && approval.status === "requested"),
    events,
  };
}
