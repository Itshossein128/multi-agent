/**
 * Canonical shared workflow and run domain models.
 *
 * This package is used by both web and server runtime so execution and UI
 * share the same contract for workflow definitions and event streams.
 */

export * from "./memory";
export type { TopicQueueState, TopicQueueCommand } from "./topicQueue";
export * from "./toolConfiguration";
export * from "./approval";
export * from "./schemaValidation";
export * from "./nodeContract";
export * from "./clarification";
export * from "./branching";
export * from "./archetype";
export * from "./topologyIssueCodes";
export * from "./supervisorOutcome";
export * from "./agentConversations";
export * from "./dataflowProjection";
export * from "./edgeContractDiagnostics";
export * from "./agentContextPreview";
export * from "./replayPlaygroundFork";
export * from "./authoringTopology";
export * from "./skillConfiguration";
import type { ToolRecord } from "./toolConfiguration";
import type { NodeContract, NodeResultEnvelope } from "./nodeContract";
import type { WorkflowArchetypeCategory, WorkflowArchetypeConfig } from "./archetype";
import type { HumanApprovalRole, HumanApprovalDecision } from "./approval";

export type WorkflowNodeType =
  | "agent"
  | "tool"
  | "approval"
  | "memory"
  | "condition"
  | "input"
  | "output"
  | "parallel_split"
  | "parallel_join"
  | "subgraph"
  | "dynamic_fanout";

export type WorkflowPosition = { x: number; y: number };

export type WorkflowEdgeKind = "normal" | "conditional";

/**
 * How an agent executes. LangGraph orchestrates agents; this describes the
 * runtime behind each agent (API providers, CLI agents, or local models).
 */
export type AgentBackend =
  | {
    type: "api";
    /** Extensible provider id — openai, anthropic, google, gemini, etc. */
    provider: string;
    model: string;
    settings?: AgentModelSettings;
  }
  | {
    type: "cli";
    provider: "codex" | "claude-code" | "agy" | "cursor" | "grok" | (string & {});
    model?: string;
    executable?: string;
    args?: string[];
    /** Optional typed settings. Codex and Antigravity support `reasoningEffort` only. */
    settings?: AgentModelSettings;
  }
  | {
    type: "local";
    provider: "ollama" | "lmstudio" | (string & {});
    model: string;
    baseUrl?: string;
    settings?: AgentModelSettings;
  }
  | {
    type: "process";
    provider?: "process" | (string & {});
    command: string;
    args?: string[];
    workspaceRoot?: string;
  }
  | {
    type: "webhook";
    provider?: "webhook" | (string & {});
    url: string;
    method?: "POST" | "PUT";
    credentialAlias?: string;
    timeoutMs?: number;
    headers?: Record<string, string>;
  };

export type AgentBackendType = AgentBackend["type"];

import type { ReasoningEffortValue } from "./capabilityCatalog";

export interface AgentModelSettings {
  reasoningEffort?: ReasoningEffortValue;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
}

/** Legacy run settings remain compatible; long-term memory is an optional separate subsystem. */
export interface AgentMemoryConfig {
  enabled: boolean;
  type: "run";
  scope: "agent" | "node";
  mode: "read" | "write" | "read_write";
  maxEntries: number;
  shortTerm?: { enabled: boolean; maxTokens?: number };
  longTerm?: import("./memory").LongTermMemoryConfig;
}

/** Per-agent execution constraints. CLI runtime combines these with server-owned allowlists. */
export interface AgentExecutionPolicy {
  filesystem?: "none" | "read" | "read-write";
  shell?: "disabled" | "restricted" | "full";
  network?: boolean;
  workspaceRoot?: string;
  allowedCommands?: string[];
}

/** Agent node / record execution loop mode (012 ReAct). */
export type AgentExecutionMode = "single_turn" | "react";

/**
 * Session continuation mode across workflow loop iterations and shared nodes:
 * - "stateless": fresh session on every invocation (default)
 * - "node": continue the same CLI/agent session across re-entries of this node
 * - "shared": continue a named CLI/agent session shared by `sessionKey` across nodes
 */
export type AgentSessionMode = "stateless" | "node" | "shared";

/**
 * Controls prompt composition when resuming an existing CLI session:
 * - "delta": send only step instructions + latest feedback/input (default)
 * - "full": send full assembled context including system prompt and history
 */
export type AgentResumePromptMode = "delta" | "full";

/**
 * Controls how incoming values are resolved on an agent node with multiple incoming edges:
 * - "auto": join completed predecessors unless fewer than two have executed (default)
 * - "last_value": always pass the immediately preceding active carrier (`state.lastValue`)
 */
export type AgentNodeInputMode = "auto" | "last_value";

/** Durable run-scoped session state for CLI/API session continuation across loops. */
export interface AgentSessionState {
  sessionId: string;
  sessionKey: string;
  provider: string;
  agentId: string;
  nodeId: string;
  turnCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRecord {
  id: string;
  name: string;
  description: string;
  backend: AgentBackend;
  systemPrompt: string;
  tools: string[];
  /** Optional attached Studio Skill IDs (Layer 2 playbooks). */
  skills?: string[];
  /**
   * Explicit loop mode override. When absent, derived from tools.length
   * (non-empty ⇒ react, empty ⇒ single_turn).
   */
  executionMode?: AgentExecutionMode;
  /**
   * Max tool-calling model rounds per agent node. Clamped to integer 1–10;
   * effective default is 5 when omitted.
   */
  maxToolSteps?: number;
  enabled?: boolean;
  memory?: AgentMemoryConfig;
  executionPolicy?: AgentExecutionPolicy;
  metadata: Record<string, string | number | boolean>;
  createdAt: string;
  updatedAt: string;
  ownerId?: string;
  tenantId?: string;
  isSystem?: boolean;
}

export type AgentDiagnosticStatus = "ready" | "unavailable" | "not_authenticated" | "misconfigured" | "unsupported" | "unknown";

export interface AgentDiagnosticDetails {
  workerMode?: "local" | "container";
  executable?: string;
  executableAllowlisted?: boolean;
  executableAvailable?: boolean;
  credentialMode?: "broker" | "environment" | "file" | "cli_login" | "unconfigured";
  credentialReady?: boolean;
  sessionSupported?: boolean;
}

/** Safe server-side capability status; never contains credentials or credential paths. */
export interface AgentDiagnostics {
  status: AgentDiagnosticStatus;
  checkedAt: string;
  backend: { type: AgentBackendType; provider?: string; model?: string; command?: string; url?: string };
  message: string;
  details?: AgentDiagnosticDetails;
}

/** Legacy persisted agent shape (pre-backend abstraction). */
export interface LegacyAgentRecord {
  ownerId?: string;
  tenantId?: string;
  isSystem?: boolean;
  id: string;
  name: string;
  description?: string;
  model?: string;
  provider?: string;
  systemPrompt?: string;
  tools?: string[];
  skills?: string[];
  enabled?: boolean;
  memory?: AgentMemoryConfig;
  metadata?: Record<string, string | number | boolean>;
  createdAt?: string;
  updatedAt?: string;
  backend?: AgentBackend;
  executionPolicy?: AgentExecutionPolicy;
  executionMode?: AgentExecutionMode;
  maxToolSteps?: number;
}

export function createApiBackend(provider = "openai", model = "gpt-4o"): AgentBackend {
  return { type: "api", provider, model };
}

/** Human-readable model/provider label for UI chips and validation messages. */
export function agentBackendLabel(backend: AgentBackend): string {
  if (backend.type === "cli") {
    return backend.model ? `${backend.provider}:${backend.model}` : backend.provider;
  }
  if (backend.type === "local") {
    return `${backend.provider}/${backend.model}`;
  }
  if (backend.type === "process") {
    return `process:${backend.command}`;
  }
  if (backend.type === "webhook") {
    return `webhook:${backend.url}`;
  }
  return backend.model || backend.provider;
}

export function agentRequiresModel(backend: AgentBackend): boolean {
  return backend.type === "api" || backend.type === "local";
}

export function agentHasConfiguredModel(agent: AgentRecord): boolean {
  if (agent.backend.type === "cli") {
    return Boolean(agent.backend.provider.trim());
  }
  if (agent.backend.type === "process") {
    return Boolean(agent.backend.command.trim());
  }
  if (agent.backend.type === "webhook") {
    return Boolean(agent.backend.url.trim());
  }
  return Boolean(agent.backend.model.trim());
}

function inferApiProvider(model: string, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim().toLowerCase();
  const lower = model.toLowerCase();
  if (lower.includes("claude")) return "anthropic";
  if (lower.includes("gemini")) return "google";
  if (lower.startsWith("gpt") || lower.includes("o1") || lower.includes("o3")) return "openai";
  return "openai";
}

/**
 * Normalize persisted / inbound agent records to the current schema.
 * Migrates `{ model, provider? }` → `{ backend: { type: "api", ... } }`.
 */
export function migrateAgentRecord(raw: unknown): AgentRecord {
  const record = (raw ?? {}) as LegacyAgentRecord;
  const stamp = nowIso();
  let backend = record.backend;
  if (!backend || typeof backend !== "object" || !("type" in backend)) {
    const model =
      typeof record.model === "string" && record.model.trim()
        ? record.model.trim()
        : "gpt-4o";
    const metaProvider =
      typeof record.metadata?.provider === "string" ? String(record.metadata.provider) : undefined;
    backend = createApiBackend(inferApiProvider(model, record.provider ?? metaProvider), model);
  } else if (backend.type === "process" && !(backend as any).provider) {
    backend = { ...backend, provider: "process" } as any;
  } else if (backend.type === "webhook" && !(backend as any).provider) {
    backend = { ...backend, provider: "webhook" } as any;
  }

  if (backend?.type === "cli" && "hostProfile" in backend) {
    const { hostProfile: _removed, ...managedBackend } = backend;
    backend = managedBackend;
  }

  const executionMode =
    record.executionMode === "single_turn" || record.executionMode === "react"
      ? record.executionMode
      : undefined;
  let maxToolSteps: number | undefined;
  if (record.maxToolSteps !== undefined && record.maxToolSteps !== null) {
    const n = Math.trunc(Number(record.maxToolSteps));
    if (Number.isFinite(n)) maxToolSteps = Math.min(10, Math.max(1, n || 5));
  }

  return {
    id: typeof record.id === "string" && record.id ? record.id : uid("agent"),
    name: typeof record.name === "string" && record.name.trim() ? record.name : "New Agent",
    description: typeof record.description === "string" ? record.description : "",
    backend: backend as AgentBackend,
    systemPrompt: typeof record.systemPrompt === "string" ? record.systemPrompt : "",
    tools: Array.isArray(record.tools) ? record.tools.filter((t): t is string => typeof t === "string") : [],
    skills: Array.isArray(record.skills)
      ? [...new Set(record.skills.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean))]
      : [],
    executionPolicy: record.executionPolicy,
    enabled: record.enabled !== false,
    memory: record.memory,
    metadata:
      record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
        ? record.metadata
        : {},
    createdAt: typeof record.createdAt === "string" ? record.createdAt : stamp,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : stamp,
    ...(typeof record.ownerId === "string" ? { ownerId: record.ownerId } : {}),
    ...(typeof record.tenantId === "string" ? { tenantId: record.tenantId } : {}),
    ...(typeof record.isSystem === "boolean" ? { isSystem: record.isSystem } : {}),
    ...(executionMode ? { executionMode } : {}),
    ...(maxToolSteps !== undefined ? { maxToolSteps } : {}),
  };
}

