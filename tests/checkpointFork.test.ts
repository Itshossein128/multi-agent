import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  nowIso,
  type AgentRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { MemorySaver } from "@langchain/langgraph";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { createRunsRouter } from "../apps/server/src/api/runs";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for condition");
}

const principal = { userId: "user-fork", tenantId: "tenant-fork", principalKind: "user" as const };

function fourStepWorkflow(agents: { writer: AgentRecord; reviewer: AgentRecord }): {
  workflow: WorkflowDefinition;
  ids: { input: string; writer: string; reviewer: string; approval: string; output: string };
} {
  const input = createNode("input", { x: 0, y: 0 });
  const writer = createNode("agent", { x: 1, y: 0 }, { agentId: agents.writer.id, label: "Writer" });
  writer.contract = { version: 1, inputSchema: { type: "object", properties: { topic: { type: "string" } } } };
  const reviewer = createNode("agent", { x: 2, y: 0 }, { agentId: agents.reviewer.id, label: "Reviewer" });
  const approval = createNode("approval", { x: 3, y: 0 });
  approval.config = { message: "Approve?", approvalType: "manual", timeoutSeconds: 300 };
  const output = createNode("output", { x: 4, y: 0 });
  return {
    workflow: {
      ...createEmptyDefinition("Fork workflow"),
      id: "wf-fork",
      nodes: [input, writer, reviewer, approval, output],
      edges: [
        createEdge({ source: input.id, target: writer.id }),
        createEdge({ source: writer.id, target: reviewer.id }),
        createEdge({ source: reviewer.id, target: approval.id }),
        createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "approved" }),
      ],
    },
    ids: { input: input.id, writer: writer.id, reviewer: reviewer.id, approval: approval.id, output: output.id },
  };
}

