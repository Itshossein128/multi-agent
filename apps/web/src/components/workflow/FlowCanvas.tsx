"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Connection,
  Controls,
  Edge,
  EdgeChange,
  MarkerType,
  MiniMap,
  Node,
  NodeChange,
  OnSelectionChangeFunc,
  Panel,
  ReactFlow,
  ReactFlowInstance,
  useReactFlow,
} from "@xyflow/react";
import { GitFork, Layers, Repeat, ShieldCheck, Sparkles } from "lucide-react";
import {
  NODE_TYPE_META,
  ToolRecord,
  createEdge,
  createNode,
  isWorkflowNodeType,
} from "@/lib/workflow/types";
import { validateWorkflow, nodeLabel } from "@/lib/workflow/validation";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { useCachedCliInstructionMatches } from "@/hooks/useWorkspaceInstructions";
import { workflowNodeTypes } from "@/components/workflow/nodes/WorkflowNodes";
import { workflowEdgeTypes } from "@/components/workflow/edges/WorkflowEdge";
import { computeAutoArrangePositions } from "@/components/workflow/layout/autoArrange";
import { DataflowOverlayLayer } from "@/components/workflow/overlay/DataflowOverlayLayer";
import { DataflowLegend } from "@/components/workflow/overlay/DataflowLegend";
import { evaluateWorkflowEdgeContracts, projectWorkflowDataflow } from "@multi-agent/types";

import { useCanvasStatusSnapshot } from "./live/useCanvasStatusSnapshot";
import { projectRunCanvas, edgeLiveStyle } from "@/lib/runCanvasProjection";
import type { CanvasNodeLiveStatus, LiveCanvasController, RunCanvasProjection } from "./live/liveCanvas.types";
import { projectApprovalSourceHandle } from "@/lib/workflow/canvasRoutingHandles";
import {
  createEvaluatorOptimizerConfig,
  createHierarchicalSupervisorConfig,
  createLinearPipelineConfig,
  type AgentNodeConfig,
  type ConditionNodeConfig,
  type WorkflowArchetypeCategory,
  type WorkflowArchetypeConfig,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowPosition,
} from "@multi-agent/types";

export const PALETTE_NODE_MIME = "application/x-workflow-node";
export const PALETTE_AGENT_MIME = "application/x-workflow-agent";
export const PALETTE_TOOL_MIME = "application/x-workflow-tool";
export const PALETTE_MCP_SERVER_MIME = "application/x-workflow-mcp-server";

const STUDIO_INSPECT_NODE_EVENT = "studio:inspect-node";

const DEFAULT_AGENT_NODE_WIDTH = 224;
const DEFAULT_AGENT_NODE_HEIGHT = 140;
const AGENT_DROP_HIT_PADDING = 12;

export interface AgentDropCandidate {
  id: string;
  type?: string;
  position: WorkflowPosition;
  measured?: { width?: number; height?: number };
}

export function findAgentNodeAtPoint<T extends AgentDropCandidate>(
  _clientX: number,
  _clientY: number,
  flowPosition: WorkflowPosition,
  nodes: T[],
  targetEl: EventTarget | null
): T | null {
  const domNodeId =
    (targetEl as HTMLElement | null)?.closest?.("[data-id]")?.getAttribute("data-id") ?? null;
  if (domNodeId) {
    const domHit = nodes.find((n) => n.id === domNodeId && n.type === "agent");
    if (domHit) return domHit;
  }

  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node || node.type !== "agent") continue;
    const width = node.measured?.width ?? DEFAULT_AGENT_NODE_WIDTH;
    const height = node.measured?.height ?? DEFAULT_AGENT_NODE_HEIGHT;
    const withinX =
      flowPosition.x >= node.position.x - AGENT_DROP_HIT_PADDING &&
      flowPosition.x <= node.position.x + width + AGENT_DROP_HIT_PADDING;
    const withinY =
      flowPosition.y >= node.position.y - AGENT_DROP_HIT_PADDING &&
      flowPosition.y <= node.position.y + height + AGENT_DROP_HIT_PADDING;
    if (withinX && withinY) return node;
  }
  return null;
}

function resolveMarkerColor(
  edge: Pick<WorkflowEdge, "kind" | "branchKey">,
  options: { traversed: boolean; selected: boolean },
): string {
  if (edge.kind === "conditional") {
    const key = (edge.branchKey ?? "").trim().toLowerCase();
    if (options.traversed || !options.selected) {
      if (key === "approved" || key === "pass" || key === "passed" || key === "approve") return "#34d399";
      if (key === "rejected" || key === "fail" || key === "failed" || key === "reject") return "#fb7185";
      if (key === "needs_clarification" || key === "exhausted" || key === "loop_limit_exceeded" || key === "timeout") return "#fbbf24";
      return "#c084fc";
    }
    return "#818cf8";
  }
  if (options.traversed || options.selected) return "#818cf8";
  return "#52525b";
}