export interface AgentNodeConfig {
  agentId: string | null;
  /** When true, the node writes code and must wait for a recorded human approval. */
  mutatesCode?: boolean;
  /** Specialist role used by supervisor safeguards, for example `gap_auditor`. */
  role?: string;
  /** Node-level override of agent executionMode. */
  executionMode?: AgentExecutionMode;
  /** Node-level override of agent maxToolSteps (clamp 1–10). */
  maxToolSteps?: number;
  /** Additive step task guidance; omit/blank ⇒ legacy behavior (no step instruction). */
  taskInstruction?: string;
  /** Add available results from these upstream nodes to the agent's prompt context. */
  nodeResultIds?: string[];
  /**
   * Partial model setting overrides. Absent keys inherit from base agent backend.settings.
   * Explicit `0` is a value. Cleared keys must be removed from the stored object (not null).
   */
  modelSettingsOverride?: Partial<AgentModelSettings>;
  /**
   * undefined ⇒ inherit agent.tools ∩ usable registry tools
   * [] ⇒ no tools for this step
   * nonempty ⇒ subset of allowed∩usable (else invalid)
   */
  activeTools?: string[];
  /**
   * undefined ⇒ inherit enabled skills attached to base agent
   * [] ⇒ explicitly disable all Studio skills for this step
   * nonempty ⇒ subset of agent.skills (else invalid)
   */
  activeSkills?: string[];
  /**
   * Opt-in Studio injection of bounded, redacted workspace AGENTS.md content
   * for API and local agents. Ignored/rejected on CLI agents (zero double-injection).
   */
  includeWorkspaceInstructions?: boolean;
  /** Optional node-pinned Studio Workspace ID (tier 2 of workspace binding precedence). */
  workspaceId?: string | null;
  /** Session continuation mode across loops ("stateless" | "node" | "shared"). */
  sessionMode?: AgentSessionMode;
  /** Shared session key (required when sessionMode === "shared"). */
  sessionKey?: string;
  /** Prompt composition when resuming an active CLI session ("delta" | "full"). */
  resumePromptMode?: AgentResumePromptMode;
  /** Select incoming value resolution when multiple edges target this agent node. */
  inputMode?: AgentNodeInputMode;
  /**
   * When true and this node pauses with `needs_human` (purpose `"clarification"`),
   * resuming with `clarificationAnswers` re-invokes the same agent session with those
   * answers instead of exiting the node immediately. Default: false.
   */
  reinvokeOnClarification?: boolean;
  /**
   * Optional node-level short-term memory / shared-session history byte/token budget
   * (integer 64..65536). Overrides `agent.memory.shortTerm.maxTokens` for this step.
   */
  shortTermMemoryMaxTokens?: number;
}

export interface ToolNodeConfig {
  /** References a ToolRecord in the tool registry — configuration lives there, shared across nodes. */
  toolId: string | null;
  /** Explicit execution actor for protected Studio tool steps. */
  agentId?: string | null;
  /** Send only the available results from these upstream nodes as { nodeResults }. */
  nodeResultIds?: string[];
}

/** Legacy inline tool node shape (pre-registry). Detected during migration. */
export interface LegacyToolNodeConfig {
  toolId?: string;
  name?: string;
  description?: string;
  config?: Record<string, string | number | boolean>;
}

export interface ApprovalNodeConfig {
  message: string;
  approvalType: "manual" | "timeout" | "required";
  timeoutSeconds: number;
  /** Include a bounded, redacted preview of the preceding result for manual review. */
  reviewInput?: boolean;
  /** Request a new decision if execution returns to this approval node. */
  requireFreshApproval?: boolean;
  gateId?: string;
  requiredRoles?: HumanApprovalRole[];
  onTimeout?: "fail_closed";
  allowedDecisions?: HumanApprovalDecision[];
}

export function validMemoryKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key.length <= 256 && key.trim() === key &&
    !/[\u0000-\u001f]/.test(key) && !["__proto__", "prototype", "constructor", "sharedMemory", "workflowInput", "nodeResults"].includes(key);
}

export interface MemoryNodeConfig {
  memoryType: "short_term" | "long_term" | "shared";
  mode: "read" | "write" | "read_write";
  key: string;
  /** Optional source for writes that need a complete run handoff. */
  writeSource?: "last_value" | "node_results" | "handoffs" | "run_report";
}

export interface ConditionBranch {
  key: string;
  label: string;
}

export interface WorkflowWorkPackage {
  id: string;
  promptPath: string;
}

export interface ConditionNodeConfig {
  branches: ConditionBranch[];
  /** Ordered packages. The "next_package" branch runs one complete package; "packages_complete" exits. */
  workPackages?: WorkflowWorkPackage[];
  /** Optional source for machine gates; the default preserves input-based routing. */
  valueSource?: "input" | "last_value";
  /** Optional field to read from the selected value, e.g. `status`. */
  valueField?: string;
  /**
   * Explicitly declared branch that receives unroutable values (missing,
   * malformed, undeclared, mistyped, or ambiguous). When absent, unroutable
   * values fail closed with a typed BRANCH_ROUTING_UNKNOWN error — the runtime
   * never silently selects the first configured branch.
   */
  unknownRoute?: string;
  /** Explicit branch for malformed or mistyped routing input. */
  errorRoute?: string;
}

export interface InputNodeConfig {
  inputKey: string;
  description: string;
}

