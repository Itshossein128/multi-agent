/**
 * Natural-Language Workflow Architect service (Feature 029).
 *
 * - `capabilities()`: exposes whether an authorized org generator model is available (no secrets).
 * - `synthesize()`: strictly read-only draft generation + authoritative server validation.
 *   Uses an injected/configured model synthesizer when available, and falls back gracefully
 *   to deterministic pattern-aware scaffolding (`synthesizeDeterministicScaffold`).
 * - `commit()`: transactional + idempotent persistence of approved new agents and workflow.
 */

import {
  assertNoCredentials,
  createAgentRecord,
  deserializeWorkflowDefinition,
  isWorkflowArchetypeValid,
  nowIso,
  uid,
  type AgentNodeConfig,
  type AgentRecord,
  type CommittedRoleBinding,
  type ProposedAgentSpec,
  type ScaffoldRoleBinding,
  type ToolRecord,
  type WorkflowArchetypeCategory,
  type WorkflowArchitectCapabilities,
  type WorkflowArchitectCommitRequest,
  type WorkflowArchitectCommitResponse,
  type WorkflowArchitectGeneratorCandidate,
  type WorkflowArchitectModelDisclosure,
  type WorkflowArchitectSynthesizeRequest,
  type WorkflowDefinition,
  type WorkflowScaffoldProposal,
  type WorkflowScaffoldValidationSummary,
} from "@multi-agent/types";
import type { StudioStore } from "../../../../../src/studio/contracts";
import type { RequestPrincipal } from "../../auth/principal";
import { ApiError } from "../shared/http";
import { SAVE_BLOCKING_ISSUE_CODES, archetypeConflictMessage, validateWorkflow } from "../../compiler/validation";
import { runtimeGuardrailsFromEnvironment } from "../../runtime/guardrails";
import { AgentService } from "./agentService";
import { checkStudioRestReferences, studioRestMutation } from "./studioRestMutation";
import { synthesizeDeterministicScaffold, type DeterministicScaffoldOutput } from "./workflowArchitectDeterministic";

export type ArchitectModelSynthesizer = (params: {
  request: WorkflowArchitectSynthesizeRequest;
  generator: WorkflowArchitectGeneratorCandidate;
  agents: readonly AgentRecord[];
  tools: readonly ToolRecord[];
  principal: RequestPrincipal;
}) => Promise<DeterministicScaffoldOutput>;

export interface WorkflowArchitectServiceOptions {
  modelSynthesizer?: ArchitectModelSynthesizer;
  isGeneratorAuthorized?: (
    generator: WorkflowArchitectGeneratorCandidate,
    principal: RequestPrincipal,
  ) => boolean | Promise<boolean>;
}

function summarizeValidation(
  workflow: WorkflowDefinition,
  agents: readonly AgentRecord[],
  tools: readonly ToolRecord[],
): WorkflowScaffoldValidationSummary {
  const issues = validateWorkflow(workflow, [...agents], runtimeGuardrailsFromEnvironment(), [...tools]);
  const mapped = issues.map((issue) => ({
    code: issue.code,
    level: issue.level,
    message: issue.message,
    ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
    ...(issue.edgeId ? { edgeId: issue.edgeId } : {}),
  }));
  const errorCount = mapped.filter((i) => i.level === "error").length;
  const warningCount = mapped.filter((i) => i.level === "warning").length;
  return {
    valid: errorCount === 0,
    errorCount,
    warningCount,
    issues: mapped.slice(0, 50),
  };
}

function findGeneratorCandidates(agents: readonly AgentRecord[]): WorkflowArchitectGeneratorCandidate[] {
  const candidates: WorkflowArchitectGeneratorCandidate[] = [];
  for (const agent of agents) {
    if (agent.enabled === false || agent.isSystem) continue;
    if (agent.backend.type === "api" && agent.backend.provider && agent.backend.model) {
      candidates.push({
        agentId: agent.id,
        name: agent.name,
        provider: agent.backend.provider,
        model: agent.backend.model,
      });
    } else if (agent.backend.type === "local" && agent.backend.provider && agent.backend.model) {
      candidates.push({
        agentId: agent.id,
        name: agent.name,
        provider: agent.backend.provider,
        model: agent.backend.model,
      });
    }
  }
  return candidates;
}

function sanitizeRoleBindings(
  bindings: ScaffoldRoleBinding[],
  validAgentIds: Set<string>,
  validToolIds: Set<string>,
): ScaffoldRoleBinding[] {
  return bindings.map((binding) => {
    const matched = binding.matchedAgentId && validAgentIds.has(binding.matchedAgentId)
      ? binding.matchedAgentId
      : undefined;
    const proposedAgent: ProposedAgentSpec | undefined = binding.proposedAgent
      ? {
          ...binding.proposedAgent,
          tools: binding.proposedAgent.tools.filter((id) => validToolIds.has(id)),
        }
      : undefined;
    return {
      ...binding,
      matchedAgentId: matched,
      recommendedMode: matched ? "existing" : "create",
      proposedAgent,
    };
  });
}

