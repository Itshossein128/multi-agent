/** @jest-environment jsdom */

import React, { act, type ComponentType } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createAgentRecord,
  createEmptyDefinition,
  createNode,
  createSkillRecord,
  type AgentNodeConfig,
  type RunEvent,
  type WorkspaceInstructionDiscoveryResult,
} from "@multi-agent/types";
import { renderUi, setSelectValue } from "./renderUi";
import { buildNodeExecutionView } from "../apps/web/src/lib/runCanvasProjection";
import { NodeExecutionInspector } from "../apps/web/src/components/workflow/live/NodeExecutionInspector";
import { AgentContextPreviewDrawer } from "../apps/web/src/components/workflow/properties/AgentContextPreviewDrawer";
import { AgentForm } from "../apps/web/src/components/workflow/properties/NodeForms";
import { workflowNodeTypes } from "../apps/web/src/components/workflow/nodes/WorkflowNodes";
import { WorkspaceInstructionsCard } from "../apps/web/src/components/workspaces/WorkspaceInstructionsCard";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";
import { humanizeEventLabel, summarizeEventPreview } from "../apps/web/src/lib/readableAgentText";
import {
  agentWorkspaceInstructionsQueryKey,
  useCachedCliInstructionMatches,
  workspaceInstructionsQueryKey,
} from "../apps/web/src/hooks/useWorkspaceInstructions";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useParams: () => ({}),
}));

jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom" },
}));