export interface OutputNodeConfig {
  outputKey: string;
  description: string;
  /** Select the immediately preceding active path instead of joining all predecessors. */
  inputMode?: "last_value" | "join";
}

export type ParallelJoinPolicy = "all_success" | "partial_allowed";

export interface ParallelSplitNodeConfig {
  /** Display label for the fan-out boundary. */
  label?: string;
  /** Optional explicit lane ids; else derived from outgoing edge ids/targets. */
  branchKeys?: string[];
}

export interface ParallelJoinNodeConfig {
  /** Forward a prefetched result only when its sibling manual review accepts the preceding work. */
  reviewSelection?: { approvalId: string; candidateId: string };
  /** Join completion policy; default `all_success` (fail closed). */
  joinPolicy: ParallelJoinPolicy;
  /** Defaults to all incoming lanes when omitted. */
  requiredBranchKeys?: string[];
  /** Optional per-join timeout budget in milliseconds. */
  branchTimeoutMs?: number;
}

export interface SubgraphFieldMapping {
  /** Path or key in parent state / child output. */
  source: string;
  /** Child input key / parent destination key. */
  target: string;
  /** Default true for listed mappings. */
  required?: boolean;
}

export interface SubgraphNodeConfig {
  /** Referenced saved workflow id. */
  workflowId: string;
  /** Canvas label. */
  label?: string;
  /** Parent → child input mappings. */
  inputMappings: SubgraphFieldMapping[];
  /** Child output → parent mappings. */
  outputMappings: SubgraphFieldMapping[];
}

export const DEFAULT_DYNAMIC_FANOUT_CONCURRENCY = 4;
export const MIN_DYNAMIC_FANOUT_CONCURRENCY = 1;
export const MAX_DYNAMIC_FANOUT_CONCURRENCY = 16;
export const DEFAULT_DYNAMIC_FANOUT_MAX_ITEMS = 50;
export const MIN_DYNAMIC_FANOUT_MAX_ITEMS = 1;
export const MAX_DYNAMIC_FANOUT_MAX_ITEMS = 200;

export type DynamicFanoutSessionMode = Extract<AgentSessionMode, "stateless" | "node">;

export interface DynamicFanoutNodeConfig {
  /** Optional canvas display label. */
  label?: string;
  /** Agent record id to invoke once per item (mutually exclusive with workflowId). */
  targetAgentId?: string;
  /** Saved workflow id to invoke once per item (mutually exclusive with targetAgentId). */
  workflowId?: string;
  /** Optional field/dot-path in state.lastValue containing the item array; omit to read state.lastValue directly. */
  itemsField?: string;
  /** Optional per-item prompt template (e.g. `Verify item {{index}}: {{item}}`). */
  itemPromptTemplate?: string;
  /** Bounded worker pool concurrency (default 4, integer 1..16). Arbitrary N items queue through this pool. */
  maxConcurrency?: number;
  /** Maximum number of items accepted per fan-out execution (default 50, integer 1..200). */
  maxItems?: number;
  /** Optional output key under which aggregated results are stored. */
  aggregateField?: string;
  /** Abort remaining pending items on first worker failure when true; default false (collect all verdicts). */
  failFast?: boolean;
  /** Additive step task instruction passed to every fanned-out worker invocation. */
  taskInstruction?: string;
  /**
   * Worker session isolation mode ("stateless" default; "node" isolates per item as `${node.id}:${index}`).
   * "shared" is intentionally excluded to prevent concurrent CLI/session race conditions.
   */
  sessionMode?: DynamicFanoutSessionMode;
}

export const DYNAMIC_FANOUT_TARGET_MISSING = "DYNAMIC_FANOUT_TARGET_MISSING" as const;
export const DYNAMIC_FANOUT_TARGET_AMBIGUOUS = "DYNAMIC_FANOUT_TARGET_AMBIGUOUS" as const;
export const INVALID_DYNAMIC_FANOUT_CONCURRENCY = "INVALID_DYNAMIC_FANOUT_CONCURRENCY" as const;
export const INVALID_DYNAMIC_FANOUT_MAX_ITEMS = "INVALID_DYNAMIC_FANOUT_MAX_ITEMS" as const;
export const INVALID_DYNAMIC_FANOUT_ITEMS_FIELD = "INVALID_DYNAMIC_FANOUT_ITEMS_FIELD" as const;
export const INVALID_DYNAMIC_FANOUT_AGGREGATE_FIELD = "INVALID_DYNAMIC_FANOUT_AGGREGATE_FIELD" as const;
export const INVALID_DYNAMIC_FANOUT_PROMPT_TEMPLATE = "INVALID_DYNAMIC_FANOUT_PROMPT_TEMPLATE" as const;
export const INVALID_DYNAMIC_FANOUT_TASK_INSTRUCTION = "INVALID_DYNAMIC_FANOUT_TASK_INSTRUCTION" as const;
export const INVALID_DYNAMIC_FANOUT_FAIL_FAST = "INVALID_DYNAMIC_FANOUT_FAIL_FAST" as const;
export const INVALID_DYNAMIC_FANOUT_SESSION_MODE = "INVALID_DYNAMIC_FANOUT_SESSION_MODE" as const;

export interface DynamicFanoutConfigIssue {
  code: string;
  message: string;
  path?: string;
}

const FANOUT_FIELD_PATH = /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_][A-Za-z0-9_-]*)*$/;
const FORBIDDEN_FANOUT_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function isValidFanoutFieldPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || !FANOUT_FIELD_PATH.test(trimmed)) {
    return false;
  }
  return !trimmed.split(".").some((segment) => FORBIDDEN_FANOUT_PATH_SEGMENTS.has(segment));
}

export function validateDynamicFanoutNodeConfig(
  config: DynamicFanoutNodeConfig | Record<string, unknown> | undefined
): DynamicFanoutConfigIssue[] {
  const issues: DynamicFanoutConfigIssue[] = [];
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    issues.push({
      code: DYNAMIC_FANOUT_TARGET_MISSING,
      message: "Dynamic fan-out node requires either targetAgentId or workflowId.",
    });
    return issues;
  }
  const c = config as Record<string, unknown>;
  const hasAgent = typeof c.targetAgentId === "string" && c.targetAgentId.trim().length > 0;
  const hasWorkflow = typeof c.workflowId === "string" && c.workflowId.trim().length > 0;
  if (!hasAgent && !hasWorkflow) {
    issues.push({
      code: DYNAMIC_FANOUT_TARGET_MISSING,
      message: "Dynamic fan-out node requires either targetAgentId or workflowId.",
      path: "targetAgentId",
    });
  } else if (hasAgent && hasWorkflow) {
    issues.push({
      code: DYNAMIC_FANOUT_TARGET_AMBIGUOUS,
      message: "Dynamic fan-out node cannot specify both targetAgentId and workflowId.",
      path: "workflowId",
    });
  }
  if (c.maxConcurrency !== undefined) {
    if (
      typeof c.maxConcurrency !== "number" ||
      !Number.isInteger(c.maxConcurrency) ||
      c.maxConcurrency < MIN_DYNAMIC_FANOUT_CONCURRENCY ||
      c.maxConcurrency > MAX_DYNAMIC_FANOUT_CONCURRENCY
    ) {
      issues.push({
        code: INVALID_DYNAMIC_FANOUT_CONCURRENCY,
        message: `maxConcurrency must be an integer between ${MIN_DYNAMIC_FANOUT_CONCURRENCY} and ${MAX_DYNAMIC_FANOUT_CONCURRENCY}.`,
        path: "maxConcurrency",
      });
    }
  }
  if (c.maxItems !== undefined) {
    if (
      typeof c.maxItems !== "number" ||
      !Number.isInteger(c.maxItems) ||
      c.maxItems < MIN_DYNAMIC_FANOUT_MAX_ITEMS ||
      c.maxItems > MAX_DYNAMIC_FANOUT_MAX_ITEMS
    ) {
      issues.push({
        code: INVALID_DYNAMIC_FANOUT_MAX_ITEMS,
        message: `maxItems must be an integer between ${MIN_DYNAMIC_FANOUT_MAX_ITEMS} and ${MAX_DYNAMIC_FANOUT_MAX_ITEMS}.`,
        path: "maxItems",
      });
    }
  }
  if (c.itemsField !== undefined) {
    if (!isValidFanoutFieldPath(c.itemsField)) {
      issues.push({
        code: INVALID_DYNAMIC_FANOUT_ITEMS_FIELD,
        message: "itemsField must be 1-128 safe identifier/path characters without empty or prototype segments.",
        path: "itemsField",
      });
    }
  }
  if (c.aggregateField !== undefined) {
    if (!isValidFanoutFieldPath(c.aggregateField)) {
      issues.push({
        code: INVALID_DYNAMIC_FANOUT_AGGREGATE_FIELD,
        message: "aggregateField must be 1-128 safe identifier/path characters without empty or prototype segments.",
        path: "aggregateField",
      });
    }
  }
  if (c.itemPromptTemplate !== undefined) {
    if (typeof c.itemPromptTemplate !== "string" || c.itemPromptTemplate.length > 8000) {
      issues.push({
        code: INVALID_DYNAMIC_FANOUT_PROMPT_TEMPLATE,
        message: "itemPromptTemplate must be a string of at most 8000 characters.",
        path: "itemPromptTemplate",
      });
    }
  }
  if (c.taskInstruction !== undefined && typeof c.taskInstruction !== "string") {
    issues.push({
      code: INVALID_DYNAMIC_FANOUT_TASK_INSTRUCTION,
      message: "taskInstruction must be a string.",
      path: "taskInstruction",
    });
  }
  if (c.failFast !== undefined && typeof c.failFast !== "boolean") {
    issues.push({
      code: INVALID_DYNAMIC_FANOUT_FAIL_FAST,
      message: "failFast must be a boolean.",
      path: "failFast",
    });
  }
  if (c.sessionMode !== undefined && c.sessionMode !== "stateless" && c.sessionMode !== "node") {
    issues.push({
      code: INVALID_DYNAMIC_FANOUT_SESSION_MODE,
      message: 'Dynamic fan-out sessionMode must be "stateless" or "node" ("shared" is unsupported for concurrent workers).',
      path: "sessionMode",
    });
  }
  return issues;
}

