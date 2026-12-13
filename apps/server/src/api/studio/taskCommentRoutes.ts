import type { Hono } from "hono";
import type { StudioStore } from "../../../../../src/studio/contracts";
import type { PrincipalVariables } from "../shared/http";
import { ApiError } from "../shared/http";
import { TaskCommentService } from "./taskCommentService";
import { checkStudioRestReferences, studioRestMutation } from "./studioRestMutation";

export { extractMentions } from "./taskCommentService";

export function registerTaskCommentRoutes(app: Hono<{ Variables: PrincipalVariables }>, store: StudioStore) {
  const comments = new TaskCommentService(store);
  app.get("/tasks/:id/comments", async (c) => c.json(await comments.list(c.req.param("id"), c.get("principal"))));
  app.post("/tasks/:id/comments", async (c) => {
    const principal = c.get("principal");
    const taskId = c.req.param("id");
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const serviceAuthor = principal.principalKind === "service" && (body.authorType === "agent" || body.authorType === "system");
    const author = {
      type: serviceAuthor ? body.authorType as "agent" | "system" : "user" as const,
      id: serviceAuthor && typeof body.authorId === "string" && body.authorId.trim() ? body.authorId.trim() : principal.userId,
    };
    const requestId = c.req.header("Idempotency-Key");
    if (!requestId) {
      const comment = await store.transaction((tx) => new TaskCommentService(tx).postInTransaction(taskId, body, principal, author));
      return c.json(comment, 201);
    }
    const result = await studioRestMutation(store, principal, "task_comment_add", requestId, { taskId, body }, async (tx) => ({
      data: { comment: await new TaskCommentService(tx).postInTransaction(taskId, body, principal, author) },
      references: [{ kind: "task", id: taskId }],
    }), (tx, refs) => checkStudioRestReferences(tx, principal, refs));
    return c.json(result.comment, 201);
  });
  app.delete("/tasks/:id/comments/:commentId", async (c) => {
    const principal = c.get("principal");
    const task = await store.getTask(c.req.param("id"), principal);
    if (!task) throw new ApiError(404, "Task not found");
    await store.deleteComment(c.req.param("commentId"), principal);
    return c.json({ ok: true });
  });
}
