import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { runStudioMigrations } from "../src/studio/infrastructure/migrate";
import { PostgresStudioStore } from "../src/studio/infrastructure/postgres-studio-store";
import { createPgOrganizationScopeRunner } from "../src/studio/infrastructure/organizationJobScope";
import { createStudioToolComposition } from "../apps/server/src/studio/studioToolComposition";
import { TaskService } from "../apps/server/src/api/studio/taskService";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { studioRunActor } from "../apps/server/src/runtime/studioToolRunContext";
import { ToolRuntime } from "../src/tools/toolRuntime";
import { studioToolDescriptor, studioToolId } from "../src/tools/studioToolCatalog";
import { dropCliReplyAfterCommit, fixtureStamp, personA, personB, studioFixture } from "./fixtures/studioMcpTools";

const create = studioToolDescriptor(studioToolId("task_create"))!;
const transition = studioToolDescriptor(studioToolId("task_transition"))!;
const bulk = studioToolDescriptor(studioToolId("task_bulk_create"))!;
const args = { requestId: "stable-key", title: "From agent", projectId: "studio-project-a" };

test("duplicate intents serialize in the test store and roll back all invalid bulk items", async () => {
  const fixture = await studioFixture();
  const { context } = await fixture.begin("concurrent", ["task_create", "task_bulk_create", "task_transition"]);
  const result = await fixture.runtime.execute(create, args, undefined, context);
  expect(result).toMatchObject({ ok: true, data: { status: "backlog" } });
  expect(await fixture.runtime.execute(create, args, undefined, context)).toEqual(result);
  expect(await fixture.runtime.execute(bulk, { requestId: "mixed", tasks: [
    { title: "Would be first", projectId: "studio-project-a" }, { title: "Foreign", projectId: "studio-project-b" },
  ] }, undefined, context)).toMatchObject({ ok: false, error: { code: "RESOURCE_UNAVAILABLE", details: { itemIndex: 1 } } });
  expect(await fixture.tasks.list(personA)).toHaveLength(1);
  const data = result.data as { taskId: string; revision: string };
  const makeMove = (targetStatus: string, requestId: string) => ({ requestId, targetStatus, taskId: data.taskId, expectedRevision: data.revision });
  const ready = await fixture.runtime.execute(transition, makeMove("ready", "ready"), undefined, context);
  expect(ready).toMatchObject({ ok: true });
  expect(await fixture.runtime.execute(transition, makeMove("cancelled", "other-move"), undefined, context))
    .toMatchObject({ ok: false, error: { code: "BOARD_CONFLICT", details: { currentStatus: "ready", allowedTransitions: expect.any(Array) } } });
  const audit = await fixture.store.listOrganizationAudit(personA.tenantId);
  expect(audit.filter((entry) => entry.action === "studio.tool.mutation").map((entry) => entry.details?.outcome))
    .toEqual(["committed", "replayed", "denied", "committed", "conflicted"]);
});

