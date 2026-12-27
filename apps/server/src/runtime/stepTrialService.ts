import {
  assertNoCredentials,
  enforcePayloadBound,
  enforceSchema,
  isStepTrialRunnableNodeType,
  MAX_SUBGRAPH_DEPTH,
  migrateNodeContract,
  resolveBranchRoute,
  STEP_TRIAL_UNSUPPORTED_NODE_TYPES,
  uid,
  validateAgainstSchema,
  type AgentNodeConfig,
  type AgentRecord,
  type ApprovalNodeConfig,
  type ConditionNodeConfig,
  type MemoryNodeConfig,
  type SkillRecord,
  type StepTrialEffectKind,
  type StepTrialRequest,
  type StepTrialResponse,
  type StepTrialRecentInputResponse,
  type SubgraphNodeConfig,
  type ToolNodeConfig,
  type ToolRecord,
  type WorkflowDefinition,
  type WorkflowNode,
} from "@multi-agent/types";
import type { AgentRuntime, TrustedCredentialPrincipal } from "../../../../src/agents/runtime";
import type { ToolRuntime } from "../../../../src/tools";
import type { MemoryAccessContext } from "../../../../src/memory/contracts";
import type { StudioStore } from "../../../../src/studio/contracts";
import type { RequestPrincipal } from "../auth/principal";
import type { RunStoreContract } from "./runStore";
import { redact } from "../adapters/langGraphEventAdapter";
import { boundJsonValue, boundedBytesFromEnvironment } from "../../../../src/runtime/boundedValue";
import { createStudioSubgraphRunner } from "../compiler/subgraphRunner";
import { resolveAgentToolsForRuntime, resolveStepSkillsAndWorkspace } from "../compiler/workflowCompiler";
import { memoryOutput, WorkflowMemoryStore } from "./workflowMemory";
import { ApiError, CodedApiError } from "../api/shared/http";

const MAX_RESPONSE_BYTES = boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);

export interface StepTrialDependencies {
  store: RunStoreContract;
  studioStore?: StudioStore;
  agentRuntime: Pick<AgentRuntime, "execute">;
  toolRuntime?: Pick<ToolRuntime, "execute">;
  workflowMemory?: WorkflowMemoryStore | { execute: WorkflowMemoryStore["execute"] };
}

function sanitize(value: unknown): unknown {
  return boundJsonValue(redact(value), MAX_RESPONSE_BYTES);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function payloadRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
}

function nodeLabel(node: WorkflowNode): string {
  const label = (node.config as { label?: unknown }).label;
  return typeof label === "string" && label.trim() ? label.trim() : node.id;
}

export function classifyStepTrialEffects(
  node: WorkflowNode,
  _workflow: WorkflowDefinition,
  agents: AgentRecord[],
  tools: ToolRecord[],
): StepTrialEffectKind[] {
  const effects = new Set<StepTrialEffectKind>();
  if (node.type === "agent") {
    effects.add("model_quota");
    const agentId = (node.config as AgentNodeConfig).agentId;
    const agent = agents.find((item) => item.id === agentId);
    const active = (node.config as AgentNodeConfig).activeTools ?? agent?.tools ?? [];
    for (const toolId of active) {
      const tool = tools.find((item) => item.id === toolId);
      if (!tool) continue;
      effects.add(tool.category === "mcp" ? "mcp_tool" : "external_tool");
    }
    if (agent?.memory?.enabled) effects.add("memory_write");
  } else if (node.type === "tool") {
    const toolId = (node.config as ToolNodeConfig).toolId;
    const tool = tools.find((item) => item.id === toolId);
    effects.add(tool?.category === "mcp" ? "mcp_tool" : "external_tool");
  } else if (node.type === "memory") {
    const mode = (node.config as MemoryNodeConfig).mode;
    if (mode === "write" || mode === "read_write") effects.add("memory_write");
  } else if (node.type === "approval") {
    effects.add("approval_notification");
  } else if (node.type === "subgraph") {
    effects.add("subgraph_execution");
    effects.add("model_quota");
  }
  return [...effects];
}

