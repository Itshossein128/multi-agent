/**
 * Minimal valid starter graphs for create-time archetypes (features 014 / 015 / 029).
 */
import {
  createAutonomousSwarmConfig,
  createEdge,
  createEvaluatorOptimizerConfig,
  createHierarchicalSupervisorConfig,
  createNode,
  type AgentNodeConfig,
  type ConditionNodeConfig,
  type WorkflowDefinition,
} from "@multi-agent/types";

export interface ArchetypeRoleAgentIds {
  supervisor?: string | null;
  worker?: string | null;
  generator?: string | null;
  evaluator?: string | null;
  leadPeer?: string | null;
  specialistPeer?: string | null;
}

/**
 * Acyclic Hierarchical Supervisor starter:
 * Input -> Supervisor Hub -> Condition Router -> Worker -> Approval -> Output
 * Clears empty-canvas MISSING_SUPERVISOR_HUB / MISSING_ROUTING_NODES / MISSING_APPROVAL_GATE.
 */
export function scaffoldHierarchicalSupervisor(
  definition: WorkflowDefinition,
  roleAgentIds: Pick<ArchetypeRoleAgentIds, "supervisor" | "worker"> = {},
): WorkflowDefinition {
  const input = createNode("input", { x: 360, y: 60 });
  const hub = createNode("agent", { x: 360, y: 280 }, {
    agentId: roleAgentIds.supervisor ?? null,
  } satisfies Partial<AgentNodeConfig>);
  const router = createNode("condition", { x: 360, y: 500 });
  router.config = {
    branches: [
      { key: "route_worker", label: "Route worker" },
      { key: "done", label: "Done" },
    ],
  } satisfies ConditionNodeConfig;
  const worker = createNode("agent", { x: 160, y: 720 }, {
    agentId: roleAgentIds.worker ?? null,
  } satisfies Partial<AgentNodeConfig>);
  const approval = createNode("approval", { x: 160, y: 940 });
  const output = createNode("output", { x: 360, y: 1160 });

  const nodes = [input, hub, router, worker, approval, output];
  const edges = [
    createEdge({ source: input.id, target: hub.id }),
    createEdge({ source: hub.id, target: router.id }),
    createEdge({
      source: router.id,
      target: worker.id,
      kind: "conditional",
      branchKey: "route_worker",
      label: "route_worker",
    }),
    createEdge({ source: worker.id, target: approval.id }),
    createEdge({
      source: approval.id,
      target: output.id,
      kind: "conditional",
      branchKey: "approved",
      label: "approved",
    }),
    createEdge({
      source: router.id,
      target: output.id,
      kind: "conditional",
      branchKey: "done",
      label: "done",
    }),
  ];

  return {
    ...definition,
    archetype: "hierarchical-supervisor",
    archetypeConfig: createHierarchicalSupervisorConfig(hub.id, {
      recursionGuards: [],
      maxExecutionSteps: 1000,
      humanApprovalGateRequired: true,
    }),
    nodes,
    edges,
  };
}

export function scaffoldEvaluatorOptimizer(
  definition: WorkflowDefinition,
  roleAgentIds: Pick<ArchetypeRoleAgentIds, "generator" | "evaluator"> = {},
): WorkflowDefinition {
  const input = createNode("input", { x: 360, y: 60 });
  const generator = createNode("agent", { x: 360, y: 280 }, {
    agentId: roleAgentIds.generator ?? null,
  } satisfies Partial<AgentNodeConfig>);
  const evaluator = createNode("agent", { x: 360, y: 500 }, {
    agentId: roleAgentIds.evaluator ?? null,
  } satisfies Partial<AgentNodeConfig>);
  const router = createNode("condition", { x: 360, y: 720 });
  router.config = {
    branches: [
      { key: "pass", label: "Pass" },
      { key: "fail", label: "Fail" },
      { key: "exhausted", label: "Exhausted" },
    ],
  } satisfies ConditionNodeConfig;
  const output = createNode("output", { x: 360, y: 940 });

  const nodes = [input, generator, evaluator, router, output];
  const edges = [
    createEdge({ source: input.id, target: generator.id }),
    createEdge({ source: generator.id, target: evaluator.id }),
    createEdge({ source: evaluator.id, target: router.id }),
    createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "pass", label: "pass" }),
    createEdge({ source: router.id, target: generator.id, kind: "conditional", branchKey: "fail", label: "fail" }),
    createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "exhausted", label: "exhausted" }),
  ];

  return {
    ...definition,
    archetype: "evaluator-optimizer",
    archetypeConfig: createEvaluatorOptimizerConfig({
      generatorNodeIds: [generator.id],
      evaluatorNodeIds: [evaluator.id],
      maxIterations: 3,
      passBranch: "pass",
      failBranch: "fail",
      exhaustionOutcome: "exit_path",
      exhaustionBranch: "exhausted",
    }),
    nodes,
    edges,
  };
}

export function scaffoldAutonomousSwarm(
  definition: WorkflowDefinition,
  roleAgentIds: Pick<ArchetypeRoleAgentIds, "leadPeer" | "specialistPeer"> = {},
): WorkflowDefinition {
  const input = createNode("input", { x: 360, y: 60 });
  const peerA = createNode("agent", { x: 180, y: 280 }, {
    agentId: roleAgentIds.leadPeer ?? null,
  } satisfies Partial<AgentNodeConfig>);
  const peerB = createNode("agent", { x: 540, y: 280 }, {
    agentId: roleAgentIds.specialistPeer ?? null,
  } satisfies Partial<AgentNodeConfig>);
  const router = createNode("condition", { x: 360, y: 520 });
  router.config = {
    branches: [
      { key: "handoff", label: "Handoff" },
      { key: "done", label: "Done" },
    ],
  } satisfies ConditionNodeConfig;
  const output = createNode("output", { x: 360, y: 740 });

  const nodes = [input, peerA, peerB, router, output];
  const edges = [
    createEdge({ source: input.id, target: peerA.id }),
    createEdge({ source: peerA.id, target: router.id }),
    createEdge({ source: router.id, target: peerB.id, kind: "conditional", branchKey: "handoff", label: "handoff" }),
    createEdge({ source: peerB.id, target: router.id }),
    createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "done", label: "done" }),
  ];

  return {
    ...definition,
    archetype: "autonomous-swarm",
    archetypeConfig: createAutonomousSwarmConfig({
      maxHops: 10,
      maxDepth: 5,
      maxActivePeerTasks: 4,
      terminationBranch: "done",
    }),
    nodes,
    edges,
  };
}
