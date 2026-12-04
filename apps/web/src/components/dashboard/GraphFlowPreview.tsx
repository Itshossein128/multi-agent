"use client";

/**
 * Dashboard graph preview shell: data queries, workflow selector, and card layout.
 * Node rendering lives in graph/GraphAgentNode; graph mapping lives in
 * graph/graphMappers.
 */

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { ReactFlow, ReactFlowProvider, Background, Controls } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Network } from "lucide-react";
import { useOptionalOrg, useOrgPath } from "@/components/organization/OrgProvider";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { workflowService } from "@/services/workflowService";
import { graphNodeTypes } from "./graph/GraphAgentNode";
import { workflowToGraph } from "./graph/graphMappers";

function updatedTimestamp(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function GraphFlowPreview() {
  const orgId = useOptionalOrg()?.org.id ?? "none";
  const orgUrl = useOrgPath();
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);

  const workflowsQuery = useQuery({
    queryKey: ["org", orgId, "dashboard-workflows"],
    queryFn: () => workflowService.listWorkflows(),
  });
  const agentsQuery = useQuery({
    queryKey: ["org", orgId, "dashboard-agents"],
    queryFn: () => workflowService.listAgents(),
  });
  const toolsQuery = useQuery({
    queryKey: ["org", orgId, "dashboard-tools"],
    queryFn: () => workflowService.listTools(),
  });

  // Sort saved workflows with nodes by most recently updated first.
  const workflows = useMemo(() => {
    const items = (workflowsQuery.data ?? []).filter((item) => item.nodes.length > 0);
    return [...items].sort(
      (a, b) => updatedTimestamp(b.updatedAt) - updatedTimestamp(a.updatedAt),
    );
  }, [workflowsQuery.data]);

  const workflow = useMemo(() => {
    if (!workflows.length) return null;
    if (selectedWorkflowId) {
      const matched = workflows.find((item) => item.id === selectedWorkflowId);
      if (matched) return matched;
    }
    return workflows[0] ?? null;
  }, [workflows, selectedWorkflowId]);

  const graph = useMemo(() => {
    if (!workflow) return null;
    return workflowToGraph(workflow, agentsQuery.data ?? [], {
      tools: toolsQuery.data ?? [],
      staticPreview: true,
    });
  }, [workflow, agentsQuery.data, toolsQuery.data]);

  if (!workflow || !graph) return null;

  return (
    <section>
      <Card className="border-zinc-800/80 bg-zinc-900/40 overflow-hidden">
        <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <CardTitle className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                <Network className="h-5 w-5 text-indigo-400 shrink-0" aria-hidden="true" />
                <span className="truncate">{workflow.name}</span>
              </CardTitle>
              <Badge
                variant="outline"
                className="text-emerald-400 border-emerald-500/30 bg-emerald-950/30 text-[11px]"
              >
                Workflow Preview
              </Badge>
            </div>
            <CardDescription className="text-xs text-zinc-400 mt-1">
              {workflow.nodes.length} {workflow.nodes.length === 1 ? "node" : "nodes"} · {workflow.edges.length} {workflow.edges.length === 1 ? "edge" : "edges"}
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select workflow preview"
              value={workflow.id}
              onChange={(e) => setSelectedWorkflowId(e.target.value)}
              className="studio-select h-8 max-w-[220px] rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-xs text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {workflows.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>

            <Link
              href={orgUrl("/org")}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-600/15 px-3 text-xs font-medium text-indigo-300 transition-colors hover:border-indigo-400/60 hover:bg-indigo-600/25 hover:text-indigo-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <span>Open in Studio</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="h-[390px] w-full bg-zinc-950/90 relative">
            <ReactFlowProvider>
              <ReactFlow
                key={workflow.id}
                nodes={graph.nodes}
                edges={graph.edges}
                nodeTypes={graphNodeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                fitView
                proOptions={{ hideAttribution: true }}
              >
                <Background color="#27272a" gap={16} size={1} />
                <Controls className="!bg-zinc-900 !border-zinc-800 !text-zinc-300 fill-zinc-300 [&>button]:!border-zinc-800" />
              </ReactFlow>
            </ReactFlowProvider>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
