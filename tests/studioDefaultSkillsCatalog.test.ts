import {
  MAX_SKILL_CATALOG_BYTES,
  assertNoCredentials,
  formatSkillCatalogSummary,
  validateSkill,
} from "@multi-agent/types";
import { STUDIO_DEFAULT_SKILL_SLUGS, studioSkillCatalog } from "../src/studio/studioSkillCatalog";
import { readSkillToolDescriptor, studioToolCatalog } from "../src/tools/studioToolCatalog";
import { ToolRuntime } from "../src/tools/toolRuntime";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { PostgresStudioStore } from "../src/studio/infrastructure/postgres-studio-store";
import { createStudioRouter } from "../apps/server/src/api/studio";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";
import type { StudioPrincipal } from "../src/studio/contracts";

function makePrincipal(overrides: Partial<RequestPrincipal> = {}): RequestPrincipal {
  return {
    userId: overrides.userId ?? "user_pga",
    tenantId: overrides.tenantId ?? "org_pga",
    organizationId: overrides.organizationId ?? overrides.tenantId ?? "org_pga",
    permissions: overrides.permissions ?? ["resources.read", "resources.write"],
    principalKind: "user",
    membershipVersion: 1,
  } as RequestPrincipal;
}

describe("Studio Default Skills Catalog", () => {
  it("validates every default skill, ensures zero credentials, verifies recommended Studio tools, and fits compact catalog budget", () => {
    const catalog = studioSkillCatalog();
    expect(catalog.length).toBe(8);
    expect(catalog.map((s) => s.slug)).toEqual([...STUDIO_DEFAULT_SKILL_SLUGS]);

    const builtInToolIds = new Set(studioToolCatalog().map((t) => t.id));
    const seenIds = new Set<string>();
    const seenSlugs = new Set<string>();

    for (const skill of catalog) {
      expect(validateSkill(skill)).toEqual([]);
      expect(() => assertNoCredentials(skill)).not.toThrow();
      expect(skill.isSystem).toBe(true);
      expect(skill.enabled).toBe(true);
      expect(skill.version).toBe(1);
      expect(skill.tenantId).toBeUndefined();
      expect(seenIds.has(skill.id)).toBe(false);
      expect(seenSlugs.has(skill.slug)).toBe(false);
      seenIds.add(skill.id);
      seenSlugs.add(skill.slug);

      for (const toolId of skill.recommendedToolIds ?? []) {
        expect(builtInToolIds.has(toolId)).toBe(true);
      }
    }

    const summary = formatSkillCatalogSummary(catalog);
    expect(summary.truncated).toBe(false);
    expect(summary.includedCount).toBe(catalog.length);
    expect(summary.totalCount).toBe(catalog.length);
    expect(summary.byteSize).toBeLessThan(MAX_SKILL_CATALOG_BYTES / 2);
  });

  it("exposes default skills across organizations via Studio router, enforces system immutability, supports tenant slug overrides, and executes read_skill", async () => {
    const store = new InMemoryStudioStore();
    store.setStudioToolCatalog(studioToolCatalog());
    store.setStudioSkillCatalog(studioSkillCatalog());

    const orgPga: StudioPrincipal = { userId: "user_pga", tenantId: "org_pga" };
    const orgOther: StudioPrincipal = { userId: "user_other", tenantId: "org_other" };
    const now = new Date().toISOString();

    await store.createOrganizationProfile(
      {
        id: "org_pga",
        name: "PGA",
        description: "",
        config: {},
        ownerId: "user_pga",
        status: "active",
        slug: "pga",
        createdAt: now,
        updatedAt: now,
      },
      orgPga,
    );
    await store.createOrganizationProfile(
      {
        id: "org_other",
        name: "Other",
        description: "",
        config: {},
        ownerId: "user_other",
        status: "active",
        slug: "other",
        createdAt: now,
        updatedAt: now,
      },
      orgOther,
    );
    await store.saveMembership({
      organizationId: "org_pga",
      userId: "user_pga",
      role: "owner",
      status: "active",
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    await store.saveMembership({
      organizationId: "org_other",
      userId: "user_other",
      role: "owner",
      status: "active",
      version: 1,
      createdAt: now,
      updatedAt: now,
    });

    let currentPrincipal = makePrincipal({ userId: "user_pga", tenantId: "org_pga" });
    const app = createStudioRouter(store, async () => currentPrincipal);

    const listRes = await app.request("/skills");
    expect(listRes.status).toBe(200);
    const { skills } = (await listRes.json()) as { skills: ReturnType<typeof studioSkillCatalog> };
    expect(skills.map((s) => s.slug)).toEqual([...STUDIO_DEFAULT_SKILL_SLUGS]);
    expect(skills.every((s) => s.isSystem === true)).toBe(true);

    const targetDefault = skills[0]!;

    // Default skills are read-only against PATCH and DELETE
    const patchDefault = await app.request(`/skills/${targetDefault.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Modified Default" }),
    });
    expect(patchDefault.status).toBe(403);

    const deleteDefault = await app.request(`/skills/${targetDefault.id}`, { method: "DELETE" });
    expect(deleteDefault.status).toBe(403);

    // Agents in org_pga can attach default skills and usage reflects org_pga only
    const agentCreateRes = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "PGA Orchestrator",
        backend: { type: "api", provider: "openai", model: "gpt-4o" },
        skills: [targetDefault.id],
      }),
    });
    expect(agentCreateRes.status).toBe(201);

    const detailPgaRes = await app.request(`/skills/${targetDefault.id}`);
    expect(detailPgaRes.status).toBe(200);
    const detailPga = (await detailPgaRes.json()) as {
      skill: { id: string; isSystem?: boolean };
      usage: { agents: Array<{ name: string }> };
    };
    expect(detailPga.skill.id).toBe(targetDefault.id);
    expect(detailPga.skill.isSystem).toBe(true);
    expect(detailPga.usage.agents.map((a) => a.name)).toEqual(["PGA Orchestrator"]);

    // Cross-tenant usage remains isolated while default skill itself is visible
    currentPrincipal = makePrincipal({ userId: "user_other", tenantId: "org_other" });
    const detailOtherRes = await app.request(`/skills/${targetDefault.id}`);
    expect(detailOtherRes.status).toBe(200);
    const detailOther = (await detailOtherRes.json()) as {
      usage: { agents: Array<{ name: string }> };
    };
    expect(detailOther.usage.agents).toEqual([]);

    // Tenant can create a custom override skill with the same slug, which precedes custom skills in list and slug resolution
    currentPrincipal = makePrincipal({ userId: "user_pga", tenantId: "org_pga" });
    const overrideRes = await app.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: targetDefault.slug,
        name: "PGA Custom Task Playbook",
        description: "Organization-specific task board rules.",
        instructions: "# Custom PGA Rules\nFollow PGA sprint conventions.",
        tags: ["custom"],
      }),
    });
    expect(overrideRes.status).toBe(201);
    const resolvedForPga = await store.getSkillBySlug(targetDefault.slug, orgPga);
    expect(resolvedForPga?.isSystem).toBe(false);
    expect(resolvedForPga?.name).toBe("PGA Custom Task Playbook");
    const resolvedForOther = await store.getSkillBySlug(targetDefault.slug, orgOther);
    expect(resolvedForOther?.isSystem).toBe(true);
    expect(resolvedForOther?.id).toBe(targetDefault.id);

    // Built-in read_skill loads every default skill cleanly at runtime
    const toolRuntime = new ToolRuntime();
    const readTool = readSkillToolDescriptor();
    for (const defaultSkill of skills) {
      const res = await toolRuntime.execute(readTool, { slug: defaultSkill.slug }, undefined, {
        credentialPrincipal: { tenantId: "org_pga", principalId: "user_pga" },
        authorizedSkills: skills,
      });
      expect(res.ok).toBe(true);
      expect((res.data as { slug: string; instructions: string }).slug).toBe(defaultSkill.slug);
      expect((res.data as { instructions: string }).instructions.length).toBeGreaterThan(200);
    }

    // Organization purge removes custom tenant skills while preserving all built-in default skills
    await store.purgeOrganizationData("org_pga");
    const remaining = await store.listSkills(orgOther);
    expect(remaining.map((s) => s.slug)).toEqual([...STUDIO_DEFAULT_SKILL_SLUGS]);
  });

  it("preserves built-in default skills across PostgresStudioStore queries and transactions", async () => {
    const queries: string[] = [];
    const fakeClient = {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    };
    const fakePool = {
      query: fakeClient.query,
      connect: async () => fakeClient,
    };

    const pgStore = new PostgresStudioStore(fakePool as never);
    pgStore.setStudioSkillCatalog(studioSkillCatalog());

    const listed = await pgStore.listSkills({ userId: "u1", tenantId: "org_pga" });
    expect(listed.map((s) => s.slug)).toEqual([...STUDIO_DEFAULT_SKILL_SLUGS]);

    const first = listed[0]!;
    const byId = await pgStore.getSkill(first.id, { userId: "u1", tenantId: "org_pga" });
    expect(byId?.slug).toBe(first.slug);

    const bySlug = await pgStore.getSkillBySlug(first.slug, { userId: "u1", tenantId: "org_pga" });
    expect(bySlug?.id).toBe(first.id);

    await expect(pgStore.saveSkill(first, { userId: "u1", tenantId: "org_pga" })).rejects.toThrow(
      "Cannot modify system skill",
    );
    await expect(pgStore.deleteSkill(first.id, { userId: "u1", tenantId: "org_pga" })).rejects.toThrow(
      "Cannot delete system skill",
    );

    const inTx = await pgStore.transaction(async (tx) => tx.listSkills({ userId: "u1", tenantId: "org_pga" }));
    expect(inTx.length).toBe(STUDIO_DEFAULT_SKILL_SLUGS.length);
  });
});
