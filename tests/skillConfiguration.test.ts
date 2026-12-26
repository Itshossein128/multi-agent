import {
  INCOMPATIBLE_STEP_CONFIG_FOR_AGENT,
  INVALID_AGENT_NODE_ACTIVE_SKILLS,
  INVALID_AGENT_NODE_WORKSPACE_ID,
  INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS,
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_INSTRUCTIONS_BYTES,
  buildAgentContextPreview,
  createAgentRecord,
  createEmptyDefinition,
  createNode,
  createSkillRecord,
  formatSkillCatalogSummary,
  migrateAgentRecord,
  referencesSkill,
  removeSkillReferences,
  resolveEffectiveAgentStepConfig,
  sanitizePreviewText,
  validateAgent,
  validateAgentNodeStepConfig,
  validateSkill,
} from "@multi-agent/types";

describe("SkillRecord validation and agent compatibility", () => {
  it("accepts a valid skill record and rejects invalid slugs/bounds", () => {
    const valid = createSkillRecord({
      slug: "security-review",
      name: "Security Review",
      description: "Checklist for tenant isolation, RLS, and secret redaction.",
      instructions: "# Security Review\n\n1. Check RLS.\n2. Check redaction.",
      tags: ["Security", "review", "security"],
    });
    expect(validateSkill(valid)).toEqual([]);
    expect(valid.tags).toEqual(["security", "review"]);

    const badSlug = { ...valid, slug: "Bad_Slug!" };
    expect(validateSkill(badSlug).some((e) => /slug/i.test(e))).toBe(true);

    const longDesc = { ...valid, description: "a".repeat(MAX_SKILL_DESCRIPTION_LENGTH + 1) };
    expect(validateSkill(longDesc).some((e) => /description/i.test(e))).toBe(true);

    const hugeInstructions = { ...valid, instructions: "x".repeat(MAX_SKILL_INSTRUCTIONS_BYTES + 1) };
    expect(validateSkill(hugeInstructions).some((e) => /64 KB|maximum size/i.test(e))).toBe(true);

    // Multi-byte UTF-8 byte boundary (4-byte emoji * 16384 = 65536 bytes exact, +1 byte fails)
    const exactUtf8 = { ...valid, instructions: "😀".repeat(16384) };
    expect(Buffer.byteLength(exactUtf8.instructions, "utf8")).toBe(MAX_SKILL_INSTRUCTIONS_BYTES);
    expect(validateSkill(exactUtf8)).toEqual([]);
    const overUtf8 = { ...valid, instructions: `${"😀".repeat(16384)}a` };
    expect(Buffer.byteLength(overUtf8.instructions, "utf8")).toBe(MAX_SKILL_INSTRUCTIONS_BYTES + 1);
    expect(validateSkill(overUtf8).some((e) => /64 KB|maximum size/i.test(e))).toBe(true);

    const emptyInstructions = { ...valid, instructions: "   " };
    expect(validateSkill(emptyInstructions).some((e) => /instructions/i.test(e))).toBe(true);
  });

  it("rejects credential-bearing skill records via assertNoCredentials/credentialIssues", () => {
    const leaked = createSkillRecord({
      slug: "bad-skill",
      name: "Bad Skill",
      description: "Contains a leaked key.",
      instructions: "Use key sk-test-secret-1234567890abcdef",
    });
    expect(validateSkill(leaked).some((e) => /credentials/i.test(e))).toBe(true);
  });

  it("strengthens sanitizePreviewText for PEM (including truncated unclosed PEM), Basic, AKIA, gh*, and xox* tokens", () => {
    const raw = [
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----",
      "Authorization: Basic dXNlcjpwYXNzMTIzNDU=",
      "aws=AKIAIOSFODNN7EXAMPLE",
      "gh=ghp_1234567890abcdefghijklmnop",
      "ghr=ghr_1234567890abcdefghijklmnop",
      "slack=xoxb-1234567890-abcdef",
    ].join("\n");
    const sanitized = sanitizePreviewText(raw);
    expect(sanitized).toContain("[REDACTED_PRIVATE_KEY]");
    expect(sanitized).not.toContain("MIIEowIBAAKCAQEA");
    expect(sanitized).not.toContain("dXNlcjpwYXNzMTIzNDU=");
    expect(sanitized).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(sanitized).not.toContain("ghp_1234567890");
    expect(sanitized).not.toContain("ghr_1234567890");
    expect(sanitized).not.toContain("xoxb-1234567890");

    // Truncated unclosed PEM key (e.g. 1 KB preview excerpt cut before END marker)
    const truncatedPem = [
      "Intro text.",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB",
      "AAAAB3NzaC1yc2EAAAADAQABAAABAQDKTRUNCATEDBODY",
      "",
      "Safe trailing section.",
    ].join("\n");
    const sanitizedTruncated = sanitizePreviewText(truncatedPem);
    expect(sanitizedTruncated).toContain("[REDACTED_PRIVATE_KEY]");
    expect(sanitizedTruncated).not.toContain("b3BlbnNzaC1rZXktdjE");
    expect(sanitizedTruncated).not.toContain("TRUNCATEDBODY");
    expect(sanitizedTruncated).toContain("Safe trailing section.");
  });

  it("keeps legacy agents valid and normalizes omitted skills to []", () => {
    const migrated = migrateAgentRecord({
      id: "agent_legacy",
      name: "Legacy Agent",
      model: "gpt-4o",
      systemPrompt: "Be helpful.",
      tools: [],
    });
    expect(migrated.skills).toEqual([]);
    expect(validateAgent(migrated)).toEqual([]);

    const withSkills = createAgentRecord({ name: "With Skills", skills: ["skill_a", "skill_a", " skill_b "] });
    expect(withSkills.skills).toEqual(["skill_a", "skill_b"]);
    expect(validateAgent(withSkills)).toEqual([]);

    const badAgent = { ...withSkills, skills: ["skill_a", "skill_a"] };
    expect(validateAgent(badAgent).some((e) => /unique/i.test(e))).toBe(true);
  });

  it("preserves explicit activeSkills: [] vs undefined across createNode and removeSkillReferences", () => {
    const inheritNode = createNode("agent", { x: 0, y: 0 }, { agentId: "agent_1" });
    expect((inheritNode.config as { activeSkills?: string[] }).activeSkills).toBeUndefined();

    const noneNode = createNode("agent", { x: 0, y: 0 }, { agentId: "agent_1", activeSkills: [] });
    expect((noneNode.config as { activeSkills?: string[] }).activeSkills).toEqual([]);

    const singleNode = createNode("agent", { x: 0, y: 0 }, { agentId: "agent_1", activeSkills: ["skill_1"] });
    const multiNode = createNode("agent", { x: 0, y: 0 }, { agentId: "agent_1", activeSkills: ["skill_1", "skill_2"] });

    expect(referencesSkill(singleNode, "skill_1")).toBe(true);
    expect(referencesSkill(inheritNode, "skill_1")).toBe(false);

    const wf = { ...createEmptyDefinition(), nodes: [inheritNode, noneNode, singleNode, multiNode] };
    const cleaned = removeSkillReferences(wf, "skill_1");
    expect((cleaned.nodes[0].config as { activeSkills?: string[] }).activeSkills).toBeUndefined();
    expect((cleaned.nodes[1].config as { activeSkills?: string[] }).activeSkills).toEqual([]);
    expect((cleaned.nodes[2].config as { activeSkills?: string[] }).activeSkills).toEqual([]);
    expect((cleaned.nodes[3].config as { activeSkills?: string[] }).activeSkills).toEqual(["skill_2"]);
  });

  it("formats compact skill catalogs without full bodies and respects byte caps", () => {
    const skills = Array.from({ length: 40 }, (_, i) =>
      createSkillRecord({
        slug: `skill-${i + 1}`,
        name: `Skill ${i + 1}`,
        description: "A".repeat(260),
        instructions: "FULL_BODY_MUST_NOT_APPEAR",
        enabled: i !== 0,
      }),
    );
    const catalog = formatSkillCatalogSummary(skills);
    expect(catalog.text).not.toContain("FULL_BODY_MUST_NOT_APPEAR");
    expect(catalog.text).not.toContain("`skill-1`");
    expect(catalog.byteSize).toBeLessThanOrEqual(8 * 1024);
    expect(catalog.truncated).toBe(true);
    expect(catalog.includedCount).toBeLessThan(catalog.totalCount);
  });
});

