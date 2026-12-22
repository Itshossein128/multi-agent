/**
 * Pure layout & filtering helpers for the Organization & System Capability Map (Feature 029).
 */

import type { Edge, Node } from "@xyflow/react";
import type {
  GovernanceHealthKind,
  GovernanceHealthSignal,
  OrganizationTopologyResponse,
} from "@multi-agent/types";

export type TopologyLens = "org-chart" | "capability-map";

export type TopologyEntityType = "agent" | "goal" | "workflow" | "tool_group" | "memory";

export interface SelectedTopologyEntity {
  type: TopologyEntityType;
  id: string;
}

export interface CapabilityMapFilter {
  search: string;
  entityTypes: TopologyEntityType[];
  healthKind: GovernanceHealthKind | "all";
}

function signalsForEntity(
  signals: readonly GovernanceHealthSignal[],
  entityType: GovernanceHealthSignal["entityType"],
  entityId: string,
): GovernanceHealthSignal[] {
  return signals.filter(
    (s) =>
      (s.entityType === entityType && s.entityId === entityId) ||
      s.relatedEntityIds.includes(entityId),
  );
}

/**
 * Build hierarchical tree layout for the Org Chart & Goal Hierarchy lens:
 * CEO -> Manager -> Member reporting lines, orphan agents row, owned goals,
 * and nested parent -> child goal trees.
 */
