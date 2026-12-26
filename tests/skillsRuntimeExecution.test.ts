import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIMessage } from "@langchain/core/messages";
import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  createSkillRecord,
  createToolRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import type { AgentExecutionEvent } from "../src/agents/runtime/types";
import { ToolRuntime } from "../src/tools/toolRuntime";
import { READ_SKILL_TOOL_ID, isReservedStudioCallName, readSkillToolDescriptor } from "../src/tools/studioToolCatalog";
import { buildBoundToolSchemas, resolveToolCallName } from "../src/agents/runtime/toolBinding";
import { ApiAgentExecutor } from "../src/agents/runtime/apiAgentExecutor";
import { LocalAgentExecutor } from "../src/agents/runtime/localAgentExecutor";
import { DefaultContextAssembler, PRIORITY } from "../src/agents/runtime/contextAssembler";
import { AgentRuntime } from "../src/agents/runtime/agentRuntime";
import type { WorkerRuntime, WorkerSpec } from "../src/agents/runtime/workerRuntime";
import { compileWorkflow, resolveStepSkillsAndWorkspace } from "../apps/server/src/compiler/workflowCompiler";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { WorkspaceInstructionDiscoveryService } from "../apps/server/src/studio/workspaceInstructionDiscoveryService";
import { SandboxExecutionBarrier } from "../src/security/sandboxExecutionBarrier";
import { CliAgentExecutor, continuationPrompt } from "../src/agents/runtime/cliAgentExecutor";
import { redact } from "../apps/server/src/adapters/langGraphEventAdapter";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { RunStore } from "../apps/server/src/runtime/runStore";
import { executeStepTrial } from "../apps/server/src/runtime/stepTrialService";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";