export type WorkflowNodeConfig =
  | AgentNodeConfig
  | ToolNodeConfig
  | ApprovalNodeConfig
  | MemoryNodeConfig
  | ConditionNodeConfig
  | InputNodeConfig
  | OutputNodeConfig
  | ParallelSplitNodeConfig
  | ParallelJoinNodeConfig
  | SubgraphNodeConfig
  | DynamicFanoutNodeConfig;

/** Optional node-scoped retry request. The server clamps every value to its own limits. */
export interface NodeRetryPolicy {
  /** Total executions including the initial attempt. */
  maxAttempts: number;
  /** Delay before the second attempt. */
  backoffMs: number;
  /** Multiplier applied after each failed attempt. */
  backoffMultiplier?: number;
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  /** Layout only — never part of node identity or configuration. */
  position: WorkflowPosition;
  config: WorkflowNodeConfig;
  retryPolicy?: NodeRetryPolicy;
  /**
   * Versioned input/output contract enforced at execution boundaries.
   * Optional: legacy definitions without contracts remain valid.
   */
  contract?: NodeContract;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  kind: WorkflowEdgeKind;
  label: string;
  /** Branch key for conditional edges leaving a condition/router node. */
  branchKey: string;
  /** Structured, non-secret edge data used by routers and future compiler passes. */
  metadata?: Record<string, unknown>;
}

export interface WorkflowDefinition {
  id: string;
  /** Persisted workflow schema version; omitted legacy definitions migrate from v1. */
  schemaVersion?: number;
  name: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  updatedAt: string;
  ownerId?: string;
  tenantId?: string;
  archetype?: WorkflowArchetypeCategory;
  archetypeConfig?: WorkflowArchetypeConfig;
  /** Publish curated run episodes to the organization when the initiator can write there. */
  episodicMemoryScope?: "organization";
}

export interface WorkflowNodeMeta {
  label: string;
  description: string;
  iconBg: string;
  iconText: string;
  border: string;
  borderSelected: string;
  chipBg: string;
}

export const NODE_TYPE_META: Record<WorkflowNodeType, WorkflowNodeMeta> = {
  agent: {
    label: "Agent",
    description: "AI agent with model, prompt, and tools",
    iconBg: "bg-indigo-500/15",
    iconText: "text-indigo-300",
    border: "border-indigo-500/30",
    borderSelected: "border-indigo-400",
    chipBg: "bg-indigo-950/50",
  },
  tool: {
    label: "Tool Step",
    description: "Deterministic tool step (runs without an LLM)",
    iconBg: "bg-amber-500/15",
    iconText: "text-amber-300",
    border: "border-amber-500/30",
    borderSelected: "border-amber-400",
    chipBg: "bg-amber-950/50",
  },
  approval: {
    label: "Approval",
    description: "Pause and wait for human approval",
    iconBg: "bg-cyan-500/15",
    iconText: "text-cyan-300",
    border: "border-cyan-500/30",
    borderSelected: "border-cyan-400",
    chipBg: "bg-cyan-950/50",
  },
  memory: {
    label: "Memory",
    description: "Read / write workflow memory",
    iconBg: "bg-purple-500/15",
    iconText: "text-purple-300",
    border: "border-purple-500/30",
    borderSelected: "border-purple-400",
    chipBg: "bg-purple-950/50",
  },
  condition: {
    label: "Condition",
    description: "Router with conditional branches",
    iconBg: "bg-orange-500/15",
    iconText: "text-orange-300",
    border: "border-orange-500/30",
    borderSelected: "border-orange-400",
    chipBg: "bg-orange-950/50",
  },
  input: {
    label: "Input",
    description: "Workflow entry point",
    iconBg: "bg-emerald-500/15",
    iconText: "text-emerald-300",
    border: "border-emerald-500/30",
    borderSelected: "border-emerald-400",
    chipBg: "bg-emerald-950/50",
  },
  output: {
    label: "Output",
    description: "Workflow exit point",
    iconBg: "bg-blue-500/15",
    iconText: "text-blue-300",
    border: "border-blue-500/30",
    borderSelected: "border-blue-400",
    chipBg: "bg-blue-950/50",
  },
  parallel_split: {
    label: "Parallel Split",
    description: "Fan-out boundary to specialist lanes",
    iconBg: "bg-sky-500/15",
    iconText: "text-sky-300",
    border: "border-sky-500/30",
    borderSelected: "border-sky-400",
    chipBg: "bg-sky-950/50",
  },
  parallel_join: {
    label: "Parallel Join",
    description: "Fan-in barrier with join policy",
    iconBg: "bg-sky-500/15",
    iconText: "text-sky-300",
    border: "border-sky-500/30",
    borderSelected: "border-sky-400",
    chipBg: "bg-sky-950/50",
  },
  subgraph: {
    label: "Subgraph",
    description: "Nested reusable workflow reference",
    iconBg: "bg-fuchsia-500/15",
    iconText: "text-fuchsia-300",
    border: "border-fuchsia-500/30",
    borderSelected: "border-fuchsia-400",
    chipBg: "bg-fuchsia-950/50",
  },
  dynamic_fanout: {
    label: "Dynamic Fan-Out",
    description: "Fan out per-item sub-agents concurrently and aggregate results",
    iconBg: "bg-teal-500/15",
    iconText: "text-teal-300",
    border: "border-teal-500/30",
    borderSelected: "border-teal-400",
    chipBg: "bg-teal-950/50",
  },
};

export const WORKFLOW_NODE_TYPES: WorkflowNodeType[] = [
  "agent",
  "tool",
  "condition",
  "approval",
  "memory",
  "input",
  "output",
  "parallel_split",
  "parallel_join",
  "subgraph",
  "dynamic_fanout",
];

