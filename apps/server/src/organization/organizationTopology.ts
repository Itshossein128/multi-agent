/**
 * Pure builder for the Organization Hierarchy & System Capability Map (Feature 029).
 *
 * Strictly metadata-only: never exposes credentials, raw secrets, or stored
 * memory entry contents.
 */

import {
  agentBackendLabel,
  getMcpServerAlias,
  resolveWorkflowArchetype,
  type AgentNodeConfig,
  type AgentRecord,
  type DynamicFanoutNodeConfig,
  type GovernanceHealthSignal,
  type MemoryNodeConfig,
  type OrganizationTopologyResponse,
  type ToolNodeConfig,
  type ToolRecord,
  type TopologyAgentNode,
  type TopologyMemoryNamespace,
  type TopologyToolGroup,
  type TopologyWorkflowNode,
  type WorkflowDefinition,
} from "@multi-agent/types";
import type { OrganizationGoal, ReportingLine } from "./organizationStore";

export interface OrganizationMemoryNamespaceMetadata {
  scope: TopologyMemoryNamespace["scope"];
  targetId: string;
  entryCount?: number;
  label?: string;
}

export interface BuildOrganizationTopologyInput {
  organizationId: string;
  agents: readonly AgentRecord[];
  reportingLines: readonly ReportingLine[];
  goals: readonly OrganizationGoal[];
  goalTasks: OrganizationTopologyResponse["goalTasks"];
  workflows: readonly WorkflowDefinition[];
  tools: readonly ToolRecord[];
  projects?: ReadonlyArray<{ id: string; name: string }>;
  memoryMetadata?: readonly OrganizationMemoryNamespaceMetadata[];
}

