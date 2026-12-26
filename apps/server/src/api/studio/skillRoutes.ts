import type { Hono } from "hono";
import { requirePrincipalPermission, type PrincipalVariables } from "../shared/http";
import type { CreateSkillInput, StudioSkillService, UpdateSkillInput } from "./skillService";

/**
 * Register Studio Skills Registry CRUD routes on the studio Hono app.
 * Mutations defensively require `resources.write` in addition to router middleware.
 */
export function registerSkillRoutes(
  app: Hono<{ Variables: PrincipalVariables }>,
  skills: StudioSkillService,
) {
  app.get("/skills", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.read");
    return c.json(await skills.list(principal));
  });

  app.post("/skills", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    const body = await c.req.json<CreateSkillInput>().catch(() => undefined);
    return c.json(await skills.create(body, principal), 201);
  });

  app.get("/skills/:skillId", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.read");
    return c.json(await skills.get(c.req.param("skillId"), principal));
  });

  app.patch("/skills/:skillId", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    const body = await c.req.json<UpdateSkillInput>().catch(() => undefined);
    return c.json(await skills.update(c.req.param("skillId"), body, principal));
  });

  app.delete("/skills/:skillId", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    const removeReferences = c.req.query("removeReferences") === "true";
    return c.json(await skills.delete(c.req.param("skillId"), removeReferences, principal));
  });
}