describe("US3 runtime execution, read_skill progressive disclosure, and provenance", () => {
  it("reserves read_skill and executes read-only approval-free lookup with fail-closed isolation", async () => {
    expect(isReservedStudioCallName("read_skill")).toBe(true);
    const tool = readSkillToolDescriptor();
    expect(tool.id).toBe(READ_SKILL_TOOL_ID);
    expect(tool.impact).toBe("read-only");
    expect(tool.executionPolicy?.requiresApproval).toBe(false);

    const skillA = createSkillRecord({
      id: "skill_a",
      slug: "sec-review",
      name: "Security Review",
      description: "Check RLS and secrets",
      instructions: "# Checklist\nToken=sk-test-secret-1234567890abcd",
      tenantId: "org_a",
      version: 3,
    });
    const disabledSkill = createSkillRecord({
      id: "skill_disabled",
      slug: "disabled-skill",
      name: "Disabled",
      description: "Off",
      instructions: "# Disabled",
      tenantId: "org_a",
      enabled: false,
    });
    const foreignSkill = createSkillRecord({
      id: "skill_foreign",
      slug: "foreign-skill",
      name: "Foreign",
      description: "Org B",
      instructions: "# Secret Org B",
      tenantId: "org_b",
    });

    const runtime = new ToolRuntime();
    // Authorized skill succeeds with redaction
    const ok = await runtime.execute(tool, { slug: "sec-review" }, undefined, {
      credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
      authorizedSkills: [skillA, disabledSkill, foreignSkill],
    });
    expect(ok.ok).toBe(true);
    const data = ok.data as { slug: string; version: number; instructions: string };
    expect(data.slug).toBe("sec-review");
    expect(data.version).toBe(3);
    expect(data.instructions).not.toContain("sk-test-secret-1234567890abcd");
    expect(data.instructions).toContain("[REDACTED_KEY]");

    // Disabled, foreign, and nonexistent skills all return indistinguishable RESOURCE_UNAVAILABLE
    for (const slug of ["disabled-skill", "foreign-skill", "missing-skill"]) {
      const denied = await runtime.execute(tool, { slug }, undefined, {
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
        authorizedSkills: [skillA, disabledSkill, foreignSkill],
      });
      expect(denied).toEqual({
        ok: false,
        error: {
          code: "RESOURCE_UNAVAILABLE",
          message: "Requested skill is unavailable for this step.",
          retryable: false,
        },
      });
    }

    // Missing credentialPrincipal fails closed on non-system skills, while allowing isSystem: true
    const noPrincipalDenied = await runtime.execute(tool, { slug: "sec-review" }, undefined, {
      authorizedSkills: [skillA],
    });
    expect(noPrincipalDenied).toMatchObject({ ok: false, error: { code: "RESOURCE_UNAVAILABLE" } });
    const sysSkill = createSkillRecord({
      id: "skill_sys_1",
      slug: "sys-guide",
      name: "Sys Guide",
      description: "System",
      instructions: "# System guide",
      isSystem: true,
    });
    const sysAllowed = await runtime.execute(tool, { slug: "sys-guide" }, undefined, {
      authorizedSkills: [sysSkill],
    });
    expect(sysAllowed.ok).toBe(true);

    // User-defined tool named "read_skill" cannot shadow studio:read_skill
    const userShadow = {
      ...createToolRecord({
        name: "read_skill",
        description: "User tool trying to shadow built-in read_skill",
        category: "function",
      }),
      id: "tool_user_shadow_1",
    };
    const schemas = buildBoundToolSchemas([tool, userShadow]);
    const builtInSchema = schemas.find((s) => s.toolId === READ_SKILL_TOOL_ID);
    const shadowSchema = schemas.find((s) => s.toolId === userShadow.id);
    expect(builtInSchema?.callName).toBe("read_skill");
    expect(shadowSchema?.callName).not.toBe("read_skill");
    expect(resolveToolCallName("read_skill", [tool, userShadow])?.id).toBe(READ_SKILL_TOOL_ID);
  });

  it("activates ReAct in API Auto mode with activeTools: [], sends catalog-only initial prompt, enforces maxToolSteps, fails closed without toolRuntime, and emits sanitized telemetry", async () => {
    const skill = createSkillRecord({
      id: "skill_r",
      slug: "pr-review",
      name: "PR Review",
      description: "Short catalog summary only",
      instructions: "# Full Playbook\nUNIQUE_PLAYBOOK_BODY_999",
      tenantId: "org_a",
      version: 2,
    });
    const agent = createAgentRecord({
      name: "API Reviewer",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "You are a reviewer.",
      tools: [],
      skills: [skill.id],
    });

    let capturedBoundToolNames: string[] = [];
    const capturedMessageSnapshots: string[] = [];
    let callCount = 0;
    const fakeModel = {
      bindTools: (tools: Array<{ function: { name: string } }>) => {
        capturedBoundToolNames = tools.map((t) => t.function.name);
        return {
          invoke: async (messages: unknown[]) => {
            capturedMessageSnapshots.push(JSON.stringify(messages));
            callCount += 1;
            if (callCount === 1) {
              return new AIMessage({
                content: "",
                tool_calls: [{ id: "tc_1", name: "read_skill", args: { slug: "pr-review" } }],
              });
            }
            return new AIMessage({ content: "Done reviewing." });
          },
        };
      },
      invoke: async () => new AIMessage({ content: "single-turn" }),
    };
    const fakeExec = new ApiAgentExecutor(
      () => ({ getModel: () => fakeModel as never }),
      undefined,
      { resolve: async () => "test-key" },
    );

    const runtime = new AgentRuntime({ create: () => fakeExec });
    const events: AgentExecutionEvent[] = [];
    for await (const ev of runtime.execute({
      agent,
      input: "Review this PR",
      runId: "run_1",
      nodeId: "node_1",
      workflowId: "wf_1",
      activeTools: [],
      toolRuntime: new ToolRuntime(),
      authorizedSkills: [skill],
      credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
    })) {
      events.push(ev);
    }

    expect(capturedBoundToolNames).toContain("read_skill");
    // Initial turn prompt contains compact catalog summary and NEVER includes full skill body;
    // second turn prompt contains the on-demand ToolMessage payload after read_skill executes.
    const firstTurnText = capturedMessageSnapshots[0] ?? "";
    const secondTurnText = capturedMessageSnapshots[1] ?? "";
    expect(firstTurnText).toContain("pr-review");
    expect(firstTurnText).toContain("Short catalog summary only");
    expect(firstTurnText).not.toContain("UNIQUE_PLAYBOOK_BODY_999");
    expect(secondTurnText).toContain("UNIQUE_PLAYBOOK_BODY_999");

    const ctxEvent = events.find((e) => e.type === "agent.context_resolved");
    expect(ctxEvent).toBeDefined();
    const ctxPayload = ctxEvent!.payload as Record<string, unknown>;
    expect(ctxPayload.executionMode).toBe("react");
    expect(ctxPayload).not.toHaveProperty("content");
    expect(ctxPayload).not.toHaveProperty("text");
    expect(ctxPayload).not.toHaveProperty("output");
    const skillsPayload = ctxPayload.skills as { provenance: string; tokenCount: number; catalogByteSize: number };
    expect(skillsPayload.provenance).toBe("available_on_demand");
    expect(typeof skillsPayload.tokenCount).toBe("number");

    // Verify langGraphEventAdapter.redact() preserves all operational counters without "[redacted]"
    const redactedCtx = redact(ctxPayload) as {
      workspaceInstructions: { tokenCount: number; byteSize: number };
      skills: { tokenCount: number; catalogByteSize: number };
    };
    expect(typeof redactedCtx.skills.tokenCount).toBe("number");
    expect(typeof redactedCtx.skills.catalogByteSize).toBe("number");
    expect(typeof redactedCtx.workspaceInstructions.tokenCount).toBe("number");
    expect(JSON.stringify(redactedCtx)).not.toContain("[redacted]");

    const toolStarted = events.find((e) => e.type === "tool.started");
    expect((toolStarted?.payload as { toolName?: string } | undefined)?.toolName).toBe("read_skill");

    const toolCompleted = events.find((e) => e.type === "tool.completed");
    expect(toolCompleted).toBeDefined();
    const tcPayload = toolCompleted!.payload as { toolName: string; skill: { slug: string; version: number; ok: boolean } };
    expect(tcPayload.toolName).toBe("read_skill");
    expect(tcPayload.skill.slug).toBe("pr-review");
    expect(tcPayload.skill.version).toBe(2);
    expect(tcPayload.skill.ok).toBe(true);
    // Full playbook body must NOT leak into tool.completed telemetry event
    expect(JSON.stringify(tcPayload)).not.toContain("UNIQUE_PLAYBOOK_BODY_999");

    // Secret-like requestedSlug is sanitized on tool.started & tool.failed
    let leakTurn = 0;
    const leakModel = {
      bindTools: () => ({
        invoke: async () => {
          leakTurn += 1;
          if (leakTurn === 1) {
            return new AIMessage({
              content: "",
              tool_calls: [{ id: "tc_leak", name: "read_skill", args: { slug: "sk-test-secret-1234567890abcd" } }],
            });
          }
          return new AIMessage({ content: "Done." });
        },
      }),
      invoke: async () => new AIMessage({ content: "single-turn" }),
    };
    const leakExec = new ApiAgentExecutor(
      () => ({ getModel: () => leakModel as never }),
      undefined,
      { resolve: async () => "test-key" },
    );
    const leakEvents: AgentExecutionEvent[] = [];
    for await (const ev of new AgentRuntime({ create: () => leakExec }).execute({
      agent,
      input: "Try bad slug",
      runId: "run_leak",
      nodeId: "node_leak",
      workflowId: "wf_1",
      activeTools: [],
      toolRuntime: new ToolRuntime(),
      authorizedSkills: [skill],
      credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
    })) {
      leakEvents.push(ev);
    }
    const leakStarted = leakEvents.find((e) => e.type === "tool.started");
    const leakFailed = leakEvents.find((e) => e.type === "tool.failed");
    expect(JSON.stringify(leakStarted)).not.toContain("sk-test-secret-1234567890abcd");
    expect(JSON.stringify(leakFailed)).not.toContain("sk-test-secret-1234567890abcd");

    // Repeated read_skill calls exhaust maxToolSteps and fail closed with AGENT_TOOL_LIMIT_EXCEEDED
    const loopModel = {
      bindTools: () => ({
        invoke: async () =>
          new AIMessage({
            content: "",
            tool_calls: [{ id: `tc_${Math.random()}`, name: "read_skill", args: { slug: "pr-review" } }],
          }),
      }),
      invoke: async () => new AIMessage({ content: "single-turn" }),
    };
    const loopExec = new ApiAgentExecutor(
      () => ({ getModel: () => loopModel as never }),
      undefined,
      { resolve: async () => "test-key" },
    );
    const limitEvents: AgentExecutionEvent[] = [];
    await expect(async () => {
      for await (const ev of new AgentRuntime({ create: () => loopExec }).execute({
        agent,
        input: "Loop skills",
        runId: "run_limit",
        nodeId: "node_limit",
        workflowId: "wf_1",
        nodeMaxToolSteps: 2,
        activeTools: [],
        toolRuntime: new ToolRuntime(),
        authorizedSkills: [skill],
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
      })) {
        limitEvents.push(ev);
      }
    }).rejects.toMatchObject({ code: "AGENT_TOOL_LIMIT_EXCEEDED" });

    // Missing toolRuntime with authorizedSkills fails closed instead of silently falling back to single_turn
    await expect(async () => {
      for await (const _ev of new AgentRuntime({ create: () => fakeExec }).execute({
        agent,
        input: "No tool runtime",
        runId: "run_notrt",
        nodeId: "node_notrt",
        workflowId: "wf_1",
        activeTools: [],
        authorizedSkills: [skill],
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
      })) {
        void _ev;
      }
    }).rejects.toThrow(/ToolRuntime/i);
  });

  it("places workspace_instructions (P98) and skill_catalog (P97) cleanly and prevents CLI double-injection", async () => {
    const agent = createAgentRecord({
      name: "CLI Coder",
      backend: { type: "cli", provider: "codex" },
      systemPrompt: "Base role.",
    });
    const assembler = new DefaultContextAssembler();
    const assembled = await assembler.assemble({
      runId: "r1",
      workflowId: "w1",
      nodeId: "n1",
      agentId: agent.id,
      agent,
      task: "Fix bug",
      systemPrompt: "Base role.",
      workspaceInstructionsText: "AGENTS_MD_MARKER_NEVER_CLI",
      skillCatalogText: "SKILL_CATALOG_MARKER_NEVER_CLI",
    });

    expect(PRIORITY.WORKSPACE_INSTRUCTIONS).toBe(98);
    expect(PRIORITY.SKILL_CATALOG).toBe(97);
    expect(assembled.diagnostics.sources.workspace_instructions.count).toBe(1);
    expect(assembled.diagnostics.sources.skill_catalog.count).toBe(1);
    expect(assembled.items.map((i) => i.source).slice(0, 3)).toEqual([
      "system",
      "workspace_instructions",
      "skill_catalog",
    ]);

    // CLI continuationPrompt must skip both workspace_instructions and skill_catalog
    const cont = continuationPrompt(
      {
        agent,
        input: "Follow up",
        runId: "r1",
        nodeId: "n1",
        assembledContext: assembled,
      },
      { sessionId: "s1", sessionKey: "k1", provider: "codex", agentId: agent.id, nodeId: "n1", turnCount: 1, createdAt: "", updatedAt: "" },
    );
    expect(cont).not.toContain("AGENTS_MD_MARKER_NEVER_CLI");
    expect(cont).not.toContain("SKILL_CATALOG_MARKER_NEVER_CLI");

    // Local executor consumes workspace_instructions when opted in and never injects skills
    let localBody: { messages?: Array<{ role: string; content: string }> } | undefined;
    const localExec = new LocalAgentExecutor(async (_url, init) => {
      localBody = JSON.parse(init.body) as { messages?: Array<{ role: string; content: string }> };
      return { ok: true, status: 200, json: async () => ({ message: { content: "ok" } }) };
    });
    const localAgent = createAgentRecord({
      name: "Local",
      backend: { type: "local", provider: "ollama", model: "llama3" },
      systemPrompt: "Local base role.",
    });
    for await (const _ev of localExec.execute({
      agent: localAgent,
      input: "Hello",
      runId: "r2",
      nodeId: "n2",
      assembledContext: assembled,
    })) {
      void _ev;
    }
    expect(localBody?.messages?.some((m) => m.content.includes("AGENTS_MD_MARKER_NEVER_CLI"))).toBe(true);
    expect(localBody?.messages?.some((m) => m.content.includes("SKILL_CATALOG_MARKER_NEVER_CLI"))).toBe(false);
  });

  it("executes CliAgentExecutor without injecting AGENTS.md or Studio skills, excludes read_skill from Codex MCP bridge, and reports honest CLI/local/single_turn provenance", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-no-dup-"));
    const prevSandboxRoot = process.env.SANDBOX_CANONICAL_ROOT;
    process.env.SANDBOX_CANONICAL_ROOT = tmpDir;
    try {
      const repoDir = path.join(tmpDir, "repo");
      fs.mkdirSync(path.join(repoDir, ".agents", "skills", "repo-skill"), { recursive: true });
      fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "# Native CLI Rules\nCLI_AGENTS_MD_MUST_NOT_BE_IN_STDIN");
      fs.writeFileSync(path.join(repoDir, ".agents", "skills", "repo-skill", "SKILL.md"), "---\nname: Repo Skill\n---\nREPO_SKILL_BODY_MUST_NOT_BE_IN_STDIN");

      const studioSkill = createSkillRecord({
        id: "skill_cli_attached",
        slug: "studio-review",
        name: "Studio Review",
        description: "STUDIO_SKILL_DESC_MUST_NOT_BE_IN_STDIN",
        instructions: "STUDIO_SKILL_BODY_MUST_NOT_BE_IN_STDIN",
        tenantId: "org_a",
        version: 1,
      });
      const disabledSkill = createSkillRecord({
        id: "skill_cli_disabled",
        slug: "studio-off",
        name: "Studio Off",
        description: "Disabled skill",
        instructions: "# Off",
        tenantId: "org_a",
        enabled: false,
        version: 1,
      });
      const cliAgent = {
        ...createAgentRecord({
          name: "Codex Worker",
          backend: { type: "cli", provider: "codex" },
          systemPrompt: "Base CLI role.",
          skills: [studioSkill.id, disabledSkill.id],
          executionPolicy: { workspaceRoot: repoDir, filesystem: "read", network: false, shell: "restricted", allowedCommands: ["codex"] },
        }),
        id: "agent_codex_1",
      };

      let capturedSpec: WorkerSpec | undefined;
      let capturedStdin: string | undefined;
      const fakeWorker: WorkerRuntime = {
        start: async (spec, _signal, input) => {
          capturedSpec = spec;
          capturedStdin = input;
          return { workerId: "w_1", runId: spec.runId };
        },
        stream: async function* () {
          yield { type: "stdout", data: "CLI done." };
        },
        wait: async () => ({ code: 0, stdout: "CLI done.", stderr: "", reason: "completed" }),
        cancel: async () => {},
        cleanup: async () => {},
      };
      const cliExec = new CliAgentExecutor(fakeWorker, {
        enabled: true,
        workerMode: "local",
        allowedExecutables: ["codex"],
        workspaceRoots: [tmpDir],
        maxOutputBytes: 1024 * 1024,
      });

      const cliRuntime = new AgentRuntime({ create: () => cliExec });
      const wf: WorkflowDefinition = {
        ...createEmptyDefinition(),
        id: "wf_cli_prov",
        nodes: [
          createNode("input", { x: 0, y: 0 }),
          createNode("agent", { x: 200, y: 0 }, { agentId: cliAgent.id }),
          createNode("output", { x: 400, y: 0 }),
        ],
        edges: [],
      };
      wf.edges = [
        createEdge({ source: wf.nodes[0].id, target: wf.nodes[1].id }),
        createEdge({ source: wf.nodes[1].id, target: wf.nodes[2].id }),
      ];

      const emitted: Array<{ type: string; payload?: unknown }> = [];
      const compiled = compileWorkflow(wf, [cliAgent], {
        skills: [studioSkill, disabledSkill],
        tools: [readSkillToolDescriptor()],
        toolRuntime: new ToolRuntime(),
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
        runtime: cliRuntime,
        onAgentEvent: (ev) => emitted.push(ev),
      });
      await compiled.graph.invoke({ input: { task: "Inspect repo" }, output: {}, memory: {}, workingMemory: {} } as never);

      // Zero double-injection into CLI stdin
      expect(capturedStdin).toBeDefined();
      expect(capturedStdin).not.toContain("CLI_AGENTS_MD_MUST_NOT_BE_IN_STDIN");
      expect(capturedStdin).not.toContain("REPO_SKILL_BODY_MUST_NOT_BE_IN_STDIN");
      expect(capturedStdin).not.toContain("STUDIO_SKILL_DESC_MUST_NOT_BE_IN_STDIN");
      expect(capturedStdin).not.toContain("STUDIO_SKILL_BODY_MUST_NOT_BE_IN_STDIN");
      // Codex MCP bridge NOT started for read_skill
      expect((capturedSpec?.args ?? []).some((a) => a.includes("mcp_servers"))).toBe(false);

      // agent.context_resolved reports auto_discovered_by_cli + attached Studio skills (not_loaded_by_backend / disabled) + single_turn
      const cliCtx = emitted.find((e) => e.type === "agent.context_resolved")?.payload as {
        executionMode: string;
        workspaceInstructions: { provenance: string; files: Array<{ relativePath: string; provenance: string }> };
        skills: { provenance: string; items: Array<{ slug: string; provenance: string }> };
      };
      expect(cliCtx).toBeDefined();
      expect(cliCtx.executionMode).toBe("single_turn");
      expect(cliCtx.workspaceInstructions.provenance).toBe("auto_discovered_by_cli");
      expect(cliCtx.workspaceInstructions.files.some((f) => f.relativePath === "AGENTS.md" && f.provenance === "auto_discovered_by_cli")).toBe(true);
      expect(cliCtx.skills.provenance).toBe("not_loaded_by_backend");
      expect(cliCtx.skills.items).toEqual([
        expect.objectContaining({ slug: "studio-review", provenance: "not_loaded_by_backend" }),
        expect.objectContaining({ slug: "studio-off", provenance: "disabled" }),
      ]);

      // Local agent with opt-in AGENTS.md and explicit single_turn API agent report honest not_loaded_by_backend + disabled provenance
      let localPromptSent = "";
      const localExec = new LocalAgentExecutor(async (_url, init) => {
        localPromptSent = init.body;
        return { ok: true, status: 200, json: async () => ({ message: { content: "local ok" } }) };
      });
      const localAgent = {
        ...createAgentRecord({
          name: "Local Ollama",
          backend: { type: "local", provider: "ollama", model: "llama3" },
          systemPrompt: "Local role.",
          skills: [studioSkill.id, disabledSkill.id],
          executionPolicy: { workspaceRoot: repoDir, filesystem: "read", network: true, shell: "disabled" },
        }),
        id: "agent_local_1",
      };
      const localWf: WorkflowDefinition = {
        ...createEmptyDefinition(),
        id: "wf_local_prov",
        nodes: [
          createNode("input", { x: 0, y: 0 }),
          createNode("agent", { x: 200, y: 0 }, { agentId: localAgent.id, includeWorkspaceInstructions: true }),
          createNode("output", { x: 400, y: 0 }),
        ],
        edges: [],
      };
      localWf.edges = [
        createEdge({ source: localWf.nodes[0].id, target: localWf.nodes[1].id }),
        createEdge({ source: localWf.nodes[1].id, target: localWf.nodes[2].id }),
      ];
      const localEvents: Array<{ type: string; payload?: unknown }> = [];
      const compiledLocal = compileWorkflow(localWf, [localAgent], {
        skills: [studioSkill, disabledSkill],
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
        runtime: new AgentRuntime({ create: () => localExec }),
        onAgentEvent: (ev) => localEvents.push(ev),
      });
      await compiledLocal.graph.invoke({ input: { task: "Check local" }, output: {}, memory: {}, workingMemory: {} } as never);
      expect(localPromptSent).toContain("CLI_AGENTS_MD_MUST_NOT_BE_IN_STDIN");
      expect(localPromptSent).not.toContain("STUDIO_SKILL_BODY_MUST_NOT_BE_IN_STDIN");
      const localCtx = localEvents.find((e) => e.type === "agent.context_resolved")?.payload as {
        executionMode: string;
        workspaceInstructions: { provenance: string };
        skills: { provenance: string; items: Array<{ slug: string; provenance: string }> };
      };
      expect(localCtx.executionMode).toBe("single_turn");
      expect(localCtx.workspaceInstructions.provenance).toBe("injected_by_studio");
      expect(localCtx.skills.provenance).toBe("not_loaded_by_backend");
      expect(localCtx.skills.items).toEqual([
        expect.objectContaining({ slug: "studio-review", provenance: "not_loaded_by_backend" }),
        expect.objectContaining({ slug: "studio-off", provenance: "disabled" }),
      ]);

      // Explicit single_turn API agent reports not_loaded_by_backend + disabled in skills.items and respects >32 truncation caps
      const manySkills = Array.from({ length: 35 }, (_, i) =>
        createSkillRecord({
          id: `skill_cap_${i}`,
          slug: `cap-skill-${i}`,
          name: `Cap ${i}`,
          description: `Desc ${i}`,
          instructions: `# Body ${i}`,
          tenantId: "org_a",
        }),
      );
      const manyFiles = Array.from({ length: 35 }, (_, i) => ({
        kind: "rules" as const,
        relativePath: `.agents/rules/r${i}.md`,
        sha256: "a".repeat(64),
        byteSize: 100,
        truncated: false,
        previewExcerpt: `# Rule ${i}`,
        discoveredForProviders: ["codex"],
      }));
      const stEvents: AgentExecutionEvent[] = [];
      const stExec = new ApiAgentExecutor(
        () => ({ getModel: () => ({ invoke: async () => new AIMessage({ content: "ok" }) }) as never }),
        undefined,
        { resolve: async () => "test-key" },
      );
      const stAgent = createAgentRecord({
        name: "Single Turn API",
        backend: { type: "api", provider: "openai", model: "gpt-4o" },
        executionMode: "single_turn",
        skills: manySkills.map((s) => s.id),
      });
      for await (const ev of new AgentRuntime({ create: () => stExec }).execute({
        agent: stAgent,
        input: "Single turn",
        runId: "run_st",
        nodeId: "node_st",
        workflowId: "wf_st",
        nodeExecutionMode: "single_turn",
        skillProvenanceItems: manySkills.map((s) => ({
          id: s.id,
          slug: s.slug,
          name: s.name,
          version: s.version,
          provenance: "not_loaded_by_backend",
          source: "studio",
        })),
        workspaceInstructionsProvenance: "injected_by_studio",
        workspaceInstructionFiles: manyFiles,
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
      })) {
        stEvents.push(ev);
      }
      const stCtx = stEvents.find((e) => e.type === "agent.context_resolved")?.payload as {
        executionMode: string;
        workspaceInstructions: { truncated: boolean; files: unknown[] };
        skills: { provenance: string; truncated: boolean; items: unknown[] };
      };
      expect(stCtx.executionMode).toBe("single_turn");
      expect(stCtx.skills.provenance).toBe("not_loaded_by_backend");
      expect(stCtx.skills.truncated).toBe(true);
      expect(stCtx.skills.items).toHaveLength(32);
      expect(stCtx.workspaceInstructions.truncated).toBe(true);
      expect(stCtx.workspaceInstructions.files).toHaveLength(32);
    } finally {
      if (prevSandboxRoot === undefined) delete process.env.SANDBOX_CANONICAL_ROOT;
      else process.env.SANDBOX_CANONICAL_ROOT = prevSandboxRoot;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces deterministic workspace precedence (task -> node -> agent_root -> unbound) and fails closed on cross-tenant node workspaceId", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-prec-"));
    const prevSandboxRoot = process.env.SANDBOX_CANONICAL_ROOT;
    const prevStorageRoot = process.env.STUDIO_WORKSPACE_STORAGE_ROOT;
    process.env.SANDBOX_CANONICAL_ROOT = tmpDir;
    process.env.STUDIO_WORKSPACE_STORAGE_ROOT = tmpDir;
    try {
      const store = new InMemoryStudioStore();
      const orgA = { userId: "u_a", tenantId: "org_a" };
      const orgB = { userId: "u_b", tenantId: "org_b" };
      await store.createOrganizationProfile({ id: "org_a", name: "A", description: "", config: {}, ownerId: "u_a", status: "active", slug: "a", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, orgA);
      await store.createOrganizationProfile({ id: "org_b", name: "B", description: "", config: {}, ownerId: "u_b", status: "active", slug: "b", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, orgB);
      await store.saveProject({ id: "p_a", tenantId: "org_a", name: "PA", nameSource: "manual", description: "", status: "active", settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" }, orgA);
      await store.saveProject({ id: "p_b", tenantId: "org_b", name: "PB", nameSource: "manual", description: "", status: "active", settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_b" }, orgB);
      await store.saveWorkspace({ id: "ws_task", tenantId: "org_a", projectId: "p_a", name: "Task WS", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" }, orgA);
      await store.saveWorkspace({ id: "ws_node", tenantId: "org_a", projectId: "p_a", name: "Node WS", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_a" }, orgA);
      await store.saveWorkspace({ id: "ws_foreign", tenantId: "org_b", projectId: "p_b", name: "Foreign WS", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_b" }, orgB);
      await store.saveTask({ id: "task_with_ws", tenantId: "org_a", projectId: "p_a", workspaceId: "ws_task", title: "T1", description: "", status: "queued", priority: "medium", assignedAgent: null, dependencies: [], output: null, retryCount: 0, paused: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, orgA);
      await store.saveTask({ id: "task_no_ws", tenantId: "org_a", projectId: "p_a", workspaceId: null as unknown as string, title: "T2", description: "", status: "queued", priority: "medium", assignedAgent: null, dependencies: [], output: null, retryCount: 0, paused: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, orgA);

      const agentRootDir = path.join(tmpDir, "agent-root");
      fs.mkdirSync(agentRootDir, { recursive: true });
      fs.writeFileSync(path.join(agentRootDir, "AGENTS.md"), "# Agent Root Fallback");

      const agentWithRoot = createAgentRecord({
        name: "With Root",
        backend: { type: "api", provider: "openai", model: "gpt-4o" },
        executionPolicy: { workspaceRoot: agentRootDir, filesystem: "read", network: false, shell: "restricted" },
      });
      const agentNoRoot = createAgentRecord({
        name: "No Root",
        backend: { type: "api", provider: "openai", model: "gpt-4o" },
      });
      const cred = { tenantId: "org_a", principalId: "u_a" };

      // Tier 1: task workspace beats node workspace and agent root
      const tier1 = await resolveStepSkillsAndWorkspace({
        agent: agentWithRoot,
        nodeConfig: { agentId: agentWithRoot.id, workspaceId: "ws_node", includeWorkspaceInstructions: true },
        options: { studioStore: store, taskId: "task_with_ws", credentialPrincipal: cred },
        runId: "r_t1",
      });
      expect(tier1.workspaceBinding).toEqual({ source: "workspace", workspaceId: "ws_task" });

      // Tier 1b: task with projectId and null workspaceId binds the default project workspace
      const tier1Default = await resolveStepSkillsAndWorkspace({
        agent: agentWithRoot,
        nodeConfig: { agentId: agentWithRoot.id, workspaceId: "ws_node", includeWorkspaceInstructions: true },
        options: { studioStore: store, taskId: "task_no_ws", credentialPrincipal: cred },
        runId: "r_t1b",
      });
      expect(tier1Default.workspaceBinding).toEqual({ source: "workspace", workspaceId: null });

      // Tier 2: direct workflow run (no taskId) binds nodeConfig.workspaceId over agent_root
      const tier2 = await resolveStepSkillsAndWorkspace({
        agent: agentWithRoot,
        nodeConfig: { agentId: agentWithRoot.id, workspaceId: "ws_node", includeWorkspaceInstructions: true },
        options: { studioStore: store, credentialPrincipal: cred },
        runId: "r_t2",
      });
      expect(tier2.workspaceBinding).toEqual({ source: "workspace", workspaceId: "ws_node" });

      // Cross-tenant nodeConfig.workspaceId FAILS CLOSED and NEVER falls through to Tier 3 agent_root
      const foreignRejected = await resolveStepSkillsAndWorkspace({
        agent: agentWithRoot,
        nodeConfig: { agentId: agentWithRoot.id, workspaceId: "ws_foreign", includeWorkspaceInstructions: true },
        options: { studioStore: store, credentialPrincipal: cred },
        runId: "r_foreign",
      });
      expect(foreignRejected.workspaceBinding).toEqual({ source: "unbound", workspaceId: null });
      expect(foreignRejected.workspaceInstructionsText).toBeUndefined();
      expect(foreignRejected.contextWarnings.some((w) => /unavailable|another organization/i.test(w))).toBe(true);

      // Tier 3: agent executionPolicy.workspaceRoot when no task/node workspace is set
      const tier3 = await resolveStepSkillsAndWorkspace({
        agent: agentWithRoot,
        nodeConfig: { agentId: agentWithRoot.id, includeWorkspaceInstructions: true },
        options: { studioStore: store, credentialPrincipal: cred },
        runId: "r_t3",
      });
      expect(tier3.workspaceBinding).toMatchObject({ source: "agent_root" });
      expect(tier3.workspaceInstructionsText).toContain("Agent Root Fallback");

      // Tier 4: unbound when neither workspace nor agent root exists
      const tier4 = await resolveStepSkillsAndWorkspace({
        agent: agentNoRoot,
        nodeConfig: { agentId: agentNoRoot.id, includeWorkspaceInstructions: true },
        options: { studioStore: store, credentialPrincipal: cred },
        runId: "r_t4",
      });
      expect(tier4.workspaceBinding).toEqual({ source: "unbound", workspaceId: null });
    } finally {
      if (prevSandboxRoot === undefined) delete process.env.SANDBOX_CANONICAL_ROOT;
      else process.env.SANDBOX_CANONICAL_ROOT = prevSandboxRoot;
      if (prevStorageRoot === undefined) delete process.env.STUDIO_WORKSPACE_STORAGE_ROOT;
      else process.env.STUDIO_WORKSPACE_STORAGE_ROOT = prevStorageRoot;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves snapshotted skills across human approval pause/resume and validates skills/workspaceId in StepTrialService", async () => {
    const store = new InMemoryStudioStore();
    const orgA = { userId: "u_a", tenantId: "org_a" };
    const orgB = { userId: "u_b", tenantId: "org_b" };
    await store.createOrganizationProfile({ id: "org_a", name: "A", description: "", config: {}, ownerId: "u_a", status: "active", slug: "a", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, orgA);
    await store.createOrganizationProfile({ id: "org_b", name: "B", description: "", config: {}, ownerId: "u_b", status: "active", slug: "b", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, orgB);
    await store.saveProject({ id: "p_b", tenantId: "org_b", name: "PB", nameSource: "manual", description: "", status: "active", settings: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_b" }, orgB);
    await store.saveWorkspace({ id: "ws_b", tenantId: "org_b", projectId: "p_b", name: "WS B", nameSource: "manual", description: "", status: "active", settings: {}, settingsOverrides: {}, effectiveSettings: {}, overriddenKeys: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ownerId: "u_b" }, orgB);

    const skillV1 = createSkillRecord({
      id: "skill_pause",
      slug: "pause-skill",
      name: "Pause Skill",
      description: "v1 desc",
      instructions: "# V1 Body",
      tenantId: "org_a",
      ownerId: "u_a",
      version: 1,
    });
    await store.saveSkill(skillV1, orgA);
    const agent = await store.saveAgent(
      {
        ...createAgentRecord({
          name: "Post Approval Agent",
          backend: { type: "api", provider: "openai", model: "gpt-4o" },
          skills: [skillV1.id],
        }),
        id: "agent_post_apr",
        tenantId: "org_a",
        ownerId: "u_a",
      },
      orgA,
    );

    const inputNode = createNode("input", { x: 0, y: 0 });
    const approvalNode = createNode("approval", { x: 150, y: 0 }, { message: "Continue?", approvalType: "manual", timeoutSeconds: 300 });
    const agentNode = createNode("agent", { x: 300, y: 0 }, { agentId: agent.id });
    const outputNode = createNode("output", { x: 450, y: 0 });
    const wf: WorkflowDefinition = {
      ...createEmptyDefinition(),
      id: "wf_pause_snap",
      nodes: [inputNode, approvalNode, agentNode, outputNode],
      edges: [
        createEdge({ source: inputNode.id, target: approvalNode.id }),
        createEdge({ source: approvalNode.id, target: agentNode.id, kind: "conditional", branchKey: "approved" }),
        createEdge({ source: agentNode.id, target: outputNode.id }),
      ],
      tenantId: "org_a",
      ownerId: "u_a",
    };
    await store.saveWorkflow(wf, orgA);

    const observedPostApprovalSkills: string[] = [];
    const runStore = new RunStore();
    const executor = new RunExecutor(
      runStore,
      {
        execute: async function* (inp) {
          for (const s of inp.authorizedSkills ?? []) {
            observedPostApprovalSkills.push(`${s.slug}@${s.version}:${s.enabled}`);
          }
          yield { type: "agent.completed", timestamp: new Date().toISOString(), agentId: inp.agent.id, nodeId: inp.nodeId, runId: inp.runId, payload: { content: "resumed ok" } };
        },
      },
      undefined,
      undefined,
      undefined,
      new ToolRuntime(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store,
    );
    const principal: RequestPrincipal = {
      userId: "u_a",
      tenantId: "org_a",
      organizationId: "org_a",
      permissions: ["resources.read", "resources.write", "runs.execute"],
      principalKind: "user",
    };

    const runId = executor.start(
      { workflow: wf, agents: [agent], skills: [skillV1], input: {} },
      undefined,
      principal,
    );
    const waitFor = async (predicate: () => boolean) => {
      const start = Date.now();
      while (!predicate()) {
        if (Date.now() - start > 3000) throw new Error("Timed out");
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    await waitFor(() => runStore.get(runId)?.run.status === "waiting_for_human");

    // Mutate and disable the skill in the registry while the run is paused!
    await store.saveSkill({ ...skillV1, enabled: false, version: 2, instructions: "# V2 Mutated" }, orgA);

    const [approval] = runStore.listApprovals(runId);
    executor.resolveApproval(runId, approval!.id, { decision: "approved" });
    await waitFor(() => runStore.get(runId)?.run.status === "completed");
    // Post-approval node STILL sees snapshotted v1 enabled skill
    expect(observedPostApprovalSkills).toEqual(["pause-skill@1:true"]);

    // StepTrialService: forwards org skills on valid trial and rejects cross-tenant workspaceId with 400
    await store.saveSkill(skillV1, orgA);
    let trialSkills: string[] = [];
    const trialOk = await executeStepTrial(
      {
        store: runStore,
        studioStore: store,
        toolRuntime: new ToolRuntime(),
        agentRuntime: {
          execute: async function* (inp) {
            trialSkills = (inp.authorizedSkills ?? []).map((s) => s.slug);
            yield { type: "agent.completed", timestamp: new Date().toISOString(), agentId: inp.agent.id, nodeId: inp.nodeId, runId: inp.runId, payload: { content: "trial done" } };
          },
        },
      },
      { workflowId: wf.id, nodeId: agentNode.id, input: { task: "try" }, confirmLiveSideEffects: true },
      principal,
    );
    expect(trialOk.status).toBe("completed");
    expect(trialSkills).toEqual(["pause-skill"]);

    // Cross-tenant pinned workspaceId fails closed with INVALID_AGENT_NODE_WORKSPACE_ID
    const foreignNode = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id, workspaceId: "ws_b" });
    const badTrialWf: WorkflowDefinition = {
      ...createEmptyDefinition(),
      id: "wf_trial_foreign",
      nodes: [foreignNode],
      edges: [],
      tenantId: "org_a",
      ownerId: "u_a",
    };
    await store.saveWorkflow(badTrialWf, orgA);
    await expect(
      executeStepTrial(
        {
          store: runStore,
          studioStore: store,
          agentRuntime: { execute: async function* () {} },
        },
        { workflowId: badTrialWf.id, nodeId: foreignNode.id, input: {}, confirmLiveSideEffects: true },
        principal,
      ),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_AGENT_NODE_WORKSPACE_ID" });
  });

  it("compiles workflows with immutable skill snapshots and honors AGENTS.md opt-in", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-compile-"));
    try {
      const repoDir = path.join(tmpDir, "repo");
      fs.mkdirSync(repoDir, { recursive: true });
      fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "# Repo Rules\nAlways test.");
      const store = new InMemoryStudioStore();
      const barrier = new SandboxExecutionBarrier({ sandboxRoot: tmpDir, forbiddenPaths: [] });
      const discovery = new WorkspaceInstructionDiscoveryService(store, { barrier });
      const injected = discovery.loadInjectedAgentsMd("agent_root", [{ repositoryName: "Root", rootDir: repoDir, mode: "agent_root" }], "org_a");
      expect(injected.text).toContain("Always test.");

      const skill = createSkillRecord({
        id: "skill_snap",
        slug: "snap-skill",
        name: "Snap Skill",
        description: "Immutable snapshot test",
        instructions: "# Snapshot V1",
        tenantId: "org_a",
        version: 1,
      });
      const agent = {
        ...createAgentRecord({
          name: "API Agent",
          backend: { type: "api", provider: "openai", model: "gpt-4o" },
          systemPrompt: "Role.",
          skills: [skill.id],
        }),
        id: "agent_api",
      };
      const wf: WorkflowDefinition = {
        ...createEmptyDefinition(),
        id: "wf_snap",
        nodes: [
          createNode("input", { x: 0, y: 0 }),
          createNode("agent", { x: 200, y: 0 }, { agentId: agent.id }),
          createNode("output", { x: 400, y: 0 }),
        ],
        edges: [],
      };
      wf.edges = [
        { id: "e1", source: wf.nodes[0].id, target: wf.nodes[1].id, kind: "normal", label: "", branchKey: "" },
        { id: "e2", source: wf.nodes[1].id, target: wf.nodes[2].id, kind: "normal", label: "", branchKey: "" },
      ];
      let seenSkills: string[] = [];
      const compiled = compileWorkflow(wf, [agent], {
        skills: [skill],
        credentialPrincipal: { tenantId: "org_a", principalId: "user_a" },
        runtime: {
          execute: async function* (inp) {
            seenSkills = (inp.authorizedSkills ?? []).map((s) => `${s.slug}@${s.version}`);
            yield { type: "agent.completed", timestamp: new Date().toISOString(), agentId: agent.id, nodeId: inp.nodeId, runId: inp.runId, payload: { content: "ok" } };
          },
        },
      });
      await compiled.graph.invoke({ input: { task: "go" }, output: {}, memory: {}, workingMemory: {} } as never);
      expect(seenSkills).toEqual(["snap-skill@1"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
