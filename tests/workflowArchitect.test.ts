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

  it("assigns fresh unique workflow IDs on synthesis and commit so drafts or client IDs never overwrite existing workflows or collide across users", async () => {
    const store = new InMemoryStudioStore();
    await store.saveAgent(
      {
        ...createAgentRecord({ name: "OpenAI Architect", model: "gpt-4o-mini" }),
        backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
        ownerId: authorPrincipal.userId,
        tenantId: authorPrincipal.tenantId,
      },
      authorPrincipal,
    );

    const modelJson = JSON.stringify({
      suggestedName: "Model Pipeline",
      archetype: "linear-pipeline",
      rationale: "Input -> Worker -> Output linear pipeline.",
      workflow: {
        id: "wf-draft",
        name: "Model Pipeline",
        archetype: "linear-pipeline",
        archetypeConfig: { category: "linear-pipeline" },
        nodes: [
          { id: "n-in", type: "input", position: { x: 0, y: 0 }, config: { inputKey: "request", description: "Input" } },
          { id: "n-agent", type: "agent", position: { x: 0, y: 180 }, config: { agentId: null, taskInstruction: "Handle request" } },
          { id: "n-out", type: "output", position: { x: 0, y: 360 }, config: { outputKey: "result", description: "Output" } },
        ],
        edges: [
          { id: "e-1", source: "n-in", target: "n-agent", kind: "normal", branchKey: "" },
          { id: "e-2", source: "n-agent", target: "n-out", kind: "normal", branchKey: "" },
        ],
      },
      roleBindings: [
        {
          roleKey: "worker",
          roleLabel: "Worker",
          nodeIds: ["n-agent"],
          recommendedMode: "create",
          proposedAgent: {
            roleKey: "worker",
            name: "Worker Agent",
            description: "Handles requests",
            systemPrompt: "Process incoming requests accurately.",
            backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
            tools: [],
          },
        },
      ],
    });

    const synthesizer = createWorkflowArchitectModelSynthesizer({
      env: { OPENAI_API_KEY: "test-placeholder" },
      invokeModel: async () => modelJson,
    });
    const serviceOpts = {
      modelSynthesizer: synthesizer,
      isGeneratorAuthorized: () => true,
    };
    const appA = makeApp(store, authorPrincipal, serviceOpts);
    const otherUserPrincipal: RequestPrincipal = {
      userId: "user-other",
      tenantId: "org-other",
      organizationId: "org-other",
      permissions: ["resources.read", "resources.write", "org.read"],
    };
    const appB = makeApp(store, otherUserPrincipal, serviceOpts);

    // Model synthesis succeeds and never leaks hardcoded "wf-draft"
    const synthRes = await appA.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Create a linear pipeline with a worker agent." }),
    });
    expect(synthRes.status).toBe(200);
    const proposal = await synthRes.json();
    expect(proposal.generationMode).toBe("model");
    expect(proposal.modelDisclosure.usedModel).toBe(true);
    expect(proposal.workflow.id).not.toBe("wf-draft");
    expect(proposal.workflow.id).toMatch(/^wf-/);

    const makeCommitBody = (name: string, suppliedWorkflowId: string) => ({
      name,
      workflow: { ...proposal.workflow, id: suppliedWorkflowId },
      roleBindings: [
        {
          roleKey: "worker",
          nodeIds: ["n-agent"],
          mode: "create",
          agent: {
            name: `${name} Worker`,
            description: "Handles requests",
            systemPrompt: "Process incoming requests.",
            backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
            tools: [],
          },
        },
      ],
    });

    // First commit with hardcoded "wf-draft" creates a fresh server-owned workflow ID
    const commit1 = await appA.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeCommitBody("First Pipeline", "wf-draft")),
    });
    expect(commit1.status).toBe(201);
    const body1 = await commit1.json();
    expect(body1.workflow.id).not.toBe("wf-draft");

    // Second commit passing the FIRST workflow's ID must NOT overwrite it
    const commit2 = await appA.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeCommitBody("Second Pipeline", body1.workflow.id)),
    });
    expect(commit2.status).toBe(201);
    const body2 = await commit2.json();
    expect(body2.workflow.id).not.toBe(body1.workflow.id);
    const authorWorkflows = await store.listWorkflows(authorPrincipal);
    expect(authorWorkflows).toHaveLength(2);
    expect(authorWorkflows.map((w) => w.name).sort()).toEqual(["First Pipeline", "Second Pipeline"]);

    // Another user/tenant committing with "wf-draft" must also succeed without PK collision
    const commitOther = await appB.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makeCommitBody("Other Org Pipeline", "wf-draft")),
    });
    expect(commitOther.status).toBe(201);
    const bodyOther = await commitOther.json();
    expect(bodyOther.workflow.id).not.toBe("wf-draft");
    expect(bodyOther.workflow.id).not.toBe(body1.workflow.id);
    expect(bodyOther.workflow.id).not.toBe(body2.workflow.id);
  });

  it("falls back to deterministic scaffold when model returns incomplete graphs, missing archetypeConfig, uncovered agent nodes, or credentials", async () => {
    const store = new InMemoryStudioStore();
    await store.saveAgent(
      {
        ...createAgentRecord({ name: "OpenAI Architect", model: "gpt-4o-mini" }),
        backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
        ownerId: authorPrincipal.userId,
        tenantId: authorPrincipal.tenantId,
      },
      authorPrincipal,
    );

    const invalidDrafts = [
      // Missing output node (INVALID_OUTPUT_COUNT)
      {
        suggestedName: "Broken No Output",
        archetype: "linear-pipeline",
        rationale: "Missing output node.",
        workflow: {
          name: "Broken No Output",
          archetype: "linear-pipeline",
          archetypeConfig: { category: "linear-pipeline" },
          nodes: [
            { id: "n-in", type: "input", position: { x: 0, y: 0 }, config: { inputKey: "request", description: "" } },
            { id: "n-agent", type: "agent", position: { x: 0, y: 180 }, config: { agentId: null } },
          ],
          edges: [{ id: "e-1", source: "n-in", target: "n-agent", kind: "normal", branchKey: "" }],
        },
        roleBindings: [
          {
            roleKey: "worker",
            roleLabel: "Worker",
            nodeIds: ["n-agent"],
            recommendedMode: "create",
            proposedAgent: {
              roleKey: "worker",
              name: "Worker",
              description: "Works",
              systemPrompt: "Work",
              backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
              tools: [],
            },
          },
        ],
      },
      // Hierarchical supervisor missing archetypeConfig and condition routing node
      {
        suggestedName: "Broken Supervisor",
        archetype: "hierarchical-supervisor",
        rationale: "Missing supervisor config.",
        workflow: {
          name: "Broken Supervisor",
          archetype: "hierarchical-supervisor",
          nodes: [
            { id: "n-in", type: "input", position: { x: 0, y: 0 }, config: { inputKey: "request", description: "" } },
            { id: "n-sup", type: "agent", position: { x: 0, y: 180 }, config: { agentId: null } },
            { id: "n-out", type: "output", position: { x: 0, y: 360 }, config: { outputKey: "result", description: "" } },
          ],
          edges: [
            { id: "e-1", source: "n-in", target: "n-sup", kind: "normal", branchKey: "" },
            { id: "e-2", source: "n-sup", target: "n-out", kind: "normal", branchKey: "" },
          ],
        },
        roleBindings: [
          {
            roleKey: "sup",
            roleLabel: "Supervisor",
            nodeIds: ["n-sup"],
            recommendedMode: "create",
            proposedAgent: {
              roleKey: "sup",
              name: "Supervisor",
              description: "Coordinates",
              systemPrompt: "Coordinate",
              backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
              tools: [],
            },
          },
        ],
      },
      // Unbound agent node not covered by any roleBinding
      {
        suggestedName: "Uncovered Agent",
        archetype: "linear-pipeline",
        rationale: "Forgot role binding.",
        workflow: {
          name: "Uncovered Agent",
          archetype: "linear-pipeline",
          archetypeConfig: { category: "linear-pipeline" },
          nodes: [
            { id: "n-in", type: "input", position: { x: 0, y: 0 }, config: { inputKey: "request", description: "" } },
            { id: "n-agent", type: "agent", position: { x: 0, y: 180 }, config: { agentId: null } },
            { id: "n-out", type: "output", position: { x: 0, y: 360 }, config: { outputKey: "result", description: "" } },
          ],
          edges: [
            { id: "e-1", source: "n-in", target: "n-agent", kind: "normal", branchKey: "" },
            { id: "e-2", source: "n-agent", target: "n-out", kind: "normal", branchKey: "" },
          ],
        },
        roleBindings: [],
      },
      // Credential embedded in proposedAgent systemPrompt
      {
        suggestedName: "Leaky Agent",
        archetype: "linear-pipeline",
        rationale: "Contains secret.",
        workflow: {
          name: "Leaky Agent",
          archetype: "linear-pipeline",
          archetypeConfig: { category: "linear-pipeline" },
          nodes: [
            { id: "n-in", type: "input", position: { x: 0, y: 0 }, config: { inputKey: "request", description: "" } },
            { id: "n-agent", type: "agent", position: { x: 0, y: 180 }, config: { agentId: null } },
            { id: "n-out", type: "output", position: { x: 0, y: 360 }, config: { outputKey: "result", description: "" } },
          ],
          edges: [
            { id: "e-1", source: "n-in", target: "n-agent", kind: "normal", branchKey: "" },
            { id: "e-2", source: "n-agent", target: "n-out", kind: "normal", branchKey: "" },
          ],
        },
        roleBindings: [
          {
            roleKey: "worker",
            roleLabel: "Worker",
            nodeIds: ["n-agent"],
            recommendedMode: "create",
            proposedAgent: {
              roleKey: "worker",
              name: "Worker",
              description: "Works",
              systemPrompt: "Use sk-1234567890abcdefghijklmnop123456 to call API",
              backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
              tools: [],
            },
          },
        ],
      },
    ];

    for (const badDraft of invalidDrafts) {
      const synthesizer = createWorkflowArchitectModelSynthesizer({
        env: { OPENAI_API_KEY: "test-placeholder" },
        invokeModel: async () => JSON.stringify(badDraft),
      });
      const service = new WorkflowArchitectService(store, {
        modelSynthesizer: synthesizer,
        isGeneratorAuthorized: () => true,
      });

      const proposal = await service.synthesize(
        { prompt: "Supervisor delegates work to specialists and validates the final result." },
        authorPrincipal,
      );
      expect(proposal.generationMode).toBe("deterministic");
      expect(proposal.modelDisclosure.usedModel).toBe(false);
      expect(proposal.modelDisclosure.fallbackReason).toMatch(/fell back/i);
    }
  });

  it("commit attaches only enabled non-system tenant tools to newly created agents", async () => {
    const store = new InMemoryStudioStore();
    const enabledTool = await store.saveTool(
      {
        ...createToolRecord({ name: "enabled_search", category: "function" }),
        enabled: true,
        ownerId: authorPrincipal.userId,
        tenantId: authorPrincipal.tenantId,
      },
      authorPrincipal,
    );
    const disabledTool = await store.saveTool(
      {
        ...createToolRecord({ name: "disabled_search", category: "function" }),
        enabled: false,
        ownerId: authorPrincipal.userId,
        tenantId: authorPrincipal.tenantId,
      },
      authorPrincipal,
    );
    const systemTool = await store.saveTool({
      ...createToolRecord({ name: "studio_system_tool", category: "function" }),
      enabled: true,
      id: "studio:system_only",
      isSystem: true,
    });

    const app = makeApp(store, authorPrincipal);
    const synthRes = await app.request("/workflows/architect/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Planner breaks down tasks and executor completes them." }),
    });
    const proposal = await synthRes.json();

    const commitRes = await app.request("/workflows/architect/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Tool Filtered Pipeline",
        workflow: proposal.workflow,
        roleBindings: proposal.roleBindings.map((role: { roleKey: string; nodeIds: string[] }) => ({
          roleKey: role.roleKey,
          nodeIds: role.nodeIds,
          mode: "create",
          agent: {
            name: `Agent ${role.roleKey}`,
            description: "Executes step",
            systemPrompt: "Execute accurately.",
            backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
            tools: [enabledTool.id, disabledTool.id, systemTool.id, "nonexistent-tool"],
          },
        })),
      }),
    });
    expect(commitRes.status).toBe(201);
    const committed = await commitRes.json();
    expect(committed.createdAgents.length).toBeGreaterThan(0);
    for (const agent of committed.createdAgents) {
      expect(agent.tools).toEqual([enabledTool.id]);
    }
  });
});
