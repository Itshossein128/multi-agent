/** @jest-environment jsdom */
import { act } from "react";
import {
  createEmptyDefinition,
  createNode,
  type AgentNodeConfig,
  type AgentRecord,
  type ToolRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { AgentForm } from "../apps/web/src/components/workflow/properties/NodeForms";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";
import { renderUi } from "./renderUi";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/pga${path}`,
  useOptionalOrg: () => ({ org: { id: "org-1" } }),
}));

const NOW = "2026-12-21T00:00:00.000Z";

function makeFixture(): {
  definition: WorkflowDefinition;
  agents: AgentRecord[];
  tools: ToolRecord[];
  agentNodeId: string;
} {
  const agentNode = createNode("agent", { x: 0, y: 120 }, { agentId: "ag-1" });
  (agentNode.config as AgentNodeConfig).taskInstruction = "Draft the technical summary.";
  (agentNode.config as AgentNodeConfig).sessionMode = "node";
  (agentNode.config as AgentNodeConfig).resumePromptMode = "delta";

  const definition: WorkflowDefinition = {
    ...createEmptyDefinition(),
    nodes: [agentNode],
    edges: [],
  };

  const agents: AgentRecord[] = [
    {
      id: "ag-1",
      name: "Architect",
      description: "",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "You are a principal architect.",
      tools: ["t1", "t2"],
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
  ];
  const tools: ToolRecord[] = [
    {
      id: "t1",
      name: "Code Search",
      description: "Search code",
      category: "function",
      inputSchema: {},
      outputSchema: {},
      configuration: {},
      impact: "read-only",
      enabled: true,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
    {
      id: "t2",
      name: "MCP Repo",
      description: "Repo MCP",
      category: "mcp",
      inputSchema: {},
      outputSchema: {},
      configuration: { server: "repo", tool: "read_file" },
      impact: "read-only",
      enabled: true,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
  ];
  return { definition, agents, tools, agentNodeId: agentNode.id };
}

describe("AgentContextPreviewDrawer UI", () => {
  test("toggles drawer, renders 8 priority sections, switches First Visit vs Resume, updates live, and copies safely", async () => {
    const { definition, agents, tools, agentNodeId } = makeFixture();
    const writeText = jest.fn(async (_text: string) => {});
    Object.assign(navigator, { clipboard: { writeText } });

    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition,
      agents,
      tools,
      loadState: "ready",
    });

    const AgentFormHost = () => {
      const node = useWorkflowStore((s) => s.definition.nodes.find((n) => n.id === agentNodeId)!);
      return <AgentForm node={node} />;
    };

    const view = await renderUi(<AgentFormHost />);
    const toggleBtn = view.container.querySelector('[data-testid="toggle-context-preview"]') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      toggleBtn.click();
    });
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");

    const drawer = view.container.querySelector('[data-testid="agent-context-preview-drawer"]')!;
    expect(drawer.textContent).toContain("Conservative UTF-8 estimate");
    expect(drawer.textContent).toContain("Base System Prompt");
    expect(drawer.textContent).toContain("Step Instructions");
    expect(drawer.textContent).toContain("Active Tool Subset");
    expect(drawer.textContent).toContain("Output Contract Requirements");

    // Switch to Loop Continuation (Resume) via click and back via ArrowLeft keyboard navigation
    const firstTab = view.container.querySelector('[data-testid="context-preview-visit-first"]') as HTMLButtonElement;
    const resumeTab = view.container.querySelector('[data-testid="context-preview-visit-resume"]') as HTMLButtonElement;
    expect(resumeTab).not.toBeNull();
    await act(async () => {
      resumeTab.click();
    });
    expect(drawer.textContent).toContain("Retained in active session");
    await act(async () => {
      resumeTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(firstTab.getAttribute("aria-selected")).toBe("true");
    await act(async () => {
      firstTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(resumeTab.getAttribute("aria-selected")).toBe("true");
    expect(drawer.textContent).toContain("Retained in active session");

    // Live draft edit updates preview immediately
    act(() => {
      useWorkflowStore.getState().updateNodeConfig(agentNodeId, {
        taskInstruction: "Updated live instruction for verification.",
      });
    });
    expect(drawer.textContent).toContain("Updated live instruction for verification.");

    // Copy preview
    const copyBtn = view.container.querySelector('[data-testid="copy-context-preview"]') as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]![0]).toContain("Updated live instruction for verification.");
    expect(view.container.querySelector('[aria-live="polite"]')?.textContent).toContain("Copied");

    // Stateless mode hides First Visit / Resume tablist
    act(() => {
      useWorkflowStore.getState().updateNodeConfig(agentNodeId, { sessionMode: undefined });
    });
    expect(view.container.querySelector('[data-testid="context-preview-visit-resume"]')).toBeNull();

    await view.unmount();
  });

  test("filters foreign-tenant agents and tools out of getNodeLabel in AgentContextPreviewDrawer", async () => {
    const { definition, agents, tools, agentNodeId } = makeFixture();
    const foreignAgent: AgentRecord = {
      ...agents[0]!,
      id: "ag-foreign-tenant",
      name: "Secret Foreign Corp Agent",
      tenantId: "org-other",
    };
    const foreignNode = createNode("agent", { x: 0, y: 0 }, { agentId: foreignAgent.id });
    const targetNode = definition.nodes[0]!;
    (targetNode.config as AgentNodeConfig).nodeResultIds = [foreignNode.id];
    const defWithForeign: WorkflowDefinition = {
      ...definition,
      nodes: [foreignNode, targetNode],
      edges: [
        {
          id: "e-foreign-target",
          source: foreignNode.id,
          target: targetNode.id,
          kind: "normal",
          branchKey: "",
          label: "",
        },
      ],
    };

    const writeText = jest.fn(async (_text: string) => {});
    Object.assign(navigator, { clipboard: { writeText } });
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition: defWithForeign,
      agents: [...agents, foreignAgent],
      tools,
      loadState: "ready",
    });

    const view = await renderUi(<AgentForm node={targetNode} />);
    const toggleBtn = view.container.querySelector('[data-testid="toggle-context-preview"]') as HTMLButtonElement;
    await act(async () => {
      toggleBtn.click();
    });
    const drawer = view.container.querySelector('[data-testid="agent-context-preview-drawer"]')!;
    expect(drawer.textContent).not.toContain("Secret Foreign Corp Agent");

    const copyBtn = view.container.querySelector('[data-testid="copy-context-preview"]') as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
    });
    expect(writeText.mock.calls[0]![0]).not.toContain("Secret Foreign Corp Agent");

    await view.unmount();
  });
});