export class WorkflowArchitectService {
  private readonly modelSynthesizer?: ArchitectModelSynthesizer;
  private readonly isGeneratorAuthorized?: WorkflowArchitectServiceOptions["isGeneratorAuthorized"];

  constructor(private readonly store: StudioStore, options: WorkflowArchitectServiceOptions = {}) {
    this.modelSynthesizer = options.modelSynthesizer;
    this.isGeneratorAuthorized = options.isGeneratorAuthorized;
  }

  private async authorizedGenerators(
    agents: readonly AgentRecord[],
    principal: RequestPrincipal,
  ): Promise<WorkflowArchitectGeneratorCandidate[]> {
    const candidates = findGeneratorCandidates(agents);
    if (!this.modelSynthesizer || candidates.length === 0) return [];
    if (!this.isGeneratorAuthorized) return candidates;
    const allowed: WorkflowArchitectGeneratorCandidate[] = [];
    for (const candidate of candidates) {
      if (await this.isGeneratorAuthorized(candidate, principal)) {
        allowed.push(candidate);
      }
    }
    return allowed;
  }

  async capabilities(principal: RequestPrincipal): Promise<WorkflowArchitectCapabilities> {
    const agents = await this.store.listAgents(principal);
    const availableGenerators = await this.authorizedGenerators(agents, principal);
    const modelSynthesisAvailable = availableGenerators.length > 0;
    const first = availableGenerators[0];
    return {
      modelSynthesisAvailable,
      ...(modelSynthesisAvailable && first
        ? {
            defaultGenerator: {
              agentId: first.agentId,
              provider: first.provider,
              model: first.model,
            },
          }
        : {}),
      availableGenerators,
    };
  }

  async synthesize(
    request: WorkflowArchitectSynthesizeRequest,
    principal: RequestPrincipal,
  ): Promise<WorkflowScaffoldProposal> {
    const prompt = typeof request.prompt === "string" ? request.prompt.trim() : "";
    if (prompt.length < 10) {
      throw new ApiError(400, "Describe your workflow in at least 10 characters so we can design a meaningful scaffold.");
    }
    if (prompt.length > 4000) {
      throw new ApiError(400, "Workflow description must be 4000 characters or fewer.");
    }
    if (request.name !== undefined) {
      if (typeof request.name !== "string" || request.name.trim().length < 1 || request.name.trim().length > 200) {
        throw new ApiError(400, "Workflow name must be 1-200 characters.");
      }
    }
    if (request.preferredArchetype !== undefined && request.preferredArchetype !== "auto") {
      if (!isWorkflowArchetypeValid(request.preferredArchetype)) {
        throw new ApiError(400, "Invalid preferred archetype.");
      }
    }
    assertNoCredentials({ prompt, name: request.name });

    const [agents, tools] = await Promise.all([
      this.store.listAgents(principal),
      this.store.listTools(principal),
    ]);
    const tenantAgents = agents.filter((a) => !a.isSystem && (!a.tenantId || a.tenantId === principal.tenantId));
    const tenantTools = tools.filter((t) => !t.isSystem && (!t.tenantId || t.tenantId === principal.tenantId));
    const validAgentIds = new Set(tenantAgents.filter((a) => a.enabled !== false).map((a) => a.id));
    const validToolIds = new Set(tenantTools.filter((t) => t.enabled !== false).map((t) => t.id));

    const generators = await this.authorizedGenerators(tenantAgents, principal);
    const requestedMode = request.mode ?? "auto";
    let selectedGenerator: WorkflowArchitectGeneratorCandidate | undefined;
    if (requestedMode !== "deterministic" && this.modelSynthesizer && generators.length > 0) {
      if (request.generatorAgentId) {
        selectedGenerator = generators.find((g) => g.agentId === request.generatorAgentId);
        if (!selectedGenerator) {
          throw new ApiError(403, "Selected generator agent is not authorized or unavailable in this organization.");
        }
      } else {
        selectedGenerator = generators[0];
      }
    }

    let draftOutput: DeterministicScaffoldOutput | undefined;
    let generationMode: "model" | "deterministic" = "deterministic";
    let modelDisclosure: WorkflowArchitectModelDisclosure = { usedModel: false };

    if (selectedGenerator && this.modelSynthesizer) {
      try {
        const candidate = await this.modelSynthesizer({
          request: { ...request, prompt },
          generator: selectedGenerator,
          agents: tenantAgents,
          tools: tenantTools,
          principal,
        });
        assertNoCredentials(candidate.workflow);
        const validatedDef = deserializeWorkflowDefinition(candidate.workflow);
        const conflict = archetypeConflictMessage(validatedDef);
        const blocking = validateWorkflow(validatedDef, tenantAgents, runtimeGuardrailsFromEnvironment(), tenantTools)
          .filter((i) => i.level === "error" && SAVE_BLOCKING_ISSUE_CODES.has(i.code));
        if (!conflict && blocking.length === 0) {
          draftOutput = { ...candidate, workflow: validatedDef };
          generationMode = "model";
          modelDisclosure = {
            usedModel: true,
            provider: selectedGenerator.provider,
            model: selectedGenerator.model,
            generatorAgentId: selectedGenerator.agentId,
          };
        } else {
          modelDisclosure = {
            usedModel: false,
            fallbackReason: "Model draft failed authoritative validation; fell back to deterministic pattern scaffold.",
          };
        }
      } catch (error) {
        modelDisclosure = {
          usedModel: false,
          fallbackReason: `Model generation unavailable (${error instanceof Error ? error.message.slice(0, 140) : "error"}); fell back to deterministic pattern scaffold.`,
        };
      }
    } else if (requestedMode === "deterministic") {
      modelDisclosure = {
        usedModel: false,
        fallbackReason: "Deterministic scaffolding selected by user.",
      };
    } else {
      modelDisclosure = {
        usedModel: false,
        fallbackReason: "No authorized generator model is configured; used deterministic pattern-aware scaffolding.",
      };
    }

    if (!draftOutput) {
      draftOutput = synthesizeDeterministicScaffold({
        prompt,
        name: request.name,
        preferredArchetype: request.preferredArchetype,
        agents: tenantAgents,
        tools: tenantTools,
      });
    }

    assertNoCredentials(draftOutput.workflow);
    const workflow = deserializeWorkflowDefinition(draftOutput.workflow);
    const roleBindings = sanitizeRoleBindings(draftOutput.roleBindings, validAgentIds, validToolIds);
    const validation = summarizeValidation(workflow, tenantAgents, tenantTools);

    return {
      proposalId: uid("prop"),
      suggestedName: draftOutput.suggestedName,
      archetype: draftOutput.archetype as WorkflowArchetypeCategory,
      rationale: draftOutput.rationale,
      generationMode,
      modelDisclosure,
      workflow,
      roleBindings,
      validation,
    };
  }

