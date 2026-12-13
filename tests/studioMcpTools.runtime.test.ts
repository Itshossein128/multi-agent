import { ApiAgentExecutor } from "../src/agents/runtime/apiAgentExecutor";
import { startCliMcpBridge } from "../src/agents/runtime/cliMcpBridge";
import { ApiError } from "../apps/server/src/api/shared/http";
import { createStudioRouter } from "../apps/server/src/api/studio";
import { TaskService } from "../apps/server/src/api/studio/taskService";
import { studioToolDescriptor, studioToolId } from "../src/tools/studioToolCatalog";
import { personA, personB, studioFixture } from "./fixtures/studioMcpTools";

const tool = (name: string) => studioToolDescriptor(studioToolId(name))!;
const boardNames = ["task_create", "task_get", "task_transition", "task_list", "task_assign", "task_bulk_create", "task_comment_add"] as const;

test("CLI MCP performs create, get, transition and get against the real Studio REST read model", async () => {
  const fixture = await studioFixture();
  const { agent, resolvedTools, context } = await fixture.begin("cli", boardNames);
  const bridge = await startCliMcpBridge({ runId: context.runId, nodeId: context.nodeId, agentId: agent.id, credentialPrincipal: context.credentialPrincipal,
    resolvedTools, toolRuntime: fixture.runtime });
  const request = async (path: string, body: object) => (await fetch(bridge.url + path, {
    method: "POST", headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  })).json() as Promise<any>;
  const call = async (name: string, args: object) => {
    const wire = await request("/tools/call", { name, arguments: args });
    expect(wire.isError).toBe(false);
    return JSON.parse(wire.content[0].text).data;
  };
  try {
    expect((await request("/tools/list", {})).tools.map((entry: any) => entry.name).sort()).toEqual([...boardNames].sort());
    const created = await call("task_create", { requestId: "cli-create", title: "Work on the board", projectId: "studio-project-a" });
    const read = await call("task_get", { taskId: created.taskId });
    const moved = await call("task_transition", { requestId: "cli-move", taskId: created.taskId, targetStatus: "ready", expectedRevision: read.task.revision });
    expect(moved).toMatchObject({ taskId: created.taskId, status: "ready" });
    expect((await call("task_get", { taskId: created.taskId })).task.status).toBe("ready");
    const app = createStudioRouter(fixture.store, () => personA);
    expect(await (await app.request("/tasks")).json()).toEqual([expect.objectContaining({ id: created.taskId, status: "ready", runId: null })]);
  } finally { await bridge.close(); }
});

test("in-process ReAct binding and result observation use the same persistent task contract", async () => {
  const fixture = await studioFixture();
  const { agent, resolvedTools, context } = await fixture.begin("react", boardNames);
  const observations: unknown[] = [];
  let rounds = 0;
  const model: { bindTools: jest.Mock; invoke: jest.Mock } = {
    bindTools: jest.fn(() => model),
    invoke: jest.fn(async (messages: any[]) => {
      const round = rounds++;
      if (round === 0) return {
        content: "", tool_calls: [{ id: "create", name: "task_create", args: { requestId: "react-1", title: "React", projectId: "studio-project-a" } }],
      };
      const result = JSON.parse(String(messages.at(-1).content));
      if (!result.ok) throw new Error("Studio tool round " + round + " failed: " + JSON.stringify(result));
      observations.push(result.data);
      const taskId = result.data.taskId ?? result.data.task.taskId;
      if (round === 2) return {
        content: "", tool_calls: [{ id: "move", name: "task_transition", args: {
          taskId, targetStatus: "ready", expectedRevision: result.data.task.revision, requestId: "react-move",
        } }],
      };
      if (round === 4) return { content: taskId };
      return { content: "", tool_calls: [{ id: "read-" + round, name: "task_get", args: { taskId } }] };
    }),
  };
  const executor = new ApiAgentExecutor(() => ({ getModel: () => model }));
  const events = [];
  for await (const event of executor.execute({ ...context, agent: { ...agent, maxToolSteps: 5 }, input: { prompt: "create" }, resolvedTools, toolRuntime: fixture.runtime })) events.push(event);
  const [persisted] = await fixture.tasks.list(personA);
  expect(persisted).toMatchObject({ title: "React", status: "ready", runId: null });
  expect(observations).toMatchObject([
    { taskId: persisted.id, status: "backlog" }, { task: { taskId: persisted.id, status: "backlog" } },
    { taskId: persisted.id, status: "ready" }, { task: { taskId: persisted.id, status: "ready" } },
  ]);
  expect(events.find((e) => e.type === "agent.completed")?.payload).toMatchObject({ content: persisted.id });
});

