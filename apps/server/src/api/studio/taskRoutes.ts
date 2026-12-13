import type { Handler, Hono } from "hono";
import { ApiError } from "../shared/http";
import { checkStudioRestReferences, studioRestMutation } from "./studioRestMutation";
import type { StudioStore, StudioTask } from "../../../../../src/studio/contracts";
import type { PrincipalVariables } from "../shared/http";
import type { TaskService } from "./taskService";

/**
 * Register task CRUD + lifecycle routes on the studio app.
 */
export function registerTaskRoutes(app: Hono<{ Variables: PrincipalVariables }>, tasks: TaskService, store?: StudioStore) {
  app.get("/tasks", async (c) => c.json(await tasks.list(c.get("principal"))));
  app.get("/tasks/:id", async (c) => c.json(await tasks.get(c.req.param("id"), c.get("principal"))));
  const patch: Handler<{ Variables: PrincipalVariables }> = async (c) => {
    const id = c.req.param("id");
    if (!id) throw new ApiError(400, "Task ID is required");
    const principal = c.get("principal");
    const body = await c.req.json<Partial<StudioTask> & { expectedRevision?: string }>();
    const { expectedRevision, ...fields } = body;
    if (c.req.method === "PUT" && fields.id !== id) throw new ApiError(400, "Task id mismatch");
    if (expectedRevision !== undefined && (typeof expectedRevision !== "string" || !expectedRevision.trim())) {
      throw new ApiError(400, "Invalid expected revision");
    }
    const write = { expectedRevision: expectedRevision ?? (c.req.method === "PUT" ? body.revision : undefined), requireRevision: true };
    const requestId = c.req.header("Idempotency-Key");
    if (!requestId || !store) return c.json(await tasks.patch(id, fields, principal, write));
    const result = await studioRestMutation(store, principal, "task_update", requestId, { id, body }, async (tx) => ({
      data: { task: await tasks.withStore(tx).patchInTransaction(id, fields, principal, write) },
      references: [{ kind: "task", id }],
    }), (tx, refs) => checkStudioRestReferences(tx, principal, refs));
    return c.json(result.task);
  };
  app.put("/tasks/:id", patch);
  app.patch("/tasks/:id", patch);
  app.post("/tasks", async (c) => {
    const principal = c.get("principal");
    const body = await c.req.json<Partial<StudioTask>>();
    const requestId = c.req.header("Idempotency-Key");
    if (!requestId || !store) return c.json(await tasks.create(body, principal), 201);
    const result = await studioRestMutation(store, principal, "task_create", requestId, body, async (tx) => {
      const task = await tasks.withStore(tx).createInTransaction(body, principal);
      return { data: { task }, references: [{ kind: "task", id: task.id }, { kind: "project", id: task.projectId }] };
    }, (tx, refs) => checkStudioRestReferences(tx, principal, refs));
    return c.json(result.task, 201);
  });
  app.delete("/tasks/:id", async (c) => { await tasks.delete(c.req.param("id"), c.get("principal")); return c.json({ ok: true }); });
  app.put("/tasks", async (c) => c.json(await tasks.replace(await c.req.json<StudioTask[]>(), c.get("principal"))));
  app.post("/tasks/:id/start", async (c) => c.json(await tasks.start(c.req.param("id"), c.get("principal")), 200));
  app.post("/tasks/:id/cancel", async (c) => c.json(await tasks.cancel(c.req.param("id"), c.get("principal")), 200));
  app.post("/tasks/:id/retry", async (c) => c.json(await tasks.retry(c.req.param("id"), c.get("principal")), 200));
  app.post("/tasks/:id/pause", async (c) => c.json(await tasks.pause(c.req.param("id"), c.get("principal")), 200));
  app.post("/tasks/:id/resume", async (c) => c.json(await tasks.resume(c.req.param("id"), c.get("principal")), 200));
  app.get("/tasks/:id/clarification", async (c) => c.json(await tasks.getClarification(c.req.param("id"), c.get("principal"))));
  app.post("/tasks/:id/clarification", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = await tasks.submitClarification(c.req.param("id"), body, c.get("principal"), {
      idempotencyKey: c.req.header("Idempotency-Key") ?? undefined,
    });
    return c.json(result, result.ok ? (result.idempotentReplay ? 200 : 202) : 409);
  });
}
