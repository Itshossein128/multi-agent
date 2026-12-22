import {
  NODE_CONTRACT_VERSION,
  createAutonomousSwarmConfig,
  createEdge,
  createEmptyDefinition,
  createEvaluatorOptimizerConfig,
  createHierarchicalSupervisorConfig,
  createLinearPipelineConfig,
  createNode,
  type AgentNodeConfig,
  type ConditionNodeConfig,
  type WorkflowArchetypeCategory,
  type WorkflowDefinition,
  type WorkflowNode,
} from "@multi-agent/types";

export const starters = {
  intake: { name: "Structured intake", path: "Request → Output", roles: [] },
  remember: { name: "Remember the last request", path: "Request → Save and recall previous request → Output", roles: [] },
  approval: { name: "Review a request", path: "Request → Human approval → Output", roles: [] },
  assistant: { name: "Ask an agent", path: "Prompt → Agent → Output", roles: ["Assistant"] },
  editorial: { name: "Draft and review", path: "Brief → Writer → Reviewer → Human approval → Output", roles: ["Writer", "Reviewer"] },
} as const;

export const archetypeStarters = {
  "hierarchical-supervisor": {
    id: "supervisor-team",
    name: "Supervisor & Specialist",
    path: "Input → Supervisor → Router → Worker → Approval → Output",
    roles: ["Supervisor", "Worker"],
  },
  "evaluator-optimizer": {
    id: "eval-loop",
    name: "Generator & Evaluator Loop",
    path: "Input → Generator → Evaluator → Router (pass / revise / max iter) → Output",
    roles: ["Generator", "Evaluator"],
  },
  "autonomous-swarm": {
    id: "peer-swarm",
    name: "Two-Peer Collaborative Swarm",
    path: "Input → Lead Peer ↔ Specialist Peer → Router → Output",
    roles: ["Lead Peer", "Specialist Peer"],
  },
} as const;

export type StarterId = keyof typeof starters;
export type ArchetypeStarterId =
  | StarterId
  | (typeof archetypeStarters)[keyof typeof archetypeStarters]["id"];

export interface StarterSelection {
  id: ArchetypeStarterId;
  agents: string[];
}

function buildLinearStarter(name: string, id: StarterId, agents: string[]): WorkflowDefinition {
  if (starters[id].roles.some((_, i) => !agents[i]?.trim())) throw new Error("Choose an agent for each role.");
  const nodes: WorkflowNode[] = [];
  const position = () => ({ x: 80 + nodes.length * 320, y: 120 });
  const input = createNode("input", position(), { inputKey: "request", description: "What do you need?" });
  if (id === "intake" || id === "remember" || id === "approval") {
    input.contract = {
      version: NODE_CONTRACT_VERSION,
      inputSchema: {
        type: "object",
        properties: { request: { type: "string" }, urgent: { type: "boolean" } },
        required: ["request"],
      },
    };
  }
  nodes.push(input);
  if (id === "remember") nodes.push(createNode("memory", position(), {
    memoryType: "long_term", mode: "read_write", key: "last_request",
  }));
  if (id === "assistant") nodes.push(createNode("agent", position(), { agentId: agents[0] }));
  if (id === "editorial") {
    const writer = createNode("agent", position(), {
      agentId: agents[0], taskInstruction: "Write a draft that answers the brief. Flag missing information.",
    });
    nodes.push(writer);
    nodes.push(createNode("agent", position(), {
      agentId: agents[1], nodeResultIds: [writer.id],
      taskInstruction: "Review the draft against the brief. Correct errors and return the revised draft, noting any unresolved questions.",
    }));
  }
  if (id === "approval" || id === "editorial") {
    nodes.push(createNode("approval", position(), {
      message: id === "approval" ? "Approve this request?" : "Approve the revised draft?",
      approvalType: "manual", reviewInput: true, allowedDecisions: ["approved", "rejected"],
    }));
  }
  nodes.push(createNode("output", position()));
  return {
    ...createEmptyDefinition(name), archetype: "linear-pipeline", archetypeConfig: createLinearPipelineConfig(),
    nodes, edges: nodes.slice(1).map((node, i) => createEdge({ source: nodes[i].id, target: node.id })),
  };
}