export function buildOrgChartLayout(topology: OrganizationTopologyResponse): {
  nodes: Node[];
  edges: Edge[];
} {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const lineByAgent = new Map(topology.reportingLines.map((l) => [l.agentId, l]));
  const childrenByManager = new Map<string, string[]>();
  const roots: string[] = [];
  const orphans: string[] = [];

  for (const agent of topology.agents) {
    const line = lineByAgent.get(agent.id);
    if (!line) {
      orphans.push(agent.id);
    } else if (!line.managerAgentId || !lineByAgent.has(line.managerAgentId)) {
      roots.push(agent.id);
    } else {
      const list = childrenByManager.get(line.managerAgentId) ?? [];
      list.push(agent.id);
      childrenByManager.set(line.managerAgentId, list);
    }
  }

  // BFS depth assignment for reporting tree
  const depthMap = new Map<string, number>();
  const layers = new Map<number, string[]>();
  const queue: Array<{ id: string; depth: number }> = roots.map((id) => ({ id, depth: 0 }));
  const visited = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    depthMap.set(current.id, current.depth);
    const layer = layers.get(current.depth) ?? [];
    layer.push(current.id);
    layers.set(current.depth, layer);
    for (const childId of childrenByManager.get(current.id) ?? []) {
      queue.push({ id: childId, depth: current.depth + 1 });
    }
  }

  const maxDepth = Math.max(-1, ...layers.keys());
  const X_GAP = 270;
  const Y_GAP = 152;
  let maxLayerBottom = 0;

  const goalsByOwner = new Map<string, typeof topology.goals>();
  for (const goal of topology.goals) {
    const key = goal.ownerAgentId ?? "__unassigned__";
    const list = goalsByOwner.get(key) ?? [];
    list.push(goal);
    goalsByOwner.set(key, list);
  }

  const placeAgentNode = (agentId: string, x: number, y: number) => {
    const agent = topology.agents.find((a) => a.id === agentId);
    if (!agent) return;
    const line = lineByAgent.get(agentId);
    const ownedGoals = goalsByOwner.get(agentId) ?? [];
    const health = signalsForEntity(topology.healthSignals, "agent", agentId);
    nodes.push({
      id: `agent:${agentId}`,
      type: "orgAgent",
      width: 240,
      height: health.length > 0 ? 116 : 92,
      measured: { width: 240, height: health.length > 0 ? 116 : 92 },
      position: { x, y },
      data: {
        agent,
        role: line?.role ?? null,
        ownedGoalCount: ownedGoals.length,
        workflowCount: agent.workflowIds.length,
        healthSignals: health,
      },
    });
    if (line?.managerAgentId && visited.has(line.managerAgentId)) {
      edges.push({
        id: `rep:${line.managerAgentId}->${agentId}`,
        source: `agent:${line.managerAgentId}`,
        target: `agent:${agentId}`,
        type: "smoothstep",
        style: { stroke: "#6366f1", strokeWidth: 1.8 },
      });
    }
  };

  const sortedLayers = [...layers.entries()].sort(([a], [b]) => a - b);
  for (const [depth, ids] of sortedLayers) {
    const startX = -((ids.length - 1) * X_GAP) / 2;
    const y = depth * Y_GAP;
    maxLayerBottom = Math.max(maxLayerBottom, y);
    ids.forEach((agentId, index) => {
      placeAgentNode(agentId, startX + index * X_GAP, y);
    });
  }

  // Wrap orphan/unassigned agents into a balanced multi-column grid instead of one huge row.
  if (orphans.length > 0) {
    const orphanCols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(orphans.length * 1.4))));
    const orphanStartY = sortedLayers.length > 0 ? maxLayerBottom + Y_GAP + 24 : 0;
    const orphanRowWidth = (Math.min(orphanCols, orphans.length) - 1) * X_GAP;
    orphans.forEach((agentId, idx) => {
      const col = idx % orphanCols;
      const row = Math.floor(idx / orphanCols);
      const x = -orphanRowWidth / 2 + col * X_GAP;
      const y = orphanStartY + row * Y_GAP;
      maxLayerBottom = Math.max(maxLayerBottom, y);
      placeAgentNode(agentId, x, y);
    });
  }

  // Place goals below the agent hierarchy, indenting child goals beneath parents
  const goalsStartY = maxLayerBottom + 200;
  const rootGoals = topology.goals.filter(
    (g) => !g.parentGoalId || !topology.goals.some((p) => p.id === g.parentGoalId),
  );
  const childGoalsByParent = new Map<string, typeof topology.goals>();
  for (const g of topology.goals) {
    if (g.parentGoalId) {
      const list = childGoalsByParent.get(g.parentGoalId) ?? [];
      list.push(g);
      childGoalsByParent.set(g.parentGoalId, list);
    }
  }

  const placedGoals = new Set<string>();
  const goalOrder: Array<{ goal: (typeof topology.goals)[number]; depth: number }> = [];
  const visitGoal = (goal: (typeof topology.goals)[number], depth: number) => {
    if (placedGoals.has(goal.id)) return;
    placedGoals.add(goal.id);
    goalOrder.push({ goal, depth });
    for (const child of childGoalsByParent.get(goal.id) ?? []) {
      visitGoal(child, depth + 1);
    }
  };
  for (const rg of rootGoals) visitGoal(rg, 0);
  for (const g of topology.goals) visitGoal(g, 0);

  const GOAL_X_GAP = 260;
  const GOAL_Y_GAP = 135;
  const cols = Math.max(1, Math.min(4, goalOrder.length));
  goalOrder.forEach(({ goal, depth }, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const startX = -((cols - 1) * GOAL_X_GAP) / 2;
    const tasks = topology.goalTasks.filter((t) => t.goalId === goal.id);
    const doneCount = tasks.filter((t) => ["completed", "done"].includes(t.status)).length;
    const hasStrategy = tasks.some((t) => t.strategyProposal);
    const health = signalsForEntity(topology.healthSignals, "goal", goal.id);

    nodes.push({
      id: `goal:${goal.id}`,
      type: "orgGoal",
      width: 224,
      height: health.length > 0 ? 98 : 76,
      measured: { width: 224, height: health.length > 0 ? 98 : 76 },
      position: { x: startX + col * GOAL_X_GAP + depth * 28, y: goalsStartY + row * GOAL_Y_GAP },
      data: {
        goal,
        taskTotal: tasks.length,
        taskDone: doneCount,
        hasStrategy,
        healthSignals: health,
      },
    });

    if (goal.ownerAgentId && topology.agents.some((a) => a.id === goal.ownerAgentId)) {
      edges.push({
        id: `own:${goal.ownerAgentId}->${goal.id}`,
        source: `agent:${goal.ownerAgentId}`,
        target: `goal:${goal.id}`,
        type: "smoothstep",
        animated: false,
        style: { stroke: "#10b981", strokeWidth: 1.4, strokeDasharray: "5 4" },
      });
    }
    if (goal.parentGoalId && topology.goals.some((p) => p.id === goal.parentGoalId)) {
      edges.push({
        id: `subgoal:${goal.parentGoalId}->${goal.id}`,
        source: `goal:${goal.parentGoalId}`,
        target: `goal:${goal.id}`,
        type: "smoothstep",
        style: { stroke: "#a855f7", strokeWidth: 1.4 },
      });
    }
  });

  return { nodes, edges };
}

/**
 * Filter matching entities in the System Capability Map while keeping direct neighbors visible.
 */