export function isWorkflowNodeType(value: string): value is WorkflowNodeType {
  return (WORKFLOW_NODE_TYPES as readonly string[]).includes(value);
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function createAgentRecord(input?: {
  name?: string;
  model?: string;
  provider?: string;
  backend?: AgentBackend;
  description?: string;
  systemPrompt?: string;
  tools?: string[];
  skills?: string[];
  executionPolicy?: AgentExecutionPolicy;
  executionMode?: AgentExecutionMode;
  maxToolSteps?: number;
  memory?: AgentMemoryConfig;
}): AgentRecord {
  const stamp = nowIso();
  const backend =
    input?.backend ??
    createApiBackend(input?.provider ?? "openai", input?.model ?? "gpt-4o");
  return {
    id: uid("agent"),
    name: input?.name ?? "New Agent",
    description: input?.description ?? "",
    backend,
    systemPrompt: input?.systemPrompt ?? "",
    tools: input?.tools ? [...input.tools] : [],
    skills: input?.skills ? [...new Set(input.skills.map((s) => s.trim()).filter(Boolean))] : [],
    ...(input?.executionPolicy ? { executionPolicy: { ...input.executionPolicy } } : {}),
    ...(input?.executionMode ? { executionMode: input.executionMode } : {}),
    ...(typeof input?.maxToolSteps === "number" ? { maxToolSteps: input.maxToolSteps } : {}),
    ...(input?.memory ? { memory: { ...input.memory } } : {}),
    enabled: true,
    metadata: {},
    createdAt: stamp,
    updatedAt: stamp,
  };
}

export type CreateNodeOptions = Partial<AgentNodeConfig> &
  Partial<Omit<DynamicFanoutNodeConfig, "sessionMode">> &
  Partial<ToolNodeConfig> &
  Partial<ApprovalNodeConfig> &
  Partial<MemoryNodeConfig> &
  Partial<ConditionNodeConfig> &
  Partial<Omit<InputNodeConfig, "description">> &
  Partial<Omit<OutputNodeConfig, "description" | "inputMode">> &
  Partial<ParallelSplitNodeConfig> &
  Partial<ParallelJoinNodeConfig> &
  Partial<SubgraphNodeConfig> & {
    description?: string;
  };

export function createNode(
  type: WorkflowNodeType,
  position: WorkflowPosition,
  options?: CreateNodeOptions
): WorkflowNode {
  let config: WorkflowNodeConfig;
  switch (type) {
    case "agent": {
      const agentOpts = options ?? {};
      config = {
        agentId: agentOpts.agentId ?? null,
        ...(agentOpts.role ? { role: agentOpts.role } : {}),
        ...(agentOpts.mutatesCode ? { mutatesCode: true } : {}),
        ...(agentOpts.executionMode === "single_turn" || agentOpts.executionMode === "react"
          ? { executionMode: agentOpts.executionMode }
          : {}),
        ...(typeof agentOpts.maxToolSteps === "number" ? { maxToolSteps: agentOpts.maxToolSteps } : {}),
        ...(typeof agentOpts.taskInstruction === "string" ? { taskInstruction: agentOpts.taskInstruction } : {}),
        ...(agentOpts.nodeResultIds?.length ? { nodeResultIds: [...agentOpts.nodeResultIds] } : {}),
        ...(agentOpts.modelSettingsOverride
          ? { modelSettingsOverride: { ...agentOpts.modelSettingsOverride } }
          : {}),
        ...(agentOpts.activeTools !== undefined ? { activeTools: [...agentOpts.activeTools] } : {}),
        ...(agentOpts.activeSkills !== undefined ? { activeSkills: [...agentOpts.activeSkills] } : {}),
        ...(typeof agentOpts.includeWorkspaceInstructions === "boolean"
          ? { includeWorkspaceInstructions: agentOpts.includeWorkspaceInstructions }
          : {}),
        ...(agentOpts.workspaceId !== undefined ? { workspaceId: agentOpts.workspaceId } : {}),
        ...(agentOpts.sessionMode === "stateless" ||
        agentOpts.sessionMode === "node" ||
        agentOpts.sessionMode === "shared"
          ? { sessionMode: agentOpts.sessionMode }
          : {}),
        ...(typeof agentOpts.sessionKey === "string" && agentOpts.sessionKey.trim()
          ? { sessionKey: agentOpts.sessionKey.trim() }
          : {}),
        ...(agentOpts.resumePromptMode === "delta" || agentOpts.resumePromptMode === "full"
          ? { resumePromptMode: agentOpts.resumePromptMode }
          : {}),
        ...(agentOpts.inputMode === "auto" || agentOpts.inputMode === "last_value"
          ? { inputMode: agentOpts.inputMode }
          : {}),
        ...(typeof agentOpts.reinvokeOnClarification === "boolean"
          ? { reinvokeOnClarification: agentOpts.reinvokeOnClarification }
          : {}),
        ...(typeof agentOpts.shortTermMemoryMaxTokens === "number"
          ? { shortTermMemoryMaxTokens: agentOpts.shortTermMemoryMaxTokens }
          : {}),
      };
      break;
    }
    case "tool":
      config = {
        toolId: options?.toolId ?? null,
        ...(options?.agentId ? { agentId: options.agentId } : {}),
        ...(options?.nodeResultIds?.length ? { nodeResultIds: [...options.nodeResultIds] } : {}),
      };
      break;
    case "approval": {
      const appOpts = (options ?? {}) as Partial<ApprovalNodeConfig>;
      config = {
        message: typeof appOpts.message === "string" ? appOpts.message : "Approve to continue?",
        approvalType: appOpts.approvalType ?? "manual",
        timeoutSeconds: typeof appOpts.timeoutSeconds === "number" ? appOpts.timeoutSeconds : 300,
        ...(appOpts.reviewInput === true ? { reviewInput: true } : {}),
        ...(appOpts.requireFreshApproval === true ? { requireFreshApproval: true } : {}),
        ...(appOpts.gateId ? { gateId: appOpts.gateId } : {}),
        ...(appOpts.requiredRoles ? { requiredRoles: [...appOpts.requiredRoles] } : {}),
        ...(appOpts.onTimeout ? { onTimeout: appOpts.onTimeout } : {}),
        ...(appOpts.allowedDecisions ? { allowedDecisions: [...appOpts.allowedDecisions] } : {}),
      };
      break;
    }
    case "memory": {
      const memOpts = (options ?? {}) as Partial<MemoryNodeConfig>;
      config = {
        memoryType: memOpts.memoryType ?? "short_term",
        mode: memOpts.mode ?? "read_write",
        key: typeof memOpts.key === "string" ? memOpts.key : "",
        ...(memOpts.writeSource ? { writeSource: memOpts.writeSource } : {}),
      };
      break;
    }
    case "condition": {
      const condOpts = (options ?? {}) as Partial<ConditionNodeConfig>;
      config = {
        branches: Array.isArray(condOpts.branches)
          ? condOpts.branches.map((b) => ({ ...b }))
          : [
              { key: "yes", label: "Yes" },
              { key: "no", label: "No" },
            ],
        ...(condOpts.valueSource ? { valueSource: condOpts.valueSource } : {}),
        ...(typeof condOpts.valueField === "string" ? { valueField: condOpts.valueField } : {}),
        ...(typeof condOpts.unknownRoute === "string" ? { unknownRoute: condOpts.unknownRoute } : {}),
        ...(typeof condOpts.errorRoute === "string" ? { errorRoute: condOpts.errorRoute } : {}),
        ...(condOpts.workPackages ? { workPackages: condOpts.workPackages.map((item) => ({ ...item })) } : {}),
      };
      break;
    }
    case "input": {
      const inOpts = (options ?? {}) as Partial<InputNodeConfig>;
      config = {
        inputKey: typeof inOpts.inputKey === "string" ? inOpts.inputKey : "input",
        description: typeof inOpts.description === "string" ? inOpts.description : "",
      };
      break;
    }
    case "output": {
      const outOpts = (options ?? {}) as Partial<OutputNodeConfig>;
      config = {
        outputKey: typeof outOpts.outputKey === "string" ? outOpts.outputKey : "output",
        description: typeof outOpts.description === "string" ? outOpts.description : "",
        ...(outOpts.inputMode === "last_value" || outOpts.inputMode === "join"
          ? { inputMode: outOpts.inputMode }
          : {}),
      };
      break;
    }
    case "parallel_split": {
      const splitOpts = (options ?? {}) as Partial<ParallelSplitNodeConfig>;
      config = {
        ...(typeof splitOpts.label === "string" ? { label: splitOpts.label } : {}),
        ...(Array.isArray(splitOpts.branchKeys) ? { branchKeys: [...splitOpts.branchKeys] } : {}),
      };
      break;
    }
    case "parallel_join": {
      const joinOpts = (options ?? {}) as Partial<ParallelJoinNodeConfig>;
      config = {
        joinPolicy: joinOpts.joinPolicy ?? "all_success",
        ...(joinOpts.reviewSelection ? { reviewSelection: { ...joinOpts.reviewSelection } } : {}),
        ...(Array.isArray(joinOpts.requiredBranchKeys) ? { requiredBranchKeys: [...joinOpts.requiredBranchKeys] } : {}),
        ...(typeof joinOpts.branchTimeoutMs === "number" ? { branchTimeoutMs: joinOpts.branchTimeoutMs } : {}),
      };
      break;
    }
    case "subgraph": {
      const subOpts = (options ?? {}) as Partial<SubgraphNodeConfig>;
      config = {
        workflowId: typeof subOpts.workflowId === "string" ? subOpts.workflowId : "",
        inputMappings: Array.isArray(subOpts.inputMappings) ? subOpts.inputMappings.map((m) => ({ ...m })) : [],
        outputMappings: Array.isArray(subOpts.outputMappings) ? subOpts.outputMappings.map((m) => ({ ...m })) : [],
      };
      break;
    }
    case "dynamic_fanout": {
      const fanoutOpts = (options ?? {}) as Partial<DynamicFanoutNodeConfig>;
      config = {
        ...(typeof fanoutOpts.label === "string" && fanoutOpts.label.trim()
          ? { label: fanoutOpts.label.trim() }
          : {}),
        ...(typeof fanoutOpts.targetAgentId === "string" && fanoutOpts.targetAgentId.trim()
          ? { targetAgentId: fanoutOpts.targetAgentId.trim() }
          : {}),
        ...(typeof fanoutOpts.workflowId === "string" && fanoutOpts.workflowId.trim()
          ? { workflowId: fanoutOpts.workflowId.trim() }
          : {}),
        ...(typeof fanoutOpts.itemsField === "string" && fanoutOpts.itemsField.trim()
          ? { itemsField: fanoutOpts.itemsField.trim() }
          : {}),
        ...(typeof fanoutOpts.itemPromptTemplate === "string" && fanoutOpts.itemPromptTemplate.trim()
          ? { itemPromptTemplate: fanoutOpts.itemPromptTemplate }
          : {}),
        maxConcurrency:
          typeof fanoutOpts.maxConcurrency === "number" && Number.isInteger(fanoutOpts.maxConcurrency)
            ? fanoutOpts.maxConcurrency
            : DEFAULT_DYNAMIC_FANOUT_CONCURRENCY,
        maxItems:
          typeof fanoutOpts.maxItems === "number" && Number.isInteger(fanoutOpts.maxItems)
            ? fanoutOpts.maxItems
            : DEFAULT_DYNAMIC_FANOUT_MAX_ITEMS,
        ...(typeof fanoutOpts.aggregateField === "string" && fanoutOpts.aggregateField.trim()
          ? { aggregateField: fanoutOpts.aggregateField.trim() }
          : {}),
        failFast: fanoutOpts.failFast ?? false,
        ...(typeof fanoutOpts.taskInstruction === "string" && fanoutOpts.taskInstruction.trim()
          ? { taskInstruction: fanoutOpts.taskInstruction.trim() }
          : {}),
        ...(fanoutOpts.sessionMode === "stateless" || fanoutOpts.sessionMode === "node"
          ? { sessionMode: fanoutOpts.sessionMode }
          : {}),
      };
      break;
    }
  }

  return {
    id: uid(type),
    type,
    position: { x: Math.round(position.x), y: Math.round(position.y) },
    config,
  };
}

export interface CreateEdgeInput {
  source: string;
  target: string;
  kind?: WorkflowEdgeKind;
  label?: string;
  branchKey?: string;
  metadata?: Record<string, unknown>;
}

export function createEdge(input: CreateEdgeInput): WorkflowEdge {
  return {
    id: uid("edge"),
    source: input.source,
    target: input.target,
    kind: input.kind ?? "normal",
    label: input.label ?? "",
    branchKey: input.branchKey ?? "",
    ...(input.metadata ? { metadata: structuredCloneSafe(input.metadata) } : {}),
  };
}

/**
 * Return the workflow domain payload without React Flow-only fields.
 * Positions remain as layout metadata on domain nodes; execution is defined
 * exclusively by node types/configuration and edge endpoints.
 */
export function serializeWorkflowDefinition(definition: WorkflowDefinition): WorkflowDefinition {
  if (!definition || typeof definition !== "object") throw new Error("Workflow definition must be an object.");
  if (!Array.isArray(definition.nodes) || !Array.isArray(definition.edges)) {
    throw new Error("Workflow definition must contain nodes and edges arrays.");
  }
  return structuredCloneSafe({
    id: definition.id,
    schemaVersion: definition.schemaVersion ?? 2,
    name: definition.name,
    nodes: definition.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: { x: node.position.x, y: node.position.y },
      config: node.config,
      ...(node.retryPolicy ? { retryPolicy: node.retryPolicy } : {}),
      ...(node.contract ? { contract: node.contract } : {}),
    })),
    edges: definition.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
      label: edge.label,
      branchKey: edge.branchKey,
      ...(edge.metadata ? { metadata: edge.metadata } : {}),
    })),
    updatedAt: definition.updatedAt,
    ...(definition.ownerId ? { ownerId: definition.ownerId } : {}),
    ...(definition.tenantId ? { tenantId: definition.tenantId } : {}),
    ...(definition.archetype ? { archetype: definition.archetype } : {}),
    ...(definition.archetypeConfig ? { archetypeConfig: definition.archetypeConfig } : {}),
    ...(definition.episodicMemoryScope === "organization" ? { episodicMemoryScope: definition.episodicMemoryScope } : {}),
  });
}