describe("US3 step configuration resolution and validation for skills and workspace instructions", () => {
  const s1 = createSkillRecord({ id: "s1", slug: "s-one", name: "One", description: "First", instructions: "# 1" });
  const s2 = createSkillRecord({ id: "s2", slug: "s-two", name: "Two", description: "Second", instructions: "# 2" });
  const sDisabled = createSkillRecord({ id: "s3", slug: "s-off", name: "Off", description: "Off", instructions: "# 3", enabled: false });

  it("supports inherit, none ([]), subset, and rejects out-of-agent or disabled skills", () => {
    const apiAgent = createAgentRecord({
      name: "API",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      tools: [],
      skills: ["s1", "s2", "s3"],
    });

    // Inherit skips disabled s3 and promotes Auto -> react even when activeTools: []
    const inherit = resolveEffectiveAgentStepConfig({
      agent: apiAgent,
      nodeConfig: { agentId: apiAgent.id, activeTools: [] },
      registryTools: [],
      registrySkills: [s1, s2, sDisabled],
    });
    expect(inherit.skillIds).toEqual(["s1", "s2"]);
    expect(inherit.executionMode).toBe("react");
    expect(inherit.skillDeliveryMode).toBe("available_on_demand");
    expect(inherit.readSkillEnabled).toBe(true);

    // Explicit none ([]) keeps Auto -> single_turn
    const none = resolveEffectiveAgentStepConfig({
      agent: apiAgent,
      nodeConfig: { agentId: apiAgent.id, activeSkills: [] },
      registryTools: [],
      registrySkills: [s1, s2, sDisabled],
    });
    expect(none.skillIds).toEqual([]);
    expect(none.executionMode).toBe("single_turn");
    expect(none.skillDeliveryMode).toBe("none");
    expect(none.readSkillEnabled).toBe(false);

    // Explicit single_turn disables read_skill and reports not_loaded_by_backend
    const singleTurn = resolveEffectiveAgentStepConfig({
      agent: apiAgent,
      nodeConfig: { agentId: apiAgent.id, executionMode: "single_turn", activeSkills: ["s1"] },
      registryTools: [],
      registrySkills: [s1, s2, sDisabled],
    });
    expect(singleTurn.executionMode).toBe("single_turn");
    expect(singleTurn.skillDeliveryMode).toBe("not_loaded_by_backend");
    expect(singleTurn.readSkillEnabled).toBe(false);

    // Foreign / out-of-base-agent skill fails validation
    const issues = validateAgentNodeStepConfig({
      agent: apiAgent,
      nodeConfig: { agentId: apiAgent.id, activeSkills: ["s_foreign"], workspaceId: "   " },
      registryTools: [],
      registrySkills: [s1, s2, sDisabled],
    });
    expect(issues.some((i) => i.code === INVALID_AGENT_NODE_ACTIVE_SKILLS)).toBe(true);
    expect(issues.some((i) => i.code === INVALID_AGENT_NODE_WORKSPACE_ID)).toBe(true);
  });

  it("rejects includeWorkspaceInstructions: true on CLI and marks local/cli skills not_loaded_by_backend", () => {
    const cliAgent = createAgentRecord({
      name: "CLI",
      backend: { type: "cli", provider: "codex" },
      skills: ["s1"],
    });
    const issues = validateAgentNodeStepConfig({
      agent: cliAgent,
      nodeConfig: { agentId: cliAgent.id, includeWorkspaceInstructions: true },
      registryTools: [],
      registrySkills: [s1],
    });
    expect(issues.some((i) => i.code === INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS)).toBe(true);

    const eff = resolveEffectiveAgentStepConfig({
      agent: cliAgent,
      nodeConfig: { agentId: cliAgent.id, includeWorkspaceInstructions: true },
      registryTools: [],
      registrySkills: [s1],
    });
    expect(eff.includeWorkspaceInstructions).toBe(false);
    expect(eff.skillDeliveryMode).toBe("not_loaded_by_backend");
    expect(eff.incompatibilities.some((i) => i.code === INCOMPATIBLE_STEP_CONFIG_FOR_AGENT)).toBe(true);

    const localAgent = createAgentRecord({
      name: "Local",
      backend: { type: "local", provider: "ollama", model: "llama3" },
      skills: ["s1"],
    });
    const localEff = resolveEffectiveAgentStepConfig({
      agent: localAgent,
      nodeConfig: { agentId: localAgent.id, includeWorkspaceInstructions: true },
      registryTools: [],
      registrySkills: [s1],
    });
    expect(localEff.includeWorkspaceInstructions).toBe(true);
    expect(localEff.skillDeliveryMode).toBe("not_loaded_by_backend");

    // Base-agent swap where node retains activeSkills not on new agent emits INCOMPATIBLE_STEP_CONFIG_FOR_AGENT
    const swappedAgent = createAgentRecord({
      name: "Swapped API",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      skills: ["s2"],
    });
    const swappedEff = resolveEffectiveAgentStepConfig({
      agent: swappedAgent,
      nodeConfig: { agentId: swappedAgent.id, activeSkills: ["s1"] },
      registryTools: [],
      registrySkills: [s1, s2],
    });
    expect(swappedEff.incompatibilities.some((i) => i.code === INCOMPATIBLE_STEP_CONFIG_FOR_AGENT)).toBe(true);
    expect(swappedEff.skillIds).toEqual([]);
  });
});

