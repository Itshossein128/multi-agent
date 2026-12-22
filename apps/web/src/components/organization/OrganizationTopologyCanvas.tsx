"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  AlertTriangle,
  Bot,
  CircleAlert,
  Database,
  Network,
  Plug,
  Plus,
  Search,
  Sparkles,
  Workflow,
  X,
} from "lucide-react";
import type { GovernanceHealthKind, OrganizationTopologyResponse } from "@multi-agent/types";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { cn } from "@/lib/utils";
import {
  buildCapabilityMapLayout,
  buildOrgChartLayout,
  type SelectedTopologyEntity,
  type TopologyEntityType,
  type TopologyLens,
} from "./organizationTopologyLayout";
import { organizationTopologyNodeTypes } from "./OrganizationTopologyNodes";
import {
  OrganizationTopologyInspector,
  type TopologyInspectorMode,
} from "./OrganizationTopologyInspector";

const ENTITY_FILTER_OPTIONS: Array<{
  type: TopologyEntityType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { type: "workflow", label: "Workflows", icon: Workflow },
  { type: "agent", label: "Agents", icon: Bot },
  { type: "tool_group", label: "Tools & MCP", icon: Plug },
  { type: "memory", label: "Memory", icon: Database },
];

const HEALTH_LABELS: Record<GovernanceHealthKind, string> = {
  disabled_agent_in_workflow: "Disabled in workflow",
  orphan_agent_no_reporting_line: "No reporting line",
  unassigned_goal: "Unassigned goals",
  shared_mcp_server: "Shared MCP",
};

export interface OrganizationTopologyCanvasProps {
  topology: OrganizationTopologyResponse;
  projects: Array<{ id: string; name: string }>;
  readOnly: boolean;
  onMutated: () => Promise<void> | void;
}

