"use client";

import React, { useMemo } from "react";
import { ViewportPortal } from "@xyflow/react";
import { AlertTriangle, Database, Link2 } from "lucide-react";
import type { DataflowProjection, WorkflowNode } from "@multi-agent/types";
import { cn } from "@/lib/utils";

interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

const DEFAULT_WIDTH = 224;
const CONDITION_WIDTH = 280;
const DEFAULT_HEIGHT = 112;

function buildNodeBoxes(
  nodes: WorkflowNode[],
  measuredDimensions?: Map<string, { width: number; height: number }>,
): Map<string, NodeBox> {
  const map = new Map<string, NodeBox>();
  for (const node of nodes) {
    const measured = measuredDimensions?.get(node.id);
    const width = measured?.width ?? (node.type === "condition" ? CONDITION_WIDTH : DEFAULT_WIDTH);
    const height = measured?.height ?? DEFAULT_HEIGHT;
    map.set(node.id, {
      x: node.position.x,
      y: node.position.y,
      width,
      height,
      cx: node.position.x + width / 2,
      cy: node.position.y + height / 2,
    });
  }
  return map;
}

function buildCurvedPath(
  source: NodeBox,
  target: NodeBox,
  curveBias: number,
): { d: string; midX: number; midY: number } {
  const sx = source.cx;
  const sy = source.cy;
  const tx = target.cx;
  const ty = target.cy;
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const offset = Math.min(90, Math.max(36, dist * 0.2)) * curveBias;
  const cx = (sx + tx) / 2 + nx * offset;
  const cy = (sy + ty) / 2 + ny * offset;
  const midX = 0.25 * sx + 0.5 * cx + 0.25 * tx;
  const midY = 0.25 * sy + 0.5 * cy + 0.25 * ty;
  return {
    d: `M ${sx} ${sy} Q ${cx} ${cy} ${tx} ${ty}`,
    midX,
    midY,
  };
}

export interface DataflowOverlayLayerProps {
  nodes: WorkflowNode[];
  measuredDimensions?: Map<string, { width: number; height: number }>;
  projection: DataflowProjection;
  focusedNodeId?: string | null;
  focusedNodeIds?: string[];
}