export function filterCapabilityMap(
  topology: OrganizationTopologyResponse,
  filter: CapabilityMapFilter,
): {
  matchingIds: Set<string>;
  visibleEntityTypes: Set<TopologyEntityType>;
  isFiltered: boolean;
} {
  const needle = filter.search.trim().toLowerCase();
  const visibleEntityTypes = new Set<TopologyEntityType>(
    filter.entityTypes.length > 0
      ? filter.entityTypes
      : ["workflow", "agent", "tool_group", "memory"],
  );
  const hasHealthFilter = filter.healthKind !== "all";
  const isFiltered = Boolean(needle || hasHealthFilter || filter.entityTypes.length > 0);
  const matchingIds = new Set<string>();

  const healthMatches = (entityId: string) => {
    if (!hasHealthFilter) return true;
    return topology.healthSignals.some(
      (s) =>
        s.kind === filter.healthKind &&
        (s.entityId === entityId || s.relatedEntityIds.includes(entityId)),
    );
  };

  for (const wf of topology.workflows) {
    if (!visibleEntityTypes.has("workflow")) continue;
    const textHit = !needle || `${wf.name} ${wf.archetype}`.toLowerCase().includes(needle);
    if (textHit && healthMatches(wf.id)) {
      matchingIds.add(`workflow:${wf.id}`);
      for (const aId of wf.agentIds) matchingIds.add(`agent:${aId}`);
    }
  }

  for (const agent of topology.agents) {
    if (!visibleEntityTypes.has("agent")) continue;
    const textHit =
      !needle ||
      `${agent.name} ${agent.description} ${agent.backendLabel} ${agent.mcpServerAliases.join(" ")}`
        .toLowerCase()
        .includes(needle);
    if (textHit && healthMatches(agent.id)) {
      matchingIds.add(`agent:${agent.id}`);
      for (const wfId of agent.workflowIds) matchingIds.add(`workflow:${wfId}`);
      for (const group of topology.toolGroups) {
        if (group.agentIds.includes(agent.id)) matchingIds.add(`tool_group:${group.id}`);
      }
    }
  }

  for (const group of topology.toolGroups) {
    if (!visibleEntityTypes.has("tool_group")) continue;
    const textHit = !needle || `${group.label} ${group.category}`.toLowerCase().includes(needle);
    if (textHit && healthMatches(group.id)) {
      matchingIds.add(`tool_group:${group.id}`);
      for (const aId of group.agentIds) matchingIds.add(`agent:${aId}`);
      for (const wfId of group.workflowIds) matchingIds.add(`workflow:${wfId}`);
    }
  }

  for (const ns of topology.memoryNamespaces) {
    if (!visibleEntityTypes.has("memory")) continue;
    const textHit = !needle || `${ns.label} ${ns.scope}`.toLowerCase().includes(needle);
    if (textHit && healthMatches(ns.id)) {
      matchingIds.add(`memory:${ns.id}`);
      for (const aId of ns.linkedAgentIds) matchingIds.add(`agent:${aId}`);
      for (const wfId of ns.linkedWorkflowIds) matchingIds.add(`workflow:${wfId}`);
    }
  }

  return { matchingIds, visibleEntityTypes, isFiltered };
}

/**
 * Build 4-column layered System Capability Map:
 * Workflows | Agents | Tools & MCP Server Groups | Memory Namespaces
 */