type StarterTemplateId =
  | "linear-pipeline"
  | "supervisor-approval"
  | "evaluator-optimizer"
  | "parallel-synthesis";

interface StarterTemplateSpec {
  id: StarterTemplateId;
  title: string;
  summary: string;
  badge: string;
  icon: React.ComponentType<{ className?: string }>;
  accentClass: string;
}

const STARTER_TEMPLATES: StarterTemplateSpec[] = [
  {
    id: "linear-pipeline",
    title: "Linear Pipeline",
    summary: "Input → Planner → Executor → Output sequential multi-agent handoff.",
    badge: "DAG",
    icon: Layers,
    accentClass: "text-blue-300 border-blue-500/30 bg-blue-950/40",
  },
  {
    id: "supervisor-approval",
    title: "Supervisor + Approval",
    summary: "Supervisor coordinates work with a human approval gate before delivery.",
    badge: "Human-in-Loop",
    icon: ShieldCheck,
    accentClass: "text-purple-300 border-purple-500/30 bg-purple-950/40",
  },
  {
    id: "evaluator-optimizer",
    title: "Evaluator–Optimizer Loop",
    summary: "Generator & critic iterate until quality passes or hits max iterations.",
    badge: "Bounded Loop",
    icon: Repeat,
    accentClass: "text-teal-300 border-teal-500/30 bg-teal-950/40",
  },
  {
    id: "parallel-synthesis",
    title: "Parallel Fan-Out & Synthesis",
    summary: "Split work across parallel specialists, join results, and synthesize.",
    badge: "Parallel",
    icon: GitFork,
    accentClass: "text-sky-300 border-sky-500/30 bg-sky-950/40",
  },
];

