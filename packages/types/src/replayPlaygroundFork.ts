import type { WorkflowNodeType } from "./index";

export interface RunForkLineage {
  forkedFromRunId: string;
  forkedFromCheckpointId: string;
  forkedAtNodeId: string;
  forkedAtNodeLabel?: string;
  forkedAtAttempt?: number;
  hasEntryOverride?: boolean;
}

export function extractRunForkLineage(run: {
  metadata?: Record<string, unknown> | null;
  forkedFromRunId?: string;
  forkedFromCheckpointId?: string;
  forkedAtNodeId?: string;
}): RunForkLineage | null {
  const metadata = run.metadata && typeof run.metadata === "object" ? run.metadata : {};
  const forkedFromRunId =
    (typeof run.forkedFromRunId === "string" && run.forkedFromRunId) ||
    (typeof metadata.forkedFromRunId === "string" ? metadata.forkedFromRunId : "");
  const forkedFromCheckpointId =
    (typeof run.forkedFromCheckpointId === "string" && run.forkedFromCheckpointId) ||
    (typeof metadata.forkedFromCheckpointId === "string" ? metadata.forkedFromCheckpointId : "");
  const forkedAtNodeId =
    (typeof run.forkedAtNodeId === "string" && run.forkedAtNodeId) ||
    (typeof metadata.forkedAtNodeId === "string" ? metadata.forkedAtNodeId : "");
  if (!forkedFromRunId || !forkedFromCheckpointId || !forkedAtNodeId) return null;
  return {
    forkedFromRunId,
    forkedFromCheckpointId,
    forkedAtNodeId,
    ...(typeof metadata.forkedAtNodeLabel === "string" ? { forkedAtNodeLabel: metadata.forkedAtNodeLabel } : {}),
    ...(typeof metadata.forkedAtAttempt === "number" && Number.isFinite(metadata.forkedAtAttempt)
      ? { forkedAtAttempt: metadata.forkedAtAttempt }
      : {}),
    ...(typeof metadata.hasEntryOverride === "boolean" ? { hasEntryOverride: metadata.hasEntryOverride } : {}),
  };
}

export function projectRunForkLineage<T extends {
  metadata?: Record<string, unknown> | null;
  forkedFromRunId?: string;
  forkedFromCheckpointId?: string;
  forkedAtNodeId?: string;
}>(run: T): T {
  const lineage = extractRunForkLineage(run);
  if (!lineage) return run;
  return {
    ...run,
    forkedFromRunId: lineage.forkedFromRunId,
    forkedFromCheckpointId: lineage.forkedFromCheckpointId,
    forkedAtNodeId: lineage.forkedAtNodeId,
  };
}

export type StepTrialEffectKind =
  | "model_quota"
  | "memory_write"
  | "external_tool"
  | "mcp_tool"
  | "approval_notification"
  | "subgraph_execution";

export interface StepTrialRequest {
  workflowId: string;
  nodeId: string;
  input: unknown;
  confirmLiveSideEffects?: boolean;
  sourceRunId?: string;
}

export interface StepTrialPreview {
  kind: "approval" | "memory_write" | "subgraph" | "condition" | "generic";
  summary: string;
  details?: unknown;
}

export interface StepTrialConditionDecision {
  branch: string;
  matchedRule?: string;
  usedFallback: boolean;
  targetNodeIds: string[];
}

export interface StepTrialResponse {
  status: "completed" | "preview" | "confirmation_required" | "failed";
  workflowId: string;
  nodeId: string;
  nodeType: WorkflowNodeType;
  durationMs: number;
  requiredEffects: StepTrialEffectKind[];
  disclosure?: string;
  confirmed: boolean;
  output?: unknown;
  preview?: StepTrialPreview;
  conditionDecision?: StepTrialConditionDecision;
  llmUsage?: {
    model?: string;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    durationMs?: number;
  };
  toolCalls?: Array<{
    toolId?: string;
    name: string;
    status: "completed" | "failed";
    durationMs?: number;
    error?: string;
  }>;
  error?: string;
  errorCode?: string;
  contractViolation?: unknown;
}

export interface StepTrialRecentInputResponse {
  available: boolean;
  sourceRunId?: string;
  recordedAt?: string;
  input?: unknown;
}

export type CheckpointIncompatibilityReason =
  | "workflow_topology_changed"
  | "checkpoint_expired"
  | "node_removed"
  | "node_type_changed"
  | "upstream_boundary_changed";

export interface RunCheckpointEntry {
  checkpointId: string;
  nodeId: string;
  nodeLabel: string;
  nodeType: WorkflowNodeType;
  attempt: number;
  step: number;
  createdAt?: string;
  completedNodeIds: string[];
  compatible: boolean;
  incompatibilityReason?: CheckpointIncompatibilityReason;
  incompatibilityMessage?: string;
  entryInputPreview: unknown;
}

export type CheckpointIneligibleReason = "run_active" | "workflow_missing" | "checkpointer_unavailable";

export interface RunCheckpointsResponse {
  runId: string;
  forkEligible: boolean;
  ineligibleReason?: CheckpointIneligibleReason;
  checkpoints: RunCheckpointEntry[];
}

export interface ForkRunRequest {
  nodeId: string;
  checkpointId?: string;
  attempt?: number;
  entryPayloadOverride?: unknown;
}

export interface ForkRunResponse {
  runId: string;
  lineage: RunForkLineage;
  preservedNodeIds: string[];
  resumedAtNodes: string[];
}

export type ForkRejectionCode =
  | "RUN_NOT_FORKABLE_STATUS"
  | "CHECKPOINT_MISSING"
  | "CHECKPOINT_EXPIRED"
  | "WORKFLOW_TOPOLOGY_CHANGED"
  | "FORK_ENTRY_CONTRACT_VIOLATION";

export const STEP_TRIAL_RUNNABLE_NODE_TYPES = [
  "agent",
  "tool",
  "condition",
  "memory",
  "input",
  "output",
  "approval",
  "subgraph",
] as const;

export const STEP_TRIAL_UNSUPPORTED_NODE_TYPES = ["parallel_split", "parallel_join"] as const;

export function isStepTrialRunnableNodeType(type: WorkflowNodeType): boolean {
  return (STEP_TRIAL_RUNNABLE_NODE_TYPES as readonly string[]).includes(type);
}
