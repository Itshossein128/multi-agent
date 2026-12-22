import type { Hono } from "hono";
import type {
  WorkflowArchitectCommitRequest,
  WorkflowArchitectSynthesizeRequest,
} from "@multi-agent/types";
import { ApiError, requirePrincipalPermission, type PrincipalVariables } from "../shared/http";
import type { WorkflowArchitectService } from "./workflowArchitectService";

/**
 * Register Natural-Language Workflow Architect routes before `/workflows/:id`
 * so static paths (`/workflows/architect/*`) are matched first.
 */
export function registerWorkflowArchitectRoutes(
  app: Hono<{ Variables: PrincipalVariables }>,
  architect: WorkflowArchitectService,
) {
  app.get("/workflows/architect/capabilities", async (c) =>
    c.json(await architect.capabilities(c.get("principal"))),
  );

  app.post("/workflows/architect/synthesize", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    const body = await c.req.json<WorkflowArchitectSynthesizeRequest>().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new ApiError(400, "Expected a JSON object.");
    }
    return c.json(await architect.synthesize(body, principal));
  });

  app.post("/workflows/architect/commit", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    const body = await c.req.json<WorkflowArchitectCommitRequest>().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new ApiError(400, "Expected a JSON object.");
    }
    const idempotencyKey = c.req.header("Idempotency-Key");
    return c.json(await architect.commit(body, principal, idempotencyKey), 201);
  });
}