/** Construct a fresh graph for a single POST across all 4 workflow archetypes. No implicit agent creation. */
export function starterWorkflow(
  name: string,
  selection: StarterSelection,
  archetype?: WorkflowArchetypeCategory,
): WorkflowDefinition {
  const { id, agents } = selection;
  if (id in starters) {
    return buildLinearStarter(name, id as StarterId, agents);
  }

  if (id === "supervisor-team" || archetype === "hierarchical-supervisor") {
    if (!agents[0]?.trim() || !agents[1]?.trim()) throw new Error("Choose an agent for each role.");
    const input = createNode("input", { x: 360, y: 60 }, { inputKey: "request", description: "Request for the supervisor." });
    const hub = createNode("agent", { x: 360, y: 240 }, {
      agentId: agents[0],
      taskInstruction: "Analyze the request and emit { \"decision\": \"route_worker\" | \"done\" }.",
    } satisfies Partial<AgentNodeConfig>);
    const router = createNode("condition", { x: 360, y: 420 }, {
      branches: [
        { key: "route_worker", label: "Delegate to worker" },
        { key: "done", label: "Done" },
      ],
      valueSource: "last_value",
      valueField: "decision",
      unknownRoute: "done",
    } satisfies ConditionNodeConfig);
    const worker = createNode("agent", { x: 160, y: 600 }, {
      agentId: agents[1],
      taskInstruction: "Complete the delegated task and summarize the deliverable.",
    } satisfies Partial<AgentNodeConfig>);
    const approval = createNode("approval", { x: 160, y: 780 }, {
      message: "Approve the specialist deliverable before finalizing?",
      approvalType: "manual",
      reviewInput: true,
      allowedDecisions: ["approved", "rejected"],
    });
    const output = createNode("output", { x: 360, y: 960 });
    return {
      ...createEmptyDefinition(name),
      archetype: "hierarchical-supervisor",
      archetypeConfig: createHierarchicalSupervisorConfig(hub.id, {
        recursionGuards: [],
        maxExecutionSteps: 1000,
        humanApprovalGateRequired: true,
      }),
      nodes: [input, hub, router, worker, approval, output],
      edges: [
        createEdge({ source: input.id, target: hub.id }),
        createEdge({ source: hub.id, target: router.id }),
        createEdge({ source: router.id, target: worker.id, kind: "conditional", branchKey: "route_worker", label: "route_worker" }),
        createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "done", label: "done" }),
        createEdge({ source: worker.id, target: approval.id }),
        createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "approved", label: "approved" }),
        createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "rejected", label: "rejected" }),
      ],
    };
  }

  if (id === "eval-loop" || archetype === "evaluator-optimizer") {
    if (!agents[0]?.trim() || !agents[1]?.trim()) throw new Error("Choose an agent for each role.");
    const input = createNode("input", { x: 360, y: 60 }, { inputKey: "request", description: "Goal to generate and refine." });
    const generator = createNode("agent", { x: 360, y: 240 }, {
      agentId: agents[0],
      taskInstruction: "Produce or revise the deliverable using evaluator feedback.",
    } satisfies Partial<AgentNodeConfig>);
    const evaluator = createNode("agent", { x: 360, y: 420 }, {
      agentId: agents[1],
      taskInstruction: "Evaluate the draft and emit { \"decision\": \"pass\" | \"fail\", \"feedback\": \"...\" }.",
    } satisfies Partial<AgentNodeConfig>);
    const router = createNode("condition", { x: 360, y: 600 }, {
      branches: [
        { key: "pass", label: "Pass" },
        { key: "fail", label: "Revise" },
        { key: "exhausted", label: "Max iterations" },
      ],
      valueSource: "last_value",
      valueField: "decision",
      unknownRoute: "exhausted",
    } satisfies ConditionNodeConfig);
    const output = createNode("output", { x: 360, y: 780 });
    return {
      ...createEmptyDefinition(name),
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
      nodes: [input, generator, evaluator, router, output],
      edges: [
        createEdge({ source: input.id, target: generator.id }),
        createEdge({ source: generator.id, target: evaluator.id }),
        createEdge({ source: evaluator.id, target: router.id }),
        createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "pass", label: "pass" }),
        createEdge({ source: router.id, target: generator.id, kind: "conditional", branchKey: "fail", label: "fail" }),
        createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "exhausted", label: "exhausted" }),
      ],
    };
  }

  if (id === "peer-swarm" || archetype === "autonomous-swarm") {
    if (!agents[0]?.trim() || !agents[1]?.trim()) throw new Error("Choose an agent for each role.");
    const input = createNode("input", { x: 360, y: 60 }, { inputKey: "request", description: "Collaborative task." });
    const peerA = createNode("agent", { x: 180, y: 240 }, {
      agentId: agents[0],
      taskInstruction: "Analyze the task and hand off open questions to your peer specialist.",
    } satisfies Partial<AgentNodeConfig>);
    const peerB = createNode("agent", { x: 540, y: 240 }, {
      agentId: agents[1],
      taskInstruction: "Add specialized review and decide whether to hand off again or conclude.",
    } satisfies Partial<AgentNodeConfig>);
    const router = createNode("condition", { x: 360, y: 460 }, {
      branches: [
        { key: "handoff", label: "Handoff" },
        { key: "done", label: "Done" },
      ],
      valueSource: "last_value",
      valueField: "decision",
      unknownRoute: "done",
    } satisfies ConditionNodeConfig);
    const output = createNode("output", { x: 360, y: 660 });
    return {
      ...createEmptyDefinition(name),
      archetype: "autonomous-swarm",
      archetypeConfig: createAutonomousSwarmConfig({
        maxHops: 10,
        maxDepth: 5,
        maxActivePeerTasks: 4,
        terminationBranch: "done",
      }),
      nodes: [input, peerA, peerB, router, output],
      edges: [
        createEdge({ source: input.id, target: peerA.id }),
        createEdge({ source: peerA.id, target: router.id }),
        createEdge({ source: router.id, target: peerB.id, kind: "conditional", branchKey: "handoff", label: "handoff" }),
        createEdge({ source: peerB.id, target: router.id }),
        createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "done", label: "done" }),
      ],
    };
  }

  throw new Error(`Unknown starter template "${id}".`);
}
