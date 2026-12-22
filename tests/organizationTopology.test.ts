import { Hono } from "hono";
import { createAgentRecord, createEmptyDefinition, createNode, createToolRecord } from "@multi-agent/types";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { InMemoryOrganizationStore } from "../apps/server/src/organization/organizationStore";
import { OrganizationService } from "../apps/server/src/organization/organizationService";
import { registerOrganizationRoutes } from "../apps/server/src/organization/organizationRoutes";
import { respondWithApiError, type PrincipalVariables } from "../apps/server/src/api/shared/http";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";

const adminPrincipal: RequestPrincipal = {
  userId: "admin-1",
  tenantId: "org-topo",
  organizationId: "org-topo",
  permissions: ["org.read", "agent_org.manage", "goals.create", "goals.delegate", "strategy.request", "resources.read", "resources.write"],
};

const viewerPrincipal: RequestPrincipal = {
  userId: "viewer-1",
  tenantId: "org-topo",
  organizationId: "org-topo",
  permissions: ["org.read", "resources.read"],
};

const otherOrgPrincipal: RequestPrincipal = {
  userId: "other-1",
  tenantId: "org-other",
  organizationId: "org-other",
  permissions: ["org.read", "agent_org.manage", "resources.read", "resources.write"],
};

function makeApp(orgStore: InMemoryOrganizationStore, studio: InMemoryStudioStore, principal: RequestPrincipal) {
  const app = new Hono<{ Variables: PrincipalVariables }>();
  app.use("/*", async (c, next) => {
    c.set("principal", principal);
    await next();
  });
  app.onError(respondWithApiError);
  registerOrganizationRoutes(app, new OrganizationService(orgStore, studio));
  return app;
}

