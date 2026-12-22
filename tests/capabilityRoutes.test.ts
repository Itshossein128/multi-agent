import { Hono } from "hono";
import {
  InMemoryCustomCatalogRepository,
  registerCapabilityRoutes,
} from "../apps/server/src/api/studio/capabilityRoutes";
import { respondWithApiError, type PrincipalVariables } from "../apps/server/src/api/shared/http";
import { CapabilityDiscoveryService } from "../src/agents/runtime/capabilityDiscovery";

function createTestApp(
  permissions: Array<"resources.write"> = ["resources.write"],
  organizationId = "org-1",
) {
  const app = new Hono<{ Variables: PrincipalVariables }>();
  app.onError(respondWithApiError);
  app.use("/*", async (c, next) => {
    c.set("principal", {
      userId: "user-1",
      tenantId: organizationId,
      organizationId,
      permissions,
    });
    await next();
  });

  const discovery = new CapabilityDiscoveryService({
    env: {
      CLI_WORKER_MODE: "container",
      CLI_AGENT_ALLOWED_EXECUTABLES: "agy",
      LOCAL_AGENT_ALLOWED_ORIGINS: "http://127.0.0.1:11434",
    },
  });
  const customCatalog = new InMemoryCustomCatalogRepository();
  registerCapabilityRoutes(app, {
    discovery,
    customCatalog,
    env: {
      CLI_WORKER_MODE: "container",
      CLI_AGENT_ALLOWED_EXECUTABLES: "agy",
      LOCAL_AGENT_ALLOWED_ORIGINS: "http://127.0.0.1:11434",
    },
  });
  // Simulated /:id route registered AFTER capability routes to prove ordering.
  app.get("/agents/:id", (c) => c.json({ caughtByParam: c.req.param("id") }));
  return app;
}

describe("capabilityRoutes & custom catalog", () => {
  test("GET /agents/capabilities and /agents/models match before /agents/:id", async () => {
    const app = createTestApp();

    const capsRes = await app.request("/agents/capabilities?type=cli");
    expect(capsRes.status).toBe(200);
    const caps = await capsRes.json();
    expect(caps.type).toBe("cli");
    expect(Array.isArray(caps.providers)).toBe(true);
    expect(caps.caughtByParam).toBeUndefined();

    const modelsRes = await app.request("/agents/models?type=cli&provider=agy");
    expect(modelsRes.status).toBe(200);
    const models = await modelsRes.json();
    expect(models.provider).toBe("agy");
    expect(models.source).toBe("curated");
  });

  test("rejects invalid type, non-allowlisted executable, and disallowed local origin with 400", async () => {
    const app = createTestApp();
    expect((await app.request("/agents/capabilities?type=invalid")).status).toBe(400);
    expect((await app.request("/agents/models?type=cli&provider=agy&executable=evil")).status).toBe(400);
    expect((await app.request("/agents/models?type=local&provider=ollama&baseUrl=http://evil.example:11434")).status).toBe(400);
  });

  test("custom catalog CRUD persists per org, rejects credentials, and requires resources.write", async () => {
    const app = createTestApp(["resources.write"], "org-a");

    const badSecret = await app.request("/agents/catalog/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "model", provider: "openai", value: "sk-1234567890abcdefghij" }),
    });
    expect(badSecret.status).toBe(400);

    const createdRes = await app.request("/agents/catalog/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "model", provider: "agy", value: "custom-neon-v9" }),
    });
    expect(createdRes.status).toBe(201);
    const created = await createdRes.json();

    const listRes = await app.request("/agents/catalog/custom");
    expect((await listRes.json()).entries).toHaveLength(1);

    const mergedModelsRes = await app.request("/agents/models?type=cli&provider=agy");
    const mergedModels = await mergedModelsRes.json();
    expect(mergedModels.models.some((m: { id: string; source: string }) => m.id === "custom-neon-v9" && m.source === "manual")).toBe(true);

    const delRes = await app.request(`/agents/catalog/custom/${created.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    // Read-only principal cannot mutate custom catalog
    const readOnlyApp = createTestApp([], "org-a");
    const forbidden = await readOnlyApp.request("/agents/catalog/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "provider", value: "custom-cli" }),
    });
    expect(forbidden.status).toBe(403);
  });
});