async function collectWorkflowAgents(
  deps: StepTrialDependencies,
  workflow: WorkflowDefinition,
  principal: RequestPrincipal,
  seed: AgentRecord[],
): Promise<AgentRecord[]> {
  if (!deps.studioStore) return seed;
  const byId = new Map(seed.map((agent) => [agent.id, agent]));
  const ids = [...new Set(workflow.nodes.flatMap((node) => {
    const cfg = node.config as { agentId?: string | null; targetAgentId?: string | null };
    return [cfg.agentId ?? cfg.targetAgentId].filter((id): id is string => Boolean(id));
  }))];
  for (const id of ids) {
    if (byId.has(id)) continue;
    const agent = await deps.studioStore.getAgent(id, principal);
    if (agent) byId.set(id, agent);
  }
  return [...byId.values()];
}

function finiteTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

async function collectSubgraphAgents(
  deps: StepTrialDependencies,
  childWorkflowId: string,
  principal: RequestPrincipal,
  seed: AgentRecord[],
  depth = 0,
  seen = new Set<string>(),
): Promise<AgentRecord[]> {
  if (!deps.studioStore || !childWorkflowId || depth > MAX_SUBGRAPH_DEPTH || seen.has(childWorkflowId)) {
    return seed;
  }
  seen.add(childWorkflowId);
  const child = await deps.studioStore.getWorkflow(childWorkflowId, principal);
  if (!child) return seed;
  let merged = await collectWorkflowAgents(deps, child, principal, seed);
  for (const childNode of child.nodes) {
    if (childNode.type !== "subgraph") continue;
    const nestedId = (childNode.config as SubgraphNodeConfig).workflowId;
    if (nestedId) {
      merged = await collectSubgraphAgents(deps, nestedId, principal, merged, depth + 1, seen);
    }
  }
  return merged;
}

async function classifyStepTrialEffectsDeep(
  deps: StepTrialDependencies,
  node: WorkflowNode,
  workflow: WorkflowDefinition,
  agents: AgentRecord[],
  tools: ToolRecord[],
  principal: RequestPrincipal,
  depth = 0,
  seen = new Set<string>(),
): Promise<StepTrialEffectKind[]> {
  const effects = new Set<StepTrialEffectKind>(classifyStepTrialEffects(node, workflow, agents, tools));
  if (node.type !== "subgraph" || !deps.studioStore || depth >= MAX_SUBGRAPH_DEPTH) return [...effects];
  const childId = (node.config as SubgraphNodeConfig).workflowId;
  if (!childId || seen.has(childId)) return [...effects];
  seen.add(childId);
  const child = await deps.studioStore.getWorkflow(childId, principal);
  if (!child) return [...effects];
  const childAgents = await collectWorkflowAgents(deps, child, principal, agents);
  for (const childNode of child.nodes) {
    for (const effect of await classifyStepTrialEffectsDeep(deps, childNode, child, childAgents, tools, principal, depth + 1, seen)) {
      effects.add(effect);
    }
  }
  return [...effects];
}

function disclosureFor(node: WorkflowNode, effects: StepTrialEffectKind[]): string {
  return `Running this ${nodeLabel(node)} step will perform: ${effects.join(", ")}. Confirm to execute a live trial.`;
}

function previewFor(node: WorkflowNode, input: unknown): StepTrialResponse["preview"] {
  if (node.type === "approval") {
    const config = node.config as ApprovalNodeConfig;
    return { kind: "approval", summary: config.message || "Approval request preview", details: sanitize({ message: config.message, input }) };
  }
  if (node.type === "memory") {
    const config = node.config as MemoryNodeConfig;
    return { kind: "memory_write", summary: `Would ${config.mode} ${config.memoryType} key "${config.key}"`, details: sanitize({ memoryType: config.memoryType, key: config.key, mode: config.mode }) };
  }
  if (node.type === "subgraph") {
    const config = node.config as SubgraphNodeConfig;
    return { kind: "subgraph", summary: `Would run nested workflow ${config.workflowId}`, details: sanitize({ workflowId: config.workflowId, input }) };
  }
  return { kind: "generic", summary: `Preview for ${node.type} step`, details: sanitize(input) };
}

