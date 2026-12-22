"use client";

import React from "react";
import { Handle, Position, type NodeProps, type NodeTypes } from "@xyflow/react";
import {
  AlertTriangle,
  Bot,
  CircleAlert,
  Database,
  Info,
  Plug,
  Sparkles,
  Target,
  Workflow,
  Wrench,
} from "lucide-react";
import type {
  GovernanceHealthSignal,
  OrganizationReportingRole,
  OrganizationTopologyResponse,
  TopologyAgentNode,
  TopologyMemoryNamespace,
  TopologyToolGroup,
  TopologyWorkflowNode,
} from "@multi-agent/types";
import { cn } from "@/lib/utils";

const HANDLE_CLASS = "!h-2 !w-2 !border !border-zinc-950 !bg-zinc-500";

export function HealthBadge({ signal }: { signal: GovernanceHealthSignal }) {
  const Icon =
    signal.severity === "error"
      ? CircleAlert
      : signal.severity === "warning"
        ? AlertTriangle
        : Info;
  const tone =
    signal.severity === "error"
      ? "border-red-500/40 bg-red-950/50 text-red-200"
      : signal.severity === "warning"
        ? "border-amber-500/40 bg-amber-950/45 text-amber-200"
        : "border-sky-500/35 bg-sky-950/45 text-sky-200";
  return (
    <span
      data-testid={`health-badge-${signal.kind}`}
      title={signal.description}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
        tone,
      )}
    >
      <Icon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{signal.title}</span>
    </span>
  );
}

function OrgAgentNodeComponent({ data, selected }: NodeProps) {
  const {
    agent,
    role,
    ownedGoalCount = 0,
    workflowCount = 0,
    dimmed = false,
    healthSignals = [],
  } = data as {
    agent: TopologyAgentNode;
    role: OrganizationReportingRole | null;
    ownedGoalCount?: number;
    workflowCount?: number;
    dimmed?: boolean;
    healthSignals?: GovernanceHealthSignal[];
  };
  const roleBadge = role ? role.toUpperCase() : "UNASSIGNED";

  return (
    <div
      data-testid={`topology-node-agent-${agent.id}`}
      className={cn(
        "w-60 rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-lg transition-all",
        selected ? "border-indigo-400 ring-2 ring-indigo-500/40" : "border-zinc-800 hover:border-zinc-600",
        !agent.enabled && "border-red-500/50",
        dimmed && "opacity-25",
      )}
    >
      <Handle type="target" position={Position.Top} className={HANDLE_CLASS} />
      <Handle type="target" position={Position.Left} id="in-left" className={HANDLE_CLASS} />
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p dir="auto" className="truncate text-xs font-semibold text-zinc-100">{agent.name}</p>
            <p className="truncate text-[10px] text-zinc-400">{agent.backendLabel}</p>
          </div>
        </div>
        <span
          className={cn(
            "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold tracking-wider",
            role === "ceo"
              ? "bg-amber-500/20 text-amber-200"
              : role === "manager"
                ? "bg-indigo-500/20 text-indigo-200"
                : role === "member"
                  ? "bg-emerald-500/15 text-emerald-200"
                  : "bg-zinc-800 text-zinc-400",
          )}
        >
          {roleBadge}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400">
        <span>{workflowCount} workflow{workflowCount === 1 ? "" : "s"}</span>
        <span>·</span>
        <span>{ownedGoalCount} goal{ownedGoalCount === 1 ? "" : "s"}</span>
        {!agent.enabled && <span className="font-semibold text-red-300">· Disabled</span>}
      </div>
      {healthSignals.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {healthSignals.slice(0, 2).map((signal) => (
            <HealthBadge key={signal.id} signal={signal} />
          ))}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} className={HANDLE_CLASS} />
      <Handle type="source" position={Position.Right} id="out-right" className={HANDLE_CLASS} />
    </div>
  );
}

function OrgGoalNodeComponent({ data, selected }: NodeProps) {
  const { goal, taskTotal = 0, taskDone = 0, hasStrategy = false, healthSignals = [] } = data as {
    goal: OrganizationTopologyResponse["goals"][number];
    taskTotal?: number;
    taskDone?: number;
    hasStrategy?: boolean;
    healthSignals?: GovernanceHealthSignal[];
  };
  return (
    <div
      data-testid={`topology-node-goal-${goal.id}`}
      className={cn(
        "w-56 rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-lg transition-all",
        selected ? "border-emerald-400 ring-2 ring-emerald-500/35" : "border-zinc-800 hover:border-zinc-600",
      )}
    >
      <Handle type="target" position={Position.Top} className={HANDLE_CLASS} />
      <div className="flex items-start gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-300">
          <Target className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p dir="auto" className="truncate text-xs font-semibold text-zinc-100">{goal.title}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400">
            <span className="rounded bg-zinc-900 px-1.5 py-0.5 capitalize text-zinc-300">{goal.status}</span>
            {hasStrategy && (
              <span className="inline-flex items-center gap-0.5 rounded bg-purple-950/60 px-1.5 py-0.5 text-purple-200">
                <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                Strategy
              </span>
            )}
            <span>{taskDone}/{taskTotal} tasks</span>
          </div>
        </div>
      </div>
      {healthSignals.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {healthSignals.slice(0, 1).map((signal) => (
            <HealthBadge key={signal.id} signal={signal} />
          ))}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} className={HANDLE_CLASS} />
    </div>
  );
}