export function buildCapabilityMapLayout(
  topology: OrganizationTopologyResponse,
  filter: CapabilityMapFilter,
): { nodes: Node[]; edges: Edge[]; matchCount: number } {
  const { matchingIds, visibleEntityTypes, isFiltered } = filterCapabilityMap(topology, filter);
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const Y_GAP = 128;
  const SUB_X_GAP = 262;
  const GROUP_GAP = 96;

  const isDimmed = (nodeId: string) => isFiltered && !matchingIds.has(nodeId);

  const placeColumnGrid = <T,>(
    items: readonly T[],
    startX: number,
    maxCols: number,
    place: (item: T, x: number, y: number) => void,
  ): number => {
    if (items.length === 0) return startX;
    const cols = Math.min(maxCols, Math.max(1, items.length > 8 ? maxCols : 1));
    items.forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      place(item, startX + col * SUB_X_GAP, row * Y_GAP);
    });
    return startX + cols * SUB_X_GAP + GROUP_GAP;
  };

  let cursorX = 0;

  if (visibleEntityTypes.has("workflow")) {
    cursorX = placeColumnGrid(topology.workflows, cursorX, 2, (wf, x, y) => {
      const nodeId = `workflow:${wf.id}`;
      const wfHealth = topology.healthSignals.filter(
        (s) => s.entityId === wf.id || s.relatedEntityIds.includes(wf.id),
      );
      nodes.push({
        id: nodeId,
        type: "capabilityWorkflow",
        width: 224,
        height: wfHealth.length > 0 ? 104 : 80,
        measured: { width: 224, height: wfHealth.length > 0 ? 104 : 80 },
        position: { x, y },
        data: {
          workflow: wf,
          dimmed: isDimmed(nodeId),
          healthSignals: wfHealth,
        },
      });
    });
  }

  if (visibleEntityTypes.has("agent")) {
    cursorX = placeColumnGrid(topology.agents, cursorX, 3, (agent, x, y) => {
      const nodeId = `agent:${agent.id}`;
      const agentHealth = signalsForEntity(topology.healthSignals, "agent", agent.id);
      nodes.push({
        id: nodeId,
        type: "orgAgent",
        width: 240,
        height: agentHealth.length > 0 ? 116 : 92,
        measured: { width: 240, height: agentHealth.length > 0 ? 116 : 92 },
        position: { x, y },
        data: {
          agent,
          role: topology.reportingLines.find((l) => l.agentId === agent.id)?.role ?? null,
          ownedGoalCount: topology.goals.filter((g) => g.ownerAgentId === agent.id).length,
          workflowCount: agent.workflowIds.length,
          dimmed: isDimmed(nodeId),
          healthSignals: agentHealth,
        },
      });
    });
  }

  if (visibleEntityTypes.has("tool_group")) {
    cursorX = placeColumnGrid(topology.toolGroups, cursorX, 2, (group, x, y) => {
      const nodeId = `tool_group:${group.id}`;
      const groupHealth = signalsForEntity(topology.healthSignals, "mcp_server", group.id);
      nodes.push({
        id: nodeId,
        type: "capabilityToolGroup",
        width: 224,
        height: groupHealth.length > 0 ? 104 : 80,
        measured: { width: 224, height: groupHealth.length > 0 ? 104 : 80 },
        position: { x, y },
        data: {
          group,
          dimmed: isDimmed(nodeId),
          healthSignals: groupHealth,
        },
      });
    });
  }

  if (visibleEntityTypes.has("memory")) {
    placeColumnGrid(topology.memoryNamespaces, cursorX, 2, (ns, x, y) => {
      const nodeId = `memory:${ns.id}`;
      nodes.push({
        id: nodeId,
        type: "capabilityMemory",
        width: 208,
        height: 60,
        measured: { width: 208, height: 60 },
        position: { x, y },
        data: {
          namespace: ns,
          dimmed: isDimmed(nodeId),
        },
      });
    });
  }

  // Edges: Workflow -> Agent
  if (visibleEntityTypes.has("workflow") && visibleEntityTypes.has("agent")) {
    for (const wf of topology.workflows) {
      for (const agentId of wf.agentIds) {
        const src = `workflow:${wf.id}`;
        const tgt = `agent:${agentId}`;
        edges.push({
          id: `wf-agent:${wf.id}:${agentId}`,
          source: src,
          target: tgt,
          type: "smoothstep",
          style: {
            stroke: "#6366f1",
            strokeWidth: 1.5,
            opacity: isFiltered && (isDimmed(src) || isDimmed(tgt)) ? 0.14 : 0.85,
          },
        });
      }
    }
  }

  // Edges: Agent -> Tool / MCP group
  if (visibleEntityTypes.has("agent") && visibleEntityTypes.has("tool_group")) {
    for (const group of topology.toolGroups) {
      for (const agentId of group.agentIds) {
        const src = `agent:${agentId}`;
        const tgt = `tool_group:${group.id}`;
        edges.push({
          id: `agent-tool:${agentId}:${group.id}`,
          source: src,
          target: tgt,
          type: "smoothstep",
          style: {
            stroke: group.kind === "mcp_server" ? "#a855f7" : "#f59e0b",
            strokeWidth: 1.5,
            opacity: isFiltered && (isDimmed(src) || isDimmed(tgt)) ? 0.14 : 0.85,
          },
        });
      }
    }
  }

  // Edges: Agent/Workflow -> Memory namespace
  if (visibleEntityTypes.has("memory")) {
    for (const ns of topology.memoryNamespaces) {
      const tgt = `memory:${ns.id}`;
      if (visibleEntityTypes.has("agent")) {
        for (const agentId of ns.linkedAgentIds) {
          const src = `agent:${agentId}`;
          edges.push({
            id: `agent-mem:${agentId}:${ns.id}`,
            source: src,
            target: tgt,
            type: "smoothstep",
            style: {
              stroke: "#10b981",
              strokeWidth: 1.3,
              strokeDasharray: "4 3",
              opacity: isFiltered && (isDimmed(src) || isDimmed(tgt)) ? 0.14 : 0.8,
            },
          });
        }
      }
      if (visibleEntityTypes.has("workflow")) {
        for (const wfId of ns.linkedWorkflowIds) {
          const src = `workflow:${wfId}`;
          edges.push({
            id: `wf-mem:${wfId}:${ns.id}`,
            source: src,
            target: tgt,
            type: "smoothstep",
            style: {
              stroke: "#06b6d4",
              strokeWidth: 1.3,
              strokeDasharray: "4 3",
              opacity: isFiltered && (isDimmed(src) || isDimmed(tgt)) ? 0.14 : 0.8,
            },
          });
        }
      }
    }
  }

  const matchCount = isFiltered ? nodes.filter((n) => matchingIds.has(n.id)).length : nodes.length;
  return { nodes, edges, matchCount };
}