test("UI, CLI, and local creation persist equivalent tasks and one assignment event each", async () => {
  const fixture = await studioFixture();
  const assignee = (await fixture.begin("parity-assignee", [])).agent;
  const caller = await fixture.begin("parity-caller", ["task_create", "task_assign"]);
  const projectId = "studio-project-a";
  const studio = createStudioRouter(fixture.store, () => personA);
  const human = await studio.request("/tasks", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": "manual-create" },
    body: JSON.stringify({ title: "From UI", projectId, assignedAgent: assignee.id }),
  });
  expect(human.status).toBe(201);
  const uiId = (await human.json()).id;
  const bridge = await startCliMcpBridge({
    runId: caller.context.runId, nodeId: caller.context.nodeId, agentId: caller.agent.id,
    credentialPrincipal: caller.context.credentialPrincipal, toolRuntime: fixture.runtime, resolvedTools: caller.resolvedTools,
  });
  try {
    const cliArgs = { title: "From CLI", projectId, primaryAgentId: assignee.id, requestId: "cli-create" };
    const callCli = async () => {
      const response = await fetch(bridge.url + "/tools/call", {
        method: "POST",
        headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "task_create", arguments: cliArgs }),
      });
      const wire = await response.json() as { isError: boolean; content: { text: string }[] };
      expect(wire.isError).toBe(false);
      return JSON.parse(wire.content[0].text).data.taskId;
    };
    const cliId = await callCli();
    expect(await callCli()).toBe(cliId);
    const local = await fixture.runtime.execute(tool("task_create"), {
      ...cliArgs, title: "From local", requestId: "local-create",
    }, undefined, caller.context);
    expect(local).toMatchObject({ ok: true, data: { taskId: expect.any(String) } });
    const localId = (local.data as { taskId: string }).taskId;
    const ids = [uiId, cliId, localId];
    expect(new Set(ids).size).toBe(3);
    const listed = await fixture.tasks.list(personA);
    expect(listed).toHaveLength(3);
    for (const id of ids) {
      expect(listed.find((task) => task.id === id)).toMatchObject({ projectId, assignedAgent: assignee.id, status: "backlog", priority: "medium", runId: null });
    }
    const events = await fixture.store.listTriggerEvents({ tenantId: personA.tenantId });
    expect(events.filter((event) => event.eventType === "task_assignment").map((event) => event.targetId).sort()).toEqual(ids.sort());
  } finally { await bridge.close(); }
});

test("read-only and legacy callers respect live scope and cannot disclose other organizations", async () => {
  const fixture = await studioFixture();
  const { context, resolvedTools } = await fixture.begin("read", ["task_get"], { legacy: true });
  const same = await fixture.tasks.create({ title: "Visible", projectId: "studio-project-a" }, personA);
  const other = await fixture.tasks.create({ title: "Private", projectId: "studio-project-b" }, personB);
  expect((await fixture.runtime.discoverStudioTools(resolvedTools, context)).map((entry) => entry.name)).toEqual(expect.arrayContaining(["task_get", "studio_task_tool"]));
  expect(await fixture.runtime.execute(tool("task_transition"), { requestId: "guess", taskId: same.id, expectedRevision: same.revision, targetStatus: "ready" }, undefined, context))
    .toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
  expect(await fixture.runtime.execute(fixture.legacy, { action: "update_task_status", params: { taskId: same.id, newStatus: "ready" } }, undefined, context))
    .toMatchObject({ success: false, error: { code: "UNAUTHORIZED_ACTION" } });
  const denied = await fixture.runtime.execute(tool("task_get"), { taskId: other.id }, undefined, context);
  expect(denied).toEqual(await fixture.runtime.execute(tool("task_get"), { taskId: "missing" }, undefined, context));
  expect(await fixture.runtime.execute(tool("task_get"), { taskId: same.id, tenantId: personB.tenantId }, undefined, context))
    .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  await fixture.store.putStudioToolPolicy({ tenantId: personA.tenantId, agentId: context.agentId, version: 2, invocation: [], delegation: [], updatedAt: same.createdAt, updatedBy: personA.userId }, 1);
  expect(await fixture.runtime.execute(tool("task_get"), { taskId: same.id }, undefined, context)).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
});

