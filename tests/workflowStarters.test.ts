import { nowIso } from "@multi-agent/types";
import { RunStore } from "../apps/server/src/runtime/runStore";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { validateWorkflow } from "../apps/server/src/compiler/validation";
import { createTestStudioService } from "./fixtures/studioService";
import { starterWorkflow } from "../apps/web/src/lib/workflow/starters";

const principal = { userId: "test-user", tenantId: "test-tenant" };

async function waitForStatus(store: RunStore, id: string, status: string) {
  for (let i = 0; i < 300; i++) {
    const run = store.get(id)?.run;
    if (run?.status === status) return run;
    if (run?.status === "failed") throw new Error(JSON.stringify(run.result));
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Expected ${status}, received ${store.get(id)?.run.status}`);
}

test.each(["intake", "remember", "approval", "assistant", "editorial"] as const)("%s is saved once and accepted by the compiler", async id => {
  const { service } = createTestStudioService();
  const agent = await service.createAgent({ name: "Writer", model: "gpt-4o" });
  const created = await service.createWorkflow("Starter", "linear-pipeline", { id, agents: [agent.id, agent.id] });
  const loaded = await service.getWorkflow(created.id);
  expect(loaded?.nodes.length).toBeGreaterThan(1);
  expect(loaded?.edges.length).toBe(loaded!.nodes.length - 1);
  expect(validateWorkflow(loaded!, [agent]).filter(issue => issue.level === "error")).toEqual([]);
  expect(await service.listWorkflows()).toHaveLength(1);
});

test("incomplete role bindings create no partial workflow", async () => {
  const { service } = createTestStudioService();
  await expect(service.createWorkflow("Draft", "linear-pipeline", { id: "editorial", agents: ["writer"] })).rejects.toThrow("each role");
  expect(await service.listWorkflows()).toHaveLength(0);
});

test("writer hands off to reviewer and approval resumes without calling either twice", async () => {
  const { service } = createTestStudioService();
  const agents = await Promise.all(["Writer", "Reviewer"].map(name => service.createAgent({ name, model: "gpt-4o" })));
  const workflow = starterWorkflow("Review", { id: "editorial", agents: agents.map(agent => agent.id) });
  const store = new RunStore();
  const calls: string[] = [];
  let reviewerContext = "";
  const executor = new RunExecutor(store, {
    async *execute(input) {
      calls.push(input.agent.name);
      if (calls.length === 2) reviewerContext = JSON.stringify(input.context);
      yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: input.agent.id, runId: input.runId,
        nodeId: input.nodeId, payload: { content: calls.length === 1 ? "DRAFT_123" : "REVIEW_456" } };
    },
  });
  const run = executor.start({ workflow, agents, input: { request: "Write a memo" } }, undefined, principal);
  await waitForStatus(store, run, "waiting_for_human");
  const [approval] = store.listApprovals(run);
  executor.resolveApproval(run, approval.id, { decision: "approved" });
  await waitForStatus(store, run, "completed");
  expect(reviewerContext).toContain("DRAFT_123");
  expect(calls).toEqual(["Writer", "Reviewer"]);
});

test.each(["approved", "rejected", "cancelled"] as const)("manual request — %s", async decision => {
  const store = new RunStore();
  const executor = new RunExecutor(store, { async *execute() { throw new Error("No model needed"); } });
  const workflow = starterWorkflow("Request", { id: "approval", agents: [] });
  const input = { request: "درخواست خرید", urgent: false };
  const id = executor.start({ workflow, agents: [], input }, undefined, principal);
  await waitForStatus(store, id, "waiting_for_human");
  const [approval] = store.listApprovals(id);
  expect(approval.context).toMatchObject({ kind: "input_review", preview: input });
  if (decision === "cancelled") {
    executor.cancel(id);
    await waitForStatus(store, id, "cancelled");
    expect(store.listApprovals(id)[0].status).toBe("cancelled");
  } else {
    executor.resolveApproval(id, approval.id, { decision });
    const run = await waitForStatus(store, id, "completed");
    expect(run.output).toMatchObject({ decision });
    if (decision === "approved") expect(run.output).toMatchObject({ reviewedInput: input });
    else expect(run.output).not.toHaveProperty("reviewedInput");
  }
});

test("each organization remembers its own active workflow", async () => {
  const { setCurrentOrgSlug } = await import("../apps/web/src/lib/orgRoute");
  const { service, storage } = createTestStudioService();
  try {
    setCurrentOrgSlug("alpha");
    const a = await service.createWorkflow("A");
    setCurrentOrgSlug("beta");
    const b = await service.createWorkflow("B");
    setCurrentOrgSlug("alpha");
    expect((await service.getWorkflow())?.id).toBe(a.id);
    expect(storage.getItem("agent-studio.active-workflow.v1:beta")).toBe(b.id);
  } finally { setCurrentOrgSlug(null); }
});
