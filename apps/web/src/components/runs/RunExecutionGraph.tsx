"use client";

import { useEffect, useMemo } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { AgentRecord, ToolRecord, WorkflowDefinition } from "@multi-agent/types";
import { evaluateWorkflowEdgeContracts, projectWorkflowDataflow } from "@multi-agent/types";
import { nodeLabel } from "@/lib/workflow/validation";
import { workflowNodeTypes } from "@/components/workflow/nodes/WorkflowNodes";
import { workflowEdgeTypes, resolveEdgeColor } from "@/components/workflow/edges/WorkflowEdge";
import { DataflowOverlayLayer } from "@/components/workflow/overlay/DataflowOverlayLayer";
import { DataflowLegend } from "@/components/workflow/overlay/DataflowLegend";
import { edgeLiveStyle } from "@/lib/runCanvasProjection";
import { projectApprovalSourceHandle } from "@/lib/workflow/canvasRoutingHandles";
import type { RunCanvasProjection } from "@/components/workflow/live/liveCanvas.types";
import { cn } from "@/lib/utils";

export interface RunExecutionGraphProps {
  definition: WorkflowDefinition;
  agents?: AgentRecord[];
  tools?: ToolRecord[];
  projection: RunCanvasProjection;
  selectedNodeId: string | null;
  activeReplayNodeId?: string | null;
  activeReplayEdgeId?: string | null;
  showDataflowOverlay?: boolean;
  onToggleDataflowOverlay?: () => void;
  onSelectNode: (nodeId: string | null) => void;
  className?: string;
}

function RunExecutionGraphInner({
  definition,
  agents = [],
  tools = [],
  projection,
  selectedNodeId,
  activeReplayNodeId,
  activeReplayEdgeId,
  showDataflowOverlay = false,
  onToggleDataflowOverlay,
  onSelectNode,
  className,
}: RunExecutionGraphProps) {
  const reactFlow = useReactFlow();
  const toolById = useMemo(() => new Map(tools.map((tool) => [tool.id, tool])), [tools]);
  const edgeContractReport = useMemo(() => evaluateWorkflowEdgeContracts(definition), [definition]);
  const dataflowProjection = useMemo(() => {
    if (!showDataflowOverlay) return null;
    return projectWorkflowDataflow(definition, {
      getNodeLabel: (node) => nodeLabel(node, agents, tools),
    });
  }, [showDataflowOverlay, definition, agents, tools]);

  useEffect(() => {
    if (!definition.nodes.length) return;
    let inner = 0;
    const frame = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        void reactFlow.fitView({ padding: 0.2, maxZoom: 1 });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(inner);
    };
  }, [definition.id, definition.nodes.length, reactFlow]);

  const rfNodes = useMemo<Node[]>(
    () =>
      definition.nodes.map((node) => {
        const agent =
          node.type === "agent"
            ? agents.find((item) => item.id === (node.config as { agentId?: string | null }).agentId)
            : undefined;
        const telemetry = projection.nodeTelemetry?.get(node.id);
        const iteration = projection.topologyHints?.iterationByNodeId?.[node.id];
        return {
          id: node.id,
          type: node.type,
          position: node.position,
          selected: selectedNodeId === node.id,
          draggable: false,
          connectable: false,
          data: {
            node,
            liveStatus: projection.nodeStatus.get(node.id) ?? "idle",
            waitingApproval: projection.waitingApprovalNodeIds.has(node.id),
            liveActiveTool: telemetry?.activeTool,
            liveToolCallCount: telemetry?.toolCallCount,
            liveIsThinking: telemetry?.isThinking,
            liveTokens: telemetry?.tokens,
            liveDurationMs: telemetry?.durationMs,
            liveModel: telemetry?.model,
            liveLoopIteration: iteration?.current,
            liveFanoutSummary: telemetry?.fanoutSummary,
            isReplayActive: activeReplayNodeId === node.id,
            agent,
            tool: node.type === "tool" ? toolById.get((node.config as { toolId?: string | null }).toolId ?? "") : undefined,
            issueCount: 0,
            ...(dataflowProjection
              ? {
                  overlaySession: dataflowProjection.sessionByNodeId[node.id],
                  overlayMemory: dataflowProjection.memoryByNodeId[node.id],
                  overlayBrokenRefCount: dataflowProjection.brokenResultRefsByNodeId[node.id]?.length ?? 0,
                }
              : {}),
          },
        };
      }),
    [definition.nodes, agents, toolById, projection, selectedNodeId, activeReplayNodeId, dataflowProjection],
  );

  const rfEdges = useMemo<Edge[]>(() => {
    const runActive = projection.runActive ?? true;
    return definition.edges.map((edge) => {
      const sourceNode = definition.nodes.find((node) => node.id === edge.source);
      const traversed = projection.traversedEdgeIds.has(edge.id);
      const markerColor = resolveEdgeColor(edge, { traversed, selected: false });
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
        markerEnd: { type: MarkerType.ArrowClosed, color: markerColor, width: 16, height: 16 },
        data: {
          edge,
          readOnly: true,
          contractDiagnostic: edgeContractReport.byEdgeId[edge.id],
          showCompatibleContractPill: showDataflowOverlay,
          isReplayActive: activeReplayEdgeId === edge.id,
          ...edgeLiveStyle(edge, traversed, runActive),
        },
      };
    });
  }, [definition.edges, definition.nodes, projection, edgeContractReport, showDataflowOverlay, activeReplayEdgeId]);

  return (
    <div className={cn("relative h-[420px] min-h-[320px] overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950", className)}>
      {onToggleDataflowOverlay && (
        <button
          type="button"
          aria-pressed={showDataflowOverlay}
          onClick={onToggleDataflowOverlay}
          className="absolute right-3 top-3 z-10 rounded border border-zinc-700 bg-zinc-900/90 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-indigo-400"
        >
          Dataflow & State
        </button>
      )}
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={workflowNodeTypes}
        edgeTypes={workflowEdgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        panOnDrag
        zoomOnScroll
        minZoom={0.15}
        maxZoom={2.5}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} color="var(--color-zinc-800)" gap={18} size={1.2} />
        <Controls position="bottom-left" showInteractive={false} className="!rounded-lg !border !border-zinc-800 !bg-zinc-900" />
        <MiniMap position="bottom-right" pannable zoomable className="!rounded-lg !border !border-zinc-800 !bg-zinc-900" />
        {showDataflowOverlay && dataflowProjection && (
          <>
            <DataflowOverlayLayer nodes={definition.nodes} projection={dataflowProjection} focusedNodeId={selectedNodeId} focusedNodeIds={selectedNodeId ? [selectedNodeId] : []} />
            <Panel position="top-left" className="!m-3">
              <DataflowLegend projection={dataflowProjection} />
            </Panel>
          </>
        )}
      </ReactFlow>
    </div>
  );
}

export function RunExecutionGraph(props: RunExecutionGraphProps) {
  return (
    <ReactFlowProvider>
      <RunExecutionGraphInner {...props} />
    </ReactFlowProvider>
  );
}
