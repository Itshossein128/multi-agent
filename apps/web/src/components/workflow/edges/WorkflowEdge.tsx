"use client";

import React from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  EdgeProps,
  EdgeTypes,
  getSmoothStepPath,
} from "@xyflow/react";
import { AlertTriangle, CheckCircle2, CircleAlert, GitBranch, RotateCcw, X } from "lucide-react";
import { WorkflowEdge, type EdgeContractDiagnostic } from "@/lib/workflow/types";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { cn } from "@/lib/utils";

type EdgeSemanticTone = "emerald" | "rose" | "amber" | "purple" | "neutral";

function resolveSemanticTone(edge?: Pick<WorkflowEdge, "kind" | "branchKey">): EdgeSemanticTone {
  if (edge?.kind !== "conditional") return "neutral";
  const key = (edge.branchKey ?? "").trim().toLowerCase();
  if (key === "approved" || key === "pass" || key === "passed" || key === "approve") {
    return "emerald";
  }
  if (key === "rejected" || key === "fail" || key === "failed" || key === "reject") {
    return "rose";
  }
  if (
    key === "needs_clarification" ||
    key === "exhausted" ||
    key === "loop_limit_exceeded" ||
    key === "timeout"
  ) {
    return "amber";
  }
  return "purple";
}

const SEMANTIC_HEX: Record<Exclude<EdgeSemanticTone, "neutral">, string> = {
  emerald: "#34d399",
  rose: "#fb7185",
  amber: "#fbbf24",
  purple: "#c084fc",
};

const SEMANTIC_PILL_CLASS: Record<EdgeSemanticTone, string> = {
  emerald: "border-emerald-500/45 bg-emerald-950/90 text-emerald-300 hover:border-emerald-400",
  rose: "border-rose-500/45 bg-rose-950/90 text-rose-300 hover:border-rose-400",
  amber: "border-amber-500/45 bg-amber-950/90 text-amber-300 hover:border-amber-400",
  purple: "border-purple-500/40 bg-zinc-950/90 text-purple-300 hover:border-purple-400",
  neutral: "border-zinc-700 bg-zinc-950/90 text-zinc-400 hover:border-zinc-500",
};

/** Resolve canonical stroke & marker color so FlowCanvas arrow markers stay synchronized with WorkflowEdge. */
export function resolveEdgeColor(
  edge?: Pick<WorkflowEdge, "kind" | "branchKey">,
  options: { traversed?: boolean; selected?: boolean } = {},
): string {
  const tone = resolveSemanticTone(edge);
  if (options.traversed) {
    return tone === "neutral" ? "#818cf8" : SEMANTIC_HEX[tone];
  }
  if (options.selected) {
    return "#818cf8";
  }
  return tone === "neutral" ? "#52525b" : SEMANTIC_HEX[tone];
}

