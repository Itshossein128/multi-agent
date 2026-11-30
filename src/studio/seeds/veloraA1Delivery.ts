import { createEdge, createHierarchicalSupervisorConfig, createNode, createRecursionGuard, nowIso, type AgentNodeConfig, type AgentRecord, type WorkflowDefinition } from "@multi-agent/types";

export const A1_REVIEWER_ID = "agent-velora-a1-independent-qa";
export const A1_CONTINUATION_ID = "wf-agentic-velora-a1-candidate-qa";
const policy = "The 2026-11-24 owner decision in specs/063-a1-employer-acceptance/spec.md supersedes prior employer sign-off instructions. Velora agents own delivery-plan status based on verified evidence. Employer review occurs after deployment to https://www.toop-e-ghelgheli-2.ir/login, an employer test environment. Feedback goes to the owner. Missing or blocking evidence leaves items remaining.";

export function configureVeloraDeliveryAgent(agent: AgentRecord): AgentRecord {
  if (!["agent-velora-speckit-implementer", "agent-velora-orchestrator", "agent-velora-per-req-qa", "agent-velora-knowledge-updater", "agent-velora-speckit-supervisor", "agent-velora-prompt-architect"].includes(agent.id)) return agent;
  const systemPrompt = agent.systemPrompt
    .replace("technical completion vs pending employer acceptance", "the technical evidence and current disposition")
    .replace("Keep drafts, pending employer decisions, and unverified observations", "Keep drafts, open owner decisions, and unverified observations");
  return { ...agent, systemPrompt: systemPrompt.includes(policy) ? systemPrompt : [systemPrompt, policy].join("\n") };
}

export function createVeloraA1Reviewer(implementer: AgentRecord): AgentRecord {
  return {
    ...implementer,
    id: A1_REVIEWER_ID,
    name: "A.1 Independent QA Reviewer",
    description: "Independently recalculates the T008 expectations and records the reviewed snapshot and hash.",
    systemPrompt: [
      "You are the independent QA reviewer, separate from the SpecKit Implementer. Work in /home/hossein/Desktop/projects/building-management and read the current 061 and 063 specs.",
      "Resolve the candidate archive via specs/061-a1-candidate-evidence/archive/README.md. Review T008 independently: recompute from the pinned synthetic fixture, data contract and preserved candidate input snapshot; only then compare against expected-values.json. Product API aggregates and exports are observations. Check all 18 sections and the exact file hashes, record your identity, UTC timestamp, result and detailed discrepancies in the archive expectations/review.md.",
      "If the expected values pass review, check off only T008 with an evidence reference. If they fail, leave T008 open and explain the precise correction. WBS and unit-source links must be proven in a controlled synthetic scenario, with the input snapshot and affected expectations independently re-reviewed after augmentation. Missing recorded shift duration remains unknown.",
      "Return the result and evidence as a JSON object with fields reviewStatus ('passed' or 'changes_required'), reviewedSha256, evidencePath, findings, and nextTask. Do not request employer sign-off or mark A.1 complete.",
      policy,
    ].join("\n"),
    updatedAt: nowIso(),
  };
}

export function configureVeloraA1Workflow(workflow: WorkflowDefinition): WorkflowDefinition {
  const implement = workflow.nodes.find(node => node.id === "node-speckit-implement");
  const converge = workflow.nodes.find(node => node.id === "node-speckit-converge");
  const gate = workflow.nodes.find(node => node.id === "node-gate-converge");
  if (!implement || !converge || !gate || workflow.nodes.some(node => node.id === "node-a1-independent-qa")) return workflow;

  const reviewer = { ...createNode("agent", { x: 4010, y: 470 }, {
    agentId: A1_REVIEWER_ID,
    inputMode: "last_value",
    sessionMode: "node",
    mutatesCode: true,
  }), id: "node-a1-independent-qa" };
  const amend = (node: typeof implement, instruction: string) => ({
    ...node,
    config: { ...node.config, taskInstruction: [(node.config as AgentNodeConfig).taskInstruction, instruction].join("\n") },
  });
  return {
    ...workflow,
    nodes: [...workflow.nodes.map(node => {
      if (node.id === implement.id) return amend(node, "For A.1 feature 061, prepare or update the controlled WBS/unit-source synthetic scenario while preserving the original snapshot. If T008 or an updated expectation file needs independent review, return normal output with the pending review and exact artifact path so convergence routes to QA. Do not ask for an already decided owner input, close T008 on your own, or advance T023 until the exact expectation digest has a passing independent review.");
      if (node.id === converge.id) return amend(node, "For A.1 feature 061, when a prepared T008 expectation digest has no independent review, emit verdict='review_t008'. When QA already reviewed that digest, use its decision to direct implementation or verify convergence. Do not send unchanged work repeatedly for review.");
      if (node.id === "node-stage5-post-qa") return amend(node, policy + " For A.1 require complete candidate-linked 061/062 evidence for the same digest before qa_passed.");
      if (node.id === gate.id) {
        const config = node.config as { branches: Array<{ key: string; label: string }> };
        return { ...node, config: { ...node.config, branches: [...config.branches, { key: "review_t008", label: "Independent T008 QA" }] } };
      }
      return node;
    }), reviewer],
    edges: [...workflow.edges,
      { ...createEdge({ source: gate.id, target: reviewer.id, kind: "conditional", branchKey: "review_t008" }), id: "edge-a1-t008-review" },
      { ...createEdge({ source: reviewer.id, target: implement.id }), id: "edge-a1-t008-implementation" },
    ],
  };
}

export function createVeloraA1Continuation(master: WorkflowDefinition): WorkflowDefinition {
  const workflow = configureVeloraA1Workflow(master);
  const queue = ["node-a1-independent-qa"];
  const retained = new Set<string>();
  for (const id of queue) {
    if (retained.has(id)) continue;
    retained.add(id);
    for (const edge of workflow.edges) if (edge.source === id && !retained.has(edge.target)) queue.push(edge.target);
  }
  const entry = workflow.nodes.find(node => node.type === "input");
  if (!entry || !workflow.nodes.some(node => node.id === queue[0])) throw new Error("Missing Velora continuation entry");
  return {
    ...workflow,
    id: A1_CONTINUATION_ID,
    archetypeConfig: createHierarchicalSupervisorConfig("node-speckit-converge", {
      humanApprovalGateRequired: false,
      maxExecutionSteps: 70,
      recursionGuards: [
        createRecursionGuard("node-gate-converge->review_t008", "escalate_human", 3),
        createRecursionGuard("node-gate-converge->continue_implement", "escalate_human", 5),
        createRecursionGuard("node-gate-post-qa->qa_failed", "escalate_human", 4),
      ],
    }),
    name: "Velora A.1 — Candidate QA and Delivery",
    nodes: [entry, ...workflow.nodes.filter(node => retained.has(node.id))],
    edges: [
      { ...createEdge({ source: entry.id, target: queue[0] }), id: "edge-a1-continuation-entry" },
      ...workflow.edges.filter(edge => retained.has(edge.source) && retained.has(edge.target)),
    ],
    updatedAt: nowIso(),
  };
}
