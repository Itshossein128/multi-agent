jest.unmock("../apps/server/src/api/shared/http");

import { createStudioRouter } from "../apps/server/src/api/studio";
import { log } from "../apps/server/src/logging";
import { createAuthorizedStudioTaskToolExecutor } from "../src/tools/leadOrchestratorBoardBridge";
import { studioToolDescriptor, studioToolId } from "../src/tools/studioToolCatalog";
import { ToolExecutorFactory } from "../src/tools/toolExecutorFactory";
import { fixtureStamp, personA, personB, studioFixture } from "./fixtures/studioMcpTools";

const membershipMode = process.env.ORG_MEMBERSHIP_ENFORCEMENT;
beforeAll(() => { process.env.ORG_MEMBERSHIP_ENFORCEMENT = "enforce"; });
afterAll(() => {
  if (membershipMode === undefined) delete process.env.ORG_MEMBERSHIP_ENFORCEMENT;
  else process.env.ORG_MEMBERSHIP_ENFORCEMENT = membershipMode;
});

test("provisioning is authorized and versioned, separate from ordinary agent edits", async () => {
  const fixture = await studioFixture();
  const { agent, context } = await fixture.begin("admin-target", ["task_get"]);
  const app = createStudioRouter(fixture.store, () => personA);
  const other = createStudioRouter(fixture.store, () => personB);
  const path = `/agents/${agent.id}/studio-tool-policy`;
  expect((await app.request(path)).status).toBe(200);
  expect((await other.request(path)).status).toBe(404);
  const patchRes = await app.request(`/agents/${agent.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Renamed", studioToolPolicy: { invocation: [] } }),
  });
  expect(patchRes.status).toBe(200);
  expect((await fixture.store.getStudioToolPolicy(personA.tenantId, agent.id))?.version).toBe(1);
  const revoke = () => app.request(path, { method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, invocation: [], delegation: [] }) });
  expect((await revoke()).status).toBe(200);
  expect((await revoke()).status).toBe(409);
  expect(await fixture.runtime.execute(studioToolDescriptor(studioToolId("task_get"))!, { taskId: "guess" }, undefined, context))
    .toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
});

test("missing trusted actor fails closed with sanitized fallback operator log and no secrets", async () => {
  const fixture = await studioFixture();
  const warnSpy = jest.spyOn(log, "warn").mockImplementation(() => undefined);
  try {
    const result = await fixture.runtime.execute(
      studioToolDescriptor(studioToolId("task_create"))!,
      { requestId: "no-actor", title: "Secret sk-1234567890abcdef", projectId: "studio-project-a" },
      undefined,
      { credentialPrincipal: { tenantId: personA.tenantId, principalId: personA.userId } },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(warnSpy).toHaveBeenCalledWith(
      "studio.tool.mutation",
      expect.objectContaining({ organizationId: personA.tenantId, operation: "task_create", outcome: "denied", code: "PERMISSION_DENIED" }),
    );
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("sk-1234567890abcdef");
  } finally {
    warnSpy.mockRestore();
  }
});

test("reserved Studio catalog names return 400 and factory/bridge direct-store fallback fails closed", async () => {
  const fixture = await studioFixture();
  const app = createStudioRouter(fixture.store, () => personA);
  const res = await app.request("/tools", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "task_create", category: "function", description: "Spoof" }),
  });
  expect(res.status).toBe(400);

  const factoryExec = new ToolExecutorFactory(undefined, fixture.store).create("studio_task_tool");
  const bridgeExec = createAuthorizedStudioTaskToolExecutor(fixture.store);
  for (const exec of [factoryExec, bridgeExec]) {
    expect(await exec.execute({
      tool: fixture.legacy,
      input: { action: "query_tasks" },
      credentialPrincipal: { tenantId: personA.tenantId, principalId: personA.userId },
      agentId: "agent-a",
      authorizedToolIds: [fixture.legacy.id],
    })).toMatchObject({ success: false, error: { code: "UNAUTHORIZED_ACTION" } });
  }
});

test("in-memory store enforces deletion fence and agent FK on Studio tool records", async () => {
  const fixture = await studioFixture();
  await expect(fixture.store.putStudioToolPolicy({
    tenantId: personA.tenantId, agentId: "missing-agent", version: 1, invocation: [], delegation: [], updatedAt: fixtureStamp, updatedBy: personA.userId,
  }, 0)).rejects.toThrow(/agent/i);
  await fixture.store.updateOrganizationStatus(personA.tenantId, "deleting");
  await expect(fixture.store.claimStudioToolReceipt(
    { tenantId: personA.tenantId, subjectKind: "agent", subjectId: "a", operation: "task_create", requestId: "r1" },
    "fp",
  )).rejects.toThrow(/not active/i);
  await expect(fixture.store.insertStudioTaskAlias(personA.tenantId, "alias-1", "task-1")).rejects.toThrow(/not active/i);
});

test("the saved tool honors approval requirements added after the run is bound", async () => {
  const fixture = await studioFixture();
  const caller = await fixture.begin("approval-check", [], { legacy: true });
  const task = await fixture.tasks.create({ title: "Requires approval", projectId: "studio-project-a" }, personA);
  await fixture.store.saveTool({
    ...fixture.legacy, executionPolicy: { ...fixture.legacy.executionPolicy!, requiresApproval: true },
  }, personA);
  const input = {
    action: "update_task_status",
    params: { taskId: task.id, newStatus: "ready", expectedRevision: task.revision },
  };
  expect(await fixture.runtime.execute(fixture.legacy, input, undefined, { ...caller.context, approvalGranted: false }))
    .toMatchObject({ success: false, error: { code: "UNAUTHORIZED_ACTION" } });
  expect(await fixture.tasks.get(task.id, personA)).toMatchObject({ status: "backlog", revision: task.revision });
  expect(await fixture.runtime.execute(fixture.legacy, input, undefined, caller.context))
    .toMatchObject({ success: true, data: { task: { status: "ready" } } });
});