function WorkflowEdgeComponent(props: EdgeProps) {
  const {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    markerEnd,
    selected,
  } = props;
  const edge = (props.data as { edge?: WorkflowEdge } | undefined)?.edge;
  const contractDiagnostic = (props.data as { contractDiagnostic?: EdgeContractDiagnostic } | undefined)
    ?.contractDiagnostic;
  const showCompatibleContractPill = Boolean(
    (props.data as { showCompatibleContractPill?: boolean } | undefined)?.showCompatibleContractPill,
  );
  const readOnly = Boolean(props.data?.readOnly);
  const parallelIndex = Number((props.data as { parallelIndex?: number } | undefined)?.parallelIndex ?? 0);
  const parallelCount = Number((props.data as { parallelCount?: number } | undefined)?.parallelCount ?? 1);
  const selectEdgeOnly = useWorkflowStore((s) => s.selectEdgeOnly);
  const removeEdges = useWorkflowStore((s) => s.removeEdges);

  const parallelOffset = parallelCount > 1 ? (parallelIndex - (parallelCount - 1) / 2) * 34 : 0;
  const hasCoords =
    typeof sourceX === "number" &&
    typeof sourceY === "number" &&
    typeof targetX === "number" &&
    typeof targetY === "number";
  const isBackEdge =
    hasCoords &&
    sourceY >= targetY &&
    (sourceX !== targetX || sourceY !== targetY);

  let path: string;
  let labelX: number;
  let labelY: number;

  if (isBackEdge) {
    const side = targetX < sourceX - 40 ? -1 : 1;
    const spanY = Math.max(80, sourceY - targetY);
    const curveOffset = (Math.max(115, spanY * 0.42) + Math.abs(parallelOffset)) * side;
    const c1x = sourceX + curveOffset;
    const c1y = sourceY + 52;
    const c2x = targetX + curveOffset;
    const c2y = targetY - 52;
    path = `M ${sourceX} ${sourceY} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${targetX} ${targetY}`;
    labelX = 0.125 * sourceX + 0.375 * c1x + 0.375 * c2x + 0.125 * targetX;
    labelY = 0.125 * sourceY + 0.375 * c1y + 0.375 * c2y + 0.125 * targetY;
  } else {
    const [smoothPath, smoothLabelX, smoothLabelY] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 14,
      ...(parallelOffset !== 0 && hasCoords
        ? { offset: 22 + Math.abs(parallelOffset), centerX: (sourceX + targetX) / 2 + parallelOffset }
        : {}),
    });
    path = smoothPath;
    labelX = smoothLabelX + parallelOffset;
    labelY = smoothLabelY + (parallelCount > 1 ? (parallelIndex - (parallelCount - 1) / 2) * 14 : 0);
  }

  const traversed = Boolean(props.data?.traversed);
  const animated = traversed && Boolean(props.data?.liveAnimated);
  const replayActive = Boolean(props.data?.isReplayActive);
  const isConditional = edge?.kind === "conditional";
  const tone = resolveSemanticTone(edge);
  const stroke = resolveEdgeColor(edge, { traversed, selected });
  const rawLabel = isConditional ? edge?.branchKey || "branch?" : edge?.label;
  const chipLabel = rawLabel !== undefined && rawLabel !== "" ? rawLabel : isBackEdge ? "Loop" : undefined;

  const contractStatus = contractDiagnostic?.status;
  const showContractPill =
    contractDiagnostic !== undefined &&
    (contractStatus === "warning" ||
      contractStatus === "incompatible" ||
      (showCompatibleContractPill && contractStatus === "compatible"));
  const contractPillMeta =
    contractStatus === "compatible"
      ? {
          label: "Contract OK",
          Icon: CheckCircle2,
          style: {
            backgroundColor: "var(--df-pill-ok-bg, rgba(6, 78, 59, 0.92))",
            borderColor: "var(--df-pill-ok-border, rgba(52, 211, 153, 0.55))",
            color: "var(--df-pill-ok-text, #a7f3d0)",
          },
        }
      : contractStatus === "warning"
        ? {
            label: "Partial",
            Icon: AlertTriangle,
            style: {
              backgroundColor: "var(--df-pill-warn-bg, rgba(69, 26, 3, 0.92))",
              borderColor: "var(--df-pill-warn-border, rgba(251, 191, 36, 0.6))",
              color: "var(--df-pill-warn-text, #fde68a)",
            },
          }
        : {
            label: "Mismatch",
            Icon: CircleAlert,
            style: {
              backgroundColor: "var(--df-pill-err-bg, rgba(76, 5, 25, 0.94))",
              borderColor: "var(--df-pill-err-border, rgba(251, 113, 133, 0.7))",
              color: "var(--df-pill-err-text, #fecdd3)",
            },
          };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className={animated ? "workflow-live-edge" : undefined}
        markerEnd={markerEnd}
        style={{
          stroke,
          strokeWidth: replayActive ? 4 : traversed ? 3 : selected ? 2.4 : 1.8,
          filter: replayActive ? `drop-shadow(0 0 6px ${stroke})` : traversed ? `drop-shadow(0 0 4px ${stroke})` : undefined,
          strokeDasharray: isConditional ? "7 5" : animated ? "6 4" : undefined,
        }}
      />
      <EdgeLabelRenderer>
        {((chipLabel !== undefined && chipLabel !== "") || showContractPill) && (
          <div
            className="nodrag nopan pointer-events-auto absolute flex items-center gap-1"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            {chipLabel !== undefined && chipLabel !== "" && (
              <div
                data-edge-tone={tone}
                data-edge-loop={isBackEdge ? "true" : undefined}
                className={cn(
                  "inline-flex items-center overflow-hidden rounded-full border text-[10px] font-semibold transition-colors",
                  selected
                    ? "border-indigo-400 bg-indigo-950/90 text-indigo-200"
                    : SEMANTIC_PILL_CLASS[tone]
                )}
              >
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!readOnly) selectEdgeOnly(id);
                  }}
                  className={cn(
                    "flex items-center gap-1 py-0.5 pl-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400",
                    readOnly ? "pr-2 cursor-default" : "pr-1.5 cursor-pointer",
                  )}
                >
                  {isBackEdge ? (
                    <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  ) : isConditional ? (
                    <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  ) : null}
                  <span>{chipLabel}</span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    aria-label="Delete edge"
                    title="Delete edge"
                    onClick={(event) => {
                      event.stopPropagation();
                      removeEdges([id]);
                    }}
                    className="flex items-center justify-center rounded-full py-0.5 pl-0.5 pr-1.5 text-zinc-500 transition-colors hover:text-red-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400 cursor-pointer"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {showContractPill && contractDiagnostic && (
              <button
                type="button"
                data-testid={`edge-contract-pill-${id}`}
                data-contract-status={contractDiagnostic.status}
                aria-label={`Edge contract status: ${contractPillMeta.label}. ${contractDiagnostic.summary}`}
                title={contractDiagnostic.summary}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!readOnly) selectEdgeOnly(id);
                }}
                style={contractPillMeta.style}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold shadow-sm transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
                  readOnly ? "cursor-default" : "cursor-pointer hover:opacity-90",
                )}
              >
                <contractPillMeta.Icon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>{contractPillMeta.label}</span>
              </button>
            )}
          </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
}

/** React Flow edge-type registry — add new edge types here. */
export const workflowEdgeTypes: EdgeTypes = {
  workflow: WorkflowEdgeComponent,
};
