/**
 * UI Contracts: In-Canvas Live Execution & Observability
 *
 * Boundaries between WorkflowEditor Live mode, React Flow projection,
 * useRunStore / runService, and overlay components (inspector, tray, approvals).
 */

import type {
  AgentRecord,
  ApprovalRequest,
  ToolRecord,
  InstructionProvenanceStatus,
  NodeResultEnvelope,
  Run,
  RunEvent,
  RunStatus,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
} from "@multi-agent/types";

export type ReplaySpeed = 0.5 | 1 | 2 | 4;

/** Studio editor operator mode (FR-001). */
export type EditorMode = "design" | "live";

/** Reduced per-node status for canvas chrome (FR-007). */
export type CanvasNodeLiveStatus =
  | "idle"
  | "running"
  | "stopped"
  | "waiting_human"
  | "completed"
  | "failed"
  | "skipped";

/** Compact tray event filter (FR-011). */
export type LiveTrayEventFilter = "all" | "node" | "error" | "tool";

/** SSE / attachment health mirrored from run event stream. */
export type LiveStreamStatus = "connecting" | "live" | "error" | "closed";

/**
 * Studio deep-link query contract for `/o/{orgSlug}/org`.
 * `runId` present ⇒ Live mode (research Decision 1 / 7).
 */
export interface StudioLiveQuery {
  workflowId?: string;
  runId?: string;
  focusNode?: string;
}

/** Projection input: authoritative events + optional run header. */
export interface RunCanvasProjectionInput {
  events: readonly RunEvent[];
  run?: Run | null;
  approvals?: readonly ApprovalRequest[];
  /** When true, waiting_human / runActive are derived strictly from prefix events. */
  isHistorical?: boolean;
}

/** Topology Live chrome hints (feature 014 FR-016). */
export interface TopologyLiveProjectionHints {
  iterationByNodeId?: Record<string, { current: number; max: number; phase?: string }>;
  parallelBranchesBySplitId?: Record<
    string,
    Array<{ branchKey: string; nodeId?: string; status: "pending" | "running" | "completed" | "failed" | "timed_out" }>
  >;
  subgraphFrames?: Array<{
    parentNodeId: string;
    workflowId: string;
    depth: number;
    status: "running" | "exited" | "failed";
  }>;
  swarmTerminationReason?: string;
}

export interface NodeLiveTelemetry {
  activeTool?: string;
  toolCallCount: number;
  isThinking: boolean;
  tokens?: number;
  durationMs?: number;
  model?: string;
  fanoutSummary?: { total: number; completed: number; failed: number };
}

export interface NodeLlmUsageSummary {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  model?: string;
  durationMs?: number;
}

export interface RunCanvasProjection {
  nodeStatus: ReadonlyMap<string, CanvasNodeLiveStatus>;
  traversedEdgeIds: ReadonlySet<string>;
  waitingApprovalNodeIds: ReadonlySet<string>;
  topologyHints?: TopologyLiveProjectionHints;
  nodeTelemetry?: ReadonlyMap<string, NodeLiveTelemetry>;
  runActive?: boolean;
}

