import fs from "node:fs";
import path from "node:path";
import { createAgentRecord, createEmptyDefinition, createNode, createSkillRecord } from "@multi-agent/types";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { createStudioRouter } from "../apps/server/src/api/studio";
import { validateWorkflow } from "../apps/server/src/compiler/validation";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";
import type { StudioPrincipal } from "../src/studio/contracts";

function makePrincipal(overrides: Partial<RequestPrincipal> = {}): RequestPrincipal {
  return {
    userId: overrides.userId ?? "user_1",
    tenantId: overrides.tenantId ?? "org_a",
    organizationId: overrides.organizationId ?? overrides.tenantId ?? "org_a",
    permissions: overrides.permissions ?? ["resources.read", "resources.write"],
    principalKind: "user",
    membershipVersion: 1,
  } as RequestPrincipal;
}

describe("Studio Skills persistence, RBAC, tenancy, and RLS migration", () => {
  it("enforces RBAC, credential rejection, version bumping, cross-tenant 404, and system skill protection", async () => {
    const store = new InMemoryStudioStore();
    const orgA: StudioPrincipal = { userId: "user_a", tenantId: "org_a" };
    const orgB: StudioPrincipal = { userId: "user_b", tenantId: "org_b" };
    await store.createOrganizationProfile(
      { id: "org_a", name: "Org A", description: "", config: {}, ownerId: "user_a", status: "active", slug: "org-a", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgA,
    );
    await store.createOrganizationProfile(
      { id: "org_b", name: "Org B", description: "", config: {}, ownerId: "user_b", status: "active", slug: "org-b", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgB,
    );

    const sysSkill = createSkillRecord({
      id: "skill_system",
      slug: "system-guidelines",
      name: "System Guidelines",
      description: "Read-only system skill",
      instructions: "# System",
      isSystem: true,
    });
    await store.saveSkill(sysSkill);

    let currentPrincipal = makePrincipal({ userId: "user_a", tenantId: "org_a" });
    const app = createStudioRouter(store, async () => currentPrincipal);

    // Ensure viewer, second member, admin, and owner memberships exist for RBAC tests
    await store.saveMembership({
      organizationId: "org_a",
      userId: "viewer_a",
      role: "viewer",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.saveMembership({
      organizationId: "org_a",
      userId: "user_a",
      role: "member",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.saveMembership({
      organizationId: "org_a",
      userId: "member_a2",
      role: "member",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.saveMembership({
      organizationId: "org_a",
      userId: "admin_a",
      role: "admin",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.saveMembership({
      organizationId: "org_a",
      userId: "owner_a",
      role: "owner",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.saveMembership({
      organizationId: "org_b",
      userId: "user_b",
      role: "owner",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Reject malformed raw field types strictly before normalization
    const badRawTypes = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "bad-types",
        name: "Bad Types",
        description: "Desc",
        instructions: "# Body",
        enabled: "false",
      }),
    });
    expect(badRawTypes.status).toBe(400);
    const badTagsRes = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "bad-tags",
        name: "Bad Tags",
        description: "Desc",
        instructions: "# Body",
        tags: "not-an-array",
      }),
    });
    expect(badTagsRes.status).toBe(400);

    // Admin and owner can create, update, and delete skills
    currentPrincipal = makePrincipal({ userId: "admin_a", tenantId: "org_a" });
    const adminCreate = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "admin-skill", name: "Admin Skill", description: "By admin", instructions: "# Admin" }),
    });
    expect(adminCreate.status).toBe(201);
    const adminSkillId = ((await adminCreate.json()) as { skill: { id: string } }).skill.id;
    currentPrincipal = makePrincipal({ userId: "owner_a", tenantId: "org_a" });
    expect((await app.request(`/skills/${adminSkillId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Owner Renamed" }),
    })).status).toBe(200);
    expect((await app.request(`/skills/${adminSkillId}`, { method: "DELETE" })).status).toBe(200);
    currentPrincipal = makePrincipal({ userId: "user_a", tenantId: "org_a" });

    // Reject credential-bearing skill creation
    const secretRes = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "leak",
        name: "Leak",
        description: "Oops",
        instructions: "key=sk-test-secret-1234567890abcd",
      }),
    });
    expect(secretRes.status).toBe(400);

    // Create skill as member
    const createRes = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "code-review",
        name: "Code Review",
        description: "Structured PR review checklist",
        instructions: "# Code Review\nCheck tests.",
        tags: ["review"],
      }),
    });
    expect(createRes.status).toBe(201);
    const { skill } = (await createRes.json()) as { skill: ReturnType<typeof createSkillRecord> };
    expect(skill.version).toBe(1);
    expect(skill.tenantId).toBe("org_a");
    expect(skill.isSystem).toBe(false);

    // Duplicate slug within same org -> 409
    const dupRes = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "code-review",
        name: "Dup",
        description: "Dup desc",
        instructions: "# Dup",
      }),
    });
    expect(dupRes.status).toBe(409);

    // Tag/enabled-only update keeps version 1
    const toggleRes = await app.request(`/skills/${skill.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(toggleRes.status).toBe(200);
    expect(((await toggleRes.json()) as { skill: { version: number } }).skill.version).toBe(1);

    // Content update bumps version to 2
    const patchRes = await app.request(`/skills/${skill.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instructions: "# Code Review v2\nCheck RLS.", enabled: true }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { skill: { version: number } }).skill.version).toBe(2);

    // Viewer is read-only (403 on mutations, 200 on list)
    currentPrincipal = makePrincipal({
      userId: "viewer_a",
      tenantId: "org_a",
      permissions: ["resources.read"],
    });
    expect((await app.request("/skills")).status).toBe(200);
    expect(
      (
        await app.request("/skills", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "v", name: "V", description: "D", instructions: "I" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/skills/${skill.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Hacked" }),
        })
      ).status,
    ).toBe(403);
    expect((await app.request(`/skills/${skill.id}`, { method: "DELETE" })).status).toBe(403);

    // System skill protection
    currentPrincipal = makePrincipal({ userId: "user_a", tenantId: "org_a" });
    expect(
      (
        await app.request(`/skills/${sysSkill.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Nope" }),
        })
      ).status,
    ).toBe(403);
    expect((await app.request(`/skills/${sysSkill.id}`, { method: "DELETE" })).status).toBe(403);

    // Cross-tenant isolation (404 + POST/PATCH agent attachment rejected + raw non-array skills rejected)
    currentPrincipal = makePrincipal({ userId: "user_b", tenantId: "org_b" });
    expect((await app.request(`/skills/${skill.id}`)).status).toBe(404);
    const foreignAttachRes = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Cross Tenant Agent",
        backend: { type: "api", provider: "openai", model: "gpt-4o" },
        skills: [skill.id],
      }),
    });
    expect(foreignAttachRes.status).toBe(400);
    const agentBCreate = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Org B Agent",
        backend: { type: "api", provider: "openai", model: "gpt-4o" },
        skills: [sysSkill.id, sysSkill.id],
      }),
    });
    expect(agentBCreate.status).toBe(201);
    const agentB = (await agentBCreate.json()) as { id: string; skills: string[] };
    expect(agentB.skills).toEqual([sysSkill.id]);
    // PATCH /agents/:id rejects cross-tenant skill ID and non-array raw skills
    const foreignPatchRes = await app.request(`/agents/${agentB.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: [skill.id] }),
    });
    expect(foreignPatchRes.status).toBe(400);
    const malformedAgentSkillsRes = await app.request(`/agents/${agentB.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: "not-an-array" }),
    });
    expect(malformedAgentSkillsRes.status).toBe(400);
    // Deduplication preserved on PATCH /agents/:id
    const dedupPatchRes = await app.request(`/agents/${agentB.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills: [sysSkill.id, sysSkill.id] }),
    });
    expect(dedupPatchRes.status).toBe(200);
    expect(((await dedupPatchRes.json()) as { skills: string[] }).skills).toEqual([sysSkill.id]);

    // Reference-checked delete & cross-member org-wide usage/cleanup inside org_a
    currentPrincipal = makePrincipal({ userId: "user_a", tenantId: "org_a" });
    const agent = await store.saveAgent(
      { ...createAgentRecord({ name: "Reviewer", skills: [skill.id] }), tenantId: "org_a", ownerId: "user_a" },
      orgA,
    );
    const wf = {
      ...createEmptyDefinition(),
      id: "wf_refs",
      name: "Review Flow",
      nodes: [createNode("agent", { x: 0, y: 0 }, { agentId: agent.id, activeSkills: [skill.id] })],
      tenantId: "org_a",
      ownerId: "user_a",
    };
    await store.saveWorkflow(wf, orgA);

    // Server workflow save validates activeSkills and cross-tenant workspaceId fail-closed
    await store.saveProject(
      { id: "proj_b", tenantId: "org_b", name: "PB", nameSource: "manual", description: "", status: "active", settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "user_b" },
      orgB,
    );
    await store.saveWorkspace(
      { id: "ws_org_b", tenantId: "org_b", projectId: "proj_b", name: "WS B", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "user_b" },
      orgB,
    );
    const badWf = {
      ...createEmptyDefinition(),
      id: "wf_bad_refs",
      name: "Bad Refs",
      nodes: [
        createNode("input", { x: 0, y: 0 }),
        createNode("agent", { x: 200, y: 0 }, { agentId: agent.id, activeSkills: ["skill_not_on_agent"], workspaceId: "ws_org_b" }),
        createNode("output", { x: 400, y: 0 }),
      ],
      edges: [],
    };
    const serverValidationIssues = validateWorkflow(badWf, [agent], { knownWorkspaceIds: new Set() }, [], [skill]);
    expect(serverValidationIssues.map((i) => i.code)).toContain("INVALID_AGENT_NODE_ACTIVE_SKILLS");
    expect(serverValidationIssues.map((i) => i.code)).toContain("INVALID_AGENT_NODE_WORKSPACE_ID");

    const badWfRes = await app.request("/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflow: badWf }),
    });
    expect(badWfRes.status).toBe(400);
    const badWfBody = (await badWfRes.json()) as { details?: { issues?: Array<{ code: string }> }; issues?: Array<{ code: string }> };
    const issueCodes = (badWfBody.details?.issues ?? badWfBody.issues ?? []).map((i) => i.code);
    expect(issueCodes).toContain("INVALID_AGENT_NODE_WORKSPACE_ID");

    // Viewer & another org member (member_a2) both see org-wide usage for user_a's resources
    currentPrincipal = makePrincipal({ userId: "viewer_a", tenantId: "org_a", permissions: ["resources.read"] });
    const viewerDetailRes = await app.request(`/skills/${skill.id}`);
    expect(viewerDetailRes.status).toBe(200);
    const viewerDetailBody = (await viewerDetailRes.json()) as {
      usage: { agents: Array<{ id: string }>; workflows: Array<{ id: string; nodeIds: string[] }> };
    };
    expect(viewerDetailBody.usage.agents).toEqual([{ id: agent.id, name: "Reviewer" }]);
    expect(viewerDetailBody.usage.workflows).toEqual([{ id: "wf_refs", name: "Review Flow", nodeIds: [wf.nodes[0].id] }]);

    // Another member cannot delete referenced skill without removeReferences=true -> 409
    currentPrincipal = makePrincipal({ userId: "member_a2", tenantId: "org_a" });
    expect((await app.request(`/skills/${skill.id}`, { method: "DELETE" })).status).toBe(409);

    // Cross-member delete with removeReferences=true atomically detaches user_a's agent & workflow without losing ownership
    expect((await app.request(`/skills/${skill.id}?removeReferences=true`, { method: "DELETE" })).status).toBe(200);
    expect(await store.getSkill(skill.id, orgA)).toBeUndefined();
    const cleanedAgent = await store.getAgent(agent.id, orgA);
    expect(cleanedAgent?.skills).toEqual([]);
    expect(cleanedAgent?.ownerId).toBe("user_a");
    const cleanedWf = await store.getWorkflow("wf_refs", orgA);
    expect((cleanedWf?.nodes[0].config as { activeSkills?: string[] }).activeSkills).toEqual([]);
    expect(cleanedWf?.ownerId).toBe("user_a");

    // Org purge deletes tenant skills but preserves system skills
    const orgSkill = createSkillRecord({
      slug: "temp-skill",
      name: "Temp",
      description: "To be purged",
      instructions: "# Temp",
      tenantId: "org_a",
      ownerId: "user_a",
      isSystem: false,
    });
    await store.saveSkill(orgSkill, orgA);
    await store.purgeOrganizationData("org_a");
    expect(await store.getSkill(orgSkill.id)).toBeUndefined();
    expect(await store.getSkill(sysSkill.id)).toBeDefined();
  });

  it("034_studio_skills.sql follows canonical RLS, grants, trigger, and migrate.ts registration", () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), "infrastructure/studio/migrations/034_studio_skills.sql"),
      "utf8",
    );
    expect(sql).toContain("studio_current_tenant_id()");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("FORCE ROW LEVEL SECURITY");
    expect(sql).toContain("studio_fence_tenant_insert()");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_app");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_worker");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS skills_snapshot jsonb NULL");
    expect(sql).not.toContain("app.organization_id");

    const migrateSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/studio/infrastructure/migrate.ts"),
      "utf8",
    );
    expect(migrateSrc).toContain('"034_studio_skills.sql"');
  });
});