describe("Organization Topology, Health Signals & Cycle Prevention (US4 & US5)", () => {
  it("builds cross-workflow topology with metadata-only memory namespaces and governance health signals", async () => {
    const studio = new InMemoryStudioStore();
    const orgStore = new InMemoryOrganizationStore();

    const mcpTool1 = await studio.saveTool(
      {
        ...createToolRecord({
          name: "github_search",
          category: "mcp",
          description: "Search GitHub repos",
          configuration: { server: "github", tool: "search" },
        }),
        ownerId: adminPrincipal.userId,
        tenantId: adminPrincipal.tenantId,
      },
      adminPrincipal,
    );
    const ceo = await studio.saveAgent(
      {
        ...createAgentRecord({
          name: "CEO Agent",
          tools: [mcpTool1.id],
          memory: { enabled: true, type: "run", scope: "agent", mode: "read_write", maxEntries: 10, longTerm: { enabled: true } as any },
        }),
        ownerId: adminPrincipal.userId,
        tenantId: adminPrincipal.tenantId,
      },
      adminPrincipal,
    );
    const disabledWorker = await studio.saveAgent(
      {
        ...createAgentRecord({ name: "Disabled Worker", tools: [mcpTool1.id] }),
        enabled: false,
        ownerId: adminPrincipal.userId,
        tenantId: adminPrincipal.tenantId,
      },
      adminPrincipal,
    );
    await studio.saveAgent(
      { ...createAgentRecord({ name: "Foreign Agent" }), ownerId: otherOrgPrincipal.userId, tenantId: otherOrgPrincipal.tenantId },
      otherOrgPrincipal,
    );

    const wf = {
      ...createEmptyDefinition("Release Flow"),
      id: "wf-rel",
      ownerId: adminPrincipal.userId,
      tenantId: adminPrincipal.tenantId,
      nodes: [
        createNode("agent", { x: 0, y: 0 }, { agentId: ceo.id }),
        createNode("agent", { x: 0, y: 120 }, { agentId: disabledWorker.id }),
        createNode("memory", { x: 0, y: 240 }, { memoryType: "long_term", mode: "read_write", key: "release_notes" }),
      ],
      edges: [],
    };
    await studio.saveWorkflow(wf, adminPrincipal);

    const app = makeApp(orgStore, studio, adminPrincipal);
    await app.request(`/organization/agents/${ceo.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "ceo", managerAgentId: null }),
    });
    await app.request("/organization/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Unowned Goal" }),
    });

    const res = await app.request("/organization/topology");
    expect(res.status).toBe(200);
    const topology = await res.json();

    // Strict tenant isolation
    expect(topology.agents.map((a: { id: string }) => a.id).sort()).toEqual([ceo.id, disabledWorker.id].sort());
    expect(topology.workflows).toHaveLength(1);
    expect(topology.toolGroups.some((g: { id: string }) => g.id === "mcp:github")).toBe(true);
    expect(topology.memoryNamespaces.some((m: { scope: string }) => m.scope === "organization")).toBe(true);
    expect(topology.memoryNamespaces.some((m: { scope: string; targetId: string }) => m.scope === "workflow" && m.targetId === "wf-rel")).toBe(true);

    // Health signals cover all 4 kinds
    const kinds = new Set(topology.healthSignals.map((s: { kind: string }) => s.kind));
    expect(kinds.has("disabled_agent_in_workflow")).toBe(true);
    expect(kinds.has("orphan_agent_no_reporting_line")).toBe(true);
    expect(kinds.has("unassigned_goal")).toBe(true);
    expect(kinds.has("shared_mcp_server")).toBe(true);

    // Never leaks raw secret/content fields
    expect(JSON.stringify(topology)).not.toContain("content");
  });

  it("rejects direct and multi-hop reporting cycles and blocks viewer writes with 403", async () => {
    const studio = new InMemoryStudioStore();
    const orgStore = new InMemoryOrganizationStore();
    const a = await studio.saveAgent({ ...createAgentRecord({ name: "CEO" }), tenantId: adminPrincipal.tenantId }, adminPrincipal);
    const b = await studio.saveAgent({ ...createAgentRecord({ name: "Mgr" }), tenantId: adminPrincipal.tenantId }, adminPrincipal);
    const c = await studio.saveAgent({ ...createAgentRecord({ name: "Dev" }), tenantId: adminPrincipal.tenantId }, adminPrincipal);

    const adminApp = makeApp(orgStore, studio, adminPrincipal);
    expect((await adminApp.request(`/organization/agents/${a.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "ceo", managerAgentId: null }) })).status).toBe(200);
    expect((await adminApp.request(`/organization/agents/${b.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "manager", managerAgentId: a.id }) })).status).toBe(200);
    expect((await adminApp.request(`/organization/agents/${c.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "member", managerAgentId: b.id }) })).status).toBe(200);

    // Multi-hop cycle: B -> C (where C -> B -> A)
    const cycleRes = await adminApp.request(`/organization/agents/${b.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "manager", managerAgentId: c.id }),
    });
    expect(cycleRes.status).toBe(400);
    expect((await cycleRes.json()).error).toContain("Reporting cycle detected");

    // Viewer can read topology but cannot mutate
    const viewerApp = makeApp(orgStore, studio, viewerPrincipal);
    expect((await viewerApp.request("/organization/topology")).status).toBe(200);
    expect((await viewerApp.request(`/organization/agents/${b.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role: "member", managerAgentId: a.id }) })).status).toBe(403);
    expect((await viewerApp.request("/organization/goals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Blocked" }) })).status).toBe(403);
  });

  it("merges metadata-only memory namespace entry counts and validates goal hierarchy cycles", async () => {
    const studio = new InMemoryStudioStore();
    const orgStore = new InMemoryOrganizationStore();
    const service = new OrganizationService(
      orgStore,
      studio,
      undefined,
      undefined,
      async (_principal, namespaces) =>
        namespaces
          .filter((ns) => ns.scope === "organization")
          .map((ns) => ({ scope: ns.scope, targetId: ns.targetId, entryCount: 7 })),
    );

    const g1 = await service.createGoal({ title: "Parent Goal" }, adminPrincipal);
    const g2 = await service.createGoal({ title: "Child Goal", parentGoalId: g1.id }, adminPrincipal);
    const updated = await service.updateGoal(g2.id, { title: "Updated Child Goal", description: "New detail" }, adminPrincipal);
    expect(updated.title).toBe("Updated Child Goal");
    expect(updated.description).toBe("New detail");
    await expect(service.updateGoal(g1.id, { parentGoalId: g2.id }, adminPrincipal)).rejects.toThrow(/cycle/i);

    const topology = await service.topology(adminPrincipal);
    const orgNs = topology.memoryNamespaces.find((m) => m.scope === "organization");
    expect(orgNs?.entryCount).toBe(7);
    expect(JSON.stringify(topology)).not.toContain("raw secret");
  });
});