describe("US4 & US5 Skills and Workspace Instructions UI", () => {
  it("projects agent.context_resolved and read_skill events cleanly without contaminating streamText", async () => {
    const events: RunEvent[] = [
      {
        id: "ev_1",
        runId: "run_1",
        type: "node.started",
        timestamp: "2026-12-26T10:00:00.000Z",
        nodeId: "node_agent",
        agentId: "agent_1",
        sequence: 1,
        payload: {},
      },
      {
        id: "ev_2",
        runId: "run_1",
        type: "agent.context_resolved",
        timestamp: "2026-12-26T10:00:01.000Z",
        nodeId: "node_agent",
        agentId: "agent_1",
        sequence: 2,
        payload: {
          backendType: "api",
          provider: "openai",
          executionMode: "react",
          workspaceBinding: { source: "workspace", workspaceId: "ws_1" },
          workspaceInstructions: {
            provenance: "injected_by_studio",
            byteSize: 2048,
            tokenCount: 512,
            truncated: false,
            files: [
              {
                kind: "agents_md",
                repositoryId: "repo_1",
                repositoryName: "core",
                relativePath: "AGENTS.md",
                sha256: "abcdef1234567890abcdef1234567890",
                byteSize: 2048,
                provenance: "injected_by_studio",
                discoveredForProviders: ["codex", "agy", "cursor", "grok"],
              },
            ],
          },
          skills: {
            provenance: "available_on_demand",
            catalogByteSize: 180,
            tokenCount: 45,
            truncated: false,
            items: [
              {
                id: "skill_1",
                slug: "security-review",
                name: "Security Review",
                version: 2,
                provenance: "available_on_demand",
                source: "studio",
              },
              {
                id: "skill_2",
                slug: "docs-style",
                name: "Docs Style",
                version: 1,
                provenance: "available_on_demand",
                source: "studio",
              },
            ],
          },
          warnings: [],
        },
      },
      {
        id: "ev_3",
        runId: "run_1",
        type: "tool.completed",
        timestamp: "2026-12-26T10:00:02.000Z",
        nodeId: "node_agent",
        agentId: "agent_1",
        toolId: "studio:read_skill",
        sequence: 3,
        payload: {
          toolId: "studio:read_skill",
          toolName: "read_skill",
          toolCallId: "call_1",
          skill: {
            id: "skill_1",
            slug: "security-review",
            version: 2,
            ok: true,
            byteSize: 1200,
            truncated: false,
          },
        },
      },
      {
        id: "ev_4",
        runId: "run_1",
        type: "agent.completed",
        timestamp: "2026-12-26T10:00:03.000Z",
        nodeId: "node_agent",
        agentId: "agent_1",
        sequence: 4,
        payload: { content: "Final answer." },
      },
    ];

    expect(humanizeEventLabel("agent.context_resolved")).toBe("Context & Skills Resolved");

    // Live view
    const liveView = buildNodeExecutionView("node_agent", { events });
    expect(liveView.streamText).toBe("Final answer.");
    expect(liveView.contextProvenance?.workspaceInstructions.files[0]?.sha256).toBe(
      "abcdef1234567890abcdef1234567890",
    );
    expect(liveView.invokedSkills).toHaveLength(1);
    expect(liveView.invokedSkills[0]?.slug).toBe("security-review");
    expect(liveView.attempts[0]?.contextProvenance).toBeDefined();
    expect(liveView.attempts[0]?.invokedSkills[0]?.slug).toBe("security-review");

    // Replay prefix before read_skill -> skill not yet invoked
    const replayView = buildNodeExecutionView("node_agent", { events: events.slice(0, 2), isHistorical: true });
    expect(replayView.contextProvenance?.skills.items).toHaveLength(2);
    expect(replayView.invokedSkills).toHaveLength(0);

    // Render NodeExecutionInspector in live state
    const mounted = await renderUi(
      <NodeExecutionInspector
        nodeId="node_agent"
        eventsOverride={events}
        onClose={() => {}}
      />,
    );
    try {
      const text = mounted.container.textContent ?? "";
      expect(text).toContain("Active Instructions & Skills");
      expect(text).toContain("AGENTS.md");
      expect(text).toContain("sha256:abcdef12");
      expect(text).toContain("Injected by Studio");
      const invokedEl = mounted.container.querySelector('[data-testid="inspector-skill-security-review"]');
      const unusedEl = mounted.container.querySelector('[data-testid="inspector-skill-docs-style"]');
      expect(invokedEl?.getAttribute("data-skill-invoked")).toBe("true");
      expect(invokedEl?.textContent).toContain("Invoked");
      expect(unusedEl?.getAttribute("data-skill-invoked")).toBe("false");
      expect(unusedEl?.textContent).toContain("Available (unused)");
      // Displays file byteSize
      expect(text).toContain("2.0 KB");
    } finally {
      await mounted.unmount();
    }

    // summarizeEventPreview branches for agent.context_resolved and read_skill tool.*
    expect(summarizeEventPreview(events[1]!)).toContain("injected_by_studio");
    expect(summarizeEventPreview(events[1]!)).toContain("available_on_demand");
    expect(summarizeEventPreview(events[2]!)).toContain("security-review");
  });

  it("isolates multi-attempt provenance, prefers successful read_skill retry, and renders honest CLI/not_loaded_by_backend badges in NodeExecutionInspector", async () => {
    const events: RunEvent[] = [
      // Attempt 1: CLI agent with AGENTS.md (auto_discovered_by_cli) and attached Studio skill (not_loaded_by_backend)
      { id: "a1_1", runId: "r_multi", type: "node.started", timestamp: "2026-12-26T10:00:00Z", nodeId: "n_m", agentId: "a_1", sequence: 1, payload: {} },
      {
        id: "a1_2",
        runId: "r_multi",
        type: "agent.context_resolved",
        timestamp: "2026-12-26T10:00:01Z",
        nodeId: "n_m",
        agentId: "a_1",
        sequence: 2,
        payload: {
          backendType: "cli",
          provider: "codex",
          executionMode: "single_turn",
          workspaceBinding: { source: "workspace", workspaceId: "ws_1" },
          workspaceInstructions: {
            provenance: "auto_discovered_by_cli",
            byteSize: 4096,
            tokenCount: 1024,
            truncated: false,
            files: [{ kind: "agents_md", relativePath: "AGENTS.md", sha256: "1111222233334444", byteSize: 4096, provenance: "auto_discovered_by_cli", discoveredForProviders: ["codex"] }],
          },
          skills: {
            provenance: "not_loaded_by_backend",
            catalogByteSize: 0,
            tokenCount: 0,
            truncated: false,
            items: [{ id: "s_cli", slug: "cli-attached", name: "CLI Attached", version: 1, provenance: "not_loaded_by_backend", source: "studio" }],
          },
          warnings: [],
        },
      },
      { id: "a1_3", runId: "r_multi", type: "agent.completed", timestamp: "2026-12-26T10:00:02Z", nodeId: "n_m", agentId: "a_1", sequence: 3, payload: { content: "Attempt 1" } },
      // Attempt 2: API retry with initial failed read_skill followed by successful read_skill for same slug
      { id: "a2_1", runId: "r_multi", type: "node.retrying", timestamp: "2026-12-26T10:01:00Z", nodeId: "n_m", agentId: "a_1", sequence: 4, payload: { attempt: 2 } },
      {
        id: "a2_2",
        runId: "r_multi",
        type: "agent.context_resolved",
        timestamp: "2026-12-26T10:01:01Z",
        nodeId: "n_m",
        agentId: "a_1",
        sequence: 5,
        payload: {
          backendType: "api",
          provider: "openai",
          executionMode: "react",
          workspaceBinding: { source: "unbound" },
          workspaceInstructions: { provenance: "not_loaded_by_backend", byteSize: 0, tokenCount: 0, truncated: false, files: [] },
          skills: {
            provenance: "available_on_demand",
            catalogByteSize: 120,
            tokenCount: 30,
            truncated: false,
            items: [{ id: "s_retry", slug: "retry-skill", name: "Retry Skill", version: 2, provenance: "available_on_demand", source: "studio" }],
          },
          warnings: [],
        },
      },
      {
        id: "a2_3",
        runId: "r_multi",
        type: "tool.failed",
        timestamp: "2026-12-26T10:01:02Z",
        nodeId: "n_m",
        agentId: "a_1",
        toolId: "studio:read_skill",
        sequence: 6,
        payload: { toolId: "studio:read_skill", toolName: "read_skill", skill: { slug: "retry-skill", ok: false, errorCode: "RESOURCE_UNAVAILABLE" } },
      },
      {
        id: "a2_4",
        runId: "r_multi",
        type: "tool.completed",
        timestamp: "2026-12-26T10:01:03Z",
        nodeId: "n_m",
        agentId: "a_1",
        toolId: "studio:read_skill",
        sequence: 7,
        payload: { toolId: "studio:read_skill", toolName: "read_skill", skill: { id: "s_retry", slug: "retry-skill", version: 2, ok: true, byteSize: 500, truncated: false } },
      },
      { id: "a2_5", runId: "r_multi", type: "agent.completed", timestamp: "2026-12-26T10:01:04Z", nodeId: "n_m", agentId: "a_1", sequence: 8, payload: { content: "Attempt 2" } },
    ];

    const mounted = await renderUi(<NodeExecutionInspector nodeId="n_m" eventsOverride={events} onClose={() => {}} />);
    try {
      // Latest attempt (Attempt 2) shows successful retry-skill (prefers ok: true over earlier failed call)
      const retryEl = mounted.container.querySelector('[data-testid="inspector-skill-retry-skill"]');
      expect(retryEl?.getAttribute("data-skill-invoked")).toBe("true");
      expect(retryEl?.textContent).toContain("Invoked");
      expect(mounted.container.textContent).not.toContain("cli-attached");

      // Switch to Attempt 1 tab -> shows CLI Auto-loaded by Codex + 4.0 KB + Not loaded by backend (NOT "Available (unused)")
      const attempt1Btn = Array.from(mounted.container.querySelectorAll("button")).find((b) =>
        /Attempt 1/i.test(b.textContent ?? ""),
      );
      expect(attempt1Btn).toBeDefined();
      await act(async () => {
        attempt1Btn!.click();
      });
      const text = mounted.container.textContent ?? "";
      expect(text).toContain("Auto-loaded by Codex");
      expect(text).toContain("4.0 KB");
      expect(text).toContain("sha256:11112222");
      const cliSkillEl = mounted.container.querySelector('[data-testid="inspector-skill-cli-attached"]');
      expect(cliSkillEl?.textContent).toContain("Not loaded by backend");
      expect(cliSkillEl?.textContent).not.toContain("Available (unused)");
    } finally {
      await mounted.unmount();
    }
  });

  it("renders WorkflowNodes skill chips with max-4 truncation, muted activeSkills: [], and AGENTS.md badge", async () => {
    const AgentNode = workflowNodeTypes.agent as ComponentType<any>;
    const skills = Array.from({ length: 6 }, (_, i) =>
      createSkillRecord({
        id: `s_chip_${i + 1}`,
        slug: `skill-${i + 1}`,
        name: `Skill ${i + 1}`,
        description: `Desc ${i + 1}`,
        instructions: `# ${i + 1}`,
      }),
    );
    const agent = createAgentRecord({
      name: "Skilled Agent",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      skills: skills.map((s) => s.id),
    });

    // 6 skills -> 4 visible + "+2" overflow + AGENTS.md badge
    const node = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id, includeWorkspaceInstructions: true });
    const mounted = await renderUi(
      <AgentNode
        selected={false}
        data={{
          node,
          agent,
          agentTools: [],
          agentSkills: skills,
          workspaceInstructionsInScope: true,
          issueCount: 0,
        }}
      />,
    );
    try {
      expect(mounted.container.querySelector('[data-testid="agent-node-agents-md-badge"]')?.textContent).toContain("AGENTS.md");
      expect(mounted.container.querySelector('[data-testid="agent-node-skills-overflow"]')?.textContent).toBe("+2");
      expect(mounted.container.querySelector('[data-testid="agent-node-react-badge"]')?.textContent).toBe("ReAct");
    } finally {
      await mounted.unmount();
    }

    // activeSkills: [] renders "Skills off for step" pill and mutes chips
    const offNode = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id, activeSkills: [] });
    const offMounted = await renderUi(
      <AgentNode
        selected={false}
        data={{
          node: offNode,
          agent,
          agentTools: [],
          agentSkills: skills,
          workspaceInstructionsInScope: false,
          issueCount: 0,
        }}
      />,
    );
    try {
      expect(offMounted.container.querySelector('[data-testid="agent-node-skills-off"]')?.textContent).toContain("Skills off for step");
      expect(offMounted.container.querySelectorAll('[data-skill-muted="true"]').length).toBe(4);
    } finally {
      await offMounted.unmount();
    }
  });

  it("keeps AgentForm step-local skill/workspace controls isolated from base AgentRecord and allows clearing stale config", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(["org", "none", "workspaces-list"], [
      { id: "ws_1", name: "Main Workspace" },
      { id: "ws_2", name: "Docs Workspace" },
    ]);

    const s1 = createSkillRecord({ id: "s_f1", slug: "alpha", name: "Alpha", description: "A", instructions: "# A" });
    const s2 = createSkillRecord({ id: "s_f2", slug: "beta", name: "Beta", description: "B", instructions: "# B" });
    const apiAgent = createAgentRecord({
      name: "API Base",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      skills: [s1.id, s2.id],
    });
    const node = createNode("agent", { x: 0, y: 0 }, { agentId: apiAgent.id });
    useWorkflowStore.setState({
      definition: { ...createEmptyDefinition(), nodes: [node] },
      agents: [apiAgent],
      tools: [],
      skills: [s1, s2],
    });

    function Host() {
      const liveNode = useWorkflowStore((s) => s.definition.nodes[0]!);
      return <AgentForm node={liveNode} />;
    }

    const mounted = await renderUi(
      <QueryClientProvider client={queryClient}>
        <Host />
      </QueryClientProvider>,
    );
    try {
      // Switch Active skills to "empty" -> updates node config, base agent untouched
      const skillsMode = mounted.container.querySelector('[data-testid="step-active-skills-mode"]') as HTMLSelectElement;
      await setSelectValue(skillsMode, "empty");
      expect((useWorkflowStore.getState().definition.nodes[0]!.config as AgentNodeConfig).activeSkills).toEqual([]);
      expect(useWorkflowStore.getState().agents[0]!.skills).toEqual([s1.id, s2.id]);

      // Toggle Include workspace AGENTS.md & choose workspace in select dropdown
      const wsCheck = mounted.container.querySelector('[data-testid="step-include-workspace-instructions"]') as HTMLInputElement;
      await act(async () => {
        wsCheck.click();
      });
      const wsSelect = mounted.container.querySelector('[data-testid="step-workspace-id"]') as HTMLSelectElement;
      expect(wsSelect.tagName).toBe("SELECT");
      expect(wsSelect.textContent).toContain("Use run/task workspace or agent root");
      expect(wsSelect.textContent).toContain("Main Workspace");
      await setSelectValue(wsSelect, "ws_1");
      expect((useWorkflowStore.getState().definition.nodes[0]!.config as AgentNodeConfig).includeWorkspaceInstructions).toBe(true);
      expect((useWorkflowStore.getState().definition.nodes[0]!.config as AgentNodeConfig).workspaceId).toBe("ws_1");
      // Base agent still unmodified
      expect(useWorkflowStore.getState().agents[0]!.skills).toEqual([s1.id, s2.id]);
    } finally {
      await mounted.unmount();
    }

    // Swapping to a CLI agent with 0 skills while node retains stale activeSkills + includeWorkspaceInstructions: true lets user clear both
    const cliAgent = createAgentRecord({
      name: "CLI Base",
      backend: { type: "cli", provider: "codex" },
      skills: [],
    });
    const staleNode = createNode("agent", { x: 0, y: 0 }, {
      agentId: cliAgent.id,
      activeSkills: [s1.id],
      includeWorkspaceInstructions: true,
    });
    useWorkflowStore.setState({
      definition: { ...createEmptyDefinition(), nodes: [staleNode] },
      agents: [cliAgent],
      tools: [],
      skills: [s1],
    });
    const staleMounted = await renderUi(
      <QueryClientProvider client={queryClient}>
        <Host />
      </QueryClientProvider>,
    );
    try {
      expect(staleMounted.container.querySelector('[data-testid="step-active-skills-mode"]')).not.toBeNull();
      expect(staleMounted.container.textContent).toContain("not attached to linked agent");
      const clearCliBtn = staleMounted.container.querySelector('[data-testid="clear-cli-workspace-instructions"]') as HTMLButtonElement;
      expect(clearCliBtn).not.toBeNull();
      await act(async () => {
        clearCliBtn.click();
      });
      expect((useWorkflowStore.getState().definition.nodes[0]!.config as AgentNodeConfig).includeWorkspaceInstructions).toBeUndefined();
    } finally {
      await staleMounted.unmount();
    }
  });

  it("renders WorkspaceInstructionsCard with multi-repo grouping, provider badges, warnings, and on-demand full file read", async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/instructions/file")) {
        return {
          ok: true,
          json: async () => ({ file: { content: "# Full AGENTS.md content (redacted)", truncated: false } }),
        } as Response;
      }
      return {
        ok: true,
        json: async (): Promise<WorkspaceInstructionDiscoveryResult> => ({
          source: "workspace",
          workspaceId: "ws_card_1",
          repositories: [
            {
              repositoryId: "repo_1",
              repositoryName: "web-app",
              branch: "main",
              availability: "ready",
              warnings: [],
              files: [
                {
                  kind: "skill",
                  repositoryId: "repo_1",
                  repositoryName: "web-app",
                  relativePath: ".agents/skills/db-check/SKILL.md",
                  title: "DB Check",
                  description: "Check SQL indexes",
                  byteSize: 512,
                  sha256: "deadbeef1234567890",
                  truncated: false,
                  previewExcerpt: "# DB Check excerpt",
                  discoveredForProviders: ["codex", "agy"],
                  warnings: ["Frontmatter missing closing delimiter; using folder name fallback."],
                },
              ],
            },
          ],
          files: [],
          truncatedByCaps: false,
          warnings: [],
        }),
      } as Response;
    }) as typeof fetch;

    const mounted = await renderUi(<WorkspaceInstructionsCard workspaceId="ws_card_1" />);
    try {
      await act(async () => {
        await Promise.resolve();
      });
      const text = mounted.container.textContent ?? "";
      expect(text).toContain("web-app");
      expect(text).toContain("Repo Skill");
      expect(text).toContain("sha256:deadbeef");
      expect(text).toContain("Codex");
      expect(text).toContain("Antigravity");
      expect(mounted.container.querySelector('[data-testid="workspace-instruction-file-warnings"]')?.textContent).toContain("Frontmatter");

      // Expand preview and click "Load full file"
      const expandBtn = Array.from(mounted.container.querySelectorAll("button")).find((b) =>
        (b.textContent ?? "").includes("SKILL.md"),
      )!;
      await act(async () => {
        expandBtn.click();
      });
      expect(mounted.container.textContent).toContain("# DB Check excerpt");

      const loadFullBtn = Array.from(mounted.container.querySelectorAll("button")).find((b) =>
        /Load full file/i.test(b.textContent ?? ""),
      )!;
      await act(async () => {
        loadFullBtn.click();
        await Promise.resolve();
      });
      expect(mounted.container.textContent).toContain("# Full AGENTS.md content (redacted)");
    } finally {
      globalThis.fetch = prevFetch;
      await mounted.unmount();
    }
  });

  it("renders AgentContextPreviewDrawer offline with Layer 2 skills provenance badges", async () => {
    const skill = createSkillRecord({
      id: "skill_ui_1",
      slug: "rls-check",
      name: "RLS Check",
      description: "Verify tenant policies",
      instructions: "# RLS Check\nFull body",
      version: 1,
    });
    const agent = createAgentRecord({
      name: "API Reviewer",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "Base role prompt.",
      skills: [skill.id],
    });
    const node = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id, activeTools: [] });
    const definition = { ...createEmptyDefinition(), nodes: [node] };

    useWorkflowStore.setState({
      definition,
      agents: [agent],
      tools: [],
      skills: [skill],
    });

    const mounted = await renderUi(<AgentContextPreviewDrawer node={node} />);
    try {
      const toggle = mounted.container.querySelector('[data-testid="toggle-context-preview"]') as HTMLButtonElement;
      await act(async () => {
        toggle.click();
      });
      const badge = mounted.container.querySelector('[data-testid="preview-provenance-available_skills"]');
      expect(badge?.textContent).toContain("On-demand via read_skill");
    } finally {
      await mounted.unmount();
    }
  });

  it("lazily merges cached Layer 3 discovery in AgentContextPreviewDrawer and filters CLI provider matches", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wsResult: WorkspaceInstructionDiscoveryResult = {
      source: "workspace",
      workspaceId: "ws_cached_1",
      repositories: [],
      files: [
        {
          kind: "agents_md",
          relativePath: "AGENTS.md",
          byteSize: 2048,
          sha256: "1234567890abcdef1234567890abcdef",
          truncated: false,
          previewExcerpt: "# Agents",
          discoveredForProviders: ["codex", "agy", "cursor", "grok"],
        },
      ],
      truncatedByCaps: false,
      warnings: [],
    };
    queryClient.setQueryData(workspaceInstructionsQueryKey("ws_cached_1"), wsResult);
    queryClient.setQueryData(agentWorkspaceInstructionsQueryKey("agent_claude"), {
      source: "agent_root",
      repositories: [],
      files: wsResult.files,
      truncatedByCaps: false,
      warnings: [],
    } satisfies WorkspaceInstructionDiscoveryResult);

    const apiAgent = createAgentRecord({
      name: "API Opt-In",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "Role.",
    });
    const node = createNode("agent", { x: 0, y: 0 }, {
      agentId: apiAgent.id,
      includeWorkspaceInstructions: true,
      workspaceId: "ws_cached_1",
    });
    useWorkflowStore.setState({
      definition: { ...createEmptyDefinition(), nodes: [node] },
      agents: [apiAgent],
      tools: [],
      skills: [],
    });

    const mounted = await renderUi(
      <QueryClientProvider client={queryClient}>
        <AgentContextPreviewDrawer node={node} />
      </QueryClientProvider>,
    );
    try {
      const toggle = mounted.container.querySelector('[data-testid="toggle-context-preview"]') as HTMLButtonElement;
      await act(async () => {
        toggle.click();
      });
      const wsBadge = mounted.container.querySelector('[data-testid="preview-provenance-workspace_instructions"]');
      expect(wsBadge?.textContent).toContain("Injected by Studio");
      expect(mounted.container.textContent).toContain("# Agents");
    } finally {
      await mounted.unmount();
    }

    // Verify per-skill chips show both enabled and disabled skills simultaneously in AgentContextPreviewDrawer
    const enabledSk = createSkillRecord({ id: "s_en", slug: "en-skill", name: "Enabled Skill", description: "On", instructions: "# On" });
    const disabledSk = createSkillRecord({ id: "s_dis", slug: "dis-skill", name: "Disabled Skill", description: "Off", instructions: "# Off", enabled: false });
    const multiSkillAgent = createAgentRecord({
      name: "Multi Skill",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      skills: [enabledSk.id, disabledSk.id],
    });
    const multiSkillNode = createNode("agent", { x: 0, y: 0 }, { agentId: multiSkillAgent.id });
    useWorkflowStore.setState({
      definition: { ...createEmptyDefinition(), nodes: [multiSkillNode] },
      agents: [multiSkillAgent],
      tools: [],
      skills: [enabledSk, disabledSk],
    });
    const chipsMounted = await renderUi(
      <QueryClientProvider client={queryClient}>
        <AgentContextPreviewDrawer node={multiSkillNode} />
      </QueryClientProvider>,
    );
    try {
      const toggle = chipsMounted.container.querySelector('[data-testid="toggle-context-preview"]') as HTMLButtonElement;
      await act(async () => {
        toggle.click();
      });
      const chipsRow = chipsMounted.container.querySelector('[data-testid="context-preview-skills-chips"]');
      expect(chipsRow?.textContent).toContain("Enabled Skill");
      expect(chipsRow?.textContent).toContain("On-demand");
      expect(chipsRow?.textContent).toContain("Disabled Skill");
      expect(chipsRow?.textContent).toContain("Disabled");
    } finally {
      await chipsMounted.unmount();
    }

    // Verify shared CLI cache matching excludes mismatched provider (claude-code on AGENTS.md-only root)
    let observedMatches: ReadonlyMap<string, boolean> = new Map();
    function Probe() {
      observedMatches = useCachedCliInstructionMatches(
        [
          { nodeId: "n_codex", agentId: "agent_codex", provider: "codex", workspaceId: "ws_cached_1", hasAgentRoot: false },
          { nodeId: "n_claude", agentId: "agent_claude", provider: "claude-code", workspaceId: null, hasAgentRoot: true },
        ],
        { prefetch: false },
      );
      return null;
    }
    const probeMounted = await renderUi(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
    try {
      expect(observedMatches.get("n_codex")).toBe(true);
      expect(observedMatches.get("n_claude")).toBe(false);
    } finally {
      await probeMounted.unmount();
    }
  });
});