function buildStarterTemplate(
  templateId: StarterTemplateId,
  availableAgentIds: string[],
): {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  archetype: WorkflowArchetypeCategory;
  archetypeConfig: WorkflowArchetypeConfig;
} {
  const agentAt = (index: number): string | null =>
    availableAgentIds.length > 0 ? availableAgentIds[index % availableAgentIds.length] : null;

  let nodes: WorkflowNode[] = [];
  let edges: WorkflowEdge[] = [];
  let archetype: WorkflowArchetypeCategory = "linear-pipeline";
  let archetypeConfig: WorkflowArchetypeConfig = createLinearPipelineConfig();

  if (templateId === "linear-pipeline") {
    const input = createNode("input", { x: 0, y: 0 });
    const planner = createNode("agent", { x: 0, y: 200 }, { agentId: agentAt(0) });
    (planner.config as AgentNodeConfig).taskInstruction = "Break down the request into actionable steps.";
    const executor = createNode("agent", { x: 0, y: 400 }, { agentId: agentAt(1) });
    (executor.config as AgentNodeConfig).taskInstruction = "Execute the plan and produce the final deliverable.";
    const output = createNode("output", { x: 0, y: 600 });

    nodes = [input, planner, executor, output];
    edges = [
      createEdge({ source: input.id, target: planner.id }),
      createEdge({ source: planner.id, target: executor.id }),
      createEdge({ source: executor.id, target: output.id }),
    ];
    archetype = "linear-pipeline";
    archetypeConfig = createLinearPipelineConfig();
  } else if (templateId === "supervisor-approval") {
    const input = createNode("input", { x: 0, y: 0 });
    const supervisor = createNode("agent", { x: 0, y: 200 }, { agentId: agentAt(0) });
    (supervisor.config as AgentNodeConfig).taskInstruction = "Analyze requirements and prepare a proposal for human approval.";
    const approval = createNode("approval", { x: 0, y: 400 });
    approval.config = {
      message: "Review the proposed plan before proceeding to execution.",
      approvalType: "manual",
      timeoutSeconds: 3600,
    };
    const executor = createNode("agent", { x: -160, y: 600 }, { agentId: agentAt(1) });
    (executor.config as AgentNodeConfig).taskInstruction = "Carry out the approved plan.";
    const output = createNode("output", { x: 0, y: 800 });

    nodes = [input, supervisor, approval, executor, output];
    edges = [
      createEdge({ source: input.id, target: supervisor.id }),
      createEdge({ source: supervisor.id, target: approval.id }),
      createEdge({ source: approval.id, target: executor.id, kind: "conditional", branchKey: "approved" }),
      createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "rejected" }),
      createEdge({ source: executor.id, target: output.id }),
    ];
    archetype = "hierarchical-supervisor";
    archetypeConfig = createHierarchicalSupervisorConfig(supervisor.id, {
      humanApprovalGateRequired: true,
      recursionGuards: [],
    });
  } else if (templateId === "evaluator-optimizer") {
    const input = createNode("input", { x: 0, y: 0 });
    const generator = createNode("agent", { x: 0, y: 200 }, { agentId: agentAt(0) });
    (generator.config as AgentNodeConfig).taskInstruction = "Generate or refine the solution using any evaluator feedback.";
    const evaluator = createNode("agent", { x: 0, y: 400 }, { agentId: agentAt(1) });
    (evaluator.config as AgentNodeConfig).taskInstruction = "Evaluate the candidate output and emit pass or fail with concrete feedback.";
    const router = createNode("condition", { x: 0, y: 600 });
    router.config = {
      branches: [
        { key: "pass", label: "Pass" },
        { key: "fail", label: "Revise" },
        { key: "exhausted", label: "Max Iter" },
      ],
      valueSource: "last_value",
      valueField: "decision",
    } as ConditionNodeConfig;
    const output = createNode("output", { x: 0, y: 800 });

    nodes = [input, generator, evaluator, router, output];
    edges = [
      createEdge({ source: input.id, target: generator.id }),
      createEdge({ source: generator.id, target: evaluator.id }),
      createEdge({ source: evaluator.id, target: router.id }),
      createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "pass" }),
      createEdge({ source: router.id, target: generator.id, kind: "conditional", branchKey: "fail" }),
      createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "exhausted" }),
    ];
    archetype = "evaluator-optimizer";
    archetypeConfig = createEvaluatorOptimizerConfig({
      generatorNodeIds: [generator.id],
      evaluatorNodeIds: [evaluator.id],
      maxIterations: 3,
      passBranch: "pass",
      failBranch: "fail",
      exhaustionOutcome: "exit_path",
      exhaustionBranch: "exhausted",
    });
  } else {
    const input = createNode("input", { x: 0, y: 0 });
    const split = createNode("parallel_split", { x: 0, y: 200 });
    const specialistA = createNode("agent", { x: -200, y: 400 }, { agentId: agentAt(0) });
    (specialistA.config as AgentNodeConfig).taskInstruction = "Analyze from perspective A (e.g., architecture & feasibility).";
    const specialistB = createNode("agent", { x: 200, y: 400 }, { agentId: agentAt(1) });
    (specialistB.config as AgentNodeConfig).taskInstruction = "Analyze from perspective B (e.g., risks & edge cases).";
    const join = createNode("parallel_join", { x: 0, y: 600 });
    const synthesizer = createNode("agent", { x: 0, y: 800 }, { agentId: agentAt(2) });
    (synthesizer.config as AgentNodeConfig).taskInstruction = "Synthesize both specialist analyses into a unified recommendation.";
    const output = createNode("output", { x: 0, y: 1000 });

    nodes = [input, split, specialistA, specialistB, join, synthesizer, output];
    edges = [
      createEdge({ source: input.id, target: split.id }),
      createEdge({ source: split.id, target: specialistA.id }),
      createEdge({ source: split.id, target: specialistB.id }),
      createEdge({ source: specialistA.id, target: join.id }),
      createEdge({ source: specialistB.id, target: join.id }),
      createEdge({ source: join.id, target: synthesizer.id }),
      createEdge({ source: synthesizer.id, target: output.id }),
    ];
    archetype = "linear-pipeline";
    archetypeConfig = createLinearPipelineConfig();
  }

  const positions = computeAutoArrangePositions(
    nodes.map((n) => ({
      id: n.id,
      position: n.position,
      width: n.type === "condition" ? 340 : 240,
      height: n.type === "agent" ? 160 : 120,
    })),
    edges.map((e) => ({ source: e.source, target: e.target })),
  );

  const arrangedNodes = nodes.map((n) => ({
    ...n,
    position: positions.get(n.id) ?? n.position,
  }));

  return { nodes: arrangedNodes, edges, archetype, archetypeConfig };
}

const EMPTY_LIVE_DEFINITION: WorkflowDefinition = {
  id: "",
  name: "",
  nodes: [],
  edges: [],
  updatedAt: "",
};

