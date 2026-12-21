import { createEdge, createEmptyDefinition, createNode } from "@multi-agent/types";
import { compileWorkflow } from "../apps/server/src/compiler/workflowCompiler";
import { invokeLeadOrchestratorBoardAction } from "../src/tools/leadOrchestratorBoardBridge";
import { ToolRuntime } from "../src/tools/toolRuntime";
import { fixtureStamp, personA, studioFixture } from "./fixtures/studioMcpTools";

describe("Lead Orchestrator's saved Studio board tool", () => {
  test("queries, claims, assigns, and comments through the authorized runtime", async () => {
    const fixture = await studioFixture();
    const lead = await fixture.begin("coordinator", [], { legacy: true });
    const reviewer = await fixture.begin("reviewer", []);
    const task = await fixture.tasks.create({ title: "Board sync", projectId: "studio-project-a", status: "ready" }, personA);
    const call = (action: Parameters<typeof invokeLeadOrchestratorBoardAction>[0]["action"], params: Record<string, unknown>) =>
      invokeLeadOrchestratorBoardAction({
        tool: fixture.legacy, action, params, tenantId: personA.tenantId, agent: lead.agent, runId: lead.context.runId,
      }, { runtime: fixture.runtime, context: lead.context });

    expect(await call("query_tasks", { status: "ready" })).toMatchObject({ success: true, data: { tasks: [{ id: task.id }] } });
    expect(await call("assign_task", { taskId: task.id, assignedAgent: reviewer.agent.id })).toMatchObject({ success: true });
    fixture.runtime.releaseStudioStep(lead.context);
    expect(await call("get_task", { taskId: task.id })).toMatchObject({ success: true });
    expect(await call("update_task_status", { taskId: task.id, newStatus: "in_progress" })).toMatchObject({ success: true });
    expect(await call("add_task_comment", {
      taskId: task.id, content: "Review kicked off", authorRole: "agent", authorAgentId: reviewer.agent.id,
    })).toMatchObject({ success: true, data: { comment: { authorId: lead.agent.id } } });
    fixture.runtime.releaseStudioStep(lead.context);
    expect(await call("get_task", { taskId: task.id })).toMatchObject({ success: true });
    expect(await call("update_task_status", { taskId: task.id, newStatus: "in_review" })).toMatchObject({ success: true });
    expect(await fixture.tasks.get(task.id, personA)).toMatchObject({ status: "waiting_for_human", assignedAgent: reviewer.agent.id, runId: null });
    expect((await fixture.store.listTriggerEvents({ tenantId: personA.tenantId })).filter((event) => event.eventType === "task_assignment")).toHaveLength(1);
  });

  test("a runtime without the protected adapter cannot dispatch the saved tool", async () => {
    const fixture = await studioFixture();
    const lead = await fixture.begin("coordinator", [], { legacy: true });
    const factory = { create: jest.fn() };
    const runtime = new ToolRuntime(30_000, true, factory);
    expect(await runtime.discoverStudioTools([fixture.legacy], lead.context)).toHaveLength(0);
    expect(await runtime.execute(fixture.legacy, { action: "query_tasks" }, undefined, lead.context))
      .toMatchObject({ success: false, error: { code: "UNAUTHORIZED_ACTION" } });
    expect(factory.create).not.toHaveBeenCalled();
  });

  test("a workflow tool node requires the pinned authorized actor from the actual run", async () => {
    const fixture = await studioFixture();
    const lead = await fixture.begin("coordinator", [], { legacy: true });
    const task = await fixture.tasks.create({ title: "Board sync", projectId: "studio-project-a" }, personA);
    const input = createNode("input", { x: 0, y: 0 });
    const board = createNode("tool", { x: 120, y: 0 }, { toolId: fixture.legacy.id, agentId: lead.agent.id });
    const output = createNode("output", { x: 240, y: 0 });
    const workflow = {
      ...createEmptyDefinition(), id: "wf-lead-board-tool", name: "Lead Board Tool Path",
      nodes: [input, board, output],
      edges: [createEdge({ source: input.id, target: board.id }), createEdge({ source: board.id, target: output.id })],
    };
    const runId = "lead-board-tool-node";
    fixture.runs.create({
      id: runId, workflowId: workflow.id, status: "running", startedAt: fixtureStamp, input: {}, metadata: {},
      ownerId: personA.userId, tenantId: personA.tenantId, initiatorKind: "user",
    }, undefined, { workflow, agents: [lead.agent], tools: [fixture.legacy] }, personA);
    const compile = (id: string) => compileWorkflow(workflow, [lead.agent], {
      runId: id, tools: [fixture.legacy], toolRuntime: fixture.runtime, credentialPrincipal: lead.context.credentialPrincipal,
    });
    const run = async (id: string) => {
      const result = await compile(id).graph.invoke({ input: { action: "get_task", params: { taskId: task.id } } });
      return result.output ?? result.lastValue;
    };
    expect(await run(runId)).toMatchObject({ success: true, data: { task: { id: task.id } } });
    expect(await run("absent-run")).toMatchObject({ success: false, error: { code: "UNAUTHORIZED_ACTION" } });
  });
});
