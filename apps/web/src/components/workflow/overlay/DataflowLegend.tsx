"use client";

import React from "react";
import { AlertTriangle, CornerDownRight, Database, Link2, Network, Repeat } from "lucide-react";
import type { DataflowProjection } from "@multi-agent/types";

export interface DataflowLegendProps {
  projection: DataflowProjection;
}

function StrokeSample({ stroke, dashArray }: { stroke: string; dashArray: string }) {
  return (
    <svg width="20" height="8" viewBox="0 0 20 8" className="shrink-0" aria-hidden="true">
      <line
        x1="1"
        y1="4"
        x2="19"
        y2="4"
        stroke={stroke}
        strokeWidth="2"
        strokeDasharray={dashArray}
      />
    </svg>
  );
}

export function DataflowLegend({ projection }: DataflowLegendProps) {
  const brokenCount = Object.values(projection.brokenResultRefsByNodeId).reduce(
    (sum, list) => sum + list.length,
    0,
  );
  const validResultCount = projection.resultDependencies.length - brokenCount;
  const nodeSessionCount = Object.values(projection.sessionByNodeId).filter(
    (indicator) => indicator.mode === "node",
  ).length;
  const memoryCouplingCount = projection.memoryCouplings.length;

  return (
    <aside
      data-testid="dataflow-legend"
      role="region"
      aria-label="Dataflow & State overlay legend"
      className="pointer-events-auto w-64 rounded-xl border border-zinc-800/90 bg-zinc-950/92 p-2.5 text-[11px] text-zinc-200 shadow-xl backdrop-blur-md"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-100">
          <Network className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          Dataflow &amp; State
        </span>
        <span className="rounded border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider text-zinc-400">
          Read-only
        </span>
      </div>

      <ul className="space-y-1.5 text-[10px]">
        <li className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-sky-300">
            <StrokeSample stroke="var(--df-result-stroke, #38bdf8)" dashArray="4 4" />
            <CornerDownRight className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Upstream result</span>
          </span>
          <span className="font-mono text-zinc-400">{validResultCount}</span>
        </li>

        <li className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-rose-300">
            <StrokeSample stroke="var(--df-result-broken-stroke, #fb7185)" dashArray="6 3 2 3" />
            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Broken / unreachable ref</span>
          </span>
          <span className="font-mono text-zinc-400">{brokenCount}</span>
        </li>

        <li className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-violet-300">
            <StrokeSample stroke="var(--df-session-stroke, #c084fc)" dashArray="10 4" />
            <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Shared session</span>
          </span>
          <span className="font-mono text-zinc-400">{projection.sessionGroups.length}</span>
        </li>

        <li className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-indigo-300">
            <span className="inline-flex w-5 justify-center" aria-hidden="true">
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
            </span>
            <Repeat className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Node persistent session</span>
          </span>
          <span className="font-mono text-zinc-400">{nodeSessionCount}</span>
        </li>

        <li className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-amber-300">
            <StrokeSample stroke="var(--df-memory-stroke, #fbbf24)" dashArray="2 4" />
            <Database className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Memory key coupling</span>
          </span>
          <span className="font-mono text-zinc-400">{memoryCouplingCount}</span>
        </li>
      </ul>
    </aside>
  );
}
