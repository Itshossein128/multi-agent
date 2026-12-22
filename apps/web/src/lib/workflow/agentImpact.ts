import { assertNoCredentials, type AgentImpactSummary, type WorkflowDefinition } from "@multi-agent/types";

/**
 * Compute how many steps in a single workflow definition reference the given agent.
 * Matches both standard `agent` nodes (`config.agentId`) and `dynamic_fanout` nodes
 * (`config.targetAgentId`), matching server-side `AgentService.impact`.
 */
export function collectAgentStepIdsInWorkflow(definition: WorkflowDefinition, agentId: string): string[] {
  const stepIds: string[] = [];
  for (const node of definition.nodes) {
    if (node.type === "agent" && (node.config as { agentId?: string | null }).agentId === agentId) {
      stepIds.push(node.id);
    } else if (
      node.type === "dynamic_fanout" &&
      (node.config as { targetAgentId?: string | null }).targetAgentId === agentId
    ) {
      stepIds.push(node.id);
    }
  }
  return stepIds;
}

/**
 * Reconcile the server-computed org-wide impact summary with the currently open
 * unsaved canvas draft so local step additions/removals reflect immediately.
 */
export function mergeAgentImpactWithDraft(
  serverImpact: AgentImpactSummary | null,
  agentId: string,
  currentDraft: WorkflowDefinition | null | undefined,
): AgentImpactSummary {
  const baseWorkflows = serverImpact?.workflows ? serverImpact.workflows.map((entry) => ({ ...entry, stepIds: [...entry.stepIds] })) : [];

  if (currentDraft && currentDraft.id) {
    const draftStepIds = collectAgentStepIdsInWorkflow(currentDraft, agentId);
    const existingIndex = baseWorkflows.findIndex((entry) => entry.workflowId === currentDraft.id);
    if (draftStepIds.length > 0) {
      const updatedEntry = {
        workflowId: currentDraft.id,
        workflowName: currentDraft.name || currentDraft.id,
        stepCount: draftStepIds.length,
        stepIds: draftStepIds,
      };
      if (existingIndex >= 0) {
        baseWorkflows[existingIndex] = updatedEntry;
      } else {
        baseWorkflows.unshift(updatedEntry);
      }
    } else if (existingIndex >= 0) {
      baseWorkflows.splice(existingIndex, 1);
    }
  }

  let stepCount = 0;
  for (const entry of baseWorkflows) {
    stepCount += entry.stepCount;
  }

  return {
    agentId,
    workflowCount: baseWorkflows.length,
    stepCount,
    workflows: baseWorkflows,
  };
}

/** Helper to safely validate inline agent drafts before submission. */
export function assertAgentDraftNoCredentials(draft: unknown): void {
  assertNoCredentials(draft);
}
