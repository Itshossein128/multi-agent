import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { MemoryRetrievalQuery, RememberMemoryInput } from "@multi-agent/types";
import { MemoryAccessDeniedError, MemoryConflictError, MemoryValidationError, type MemoryAccessContext, type MemoryService, type UpdateMemoryInput } from "../../../../src/memory/contracts";
import { MemoryFeedbackLedger, type MemoryFeedbackRecord, type MemoryFeedbackSummary, type MemoryUsefulnessLabel } from "../../../../src/memory/contracts";
import type { StudioStore } from "../../../../src/studio/contracts";
import type { MemoryAccessResolver } from "../memory/access";
import { MemoryApiService } from "./memories/memoryApiService";
import type { PrincipalVariables } from "./shared/http";

/**
 * Phase 8: usefulness feedback ledger. Shared per router instance; labels are
 * provenance-tracked and never mutate memory truth/confidence/reinforcement.
 */
const feedbackLedger = new MemoryFeedbackLedger();

export function createMemoriesRouter(service: MemoryService | undefined, resolveAccess: MemoryAccessResolver, studio?: Pick<StudioStore, "getAgent" | "getWorkflow" | "getProject">) {
  const app = new Hono<{ Variables: PrincipalVariables & { memoryAccess: MemoryAccessContext } }>();
  const api = service ? new MemoryApiService(service) : undefined;
  app.use("*", bodyLimit({ maxSize: 128 * 1024, onError: (c) => c.json({ error: "Memory request is too large." }, 413) }));
  app.use("*", async (c, next) => {
    // The body limit may replace Request when buffering a stream. Reuse the
    // identity and permissions verified by the outer organization middleware.
    const access = await resolveAccess(c.req.raw, c.get("principal"));
    if (!access) return c.json({ error: "Memory authentication required." }, 401);
    if (!api) return c.json({ error: "Long-term memory persistence is not configured." }, 503);
    // Browser scope hints are selectors only. Verify each against the same
    // tenant and owner as Studio, then restrict the entire request to that scope.
    // Bearer grants always remain exactly as provisioned.
    const principal = c.get("principal");
    const scope = c.req.query("scope");
    const id = c.req.query("namespaceId");
    if (studio && principal && !c.req.header("Authorization") && id &&
        (scope === "agent" || scope === "workflow" || scope === "project")) {
      const permissions = principal.permissions ?? [];
      if (principal.tenantId !== access.tenantId || principal.userId !== access.principalId ||
          !permissions.includes("resources.read") || !permissions.includes("memory.org.read")) {
        throw new MemoryAccessDeniedError();
      }
      const owner = { ...principal, allowOwnershipBypass: false };
      const target = scope === "agent" ? await studio.getAgent(id, owner)
        : scope === "workflow" ? await studio.getWorkflow(id, owner) : await studio.getProject(id, owner);
      if (!target || target.id !== id) throw new MemoryAccessDeniedError();
      const namespace = { scope, id } as const;
      const write = permissions.includes("resources.write") &&
        permissions.includes(c.req.method === "DELETE" ? "memory.org.forget" : "memory.org.write");
      c.set("memoryAccess", {
        ...access, readableNamespaces: [namespace], writableNamespaces: write ? [namespace] : [],
        ...(scope === "agent" ? { agentId: id } : scope === "workflow" ? { workflowId: id } : {}),
      });
    } else {
      c.set("memoryAccess", access);
    }
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof MemoryAccessDeniedError) return c.json({ error: "Memory access denied." }, 403);
    if (error instanceof MemoryConflictError) return c.json({ error: "Memory changed; reload and retry." }, 409);
    if (error instanceof MemoryValidationError || error instanceof SyntaxError) return c.json({ error: error instanceof SyntaxError ? "Invalid JSON." : error.message }, 400);
    return c.json({ error: "Memory operation failed." }, 503);
  });
  app.get("/", async (c) => c.json(await api!.list(new URL(c.req.url), c.get("memoryAccess"))));
  app.post("/search", async (c) => c.json(await api!.search(await c.req.json<MemoryRetrievalQuery>(), c.get("memoryAccess"))));
  app.post("/", async (c) => {
    const result = await api!.remember(await c.req.json<RememberMemoryInput>(), c.get("memoryAccess"));
    return c.json(result.body, result.action === "inserted" ? 201 : 200);
  });
  app.get("/:memoryId", async (c) => {
    const result = await api!.get(c.req.param("memoryId"), c.get("memoryAccess"));
    return result ? c.json(result) : c.json({ error: "Memory not found." }, 404);
  });
  app.patch("/:memoryId", async (c) => c.json(await api!.update(c.req.param("memoryId"), await c.req.json<UpdateMemoryInput>(), c.get("memoryAccess"))));
  app.delete("/:memoryId", async (c) => { await api!.forget(c.req.param("memoryId"), c.get("memoryAccess")); return c.body(null, 204); });
  // Phase 8: usefulness feedback. Requires the same bearer authorization as every
  // other route; the memory must exist and be readable by the caller before a
  // label can be attached (no feedback on unauthorized memory).
  app.post("/:memoryId/feedback", async (c) => {
    const body = await c.req.json<{ label?: string; runId?: string; invocationId?: string; reason?: string }>();
    if (!body || !("label" in body)) throw new MemoryValidationError("Feedback label is required.");
    if (!["useful", "neutral", "irrelevant", "harmful", "unknown"].includes(body.label as string)) throw new MemoryValidationError("Invalid feedback label.");
    const memoryId = c.req.param("memoryId");
    const memory = await api!.get(memoryId, c.get("memoryAccess"));
    if (!memory) return c.json({ error: "Memory not found." }, 404);
    const record: MemoryFeedbackRecord = feedbackLedger.record({
      memoryId,
      label: body.label as MemoryUsefulnessLabel,
      providedBy: c.get("memoryAccess").principalId,
      ...(body.runId !== undefined ? { runId: body.runId } : {}),
      ...(body.invocationId !== undefined ? { invocationId: body.invocationId } : {}),
      ...(body.reason !== undefined ? { reason: body.reason } : {}),
    });
    return c.json({ recorded: true, feedback: record }, 201);
  });
  app.get("/:memoryId/feedback", async (c) => {
    const memoryId = c.req.param("memoryId");
    const memory = await api!.get(memoryId, c.get("memoryAccess"));
    if (!memory) return c.json({ error: "Memory not found." }, 404);
    const summary: MemoryFeedbackSummary = feedbackLedger.summary(memoryId);
    return c.json(summary);
  });
  return app;
}