/**
 * Normalize a persisted workflow back into the domain model. The legacy edge
 * `type` field is accepted during migration, but never emitted by serialization.
 */
export function deserializeWorkflowDefinition(raw: unknown): WorkflowDefinition {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Workflow definition must be an object.");
  }
  const value = raw as Record<string, unknown>;
  if (!Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    throw new Error("Workflow definition must contain nodes and edges arrays.");
  }
  const definition = {
    ...value,
    schemaVersion: Number.isInteger(value.schemaVersion) && Number(value.schemaVersion) >= 1 ? Number(value.schemaVersion) : 1,
    nodes: value.nodes.map((rawNode) => {
      const node = (rawNode ?? {}) as Record<string, unknown>;
      const position = (node.position ?? {}) as Record<string, unknown>;
      // Preserve a supplied contract verbatim until server validation runs.
      // Normalizing here would silently discard malformed or unknown fields
      // and could turn invalid author input into a valid-looking workflow.
      const hasContract = Object.prototype.hasOwnProperty.call(node, "contract");
      const { contract: rawContract, ...nodeRest } = node;
      return {
        ...nodeRest,
        id: typeof node.id === "string" ? node.id : "",
        type: node.type,
        position: {
          x: typeof position.x === "number" && Number.isFinite(position.x) ? position.x : 0,
          y: typeof position.y === "number" && Number.isFinite(position.y) ? position.y : 0,
        },
        config: node.config && typeof node.config === "object" && !Array.isArray(node.config) ? node.config : {},
        ...(hasContract ? { contract: rawContract as NodeContract } : {}),
      };
    }),
    edges: value.edges.map((rawEdge) => {
      const edge = (rawEdge ?? {}) as Record<string, unknown>;
      return {
        ...edge,
        kind: edge.kind ?? edge.type ?? "normal",
        label: typeof edge.label === "string" ? edge.label : "",
        branchKey: typeof edge.branchKey === "string" ? edge.branchKey : "",
      };
    }),
  } as WorkflowDefinition;
  if ((definition.schemaVersion as number) > 2) throw new Error(`Workflow schema version ${String(definition.schemaVersion)} is newer than supported version 2.`);
  return serializeWorkflowDefinition({ ...definition, schemaVersion: 2 });
}

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createEmptyDefinition(name?: string): WorkflowDefinition {
  return {
    id: uid("wf"),
    schemaVersion: 2,
    name: name ?? "Untitled Workflow",
    nodes: [],
    edges: [],
    updatedAt: nowIso(),
  };
}

export function createSingleAgentWorkflow(agent: AgentRecord, name = "Single Agent Task Workflow"): WorkflowDefinition {
  const inputNode = createNode("input", { x: 100, y: 100 });
  const agentNode = createNode("agent", { x: 300, y: 100 }, { agentId: agent.id });
  const outputNode = createNode("output", { x: 500, y: 100 });
  const edge1 = createEdge({ source: inputNode.id, target: agentNode.id });
  const edge2 = createEdge({ source: agentNode.id, target: outputNode.id });
  return {
    id: uid("wf-task"),
    schemaVersion: 2,
    name,
    nodes: [inputNode, agentNode, outputNode],
    edges: [edge1, edge2],
    updatedAt: nowIso(),
  };
}

export function nodeConfig<T extends WorkflowNodeConfig>(node: WorkflowNode): T {
  return node.config as T;
}