const databaseUrl = process.env.MEMORY_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("Studio MCP PostgreSQL durability", () => {
  let admin: Pool;
  let pool: Pool;
  let schema: string;
  beforeEach(async () => {
    schema = `studio_mcp_${randomUUID().replace(/-/g, "")}`;
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema},public`, max: 6 });
    await runStudioMigrations(pool);
    for (const person of [personA, personB]) {
      await pool.query("INSERT INTO studio_users (id, email, password_hash, display_name, created_at, updated_at) VALUES ($1, $2, $3, $1, $4, $4)",
        [person.userId, `${person.userId}@fixture.invalid`, "fixture-only", fixtureStamp]);
    }
  });
  afterEach(async () => {
    await pool?.end();
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  });

  it("replays after rebuilding the runtime and serializes conflicting moves across connections", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope });
    const caller = await fixture.begin("pg-caller", ["task_create", "task_transition"]);
    const created = await fixture.runtime.execute(create, args, undefined, caller.context);
    expect(created).toMatchObject({ ok: true });
    const freshStore = new PostgresStudioStore(pool);
    const adapter = createStudioToolComposition({ store: freshStore, resolveActor: studioRunActor(freshStore, fixture.runs, async () => {}),
      tasks: () => new TaskService(freshStore), durable: true, scope });
    const runtime = new ToolRuntime(5000, false, undefined, undefined, undefined, undefined, adapter);
    expect(await runtime.execute(create, args, undefined, caller.newRun("pg-replay"))).toEqual(created);
    const data = created.data as { taskId: string; revision: string };
    const outcomes = await Promise.all(["ready", "cancelled"].map((targetStatus) => runtime.execute(transition, {
      requestId: `move-${targetStatus}`, taskId: data.taskId, expectedRevision: data.revision, targetStatus,
    }, undefined, caller.context)));
    expect(outcomes.filter((result) => result.ok)).toHaveLength(1);
    expect(outcomes.find((result) => !result.ok)).toMatchObject({ error: { code: "BOARD_CONFLICT" } });
    expect(await fixture.runScope(personA.tenantId, () => store.listTasks(personA))).toHaveLength(1);
  });
  it("fences an agent move against a UI writer even after a task returns to its original status", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope });
    const caller = await fixture.begin("pg-ui-race", ["task_transition"]);
    const created = await fixture.runScope(personA.tenantId, () => fixture.tasks.create({
      title: "Back again", projectId: args.projectId,
    }, personA));
    const uiMove = (target: "ready" | "backlog", revision: string) => fixture.runScope(personA.tenantId, () =>
      fixture.tasks.patch(created.id, { status: target }, personA, { expectedRevision: revision, requireRevision: true }));
    const agentMove = (requestId: string, targetStatus: string, expectedRevision: string) =>
      fixture.runtime.execute(transition, { requestId, taskId: created.id, targetStatus, expectedRevision }, undefined, caller.context);
    const [ui, agent] = await Promise.allSettled([uiMove("ready", created.revision!), agentMove("agent-ready", "ready", created.revision!)]);
    expect(agent.status).toBe("fulfilled");
    if (agent.status !== "fulfilled") throw agent.reason;
    expect(Number(ui.status === "fulfilled") + Number(agent.value.ok)).toBe(1);
    if (ui.status === "rejected") expect(ui.reason).toMatchObject({ message: expect.stringContaining("task changed") });
    if (!agent.value.ok) {
      expect(agent.value).toMatchObject({ error: { code: "BOARD_CONFLICT", details: { currentStatus: "ready" } } });
    }
    const ready = await fixture.runScope(personA.tenantId, () => fixture.tasks.get(created.id, personA));
    const returned = await uiMove("backlog", ready.revision!);
    expect(returned.revision).not.toBe(created.revision);
    expect(await agentMove("stale-after-return", "cancelled", created.revision!))
      .toMatchObject({ ok: false, error: { code: "BOARD_CONFLICT", details: { currentStatus: "backlog", currentRevision: returned.revision } } });
  });

  it("reconciles from the latest persisted row when a board edit commits during run reconciliation", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope });
    const run = await fixture.begin("pg-run-reconcile", []);
    const created = await fixture.runScope(personA.tenantId, async () => {
      const task = await fixture.tasks.create({ title: "Before edit", projectId: args.projectId }, personA);
      return store.saveTask({ ...task, runId: run.context.runId, status: "running" }, personA, { expectedRevision: task.revision });
    });
    fixture.runs.update(run.context.runId!, { status: "completed", completedAt: fixtureStamp });
    const reconcileStore = new PostgresStudioStore(pool);
    const taskService = new TaskService(reconcileStore, new RunExecutor(fixture.runs));
    const saveTask = reconcileStore.saveTask.bind(reconcileStore);
    const reconcileSave = jest.spyOn(reconcileStore, "saveTask").mockImplementationOnce(async (...params) => {
      await fixture.runScope(personA.tenantId, () => fixture.tasks.patch(created.id, {
        title: "Edited while reconciling",
      }, personA, { expectedRevision: created.revision }));
      return saveTask(...params);
    });
    const reconciled = await fixture.runScope(personA.tenantId, () => taskService.get(created.id, personA));
    expect(reconcileSave).toHaveBeenCalledTimes(2);
    expect(reconciled).toMatchObject({ title: "Edited while reconciling", status: "completed", runId: run.context.runId });
    expect(reconciled.revision).not.toBe(created.revision);
  });

  it("rolls back a failed assignment event and records an after-commit replay once", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope });
    const assignee = (await fixture.begin("pg-assignee", [])).agent;
    const caller = await fixture.begin("pg-assigning-caller", ["task_create", "task_assign"]);
    const request = { ...args, primaryAgentId: assignee.id };
    await pool.query(`CREATE FUNCTION fail_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture-internal-secret'; END $$`);
    await pool.query(`CREATE TRIGGER reject_assignment BEFORE INSERT ON studio_trigger_events
      FOR EACH ROW EXECUTE FUNCTION fail_assignment()`);
    const failed = await fixture.runtime.execute(create, request, undefined, caller.context);
    expect(failed).toMatchObject({ ok: false, error: { code: "TEMPORARILY_UNAVAILABLE" } });
    expect(JSON.stringify(failed)).not.toContain("fixture-internal-secret");
    expect(await fixture.runScope(personA.tenantId, () => store.listTasks(personA))).toHaveLength(0);
    await pool.query("DROP TRIGGER reject_assignment ON studio_trigger_events");
    await dropCliReplyAfterCommit(fixture.runtime, caller, "task_create", request);
    const result = await fixture.runtime.execute(create, request, undefined, caller.newRun("pg-assignment-redelivery"));
    expect(result).toMatchObject({ ok: true });
    expect(await fixture.runtime.execute(create, request, undefined, caller.context)).toEqual(result);
    const events = await fixture.runScope(personA.tenantId, () => store.listTriggerEvents({ tenantId: personA.tenantId }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventType: "task_assignment", targetId: (result.data as { taskId: string }).taskId });
    const independent = await fixture.runtime.execute(create, { ...request, requestId: "new-assigned-task" }, undefined, caller.context);
    expect(independent).toMatchObject({ ok: true });
    expect(await fixture.runScope(personA.tenantId, () => store.listTriggerEvents({ tenantId: personA.tenantId }))).toHaveLength(2);
  });

  it("keeps bulk records and comment effects atomic across retries", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope });
    const assignee = (await fixture.begin("pg-comment-assignee", [])).agent;
    const caller = await fixture.begin("pg-bulk-comment", ["task_bulk_create", "task_assign", "task_comment_add"]);
    const good = { title: "First", projectId: args.projectId, primaryAgentId: assignee.id };
    const rejected = await fixture.runtime.execute(bulk, { requestId: "mixed", tasks: [
      good, { title: "Foreign", projectId: "studio-project-b" },
    ] }, undefined, caller.context);
    expect(rejected).toMatchObject({ ok: false, error: { code: "RESOURCE_UNAVAILABLE", details: { itemIndex: 1 } } });
    expect(await fixture.runScope(personA.tenantId, () => store.listTasks(personA))).toHaveLength(0);
    expect(await fixture.runScope(personA.tenantId, () => store.listTriggerEvents({ tenantId: personA.tenantId }))).toHaveLength(0);
    const request = { requestId: "batch", tasks: [good, { title: "Second", projectId: args.projectId }] };
    const batch = await fixture.runtime.execute(bulk, request, undefined, caller.context);
    expect(batch).toMatchObject({ ok: true, data: { createdCount: 2 } });
    expect(await fixture.runtime.execute(bulk, { ...request, tasks: [good] }, undefined, caller.context))
      .toMatchObject({ ok: false, error: { code: "REQUEST_CONFLICT" } });
    const { taskId } = (batch.data as { tasks: { taskId: string }[] }).tasks[0];
    const comment = studioToolDescriptor(studioToolId("task_comment_add"))!;
    const commentArgs = { requestId: "comment", taskId, content: "One comment" };
    const noted = await fixture.runtime.execute(comment, commentArgs, undefined, caller.context);
    expect(noted).toMatchObject({ ok: true, data: { taskId, commentId: expect.any(String) } });
    const replay = await fixture.runtime.execute(comment, commentArgs, undefined, caller.newRun("pg-comment-redelivery"));
    expect(replay).toEqual(noted);
    const entries = await fixture.runScope(personA.tenantId, () => store.listTriggerEvents({ tenantId: personA.tenantId }));
    expect(entries).toHaveLength(2);
    expect(entries.filter((event) => event.eventType === "task_assignment")).toHaveLength(1);
    expect(await fixture.runScope(personA.tenantId, () => store.listComments(taskId, personA))).toHaveLength(1);
  });

  it("returns the same independently persisted agent after a new run and blocks revoked replays", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope, operations: ["agent_create"] });
    const caller = await fixture.begin("pg-creator", ["agent_create"], { delegates: true });
    const agentTool = studioToolDescriptor(studioToolId("agent_create"))!;
    const request = { requestId: "persist-agent", name: "PG reviewer", toolGrants: [{ toolName: "fixture_lookup", accessLevel: "read" }] };
    await dropCliReplyAfterCommit(fixture.runtime, caller, "agent_create", request);
    const [persisted] = (await fixture.runScope(personA.tenantId, () => store.listAgents(personA)))
      .filter((agent) => agent.name === "PG reviewer");
    expect(persisted).toBeDefined();
    const freshStore = new PostgresStudioStore(pool);
    const adapter = createStudioToolComposition({ store: freshStore, resolveActor: studioRunActor(freshStore, fixture.runs, async () => {}),
      tasks: () => new TaskService(freshStore), durable: true, scope, operations: ["agent_create"] });
    const runtime = new ToolRuntime(5000, false, undefined, undefined, undefined, undefined, adapter);
    const replay = await runtime.execute(agentTool, request, undefined, caller.newRun("agent-create-redelivery"));
    expect(replay).toMatchObject({ ok: true, data: { agentId: persisted.id,
      toolGrants: [{ ...request.toolGrants[0], resourceScope: { kind: "organization" } }],
    } });
    const revoke = await fixture.runScope(personA.tenantId, () => store.getStudioToolPolicy(personA.tenantId, caller.agent.id));
    await fixture.runScope(personA.tenantId, () => store.putStudioToolPolicy({ ...revoke!, version: 2, delegation: [] }, 1));
    expect(await runtime.execute(agentTool, request, undefined, caller.context)).toMatchObject({ ok: false, error: { code: "GRANT_NOT_DELEGABLE" } });
    expect((await fixture.runScope(personA.tenantId, () => store.listAgents(personA))).filter((agent) => agent.name === "PG reviewer")).toHaveLength(1);
  });

  it("applies tenant row policies to policies, receipts, and aliases for application and worker roles", async () => {
    const store = new PostgresStudioStore(pool);
    const scope = createPgOrganizationScopeRunner(pool, { independent: true });
    const fixture = await studioFixture({ store, scope });
    const caller = await fixture.begin("pg-legacy", [], { legacy: true });
    await fixture.begin("pg-policy-owner", ["task_get"]);
    const write = await fixture.runtime.execute(fixture.legacy, { action: "create_task", requestId: "scoped-legacy",
      params: { id: "board-alias", title: "Scoped task", projectId: "studio-project-a" } }, undefined, caller.context);
    expect(write).toMatchObject({ success: true });
    const client = await pool.connect();
    try {
      await client.query(`GRANT USAGE ON SCHEMA "${schema}" TO studio_app, studio_worker`);
      for (const role of ["studio_app", "studio_worker"] as const) {
        await client.query("BEGIN");
        await client.query(`SET LOCAL ROLE ${role}`);
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [personB.tenantId]);
        expect((await client.query("SELECT agent_id FROM studio_tool_policies")).rowCount).toBe(0);
        expect((await client.query("SELECT request_id FROM studio_tool_receipts")).rowCount).toBe(0);
        expect((await client.query("SELECT alias FROM studio_task_tool_aliases")).rowCount).toBe(0);
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [personA.tenantId]);
        expect((await client.query("SELECT agent_id FROM studio_tool_policies")).rowCount).toBeGreaterThanOrEqual(1);
        expect((await client.query("SELECT request_id FROM studio_tool_receipts")).rows).toEqual([{ request_id: "scoped-legacy" }]);
        expect((await client.query("SELECT alias FROM studio_task_tool_aliases")).rows).toEqual([{ alias: "board-alias" }]);
        await client.query("ROLLBACK");
      }
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    await fixture.runScope(personA.tenantId, async () => {
      await store.updateOrganizationStatus(personA.tenantId, "deleting");
      await store.purgeOrganizationData(personA.tenantId);
    });
    expect((await pool.query("SELECT agent_id FROM studio_tool_policies")).rowCount).toBe(0);
    expect((await pool.query("SELECT request_id FROM studio_tool_receipts")).rowCount).toBe(0);
    expect((await pool.query("SELECT alias FROM studio_task_tool_aliases")).rowCount).toBe(0);
    expect((await pool.query("SELECT id FROM studio_organization_audit WHERE organization_id = $1", [personA.tenantId])).rowCount).toBeGreaterThan(0);
  });
});
