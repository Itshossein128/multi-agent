import { ApiAgentExecutor } from "../src/agents/runtime/apiAgentExecutor";
import { startCliMcpBridge } from "../src/agents/runtime/cliMcpBridge";
import { createStudioRouter } from "../apps/server/src/api/studio";
import { studioToolDescriptor, studioToolId } from "../src/tools/studioToolCatalog";
import { fixtureStamp, personA, personB, studioFixture } from "./fixtures/studioMcpTools";

const tool = studioToolDescriptor(studioToolId("agent_create"))!;
const input = { requestId: "register-reviewer", name: "Reviewer", toolGrants: [{ toolName: "fixture_lookup", accessLevel: "read" }] };

test("agent creation is independent of board tools and needs an explicit delegable grant", async () => {
  const fixture = await studioFixture({ operations: ["agent_create"] });
  const denied = await fixture.begin("with-board-only", ["task_get"]);
  const cannotDelegate = await fixture.begin("cannot-delegate", ["agent_create"], { useLookup: true });
  const approved = await fixture.begin("creator", ["agent_create"], { delegates: true });
  const invoke = (actor: { context: typeof approved.context }, args: Record<string, unknown>) => fixture.runtime.execute(tool, args, undefined, actor.context);
  expect(await invoke(denied, input)).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  expect(await fixture.runtime.execute(fixture.lookup, { query: "permitted" }, undefined, cannotDelegate.context)).toMatchObject({ query: "permitted" });
  expect(await invoke(cannotDelegate, input)).toMatchObject({ ok: false, error: { code: "GRANT_NOT_DELEGABLE" } });
  expect(await invoke(approved, { ...input, toolGrants: [...input.toolGrants, { toolName: "agent_create", accessLevel: "write" }] }))
    .toMatchObject({ ok: false, error: { code: "GRANT_NOT_DELEGABLE" } });
  expect((await fixture.store.listAgents(personA)).map((row) => row.name)).not.toContain("Reviewer");

  const runCount = fixture.runs.list().length;
  const result = await invoke(approved, input);
  expect(result).toMatchObject({ ok: true, data: { name: "Reviewer", toolGrants: input.toolGrants } });
  const agentId = (result.data as { agentId: string }).agentId;
  expect(await fixture.store.getAgent(agentId, personB)).toBeNull();
  const app = createStudioRouter(fixture.store, () => personA);
  expect(await (await app.request("/agents")).json()).toContainEqual(expect.objectContaining({ id: agentId, tools: [fixture.lookup.id] }));
  expect(fixture.runs.list()).toHaveLength(runCount);
  expect(await fixture.tasks.list(personA)).toHaveLength(0);
  const task = await fixture.tasks.create({ title: "Assigned after creation", projectId: "studio-project-a" }, personA);
  const assigned = await app.request(`/tasks/${task.id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ assignedAgents: [agentId] }),
  });
  expect(await assigned.json()).toMatchObject({ id: task.id, assignedAgent: agentId });

  expect(await fixture.runtime.execute(tool, input, undefined, approved.newRun("retry-agent-other-run"))).toEqual(result);
  expect(await invoke(approved, { ...input, name: "Different inputs" })).toMatchObject({ ok: false, error: { code: "REQUEST_CONFLICT" } });
  const independent = await invoke(approved, { ...input, requestId: "second-intent" });
  expect((independent.data as { agentId: string }).agentId).not.toEqual(agentId);

  const policy = await fixture.store.getStudioToolPolicy(personA.tenantId, approved.agent.id);
  await fixture.store.putStudioToolPolicy({ ...policy!, version: 2, delegation: [], updatedAt: fixtureStamp }, 1);
  expect(await invoke(approved, input)).toMatchObject({ ok: false, error: { code: "GRANT_NOT_DELEGABLE" } });
  expect((await fixture.store.listAgents(personA)).filter((row) => row.name === "Reviewer")).toHaveLength(2);
  expect(await invoke(approved, { requestId: "without-grants", name: "Draft" })).toMatchObject({ ok: true, data: { toolGrants: [] } });
});

test("agent creation rejects overbroad delegation scope and works via CLI bridge, ReAct, and REST parity", async () => {
  const fixture = await studioFixture({ operations: ["agent_create", "task_get"] });
  const scoped = await fixture.begin("scoped-creator", ["agent_create"]);
  const current = await fixture.store.getStudioToolPolicy(personA.tenantId, scoped.agent.id);
  await fixture.store.putStudioToolPolicy({
    ...current!,
    version: 2,
    delegation: [{ toolId: studioToolId("task_get"), accessLevel: "read", resourceScope: { kind: "project", projectId: "studio-project-a" } }],
    updatedAt: fixtureStamp,
  }, 1);

  expect(await fixture.runtime.execute(tool, {
    requestId: "overbroad", name: "Too Broad", toolGrants: [{ toolName: "task_get", accessLevel: "read" }],
  }, undefined, scoped.context)).toMatchObject({ ok: false, error: { code: "GRANT_NOT_DELEGABLE", details: { grantIndex: 0 } } });

  const bridge = await startCliMcpBridge({
    runId: scoped.context.runId, nodeId: scoped.context.nodeId, agentId: scoped.agent.id,
    credentialPrincipal: scoped.context.credentialPrincipal, resolvedTools: scoped.resolvedTools, toolRuntime: fixture.runtime,
  });
  let cliAgentId = "";
  try {
    const wire = await (await fetch(bridge.url + "/tools/call", {
      method: "POST",
      headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        name: "agent_create",
        arguments: {
          requestId: "cli-agent-1",
          name: "CLI Child",
          toolGrants: [{ toolName: "task_get", accessLevel: "read", resourceScope: { kind: "project", projectId: "studio-project-a" } }],
        },
      }),
    })).json() as any;
    expect(wire.isError).toBe(false);
    cliAgentId = JSON.parse(wire.content[0].text).data.agentId;
  } finally {
    await bridge.close();
  }

  let round = 0;
  const model: { bindTools: jest.Mock; invoke: jest.Mock } = {
    bindTools: jest.fn(() => model),
    invoke: jest.fn(async (messages: any[]) => {
      if (round++ === 0) {
        return { content: "", tool_calls: [{ id: "c1", name: "agent_create", args: { requestId: "react-agent-1", name: "ReAct Child" } }] };
      }
      return { content: JSON.parse(String(messages.at(-1).content)).data.agentId };
    }),
  };
  const executor = new ApiAgentExecutor(() => ({ getModel: () => model }));
  let reactAgentId = "";
  for await (const event of executor.execute({
    ...scoped.context, agent: { ...scoped.agent, maxToolSteps: 3 }, input: { prompt: "create" }, resolvedTools: scoped.resolvedTools, toolRuntime: fixture.runtime,
  })) {
    if (event.type === "agent.completed") reactAgentId = String((event.payload as { content?: string }).content ?? "");
  }

  const app = createStudioRouter(fixture.store, () => personA);
  const restRes = await app.request("/agents", {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": "rest-parity-agent" },
    body: JSON.stringify({ name: "REST Child" }),
  });
  expect(restRes.status).toBe(201);
  const restAgent = await restRes.json();
  const [cliAgent, reactAgent] = await Promise.all([
    fixture.store.getAgent(cliAgentId, personA),
    fixture.store.getAgent(reactAgentId, personA),
  ]);
  expect(cliAgent).toMatchObject({ tenantId: personA.tenantId, ownerId: personA.userId, isSystem: false, enabled: true });
  expect(reactAgent).toMatchObject({ tenantId: personA.tenantId, ownerId: personA.userId, isSystem: false, enabled: true });
  expect(restAgent).toMatchObject({ tenantId: personA.tenantId, ownerId: personA.userId, isSystem: false, enabled: true });
});
