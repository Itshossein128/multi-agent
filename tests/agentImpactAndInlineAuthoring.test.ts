import { Hono } from "hono";
import { createAgentRecord, createEmptyDefinition, createNode, type WorkflowDefinition } from "@multi-agent/types";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { AgentService } from "../apps/server/src/api/studio/agentService";
import { registerAgentRoutes } from "../apps/server/src/api/studio/agentRoutes";
import { respondWithApiError, type PrincipalVariables } from "../apps/server/src/api/shared/http";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";

const orgAPrincipal: RequestPrincipal = {
  userId: "user-a",
  tenantId: "org-a",
  organizationId: "org-a",
  permissions: ["resources.read", "resources.write", "org.read", "agent_org.manage"],
};

const orgAViewer: RequestPrincipal = {
  userId: "user-viewer",
  tenantId: "org-a",
  organizationId: "org-a",
  permissions: ["resources.read", "org.read"],
  allowOwnershipBypass: true,
};

const orgBPrincipal: RequestPrincipal = {
  userId: "user-b",
  tenantId: "org-b",
  organizationId: "org-b",
  permissions: ["resources.read", "resources.write", "org.read"],
};

function makeApp(store: InMemoryStudioStore, principal: RequestPrincipal) {
  const app = new Hono<{ Variables: PrincipalVariables }>();
  app.use("/*", async (c, next) => {
    c.set("principal", principal);
    await next();
  });
  app.onError(respondWithApiError);
  registerAgentRoutes(app, new AgentService(store), store);
  return app;
}

describe("Agent Impact & Inline Authoring Server Routes (US1)", () => {
  it("counts agent and dynamic_fanout node references strictly within the active tenant", async () => {
    const store = new InMemoryStudioStore();
    const shared = await store.saveAgent(
      { ...createAgentRecord({ name: "Shared Reviewer" }), ownerId: orgAPrincipal.userId, tenantId: orgAPrincipal.tenantId },
      orgAPrincipal,
    );
    const other = await store.saveAgent(
      { ...createAgentRecord({ name: "Other Org Agent" }), ownerId: orgBPrincipal.userId, tenantId: orgBPrincipal.tenantId },
      orgBPrincipal,
    );

    const wf1: WorkflowDefinition = {
      ...createEmptyDefinition("PR Review"),
      id: "wf-1",
      ownerId: orgAPrincipal.userId,
      tenantId: orgAPrincipal.tenantId,
      nodes: [
        createNode("agent", { x: 0, y: 0 }, { agentId: shared.id }),
        createNode("agent", { x: 0, y: 100 }, { agentId: shared.id }),
      ],
      edges: [],
    };
    const wf2: WorkflowDefinition = {
      ...createEmptyDefinition("Fanout Audit"),
      id: "wf-2",
      ownerId: orgAPrincipal.userId,
      tenantId: orgAPrincipal.tenantId,
      nodes: [
        {
          id: "fanout-1",
          type: "dynamic_fanout",
          position: { x: 0, y: 0 },
          config: { targetAgentId: shared.id, itemsField: "items", maxConcurrency: 2 },
        },
      ],
      edges: [],
    };
    const wfOther: WorkflowDefinition = {
      ...createEmptyDefinition("Org B Flow"),
      id: "wf-b",
      ownerId: orgBPrincipal.userId,
      tenantId: orgBPrincipal.tenantId,
      nodes: [createNode("agent", { x: 0, y: 0 }, { agentId: other.id })],
      edges: [],
    };
    await store.saveWorkflow(wf1, orgAPrincipal);
    await store.saveWorkflow(wf2, orgAPrincipal);
    await store.saveWorkflow(wfOther, orgBPrincipal);

    const appA = makeApp(store, orgAPrincipal);
    const res = await appA.request(`/agents/${encodeURIComponent(shared.id)}/impact`);
    expect(res.status).toBe(200);
    const summary = await res.json();
    expect(summary.agentId).toBe(shared.id);
    expect(summary.workflowCount).toBe(2);
    expect(summary.stepCount).toBe(3);
    expect(summary.workflows.map((w: { workflowId: string }) => w.workflowId).sort()).toEqual(["wf-1", "wf-2"]);

    const foreignRes = await appA.request(`/agents/${encodeURIComponent(other.id)}/impact`);
    expect(foreignRes.status).toBe(404);
  });

  it("duplicates an agent cleanly and rejects credential strings on update", async () => {
    const store = new InMemoryStudioStore();
    const original = await store.saveAgent(
      { ...createAgentRecord({ name: "Planner", systemPrompt: "Plan steps." }), ownerId: orgAPrincipal.userId, tenantId: orgAPrincipal.tenantId },
      orgAPrincipal,
    );
    const app = makeApp(store, orgAPrincipal);

    const dupRes = await app.request(`/agents/${encodeURIComponent(original.id)}/duplicate`, { method: "POST" });
    expect(dupRes.status).toBe(201);
    const cloned = await dupRes.json();
    expect(cloned.id).not.toBe(original.id);
    expect(cloned.name).toBe("Planner (copy)");
    expect(cloned.systemPrompt).toBe("Plan steps.");

    const secretRes = await app.request(`/agents/${encodeURIComponent(original.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ systemPrompt: "Use sk-1234567890abcdefghijklmnop123456" }),
    });
    expect(secretRes.status).toBe(400);
  });

  it("denies viewer role mutations with HTTP 403", async () => {
    const store = new InMemoryStudioStore();
    const agent = await store.saveAgent(
      { ...createAgentRecord({ name: "Readonly Agent" }), tenantId: orgAViewer.tenantId },
    );
    const viewerApp = makeApp(store, orgAViewer);

    expect((await viewerApp.request(`/agents/${encodeURIComponent(agent.id)}/impact`)).status).toBe(200);
    expect((await viewerApp.request("/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Blocked" }) })).status).toBe(403);
    expect((await viewerApp.request(`/agents/${encodeURIComponent(agent.id)}/duplicate`, { method: "POST" })).status).toBe(403);
    expect((await viewerApp.request(`/agents/${encodeURIComponent(agent.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Nope" }) })).status).toBe(403);
    expect((await viewerApp.request(`/agents/${encodeURIComponent(agent.id)}`, { method: "DELETE" })).status).toBe(403);
  });
});