test("saved callers create through their aliases, observe status and preserve comment side effects on replay", async () => {
  const fixture = await studioFixture();
  const author = await fixture.begin("legacy-lead", [], { legacy: true });
  const receiver = (await fixture.begin("mentioned-agent", [])).agent;
  const call = (action: string, params: Record<string, unknown>, requestId?: string) =>
    fixture.runtime.execute(fixture.legacy, { action, params, ...(requestId ? { requestId } : {}) }, undefined, author.context);
  const created = await call("bulk_create_tasks", { tasks: [{ id: "legacy-one", title: "First", projectId: "studio-project-a" },
    { title: "Second", projectId: "studio-project-a" }] }, "legacy-batch");
  expect(created).toMatchObject({ success: true, data: { count: 2 } });
  expect(await call("query_tasks", { projectId: "studio-project-a", limit: 1 })).toMatchObject({ success: true, data: { total: 2, nextOffset: 1 } });
  const observed = await call("get_task", { taskId: "legacy-one" });
  expect(observed).toMatchObject({ success: true, data: { task: { status: "backlog", title: "First" } } });
  const taskId = (observed.data as { task: { id: string } }).task.id;
  const moved = await call("update_task_status", { taskId: "legacy-one", newStatus: "ready" }, "legacy-move");
  expect(moved).toMatchObject({ success: true, data: { task: { id: taskId, status: "ready" } } });
  expect(await call("update_task_status", { taskId: "legacy-one", newStatus: "cancelled" }, "stale-legacy"))
    .toMatchObject({ success: false, error: { code: "BOARD_CONFLICT" } });
  expect(await call("assign_task", { taskId: "legacy-one", assignedAgent: receiver.id }, "legacy-assignment"))
    .toMatchObject({ success: true, data: { task: { id: taskId, assignedAgent: receiver.id } } });
  const comment = { taskId: "legacy-one", content: "@mentioned-agent @legacy-lead Please review", authorAgentId: receiver.id, authorRole: "system" };
  const first = await call("add_task_comment", comment, "legacy-comment");
  const replay = await call("add_task_comment", comment, "legacy-comment");
  expect(first).toMatchObject({ success: true, data: { comment: { authorId: author.agent.id, authorType: "agent" } } });
  expect(replay.data).toEqual(first.data);
  const events = await fixture.store.listTriggerEvents({ tenantId: personA.tenantId });
  expect(events.filter((event) => event.eventType === "task_assignment")).toHaveLength(1);
  expect(events.filter((event) => event.eventType === "task_mention")).toEqual([expect.objectContaining({ payload: expect.objectContaining({ targetAgentId: receiver.id }) })]);
});