function conditionRequested(config: ConditionNodeConfig, input: unknown): unknown {
  if (typeof input === "string") return input;
  const record = asRecord(input);
  if (config.valueSource === "last_value") {
    if (config.valueField && record[config.valueField] !== undefined) return record[config.valueField];
    return record.branch ?? record.condition ?? record.branchKey ?? input;
  }
  if (record.branch !== undefined) return record.branch;
  if (record.condition !== undefined) return record.condition;
  if (record.branchKey !== undefined) return record.branchKey;
  if (record.nextAction !== undefined) return record.nextAction;
  if (config.valueField && record[config.valueField] !== undefined) return record[config.valueField];
  return input;
}

function validateNodeInput(node: WorkflowNode, input: unknown): void {
  try {
    assertNoCredentials(input);
  } catch (error) {
    throw new CodedApiError(400, error instanceof Error ? error.message : "Sample input contains credentials.", "CONTRACT_VIOLATION");
  }
  const contract = migrateNodeContract(node.contract);
  if (!contract) return;
  if (contract.maxPayloadBytes !== undefined) {
    try {
      enforcePayloadBound(input, contract.maxPayloadBytes, { nodeId: node.id, phase: "input" });
    } catch (error) {
      throw new CodedApiError(400, error instanceof Error ? error.message : "Sample input exceeds the payload bound.", "CONTRACT_VIOLATION", {
        diagnostics: (error as { diagnostics?: unknown }).diagnostics,
      });
    }
  }
  if (contract.inputSchema) {
    const result = validateAgainstSchema(contract.inputSchema, input);
    if (!result.valid) {
      throw new CodedApiError(400, "Sample input failed the step contract.", "CONTRACT_VIOLATION", { diagnostics: result.issues });
    }
    try {
      enforceSchema(contract.inputSchema, input, { code: "CONTRACT_VIOLATION", phase: "input", nodeId: node.id });
    } catch (error) {
      throw new CodedApiError(400, error instanceof Error ? error.message : "Sample input failed the step contract.", "CONTRACT_VIOLATION", {
        diagnostics: (error as { diagnostics?: unknown }).diagnostics,
      });
    }
  }
}

async function loadAuthoritativeWorkflow(
  deps: StepTrialDependencies,
  workflowId: string,
  principal: RequestPrincipal,
): Promise<{ workflow: WorkflowDefinition; agents: AgentRecord[]; tools: ToolRecord[]; skills: SkillRecord[] }> {
  if (!deps.studioStore) throw new ApiError(404, "Workflow not found.");
  const workflow = await deps.studioStore.getWorkflow(workflowId, principal);
  if (!workflow) throw new ApiError(404, "Workflow not found.");
  const agentIds = [...new Set(workflow.nodes.flatMap((node) => {
    const cfg = node.config as { agentId?: string | null; targetAgentId?: string | null };
    return [cfg.agentId ?? cfg.targetAgentId].filter((id): id is string => Boolean(id));
  }))];
  const agents: AgentRecord[] = [];
  for (const id of agentIds) {
    const agent = await deps.studioStore.getAgent(id, principal);
    if (agent) agents.push(agent);
  }
  const [tools, skills] = await Promise.all([
    deps.studioStore.listTools(principal),
    deps.studioStore.listSkills(principal),
  ]);
  return { workflow, agents, tools, skills };
}

export async function getRecentStepInput(
  deps: StepTrialDependencies,
  workflowId: string,
  nodeId: string,
  principal: RequestPrincipal,
): Promise<StepTrialRecentInputResponse> {
  if (!workflowId || !nodeId) throw new ApiError(400, "workflowId and nodeId are required.");
  const workflow = deps.studioStore ? await deps.studioStore.getWorkflow(workflowId, principal) : undefined;
  if (deps.studioStore && !workflow) throw new ApiError(404, "Workflow not found.");
  const nodeType = workflow?.nodes.find((node) => node.id === nodeId)?.type;
  const runs = deps.store.list({ workflowId }, principal);
  for (const run of runs) {
    const events = deps.store.events(run.id);
    const recorded = recordedStepInput(events, nodeId, nodeType, run.input);
    if (!recorded) continue;
    return {
      available: true,
      sourceRunId: run.id,
      recordedAt: recorded.recordedAt,
      input: sanitize(recorded.input),
    };
  }
  return { available: false };
}

