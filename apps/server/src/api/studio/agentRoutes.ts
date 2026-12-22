import type { Hono } from "hono";
import type { AgentRecord } from "@multi-agent/types";
import { requirePrincipalPermission, type PrincipalVariables } from "../shared/http";
import { AgentService } from "./agentService";
import { registerCapabilityRoutes, type RegisterCapabilityRoutesOptions } from "./capabilityRoutes";
import type { StudioStore } from "../../../../../src/studio/contracts";
import { StudioToolPolicyAdmin } from "../../studio/studioToolPolicyAdmin";
import { checkStudioRestReferences, studioRestMutation } from "./studioRestMutation";

/**
 * Register agent CRUD + diagnostics + impact routes on the studio app.
 */
export function registerAgentRoutes(
  app: Hono<{ Variables: PrincipalVariables }>,
  agents: AgentService,
  store?: StudioStore,
  capabilityOptions?: RegisterCapabilityRoutesOptions,
) {
  registerCapabilityRoutes(app, capabilityOptions);
  if (store) {
    const policy = new StudioToolPolicyAdmin(store);
    app.get("/agents/:id/studio-tool-policy", async (c) => c.json(await policy.get(c.req.param("id"), c.get("principal"))));
    app.put("/agents/:id/studio-tool-policy", async (c) => {
      const principal = c.get("principal");
      requirePrincipalPermission(principal, "agent_org.manage");
      return c.json(await policy.put(c.req.param("id"), principal, await c.req.json()));
    });
  }
  app.get("/agents", async (c) => c.json(await agents.list(c.get("principal"))));
  app.get("/agents/:id", async (c) => c.json(await agents.get(c.req.param("id"), c.get("principal"))));
  app.get("/agents/:id/impact", async (c) => c.json(await agents.impact(c.req.param("id"), c.get("principal"))));
  app.get("/agents/:id/diagnostics", async (c) => c.json(await agents.diagnostics(c.req.param("id"), c.get("principal"))));
  app.post("/agents", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    const body = await c.req.json<Partial<AgentRecord> & { name?: string }>().catch(() => ({} as Partial<AgentRecord>));
    const requestId = c.req.header("Idempotency-Key");
    if (!requestId || !store || body.id) return c.json(await agents.create(body, principal), 201);
    const result = await studioRestMutation(store, principal, "agent_create", requestId, body, async (tx) => {
      const agent = await new AgentService(tx).createNew(body, principal);
      return { data: { agentId: agent.id }, references: [{ kind: "agent", id: agent.id }] };
    }, (tx, refs) => checkStudioRestReferences(tx, principal, refs));
    return c.json(await agents.get(String(result.agentId), principal), 201);
  });
  app.post("/agents/:id/duplicate", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    return c.json(await agents.duplicate(c.req.param("id"), principal), 201);
  });
  app.patch("/agents/:id", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    return c.json(await agents.update(c.req.param("id"), await c.req.json<Partial<Omit<AgentRecord, "id" | "createdAt">>>(), principal));
  });
  app.get("/agents/:id/heartbeat", async (c) => c.json(await agents.getHeartbeat(c.req.param("id"), c.get("principal"))));
  app.put("/agents/:id/heartbeat", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "agent_org.manage");
    return c.json(await agents.saveHeartbeat(c.req.param("id"), await c.req.json().catch(() => ({})), principal));
  });
  app.delete("/agents/:id", async (c) => {
    const principal = c.get("principal");
    requirePrincipalPermission(principal, "resources.write");
    await agents.delete(c.req.param("id"), c.req.query("removeReferences") === "true", principal);
    return c.json({ ok: true });
  });
}
