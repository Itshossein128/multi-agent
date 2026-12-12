import {
  createEdge, createEmptyDefinition, createLinearPipelineConfig, createNode,
  NODE_CONTRACT_VERSION, type WorkflowDefinition, type WorkflowNode,
} from "@multi-agent/types";

export const starters = {
  intake: { name: "Structured intake", path: "Request → Output", roles: [] },
  remember: { name: "Remember the last request", path: "Request → Save and recall previous request → Output", roles: [] },
  approval: { name: "Review a request", path: "Request → Human approval → Output", roles: [] },
  assistant: { name: "Ask an agent", path: "Prompt → Agent → Output", roles: ["Assistant"] },
  editorial: { name: "Draft and review", path: "Brief → Writer → Reviewer → Human approval → Output", roles: ["Writer", "Reviewer"] },
} as const;

export type StarterId = keyof typeof starters;
export interface StarterSelection {
  id: StarterId;
  agents: string[];
}

/** Construct a fresh graph for a single POST. No implicit agent creation or changes to shared prompts. */
export function starterWorkflow(name: string, selection: StarterSelection): WorkflowDefinition {
  const { id, agents } = selection;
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