function CapabilityWorkflowNodeComponent({ data, selected }: NodeProps) {
  const { workflow, dimmed = false, healthSignals = [] } = data as {
    workflow: TopologyWorkflowNode;
    dimmed?: boolean;
    healthSignals?: GovernanceHealthSignal[];
  };
  return (
    <div
      data-testid={`topology-node-workflow-${workflow.id}`}
      className={cn(
        "w-56 rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-lg transition-all",
        selected ? "border-blue-400 ring-2 ring-blue-500/35" : "border-zinc-800 hover:border-zinc-600",
        dimmed && "opacity-25",
      )}
    >
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-500/15 text-blue-300">
          <Workflow className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p dir="auto" className="truncate text-xs font-semibold text-zinc-100">{workflow.name}</p>
          <p className="truncate text-[10px] text-zinc-400">{workflow.archetype}</p>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-400">
        <span>{workflow.agentIds.length} agent{workflow.agentIds.length === 1 ? "" : "s"}</span>
        <span>·</span>
        <span>{workflow.toolIds.length} tool{workflow.toolIds.length === 1 ? "" : "s"}</span>
      </div>
      {healthSignals.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {healthSignals.slice(0, 1).map((signal) => (
            <HealthBadge key={signal.id} signal={signal} />
          ))}
        </div>
      )}
      <Handle type="source" position={Position.Right} className={HANDLE_CLASS} />
    </div>
  );
}

function CapabilityToolGroupNodeComponent({ data, selected }: NodeProps) {
  const { group, dimmed = false, healthSignals = [] } = data as {
    group: TopologyToolGroup;
    dimmed?: boolean;
    healthSignals?: GovernanceHealthSignal[];
  };
  const isMcp = group.kind === "mcp_server";
  return (
    <div
      data-testid={`topology-node-tool-${group.id}`}
      className={cn(
        "w-56 rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-lg transition-all",
        selected ? "border-violet-400 ring-2 ring-violet-500/35" : "border-zinc-800 hover:border-zinc-600",
        dimmed && "opacity-25",
      )}
    >
      <Handle type="target" position={Position.Left} className={HANDLE_CLASS} />
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
            isMcp ? "bg-violet-500/15 text-violet-300" : "bg-amber-500/15 text-amber-300",
          )}
        >
          {isMcp ? <Plug className="h-4 w-4" aria-hidden="true" /> : <Wrench className="h-4 w-4" aria-hidden="true" />}
        </span>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-zinc-100">{group.label}</p>
          <p className="truncate text-[10px] text-zinc-400">
            {group.category} · {group.toolIds.length} tool{group.toolIds.length === 1 ? "" : "s"}
          </p>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-400">
        <span>{group.agentIds.length} agent{group.agentIds.length === 1 ? "" : "s"}</span>
        <span>·</span>
        <span>{group.workflowIds.length} workflow{group.workflowIds.length === 1 ? "" : "s"}</span>
      </div>
      {healthSignals.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {healthSignals.slice(0, 1).map((signal) => (
            <HealthBadge key={signal.id} signal={signal} />
          ))}
        </div>
      )}
    </div>
  );
}

function CapabilityMemoryNodeComponent({ data, selected }: NodeProps) {
  const { namespace, dimmed = false } = data as {
    namespace: TopologyMemoryNamespace;
    dimmed?: boolean;
  };
  return (
    <div
      data-testid={`topology-node-memory-${namespace.id}`}
      className={cn(
        "w-52 rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-lg transition-all",
        selected ? "border-cyan-400 ring-2 ring-cyan-500/35" : "border-zinc-800 hover:border-zinc-600",
        dimmed && "opacity-25",
      )}
    >
      <Handle type="target" position={Position.Left} className={HANDLE_CLASS} />
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300">
          <Database className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-zinc-100">{namespace.label}</p>
          <p className="truncate text-[10px] capitalize text-zinc-400">
            {namespace.scope} memory
            {typeof namespace.entryCount === "number"
              ? ` · ${namespace.entryCount}${namespace.entryCount >= 100 ? "+" : ""} entr${namespace.entryCount === 1 ? "y" : "ies"}`
              : ""}
          </p>
        </div>
      </div>
    </div>
  );
}

export const organizationTopologyNodeTypes: NodeTypes = {
  orgAgent: OrgAgentNodeComponent,
  orgGoal: OrgGoalNodeComponent,
  capabilityWorkflow: CapabilityWorkflowNodeComponent,
  capabilityToolGroup: CapabilityToolGroupNodeComponent,
  capabilityMemory: CapabilityMemoryNodeComponent,
};