function recordedStepInput(
  events: Array<{ nodeId?: string; type: string; timestamp: string; sequence: number; payload?: Record<string, unknown> }>,
  nodeId: string,
  nodeType: string | undefined,
  runInput: unknown,
): { input: unknown; recordedAt: string } | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.nodeId !== nodeId) continue;
    if (event.payload?.input !== undefined) {
      return { input: event.payload.input, recordedAt: event.timestamp };
    }
  }
  const starts = events.filter((event) => event.nodeId === nodeId && (event.type === "node.started" || event.type === "node.retrying"));
  const latestStart = starts.at(-1);
  if (!latestStart) return undefined;
  const reconstructed = lastValueBefore(events, latestStart.sequence);
  if (reconstructed !== undefined) return { input: reconstructed, recordedAt: latestStart.timestamp };
  if (nodeType === "input" && runInput !== undefined) return { input: runInput, recordedAt: latestStart.timestamp };
  return undefined;
}

function lastValueBefore(
  events: Array<{ sequence: number; type: string; payload?: Record<string, unknown> }>,
  sequence: number,
): unknown {
  let lastValue: unknown;
  for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (event.sequence >= sequence) break;
    if (event.type !== "log") continue;
    const data = payloadRecord(event.payload?.data);
    const values = payloadRecord(data.values);
    if (values.lastValue !== undefined) lastValue = values.lastValue;
    else if (event.payload?.lastValue !== undefined) lastValue = event.payload.lastValue;
  }
  return lastValue;
}

function validateNodeOutput(node: WorkflowNode, output: unknown): StepTrialResponse["contractViolation"] | undefined {
  const contract = migrateNodeContract(node.contract);
  if (!contract) return undefined;
  try {
    if (contract.maxPayloadBytes !== undefined) {
      enforcePayloadBound(output, contract.maxPayloadBytes, { nodeId: node.id, phase: "output" });
    }
    if (contract.outputSchema) {
      enforceSchema(contract.outputSchema, output, { code: "CONTRACT_VIOLATION", phase: "node output", nodeId: node.id });
    }
    return undefined;
  } catch (error) {
    return (error as { diagnostics?: unknown }).diagnostics ?? (error instanceof Error ? error.message : "Output failed the step contract.");
  }
}