export function FlowCanvas({
  live = false,
  liveDefinition,
  liveRegistry,
  selectedInspectNodeId,
  onInspectNode,
  replayProjection,
  activeReplayNodeId,
  activeReplayEdgeId,
}: {
  live?: boolean;
  liveDefinition?: WorkflowDefinition | null;
  liveRegistry?: LiveCanvasController["liveRegistry"];
  selectedInspectNodeId?: string | null;
  onInspectNode?: (nodeId: string) => void;
  replayProjection?: RunCanvasProjection | null;
  activeReplayNodeId?: string | null;
  activeReplayEdgeId?: string | null;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const draft = useWorkflowStore((s) => s.definition);
  // Live mode must never silently render the editable draft as the observed run graph.
  const awaitingLiveGraph = live && !liveDefinition;
  const definition = live ? (liveDefinition ?? EMPTY_LIVE_DEFINITION) : draft;
  const snapshot = useCanvasStatusSnapshot(live);
  const statusEvents = snapshot.events;
  const liveProjection = useMemo(() => projectRunCanvas(snapshot), [snapshot]);
  const projection = replayProjection ?? liveProjection;
  const errorCodeByNode = useMemo(() => {
    const codes = new Map<string, string>();
    for (const event of statusEvents) {
      if (event.nodeId && event.type.endsWith("failed") && typeof event.payload.code === "string") codes.set(event.nodeId, event.payload.code);
    }
    return codes;
  }, [statusEvents]);
  const draftAgents = useWorkflowStore((s) => s.agents);
  const draftTools = useWorkflowStore((s) => s.tools);
  const agents = live && liveRegistry ? liveRegistry.agents : draftAgents;
  const tools = live && liveRegistry ? liveRegistry.tools : draftTools;
  const skills = useWorkflowStore((s) => s.skills);
  const selectedNodeIds = useWorkflowStore((s) => s.selectedNodeIds);
  const selectedEdgeIds = useWorkflowStore((s) => s.selectedEdgeIds);
  const issues = useWorkflowStore((s) => s.issues);
  const showDataflowOverlay = useWorkflowStore((s) => s.showDataflowOverlay);
  const reactFlow = useReactFlow();
  const { screenToFlowPosition } = reactFlow;
  const [hoveredAgentNodeId, setHoveredAgentNodeId] = useState<string | null>(null);

  // Bridge LiveRunTray node-event clicks into the editor's live node inspector.
  useEffect(() => {
    if (!live || !onInspectNode || typeof window === "undefined") return;
    const handler = (event: Event) => {
      const nodeId = (event as CustomEvent<{ nodeId?: string }>).detail?.nodeId;
      if (typeof nodeId === "string" && nodeId.length > 0) {
        onInspectNode(nodeId);
      }
    };
    window.addEventListener(STUDIO_INSPECT_NODE_EVENT, handler);
    return () => window.removeEventListener(STUDIO_INSPECT_NODE_EVENT, handler);
  }, [live, onInspectNode]);

  const applyStarterTemplate = useCallback((templateId: StarterTemplateId) => {
    const store = useWorkflowStore.getState();
    store.beginHistory();
    const built = buildStarterTemplate(
      templateId,
      store.agents.map((a) => a.id),
    );
    const nextDefinition: WorkflowDefinition = {
      ...store.definition,
      nodes: built.nodes,
      edges: built.edges,
      archetype: built.archetype,
      archetypeConfig: built.archetypeConfig,
    };
    useWorkflowStore.setState({
      definition: nextDefinition,
      isDirty: true,
      issues: validateWorkflow(nextDefinition, store.agents, store.tools, store.skills),
      selectedNodeIds: [],
      selectedEdgeIds: [],
    });
    store.flowHelpers?.fitView();
  }, []);

  const toolById = useMemo(() => new Map(tools.map((t) => [t.id, t])), [tools]);
  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  const cliInstructionTargets = useMemo(
    () =>
      definition.nodes.flatMap((node) => {
        if (node.type !== "agent") return [];
        const cfg = node.config as { agentId?: string | null; workspaceId?: string | null };
        if (!cfg.agentId) return [];
        const agent = agents.find((a) => a.id === cfg.agentId);
        if (!agent || agent.backend.type !== "cli") return [];
        return [
          {
            nodeId: node.id,
            agentId: agent.id,
            provider: agent.backend.provider,
            workspaceId: cfg.workspaceId ?? null,
            hasAgentRoot: Boolean(agent.executionPolicy?.workspaceRoot?.trim()),
          },
        ];
      }),
    [definition.nodes, agents],
  );
  const cliInstructionMatches = useCachedCliInstructionMatches(cliInstructionTargets, {
    prefetch: !live,
  });

  const issueCountByNode = useMemo(() => {
    const counts = new Map<string, number>();
    for (const issue of issues) {
      if (issue.nodeId) counts.set(issue.nodeId, (counts.get(issue.nodeId) ?? 0) + 1);
    }
    return counts;
  }, [issues]);

  const dataflowProjection = useMemo(() => {
    if (!showDataflowOverlay) return null;
    return projectWorkflowDataflow(definition, {
      getNodeLabel: (node) => nodeLabel(node, agents, tools),
    });
  }, [showDataflowOverlay, definition, agents, tools]);

  const edgeContractReport = useMemo(
    () => evaluateWorkflowEdgeContracts(definition),
    [definition],
  );

  const focusedOverlayNodeIds = useMemo(() => {
    if (live) return selectedInspectNodeId ? [selectedInspectNodeId] : [];
    return selectedNodeIds;
  }, [live, selectedInspectNodeId, selectedNodeIds]);
  const focusedRelatedSet = useMemo(() => {
    if (!dataflowProjection || focusedOverlayNodeIds.length === 0) return null;
    const related = new Set<string>();
    for (const id of focusedOverlayNodeIds) {
      related.add(id);
      for (const peer of dataflowProjection.relatedNodeIdsByNodeId[id] ?? []) {
        related.add(peer);
      }
    }
    return related;
  }, [dataflowProjection, focusedOverlayNodeIds]);

  const rfNodes = useMemo<Node[]>(
    () =>
      definition.nodes.map((node) => {
        const agent =
          node.type === "agent"
            ? agents.find(
                (a) => a.id === (node.config as { agentId?: string | null }).agentId
              )
            : undefined;
        const agentTools =
          node.type === "agent" && agent
            ? agent.tools
                .map((id) => toolById.get(id))
                .filter((t): t is ToolRecord => Boolean(t))
            : undefined;
        const agentSkills =
          node.type === "agent" && agent
            ? (agent.skills ?? [])
                .map((id) => skillById.get(id))
                .filter((s): s is NonNullable<typeof s> => Boolean(s))
            : undefined;
        const agentNodeCfg = node.type === "agent" ? (node.config as { includeWorkspaceInstructions?: boolean }) : undefined;
        const workspaceInstructionsInScope =
          node.type === "agent" &&
          Boolean(
            agent &&
              ((agent.backend.type === "api" || agent.backend.type === "local")
                ? agentNodeCfg?.includeWorkspaceInstructions === true
                : agent.backend.type === "cli" && cliInstructionMatches.get(node.id) === true),
          );
        const telemetry = live ? projection.nodeTelemetry?.get(node.id) : undefined;
        const iteration = live ? projection.topologyHints?.iterationByNodeId?.[node.id] : undefined;
        const parallelList = live
          ? projection.topologyHints?.parallelBranchesBySplitId?.[node.id]
          : undefined;
        const liveParallelSummary =
          parallelList && parallelList.length > 0
            ? {
                total: parallelList.length,
                completed: parallelList.filter((b) => b.status === "completed").length,
                failed: parallelList.filter((b) => b.status === "failed" || b.status === "timed_out").length,
              }
            : undefined;
        const matchingFrames = live
          ? (projection.topologyHints?.subgraphFrames ?? []).filter((f) => f.parentNodeId === node.id)
          : [];
        const activeFrame = matchingFrames.find((f) => f.status === "running") ?? matchingFrames[matchingFrames.length - 1];

        return {
          id: node.id,
          type: node.type,
          position: node.position,
          selected: selectedNodeIds.includes(node.id),
          data: {
            node,
            liveStatus: live ? projection.nodeStatus.get(node.id) ?? "idle" : undefined,
            waitingApproval: live && projection.waitingApprovalNodeIds.has(node.id),
            liveErrorCode: live ? errorCodeByNode.get(node.id) : undefined,
            liveActiveTool: telemetry?.activeTool,
            liveToolCallCount: telemetry?.toolCallCount,
            liveIsThinking: telemetry?.isThinking,
            liveTokens: telemetry?.tokens,
            liveDurationMs: telemetry?.durationMs,
            liveModel: telemetry?.model,
            liveLoopIteration: iteration?.current,
            liveParallelSummary,
            liveFanoutSummary: telemetry?.fanoutSummary,
            liveSubgraphDepth: activeFrame?.depth,
            isReplayActive: live && activeReplayNodeId === node.id,
            agent,
            agentTools,
            agentSkills,
            workspaceInstructionsInScope,
            isToolDropTarget: !live && node.type === "agent" && hoveredAgentNodeId === node.id,
            tool:
              node.type === "tool"
                ? toolById.get((node.config as { toolId?: string | null }).toolId ?? "")
                : undefined,
            issueCount: issueCountByNode.get(node.id) ?? 0,
            issueTitle: issues
              .filter((issue) => issue.nodeId === node.id)
              .map((issue) => (issue.code ? `${issue.code}: ${issue.message}` : issue.message))
              .join("\n"),
            ...(dataflowProjection
              ? {
                  overlaySession: dataflowProjection.sessionByNodeId[node.id],
                  overlayMemory: dataflowProjection.memoryByNodeId[node.id],
                  overlayBrokenRefCount:
                    dataflowProjection.brokenResultRefsByNodeId[node.id]?.length ?? 0,
                  overlayDimmed: focusedRelatedSet ? !focusedRelatedSet.has(node.id) : false,
                }
              : {}),
          },
        };
      }),
    [
      definition.nodes,
      agents,
      toolById,
      skillById,
      cliInstructionMatches,
      selectedNodeIds,
      issueCountByNode,
      issues,
      live,
      projection,
      activeReplayNodeId,
      errorCodeByNode,
      hoveredAgentNodeId,
      dataflowProjection,
      focusedRelatedSet,
    ]
  );

  const rfEdges = useMemo<Edge[]>(() => {
    const pairCounts = new Map<string, number>();
    for (const edge of definition.edges) {
      const pairKey = `${edge.source}::${edge.target}`;
      pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
    }
    const pairCursor = new Map<string, number>();
    const runActive = projection.runActive ?? true;

    return definition.edges.map((edge) => {
      const sourceNode = definition.nodes.find((n) => n.id === edge.source);
      const pairKey = `${edge.source}::${edge.target}`;
      const parallelCount = pairCounts.get(pairKey) ?? 1;
      const parallelIndex = pairCursor.get(pairKey) ?? 0;
      pairCursor.set(pairKey, parallelIndex + 1);

      const traversed = live && projection.traversedEdgeIds.has(edge.id);
      const selected = selectedEdgeIds.includes(edge.id);
      const markerColor = resolveMarkerColor(edge, { traversed, selected });
      const contractDiagnostic = edgeContractReport.byEdgeId[edge.id];

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle:
          sourceNode?.type === "condition"
            ? edge.branchKey || undefined
            : sourceNode?.type === "approval"
              ? projectApprovalSourceHandle(edge.branchKey)
              : undefined,
        type: "workflow",
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: markerColor,
          width: 16,
          height: 16,
        },
        selected,
        data: {
          edge,
          readOnly: live,
          parallelIndex,
          parallelCount,
          contractDiagnostic,
          showCompatibleContractPill: showDataflowOverlay,
          ...edgeLiveStyle(edge, traversed, runActive),
          isReplayActive: live && activeReplayEdgeId === edge.id,
        },
      };
    });
  }, [definition.edges, definition.nodes, selectedEdgeIds, live, projection, edgeContractReport, showDataflowOverlay, activeReplayEdgeId]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    if (live) return;
    const positions = new Map<string, { x: number; y: number }>();
    const removed: string[] = [];
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        positions.set(change.id, change.position);
      } else if (change.type === "remove") {
        removed.push(change.id);
      }
    }
    const store = useWorkflowStore.getState();
    if (positions.size > 0) store.moveNodes(positions);
    if (removed.length > 0) store.removeNodes(removed);
  }, [live]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    if (live) return;
    const removed: string[] = [];
    for (const change of changes) {
      if (change.type === "remove") removed.push(change.id);
    }
    if (removed.length > 0) {
      useWorkflowStore.getState().removeEdges(removed);
    }
  }, [live]);

  const onConnect = useCallback((connection: Connection) => {
    if (live) return;
    if (!connection.source || !connection.target) return;
    // The editor stores cycles as valid graph structure. Compilation/runtime
    // policy remains authoritative and can reject or bound unsupported loops.
    useWorkflowStore.getState().addEdge({
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle,
    });
  }, [live]);

  const onSelectionChange = useCallback<OnSelectionChangeFunc>(({ nodes, edges }) => {
    if (live) return;
    useWorkflowStore.getState().setSelection(
      nodes.map((n) => n.id),
      edges.map((e) => e.id)
    );
  }, [live]);

  const onNodeDragStart = useCallback(() => {
    if (!live) useWorkflowStore.getState().beginHistory();
  }, [live]);

  const onInit = useCallback(
    (instance: ReactFlowInstance) => {
      useWorkflowStore.getState().setFlowHelpers({
        getCanvasCenter: () => {
          const rect = wrapperRef.current?.getBoundingClientRect();
          if (!rect) return { x: 0, y: 0 };
          return instance.screenToFlowPosition({
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          });
        },
        fitView: () => {
          void instance.fitView({ duration: 300 });
        },
        setCenter: (x, y, zoom) => {
          instance.setCenter(x, y, { zoom: zoom ?? 1.1, duration: 400 });
        },
      });
    },
    []
  );

  const getCandidateNodes = useCallback((): AgentDropCandidate[] => {
    const measuredNodes =
      typeof reactFlow.getNodes === "function" ? reactFlow.getNodes() : [];
    return measuredNodes.length > 0 ? measuredNodes : rfNodes;
  }, [reactFlow, rfNodes]);

  const onDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setHoveredAgentNodeId(null);
      if (live) return;
      const nodeType = event.dataTransfer.getData(PALETTE_NODE_MIME);
      const agentId = event.dataTransfer.getData(PALETTE_AGENT_MIME);
      const toolId = event.dataTransfer.getData(PALETTE_TOOL_MIME);
      const mcpServerRaw = event.dataTransfer.getData(PALETTE_MCP_SERVER_MIME);
      if (!nodeType && !agentId && !toolId && !mcpServerRaw) return;
      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      const store = useWorkflowStore.getState();

      const findLinkedAgentHit = () => {
        const hit = findAgentNodeAtPoint(
          event.clientX,
          event.clientY,
          position,
          getCandidateNodes(),
          event.target
        );
        if (!hit) return null;
        const wfNode = store.definition.nodes.find((n) => n.id === hit.id && n.type === "agent");
        const linkedAgentId = (wfNode?.config as AgentNodeConfig | undefined)?.agentId ?? null;
        return wfNode && linkedAgentId ? { node: wfNode, agentId: linkedAgentId } : null;
      };

      if (mcpServerRaw) {
        let parsedToolIds: string[] = [];
        try {
          const parsed = JSON.parse(mcpServerRaw) as { alias?: unknown; toolIds?: unknown };
          if (Array.isArray(parsed?.toolIds)) {
            parsedToolIds = parsed.toolIds.filter((id): id is string => typeof id === "string" && id.length > 0);
          }
        } catch {
          return;
        }
        if (parsedToolIds.length === 0) return;

        const hitAgent = findLinkedAgentHit();
        if (hitAgent) {
          store.assignToolsToAgent(hitAgent.agentId, parsedToolIds, hitAgent.node.id);
          store.selectNodeOnly(hitAgent.node.id);
          return;
        }
        if (store.selectedNodeIds.length === 1) {
          const selectedNode = store.definition.nodes.find(
            (n) => n.id === store.selectedNodeIds[0] && n.type === "agent"
          );
          const selectedAgentId = (selectedNode?.config as AgentNodeConfig | undefined)?.agentId ?? null;
          if (selectedNode && selectedAgentId) {
            store.assignToolsToAgent(selectedAgentId, parsedToolIds, selectedNode.id);
            store.selectNodeOnly(selectedNode.id);
          }
        }
        return;
      }

      if (agentId) {
        store.addNodeForAgent(agentId, position);
      } else if (toolId) {
        const hitAgent = findLinkedAgentHit();
        if (hitAgent) {
          store.assignToolToAgent(hitAgent.agentId, toolId, hitAgent.node.id);
          store.selectNodeOnly(hitAgent.node.id);
        } else {
          store.addNodeForTool(toolId, position);
        }
      } else if (isWorkflowNodeType(nodeType)) {
        if (nodeType === "agent") {
          void store.addAgentAndNode(position);
        } else {
          store.addNode(nodeType, position);
        }
      }
    },
    [screenToFlowPosition, live, getCandidateNodes]
  );

  const onDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = live ? "none" : "copy";
      if (live) return;
      const types = Array.from(event.dataTransfer?.types ?? []);
      const isToolOrMcpDrag =
        types.includes(PALETTE_TOOL_MIME) || types.includes(PALETTE_MCP_SERVER_MIME);
      if (!isToolOrMcpDrag) {
        setHoveredAgentNodeId((prev) => (prev === null ? prev : null));
        return;
      }
      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      const hit = findAgentNodeAtPoint(
        event.clientX,
        event.clientY,
        position,
        getCandidateNodes(),
        event.target
      );
      const store = useWorkflowStore.getState();
      const wfNode = hit
        ? store.definition.nodes.find((n) => n.id === hit.id && n.type === "agent")
        : undefined;
      const linkedAgentId = (wfNode?.config as AgentNodeConfig | undefined)?.agentId ?? null;
      const nextHovered = wfNode && linkedAgentId ? wfNode.id : null;
      setHoveredAgentNodeId((prev) => (prev === nextHovered ? prev : nextHovered));
    },
    [live, screenToFlowPosition, getCandidateNodes]
  );

  const onDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget as globalThis.Node | null;
    if (!related || !wrapperRef.current?.contains(related)) {
      setHoveredAgentNodeId(null);
    }
  }, []);

  return (
    <div
      ref={wrapperRef}
      className="relative h-full w-full bg-zinc-950"
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={workflowNodeTypes}
        edgeTypes={workflowEdgeTypes}
        onNodeClick={(_event, node) => {
          if (live) {
            onInspectNode?.(node.id);
          } else {
            useWorkflowStore.getState().setSelection([node.id], []);
          }
        }}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeDragStart={onNodeDragStart}
        onSelectionChange={onSelectionChange}
        onInit={onInit}
        nodesDraggable={!live}
        nodesConnectable={!live}
        edgesReconnectable={!live}
        deleteKeyCode={live ? null : ["Backspace", "Delete"]}
        multiSelectionKeyCode={["Shift", "Control", "Meta"]}
        minZoom={0.15}
        maxZoom={2.5}
        fitView
        fitViewOptions={{ nodes: rfNodes.slice(0, 3), padding: 0.3, maxZoom: 1 }}
      >
        <Background variant={BackgroundVariant.Dots} color="var(--color-zinc-800)" gap={18} size={1.2} />
        <Controls
          position="bottom-left"
          showInteractive={false}
          className="!rounded-lg !border !border-zinc-800 !bg-zinc-900 [&>button]:!border-zinc-800 [&>button]:!bg-zinc-900 [&>button:hover]:!bg-zinc-800"
        />
        <MiniMap
          position="bottom-right"
          pannable
          zoomable
          className="!rounded-lg !border !border-zinc-800 !bg-zinc-900"
          maskColor="color-mix(in srgb, var(--color-zinc-950) 72%, transparent)"
          nodeColor={(node) => {
            if (live) {
              const liveData = node.data as {
                liveStatus?: CanvasNodeLiveStatus;
                waitingApproval?: boolean;
              } | undefined;
              const status = liveData?.waitingApproval ? "waiting_human" : liveData?.liveStatus;
              switch (status) {
                case "running":
                  return "#818cf8";
                case "completed":
                  return "#34d399";
                case "failed":
                  return "#f87171";
                case "waiting_human":
                  return "#fbbf24";
                case "skipped":
                  return "#52525b";
                default:
                  return "#3f3f46";
              }
            }
            switch (node.type) {
              case "agent":
                return "#6366f1";
              case "tool":
                return "#f59e0b";
              case "approval":
                return "#06b6d4";
              case "memory":
                return "#a855f7";
              case "condition":
                return "#f97316";
              case "input":
                return "#10b981";
              case "output":
                return "#3b82f6";
              default:
                return "#52525b";
            }
          }}
        />
        {showDataflowOverlay && dataflowProjection && (
          <>
            <DataflowOverlayLayer
              nodes={definition.nodes}
              projection={dataflowProjection}
              focusedNodeId={focusedOverlayNodeIds[0] ?? null}
              focusedNodeIds={focusedOverlayNodeIds}
            />
            <Panel position="top-left" className="!m-3">
              <DataflowLegend projection={dataflowProjection} />
            </Panel>
          </>
        )}
      </ReactFlow>

      {awaitingLiveGraph && (
        <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-950/80 text-center">
          <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />
          <p className="text-sm font-semibold text-zinc-300">Loading run graph…</p>
          <p className="max-w-sm text-xs leading-relaxed text-zinc-500">
            Waiting for the execution snapshot. The current draft is not shown as the live topology.
          </p>
        </div>
      )}

      {!live && definition.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
          <div
            data-testid="empty-canvas-starter-templates"
            className="pointer-events-auto w-full max-w-xl rounded-2xl border border-zinc-800/90 bg-zinc-950/92 p-5 shadow-2xl backdrop-blur-md"
          >
            <div className="mb-4 text-center">
              <p className="text-sm font-semibold text-zinc-100">Start with a multi-agent template</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                Click a pattern below for a 1-click starter graph, or drag an{" "}
                <span className={NODE_TYPE_META.input.iconText}>Input</span>, agents, and an{" "}
                <span className={NODE_TYPE_META.output.iconText}>Output</span> from the palette.
              </p>
            </div>
            <button
              type="button"
              data-testid="empty-canvas-describe-workflow"
              onClick={() => {
                if (typeof window !== "undefined") {
                  window.dispatchEvent(new CustomEvent("studio:open-workflow-architect"));
                }
              }}
              className="mb-3 flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-indigo-500/40 bg-indigo-950/35 px-3.5 py-2.5 text-left transition-colors hover:border-indigo-400/70 hover:bg-indigo-950/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-xs font-semibold text-indigo-100">Describe a Workflow</p>
                  <p className="text-[11px] text-indigo-200/80">
                    Type your team goal in plain language to synthesize a validated scaffold.
                  </p>
                </div>
              </div>
              <span className="shrink-0 rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                Architect
              </span>
            </button>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {STARTER_TEMPLATES.map((template) => {
                const Icon = template.icon;
                return (
                  <button
                    key={template.id}
                    type="button"
                    data-testid={`starter-template-${template.id}`}
                    onClick={() => applyStarterTemplate(template.id)}
                    className="group flex cursor-pointer flex-col items-start gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 text-left transition-all hover:border-indigo-500/50 hover:bg-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-xs font-semibold text-zinc-100 group-hover:text-indigo-200">
                        <Icon className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                        {template.title}
                      </span>
                      <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${template.accentClass}`}>
                        {template.badge}
                      </span>
                    </div>
                    <p className="text-[11px] leading-snug text-zinc-400">{template.summary}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
