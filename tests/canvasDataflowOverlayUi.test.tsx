/** @jest-environment jsdom */
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createEdge,
  createEmptyDefinition,
  createNode,
  type AgentNodeConfig,
  type AgentRecord,
  type MemoryNodeConfig,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { EditorToolbar } from "../apps/web/src/components/workflow/EditorToolbar";
import { FlowCanvas } from "../apps/web/src/components/workflow/FlowCanvas";
import { DataflowOverlayLayer } from "../apps/web/src/components/workflow/overlay/DataflowOverlayLayer";
import { DataflowLegend } from "../apps/web/src/components/workflow/overlay/DataflowLegend";
import { workflowEdgeTypes } from "../apps/web/src/components/workflow/edges/WorkflowEdge";
import { workflowNodeTypes } from "../apps/web/src/components/workflow/nodes/WorkflowNodes";
import { EdgeContractSection } from "../apps/web/src/components/workflow/properties/EdgeContractSection";
import { EdgeProperties, Overview } from "../apps/web/src/components/workflow/properties/panels";
import { StatusBar } from "../apps/web/src/components/workflow/StatusBar";
import { WorkflowEditor } from "../apps/web/src/components/workflow/WorkflowEditor";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";
import {
  evaluateWorkflowEdgeContracts,
  NODE_CONTRACT_VERSION,
  projectWorkflowDataflow,
} from "@multi-agent/types";
import { validateWorkflow } from "../apps/web/src/lib/workflow/validation";
import { renderUi, setInputValue } from "./renderUi";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  usePathname: () => "/o/pga/org",
  useSearchParams: () => new URLSearchParams("workflowId=wf-overlay"),
}));
jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/pga${path}`,
  useOptionalOrg: () => ({ org: { id: "org-1" } }),
}));
jest.mock("@xyflow/react/dist/style.css", () => ({}));
jest.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ReactFlow: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="mock-react-flow">{children}</div>
  ),
  Background: () => null,
  BackgroundVariant: { Dots: "dots" },
  Controls: () => null,
  MiniMap: () => null,
  MarkerType: { ArrowClosed: "arrowclosed" },
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  Handle: () => null,
  BaseEdge: ({ id, path, style }: any) => (
    <svg>
      <path data-testid={`edge-path-${id}`} d={path} style={style} />
    </svg>
  ),
  EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  getSmoothStepPath: () => ["M 0 0 L 10 10", 5, 5] as const,
  ViewportPortal: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="mock-viewport-portal">{children}</div>
  ),
  Panel: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="mock-rf-panel">{children}</div>
  ),
  useReactFlow: () => ({
    zoomIn: jest.fn(),
    zoomOut: jest.fn(),
    fitView: jest.fn(),
    setCenter: jest.fn(),
    screenToFlowPosition: () => ({ x: 0, y: 0 }),
    getNodes: () => [],
  }),
}));
jest.mock("../apps/web/src/services/runService", () => ({
  runService: { startRun: jest.fn(async () => ({ runId: "r1" })) },
}));

function buildSampleDefinition(): { definition: WorkflowDefinition; agents: AgentRecord[] } {
  const input = createNode("input", { x: 0, y: 0 });
  const agentA = createNode("agent", { x: 0, y: 200 }, { agentId: "ag-a" });
  const memWrite = createNode("memory", { x: 260, y: 200 });
  const agentB = createNode("agent", { x: 0, y: 400 }, { agentId: "ag-b" });
  const memRead = createNode("memory", { x: 260, y: 400 });
  const output = createNode("output", { x: 0, y: 600 });

  (agentA.config as AgentNodeConfig).sessionMode = "shared";
  (agentA.config as AgentNodeConfig).sessionKey = "pair-thread";
  (agentB.config as AgentNodeConfig).sessionMode = "shared";
  (agentB.config as AgentNodeConfig).sessionKey = "pair-thread";
  (agentB.config as AgentNodeConfig).nodeResultIds = [input.id, "missing-upstream"];

  memWrite.config = { memoryType: "short_term", mode: "write", key: "plan" } satisfies MemoryNodeConfig;
  memRead.config = { memoryType: "short_term", mode: "read", key: "plan" } satisfies MemoryNodeConfig;

  const definition: WorkflowDefinition = {
    ...createEmptyDefinition(),
    id: "wf-overlay",
    name: "Overlay Test",
    nodes: [input, agentA, memWrite, agentB, memRead, output],
    edges: [
      createEdge({ source: input.id, target: agentA.id }),
      createEdge({ source: agentA.id, target: agentB.id }),
      createEdge({ source: agentB.id, target: output.id }),
    ],
  };

  const now = "2026-12-21T00:00:00.000Z";
  const agents: AgentRecord[] = [
    {
      id: "ag-a",
      name: "Planner",
      description: "",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "Plan work.",
      tools: [],
      metadata: {},
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "ag-b",
      name: "Reviewer",
      description: "",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "Review work.",
      tools: [],
      metadata: {},
      createdAt: now,
      updatedAt: now,
    },
  ];
  return { definition, agents };
}

beforeEach(() => {
  sessionStorage.clear();
  useWorkflowStore.setState({ ...useWorkflowStore.getInitialState(), showDataflowOverlay: false });
});

describe("Dataflow & State overlay UI", () => {
  test("starts off by default, toggles via toolbar button, persists in sessionStorage, and leaves definition/history clean", async () => {
    const { definition, agents } = buildSampleDefinition();
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition,
      agents,
      loadState: "ready",
      isDirty: false,
    });

    const view = await renderUi(<EditorToolbar />);
    const toggle = view.container.querySelector('[data-testid="toggle-dataflow-overlay"]') as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(useWorkflowStore.getState().showDataflowOverlay).toBe(false);

    await act(async () => {
      toggle.click();
    });

    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(useWorkflowStore.getState().showDataflowOverlay).toBe(true);
    expect(sessionStorage.getItem("studio:dataflow-overlay")).toBe("true");
    expect(useWorkflowStore.getState().isDirty).toBe(false);
    expect(useWorkflowStore.getState().canUndo).toBe(false);

    // Auto-arrange works without losing overlay state or adding overlay connectors to definition.edges
    const edgeCountBefore = useWorkflowStore.getState().definition.edges.length;
    act(() => {
      useWorkflowStore.getState().autoArrangeNodes();
    });
    expect(useWorkflowStore.getState().definition.edges).toHaveLength(edgeCountBefore);
    expect(useWorkflowStore.getState().canUndo).toBe(true);
    act(() => {
      useWorkflowStore.getState().undo();
    });
    expect(useWorkflowStore.getState().showDataflowOverlay).toBe(true);
    expect(useWorkflowStore.getState().definition.edges).toHaveLength(edgeCountBefore);

    await view.unmount();
  });

  test("Shift+D shortcut toggles overlay outside editable inputs", async () => {
    const { definition, agents } = buildSampleDefinition();
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition,
      agents,
      loadState: "ready",
      loadWorkflow: jest.fn(async () => {}),
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = await renderUi(
      <QueryClientProvider client={queryClient}>
        <WorkflowEditor />
      </QueryClientProvider>,
    );
    expect(useWorkflowStore.getState().showDataflowOverlay).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "D", shiftKey: true }));
    });
    expect(useWorkflowStore.getState().showDataflowOverlay).toBe(true);

    // Typing Shift+D inside workflow name input must not toggle overlay
    const nameInput = view.container.querySelector('input[aria-label="Workflow name"]') as HTMLInputElement;
    await setInputValue(nameInput, "Test");
    act(() => {
      nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "D", shiftKey: true, bubbles: true }));
    });
    expect(useWorkflowStore.getState().showDataflowOverlay).toBe(true);

    await view.unmount();
  });

  test("DataflowOverlayLayer renders connectors, broken ref cues, focus dimming, and DataflowLegend uses non-color cues", async () => {
    const { definition } = buildSampleDefinition();
    const projection = projectWorkflowDataflow(definition);

    const view = await renderUi(
      <>
        <DataflowOverlayLayer
          nodes={definition.nodes}
          projection={projection}
          focusedNodeId={null}
        />
        <DataflowLegend projection={projection} />
      </>,
    );

    const resultPaths = view.container.querySelectorAll('[data-overlay-kind="result"]');
    const sessionPaths = view.container.querySelectorAll('[data-overlay-kind="session"]');
    const memoryPaths = view.container.querySelectorAll('[data-overlay-kind="memory"]');
    expect(resultPaths.length).toBe(1);
    expect(sessionPaths.length).toBe(1);
    expect(memoryPaths.length).toBe(1);
    expect(view.container.querySelector('[data-testid="dataflow-legend"]')?.textContent).toContain("Upstream result");
    expect(view.container.querySelector('[data-testid="dataflow-legend"]')?.textContent).toContain("Shared session");
    expect(view.container.querySelector('[data-testid="dataflow-legend"]')?.textContent).toContain("Memory key");

    // Focus memory write node: memory path stays emphasized (1), unrelated result/session paths dim (0.16)
    const memWrite = definition.nodes.find((n) => n.type === "memory")!;
    await view.rerender(
      <>
        <DataflowOverlayLayer
          nodes={definition.nodes}
          projection={projection}
          focusedNodeId={memWrite.id}
        />
        <DataflowLegend projection={projection} />
      </>,
    );
    expect(view.container.querySelector('[data-overlay-kind="memory"]')?.getAttribute("data-dimmed")).toBe("false");
    expect(view.container.querySelector('[data-overlay-kind="result"]')?.getAttribute("data-dimmed")).toBe("true");
    expect(view.container.querySelector('[data-overlay-kind="session"]')?.getAttribute("data-dimmed")).toBe("true");

    // DataflowLegend includes SVG stroke samples for all 4 connector types and distinct node-session counts
    const legendLines = [...view.container.querySelectorAll('[data-testid="dataflow-legend"] svg line[stroke-dasharray]')].map(
      (line) => line.getAttribute("stroke-dasharray"),
    );
    expect(legendLines).toEqual(["4 4", "6 3 2 3", "10 4", "2 4"]);
    expect(view.container.querySelector('[data-testid="dataflow-legend"]')?.textContent).toContain("Node persistent session");

    await view.unmount();

    // 3-member shared session group emphasizes all links in the active group + supports multi-node focus
    const s1 = createNode("agent", { x: 0, y: 0 }, { agentId: "ag-a" });
    const s2 = createNode("agent", { x: 200, y: 0 }, { agentId: "ag-b" });
    const s3 = createNode("agent", { x: 400, y: 0 }, { agentId: "ag-a" });
    const solo = createNode("agent", { x: 0, y: 200 }, { agentId: "ag-a" });
    const cond = createNode("condition", { x: 200, y: 200 });
    for (const member of [s1, s2, s3]) {
      (member.config as AgentNodeConfig).sessionMode = "shared";
      (member.config as AgentNodeConfig).sessionKey = "trio";
    }
    (solo.config as AgentNodeConfig).sessionMode = "shared";
    (solo.config as AgentNodeConfig).sessionKey = "lonely";
    const trioDef: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: [s1, s2, s3, solo, cond],
      edges: [],
    };
    const trioProj = projectWorkflowDataflow(trioDef);
    const trioView = await renderUi(
      <DataflowOverlayLayer
        nodes={trioDef.nodes}
        projection={trioProj}
        focusedNodeIds={[s1.id]}
      />,
    );
    const trioLinks = [...trioView.container.querySelectorAll('[data-overlay-kind="session"]')];
    expect(trioLinks).toHaveLength(2);
    expect(trioLinks.every((el) => el.getAttribute("data-dimmed") === "false")).toBe(true);
    await trioView.unmount();

    // Singleton shared session badge & ConditionNodeComponent overlayDimmed
    const AgentNode = workflowNodeTypes.agent!;
    const ConditionNode = workflowNodeTypes.condition!;
    const nodeView = await renderUi(
      <div>
        <AgentNode
          id={solo.id}
          type="agent"
          selected={false}
          dragging={false}
          selectable={true}
          deletable={true}
          draggable={true}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          data={{
            node: solo,
            issueCount: 0,
            overlaySession: trioProj.sessionByNodeId[solo.id],
          }}
        />
        <ConditionNode
          id={cond.id}
          type="condition"
          selected={false}
          dragging={false}
          selectable={true}
          deletable={true}
          draggable={true}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          data={{
            node: cond,
            issueCount: 0,
            overlayDimmed: true,
          }}
        />
      </div>,
    );
    const soloBadge = nodeView.container.querySelector('[data-testid="node-overlay-session-badge"]');
    expect(soloBadge?.getAttribute("data-session-singleton")).toBe("true");
    expect(soloBadge?.textContent).toContain("Shared (solo): lonely");
    expect(nodeView.container.querySelector('[data-overlay-dimmed="true"]')).not.toBeNull();
    await nodeView.unmount();
  });

  test("renders edge contract status pills, opens Edge Inspector diagnostics, and focuses edges from StatusBar & Overview", async () => {
    const { definition, agents } = buildSampleDefinition();
    const agentA = definition.nodes.find((n) => n.id === definition.edges[0].target)!;
    const agentB = definition.nodes.find((n) => n.id === definition.edges[1].target)!;
    const input = definition.nodes.find((n) => n.type === "input")!;
    input.contract = { version: NODE_CONTRACT_VERSION, inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } };
    agentA.contract = {
      version: NODE_CONTRACT_VERSION,
      inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      outputSchema: { type: "object", properties: { count: { type: "string" } }, required: ["count"], additionalProperties: false },
    };
    agentB.contract = {
      version: NODE_CONTRACT_VERSION,
      inputSchema: { type: "object", properties: { count: { type: "number" }, requiredExtra: { type: "string" } }, required: ["count", "requiredExtra"] },
    };

    const issues = validateWorkflow(definition, agents, []);
    const setCenter = jest.fn();
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition,
      agents,
      issues,
      loadState: "ready",
      flowHelpers: { getCanvasCenter: () => ({ x: 0, y: 0 }), fitView: jest.fn(), setCenter },
    });

    const report = evaluateWorkflowEdgeContracts(definition);
    const compatibleEdge = definition.edges[0]!;
    const incompatibleEdge = definition.edges[1]!;
    const WorkflowEdge = workflowEdgeTypes.workflow!;

    // Compatible pill hidden when overlay off; incompatible pill always visible
    const edgesView = await renderUi(
      <div>
        <WorkflowEdge
          id={compatibleEdge.id}
          type="workflow"
          source={compatibleEdge.source}
          target={compatibleEdge.target}
          sourceX={0}
          sourceY={0}
          targetX={0}
          targetY={100}
          sourcePosition={"bottom" as any}
          targetPosition={"top" as any}
          data={{ edge: compatibleEdge, contractDiagnostic: report.byEdgeId[compatibleEdge.id], showCompatibleContractPill: false }}
        />
        <WorkflowEdge
          id={incompatibleEdge.id}
          type="workflow"
          source={incompatibleEdge.source}
          target={incompatibleEdge.target}
          sourceX={0}
          sourceY={100}
          targetX={0}
          targetY={200}
          sourcePosition={"bottom" as any}
          targetPosition={"top" as any}
          data={{ edge: incompatibleEdge, contractDiagnostic: report.byEdgeId[incompatibleEdge.id], showCompatibleContractPill: false }}
        />
      </div>,
    );

    expect(edgesView.container.querySelector(`[data-testid="edge-contract-pill-${compatibleEdge.id}"]`)).toBeNull();
    const errPill = edgesView.container.querySelector(`[data-testid="edge-contract-pill-${incompatibleEdge.id}"]`) as HTMLButtonElement;
    expect(errPill).not.toBeNull();
    expect(errPill.getAttribute("data-contract-status")).toBe("incompatible");

    // Clicking the edge pill selects the edge
    await act(async () => {
      errPill.click();
    });
    expect(useWorkflowStore.getState().selectedEdgeIds).toEqual([incompatibleEdge.id]);

    // Rerender compatible edge with overlay on -> Contract OK pill appears
    await edgesView.rerender(
      <div>
        <WorkflowEdge
          id={compatibleEdge.id}
          type="workflow"
          source={compatibleEdge.source}
          target={compatibleEdge.target}
          sourceX={0}
          sourceY={0}
          targetX={0}
          targetY={100}
          sourcePosition={"bottom" as any}
          targetPosition={"top" as any}
          data={{ edge: compatibleEdge, contractDiagnostic: report.byEdgeId[compatibleEdge.id], showCompatibleContractPill: true }}
        />
      </div>,
    );
    expect(edgesView.container.querySelector(`[data-testid="edge-contract-pill-${compatibleEdge.id}"]`)?.getAttribute("data-contract-status")).toBe("compatible");
    await edgesView.unmount();

    // EdgeProperties renders EdgeContractSection diagnostics + declaration summary
    const edgePanelView = await renderUi(<EdgeProperties edge={incompatibleEdge} />);
    const section = edgePanelView.container.querySelector('[data-testid="edge-contract-section"]');
    expect(section).not.toBeNull();
    expect(section?.getAttribute("data-contract-status")).toBe("incompatible");
    expect(section?.textContent).toContain("requiredExtra");
    expect(edgePanelView.container.querySelector('[data-testid="edge-contract-declaration-summary"]')?.textContent).toContain(
      "Contract declared",
    );
    await edgePanelView.unmount();

    // Compatible condition_input edge still shows Workflow Input source note when contractSourceNodeId !== sourceNodeId
    const condCompatView = await renderUi(
      <EdgeContractSection
        contractSourceLabel="Input"
        diagnostic={{
          edgeId: "e-cond-in",
          sourceNodeId: "ag-1",
          targetNodeId: "cond-1",
          contractSourceNodeId: "in-1",
          status: "compatible",
          summary: "Contracts are statically compatible.",
          upstreamHasSchema: true,
          downstreamHasSchema: true,
          findings: [],
        }}
      />,
    );
    expect(condCompatView.container.querySelector('[data-testid="edge-contract-input-source-note"]')?.textContent).toContain("Input");
    await condCompatView.unmount();

    // StatusBar and Overview surface clickable edge issues that focus the offending edge
    useWorkflowStore.setState({ selectedEdgeIds: [], selectedNodeIds: [] });
    const navView = await renderUi(
      <>
        <Overview />
        <StatusBar />
      </>,
    );
    const statusTrigger = navView.container.querySelector('button[aria-controls="workflow-validation-issues"]') as HTMLButtonElement;
    await act(async () => {
      statusTrigger.click();
    });
    const edgeIssueBtn = [...navView.container.querySelectorAll("#workflow-validation-issues button")].find((btn) =>
      btn.textContent?.includes("requiredExtra"),
    ) as HTMLButtonElement;
    expect(edgeIssueBtn).not.toBeUndefined();
    expect(edgeIssueBtn.className).toContain("focus-visible:ring-2");
    await act(async () => {
      edgeIssueBtn.click();
    });
    expect(useWorkflowStore.getState().selectedEdgeIds).toEqual([incompatibleEdge.id]);
    expect(setCenter).toHaveBeenCalled();
    await navView.unmount();
  });

  test("Read-Only Live Mode projects liveDefinition with selectedInspectNodeId dimming, accessible labels, and 35+ node scale", async () => {
    const { definition, agents } = buildSampleDefinition();
    const memWrite = definition.nodes.find((n) => n.type === "memory")!;
    // Draft is empty while liveDefinition has the sample run graph
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition: createEmptyDefinition(),
      agents,
      loadState: "ready",
      showDataflowOverlay: true,
    });

    const liveView = await renderUi(
      <FlowCanvas
        live={true}
        liveDefinition={definition}
        selectedInspectNodeId={memWrite.id}
        onInspectNode={jest.fn()}
      />,
    );

    // Legend + overlay layer project from liveDefinition (not empty draft)
    expect(liveView.container.querySelector('[data-testid="dataflow-overlay-layer"]')).not.toBeNull();
    expect(liveView.container.querySelector('[data-testid="dataflow-legend"]')?.getAttribute("aria-label")).toBe(
      "Dataflow & State overlay legend",
    );
    // Focus dimming in Live Mode driven by selectedInspectNodeId
    expect(liveView.container.querySelector('[data-overlay-kind="memory"]')?.getAttribute("data-dimmed")).toBe("false");
    expect(liveView.container.querySelector('[data-overlay-kind="result"]')?.getAttribute("data-dimmed")).toBe("true");
    expect(liveView.container.querySelector('[data-overlay-kind="session"]')?.getAttribute("data-dimmed")).toBe("true");
    await liveView.unmount();

    // 35+ node multi-loop / multi-memory scale & off-mode zero-projection check
    const scaleNodes = [createNode("input", { x: 0, y: 0 })];
    const scaleEdges = [];
    for (let i = 0; i < 34; i++) {
      const prev = scaleNodes[scaleNodes.length - 1]!;
      const next =
        i % 5 === 0
          ? createNode("memory", { x: (i % 6) * 240, y: Math.floor(i / 6) * 180 })
          : createNode("agent", { x: (i % 6) * 240, y: Math.floor(i / 6) * 180 }, { agentId: "ag-a" });
      if (next.type === "memory") {
        next.config = {
          memoryType: "short_term",
          mode: i % 2 === 0 ? "write" : "read",
          key: `k-${i % 3}`,
        } satisfies MemoryNodeConfig;
      } else {
        (next.config as AgentNodeConfig).sessionMode = i % 3 === 0 ? "shared" : "node";
        if (i % 3 === 0) (next.config as AgentNodeConfig).sessionKey = `grp-${i % 2}`;
        if (i > 4) (next.config as AgentNodeConfig).nodeResultIds = [scaleNodes[i - 3]!.id];
      }
      scaleNodes.push(next);
      scaleEdges.push(createEdge({ source: prev.id, target: next.id }));
    }
    scaleNodes.push(createNode("output", { x: 0, y: 1400 }));
    scaleEdges.push(createEdge({ source: scaleNodes[scaleNodes.length - 2]!.id, target: scaleNodes[scaleNodes.length - 1]!.id }));

    const scaleDef: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: scaleNodes,
      edges: scaleEdges,
    };

    const t0 = performance.now();
    const scaleProj = projectWorkflowDataflow(scaleDef);
    const elapsedMs = performance.now() - t0;
    expect(scaleDef.nodes.length).toBeGreaterThanOrEqual(35);
    expect(scaleProj.memoryCouplings.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(50);

    // Light appearance parity check
    document.documentElement.setAttribute("data-appearance", "light");
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition: scaleDef,
      agents,
      loadState: "ready",
      showDataflowOverlay: false,
    });
    const offView = await renderUi(<FlowCanvas />);
    expect(offView.container.querySelector('[data-testid="dataflow-overlay-layer"]')).toBeNull();
    document.documentElement.removeAttribute("data-appearance");
    await offView.unmount();
  });
});