  async commit(
    request: WorkflowArchitectCommitRequest,
    principal: RequestPrincipal,
    idempotencyKey?: string,
  ): Promise<WorkflowArchitectCommitResponse> {
    const trimmedName = typeof request.name === "string" ? request.name.trim() : "";
    if (trimmedName.length < 1 || trimmedName.length > 200) {
      throw new ApiError(400, "Workflow name must be 1-200 characters.");
    }
    if (!Array.isArray(request.roleBindings)) {
      throw new ApiError(400, "roleBindings must be an array.");
    }
    assertNoCredentials(request);

    let baseWorkflow: WorkflowDefinition;
    try {
      baseWorkflow = deserializeWorkflowDefinition({
        ...request.workflow,
        name: trimmedName,
      });
    } catch (error) {
      throw new ApiError(400, error instanceof Error ? error.message : "Invalid workflow definition.");
    }

    const executeCommit = async (tx: StudioStore) => {
      const [existingAgents, tools] = await Promise.all([
        tx.listAgents(principal),
        tx.listTools(principal),
      ]);
      const validTools = new Set(tools.filter((t) => !t.isSystem || t.enabled !== false).map((t) => t.id));
      const existingById = new Map(existingAgents.map((a) => [a.id, a]));
      const agentService = new AgentService(tx);
      const createdAgents: AgentRecord[] = [];
      const resolvedByRole = new Map<string, string>();
      const resolvedByNodeId = new Map<string, string>();

      for (const binding of request.roleBindings as CommittedRoleBinding[]) {
        if (!binding || typeof binding.roleKey !== "string" || !binding.roleKey.trim()) {
          throw new ApiError(400, "Each role binding must include a non-empty roleKey.");
        }
        let resolvedAgentId: string;
        if (binding.mode === "existing") {
          const agent = existingById.get(binding.agentId);
          if (!agent || agent.isSystem || (agent.tenantId && agent.tenantId !== principal.tenantId)) {
            throw new ApiError(400, `Agent "${binding.agentId}" was not found in this organization.`);
          }
          if (agent.enabled === false) {
            throw new ApiError(400, `Agent "${agent.name}" is disabled and cannot be bound to a new scaffold.`);
          }
          resolvedAgentId = agent.id;
        } else if (binding.mode === "create") {
          assertNoCredentials(binding.agent);
          const agentName = binding.agent.name?.trim();
          if (!agentName) {
            throw new ApiError(400, `Proposed agent for role "${binding.roleKey}" is missing a name.`);
          }
          const filteredTools = (binding.agent.tools ?? []).filter((toolId) => validTools.has(toolId));
          const created = await agentService.createNew(
            {
              ...createAgentRecord({
                name: agentName,
                description: binding.agent.description ?? "",
                systemPrompt: binding.agent.systemPrompt ?? "",
                backend: binding.agent.backend,
                executionMode: binding.agent.executionMode,
                maxToolSteps: binding.agent.maxToolSteps,
                tools: filteredTools,
              }),
            },
            principal,
          );
          createdAgents.push(created);
          existingById.set(created.id, created);
          resolvedAgentId = created.id;
        } else {
          throw new ApiError(400, `Unsupported role binding mode for "${(binding as { roleKey?: string }).roleKey ?? "unknown"}".`);
        }
        resolvedByRole.set(binding.roleKey, resolvedAgentId);
        if (Array.isArray(binding.nodeIds)) {
          for (const nodeId of binding.nodeIds) {
            if (typeof nodeId === "string" && nodeId.trim()) {
              resolvedByNodeId.set(nodeId, resolvedAgentId);
            }
          }
        }
      }

      // Bind every unlinked or role-mapped agent node in the workflow.
      const boundNodes = baseWorkflow.nodes.map((node) => {
        if (node.type !== "agent") return node;
        const cfg = node.config as AgentNodeConfig;
        const roleKey = (node as unknown as { metadata?: { roleKey?: string } }).metadata?.roleKey;
        const boundAgentId = resolvedByNodeId.has(node.id)
          ? resolvedByNodeId.get(node.id)!
          : roleKey && resolvedByRole.has(roleKey)
            ? resolvedByRole.get(roleKey)!
            : cfg.agentId && existingById.has(cfg.agentId)
              ? cfg.agentId
              : null;
        return {
          ...node,
          config: { ...cfg, agentId: boundAgentId },
        };
      });

      const finalWorkflow: WorkflowDefinition = {
        ...baseWorkflow,
        id: baseWorkflow.id || uid("wf"),
        name: trimmedName,
        nodes: boundNodes,
        ownerId: principal.userId,
        tenantId: principal.tenantId,
        updatedAt: nowIso(),
      };

      assertNoCredentials(finalWorkflow);
      const conflict = archetypeConflictMessage(finalWorkflow);
      if (conflict) throw new ApiError(400, conflict);

      const allAgents = [...existingById.values()];
      const issues = validateWorkflow(finalWorkflow, allAgents, runtimeGuardrailsFromEnvironment(), tools);
      const blocking = issues.filter((i) => i.level === "error" && SAVE_BLOCKING_ISSUE_CODES.has(i.code));
      if (blocking.length > 0) {
        throw new ApiError(
          400,
          `Scaffold failed server validation: ${blocking.slice(0, 3).map((i) => i.code).join(", ")}`,
          { issues: blocking.slice(0, 50) },
        );
      }

      // Ensure no agent nodes remain unlinked after commit when role bindings were supplied.
      const unlinked = finalWorkflow.nodes.filter(
        (node) => node.type === "agent" && !(node.config as AgentNodeConfig).agentId,
      );
      if (unlinked.length > 0) {
        throw new ApiError(
          400,
          `Every agent step must be bound before creating the scaffold (${unlinked.length} unlinked).`,
        );
      }

      const savedWorkflow = await tx.saveWorkflow(finalWorkflow, principal);
      return { workflow: savedWorkflow, createdAgents };
    };

    if (idempotencyKey) {
      const mutationData = await studioRestMutation(
        this.store,
        principal,
        "workflow_architect_commit",
        idempotencyKey,
        request as unknown as Record<string, unknown>,
        async (tx) => {
          const committed = await executeCommit(tx);
          return {
            data: {
              workflowId: committed.workflow.id,
              createdAgentIds: committed.createdAgents.map((a) => a.id),
            },
            references: [
              { kind: "workflow", id: committed.workflow.id },
              ...committed.createdAgents.map((a) => ({ kind: "agent" as const, id: a.id })),
            ],
          };
        },
        (tx, refs) => checkStudioRestReferences(tx, principal, refs),
      );
      const workflow = await this.store.getWorkflow(String(mutationData.workflowId), principal);
      if (!workflow) throw new ApiError(404, "Workflow not found");
      const createdIds = Array.isArray(mutationData.createdAgentIds)
        ? (mutationData.createdAgentIds as string[])
        : [];
      const createdAgents: AgentRecord[] = [];
      for (const id of createdIds) {
        const agent = await this.store.getAgent(id, principal);
        if (agent) createdAgents.push(agent);
      }
      return { workflow, createdAgents };
    }

    return this.store.transaction((tx) => executeCommit(tx));
  }
}