export function OrganizationTopologyCanvas({
  topology,
  projects,
  readOnly,
  onMutated,
}: OrganizationTopologyCanvasProps) {
  const orgUrl = useOrgPath();
  const [lens, setLens] = useState<TopologyLens>("org-chart");
  const [selection, setSelection] = useState<SelectedTopologyEntity | null>(null);
  const [inspectorMode, setInspectorMode] = useState<TopologyInspectorMode>("entity");
  const [createGoalDefaults, setCreateGoalDefaults] = useState<{
    ownerAgentId?: string;
    parentGoalId?: string;
  }>({});
  const [search, setSearch] = useState("");
  const [entityTypes, setEntityTypes] = useState<TopologyEntityType[]>([]);
  const [healthKind, setHealthKind] = useState<GovernanceHealthKind | "all">("all");

  const healthCounts = useMemo(() => {
    const map = new Map<GovernanceHealthKind, number>();
    for (const signal of topology.healthSignals) {
      map.set(signal.kind, (map.get(signal.kind) ?? 0) + 1);
    }
    return map;
  }, [topology.healthSignals]);

  const orgChart = useMemo(() => buildOrgChartLayout(topology), [topology]);
  const capabilityMap = useMemo(
    () => buildCapabilityMapLayout(topology, { search, entityTypes, healthKind }),
    [topology, search, entityTypes, healthKind],
  );

  const activeGraph = lens === "org-chart" ? orgChart : capabilityMap;

  const isEmpty =
    lens === "org-chart"
      ? topology.agents.length === 0 && topology.goals.length === 0
      : topology.agents.length === 0 &&
        topology.workflows.length === 0 &&
        topology.toolGroups.length === 0;

  const toggleEntityType = (type: TopologyEntityType) => {
    setEntityTypes((prev) =>
      prev.includes(type) ? prev.filter((item) => item !== type) : [...prev, type],
    );
  };

  return (
    <div
      data-testid="organization-topology-canvas"
      className="flex flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/80"
    >
      {/* Lens & Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-800 bg-zinc-950/90 px-3.5 py-2.5">
        <div
          role="tablist"
          aria-label="Topology lens"
          className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={lens === "org-chart"}
            data-testid="lens-org-chart"
            onClick={() => {
              setLens("org-chart");
              setSelection(null);
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
              lens === "org-chart" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100",
            )}
          >
            <Network className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Org Chart &amp; Goal Hierarchy</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={lens === "capability-map"}
            data-testid="lens-capability-map"
            onClick={() => {
              setLens("capability-map");
              setSelection(null);
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
              lens === "capability-map" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100",
            )}
          >
            <Plug className="h-3.5 w-3.5" aria-hidden="true" />
            <span>System Capability Map</span>
          </button>
        </div>

        {lens === "org-chart" && !readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="topology-new-goal-btn"
              onClick={() => {
                setSelection(null);
                setCreateGoalDefaults({});
                setInspectorMode("create-goal");
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-2.5 text-xs font-medium text-emerald-200 hover:bg-emerald-950/55 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Goal</span>
            </button>
            <button
              type="button"
              data-testid="topology-strategy-btn"
              onClick={() => {
                setSelection(null);
                setInspectorMode("request-strategy");
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-purple-500/40 bg-purple-950/30 px-2.5 text-xs font-medium text-purple-200 hover:bg-purple-950/50 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Request Strategy</span>
            </button>
          </div>
        )}

        {lens === "capability-map" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
              <input
                type="search"
                aria-label="Filter capability map"
                data-testid="capability-map-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search nodes, MCP…"
                className="h-8 w-56 rounded-lg border border-zinc-800 bg-zinc-900 pl-8 pr-7 text-xs text-zinc-100 placeholder-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear capability search"
                  onClick={() => setSearch("")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by entity type">
              <button
                type="button"
                aria-pressed={entityTypes.length === 0}
                onClick={() => setEntityTypes([])}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                  entityTypes.length === 0
                    ? "border-indigo-400 bg-indigo-600/25 text-indigo-100 ring-1 ring-inset ring-indigo-500/40"
                    : "border-zinc-800/80 bg-zinc-950/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200",
                )}
              >
                <span>All</span>
              </button>
              {ENTITY_FILTER_OPTIONS.map(({ type, label, icon: Icon }) => {
                const active = entityTypes.includes(type);
                return (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleEntityType(type)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                      active
                        ? "border-indigo-400 bg-indigo-600/25 text-indigo-100 ring-1 ring-inset ring-indigo-500/40"
                        : "border-zinc-800/80 bg-zinc-950/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200",
                    )}
                  >
                    <Icon className="h-3 w-3" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Governance Health Signal Strip */}
      {topology.healthSignals.length > 0 && (
        <div
          data-testid="governance-health-bar"
          className="flex flex-wrap items-center gap-1.5 border-b border-zinc-800/80 bg-zinc-900/35 px-3.5 py-2 text-[11px]"
        >
          <span className="mr-1 font-semibold uppercase tracking-wider text-zinc-400 text-[10px]">
            Health Signals:
          </span>
          {(Object.keys(HEALTH_LABELS) as GovernanceHealthKind[]).map((kind) => {
            const count = healthCounts.get(kind) ?? 0;
            if (count === 0) return null;
            const active = healthKind === kind;
            const Icon = kind === "disabled_agent_in_workflow" ? CircleAlert : AlertTriangle;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                data-testid={`health-filter-${kind}`}
                onClick={() => {
                  setLens("capability-map");
                  setHealthKind((prev) => (prev === kind ? "all" : kind));
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors cursor-pointer",
                  active
                    ? "border-amber-400 bg-amber-500/25 text-amber-100"
                    : kind === "disabled_agent_in_workflow"
                      ? "border-red-500/40 bg-red-950/40 text-red-200 hover:bg-red-950/60"
                      : "border-amber-500/35 bg-amber-950/30 text-amber-200 hover:bg-amber-950/50",
                )}
              >
                <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{HEALTH_LABELS[kind]} ({count})</span>
              </button>
            );
          })}
          {healthKind !== "all" && (
            <button
              type="button"
              onClick={() => setHealthKind("all")}
              className="ml-1 text-indigo-300 hover:underline cursor-pointer"
            >
              Clear filter
            </button>
          )}
        </div>
      )}

      {/* Main Canvas + Side Inspector */}
      <div className="flex min-h-[540px] h-[calc(100dvh-280px)] flex-col lg:flex-row">
        <div className="relative h-full min-h-[540px] min-w-0 flex-1 bg-zinc-950">
          {isEmpty ? (
            <div className="flex h-full flex-col items-center justify-center p-6 text-center">
              <Bot className="mb-3 h-8 w-8 text-zinc-500" aria-hidden="true" />
              <p className="text-sm font-semibold text-zinc-200">No organization entities yet</p>
              <p className="mt-1 max-w-sm text-xs text-zinc-400">
                Create agents and workflows to visualize your reporting lines, goal hierarchy, and cross-system capabilities.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Link
                  href={orgUrl("/org/agents")}
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  Open Agent Registry
                </Link>
                {!readOnly && (
                  <button
                    type="button"
                    data-testid="topology-empty-create-goal"
                    onClick={() => {
                      setSelection(null);
                      setCreateGoalDefaults({});
                      setInspectorMode("create-goal");
                    }}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-3.5 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-950/55 cursor-pointer"
                  >
                    Create first goal
                  </button>
                )}
                <Link
                  href={orgUrl("/org")}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  Open Workflow Studio
                </Link>
              </div>
            </div>
          ) : (
            <ReactFlowProvider>
              <ReactFlow
                key={lens}
                nodes={activeGraph.nodes}
                edges={activeGraph.edges}
                nodeTypes={organizationTopologyNodeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                onNodeClick={(_event, node) => {
                  const sep = node.id.indexOf(":");
                  if (sep === -1) return;
                  const type = node.id.slice(0, sep) as TopologyEntityType;
                  const id = node.id.slice(sep + 1);
                  setSelection({ type, id });
                  setInspectorMode("entity");
                }}
                onPaneClick={() => {
                  setSelection(null);
                  setInspectorMode("entity");
                }}
                fitView
                fitViewOptions={{ padding: 0.14, minZoom: 0.25, maxZoom: 1.1 }}
                onInit={(instance) => {
                  window.requestAnimationFrame(() => {
                    void instance.fitView({ padding: 0.14, duration: 0 });
                  });
                }}
                minZoom={0.2}
                maxZoom={1.8}
                proOptions={{ hideAttribution: true }}
              >
                <Background variant={BackgroundVariant.Dots} color="var(--color-zinc-800)" gap={18} size={1.2} />
                <Controls className="!bg-zinc-900 !border-zinc-800 [&>button]:!border-zinc-800 [&>button]:!bg-zinc-900 [&>button:hover]:!bg-zinc-800" />
                <MiniMap
                  pannable
                  zoomable
                  className="!rounded-lg !border !border-zinc-700 !bg-zinc-900/95"
                  maskColor="rgba(9, 9, 11, 0.55)"
                  nodeStrokeWidth={2}
                  nodeStrokeColor="rgba(255, 255, 255, 0.18)"
                  nodeColor={(node) => {
                    switch (node.type) {
                      case "orgAgent":
                        return "#6366f1";
                      case "orgGoal":
                        return "#10b981";
                      case "capabilityWorkflow":
                        return "#3b82f6";
                      case "capabilityToolGroup":
                        return "#a855f7";
                      case "capabilityMemory":
                        return "#06b6d4";
                      default:
                        return "#71717a";
                    }
                  }}
                />
              </ReactFlow>
            </ReactFlowProvider>
          )}
        </div>

        {(selection || inspectorMode !== "entity") && (
          <OrganizationTopologyInspector
            topology={topology}
            selection={selection}
            mode={inspectorMode}
            defaultOwnerAgentId={createGoalDefaults.ownerAgentId}
            defaultParentGoalId={createGoalDefaults.parentGoalId}
            projects={projects}
            readOnly={readOnly}
            onRequestMode={(nextMode, defaults) => {
              setCreateGoalDefaults(defaults ?? {});
              setInspectorMode(nextMode);
            }}
            onClose={() => {
              setSelection(null);
              setInspectorMode("entity");
            }}
            onMutated={onMutated}
          />
        )}
      </div>
    </div>
  );
}
