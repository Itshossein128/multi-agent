import { Hono } from "hono";
import { createAgentRecord, createToolRecord } from "@multi-agent/types";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { WorkflowArchitectService } from "../apps/server/src/api/studio/workflowArchitectService";
import { createWorkflowArchitectModelSynthesizer, hasArchitectProviderCredentials } from "../apps/server/src/api/studio/workflowArchitectModelSynthesizer";
import { registerWorkflowArchitectRoutes } from "../apps/server/src/api/studio/workflowArchitectRoutes";
import { respondWithApiError, type PrincipalVariables } from "../apps/server/src/api/shared/http";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";

const authorPrincipal: RequestPrincipal = {
  userId: "user-author",
  tenantId: "org-arch",
  organizationId: "org-arch",
  permissions: ["resources.read", "resources.write", "org.read"],
};

const viewerPrincipal: RequestPrincipal = {
  userId: "user-viewer",
  tenantId: "org-arch",
  organizationId: "org-arch",
  permissions: ["resources.read", "org.read"],
};

function makeApp(store: InMemoryStudioStore, principal: RequestPrincipal, options = {}) {
  const app = new Hono<{ Variables: PrincipalVariables }>();
  app.use("/*", async (c, next) => {
    c.set("principal", principal);
    await next();
  });
  app.onError(respondWithApiError);
  registerWorkflowArchitectRoutes(app, new WorkflowArchitectService(store, options));
  return app;
}

