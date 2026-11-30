import { createEdge, createNode, nowIso, type AgentNodeConfig, type WorkflowDefinition } from "@multi-agent/types";
import { DELIVERY_TASK_NODES } from "../../tools/veloraDeliveryTask";

export const deliveryTaskTools = [
  { id: "velora_select_delivery_task", action: "select", description: "Select a delivery-plan task by taskId, phaseId, or declared plan order." },
  { id: "velora_verify_delivery_qa", action: "verify_qa", description: "Require QA evidence for the selected delivery-plan task before marking it implemented." },
  { id: "velora_verify_delivery_completion", action: "verify_completion", description: "Verify the completion receipt and read back the selected delivery-plan row." },
] as const;

const scope = "Use the exact delivery-plan task selected by the workflow. Keep its taskId across all handoffs. Dependencies and neighboring rows are context. If a dependency is missing, report the actual blocker and keep the selected item remaining. Reuse applicable specs and evidence and implement only missing work.";

export function configureVeloraDeliveryPlanWorkflow(workflow: WorkflowDefinition): WorkflowDefinition {
  if (workflow.nodes.some(node => node.id === DELIVERY_TASK_NODES.select)) return workflow;
  const add = (source: string, target: string, branchKey?: string) => ({
    ...createEdge({ source, target, ...(branchKey ? { kind: "conditional", branchKey } : {}) }),
    id: `edge-${source}-${target}-${branchKey ?? "normal"}`,
  });
  const select = { ...createNode("tool", { x: 220, y: 40 }, { toolId: deliveryTaskTools[0].id }), id: DELIVERY_TASK_NODES.select };
  const route = { ...createNode("condition", { x: 460, y: 40 }, {
    valueSource: "last_value", valueField: "selectionStatus",
    branches: [{ key: "selected", label: "Process selected task" }, { key: "no_work", label: "No work in scope" }],
  }), id: "node-route-delivery-task" };
  const capture = (id: string, x: number) => ({
    ...createNode("memory", { x, y: 40 }, { mode: "write", key: id, writeSource: "node_results" }), id,
  });
  const qaSnapshot = capture("node-capture-delivery-qa", 4640);
  const completionSnapshot = capture("node-capture-delivery-completion", 5030);
  const qa = { ...createNode("tool", { x: 4780, y: 40 }, { toolId: deliveryTaskTools[1].id }), id: "node-verify-delivery-qa" };
  const completion = { ...createNode("tool", { x: 5230, y: 40 }, { toolId: deliveryTaskTools[2].id }), id: "node-verify-delivery-completion" };
  return {
    ...workflow,
    name: "Velora Delivery Plan — Phase and Task Execution",
    updatedAt: nowIso(),
    nodes: [...workflow.nodes.map(node => {
      if (node.id === "node-input") return { ...node, config: { ...node.config, description: "Blank: next remaining task. Text: exact phase or task ID. JSON: phaseId and/or taskId. One selected task per run." } };
      if (node.type !== "agent") return node;
      const config = node.config as AgentNodeConfig;
      let instruction = config.taskInstruction ?? "";
      if (node.id === "node-stage1-discovery") instruction = "Discover requirements and acceptance criteria strictly for the exact selected delivery-plan task. Return a JSON object with phase, phaseTitle, requirements (one entry with the exact taskId, title and acceptance criteria), and summary.";
      if (node.id === "node-stage5-post-qa") instruction += ' Return JSON with qaStatus, the exact taskId, evidencePath (a nonempty repository QA evidence file), defects, and summary.';
      if (node.id === "node-stage8-knowledge-sync") instruction = 'After the QA receipt gate passes, mark only the selected delivery-plan row implemented with an evidence note, update the plan date, and carry out the normal knowledge sync. Return JSON {status:"completed",taskId:"<exact selected id>"} only when complete. Do not mark the whole phase implemented based on this task.';
      return { ...node, config: { ...config, taskInstruction: [scope, instruction].join("\n") } };
    }), select, route, qaSnapshot, qa, completionSnapshot, completion],
    edges: [
      ...workflow.edges.filter(edge => !(edge.source === "node-input" && edge.target === "node-stage1-discovery") &&
        !(edge.source === "node-mem-final-report" && edge.target === DELIVERY_TASK_NODES.disposition) &&
        edge.target !== "node-output"),
      ...workflow.edges.filter(edge => edge.target === "node-output" && edge.source !== DELIVERY_TASK_NODES.disposition)
        .map(edge => ({ ...edge, target: completionSnapshot.id })),
      add("node-input", select.id), add(select.id, route.id),
      add(route.id, "node-stage1-discovery", "selected"), add(route.id, "node-output", "no_work"),
      add("node-mem-final-report", qaSnapshot.id), add(qaSnapshot.id, qa.id), add(qa.id, DELIVERY_TASK_NODES.disposition),
      add(DELIVERY_TASK_NODES.disposition, completionSnapshot.id), add(completionSnapshot.id, completion.id), add(completion.id, "node-output"),
    ],
  };
}