async function executeAgentTrial(
  deps: StepTrialDependencies,
  agent: AgentRecord,
  node: WorkflowNode,
  input: unknown,
  principal: RequestPrincipal,
  memoryAccess: MemoryAccessContext | undefined,
  tools: ToolRecord[],
  skills: SkillRecord[],
  workflowId: string,
  signal?: AbortSignal,
): Promise<Pick<StepTrialResponse, "output" | "llmUsage" | "toolCalls" | "error" | "errorCode" | "contractViolation">> {
  if (agent.enabled === false) {
    throw new ApiError(409, `Agent "${agent.name}" is disabled.`);
  }
  if (agent.memory?.enabled && agent.memory.longTerm?.enabled && !memoryAccess) {
    throw new ApiError(401, "Authenticated memory access is required for this workflow.");
  }
  const trialRunId = uid("trial");
  const toolCalls: NonNullable<StepTrialResponse["toolCalls"]> = [];
  let output: unknown;
  let llmUsage: StepTrialResponse["llmUsage"];
  const config = node.config as AgentNodeConfig;
  const credentialPrincipal: TrustedCredentialPrincipal = { tenantId: principal.tenantId, principalId: principal.userId };
  if (typeof config.workspaceId === "string" && config.workspaceId.trim().length > 0 && deps.studioStore) {
    const ws = await deps.studioStore.getWorkspace(config.workspaceId.trim(), principal);
    if (!ws) {
      throw new CodedApiError(
        400,
        `Pinned workspace "${config.workspaceId.trim()}" is unavailable or belongs to another organization.`,
        "INVALID_AGENT_NODE_WORKSPACE_ID",
      );
    }
  }
  const stepSkillRes = await resolveStepSkillsAndWorkspace({
    agent,
    nodeConfig: config,
    options: {
      credentialPrincipal,
      tools,
      skills,
      studioStore: deps.studioStore,
    },
    runId: trialRunId,
  });
  const toolCallNames = new Map<string, string>();
  try {
    for await (const event of deps.agentRuntime.execute({
      agent,
      input,
      runId: trialRunId,
      nodeId: node.id,
      workflowId,
      signal,
      memoryAccess,
      credentialPrincipal,
      toolRuntime: deps.toolRuntime,
      resolvedTools: resolveAgentToolsForRuntime(agent, tools, config.activeTools),
      nodeExecutionMode: config.executionMode,
      nodeMaxToolSteps: config.maxToolSteps,
      taskInstruction: config.taskInstruction,
      modelSettingsOverride: config.modelSettingsOverride,
      activeTools: config.activeTools,
      authorizedSkills: stepSkillRes.authorizedSkills,
      skillProvenance: stepSkillRes.skillProvenance,
      skillProvenanceItems: stepSkillRes.skillProvenanceItems,
      workspaceInstructionsText: stepSkillRes.workspaceInstructionsText,
      workspaceInstructionsTruncated: stepSkillRes.workspaceInstructionsTruncated,
      workspaceBinding: stepSkillRes.workspaceBinding,
      workspaceInstructionFiles: stepSkillRes.workspaceInstructionFiles,
      workspaceInstructionsProvenance: stepSkillRes.workspaceInstructionsProvenance,
      contextWarnings: stepSkillRes.contextWarnings,
      context: { taskInstruction: config.taskInstruction },
    })) {
      if (signal?.aborted) {
        return { error: "Trial cancelled.", errorCode: "ABORTED", toolCalls, llmUsage };
      }
      const payload = payloadRecord(event.payload);
      if (event.type === "llm.completed") {
        const usage = payloadRecord(payload.usage ?? payload);
        const promptTokens =
          finiteTokenCount(usage.promptTokens) ??
          finiteTokenCount(usage.prompt_tokens) ??
          finiteTokenCount(usage.inputTokens) ??
          finiteTokenCount(usage.input_tokens);
        const completionTokens =
          finiteTokenCount(usage.completionTokens) ??
          finiteTokenCount(usage.completion_tokens) ??
          finiteTokenCount(usage.outputTokens) ??
          finiteTokenCount(usage.output_tokens);
        const totalTokens =
          finiteTokenCount(usage.totalTokens) ??
          finiteTokenCount(usage.total_tokens) ??
          (promptTokens !== undefined || completionTokens !== undefined
            ? (promptTokens ?? 0) + (completionTokens ?? 0)
            : undefined);
        llmUsage = {
          model: typeof payload.model === "string" ? payload.model : undefined,
          promptTokens,
          completionTokens,
          totalTokens,
          durationMs: typeof payload.durationMs === "number" ? payload.durationMs : undefined,
        };
      }
      if (event.type === "tool.started") {
        const callId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
        const name =
          typeof payload.toolName === "string"
            ? payload.toolName
            : typeof payload.name === "string"
              ? payload.name
              : undefined;
        if (callId && name) toolCallNames.set(callId, name);
      }
      if (event.type === "tool.completed" || event.type === "tool.failed") {
        const toolId = typeof payload.toolId === "string" ? payload.toolId : undefined;
        const callId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
        const resolvedName =
          typeof payload.toolName === "string"
            ? payload.toolName
            : typeof payload.name === "string"
              ? payload.name
              : (callId ? toolCallNames.get(callId) : undefined) ?? toolId ?? "tool";
        toolCalls.push({
          toolId,
          name: resolvedName,
          status: event.type === "tool.completed" ? "completed" : "failed",
          durationMs: typeof payload.durationMs === "number" ? payload.durationMs : undefined,
          error: typeof payload.error === "string" ? payload.error : undefined,
        });
      }
      if (event.type === "agent.completed") output = payload.output ?? payload.content ?? event.payload;
      if (event.type === "agent.failed") {
        const message = typeof payload.error === "string" ? payload.error : "Agent trial failed";
        const errorCode = /quota|budget/i.test(message) ? "QUOTA_EXCEEDED" : /credential/i.test(message) ? "CREDENTIAL_DENIED" : "AGENT_TRIAL_FAILED";
        return { error: message, errorCode, toolCalls, llmUsage };
      }
    }
    return { output: sanitize(output), llmUsage, toolCalls };
  } catch (error) {
    if (signal?.aborted) return { error: "Trial cancelled.", errorCode: "ABORTED", toolCalls, llmUsage };
    const message = error instanceof Error ? error.message : String(error);
    const code = /quota|budget/i.test(message) ? "QUOTA_EXCEEDED" : /credential/i.test(message) ? "CREDENTIAL_DENIED" : "AGENT_TRIAL_FAILED";
    return { error: message, errorCode: code, toolCalls, llmUsage };
  }
}