describe("Natural-Language Workflow Architect (US2)", () => {
  it("validates prompt bounds and rejects credential strings", async () => {
    const store = new InMemoryStudioStore();
    const app = makeApp(store, authorPrincipal);

    const shortRes = await app.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "too short" }),
    });
    expect(shortRes.status).toBe(400);

    const secretRes = await app.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Build a team using sk-1234567890abcdefghijklmnop123456 to review PRs" }),
    });
    expect(secretRes.status).toBe(400);
    expect(await store.listWorkflows(authorPrincipal)).toHaveLength(0);
    expect(await store.listAgents(authorPrincipal)).toHaveLength(0);
  });

  it("synthesizes deterministic parallel + approval scaffold without mutating storage, matching existing agents", async () => {
    const store = new InMemoryStudioStore();
    const security = await store.saveAgent(
      { ...createAgentRecord({ name: "Security Auditor", description: "Audits vulnerabilities and auth." }), ownerId: authorPrincipal.userId, tenantId: authorPrincipal.tenantId },
      authorPrincipal,
    );
    await store.saveTool(
      { ...createToolRecord({ name: "security_scan", category: "function", description: "Scans code for security risks" }), ownerId: authorPrincipal.userId, tenantId: authorPrincipal.tenantId },
      authorPrincipal,
    );

    const app = makeApp(store, authorPrincipal);
    const capRes = await app.request("/workflows/architect/capabilities");
    expect(capRes.status).toBe(200);
    expect((await capRes.json()).modelSynthesisAvailable).toBe(false);

    const res = await app.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Planner breaks down tasks, two parallel security and performance reviewers inspect code, a synthesizer merges findings, and a human approval gate runs before final output.",
      }),
    });
    expect(res.status).toBe(200);
    const proposal = await res.json();
    expect(proposal.generationMode).toBe("deterministic");
    expect(proposal.archetype).toBe("linear-pipeline");
    expect(proposal.workflow.nodes.some((n: { type: string }) => n.type === "parallel_split")).toBe(true);
    expect(proposal.workflow.nodes.some((n: { type: string }) => n.type === "approval")).toBe(true);

    const secRole = proposal.roleBindings.find((b: { roleKey: string }) => b.roleKey === "security_reviewer");
    expect(secRole.recommendedMode).toBe("existing");
    expect(secRole.matchedAgentId).toBe(security.id);

    // Zero writes during read-only synthesize
    expect(await store.listWorkflows(authorPrincipal)).toHaveLength(0);
    expect(await store.listAgents(authorPrincipal)).toHaveLength(1);
  });

  it("falls back gracefully when model synthesis throws", async () => {
    const store = new InMemoryStudioStore();
    await store.saveAgent(
      { ...createAgentRecord({ name: "Gen Agent" }), ownerId: authorPrincipal.userId, tenantId: authorPrincipal.tenantId },
      authorPrincipal,
    );
    const app = makeApp(store, authorPrincipal, {
      modelSynthesizer: async () => {
        throw new Error("Upstream timeout");
      },
    });
    const res = await app.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Create an evaluator optimizer loop that refines drafts until pass." }),
    });
    expect(res.status).toBe(200);
    const proposal = await res.json();
    expect(proposal.archetype).toBe("evaluator-optimizer");
    expect(proposal.generationMode).toBe("deterministic");
    expect(proposal.modelDisclosure.fallbackReason).toContain("Upstream timeout");
  });

  it("commits approved new agents and workflow atomically and deduplicates by Idempotency-Key", async () => {
    const store = new InMemoryStudioStore();
    const existing = await store.saveAgent(
      { ...createAgentRecord({ name: "Lead Planner" }), ownerId: authorPrincipal.userId, tenantId: authorPrincipal.tenantId },
      authorPrincipal,
    );
    const app = makeApp(store, authorPrincipal);

    const synthRes = await app.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Supervisor delegates work to a specialist worker with approval." }),
    });
    const proposal = await synthRes.json();
    const roleBindings = proposal.roleBindings.map((role: { roleKey: string; nodeIds: string[]; roleLabel: string }, idx: number) =>
      idx === 0
        ? { roleKey: role.roleKey, nodeIds: role.nodeIds, mode: "existing", agentId: existing.id }
        : {
            roleKey: role.roleKey,
            nodeIds: role.nodeIds,
            mode: "create",
            agent: {
              name: "New Specialist",
              description: "Handles delegated work",
              systemPrompt: "Complete the task.",
              backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
              tools: [],
            },
          },
    );

    const commitPayload = {
      name: "Supervisor Team",
      workflow: proposal.workflow,
      roleBindings,
    };

    const res1 = await app.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-arch-1" },
      body: JSON.stringify(commitPayload),
    });
    expect(res1.status).toBe(201);
    const body1 = await res1.json();
    expect(body1.createdAgents).toHaveLength(1);
    expect(body1.workflow.nodes.filter((n: { type: string; config: { agentId?: string | null } }) => n.type === "agent" && !n.config.agentId)).toHaveLength(0);

    // Retry with same Idempotency-Key returns same workflow and creates no duplicate agents
    const res2 = await app.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-arch-1" },
      body: JSON.stringify(commitPayload),
    });
    expect(res2.status).toBe(201);
    const body2 = await res2.json();
    expect(body2.workflow.id).toBe(body1.workflow.id);
    expect(await store.listAgents(authorPrincipal)).toHaveLength(2);
  });

  it("denies viewer role POST requests with HTTP 403", async () => {
    const store = new InMemoryStudioStore();
    const viewerApp = makeApp(store, viewerPrincipal);
    expect((await viewerApp.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Planner and executor workflow for viewer test." }),
    })).status).toBe(403);
    expect((await viewerApp.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Blocked", workflow: {}, roleBindings: [] }),
    })).status).toBe(403);
  });

  it("gates capabilities by authorized provider credentials and falls back on model failure", async () => {
    expect(hasArchitectProviderCredentials("openai", { OPENAI_API_KEY: "test-placeholder" })).toBe(true);
    expect(hasArchitectProviderCredentials("openai", {})).toBe(false);
    expect(hasArchitectProviderCredentials("openai", {
      NODE_ENV: "production",
      CREDENTIAL_BROKER_ENABLED: "true",
      OPENAI_API_KEY: "should-not-count",
    })).toBe(false);

    const store = new InMemoryStudioStore();
    await store.saveAgent(
      {
        ...createAgentRecord({ name: "OpenAI Planner", model: "gpt-4o-mini" }),
        backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
        tenantId: authorPrincipal.tenantId,
      },
      authorPrincipal,
    );

    const failingSynthesizer = createWorkflowArchitectModelSynthesizer({
      env: { OPENAI_API_KEY: "test-placeholder" },
      invokeModel: async () => "not valid json",
    });
    const service = new WorkflowArchitectService(store, {
      modelSynthesizer: failingSynthesizer,
      isGeneratorAuthorized: (g) => hasArchitectProviderCredentials(g.provider, { OPENAI_API_KEY: "test-placeholder" }),
    });

    const caps = await service.capabilities(authorPrincipal);
    expect(caps.modelSynthesisAvailable).toBe(true);
    expect(caps.defaultGenerator?.provider).toBe("openai");

    const proposal = await service.synthesize(
      { prompt: "Planner breaks down work and reviewer verifies final quality." },
      authorPrincipal,
    );
    expect(proposal.generationMode).toBe("deterministic");
    expect(proposal.modelDisclosure.usedModel).toBe(false);
    expect(proposal.modelDisclosure.fallbackReason).toMatch(/fell back/i);
  });
});
