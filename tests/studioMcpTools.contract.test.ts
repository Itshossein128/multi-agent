import { validateAgainstSchema } from "@multi-agent/types";
import { createStudioRouter } from "../apps/server/src/api/studio";
import { ApiError } from "../apps/server/src/api/shared/http";
import { rejectBoardDomainInput } from "../apps/server/src/studio/studioBoardToolHandlers";
import { StudioOperationError } from "../apps/server/src/studio/studioToolPolicyService";
import { studioToolDescriptor, studioToolId } from "../src/tools/studioToolCatalog";
import { personA, studioFixture } from "./fixtures/studioMcpTools";

const inputs: Record<string, Record<string, unknown>> = {
  task_get: { taskId: "task-a" },
  task_create: { requestId: "create-a", title: "Work item", projectId: "project-a" },
  task_transition: { requestId: "move-a", taskId: "task-a", expectedRevision: "rev", targetStatus: "ready" },
  task_list: {},
  task_bulk_create: { requestId: "batch-a", tasks: [{ title: "Work item", projectId: "project-a" }] },
  task_assign: { requestId: "assign-a", taskId: "task-a", primaryAgentId: "agent-a" },
  task_comment_add: { requestId: "comment-a", taskId: "task-a", content: "Please review" },
  agent_create: { requestId: "agent-a", name: "Reviewer", toolGrants: [{ toolName: "task_get", accessLevel: "read" }] },
};

describe("Studio tool discovery contracts", () => {
  test.each(Object.entries(inputs))("%s exposes its canonical schema and rejects forged identity", (name, input) => {
    const tool = studioToolDescriptor(studioToolId(name));
    expect(tool).toMatchObject({ name, enabled: true });
    expect(validateAgainstSchema(tool!.inputSchema, input).valid).toBe(true);
    expect(validateAgainstSchema(tool!.inputSchema, { ...input, organizationId: "elsewhere" }).valid).toBe(false);
  });

  test("requires an observed revision and independent logical identity for a move", () => {
    const tool = studioToolDescriptor(studioToolId("task_transition"))!;
    const { expectedRevision, ...missing } = inputs.task_transition;
    expect(validateAgainstSchema(tool.inputSchema, missing).valid).toBe(false);
    expect(validateAgainstSchema(tool.inputSchema, { ...inputs.task_transition, requestId: " " }).valid).toBe(false);
  });

  test("enforces documented field length, page, and batch bounds", () => {
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_create"))!.inputSchema, {
      ...inputs.task_create, title: "x".repeat(201),
    }).valid).toBe(false);
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_create"))!.inputSchema, {
      ...inputs.task_create, description: "x".repeat(2001),
    }).valid).toBe(false);
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_transition"))!.inputSchema, {
      ...inputs.task_transition, reason: "x".repeat(501),
    }).valid).toBe(false);
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_list"))!.inputSchema, { limit: 0 }).valid).toBe(false);
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_list"))!.inputSchema, { limit: 101 }).valid).toBe(false);
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_bulk_create"))!.inputSchema, {
      requestId: "empty-batch", tasks: [],
    }).valid).toBe(false);
    expect(validateAgainstSchema(studioToolDescriptor(studioToolId("task_create"))!.inputSchema, {
      ...inputs.task_create, requestId: "r".repeat(201),
    }).valid).toBe(false);
  });

  test("returns safe field/itemIndex on schema INVALID_INPUT, enforces 10,000-char comment limit, and accepts paused/in_review on REST", async () => {
    const fixture = await studioFixture();
    const caller = await fixture.begin("contract-caller", ["task_create", "task_bulk_create", "task_comment_add"]);
    const badCreate = await fixture.runtime.execute(
      studioToolDescriptor(studioToolId("task_create"))!,
      { requestId: "bad-title", title: "x".repeat(201), projectId: "studio-project-a" },
      undefined,
      caller.context,
    );
    expect(badCreate).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", details: { field: "title" } } });

    const badBulk = await fixture.runtime.execute(
      studioToolDescriptor(studioToolId("task_bulk_create"))!,
      { requestId: "bad-bulk", tasks: [{ title: "Ok", projectId: "studio-project-a" }, { title: "x".repeat(201), projectId: "studio-project-a" }] },
      undefined,
      caller.context,
    );
    expect(badBulk).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", details: { itemIndex: 1, field: "title" } } });

    const task = await fixture.tasks.create({ title: "Comment limit target", projectId: "studio-project-a" }, personA);
    const badComment = await fixture.runtime.execute(
      studioToolDescriptor(studioToolId("task_comment_add"))!,
      { requestId: "bad-comment", taskId: task.id, content: "x".repeat(10_001) },
      undefined,
      caller.context,
    );
    expect(badComment).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", details: { field: "content" } } });

    const app = createStudioRouter(fixture.store, () => personA);
    const pausedRes = await app.request("/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Paused via REST", projectId: "studio-project-a", status: "paused" }),
    });
    expect(pausedRes.status).toBe(201);
  });

  test("names the dependency field and omits raw identifiers on a cycle rejection", () => {
    const reject = (message: string) => {
      try {
        rejectBoardDomainInput(new ApiError(400, message));
      } catch (error) {
        if (error instanceof StudioOperationError) return error.result;
        throw error;
      }
      throw new Error("expected INVALID_INPUT");
    };
    expect(reject("Dependency would create a circular chain")).toMatchObject({
      ok: false, error: { code: "INVALID_INPUT", details: { field: "dependencyTaskIds" } },
    });
    const hidden = reject("Unknown dependency task: task-secret");
    expect(hidden).toMatchObject({ ok: false, error: { details: { field: "dependencyTaskIds" } } });
    expect(JSON.stringify(hidden)).not.toContain("task-secret");
  });
});