export async function executeStepTrial(
  deps: StepTrialDependencies,
  body: StepTrialRequest,
  principal: RequestPrincipal | undefined,
  options: { memoryAccess?: MemoryAccessContext; signal?: AbortSignal } = {},
): Promise<StepTrialResponse> {
  if (!principal) throw new ApiError(401, "Authentication required.");
  if (!body?.workflowId || !body?.nodeId) throw new ApiError(400, "workflowId and nodeId are required.");
  if (options.signal?.aborted) throw new ApiError(400, "Trial cancelled.");
  const started = Date.now();
  const { workflow, agents, tools, skills } = await loadAuthoritativeWorkflow(deps, body.workflowId, principal);
  const node = workflow.nodes.find((item) => item.id === body.nodeId);
  if (!node) throw new ApiError(404, "Node not found.");
  if ((STEP_TRIAL_UNSUPPORTED_NODE_TYPES as readonly string[]).includes(node.type) || !isStepTrialRunnableNodeType(node.type)) {
    throw new CodedApiError(400, "Structural fan-out/join steps cannot be tested independently. Test steps inside a branch instead.", "UNSUPPORTED_STEP_TRIAL_TYPE");
  }

  validateNodeInput(node, body.input);

  const requiredEffects = await classifyStepTrialEffectsDeep(deps, node, workflow, agents, tools, principal);
  const confirmed = body.confirmLiveSideEffects === true;
  if (requiredEffects.length > 0 && !confirmed) {
    return {
      status: "confirmation_required",
      workflowId: workflow.id,
      nodeId: node.id,
      nodeType: node.type,
      durationMs: 0,
      requiredEffects,
      disclosure: disclosureFor(node, requiredEffects),
      confirmed: false,
      preview: previewFor(node, body.input),
    };
  }

  const base = {
    workflowId: workflow.id,
    nodeId: node.id,
    nodeType: node.type,
    requiredEffects,
    confirmed,
  };

  try {
    if (node.type === "condition") {
      const config = node.config as ConditionNodeConfig;
      const requested = conditionRequested(config, body.input);
      const resolution = resolveBranchRoute(config, requested);
      const branch = resolution.branch ?? config.unknownRoute ?? "";
      const targetNodeIds = workflow.edges.filter((edge) => edge.source === node.id && edge.branchKey === branch).map((edge) => edge.target);
      return {
        ...base,
        status: "completed",
        durationMs: Date.now() - started,
        conditionDecision: {
          branch,
          matchedRule: resolution.reason === "resolved" ? `${String(requested)} == ${branch}` : undefined,
          usedFallback: Boolean(resolution.viaUnknownRoute || resolution.viaErrorRoute),
          targetNodeIds,
        },
        output: sanitize({ branch, targetNodeIds }),
      };
    }
    if (node.type === "input" || node.type === "output") {
      return { ...base, status: "completed", durationMs: Date.now() - started, output: sanitize(body.input) };
    }
    if (node.type === "approval") {
      return {
        ...base,
        status: "completed",
        durationMs: Date.now() - started,
        preview: previewFor(node, body.input),
        output: sanitize({ notified: confirmed, message: (node.config as ApprovalNodeConfig).message }),
      };
    }
    if (node.type === "memory") {
      const config = node.config as MemoryNodeConfig;
      let output: unknown = body.input;
      if (deps.workflowMemory && principal.tenantId) {
        output = await deps.workflowMemory.execute({
          tenantId: principal.tenantId,
          workflowId: workflow.id,
          principalId: principal.userId,
          key: config.key,
          mode: config.mode,
          value: body.input,
          validate: () => undefined,
        });
      } else {
        output = memoryOutput(config.mode, undefined, body.input);
      }
      return { ...base, status: "completed", durationMs: Date.now() - started, output: sanitize(output) };
    }
    if (node.type === "tool") {
      const toolId = (node.config as ToolNodeConfig).toolId;
      const tool = tools.find((item) => item.id === toolId);
      if (!tool) throw new ApiError(404, "Tool not found.");
      if (!deps.toolRuntime) throw new ApiError(503, "Tool runtime is unavailable.");
      const output = await deps.toolRuntime.execute(tool, asRecord(body.input), options.signal, {
        approvalGranted: confirmed,
        credentialPrincipal: { tenantId: principal.tenantId, principalId: principal.userId },
      });
      return {
        ...base,
        status: "completed",
        durationMs: Date.now() - started,
        output: sanitize(output),
        toolCalls: [{ toolId: tool.id, name: tool.name, status: "completed", durationMs: Date.now() - started }],
      };
    }
    if (node.type === "agent") {
      const agentId = (node.config as AgentNodeConfig).agentId;
      const agent = agents.find((item) => item.id === agentId);
      if (!agent) throw new ApiError(404, "Agent not found.");
      const result = await executeAgentTrial(deps, agent, node, body.input, principal, options.memoryAccess, tools, skills, workflow.id, options.signal);
      if (!result.error) {
        const contractViolation = validateNodeOutput(node, result.output);
        if (contractViolation !== undefined) {
          return {
            ...base,
            status: "failed",
            durationMs: Date.now() - started,
            output: result.output,
            llmUsage: result.llmUsage,
            toolCalls: result.toolCalls,
            error: "Step output failed the node contract.",
            errorCode: "CONTRACT_VIOLATION",
            contractViolation,
          };
        }
      }
      return {
        ...base,
        status: result.error ? "failed" : "completed",
        durationMs: Date.now() - started,
        output: result.output,
        llmUsage: result.llmUsage,
        toolCalls: result.toolCalls,
        error: result.error,
        errorCode: result.errorCode,
      };
    }
    if (node.type === "subgraph") {
      if (!deps.studioStore) throw new ApiError(404, "Workflow not found.");
      const config = node.config as SubgraphNodeConfig;
      const subgraphAgents = await collectSubgraphAgents(deps, config.workflowId, principal, agents);
      const runner = createStudioSubgraphRunner({
        studioStore: deps.studioStore,
        principal: { userId: principal.userId, tenantId: principal.tenantId },
        agents: subgraphAgents,
        tools,
        skills,
        baseOptions: {
          runtime: deps.agentRuntime as AgentRuntime,
          toolRuntime: deps.toolRuntime,
          workflowMemory: deps.workflowMemory as never,
          workflowId: workflow.id,
          runId: uid("trial"),
          credentialPrincipal: { tenantId: principal.tenantId, principalId: principal.userId },
          memoryAccess: options.memoryAccess,
          signal: options.signal,
          studioStore: deps.studioStore,
          skills,
        },
      });
      if (1 > MAX_SUBGRAPH_DEPTH) {
        throw new CodedApiError(400, "Subgraph nesting depth exceeded.", "SUBGRAPH_DEPTH_EXCEEDED");
      }
      const nested = await runner({
        workflowId: config.workflowId,
        input: body.input,
        inputMappings: config.inputMappings ?? [],
        outputMappings: config.outputMappings ?? [],
        parentNodeId: node.id,
        nestingDepth: 1,
        signal: options.signal,
      });
      const nestedOutput = nested && typeof nested === "object" && nested !== null && "__subgraphResult" in nested
        ? (nested as { output?: unknown }).output
        : nested;
      return { ...base, status: "completed", durationMs: Date.now() - started, output: sanitize(nestedOutput) };
    }
    throw new CodedApiError(400, "Unsupported step type.", "UNSUPPORTED_STEP_TRIAL_TYPE");
  } catch (error) {
    if (error instanceof CodedApiError || error instanceof ApiError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const errorCode = /SUBGRAPH_DEPTH_EXCEEDED/.test(message)
      ? "SUBGRAPH_DEPTH_EXCEEDED"
      : /quota|budget/i.test(message)
        ? "QUOTA_EXCEEDED"
        : /credential/i.test(message)
          ? "CREDENTIAL_DENIED"
          : options.signal?.aborted
            ? "ABORTED"
            : "STEP_TRIAL_FAILED";
    return {
      ...base,
      status: "failed",
      durationMs: Date.now() - started,
      error: message,
      errorCode,
    };
  }
}