/** A workflow can use a tool directly or as part of an agent step. */
export function referencesTool(node: WorkflowNode, toolId: string): boolean {
  if (node.type === "tool") return (node.config as ToolNodeConfig).toolId === toolId;
  if (node.type !== "agent") return false;
  const active = (node.config as AgentNodeConfig).activeTools;
  return Array.isArray(active) && active.includes(toolId);
}

export function removeToolNodes(workflow: WorkflowDefinition, toolId: string): WorkflowDefinition {
  const removed = new Set(workflow.nodes.filter(node => node.type === "tool" && referencesTool(node, toolId)).map(node => node.id));
  const nodes = workflow.nodes.filter(node => !removed.has(node.id)).map(node => {
    if (!referencesTool(node, toolId)) return node;
    const config = node.config as AgentNodeConfig;
    // Keep an explicit empty list: undefined would enable all base-agent tools.
    return { ...node, config: { ...config, activeTools: config.activeTools?.filter(id => id !== toolId) } };
  });
  return { ...workflow, nodes, edges: workflow.edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target)) };
}

/** Whether a workflow node explicitly references a Studio Skill ID. */
export function referencesSkill(node: WorkflowNode, skillId: string): boolean {
  if (node.type !== "agent") return false;
  const active = (node.config as AgentNodeConfig).activeSkills;
  return Array.isArray(active) && active.includes(skillId);
}

/** Remove a Studio Skill ID from every agent node's `activeSkills`, preserving explicit `[]` vs `undefined`. */
export function removeSkillReferences(workflow: WorkflowDefinition, skillId: string): WorkflowDefinition {
  const nodes = workflow.nodes.map((node) => {
    if (!referencesSkill(node, skillId)) return node;
    const config = node.config as AgentNodeConfig;
    return {
      ...node,
      config: {
        ...config,
        activeSkills: config.activeSkills?.filter((id) => id !== skillId),
      },
    };
  });
  return { ...workflow, nodes };
}

export function getUpstreamNodeIds(definition: WorkflowDefinition, nodeId: string): Set<string> {
  const sourcesByTarget = new Map<string, string[]>();
  for (const { source, target } of definition.edges) {
    const sources = sourcesByTarget.get(target) ?? [];
    sources.push(source);
    sourcesByTarget.set(target, sources);
  }

  const seen = new Set([nodeId]);
  const pending = [nodeId];
  for (const target of pending) {
    for (const source of sourcesByTarget.get(target) ?? []) {
      if (seen.has(source)) continue;
      seen.add(source);
      pending.push(source);
    }
  }
  seen.delete(nodeId);
  return seen;
}

export function validateNodeResultSources(
  definition: WorkflowDefinition,
  nodeId: string,
  sourceIds: unknown,
): { code: string; message: string }[] {
  if (sourceIds === undefined) return [];
  if (!Array.isArray(sourceIds) || sourceIds.some((id) => typeof id !== "string" || !id.trim())
      || new Set(sourceIds).size !== sourceIds.length) {
    return [{ code: "INVALID_NODE_RESULT_SOURCES", message: "Upstream result sources must be an array of unique node IDs." }];
  }
  if (!sourceIds.length) return [];
  const upstream = getUpstreamNodeIds(definition, nodeId);
  return sourceIds.filter((id) => !upstream.has(id)).map((id) => ({
    code: "INVALID_NODE_RESULT_SOURCE",
    message: 'Result source "' + id + '" must be upstream of this node.',
  }));
}

/**
 * Upgrade legacy inline tool nodes (`{ toolId, name, description, config }`) into
 * registry references, synthesizing a ToolRecord per unique legacy node when one
 * isn't already present in `tools`. Idempotent — nodes already in the new
 * `{ toolId }` shape are left untouched.
 */
export function migrateWorkflowToolNodes(
  definition: WorkflowDefinition,
  tools: ToolRecord[]
): { definition: WorkflowDefinition; newTools: ToolRecord[] } {
  const known = new Set(tools.map((tool) => tool.id));
  const newTools: ToolRecord[] = [];
  const nodes = definition.nodes.map((node) => {
    if (node.type !== "tool") return node;
    const config = node.config as ToolNodeConfig & LegacyToolNodeConfig;
    const isLegacy = "name" in config || "description" in config || "config" in config;
    if (!isLegacy && (config.toolId === null || (typeof config.toolId === "string" && known.has(config.toolId)))) return node;
    const stamp = nowIso();
    const id = typeof config.toolId === "string" && config.toolId && !known.has(config.toolId) ? config.toolId : uid("tool");
    const record: ToolRecord = {
      id,
      name: typeof config.name === "string" && config.name.trim() ? config.name : "Migrated Tool",
      description: typeof config.description === "string" ? config.description : "",
      category: "function",
      inputSchema: { type: "object", properties: {} },
      outputSchema: { type: "object", properties: {} },
      configuration: config.config && typeof config.config === "object" ? config.config : {},
      enabled: true,
      impact: "read-only",
      metadata: {},
      createdAt: stamp,
      updatedAt: stamp,
    };
    known.add(id);
    newTools.push(record);
    return { ...node, config: { toolId: id } };
  });
  return { definition: { ...definition, nodes }, newTools };
}

export type RunStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "waiting_for_human";

export type RunEventType =
  | "run.created"
  | "run.started"
  | "run.paused"
  | "run.resumed"
  | "run.completed"
  | "run.failed"
  | "run.cancelled"
  | "branch.cancelled"
  | "branch.skipped"
  | "node.started"
  | "node.completed"
  | "node.failed"
  | "node.retrying"
  | "edge.traversed"
  | "agent.started"
  | "agent.context_resolved"
  | "agent.completed"
  | "agent.failed"
  | "llm.started"
  | "llm.completed"
  | "llm.failed"
  | "tool.started"
  | "tool.completed"
  | "tool.failed"
  | "human_approval.requested"
  | "human_approval.approved"
  | "human_approval.rejected"
  | "human_approval.needs_clarification"
  | "human_approval.resolved"
  | "human_approval.rejection_halt"
  | "node.loop_limit_reached"
  | "node.loop_iteration"
  | "parallel.branch_started"
  | "parallel.branch_completed"
  | "parallel.branch_failed"
  | "subgraph.entered"
  | "subgraph.exited"
  | "subgraph.failed"
  | "fanout.started"
  | "fanout.item_started"
  | "fanout.item_completed"
  | "fanout.item_failed"
  | "fanout.completed"
  | "state.updated"
  | "memory.read"
  | "memory.write"
  | "log";

export interface Run {
  id: string;
  workflowId: string;
  taskId?: string;
  status: RunStatus;
  startedAt: string;
  completedAt?: string;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  /**
   * Deterministic structured result of the run lifecycle: success,
   * validation failure, operational failure, policy rejection, blocked,
   * needs-human, or unknown. Persisted alongside the run record.
   */
  result?: NodeResultEnvelope;
  error?: string;
  currentNodeId?: string;
  metadata: Record<string, unknown>;
  ownerId?: string;
  tenantId?: string;
  /** Who started the run (US3 / D-5): user, service, schedule or trigger. */
  initiatorKind?: "user" | "service" | "schedule" | "trigger";
  /** Server-owned durable provenance; absent on legacy runs. Never read from metadata. */
  serverInitiated?: boolean;
  /** Membership version observed when execution started; D-5 audit field. */
  membershipVersionAtStart?: number;
  executionOwnerId?: string;
  executionLeaseExpiresAt?: string;
  executionHeartbeatAt?: string;
  /** Present on checkpoint-forked child runs; projected from metadata. */
  forkedFromRunId?: string;
  forkedFromCheckpointId?: string;
  forkedAtNodeId?: string;
}

export interface RunCreateRequest {
  workflow: WorkflowDefinition;
  agents: AgentRecord[];
  tools?: ToolRecord[];
  skills?: import("./skillConfiguration").SkillRecord[];
  input?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  taskId?: string;
}

export interface RunCreateResponse {
  runId: string;
}

export interface AgentTestRequest { agent: AgentRecord; input: Record<string, unknown> }

export { ConfigurationValidationError, assertNoCredentials, credentialIssues, validateAgent, reasoningEffortOptions, modelSettingsSchema, API_PROVIDER_SCHEMAS, removeAgentNodes } from "./agentConfiguration";