test("reports INVALID_TRANSITION, DEPENDENCY_BLOCKED, unchanged-assignment zero events, and CLI foreign/legacy denials", async () => {
  const fixture = await studioFixture();
  const assignee = (await fixture.begin("target-assignee", [])).agent;
  const caller = await fixture.begin("board-rules", boardNames);
  const blocker = await fixture.tasks.create({ title: "Blocker", projectId: "studio-project-a" }, personA);

  const blockedCreate = await fixture.runtime.execute(tool("task_create"), {
    requestId: "blocked-create", title: "Blocked on create", projectId: "studio-project-a", status: "queued", dependencyTaskIds: [blocker.id],
  }, undefined, caller.context);
  expect(blockedCreate).toMatchObject({
    ok: false, error: { code: "DEPENDENCY_BLOCKED", details: { field: "dependencyTaskIds", blockerTaskIds: [blocker.id] } },
  });

  const dependent = await fixture.tasks.create({
    title: "Dependent", projectId: "studio-project-a", dependencies: [blocker.id], assignedAgents: [assignee.id],
  }, personA);
  const invalidMove = await fixture.runtime.execute(tool("task_transition"), {
    requestId: "invalid-jump", taskId: dependent.id, targetStatus: "completed", expectedRevision: dependent.revision,
  }, undefined, caller.context);
  expect(invalidMove).toMatchObject({
    ok: false,
    error: { code: "INVALID_TRANSITION", details: { currentStatus: "backlog", currentRevision: dependent.revision, allowedTransitions: expect.any(Array) } },
  });

  const readyMove = await fixture.runtime.execute(tool("task_transition"), {
    requestId: "to-ready", taskId: dependent.id, targetStatus: "ready", expectedRevision: dependent.revision,
  }, undefined, caller.context);
  expect(readyMove).toMatchObject({ ok: true, data: { status: "ready" } });
  const readyRev = (readyMove.data as { revision: string }).revision;

  const depBlockedMove = await fixture.runtime.execute(tool("task_transition"), {
    requestId: "to-running-blocked", taskId: dependent.id, targetStatus: "running", expectedRevision: readyRev,
  }, undefined, caller.context);
  expect(depBlockedMove).toMatchObject({
    ok: false,
    error: { code: "DEPENDENCY_BLOCKED", details: { currentStatus: "ready", currentRevision: readyRev, allowedTransitions: expect.any(Array) } },
  });

  const beforeEvents = (await fixture.store.listTriggerEvents({ tenantId: personA.tenantId })).filter((e) => e.eventType === "task_assignment").length;
  expect(await fixture.runtime.execute(tool("task_assign"), {
    requestId: "same-primary", taskId: dependent.id, primaryAgentId: assignee.id,
  }, undefined, caller.context)).toMatchObject({ ok: true, data: { primaryAgentId: assignee.id } });
  const afterEvents = (await fixture.store.listTriggerEvents({ tenantId: personA.tenantId })).filter((e) => e.eventType === "task_assignment").length;
  expect(afterEvents).toBe(beforeEvents);

  const foreignBridge = await startCliMcpBridge({
    runId: caller.context.runId, nodeId: caller.context.nodeId, agentId: caller.agent.id,
    credentialPrincipal: caller.context.credentialPrincipal, resolvedTools: caller.resolvedTools, toolRuntime: fixture.runtime,
  });
  try {
    const callRaw = async (name: string, args: object) => (await fetch(foreignBridge.url + "/tools/call", {
      method: "POST", headers: { authorization: `Bearer ${foreignBridge.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name, arguments: args }),
    })).json() as Promise<any>;

    const foreignProject = await callRaw("task_create", { requestId: "foreign-proj", title: "Nope", projectId: "studio-project-b" });
    expect(foreignProject.isError).toBe(true);
    expect(JSON.parse(foreignProject.content[0].text)).toMatchObject({ ok: false, error: { code: "RESOURCE_UNAVAILABLE" } });

    const unassignedLegacy = await callRaw("studio_task_tool", { action: "create_task", params: { title: "Denied", projectId: "studio-project-a" } });
    expect(unassignedLegacy.isError).toBe(true);
    expect(JSON.parse(unassignedLegacy.content[0].text)).toMatchObject({ success: false, action: "create_task", error: { code: "UNAUTHORIZED_ACTION" } });
  } finally {
    await foreignBridge.close();
  }
});

test("domain board rejections name the field and keep the failing batch index", async () => {
  const fixture = await studioFixture();
  const caller = await fixture.begin("field-caller", ["task_create", "task_bulk_create"]);
  const stamp = "2026-01-01T00:00:00.000Z";
  await fixture.runScope(personA.tenantId, async () => {
    await fixture.store.saveProject({
      id: "studio-project-spaced", tenantId: personA.tenantId, ownerId: personA.userId, name: "Spaced",
      nameSource: "manual", description: "", status: "active", settings: {}, createdAt: stamp, updatedAt: stamp,
    }, personA);
    await fixture.store.saveWorkspace({
      id: "studio-workspace-a", tenantId: personA.tenantId, ownerId: personA.userId, projectId: "studio-project-spaced",
      name: "Board", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {},
      effectiveSettings: {}, overriddenKeys: [], createdAt: stamp, updatedAt: stamp,
    }, personA);
  });
  expect(await fixture.runtime.execute(tool("task_create"), {
    requestId: "need-space", title: "Needs a workspace", projectId: "studio-project-spaced",
  }, undefined, caller.context)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", details: { field: "workspaceId" } } });

  const batch = await fixture.runtime.execute(tool("task_bulk_create"), {
    requestId: "batch-space",
    tasks: [
      { title: "Plain", projectId: "studio-project-a" },
      { title: "Needs a workspace", projectId: "studio-project-spaced" },
    ],
  }, undefined, caller.context);
  expect(batch).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", details: { field: "workspaceId", itemIndex: 1 } } });
  expect((await fixture.tasks.list(personA)).some((task) => task.title === "Plain")).toBe(false);

  const original = TaskService.prototype.createInTransaction;
  const spy = jest.spyOn(TaskService.prototype, "createInTransaction").mockImplementation(function(this: TaskService, ...args) {
    if (args[0].title === "Cycle") return Promise.reject(new ApiError(400, "Dependency would create a circular chain"));
    return original.apply(this, args);
  });
  try {
    expect(await fixture.runtime.execute(tool("task_create"), {
      requestId: "cycle-one", title: "Cycle", projectId: "studio-project-a",
    }, undefined, caller.context)).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", details: { field: "dependencyTaskIds" } } });
    expect(await fixture.runtime.execute(tool("task_bulk_create"), {
      requestId: "cycle-batch",
      tasks: [
        { title: "Plain", projectId: "studio-project-a" },
        { title: "Cycle", projectId: "studio-project-a" },
      ],
    }, undefined, caller.context)).toMatchObject({
      ok: false, error: { code: "INVALID_INPUT", details: { field: "dependencyTaskIds", itemIndex: 1 } },
    });
  } finally {
    spy.mockRestore();
  }
});

test("a legacy transition uses one same-step observation and conflicts when that observation is ambiguous or the step has ended", async () => {
  const fixture = await studioFixture();
  const caller = await fixture.begin("observer", ["task_get", "task_transition"], { legacy: true });
  const task = await fixture.tasks.create({ title: "Observed", projectId: "studio-project-a" }, personA);
  const call = (action: string, params: Record<string, unknown>, requestId?: string) =>
    fixture.runtime.execute(fixture.legacy, { action, params, ...(requestId ? { requestId } : {}) }, undefined, caller.context);

  await call("get_task", { taskId: task.id });
  await call("get_task", { taskId: task.id });
  const moved = await call("update_task_status", { taskId: task.id, newStatus: "ready" }, "obs-ready");
  expect(moved).toMatchObject({ success: true, data: { task: { status: "ready" } } });
  const readyRevision = (moved as { data: { task: { revision: string } } }).data.task.revision;

  await fixture.runtime.execute(tool("task_transition"), {
    requestId: "obs-cancel", taskId: task.id, targetStatus: "cancelled", expectedRevision: readyRevision,
  }, undefined, caller.context);
  await call("get_task", { taskId: task.id });
  expect(await call("update_task_status", { taskId: task.id, newStatus: "backlog" }, "obs-ambiguous")).toMatchObject({
    success: false,
    error: { code: "BOARD_CONFLICT", details: expect.objectContaining({ currentStatus: "cancelled", currentRevision: expect.any(String), allowedTransitions: expect.any(Array) }) },
  });

  fixture.runtime.releaseStudioStep(caller.context);
  await call("get_task", { taskId: task.id });
  expect(await call("update_task_status", { taskId: task.id, newStatus: "backlog" }, "obs-fresh")).toMatchObject({
    success: true, data: { task: { status: "backlog" } },
  });

  fixture.runtime.releaseStudioStep(caller.context);
  expect(await call("update_task_status", { taskId: task.id, newStatus: "ready" }, "obs-ended")).toMatchObject({
    success: false,
    error: { code: "BOARD_CONFLICT", details: expect.objectContaining({ currentRevision: expect.any(String), allowedTransitions: expect.any(Array) }) },
  });
});