export function buildOrganizationTopology(
  input: BuildOrganizationTopologyInput,
): OrganizationTopologyResponse {
  const { organizationId, workflows, tools, projects = [] } = input;
  const visibleAgents = input.agents.filter(
    (agent) => !agent.isSystem && (!agent.tenantId || agent.tenantId === organizationId),
  );
  const visibleAgentIds = new Set(visibleAgents.map((a) => a.id));
  const toolsById = new Map(tools.map((tool) => [tool.id, tool]));

  // Map workflows -> referenced agents, tools, and memory keys
  const workflowNodes: TopologyWorkflowNode[] = [];
  const agentWorkflows = new Map<string, Set<string>>();
  const toolWorkflows = new Map<string, Set<string>>();
  const memoryNamespaces = new Map<string, TopologyMemoryNamespace>();

  const ensureMemoryNamespace = (
    scope: TopologyMemoryNamespace["scope"],
    targetId: string,
    label: string,
    entryCount?: number,
  ) => {
    const id = `mem:${scope}:${targetId}`;
    let existing = memoryNamespaces.get(id);
    if (!existing) {
      existing = {
        id,
        scope,
        targetId,
        label,
        linkedAgentIds: [],
        linkedWorkflowIds: [],
        ...(typeof entryCount === "number" ? { entryCount } : {}),
      };
      memoryNamespaces.set(id, existing);
    } else if (typeof entryCount === "number") {
      existing.entryCount = entryCount;
    }
    return existing;
  };

  ensureMemoryNamespace("organization", organizationId, "Organization Memory");

  for (const project of projects) {
    ensureMemoryNamespace("project", project.id, project.name);
  }

  for (const workflow of workflows) {
    const wfAgentIds = new Set<string>();
    const wfToolIds = new Set<string>();
    const wfMemoryKeys: TopologyWorkflowNode["memoryKeys"] = [];
    const seenMemKey = new Set<string>();

    for (const node of workflow.nodes) {
      if (node.type === "agent") {
        const agentId = (node.config as AgentNodeConfig).agentId;
        if (agentId && visibleAgentIds.has(agentId)) {
          wfAgentIds.add(agentId);
        }
      } else if (node.type === "dynamic_fanout") {
        const targetAgentId = (node.config as DynamicFanoutNodeConfig).targetAgentId;
        if (targetAgentId && visibleAgentIds.has(targetAgentId)) {
          wfAgentIds.add(targetAgentId);
        }
      } else if (node.type === "tool") {
        const toolId = (node.config as ToolNodeConfig).toolId;
        if (toolId) wfToolIds.add(toolId);
      } else if (node.type === "memory") {
        const cfg = node.config as MemoryNodeConfig;
        const keySig = `${cfg.memoryType}:${cfg.key}`;
        if (!seenMemKey.has(keySig) && cfg.key) {
          seenMemKey.add(keySig);
          wfMemoryKeys.push({ memoryType: cfg.memoryType, key: cfg.key });
        }
        if (cfg.memoryType === "long_term") {
          const ns = ensureMemoryNamespace("workflow", workflow.id, workflow.name || workflow.id);
          if (!ns.linkedWorkflowIds.includes(workflow.id)) {
            ns.linkedWorkflowIds.push(workflow.id);
          }
        }
      }
    }

    for (const agentId of wfAgentIds) {
      const set = agentWorkflows.get(agentId) ?? new Set<string>();
      set.add(workflow.id);
      agentWorkflows.set(agentId, set);
      const agent = visibleAgents.find((a) => a.id === agentId);
      if (agent) {
        for (const toolId of agent.tools) {
          wfToolIds.add(toolId);
        }
      }
    }

    for (const toolId of wfToolIds) {
      const set = toolWorkflows.get(toolId) ?? new Set<string>();
      set.add(workflow.id);
      toolWorkflows.set(toolId, set);
    }

    workflowNodes.push({
      id: workflow.id,
      name: workflow.name || workflow.id,
      archetype: resolveWorkflowArchetype(workflow),
      agentIds: [...wfAgentIds],
      toolIds: [...wfToolIds],
      memoryKeys: wfMemoryKeys,
    });
  }

  // Agents + agent-scoped memory namespaces
  const toolGroupMap = new Map<string, TopologyToolGroup>();
  const agentNodes: TopologyAgentNode[] = [];

  for (const agent of visibleAgents) {
    const mcpAliases = new Set<string>();
    const wfIds = [...(agentWorkflows.get(agent.id) ?? [])];

    for (const toolId of agent.tools) {
      const tool = toolsById.get(toolId);
      const alias = getMcpServerAlias(tool);
      const groupId = alias ? `mcp:${alias}` : `tool:${toolId}`;
      if (alias) mcpAliases.add(alias);

      let group = toolGroupMap.get(groupId);
      if (!group) {
        group = {
          id: groupId,
          kind: alias ? "mcp_server" : "tool",
          label: alias ? `MCP: ${alias}` : tool?.name ?? toolId,
          category: tool?.category ?? "function",
          enabled: tool ? tool.enabled !== false : false,
          toolIds: [],
          agentIds: [],
          workflowIds: [],
        };
        toolGroupMap.set(groupId, group);
      }
      if (!group.toolIds.includes(toolId)) group.toolIds.push(toolId);
      if (!group.agentIds.includes(agent.id)) group.agentIds.push(agent.id);
      for (const wfId of wfIds) {
        if (!group.workflowIds.includes(wfId)) group.workflowIds.push(wfId);
      }
    }

    if (agent.memory?.longTerm?.enabled) {
      const ns = ensureMemoryNamespace("agent", agent.id, `${agent.name} Memory`);
      if (!ns.linkedAgentIds.includes(agent.id)) ns.linkedAgentIds.push(agent.id);
      for (const wfId of wfIds) {
        if (!ns.linkedWorkflowIds.includes(wfId)) ns.linkedWorkflowIds.push(wfId);
      }
    }

    agentNodes.push({
      id: agent.id,
      name: agent.name,
      description: agent.description ?? "",
      enabled: agent.enabled !== false,
      backendType: agent.backend.type,
      backendLabel: agentBackendLabel(agent.backend),
      toolIds: [...agent.tools],
      mcpServerAliases: [...mcpAliases],
      workflowIds: wfIds,
    });
  }

  // Ensure standalone workflow tool nodes also appear in toolGroups
  for (const wf of workflowNodes) {
    for (const toolId of wf.toolIds) {
      const tool = toolsById.get(toolId);
      const alias = getMcpServerAlias(tool);
      const groupId = alias ? `mcp:${alias}` : `tool:${toolId}`;
      let group = toolGroupMap.get(groupId);
      if (!group) {
        group = {
          id: groupId,
          kind: alias ? "mcp_server" : "tool",
          label: alias ? `MCP: ${alias}` : tool?.name ?? toolId,
          category: tool?.category ?? "function",
          enabled: tool ? tool.enabled !== false : false,
          toolIds: [toolId],
          agentIds: [],
          workflowIds: [],
        };
        toolGroupMap.set(groupId, group);
      }
      if (!group.workflowIds.includes(wf.id)) group.workflowIds.push(wf.id);
    }
  }

  const reportingLines = input.reportingLines
    .filter((line) => visibleAgentIds.has(line.agentId))
    .map((line) => ({
      agentId: line.agentId,
      managerAgentId: line.managerAgentId,
      role: line.role,
    }));

  const goals = input.goals
    .filter((goal) => !goal.ownerAgentId || visibleAgentIds.has(goal.ownerAgentId))
    .map((goal) => ({
      id: goal.id,
      title: goal.title,
      description: goal.description,
      status: goal.status,
      parentGoalId: goal.parentGoalId,
      ownerAgentId: goal.ownerAgentId,
      projectId: goal.projectId,
      proposedByAgentId: goal.proposedByAgentId,
    }));

  // Merge live tenant memory namespace metadata counts (strictly metadata only; never raw content).
  for (const meta of input.memoryMetadata ?? []) {
    const defaultLabel =
      meta.label ??
      (meta.scope === "organization"
        ? "Organization Memory"
        : meta.scope === "agent"
          ? `${visibleAgents.find((a) => a.id === meta.targetId)?.name ?? meta.targetId} Memory`
          : meta.scope === "workflow"
            ? workflows.find((w) => w.id === meta.targetId)?.name || meta.targetId
            : projects.find((p) => p.id === meta.targetId)?.name || meta.targetId);
    const ns = ensureMemoryNamespace(meta.scope, meta.targetId, defaultLabel, meta.entryCount);
    if (meta.scope === "agent" && visibleAgentIds.has(meta.targetId) && !ns.linkedAgentIds.includes(meta.targetId)) {
      ns.linkedAgentIds.push(meta.targetId);
    }
    if (meta.scope === "workflow" && workflows.some((w) => w.id === meta.targetId) && !ns.linkedWorkflowIds.includes(meta.targetId)) {
      ns.linkedWorkflowIds.push(meta.targetId);
    }
  }

  const toolGroups = [...toolGroupMap.values()].sort((a, b) => a.label.localeCompare(b.label));

  // Governance & Health Signals
  const healthSignals: GovernanceHealthSignal[] = [];
  const reportedAgentIds = new Set(reportingLines.map((line) => line.agentId));

  for (const agent of agentNodes) {
    if (!agent.enabled && agent.workflowIds.length > 0) {
      healthSignals.push({
        id: `health:disabled:${agent.id}`,
        kind: "disabled_agent_in_workflow",
        severity: "error",
        title: `Disabled agent in ${agent.workflowIds.length} workflow${agent.workflowIds.length === 1 ? "" : "s"}`,
        description: `"${agent.name}" is disabled but still referenced by active workflow definitions.`,
        entityType: "agent",
        entityId: agent.id,
        relatedEntityIds: agent.workflowIds,
      });
    }
    if (!reportedAgentIds.has(agent.id)) {
      healthSignals.push({
        id: `health:orphan:${agent.id}`,
        kind: "orphan_agent_no_reporting_line",
        severity: "warning",
        title: "No reporting line",
        description: `"${agent.name}" has not been assigned an org role or manager.`,
        entityType: "agent",
        entityId: agent.id,
        relatedEntityIds: [],
      });
    }
  }

  for (const goal of goals) {
    if (!goal.ownerAgentId && (goal.status === "active" || goal.status === "proposed")) {
      healthSignals.push({
        id: `health:unassigned-goal:${goal.id}`,
        kind: "unassigned_goal",
        severity: "warning",
        title: "Unassigned goal",
        description: `Goal "${goal.title}" has no owner agent.`,
        entityType: "goal",
        entityId: goal.id,
        relatedEntityIds: [],
      });
    }
  }

  for (const group of toolGroups) {
    if (group.kind === "mcp_server" && group.agentIds.length > 1) {
      healthSignals.push({
        id: `health:shared-mcp:${group.id}`,
        kind: "shared_mcp_server",
        severity: "info",
        title: `Shared across ${group.agentIds.length} agents`,
        description: `${group.label} is assigned to ${group.agentIds.length} agents across ${group.workflowIds.length} workflow${group.workflowIds.length === 1 ? "" : "s"}.`,
        entityType: "mcp_server",
        entityId: group.id,
        relatedEntityIds: [...group.agentIds],
      });
    }
  }

  return {
    organizationId,
    agents: agentNodes,
    reportingLines,
    goals,
    goalTasks: input.goalTasks,
    workflows: workflowNodes,
    toolGroups,
    memoryNamespaces: [...memoryNamespaces.values()],
    healthSignals,
  };
}
