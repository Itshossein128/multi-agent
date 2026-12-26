import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { WorkspaceInstructionDiscoveryService, matchInstructionPattern } from "../apps/server/src/studio/workspaceInstructionDiscoveryService";
import { SandboxExecutionBarrier } from "../src/security/sandboxExecutionBarrier";
import { createStudioRouter } from "../apps/server/src/api/studio";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";
import type { StudioPrincipal } from "../src/studio/contracts";

function makePrincipal(tenantId: string, userId = "user_1"): RequestPrincipal {
  return {
    userId,
    tenantId,
    organizationId: tenantId,
    organizationRole: "member",
    permissions: ["resources.read", "resources.write"],
    principalKind: "user",
    membershipVersion: 1,
  } as RequestPrincipal;
}

describe("WorkspaceInstructionDiscoveryService security & multi-repo discovery", () => {
  let tmpRoot: string;
  let storageRoot: string;
  let outsideRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ws-instr-test-"));
    storageRoot = path.join(tmpRoot, "storage");
    outsideRoot = path.join(tmpRoot, "outside");
    fs.mkdirSync(storageRoot, { recursive: true });
    fs.mkdirSync(outsideRoot, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("discovers multi-repo instruction files, parses passive frontmatter, redacts secrets, and skips binary/escaping symlinks", async () => {
    const store = new InMemoryStudioStore();
    const orgA: StudioPrincipal = { userId: "u_a", tenantId: "org_a" };
    const orgB: StudioPrincipal = { userId: "u_b", tenantId: "org_b" };

    const repo1Dir = path.join(storageRoot, "org_a", "proj_1", "ws_1", "repo_1");
    const repo2Dir = path.join(storageRoot, "org_a", "proj_1", "ws_1", "repo_2");
    fs.mkdirSync(path.join(repo1Dir, ".agents", "rules"), { recursive: true });
    fs.mkdirSync(path.join(repo1Dir, ".cursor", "rules"), { recursive: true });
    fs.mkdirSync(path.join(repo1Dir, ".agents", "skills", "sql-audit"), { recursive: true });
    fs.mkdirSync(path.join(repo1Dir, ".claude", "skills", "bad-fm"), { recursive: true });
    fs.mkdirSync(path.join(repo1Dir, ".grok", "skills", "grok-ops"), { recursive: true });
    fs.mkdirSync(path.join(repo1Dir, "apps", "web"), { recursive: true });
    fs.mkdirSync(repo2Dir, { recursive: true });

    fs.writeFileSync(path.join(repo1Dir, "AGENTS.md"), "# Root Agents\ntoken=sk-test-secret-1234567890abcd\n");
    fs.writeFileSync(path.join(repo1Dir, "CLAUDE.md"), "# Claude Instructions\n");
    fs.writeFileSync(path.join(repo1Dir, "apps", "web", "AGENTS.md"), "# Web Agents\n");
    fs.writeFileSync(path.join(repo1Dir, ".agents", "rules", "safety.md"), "---\nname: Safety Rule\ndescription: Always verify RLS\n---\nBody");
    fs.writeFileSync(path.join(repo1Dir, ".cursor", "rules", "style.mdc"), "# Style rule");
    fs.writeFileSync(path.join(repo1Dir, ".agents", "skills", "sql-audit", "SKILL.md"), "---\nname: SQL Audit\ndescription: Audit migrations\n---\n# Audit");
    fs.writeFileSync(path.join(repo1Dir, ".claude", "skills", "bad-fm", "SKILL.md"), "---\nname: Unterminated");
    fs.writeFileSync(path.join(repo1Dir, ".grok", "skills", "grok-ops", "SKILL.md"), "# Grok Ops");
    fs.writeFileSync(path.join(repo1Dir, ".env"), "SECRET_KEY=supersecret");
    fs.writeFileSync(path.join(repo2Dir, "AGENTS.md"), "# Repo 2 Agents\n");
    // Binary file masquerading as AGENTS.md
    fs.mkdirSync(path.join(repo2Dir, "binpkg"), { recursive: true });
    fs.writeFileSync(path.join(repo2Dir, "binpkg", "AGENTS.md"), Buffer.from([0x41, 0x00, 0x42]));

    // Escaping symlink outside repository root
    const outsideSecret = path.join(outsideRoot, "AGENTS.md");
    fs.writeFileSync(outsideSecret, "OUTSIDE_SECRET_DO_NOT_READ");
    const escapingDir = path.join(repo1Dir, "escape");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideRoot, escapingDir, process.platform === "win32" ? "junction" : "dir");
      symlinkCreated = true;
    } catch {
      // Some Windows environments disallow symlinks without privilege
    }

    await store.createOrganizationProfile(
      { id: "org_a", name: "A", description: "", config: {}, ownerId: "u_a", status: "active", slug: "a", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgA,
    );
    await store.createOrganizationProfile(
      { id: "org_b", name: "B", description: "", config: {}, ownerId: "u_b", status: "active", slug: "b", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgB,
    );
    await store.saveProject(
      { id: "proj_1", tenantId: "org_a", name: "Proj", nameSource: "manual", description: "", status: "active", settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" },
      orgA,
    );
    await store.saveWorkspace(
      { id: "ws_1", tenantId: "org_a", projectId: "proj_1", name: "WS", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" },
      orgA,
    );
    await store.saveProjectRepository(
      { id: "repo_1", tenantId: "org_a", projectId: "proj_1", name: "frontend", source: "git@example.com:a/fe.git", defaultBranch: "main", status: "active", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgA,
    );
    await store.saveProjectRepository(
      { id: "repo_2", tenantId: "org_a", projectId: "proj_1", name: "backend", source: "git@example.com:a/be.git", defaultBranch: "main", status: "active", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgA,
    );
    await store.replaceWorkspaceRepositories(
      "ws_1",
      [
        { workspaceId: "ws_1", projectRepositoryId: "repo_1", branch: "main" },
        { workspaceId: "ws_1", projectRepositoryId: "repo_2", branch: "main" },
      ],
      orgA,
    );

    const barrier = new SandboxExecutionBarrier({ sandboxRoot: storageRoot, forbiddenPaths: [] });
    const service = new WorkspaceInstructionDiscoveryService(store, {
      barrier,
      env: { STUDIO_WORKSPACE_STORAGE_ROOT: storageRoot },
    });

    const result = await service.discoverWorkspace("ws_1", orgA);
    expect(result.source).toBe("workspace");
    expect(result.repositories).toHaveLength(2);

    const fe = result.repositories.find((r) => r.repositoryId === "repo_1")!;
    const be = result.repositories.find((r) => r.repositoryId === "repo_2")!;
    expect(fe.files.map((f) => f.relativePath)).toEqual([
      ".agents/rules/safety.md",
      ".agents/skills/sql-audit/SKILL.md",
      ".claude/skills/bad-fm/SKILL.md",
      ".cursor/rules/style.mdc",
      ".grok/skills/grok-ops/SKILL.md",
      "AGENTS.md",
      "apps/web/AGENTS.md",
      "CLAUDE.md",
    ]);
    // Secret redacted in previewExcerpt
    const rootAgents = fe.files.find((f) => f.relativePath === "AGENTS.md")!;
    expect(rootAgents.previewExcerpt).not.toContain("sk-test-secret-1234567890abcd");
    expect(rootAgents.previewExcerpt).toContain("[REDACTED_KEY]");
    expect(rootAgents.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rootAgents.discoveredForProviders).toEqual(["codex", "agy", "cursor", "grok"]);

    // Frontmatter parsed and malformed fallback warning emitted
    const sqlSkill = fe.files.find((f) => f.relativePath === ".agents/skills/sql-audit/SKILL.md")!;
    expect(sqlSkill.title).toBe("SQL Audit");
    expect(sqlSkill.description).toBe("Audit migrations");
    const badFm = fe.files.find((f) => f.relativePath === ".claude/skills/bad-fm/SKILL.md")!;
    expect(badFm.title).toBe("bad-fm");
    expect(badFm.warnings?.length).toBeGreaterThan(0);

    // Binary file skipped in repo_2; warnings aggregated to top-level result.warnings
    expect(be.files.map((f) => f.relativePath)).toEqual(["AGENTS.md"]);
    expect(be.warnings.some((w) => /binary/i.test(w))).toBe(true);
    expect(result.warnings.some((w) => /binary/i.test(w))).toBe(true);

    // Escaping symlink never read
    if (symlinkCreated) {
      expect(fe.files.some((f) => f.relativePath.includes("escape"))).toBe(false);
    }

    // Bounded file read rejects traversal, leading-slash absolute paths, and non-instruction files (.env)
    expect(matchInstructionPattern(".env")).toBeNull();
    expect(matchInstructionPattern("../AGENTS.md")).toBeNull();
    expect(matchInstructionPattern("/AGENTS.md")).toBeNull();
    await expect(service.readWorkspaceInstructionFile("ws_1", ".env", "repo_1", orgA)).rejects.toMatchObject({ status: 400 });
    await expect(service.readWorkspaceInstructionFile("ws_1", "../AGENTS.md", "repo_1", orgA)).rejects.toMatchObject({ status: 400 });
    await expect(service.readWorkspaceInstructionFile("ws_1", "/AGENTS.md", "repo_1", orgA)).rejects.toMatchObject({ status: 400 });
    // Multi-repo workspace requires repoId on /file
    await expect(service.readWorkspaceInstructionFile("ws_1", "AGENTS.md", undefined, orgA)).rejects.toMatchObject({ status: 400 });

    const full = await service.readWorkspaceInstructionFile("ws_1", "AGENTS.md", "repo_1", orgA);
    expect(full.content).not.toContain("sk-test-secret-1234567890abcd");

    // Cross-tenant isolation returns 404
    const app = createStudioRouter(store, async () => makePrincipal("org_b", "u_b"));
    expect((await app.request("/workspaces/ws_1/instructions")).status).toBe(404);
  });

  it("enforces forbidden host paths, depth > 4 cap, > 64 file cap, 64 KB UTF-8 clean truncation, escaping file symlinks, and agent_root route", async () => {
    const store = new InMemoryStudioStore();
    const orgA: StudioPrincipal = { userId: "u_a", tenantId: "org_a" };
    await store.createOrganizationProfile(
      { id: "org_a", name: "A", description: "", config: {}, ownerId: "u_a", status: "active", slug: "a", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgA,
    );
    await store.saveMembership({
      organizationId: "org_a",
      userId: "u_a",
      role: "member",
      status: "active",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.saveProject(
      { id: "proj_caps", tenantId: "org_a", name: "Caps", nameSource: "manual", description: "", status: "active", settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" },
      orgA,
    );
    await store.saveWorkspace(
      { id: "ws_caps", tenantId: "org_a", projectId: "proj_caps", name: "WS Caps", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" },
      orgA,
    );
    await store.saveProjectRepository(
      { id: "repo_caps", tenantId: "org_a", projectId: "proj_caps", name: "caps-repo", source: "git@example.com:a/caps.git", defaultBranch: "main", status: "active", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      orgA,
    );
    await store.replaceWorkspaceRepositories("ws_caps", [{ workspaceId: "ws_caps", projectRepositoryId: "repo_caps", branch: "main" }], orgA);

    const repoDir = path.join(storageRoot, "org_a", "proj_caps", "ws_caps", "repo_caps");
    // Depth 5 directory (> MAX_SCAN_DEPTH = 4)
    const deepDir = path.join(repoDir, "d1", "d2", "d3", "d4", "d5");
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, "AGENTS.md"), "# Too Deep");
    // Multi-byte UTF-8 file > 64 KB so byte truncation lands mid-character (3-byte char '€' * 22000 = 66000 bytes)
    fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "€".repeat(22000), "utf8");

    const forbiddenDir = path.join(storageRoot, "forbidden-host");
    fs.mkdirSync(forbiddenDir, { recursive: true });
    fs.writeFileSync(path.join(forbiddenDir, "AGENTS.md"), "# Forbidden");

    const barrier = new SandboxExecutionBarrier({ sandboxRoot: storageRoot, forbiddenPaths: [forbiddenDir] });
    const service = new WorkspaceInstructionDiscoveryService(store, {
      barrier,
      env: { STUDIO_WORKSPACE_STORAGE_ROOT: storageRoot },
    });

    // Forbidden host path fails closed on agent_root discovery
    expect(() => service.discoverAgentRoot(forbiddenDir, "org_a")).toThrow();

    // Depth cap sets truncatedByCaps = true and omits d1/d2/d3/d4/d5/AGENTS.md
    const depthRes = await service.discoverWorkspace("ws_caps", orgA);
    expect(depthRes.truncatedByCaps).toBe(true);
    expect(depthRes.files.some((f) => f.relativePath.includes("d5"))).toBe(false);

    // 64 KB UTF-8 file truncates cleanly without trailing replacement character \uFFFD
    const bounded = await service.readWorkspaceInstructionFile("ws_caps", "AGENTS.md", "repo_caps", orgA);
    expect(bounded.truncated).toBe(true);
    expect(Buffer.byteLength(bounded.content, "utf8")).toBeLessThanOrEqual(64 * 1024);
    expect(bounded.content.includes("\uFFFD")).toBe(false);

    // > 64 instruction files sets truncatedByCaps = true and caps at 64
    const rulesDir = path.join(repoDir, ".agents", "rules");
    fs.mkdirSync(rulesDir, { recursive: true });
    for (let i = 0; i < 70; i++) {
      fs.writeFileSync(path.join(rulesDir, `rule-${String(i).padStart(2, "0")}.md`), `# Rule ${i}`);
    }
    const countRes = await service.discoverWorkspace("ws_caps", orgA);
    expect(countRes.truncatedByCaps).toBe(true);
    expect(countRes.files.length).toBeLessThanOrEqual(64);

    // Escaping file symlink on /file returns 403
    const outsideAgents = path.join(outsideRoot, "CLAUDE.md");
    fs.writeFileSync(outsideAgents, "# Outside Secret");
    const escapingFile = path.join(repoDir, "CLAUDE.md");
    let fileSymlinkOk = false;
    try {
      fs.symlinkSync(outsideAgents, escapingFile, "file");
      fileSymlinkOk = true;
    } catch {
      // Unprivileged Windows environments may reject file symlinks
    }
    if (fileSymlinkOk) {
      await expect(service.readWorkspaceInstructionFile("ws_caps", "CLAUDE.md", "repo_caps", orgA)).rejects.toMatchObject({ status: 403 });
    }

    // loadInjectedAgentsMd propagates warnings when repository root is missing
    const missingInject = service.loadInjectedAgentsMd(
      "workspace",
      [{ repositoryId: "missing", repositoryName: "missing-repo", rootDir: path.join(storageRoot, "org_a", "proj_caps", "ws_caps", "nonexistent"), mode: "workspace" }],
      "org_a",
    );
    expect(missingInject.warnings.length).toBeGreaterThan(0);

    // GET /agents/:agentId/workspace-instructions (agent_root inside sandbox -> 200; escaping sandbox -> 403)
    const allowedAgentRoot = path.join(storageRoot, "agent-sandbox");
    fs.mkdirSync(allowedAgentRoot, { recursive: true });
    fs.writeFileSync(path.join(allowedAgentRoot, "AGENTS.md"), "# Agent Root Instructions");
    const prevSandboxRoot = process.env.SANDBOX_CANONICAL_ROOT;
    process.env.SANDBOX_CANONICAL_ROOT = storageRoot;
    try {
      const okAgent = await store.saveAgent(
        {
          id: "agent_root_ok",
          name: "Root OK",
          description: "",
          backend: { type: "cli", provider: "codex" },
          systemPrompt: "Role.",
          tools: [],
          skills: [],
          metadata: {},
          enabled: true,
          executionPolicy: { workspaceRoot: allowedAgentRoot, filesystem: "read", network: false, shell: "restricted" },
          tenantId: "org_a",
          ownerId: "u_a",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        orgA,
      );
      const badAgent = await store.saveAgent(
        {
          id: "agent_root_escape",
          name: "Root Escape",
          description: "",
          backend: { type: "cli", provider: "codex" },
          systemPrompt: "Role.",
          tools: [],
          skills: [],
          metadata: {},
          enabled: true,
          executionPolicy: { workspaceRoot: outsideRoot, filesystem: "read", network: false, shell: "restricted" },
          tenantId: "org_a",
          ownerId: "u_a",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        orgA,
      );
      const appA = createStudioRouter(store, async () => makePrincipal("org_a", "u_a"));
      const okRes = await appA.request(`/agents/${okAgent.id}/workspace-instructions`);
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { source: string; files: Array<{ relativePath: string }> };
      expect(okBody.source).toBe("agent_root");
      expect(okBody.files.map((f) => f.relativePath)).toContain("AGENTS.md");

      const badRes = await appA.request(`/agents/${badAgent.id}/workspace-instructions`);
      expect(badRes.status).toBe(403);
    } finally {
      if (prevSandboxRoot === undefined) delete process.env.SANDBOX_CANONICAL_ROOT;
      else process.env.SANDBOX_CANONICAL_ROOT = prevSandboxRoot;
    }
  });
});
