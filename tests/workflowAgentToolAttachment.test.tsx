/**
 * @jest-environment jsdom
 */
import React, { act, type ComponentType } from "react";
import {
  createAgentRecord,
  createEmptyDefinition,
  createNode,
  createToolRecord,
  type AgentNodeConfig,
} from "@multi-agent/types";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";
import { workflowService } from "../apps/web/src/services/workflowService";
import { workflowNodeTypes } from "../apps/web/src/components/workflow/nodes/WorkflowNodes";
import {
  FlowCanvas,
  PALETTE_MCP_SERVER_MIME,
  PALETTE_TOOL_MIME,
} from "../apps/web/src/components/workflow/FlowCanvas";
import { NodePalette } from "../apps/web/src/components/workflow/NodePalette";
import { AgentForm, ToolForm } from "../apps/web/src/components/workflow/properties/NodeForms";
import { renderUi, setInputValue } from "./renderUi";

let capturedFlowProps: any = null;

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useParams: () => ({}),
}));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: any) => (
    <a href={typeof href === "string" ? href : String(href)} {...rest}>
      {children}
    </a>
  ),
}));

jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom" },
  Background: () => null,
  BackgroundVariant: { Dots: "dots" },
  Controls: () => null,
  MiniMap: () => null,
  MarkerType: { ArrowClosed: "arrow" },
  ReactFlow: (props: any) => {
    capturedFlowProps = props;
    return (
      <div data-testid="mock-react-flow">
        {(props.nodes ?? []).map((n: any) => (
          <div key={n.id} data-id={n.id} data-node-type={n.type} />
        ))}
      </div>
    );
  },
  useReactFlow: () => ({
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x, y }),
    getNodes: () => capturedFlowProps?.nodes ?? [],
  }),
}));

jest.mock("../apps/web/src/components/workflow/edges/WorkflowEdge", () => ({
  workflowEdgeTypes: {},
}));

function makeDragEvent(
  type: "dragover" | "drop",
  options: {
    clientX?: number;
    clientY?: number;
    data?: Record<string, string>;
  } = {}
) {
  const data = options.data ?? {};
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    clientX: number;
    clientY: number;
    dataTransfer: {
      types: string[];
      dropEffect: string;
      getData: (mime: string) => string;
    };
  };
  Object.defineProperty(event, "clientX", { value: options.clientX ?? 0 });
  Object.defineProperty(event, "clientY", { value: options.clientY ?? 0 });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: Object.keys(data),
      dropEffect: "none",
      getData: (mime: string) => data[mime] ?? "",
    },
  });
  return event;
}