describe("US4 buildAgentContextPreview provenance and offline Layer 1/2 + degraded Layer 3", () => {
  const skill = createSkillRecord({
    id: "skill_pv",
    slug: "audit-skill",
    name: "Audit Skill",
    description: "Short audit summary",
    instructions: "FULL_SKILL_BODY_SHOULD_NOT_BE_COUNTED_IN_CATALOG ".repeat(200),
    version: 2,
  });
  const disabledSkill = createSkillRecord({
    id: "skill_pv_off",
    slug: "disabled-skill",
    name: "Disabled Skill",
    description: "Turned off",
    instructions: "# Disabled",
    enabled: false,
    version: 1,
  });
  const restrictedSkill = createSkillRecord({
    id: "skill_pv_rest",
    slug: "restricted-skill",
    name: "Restricted Skill",
    description: "Excluded by step subset",
    instructions: "# Restricted",
    enabled: true,
    version: 1,
  });

  it("counts compact catalog tokens only for API Auto/ReAct, preserves disabled/restricted skill statuses, and handles Injected by Studio & degradation states", () => {
    const apiAgent = createAgentRecord({
      name: "API",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "Base role.",
      skills: [skill.id, disabledSkill.id, restrictedSkill.id],
    });
    const node = createNode("agent", { x: 0, y: 0 }, {
      agentId: apiAgent.id,
      activeTools: [],
      activeSkills: [skill.id, disabledSkill.id],
      includeWorkspaceInstructions: true,
      workspaceId: "ws_static_1",
    });
    const def = { ...createEmptyDefinition(), nodes: [node] };

    // Default status for static workspaceId without fetched data is "offline" (not "unbound")
    const staticUnfetched = buildAgentContextPreview({
      definition: def,
      nodeId: node.id,
      agents: [apiAgent],
      tools: [],
      skills: [skill, disabledSkill, restrictedSkill],
    });
    expect(staticUnfetched.workspaceInstructions?.bindingStatus).toBe("offline");
    const wsSecOffline = staticUnfetched.sections.find((s) => s.id === "workspace_instructions")!;
    expect(wsSecOffline.title).toBe("Workspace Instructions (AGENTS.md)");
    expect(wsSecOffline.estimatedTokens).toBe(0);
    expect(wsSecOffline.status).toBe("warning");

    const skillSec = staticUnfetched.sections.find((s) => s.id === "available_skills")!;
    expect(skillSec.provenance).toBe("available_on_demand");
    expect(skillSec.provenanceLabel).toBe("On-demand via read_skill");
    expect(skillSec.estimatedTokens).toBeLessThan(200);
    expect(skillSec.content).not.toContain("FULL_SKILL_BODY_SHOULD_NOT_BE_COUNTED_IN_CATALOG");
    expect(staticUnfetched.skills).toEqual([
      expect.objectContaining({ id: skill.id, provenance: "available_on_demand", status: "active" }),
      expect.objectContaining({ id: disabledSkill.id, provenance: "disabled", status: "disabled" }),
      expect.objectContaining({ id: restrictedSkill.id, provenance: "disabled", status: "restricted" }),
    ]);

    // Loading state avoids flashing "unbound"
    const loadingPreview = buildAgentContextPreview({
      definition: def,
      nodeId: node.id,
      agents: [apiAgent],
      tools: [],
      skills: [skill, disabledSkill, restrictedSkill],
      workspaceBindingStatus: "loading",
    });
    expect(loadingPreview.workspaceInstructions?.bindingStatus).toBe("loading");
    expect(loadingPreview.sections.find((s) => s.id === "workspace_instructions")?.content).toMatch(/Loading/i);

    // Bound Injected by Studio includes repositoryName and redacted previewExcerpt
    const boundInjected = buildAgentContextPreview({
      definition: def,
      nodeId: node.id,
      agents: [apiAgent],
      tools: [],
      skills: [skill],
      workspaceBindingStatus: "bound",
      workspaceInstructions: {
        source: "workspace",
        workspaceId: "ws_static_1",
        repositories: [],
        files: [
          {
            kind: "agents_md",
            repositoryId: "repo_1",
            repositoryName: "core-api",
            relativePath: "AGENTS.md",
            byteSize: 1200,
            sha256: "abc1234567890",
            truncated: false,
            previewExcerpt: "# Core Rules\nNever leak secrets.",
            discoveredForProviders: ["codex", "agy", "cursor", "grok"],
          },
        ],
        truncatedByCaps: false,
        warnings: [],
      },
    });
    const wsInjected = boundInjected.sections.find((s) => s.id === "workspace_instructions")!;
    expect(wsInjected.provenance).toBe("injected_by_studio");
    expect(wsInjected.provenanceLabel).toBe("Injected by Studio");
    expect(wsInjected.content).toContain("[core-api] AGENTS.md");
    expect(wsInjected.content).toContain("Never leak secrets.");
    expect(wsInjected.estimatedTokens).toBeGreaterThan(0);

    // runtime_bound and unbound degradation
    const unpinnedNode = createNode("agent", { x: 0, y: 0 }, { agentId: apiAgent.id, includeWorkspaceInstructions: true });
    const unpinnedDef = { ...createEmptyDefinition(), nodes: [unpinnedNode] };
    const runtimeBound = buildAgentContextPreview({
      definition: unpinnedDef,
      nodeId: unpinnedNode.id,
      agents: [apiAgent],
      tools: [],
      skills: [skill],
      workspaceBindingStatus: "runtime_bound",
    });
    expect(runtimeBound.workspaceInstructions?.bindingStatus).toBe("runtime_bound");
    expect(runtimeBound.sections.find((s) => s.id === "workspace_instructions")?.content).toMatch(/run\s*time/i);

    const unbound = buildAgentContextPreview({
      definition: unpinnedDef,
      nodeId: unpinnedNode.id,
      agents: [apiAgent],
      tools: [],
      skills: [skill],
      workspaceBindingStatus: "unbound",
    });
    expect(unbound.workspaceInstructions?.bindingStatus).toBe("unbound");
    expect(unbound.sections.find((s) => s.id === "workspace_instructions")?.content).toMatch(/no workspace.*bound/i);

    // Explicit single_turn API agent and local agent both mark skills not_loaded_by_backend (0 tokens)
    const singleTurnNode = createNode("agent", { x: 0, y: 0 }, { agentId: apiAgent.id, executionMode: "single_turn" });
    const stPreview = buildAgentContextPreview({
      definition: { ...createEmptyDefinition(), nodes: [singleTurnNode] },
      nodeId: singleTurnNode.id,
      agents: [apiAgent],
      tools: [],
      skills: [skill],
    });
    const stSkillSec = stPreview.sections.find((s) => s.id === "available_skills")!;
    expect(stSkillSec.provenance).toBe("not_loaded_by_backend");
    expect(stSkillSec.estimatedTokens).toBe(0);

    const localAgent = createAgentRecord({
      name: "Local",
      backend: { type: "local", provider: "ollama", model: "llama3" },
      systemPrompt: "Local base.",
      skills: [skill.id],
    });
    const localNode = createNode("agent", { x: 0, y: 0 }, { agentId: localAgent.id, includeWorkspaceInstructions: true });
    const localPreview = buildAgentContextPreview({
      definition: { ...createEmptyDefinition(), nodes: [localNode] },
      nodeId: localNode.id,
      agents: [localAgent],
      tools: [],
      skills: [skill],
      workspaceBindingStatus: "bound",
      workspaceInstructions: {
        source: "workspace",
        repositories: [],
        files: [
          {
            kind: "agents_md",
            repositoryName: "local-repo",
            relativePath: "AGENTS.md",
            byteSize: 800,
            sha256: "fedcba987654",
            truncated: false,
            previewExcerpt: "# Local Rules",
            discoveredForProviders: ["codex", "agy", "cursor", "grok"],
          },
        ],
        truncatedByCaps: false,
        warnings: [],
      },
    });
    expect(localPreview.sections.find((s) => s.id === "available_skills")?.provenance).toBe("not_loaded_by_backend");
    expect(localPreview.sections.find((s) => s.id === "available_skills")?.estimatedTokens).toBe(0);
    expect(localPreview.sections.find((s) => s.id === "workspace_instructions")?.provenance).toBe("injected_by_studio");
  });

  it("excludes CLI native files from Studio prompt tokens and filters mismatched providers", () => {
    const codexAgent = createAgentRecord({
      name: "Codex",
      backend: { type: "cli", provider: "codex" },
      systemPrompt: "Role.",
      skills: [skill.id],
    });
    const node = createNode("agent", { x: 0, y: 0 }, { agentId: codexAgent.id });
    const def = { ...createEmptyDefinition(), nodes: [node] };

    const mismatched = buildAgentContextPreview({
      definition: def,
      nodeId: node.id,
      agents: [codexAgent],
      tools: [],
      skills: [skill],
      workspaceBindingStatus: "bound",
      workspaceInstructions: {
        source: "workspace",
        repositories: [],
        files: [
          {
            kind: "claude_md",
            relativePath: "CLAUDE.md",
            byteSize: 4000,
            sha256: "abc12345",
            truncated: false,
            previewExcerpt: "# Claude",
            discoveredForProviders: ["claude-code"],
          },
        ],
        truncatedByCaps: false,
        warnings: [],
      },
    });
    const wsSec = mismatched.sections.find((s) => s.id === "workspace_instructions")!;
    expect(wsSec.provenance).toBe("not_loaded_by_backend");
    expect(wsSec.estimatedTokens).toBe(0);

    const matched = buildAgentContextPreview({
      definition: def,
      nodeId: node.id,
      agents: [codexAgent],
      tools: [],
      skills: [skill],
      workspaceBindingStatus: "bound",
      workspaceInstructions: {
        source: "workspace",
        repositories: [],
        files: [
          {
            kind: "agents_md",
            relativePath: "AGENTS.md",
            byteSize: 4000,
            sha256: "def12345",
            truncated: false,
            previewExcerpt: "# Agents",
            discoveredForProviders: ["codex", "agy", "cursor", "grok"],
          },
        ],
        truncatedByCaps: false,
        warnings: [],
      },
    });
    const matchedWs = matched.sections.find((s) => s.id === "workspace_instructions")!;
    expect(matchedWs.provenance).toBe("auto_discovered_by_cli");
    expect(matchedWs.provenanceLabel).toBe("Auto-loaded by Codex");
    expect(matchedWs.estimatedTokens).toBe(0);
    expect(matchedWs.informationalTokens).toBe(1000);
    const cliSkills = matched.sections.find((s) => s.id === "available_skills")!;
    expect(cliSkills.provenance).toBe("not_loaded_by_backend");
  });
});