export {
  REASONING_EFFORT_SLUG_PATTERN,
  PROVIDER_ID_PATTERN,
  isValidReasoningEffortValue,
  isValidProviderId,
  isValidModelId,
  isDiscoverableBackendType,
  isCustomCatalogKind,
  type CatalogSource,
  type DiscoverableBackendType,
  type KnownReasoningEffort,
  type ReasoningEffortValue,
  type DiscoveredProvider,
  type DiscoveredModel,
  type DiscoveredReasoningEffort,
  type ProviderCatalogResponse,
  type ModelCatalogResponse,
  type CustomCatalogKind,
  type CustomCatalogEntry,
} from "./capabilityCatalog";

export {
  resolveEffectiveAgentStepConfig,
  validateAgentNodeStepConfig,
  INVALID_AGENT_NODE_TASK_INSTRUCTION,
  INVALID_AGENT_NODE_MODEL_OVERRIDE,
  UNSUPPORTED_STEP_MODEL_OVERRIDE,
  INVALID_AGENT_NODE_ACTIVE_TOOLS,
  UNSUPPORTED_STEP_ACTIVE_TOOLS,
  INVALID_AGENT_NODE_ACTIVE_SKILLS,
  INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS,
  INVALID_AGENT_NODE_WORKSPACE_ID,
  supportsActiveTools,
  INCOMPATIBLE_STEP_CONFIG_FOR_AGENT,
  INVALID_AGENT_NODE_SESSION_MODE,
  INVALID_AGENT_NODE_SESSION_KEY,
  INVALID_AGENT_NODE_RESUME_PROMPT_MODE,
  INVALID_AGENT_NODE_INPUT_MODE,
  INVALID_AGENT_NODE_REINVOKE_ON_CLARIFICATION,
  INVALID_AGENT_NODE_SHORT_TERM_MEMORY_MAX_TOKENS,
  MIN_STEP_SHORT_TERM_MEMORY_MAX_TOKENS,
  MAX_STEP_SHORT_TERM_MEMORY_MAX_TOKENS,
  MIN_SHORT_TERM_MEMORY_MAX_TOKENS,
  MAX_SHORT_TERM_MEMORY_MAX_TOKENS,
} from "./agentStepConfig";
export type {
  StepConfigIssue,
  StepConfigIssueCode,
  EffectiveAgentStepConfig,
  ResolveEffectiveAgentStepConfigInput,
} from "./agentStepConfig";

export interface RunEvent {
  id: string;
  runId: string;
  type: RunEventType;
  timestamp: string;
  nodeId?: string;
  agentId?: string;
  toolId?: string;
  parentEventId?: string;
  sequence: number;
  payload: Record<string, unknown>;
}

export type Phase2TaskStatus =
  | "backlog"
  | "ready"
  | "queued"
  | "running"
  | "blocked"
  | "waiting_for_human"
  | "completed"
  | "failed"
  | "cancelled";

export type LegacyTaskStatus =
  | "todo"
  | "planning"
  | "in_progress"
  | "waiting_tool"
  | "review"
  | "done"
  | "in_review"
  | "paused";

export type TaskStatus = Phase2TaskStatus | LegacyTaskStatus;

export type TaskPriority = "high" | "medium" | "low";

export interface TaskRecord {
  id: string;
  revision?: string;
  title: string;
  description: string;
  priority: TaskPriority;
  status: TaskStatus;
  assignedAgent: string | null;
  assignedAgents: string[];
  workflowId?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  parentTaskId?: string | null;
  dependencies: string[];
  runId?: string | null;
  output: string | null;
  lastError?: string | null;
  retryCount: number;
  paused: boolean;
  metadata: Record<string, unknown>;
  ownerId?: string;
  tenantId?: string;
}

export const LEGACY_TO_CANONICAL_STATUS: Record<LegacyTaskStatus, Phase2TaskStatus> = {
  todo: "backlog",
  planning: "ready",
  in_progress: "running",
  waiting_tool: "blocked",
  review: "waiting_for_human",
  in_review: "waiting_for_human",
  done: "completed",
  paused: "blocked",
};

export function toCanonicalStatus(status: TaskStatus): Phase2TaskStatus {
  if (status in LEGACY_TO_CANONICAL_STATUS) {
    return LEGACY_TO_CANONICAL_STATUS[status as LegacyTaskStatus];
  }
  return status as Phase2TaskStatus;
}

export const CANONICAL_STATUS_TRANSITIONS: Record<Phase2TaskStatus, Phase2TaskStatus[]> = {
  backlog: ["ready", "queued", "running", "cancelled"],
  ready: ["backlog", "queued", "running", "cancelled"],
  queued: ["running", "ready", "cancelled", "blocked"],
  running: ["blocked", "waiting_for_human", "completed", "failed", "cancelled", "ready"],
  blocked: ["running", "ready", "failed", "cancelled", "queued"],
  waiting_for_human: ["running", "completed", "failed", "cancelled"],
  completed: ["ready", "backlog"],
  failed: ["ready", "queued", "running", "backlog"],
  cancelled: ["ready", "backlog"],
};

export const DEP_GATED_CANONICAL_STATUSES: Phase2TaskStatus[] = [
  "queued",
  "running",
  "waiting_for_human",
  "completed",
];

export function canTransitionStatus(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return false;
  const canonicalFrom = toCanonicalStatus(from);
  const canonicalTo = toCanonicalStatus(to);
  if (canonicalFrom === canonicalTo) return true;
  return (CANONICAL_STATUS_TRANSITIONS[canonicalFrom] ?? []).includes(canonicalTo);
}

export function isStatusDependencyGated(status: TaskStatus): boolean {
  return DEP_GATED_CANONICAL_STATUSES.includes(toCanonicalStatus(status));
}

export function isCompletedStatus(status: TaskStatus): boolean {
  return toCanonicalStatus(status) === "completed";
}

// ============================================================================
// Feature 005: Event Routines, Triggers, Comments, Webhooks & Heartbeats
// ============================================================================

export type TaskCommentAuthorType = "user" | "agent" | "system";

export interface TaskComment {
  id: string;
  tenantId: string;
  taskId: string;
  authorId: string;
  authorType: TaskCommentAuthorType;
  content: string;
  mentions: string[];
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type TriggerEventType =
  | "task_assignment"
  | "task_comment"
  | "task_mention"
  | "routine_tick"
  | "webhook_inbound"
  | "approval_resolved";

export type TriggerTargetType = "agent" | "workflow" | "task";

export type TriggerEventStatus = "pending" | "processing" | "processed" | "failed" | "dead_letter";

export interface TriggerEvent {
  id: string;
  tenantId: string;
  eventType: TriggerEventType;
  targetType: TriggerTargetType;
  targetId: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: TriggerEventStatus;
  retryCount: number;
  maxRetries: number;
  nextRetryAt?: string | null;
  lockedBy?: string | null;
  lockedUntil?: string | null;
  lastError?: string | null;
  dispatchedRunId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RoutineScheduleType = "cron" | "interval";
export type RoutineMisfirePolicy = "skip" | "coalesce" | "enqueue";

export interface RoutineRecord {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  scheduleType: RoutineScheduleType;
  scheduleExpr: string;
  timezone: string;
  targetType: "workflow" | "agent" | "task";
  targetId: string;
  inputPayload: Record<string, unknown>;
  misfirePolicy: RoutineMisfirePolicy;
  enabled: boolean;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
  ownerId: string;
}

export type RoutineHistoryStatus = "success" | "failed" | "skipped";

export interface RoutineHistoryRecord {
  id: string;
  tenantId: string;
  routineId: string;
  scheduledAt: string;
  executedAt: string;
  status: RoutineHistoryStatus;
  runId?: string | null;
  error?: string | null;
  createdAt: string;
}

export interface WebhookTriggerRecord {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  secretHash: string;
  targetType: "workflow" | "agent";
  targetId: string;
  enabled: boolean;
  rateLimitPerMinute: number;
  createdAt: string;
  updatedAt: string;
  ownerId: string;
}

export type WebhookDeliveryStatus = "accepted" | "rejected" | "failed";

export interface WebhookDeliveryRecord {
  id: string;
  tenantId: string;
  triggerId: string;
  idempotencyKey?: string | null;
  deliveredAt: string;
  status: WebhookDeliveryStatus;
  httpStatus: number;
  errorReason?: string | null;
  runId?: string | null;
  payloadSummary: Record<string, unknown>;
  durationMs: number;
}

export interface AgentHeartbeatSettings {
  agentId: string;
  tenantId: string;
  enabled: boolean;
  intervalSeconds: number;
  lastHeartbeatAt?: string | null;
  nextHeartbeatAt?: string | null;
  lockedBy?: string | null;
  lockedUntil?: string | null;
}
