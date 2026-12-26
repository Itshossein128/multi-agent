import type { Hono } from "hono";
import { ApiError, requirePrincipalPermission, type PrincipalVariables } from "../shared/http";
import type { WorkspaceInstructionDiscoveryService } from "../../studio/workspaceInstructionDiscoveryService";

/**
 * Register read-only workspace instruction and repository skill discovery routes.
 */
export function registerWorkspaceInstructionRoutes(
  app: Hono<{ Variables: PrincipalVariables }>,
  discovery: WorkspaceInstructionDiscoveryService,
) {
  app.get("/workspaces/:workspaceId/instructions", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.read");
    return c.json(await discovery.discoverWorkspace(c.req.param("workspaceId"), principal));
  });

  app.get("/workspaces/:workspaceId/instructions/file", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.read");
    const relPath = c.req.query("path") ?? "";
    if (!relPath.trim()) {
      throw new ApiError(400, "Query parameter 'path' is required.");
    }
    const repoId = c.req.query("repoId") || undefined;
    const file = await discovery.readWorkspaceInstructionFile(
      c.req.param("workspaceId"),
      relPath,
      repoId,
      principal,
    );
    return c.json({ file });
  });

  app.get("/agents/:agentId/workspace-instructions", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.read");
    return c.json(await discovery.discoverForAgent(c.req.param("agentId"), principal));
  });
}