export function DataflowOverlayLayer({
  nodes,
  measuredDimensions,
  projection,
  focusedNodeId = null,
  focusedNodeIds,
}: DataflowOverlayLayerProps) {
  const boxes = useMemo(() => buildNodeBoxes(nodes, measuredDimensions), [nodes, measuredDimensions]);

  const resultConnectors = useMemo(
    () =>
      projection.resultDependencies
        .filter((dep) => dep.status === "valid" || dep.status === "unreachable")
        .map((dep, index) => {
          const source = boxes.get(dep.sourceNodeId);
          const target = boxes.get(dep.targetNodeId);
          if (!source || !target) return null;
          const bias = index % 2 === 0 ? -1 : 1;
          const curve = buildCurvedPath(source, target, bias * 1.15);
          return { dep, ...curve };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
    [projection.resultDependencies, boxes],
  );

  const sessionConnectors = useMemo(() => {
    const items: Array<{
      id: string;
      sessionKey: string;
      sourceNodeId: string;
      targetNodeId: string;
      groupNodeIds: string[];
      d: string;
      midX: number;
      midY: number;
    }> = [];
    for (const group of projection.sessionGroups) {
      for (const link of group.links) {
        const source = boxes.get(link.sourceNodeId);
        const target = boxes.get(link.targetNodeId);
        if (!source || !target) continue;
        const curve = buildCurvedPath(source, target, 1.35);
        items.push({
          id: link.id,
          sessionKey: group.sessionKey,
          sourceNodeId: link.sourceNodeId,
          targetNodeId: link.targetNodeId,
          groupNodeIds: group.nodeIds,
          ...curve,
        });
      }
    }
    return items;
  }, [projection.sessionGroups, boxes]);

  const memoryConnectors = useMemo(
    () =>
      projection.memoryCouplings
        .map((coupling, index) => {
          const source = boxes.get(coupling.writerNodeId);
          const target = boxes.get(coupling.readerNodeId);
          if (!source || !target) return null;
          const curve = buildCurvedPath(source, target, index % 2 === 0 ? 1.5 : -1.5);
          return { coupling, ...curve };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
    [projection.memoryCouplings, boxes],
  );

  const focusedSet = useMemo(() => {
    const ids =
      focusedNodeIds && focusedNodeIds.length > 0
        ? focusedNodeIds
        : focusedNodeId
          ? [focusedNodeId]
          : [];
    return ids.length > 0 ? new Set(ids) : null;
  }, [focusedNodeId, focusedNodeIds]);

  const hasFocus = focusedSet !== null;
  const isEndpointFocused = (a: string, b: string) =>
    !focusedSet || focusedSet.has(a) || focusedSet.has(b);
  const isSessionGroupFocused = (groupNodeIds: string[]) =>
    !focusedSet || groupNodeIds.some((id) => focusedSet.has(id));

  return (
    <ViewportPortal>
      <div
        data-testid="dataflow-overlay-layer"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-visible"
        style={{ zIndex: 5 }}
      >
        <svg className="pointer-events-none h-1 w-1 overflow-visible">
          <defs>
            <marker
              id="df-arrow-result"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--df-result-stroke, #38bdf8)" />
            </marker>
            <marker
              id="df-arrow-result-broken"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--df-result-broken-stroke, #fb7185)" />
            </marker>
            <marker
              id="df-arrow-memory"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--df-memory-stroke, #fbbf24)" />
            </marker>
          </defs>

          {resultConnectors.map(({ dep, d }) => {
            const focused = isEndpointFocused(dep.sourceNodeId, dep.targetNodeId);
            const broken = dep.status !== "valid";
            return (
              <path
                key={dep.id}
                data-overlay-kind="result"
                data-overlay-status={dep.status}
                data-dimmed={focused ? "false" : "true"}
                d={d}
                fill="none"
                stroke={
                  broken
                    ? "var(--df-result-broken-stroke, #fb7185)"
                    : "var(--df-result-stroke, #38bdf8)"
                }
                strokeWidth={focused && hasFocus ? 2.6 : 2}
                strokeDasharray={broken ? "6 3 2 3" : "4 4"}
                opacity={focused ? 1 : 0.16}
                markerEnd={broken ? "url(#df-arrow-result-broken)" : "url(#df-arrow-result)"}
              />
            );
          })}

          {sessionConnectors.map((link) => {
            const focused = isSessionGroupFocused(link.groupNodeIds);
            return (
              <path
                key={link.id}
                data-overlay-kind="session"
                data-session-key={link.sessionKey}
                data-dimmed={focused ? "false" : "true"}
                d={link.d}
                fill="none"
                stroke="var(--df-session-stroke, #c084fc)"
                strokeWidth={focused && hasFocus ? 2.6 : 2}
                strokeDasharray="10 4"
                opacity={focused ? 1 : 0.16}
              />
            );
          })}

          {memoryConnectors.map(({ coupling, d }) => {
            const focused = isEndpointFocused(coupling.writerNodeId, coupling.readerNodeId);
            return (
              <path
                key={coupling.id}
                data-overlay-kind="memory"
                data-memory-scope={coupling.memoryType}
                data-memory-key={coupling.key}
                data-dimmed={focused ? "false" : "true"}
                d={d}
                fill="none"
                stroke="var(--df-memory-stroke, #fbbf24)"
                strokeWidth={focused && hasFocus ? 2.6 : 2}
                strokeDasharray="2 4"
                opacity={focused ? 1 : 0.16}
                markerEnd="url(#df-arrow-memory)"
              />
            );
          })}
        </svg>

        {resultConnectors
          .filter(({ dep }) => dep.status !== "valid")
          .map(({ dep, midX, midY }) => {
            const focused = isEndpointFocused(dep.sourceNodeId, dep.targetNodeId);
            return (
              <div
                key={`label:${dep.id}`}
                style={{
                  transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)`,
                  opacity: focused ? 1 : 0.16,
                }}
                className="absolute inline-flex items-center gap-1 rounded-full border border-rose-500/70 bg-rose-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200 shadow-sm"
              >
                <AlertTriangle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>Unreachable ref</span>
              </div>
            );
          })}

        {sessionConnectors.map((link) => {
          const focused = isSessionGroupFocused(link.groupNodeIds);
          return (
            <div
              key={`label:${link.id}`}
              style={{
                transform: `translate(-50%, -50%) translate(${link.midX}px, ${link.midY}px)`,
                opacity: focused ? 1 : 0.16,
              }}
              className="absolute inline-flex max-w-[10rem] items-center gap-1 rounded-full border border-violet-500/60 bg-violet-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200 shadow-sm"
            >
              <Link2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span className="truncate font-mono">{link.sessionKey}</span>
            </div>
          );
        })}

        {memoryConnectors.map(({ coupling, midX, midY }) => {
          const focused = isEndpointFocused(coupling.writerNodeId, coupling.readerNodeId);
          return (
            <div
              key={`label:${coupling.id}`}
              style={{
                transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)`,
                opacity: focused ? 1 : 0.16,
              }}
              className={cn(
                "absolute inline-flex max-w-[11rem] items-center gap-1 rounded-full border border-amber-500/60 bg-amber-950/90 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200 shadow-sm",
              )}
            >
              <Database className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span className="truncate font-mono">
                {coupling.memoryType}:{coupling.key}
              </span>
            </div>
          );
        })}
      </div>
    </ViewportPortal>
  );
}