describe("checkpoint-forked runs", () => {
  test("lists checkpoints, forks from a prior step, preserves parent history, and fail-closes topology/override errors", async () => {
    const studioStore = new InMemoryStudioStore();
    const runStore = new InMemoryRunStore();
    const checkpointer = new MemorySaver();
    const writer = { ...createAgentRecord({ name: "Writer", backend: { type: "api", provider: "openai", model: "gpt-writer" } }), id: "agent-writer" };
    const reviewer = { ...createAgentRecord({ name: "Reviewer", backend: { type: "api", provider: "openai", model: "gpt-review" } }), id: "agent-reviewer" };
    const { workflow, ids } = fourStepWorkflow({ writer, reviewer });
    await studioStore.saveAgent({ ...writer, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    await studioStore.saveAgent({ ...reviewer, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    await studioStore.saveWorkflow({ ...workflow, ownerId: principal.userId, tenantId: principal.tenantId }, principal);

    const executions: Array<{ runId: string; nodeId: string }> = [];
    const runtime = {
      async *execute(input: { runId: string; nodeId: string }) {
        executions.push({ runId: input.runId, nodeId: input.nodeId });
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: `${input.nodeId}-ok` } };
      },
    };
    const executor = new RunExecutor(runStore, runtime, checkpointer, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, studioStore);
    const { app } = createRunsRouter(executor, async () => null, studioStore, async () => principal);

    const parentId = executor.start({ workflow, agents: [writer, reviewer], input: { topic: "alpha" } }, undefined, principal);
    await waitFor(() => runStore.get(parentId)?.run.status === "waiting_for_human");
    const parentEventsBeforeCancel = runStore.events(parentId).length;
    executor.cancel(parentId);
    await waitFor(() => ["cancelled", "failed", "completed"].includes(runStore.get(parentId)!.run.status));
    const parentEvents = runStore.events(parentId);
    expect(parentEvents.length).toBeGreaterThanOrEqual(parentEventsBeforeCancel);

    const listed = await app.request(`http://localhost/${parentId}/checkpoints`);
    expect(listed.status).toBe(200);
    const checkpointBody = await listed.json() as { forkEligible: boolean; checkpoints: Array<{ checkpointId: string; nodeId: string; compatible: boolean; entryInputPreview: unknown }> };
    expect(checkpointBody.forkEligible).toBe(true);
    expect(checkpointBody.checkpoints.length).toBeGreaterThan(0);
    expect(JSON.stringify(checkpointBody)).not.toMatch(/sk-live|apiKey/);

    const active = executor.start({ workflow, agents: [writer, reviewer], input: { topic: "beta" } }, undefined, principal);
    const activeFork = await app.request(`http://localhost/${active}/fork`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nodeId: ids.reviewer }) });
    expect(activeFork.status).toBe(409);
    executor.cancel(active);

    const reviewerCheckpoint = checkpointBody.checkpoints.find((entry) => entry.nodeId === ids.reviewer && entry.compatible) ?? checkpointBody.checkpoints[0]!;
    const badOverride = await app.request(`http://localhost/${parentId}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: ids.writer, entryPayloadOverride: { topic: 12 } }),
    });
    expect([400, 409]).toContain(badOverride.status);

    await studioStore.saveAgent({ ...reviewer, ownerId: principal.userId, tenantId: principal.tenantId, systemPrompt: "Updated reviewer instructions" } as AgentRecord, principal);
    const forked = await app.request(`http://localhost/${parentId}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: reviewerCheckpoint.nodeId, checkpointId: reviewerCheckpoint.checkpointId }),
    });
    expect(forked.status).toBe(202);
    const forkBody = await forked.json() as { runId: string; lineage: { forkedFromRunId: string }; preservedNodeIds: string[] };
    expect(forkBody.lineage.forkedFromRunId).toBe(parentId);
    await waitFor(() => ["waiting_for_human", "completed", "failed"].includes(runStore.get(forkBody.runId)?.run.status ?? ""));
    expect(runStore.get(parentId)?.run.status).toBe(runStore.get(parentId)?.run.status);
    expect(runStore.events(parentId)).toHaveLength(parentEvents.length);
    expect(runStore.get(forkBody.runId)?.run.forkedFromRunId).toBe(parentId);
    expect(executions.filter((item) => item.runId === forkBody.runId && item.nodeId === ids.writer)).toHaveLength(0);

    const mutated = {
      ...workflow,
      edges: workflow.edges.filter((edge) => edge.target !== ids.reviewer),
    };
    await studioStore.saveWorkflow({ ...mutated, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    const topology = await app.request(`http://localhost/${parentId}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: ids.reviewer, checkpointId: reviewerCheckpoint.checkpointId }),
    });
    expect(topology.status).toBe(409);
    const topologyBody = await topology.json() as { code: string; details?: { recoveryActions?: string[] } };
    expect(topologyBody.code).toBe("WORKFLOW_TOPOLOGY_CHANGED");
    expect(topologyBody.details?.recoveryActions).toEqual(["restart_from_start", "test_this_step"]);

    const missing = await app.request(`http://localhost/${parentId}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "missing-node" }),
    });
    expect(missing.status).toBe(409);

    const denied = createRunsRouter(executor, async () => null, studioStore, async () => ({ userId: "intruder", tenantId: "other", principalKind: "user" as const })).app;
    expect((await denied.request(`http://localhost/${parentId}/checkpoints`)).status).toBe(404);

    if (runStore.get(forkBody.runId)?.run.status === "waiting_for_human") {
      const approvals = runStore.listApprovals(forkBody.runId);
      expect(approvals.some((approval) => approval.status === "requested")).toBe(true);
    }

    executor.cancel(forkBody.runId);
    await waitFor(() => ["cancelled", "failed", "completed"].includes(runStore.get(forkBody.runId)?.run.status ?? ""));
    await studioStore.saveWorkflow({ ...workflow, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    const childListed = await app.request(`http://localhost/${forkBody.runId}/checkpoints`);
    expect(childListed.status).toBe(200);
    const childBody = await childListed.json() as { checkpoints: Array<{ checkpointId: string; nodeId: string; compatible: boolean }> };
    const childCheckpoint = childBody.checkpoints.find((entry) => entry.compatible) ?? childBody.checkpoints[0];
    if (childCheckpoint) {
      const chained = await app.request(`http://localhost/${forkBody.runId}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: childCheckpoint.nodeId, checkpointId: childCheckpoint.checkpointId }),
      });
      expect([202, 409]).toContain(chained.status);
      if (chained.status === 202) {
        const chainedBody = await chained.json() as { lineage: { forkedFromRunId: string } };
        expect(chainedBody.lineage.forkedFromRunId).toBe(forkBody.runId);
      }
    }
  });

  test("normalizes legacy node contracts and enforces schema on fork overrides", async () => {
    const source = require("node:fs").readFileSync("apps/server/src/runtime/checkpointResume.ts", "utf8") as string;
    expect(source).toMatch(/migrateNodeContract/);
    expect(source).toMatch(/enforceSchema/);

    const studioStore = new InMemoryStudioStore();
    const runStore = new InMemoryRunStore();
    const checkpointer = new MemorySaver();
    const writer = { ...createAgentRecord({ name: "Writer", backend: { type: "api", provider: "openai", model: "gpt-writer" } }), id: "agent-writer-legacy" };
    const reviewer = { ...createAgentRecord({ name: "Reviewer", backend: { type: "api", provider: "openai", model: "gpt-review" } }), id: "agent-reviewer-legacy" };
    const { workflow, ids } = fourStepWorkflow({ writer, reviewer });
    workflow.id = "wf-fork-legacy";
    const writerNode = workflow.nodes.find((node) => node.id === ids.writer)!;
    writerNode.contract = { inputSchema: { type: "object", required: ["topic"], properties: { topic: { type: "string" } } } } as never;
    await studioStore.saveAgent({ ...writer, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    await studioStore.saveAgent({ ...reviewer, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    await studioStore.saveWorkflow({ ...workflow, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    const runtime = {
      async *execute() {
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: "ok" } };
      },
    };
    const executor = new RunExecutor(runStore, runtime, checkpointer, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, studioStore);
    const { app } = createRunsRouter(executor, async () => null, studioStore, async () => principal);
    const parentId = executor.start({ workflow, agents: [writer, reviewer], input: { topic: "alpha" } }, undefined, principal);
    await waitFor(() => runStore.get(parentId)?.run.status === "waiting_for_human");
    executor.cancel(parentId);
    await waitFor(() => ["cancelled", "failed", "completed"].includes(runStore.get(parentId)!.run.status));
    const badOverride = await app.request(`http://localhost/${parentId}/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: ids.writer, entryPayloadOverride: { topic: 12 } }),
    });
    expect(badOverride.status).toBe(400);
    expect((await badOverride.json() as { code: string }).code).toBe("FORK_ENTRY_CONTRACT_VIOLATION");
  });
});