describe("Agent–Tool & MCP canvas attachment UX", () => {
  const mcpGithubIssue = {
    ...createToolRecord({
      name: "Create Issue",
      category: "mcp",
      configuration: { server: "github", tool: "create_issue" },
    }),
    id: "tool_gh_issue",
  };
  const mcpGithubPr = {
    ...createToolRecord({
      name: "List PRs",
      category: "mcp",
      configuration: { server: "github", tool: "list_prs" },
    }),
    id: "tool_gh_pr",
  };
  const mcpSlackPost = {
    ...createToolRecord({
      name: "Post Message",
      category: "mcp",
      configuration: { server: "slack", tool: "post_message" },
    }),
    id: "tool_slack_post",
  };
  const regularSearch = {
    ...createToolRecord({
      name: "Web Search",
      category: "search",
    }),
    id: "tool_search",
  };
  const regularDb = {
    ...createToolRecord({
      name: "Query DB",
      category: "database",
    }),
    id: "tool_db",
  };
  const regularHttp = {
    ...createToolRecord({
      name: "Fetch URL",
      category: "http",
    }),
    id: "tool_http",
  };
  const regularFile = {
    ...createToolRecord({
      name: "Read File",
      category: "file",
    }),
    id: "tool_file",
  };

  let updateAgentSpy: jest.SpyInstance;
  let updateToolSpy: jest.SpyInstance;

  beforeEach(() => {
    capturedFlowProps = null;
    updateAgentSpy = jest
      .spyOn(workflowService, "updateAgent")
      .mockImplementation(async (id, patch) => ({
        ...createAgentRecord({ name: "Saved" }),
        ...patch,
        id,
      }));
    updateToolSpy = jest
      .spyOn(workflowService, "updateTool")
      .mockImplementation(async (id, patch) => ({
        ...createToolRecord({ name: "Saved" }),
        ...patch,
        id,
      }));
  });

  afterEach(() => {
    updateAgentSpy.mockRestore();
    updateToolSpy.mockRestore();
  });

  describe("useWorkflowStore agent-tool assignment actions", () => {
    test("assignToolToAgent and assignToolsToAgent merge unique tools, persist, and sync subset activeTools", () => {
      const agent = {
        ...createAgentRecord({ name: "Planner", model: "gpt-4o" }),
        id: "agent_1",
        tools: [regularSearch.id],
      };
      const subsetNode = {
        ...createNode("agent", { x: 100, y: 100 }, { agentId: agent.id }),
        config: { agentId: agent.id, activeTools: [regularSearch.id] } as AgentNodeConfig,
      };
      const emptyNode = {
        ...createNode("agent", { x: 350, y: 100 }, { agentId: agent.id }),
        config: { agentId: agent.id, activeTools: [] } as AgentNodeConfig,
      };

      useWorkflowStore.setState({
        ...useWorkflowStore.getInitialState(),
        definition: {
          ...createEmptyDefinition("Assign test"),
          nodes: [subsetNode, emptyNode],
          edges: [],
        },
        agents: [agent],
        tools: [regularSearch, regularDb, mcpGithubIssue, mcpGithubPr],
        loadState: "ready",
      });

      useWorkflowStore.getState().assignToolToAgent(agent.id, regularDb.id, subsetNode.id);
      expect(useWorkflowStore.getState().agents[0].tools).toEqual([regularSearch.id, regularDb.id]);
      expect(
        (useWorkflowStore.getState().definition.nodes[0].config as AgentNodeConfig).activeTools
      ).toEqual([regularSearch.id, regularDb.id]);
      expect(
        (useWorkflowStore.getState().definition.nodes[1].config as AgentNodeConfig).activeTools
      ).toEqual([]);
      expect(updateAgentSpy).toHaveBeenCalledWith(
        agent.id,
        expect.objectContaining({ tools: [regularSearch.id, regularDb.id] })
      );

      // Deduplication + batch MCP server assignment
      useWorkflowStore
        .getState()
        .assignToolsToAgent(agent.id, [regularDb.id, mcpGithubIssue.id, mcpGithubPr.id], subsetNode.id);
      expect(useWorkflowStore.getState().agents[0].tools).toEqual([
        regularSearch.id,
        regularDb.id,
        mcpGithubIssue.id,
        mcpGithubPr.id,
      ]);
      expect(
        (useWorkflowStore.getState().definition.nodes[0].config as AgentNodeConfig).activeTools
      ).toEqual([regularSearch.id, regularDb.id, mcpGithubIssue.id, mcpGithubPr.id]);
    });

    test("unassignToolFromAgent removes tool from agent.tools and linked nodes activeTools", () => {
      const agent = {
        ...createAgentRecord({ name: "Planner", model: "gpt-4o" }),
        id: "agent_1",
        tools: [regularSearch.id, regularDb.id],
      };
      const nodeA = {
        ...createNode("agent", { x: 0, y: 0 }, { agentId: agent.id }),
        config: { agentId: agent.id, activeTools: [regularSearch.id, regularDb.id] } as AgentNodeConfig,
      };
      const nodeB = {
        ...createNode("agent", { x: 200, y: 0 }, { agentId: agent.id }),
        config: { agentId: agent.id } as AgentNodeConfig,
      };

      useWorkflowStore.setState({
        ...useWorkflowStore.getInitialState(),
        definition: { ...createEmptyDefinition("Unassign test"), nodes: [nodeA, nodeB], edges: [] },
        agents: [agent],
        tools: [regularSearch, regularDb],
        loadState: "ready",
      });

      useWorkflowStore.getState().unassignToolFromAgent(agent.id, regularDb.id);
      expect(useWorkflowStore.getState().agents[0].tools).toEqual([regularSearch.id]);
      expect(
        (useWorkflowStore.getState().definition.nodes[0].config as AgentNodeConfig).activeTools
      ).toEqual([regularSearch.id]);
      expect(
        (useWorkflowStore.getState().definition.nodes[1].config as AgentNodeConfig).activeTools
      ).toBeUndefined();
      expect(updateAgentSpy).toHaveBeenCalledWith(
        agent.id,
        expect.objectContaining({ tools: [regularSearch.id] })
      );
    });
  });

  describe("WorkflowNodes AgentNodeComponent & ToolNodeComponent", () => {
    const AgentNode = workflowNodeTypes.agent as ComponentType<any>;
    const ToolNode = workflowNodeTypes.tool as ComponentType<any>;

    test("AgentNodeComponent renders MCP server badge, regular tools, overflow cap, activeTools dimming, and drop hint", async () => {
      const agent = {
        ...createAgentRecord({ name: "Researcher", model: "gpt-4o" }),
        id: "agent_1",
        systemPrompt: "Research carefully.",
        tools: [
          mcpGithubIssue.id,
          mcpGithubPr.id,
          mcpSlackPost.id,
          regularSearch.id,
          regularDb.id,
          regularHttp.id,
        ],
      };
      const allTools = [mcpGithubIssue, mcpGithubPr, mcpSlackPost, regularSearch, regularDb, regularHttp];
      const node = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id });

      // Inherit all tools + drop target highlight
      const view = await renderUi(
        <AgentNode
          selected={false}
          data={{
            node,
            agent,
            agentTools: allTools,
            isToolDropTarget: true,
            issueCount: 0,
          }}
        />
      );
      const tray = view.container.querySelector('[data-testid="agent-node-tools-tray"]');
      expect(tray).not.toBeNull();
      expect(tray?.textContent).toContain("MCP: github (2)");
      expect(tray?.textContent).toContain("MCP: slack");
      expect(tray?.textContent).toContain("Web Search");
      expect(tray?.textContent).toContain("Query DB");
      // 5 chips total (github, slack, Web Search, Query DB, Fetch URL) -> 4 visible + "+1"
      expect(tray?.textContent).toContain("+1");
      expect(view.container.querySelector('[data-testid="agent-node-drop-hint"]')?.textContent).toContain(
        "Drop to attach to agent"
      );
      expect(view.container.firstElementChild?.className).toContain("ring-amber-400");

      // Subset activeTools mode dims inactive chips and updates subtitle
      const subsetNode = {
        ...node,
        config: { agentId: agent.id, activeTools: [regularSearch.id] } as AgentNodeConfig,
      };
      await view.rerender(
        <AgentNode
          selected={false}
          data={{
            node: subsetNode,
            agent: { ...agent, tools: [mcpGithubIssue.id, regularSearch.id] },
            agentTools: [mcpGithubIssue, regularSearch],
            issueCount: 0,
          }}
        />
      );
      expect(view.container.textContent).toContain("1/2 tools");
      const mutedChips = view.container.querySelectorAll('[data-tool-muted="true"]');
      expect(mutedChips).toHaveLength(1);
      expect(mutedChips[0].textContent).toContain("MCP: github");

      // Empty activeTools mode shows "Tools off for step"
      const emptyNode = {
        ...node,
        config: { agentId: agent.id, activeTools: [] } as AgentNodeConfig,
      };
      await view.rerender(
        <AgentNode
          selected={false}
          data={{
            node: emptyNode,
            agent: { ...agent, tools: [regularSearch.id] },
            agentTools: [regularSearch],
            issueCount: 0,
          }}
        />
      );
      expect(view.container.textContent).toContain("0/1 tools");
      expect(view.container.querySelector('[data-testid="agent-node-tools-off"]')?.textContent).toContain(
        "Tools off for step"
      );
      await view.unmount();
    });

    test("ToolNodeComponent renders Deterministic · no LLM badge and concise MCP server/tool info", async () => {
      const node = createNode("tool", { x: 0, y: 0 }, { toolId: mcpGithubIssue.id });
      const view = await renderUi(
        <ToolNode
          selected={false}
          data={{
            node,
            tool: mcpGithubIssue,
            issueCount: 0,
          }}
        />
      );
      expect(view.container.textContent).toContain("Create Issue");
      expect(view.container.textContent).toContain("MCP · github/create_issue");
      expect(
        view.container.querySelector('[data-testid="tool-node-deterministic-badge"]')?.textContent
      ).toContain("Deterministic · no LLM");
      await view.unmount();
    });
  });

  describe("NodePalette MCP Servers & Agent-first Tools", () => {
    test("groups MCP servers by alias, attaches MCP server and tools to selected Agent, and adds deterministic step via + Step", async () => {
      const agent = {
        ...createAgentRecord({ name: "Ops Agent", model: "gpt-4o" }),
        id: "agent_ops",
        tools: [],
      };
      const agentNode = createNode("agent", { x: 100, y: 100 }, { agentId: agent.id });

      useWorkflowStore.setState({
        ...useWorkflowStore.getInitialState(),
        definition: {
          ...createEmptyDefinition("Palette test"),
          nodes: [agentNode],
          edges: [],
        },
        agents: [agent],
        tools: [mcpGithubIssue, mcpGithubPr, mcpSlackPost, regularSearch, regularFile],
        selectedNodeIds: [agentNode.id],
        loadState: "ready",
      });

      const view = await renderUi(<NodePalette />);

      // MCP servers grouped by alias
      const ghCard = view.container.querySelector('[data-testid="palette-mcp-server-github"]');
      const slackCard = view.container.querySelector('[data-testid="palette-mcp-server-slack"]');
      expect(ghCard).not.toBeNull();
      expect(slackCard).not.toBeNull();
      expect(ghCard?.textContent).toContain("github");
      expect(ghCard?.textContent).toContain("2");

      // Attach entire github MCP server to selected Agent
      const attachGh = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="attach-mcp-server-github"]'
      )!;
      expect(attachGh.textContent).toContain("Attach");
      await act(async () => {
        attachGh.click();
      });
      expect(useWorkflowStore.getState().agents[0].tools).toEqual([
        mcpGithubIssue.id,
        mcpGithubPr.id,
      ]);

      // Attach regular tool by clicking it when Agent is selected
      const toolsSection = view.container.querySelector('[data-testid="palette-tools-section"]')!;
      const webSearchBtn = Array.from(toolsSection.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Web Search")
      )!;
      await act(async () => {
        webSearchBtn.click();
      });
      expect(useWorkflowStore.getState().agents[0].tools).toContain(regularSearch.id);
      // Clicking again detaches it
      await act(async () => {
        webSearchBtn.click();
      });
      expect(useWorkflowStore.getState().agents[0].tools).not.toContain(regularSearch.id);

      // Explicit + Step button adds a deterministic tool node
      const stepBtn = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Add Web Search as deterministic step"]'
      )!;
      await act(async () => {
        stepBtn.click();
      });
      const nodes = useWorkflowStore.getState().definition.nodes;
      expect(nodes).toHaveLength(2);
      expect(nodes[1].type).toBe("tool");
      expect((nodes[1].config as { toolId: string }).toolId).toBe(regularSearch.id);

      await view.unmount();
    });
  });

  describe("FlowCanvas drag-and-drop onto Agent node vs empty canvas", () => {
    test("dropping a tool or MCP server onto an Agent node attaches without spawning Tool nodes; dropping onto empty canvas creates Tool node", async () => {
      const agent = {
        ...createAgentRecord({ name: "Builder", model: "gpt-4o" }),
        id: "agent_builder",
        tools: [],
      };
      const agentNode = createNode("agent", { x: 100, y: 100 }, { agentId: agent.id });

      useWorkflowStore.setState({
        ...useWorkflowStore.getInitialState(),
        definition: {
          ...createEmptyDefinition("Canvas drop test"),
          nodes: [agentNode],
          edges: [],
        },
        agents: [agent],
        tools: [mcpGithubIssue, mcpGithubPr, regularSearch],
        loadState: "ready",
      });

      const view = await renderUi(<FlowCanvas />);
      const canvasEl = view.container.firstElementChild as HTMLDivElement;
      const agentDomEl = view.container.querySelector(`[data-id="${agentNode.id}"]`) as HTMLElement;

      // DragOver over Agent node highlights it as drop target
      await act(async () => {
        agentDomEl.dispatchEvent(
          makeDragEvent("dragover", {
            clientX: 150,
            clientY: 140,
            data: { [PALETTE_TOOL_MIME]: regularSearch.id },
          })
        );
      });
      expect(capturedFlowProps.nodes[0].data.isToolDropTarget).toBe(true);

      // Drop tool onto Agent node -> attaches to agent.tools, does NOT add Tool node
      await act(async () => {
        agentDomEl.dispatchEvent(
          makeDragEvent("drop", {
            clientX: 150,
            clientY: 140,
            data: { [PALETTE_TOOL_MIME]: regularSearch.id },
          })
        );
      });
      expect(useWorkflowStore.getState().agents[0].tools).toEqual([regularSearch.id]);
      expect(useWorkflowStore.getState().definition.nodes).toHaveLength(1);
      expect(useWorkflowStore.getState().selectedNodeIds).toEqual([agentNode.id]);
      expect(capturedFlowProps.nodes[0].data.isToolDropTarget).toBe(false);

      // Drop MCP server payload via bounding-box hit on Agent node -> attaches all server tools
      await act(async () => {
        canvasEl.dispatchEvent(
          makeDragEvent("drop", {
            clientX: 180,
            clientY: 160,
            data: {
              [PALETTE_MCP_SERVER_MIME]: JSON.stringify({
                alias: "github",
                toolIds: [mcpGithubIssue.id, mcpGithubPr.id],
              }),
            },
          })
        );
      });
      expect(useWorkflowStore.getState().agents[0].tools).toEqual([
        regularSearch.id,
        mcpGithubIssue.id,
        mcpGithubPr.id,
      ]);
      expect(useWorkflowStore.getState().definition.nodes).toHaveLength(1);

      // Drop tool onto empty canvas (far from Agent node) -> creates deterministic Tool node
      await act(async () => {
        canvasEl.dispatchEvent(
          makeDragEvent("drop", {
            clientX: 700,
            clientY: 600,
            data: { [PALETTE_TOOL_MIME]: regularSearch.id },
          })
        );
      });
      const nodesAfter = useWorkflowStore.getState().definition.nodes;
      expect(nodesAfter).toHaveLength(2);
      expect(nodesAfter[1].type).toBe("tool");
      expect((nodesAfter[1].config as { toolId: string }).toolId).toBe(regularSearch.id);

      await view.unmount();
    });
  });

  describe("NodeForms AgentForm read-only tool pills & ToolForm MCP structured fields", () => {
    test("AgentForm renders grouped MCP and tool pills in base-agent-summary while staying read-only", async () => {
      const agent = {
        ...createAgentRecord({ name: "ReadOnly Agent", model: "gpt-4o" }),
        id: "agent_ro",
        tools: [mcpGithubIssue.id, mcpGithubPr.id, regularSearch.id],
      };
      const node = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id });
      useWorkflowStore.setState({
        ...useWorkflowStore.getInitialState(),
        definition: { ...createEmptyDefinition("Summary test"), nodes: [node], edges: [] },
        agents: [agent],
        tools: [mcpGithubIssue, mcpGithubPr, regularSearch],
        loadState: "ready",
      });

      const view = await renderUi(<AgentForm node={node} />);
      const summary = view.container.querySelector('[data-testid="base-agent-summary"]')!;
      expect(summary.textContent).toContain("Tools:");
      expect(summary.textContent).toContain("MCP: github (2)");
      expect(summary.textContent).toContain("Web Search");
      expect(view.container.textContent).not.toMatch(/Assigned tools/i);
      expect(view.container.querySelector('[data-testid="agent-tools"]')).toBeNull();
      await view.unmount();
    });

    test("ToolForm renders deterministic callout and synced MCP Server Alias / MCP Tool Name inputs", async () => {
      const node = createNode("tool", { x: 0, y: 0 }, { toolId: mcpGithubIssue.id });
      useWorkflowStore.setState({
        ...useWorkflowStore.getInitialState(),
        definition: { ...createEmptyDefinition("Tool form test"), nodes: [node], edges: [] },
        agents: [],
        tools: [{ ...mcpGithubIssue }],
        loadState: "ready",
      });

      const view = await renderUi(<ToolForm node={node} />);
      expect(
        view.container.querySelector('[data-testid="tool-form-deterministic-callout"]')?.textContent
      ).toContain("Deterministic step");

      const serverInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="tool-mcp-server-alias"]'
      )!;
      const toolInput = view.container.querySelector<HTMLInputElement>(
        '[data-testid="tool-mcp-tool-name"]'
      )!;
      expect(serverInput.value).toBe("github");
      expect(toolInput.value).toBe("create_issue");

      await setInputValue(serverInput, "linear");
      await setInputValue(toolInput, "list_issues");

      const updatedTool = useWorkflowStore.getState().tools[0];
      expect(updatedTool.configuration).toEqual({
        server: "linear",
        tool: "list_issues",
      });
      await view.unmount();
    });
  });
});