/** Nested tool activity for the inspector (FR-009). */
export interface NodeToolCallView {
  id: string;
  toolId?: string;
  status: CanvasNodeLiveStatus | "unknown";
  arguments?: unknown;
  result?: unknown;
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export type ThinkingOutcome = "in_progress" | "completed" | "stopped" | "failed";

export type ThinkingAvailability = "pending" | "shared" | "none" | "unavailable";

export type ThinkingSegment =
  | { kind: "thinking"; text: string }
  | { kind: "tool"; label: string; status: string };

/** One attempt of one agent step. Projected from run events, not stored. */
export interface ThinkingAttemptView {
  attempt: number;
  outcome: ThinkingOutcome;
  availability: ThinkingAvailability;
  text: string;
  segments: ThinkingSegment[];
  recordIncomplete: boolean;
}

/** Projected instruction & skill provenance from `agent.context_resolved`. */
export interface NodeContextProvenanceView {
  backendType: string;
  provider: string;
  executionMode: string;
  workspaceBinding: { source: "workspace" | "agent_root" | "unbound"; workspaceId?: string | null };
  workspaceInstructions: {
    provenance: InstructionProvenanceStatus;
    byteSize: number;
    tokenCount: number;
    truncated: boolean;
    files: Array<{
      kind: string;
      repositoryId?: string;
      repositoryName?: string;
      relativePath: string;
      sha256: string;
      byteSize: number;
      provenance: InstructionProvenanceStatus;
      discoveredForProviders: string[];
    }>;
  };
  skills: {
    provenance: InstructionProvenanceStatus;
    catalogByteSize: number;
    tokenCount: number;
    truncated: boolean;
    items: Array<{
      id: string;
      slug: string;
      name: string;
      version: number;
      provenance: InstructionProvenanceStatus;
      source: string;
    }>;
  };
  warnings: string[];
}

/** One recorded `read_skill` invocation projected from `tool.completed` / `tool.failed`. */
export interface InvokedSkillView {
  slug: string;
  id?: string;
  version?: number;
  ok: boolean;
  toolCallId: string;
  sequence?: number;
}

/** One invocation of a node within a run (1-indexed). */
export interface NodeExecutionAttemptView {
  attempt: number;
  status: CanvasNodeLiveStatus;
  startEventIndex: number;
  endEventIndex: number;
  startSequence: number;
  endSequence: number;
  stepIndex?: number;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  input?: unknown;
  streamText: string;
  thinkingAttempt?: ThinkingAttemptView;
  toolCalls: NodeToolCallView[];
  contextProvenance?: NodeContextProvenanceView;
  invokedSkills: InvokedSkillView[];
  routingBranch?: string;
  llmUsage?: NodeLlmUsageSummary;
  result?: NodeResultEnvelope;
  error?: string;
  contractViolation?: unknown;
  approval?: ApprovalRequest;
  events: RunEvent[];
}

/** Slide-over inspector model (FR-008 / FR-009). */
export interface NodeExecutionView {
  nodeId: string;
  liveStatus: CanvasNodeLiveStatus;
  input?: unknown;
  stepIndex?: number;
  attemptCount: number;
  attempts: NodeExecutionAttemptView[];
  activeAttemptNumber?: number;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  streamText: string;
  thoughtsText?: string;
  thinkingAttempts: ThinkingAttemptView[];
  toolCalls: NodeToolCallView[];
  contextProvenance?: NodeContextProvenanceView;
  invokedSkills: InvokedSkillView[];
  toolCallCount?: number;
  llmUsage?: NodeLlmUsageSummary;
  result?: NodeResultEnvelope;
  error?: string;
  contractViolation?: unknown;
  approval?: ApprovalRequest;
  events: RunEvent[];
}

/** Bottom tray view-model (FR-011). */
export interface LiveRunTrayModel {
  runId: string;
  status: RunStatus;
  streamStatus: LiveStreamStatus;
  elapsedMs: number;
  stepCurrent: number;
  stepMax: number;
  collapsed: boolean;
  eventFilter: LiveTrayEventFilter;
  canCancel: boolean;
  canRetry: boolean;
  events: RunEvent[];
}

/** Extended React Flow node data while Live (merged onto existing WorkflowNodeData). */
export interface LiveWorkflowNodeDataFields {
  liveStatus?: CanvasNodeLiveStatus;
  liveErrorCode?: string;
  waitingApproval?: boolean;
  liveActiveTool?: string;
  liveToolCallCount?: number;
  liveIsThinking?: boolean;
  liveTokens?: number;
  liveDurationMs?: number;
  liveModel?: string;
  liveLoopIteration?: number;
  liveParallelSummary?: { total: number; completed: number; failed: number };
  liveFanoutSummary?: { total: number; completed: number; failed: number };
  liveSubgraphDepth?: number;
  isReplayActive?: boolean;
}

/** Extended edge presentation while Live. */
export interface LiveWorkflowEdgeDataFields {
  traversed?: boolean;
  liveAnimated?: boolean;
  isReplayActive?: boolean;
}

export interface RunReplayController {
  cursor: number;
  totalEvents: number;
  isFollowingLive: boolean;
  isHistorical: boolean;
  isPlaying: boolean;
  playbackSpeed: ReplaySpeed;
  prefixEvents: readonly RunEvent[];
  projection: RunCanvasProjection;
  activeEvent: RunEvent | null;
  activeNodeId: string | null;
  activeEdgeId: string | null;
  setCursor: (next: number) => void;
  stepPrev: () => void;
  stepNext: () => void;
  jumpToStart: () => void;
  jumpToEndOrLive: () => void;
  togglePlay: () => void;
  setPlaybackSpeed: (speed: ReplaySpeed) => void;
  jumpToEvent: (event: RunEvent) => void;
  jumpToSequence: (sequence: number) => void;
}

/**
 * Toolbar / editor orchestration contract for mode transitions.
 */
export interface LiveCanvasController {
  mode: EditorMode;
  attachedRunId: string | null;
  liveDefinition: WorkflowDefinition | null;
  liveRegistry: { agents: AgentRecord[]; tools: ToolRecord[] } | null;
  selectedInspectNodeId: string | null;

  /** After successful startRun — enter Live, attach SSE, sync URL. */
  enterLive(runId: string, definitionSnapshot?: WorkflowDefinition): Promise<void>;
  /** Exit Live — detach, clear runId query, restore Design. */
  exitLive(): void;
  /** Deep link / historical load. */
  attachExistingRun(runId: string, workflowId?: string): Promise<void>;
  selectInspectNode(nodeId: string | null): void;
}

/**
 * Actions that MUST call existing authenticated runService (FR-012 / FR-015).
 */
export interface LiveCanvasRunActions {
  startRun: (definition: WorkflowDefinition, input: Record<string, unknown>) => Promise<{ runId: string }>;
  cancelRun: (runId: string) => Promise<void>;
  retryRun: (runId: string) => Promise<{ runId: string }>;
  resolveApproval: (
    runId: string,
    approvalId: string,
    decision: "approved" | "rejected" | "needs_clarification",
    response?: string,
  ) => Promise<void>;
}

/** Guard: Design mutations disabled when Live (FR-014). */
export function isDesignMutationAllowed(mode: EditorMode): boolean {
  return mode === "design";
}

/** Pure helpers expected from projection module (signatures only). */
export interface RunCanvasProjectionApi {
  projectRunCanvas(input: RunCanvasProjectionInput): RunCanvasProjection;
  buildNodeExecutionView(
    nodeId: string,
    input: RunCanvasProjectionInput,
    node?: WorkflowNode,
  ): NodeExecutionView;
  isStatusChangingEvent(type: RunEvent["type"]): boolean;
  filterTrayEvents(events: readonly RunEvent[], filter: LiveTrayEventFilter): RunEvent[];
  edgeLiveStyle(edge: WorkflowEdge, traversed: boolean, runActive?: boolean): LiveWorkflowEdgeDataFields;
}
