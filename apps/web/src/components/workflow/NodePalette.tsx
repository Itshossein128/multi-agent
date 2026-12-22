"use client";

import { useOrgPath } from "@/components/organization/OrgProvider";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bot,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  GitBranch,
  GitFork,
  GitMerge,
  LogIn,
  LogOut,
  Plug,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import {
  AgentNodeConfig,
  NODE_TYPE_META,
  ToolRecord,
  WorkflowNodeType,
  agentBackendLabel,
  getMcpServerAlias,
  getMcpToolName,
  isWorkflowNodeType,
} from "@/lib/workflow/types";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { cn } from "@/lib/utils";

const PALETTE_TOOL_MIME = "application/x-workflow-tool";
const PALETTE_MCP_SERVER_MIME = "application/x-workflow-mcp-server";

const PALETTE_ICON: Record<WorkflowNodeType, React.ReactNode> = {
  agent: <Bot className="h-3.5 w-3.5" />,
  tool: <Wrench className="h-3.5 w-3.5" />,
  condition: <GitBranch className="h-3.5 w-3.5" />,
  approval: <ShieldCheck className="h-3.5 w-3.5" />,
  memory: <Database className="h-3.5 w-3.5" />,
  input: <LogIn className="h-3.5 w-3.5" />,
  output: <LogOut className="h-3.5 w-3.5" />,
  parallel_split: <GitFork className="h-3.5 w-3.5" />,
  parallel_join: <GitMerge className="h-3.5 w-3.5" />,
  subgraph: <Boxes className="h-3.5 w-3.5" />,
  dynamic_fanout: <GitFork className="h-3.5 w-3.5" />,
};

const PALETTE_ORDER: WorkflowNodeType[] = [
  "agent",
  "condition",
  "approval",
  "memory",
  "input",
  "output",
  "parallel_split",
  "parallel_join",
  "subgraph",
  "dynamic_fanout",
  "tool",
];

function PaletteItem({
  type,
  onAdd,
}: {
  type: WorkflowNodeType;
  onAdd: (type: WorkflowNodeType) => void;
}) {
  const meta = NODE_TYPE_META[type];
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("application/x-workflow-node", type);
        event.dataTransfer.effectAllowed = "copy";
      }}
      onClick={() => onAdd(type)}
      title={`${meta.description} — drag onto the canvas or click to add`}
      className="group flex min-h-10 w-full cursor-grab items-center gap-2 rounded-lg border border-zinc-800/90 bg-zinc-900/45 px-2 py-1.5 text-left transition-colors hover:border-zinc-600 hover:bg-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:cursor-grabbing"
    >
      <span
        className={cn(
          "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md",
          meta.iconBg,
          meta.iconText
        )}
      >
        {PALETTE_ICON[type]}
      </span>
      <span className="min-w-0 flex-1 text-[11px] font-semibold leading-tight text-zinc-200">
        {meta.label}
      </span>
    </button>
  );
}

export function NodePalette({
  className,
  onCreateAgentInline,
  canWrite = true,
}: {
  className?: string;
  onCreateAgentInline?: () => void;
  canWrite?: boolean;
}) {
  const orgUrl = useOrgPath();
  const [query, setQuery] = useState("");
  const [expandedServers, setExpandedServers] = useState<Record<string, boolean>>({});
  const [hintToolId, setHintToolId] = useState<string | null>(null);

  const addNode = useWorkflowStore((s) => s.addNode);
  const addAgentAndNode = useWorkflowStore((s) => s.addAgentAndNode);
  const addNodeForAgent = useWorkflowStore((s) => s.addNodeForAgent);
  const deleteAgent = useWorkflowStore((s) => s.deleteAgent);
  const agents = useWorkflowStore((s) => s.agents);
  const addToolAndNode = useWorkflowStore((s) => s.addToolAndNode);
  const addNodeForTool = useWorkflowStore((s) => s.addNodeForTool);
  const deleteTool = useWorkflowStore((s) => s.deleteTool);
  const tools = useWorkflowStore((s) => s.tools);
  const selectedNodeIds = useWorkflowStore((s) => s.selectedNodeIds);
  const definitionNodes = useWorkflowStore((s) => s.definition.nodes);
  const assignToolToAgent = useWorkflowStore((s) => s.assignToolToAgent);
  const assignToolsToAgent = useWorkflowStore((s) => s.assignToolsToAgent);
  const unassignToolFromAgent = useWorkflowStore((s) => s.unassignToolFromAgent);

  const selectedAgentNode = useMemo(() => {
    if (selectedNodeIds.length !== 1) return null;
    const node = definitionNodes.find((n) => n.id === selectedNodeIds[0]);
    return node?.type === "agent" ? node : null;
  }, [selectedNodeIds, definitionNodes]);

  const selectedAgent = useMemo(() => {
    if (!selectedAgentNode) return null;
    const agentId = (selectedAgentNode.config as AgentNodeConfig).agentId;
    if (!agentId) return null;
    return agents.find((a) => a.id === agentId) ?? null;
  }, [selectedAgentNode, agents]);

  const selectedAgentToolSet = useMemo(
    () => new Set(selectedAgent?.tools ?? []),
    [selectedAgent],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const filteredTypes = useMemo(() => {
    if (!normalizedQuery) return PALETTE_ORDER;
    return PALETTE_ORDER.filter((type) => {
      const meta = NODE_TYPE_META[type];
      return (
        meta.label.toLowerCase().includes(normalizedQuery) ||
        meta.description.toLowerCase().includes(normalizedQuery) ||
        type.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [normalizedQuery]);

  const filteredAgents = useMemo(
    () =>
      normalizedQuery
        ? agents.filter((agent) => agent.name.toLowerCase().includes(normalizedQuery))
        : agents,
    [agents, normalizedQuery],
  );

  const mcpServerGroups = useMemo(() => {
    const groups = new Map<string, ToolRecord[]>();
    for (const tool of tools) {
      if (tool.category !== "mcp") continue;
      const alias = getMcpServerAlias(tool) ?? "unconfigured";
      const list = groups.get(alias) ?? [];
      list.push(tool);
      groups.set(alias, list);
    }
    const entries = Array.from(groups.entries())
      .map(([alias, serverTools]) => ({ alias, tools: serverTools }))
      .sort((a, b) => {
        if (a.alias === "unconfigured") return 1;
        if (b.alias === "unconfigured") return -1;
        return a.alias.localeCompare(b.alias);
      });

    if (!normalizedQuery) return entries;
    return entries.filter((group) => {
      if (
        group.alias.toLowerCase().includes(normalizedQuery) ||
        "mcp".includes(normalizedQuery)
      ) {
        return true;
      }
      return group.tools.some(
        (tool) =>
          tool.name.toLowerCase().includes(normalizedQuery) ||
          (getMcpToolName(tool)?.toLowerCase().includes(normalizedQuery) ?? false),
      );
    });
  }, [tools, normalizedQuery]);

  const regularTools = useMemo(() => {
    const nonMcp = tools.filter((tool) => tool.category !== "mcp");
    if (!normalizedQuery) return nonMcp;
    return nonMcp.filter(
      (tool) =>
        tool.name.toLowerCase().includes(normalizedQuery) ||
        tool.category.toLowerCase().includes(normalizedQuery),
    );
  }, [tools, normalizedQuery]);

  const toggleServerExpanded = (alias: string) => {
    setExpandedServers((prev) => ({ ...prev, [alias]: !prev[alias] }));
  };

  const handleAdd = (type: string) => {
    if (isWorkflowNodeType(type)) {
      if (type === "agent") {
        // Creating an Agent follows the full flow:
        // create agent → configure → node appears → connect.
        void addAgentAndNode();
        return;
      }
      if (type === "tool") {
        void addToolAndNode();
        return;
      }
      addNode(type);
    }
  };

  return (
    <aside
      aria-label="Node palette"
      className={cn(
        "flex min-h-0 w-full lg:w-64 flex-shrink-0 flex-col gap-3 overflow-y-auto border-r border-zinc-800/80 bg-zinc-950/60 p-2.5",
        className,
      )}
    >
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
        <input
          type="search"
          aria-label="Filter palette"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter nodes, agents, MCP…"
          className="h-8 w-full rounded-lg border border-zinc-800 bg-zinc-900/80 pl-8 pr-7 text-xs text-zinc-100 placeholder-zinc-500 transition-colors hover:border-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear palette filter"
            onClick={() => setQuery("")}
            className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        )}
      </div>

      <details open className="group/sec space-y-2">
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-1 py-1 text-[10px] font-bold uppercase tracking-widest text-zinc-400 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <h3 className="text-[10px] font-bold uppercase tracking-widest">
            Node Types ({filteredTypes.length})
          </h3>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 transition-transform group-open/sec:rotate-90" aria-hidden="true" />
        </summary>
        {filteredTypes.length === 0 ? (
          <p className="px-1 text-[11px] text-zinc-500">No matching node types.</p>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            {filteredTypes.map((type) => (
              <PaletteItem key={type} type={type} onAdd={handleAdd} />
            ))}
          </div>
        )}
      </details>

      <details open className="group/sec space-y-1.5 border-t border-zinc-800/70 pt-2.5">
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-1 py-1 text-[10px] font-bold uppercase tracking-widest text-zinc-400 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <h3 className="text-[10px] font-bold uppercase tracking-widest">
            Agents ({filteredAgents.length})
          </h3>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 transition-transform group-open/sec:rotate-90" aria-hidden="true" />
        </summary>
        {canWrite && onCreateAgentInline && (
          <button
            type="button"
            data-testid="palette-new-agent"
            onClick={onCreateAgentInline}
            className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-indigo-500/40 bg-indigo-500/10 px-2 text-[11px] font-medium text-indigo-200 transition-colors hover:border-indigo-400/70 hover:bg-indigo-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New Agent</span>
          </button>
        )}
        {filteredAgents.length === 0 && (
          <p className="px-1 text-[11px] leading-snug text-zinc-500">
            {agents.length === 0
              ? "No agents yet. Click “Agent” above to create one — it appears on the canvas as a node."
              : "No matching agents."}
          </p>
        )}
        {filteredAgents.map((agent) => (
          <div
            key={agent.id}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData("application/x-workflow-agent", agent.id);
              event.dataTransfer.effectAllowed = "copy";
            }}
            className="group flex cursor-grab items-center gap-1.5 rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-2 py-1.5 transition-colors hover:border-indigo-500/40 active:cursor-grabbing"
            title={`Drag onto canvas to add "${agent.name}" as a node`}
          >
            <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-indigo-500/15 text-indigo-300">
              <Bot className="h-3 w-3" aria-hidden="true" />
            </span>
            <button
              type="button"
              onClick={() => addNodeForAgent(agent.id)}
              className="min-w-0 flex-1 text-left cursor-pointer"
            >
              <span className="block truncate text-[11px] font-medium text-zinc-200">
                {agent.name}
              </span>
              <span className="block truncate text-[10px] text-zinc-500">
                {agent.enabled === false ? "Disabled · " : ""}{agentBackendLabel(agent.backend)}
              </span>
            </button>
            <Link
              href={orgUrl(`/org/agents/${encodeURIComponent(agent.id)}`)}
              aria-label={`Inspect ${agent.name}`}
              className="flex min-h-7 items-center rounded px-1.5 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/15 focus-visible:outline-2 focus-visible:outline-indigo-400"
            >
              Details
            </Link>
            <button
              type="button"
              aria-label={`Delete agent ${agent.name}`}
              title={`Delete agent "${agent.name}" and its nodes`}
              onClick={() => {
                if (window.confirm(`Delete agent "${agent.name}" and all of its nodes from every saved workflow? This cannot be undone.`)) {
                  void deleteAgent(agent.id);
                }
              }}
              className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-red-500/15 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}
      </details>

      <details open className="group/sec space-y-1.5 border-t border-zinc-800/70 pt-2.5" data-testid="palette-mcp-servers-section">
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-1 py-1 text-[10px] font-bold uppercase tracking-widest text-zinc-400 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <h3 className="text-[10px] font-bold uppercase tracking-widest">
            MCP Servers ({mcpServerGroups.length})
          </h3>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 transition-transform group-open/sec:rotate-90" aria-hidden="true" />
        </summary>
        {selectedAgent && (
          <p className="px-1 text-[10px] text-violet-300/90">
            Selected agent: <span className="font-semibold">{selectedAgent.name}</span>
          </p>
        )}
        {mcpServerGroups.length === 0 ? (
          <p className="px-1 text-[11px] leading-snug text-zinc-500">
            {tools.some((t) => t.category === "mcp")
              ? "No matching MCP servers."
              : "No MCP servers registered yet."}
          </p>
        ) : (
          mcpServerGroups.map((group) => {
            const serverToolIds = group.tools.map((t) => t.id);
            const allAttached =
              Boolean(selectedAgent) &&
              serverToolIds.length > 0 &&
              serverToolIds.every((id) => selectedAgentToolSet.has(id));
            const isExpanded = Boolean(
              expandedServers[group.alias] ||
                (normalizedQuery &&
                  !group.alias.toLowerCase().includes(normalizedQuery) &&
                  group.tools.some(
                    (tool) =>
                      tool.name.toLowerCase().includes(normalizedQuery) ||
                      (getMcpToolName(tool)?.toLowerCase().includes(normalizedQuery) ?? false),
                  )),
            );

            return (
              <div
                key={group.alias}
                data-testid={`palette-mcp-server-${group.alias}`}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(
                    PALETTE_MCP_SERVER_MIME,
                    JSON.stringify({ alias: group.alias, toolIds: serverToolIds }),
                  );
                  event.dataTransfer.effectAllowed = "copy";
                }}
                title={`Drag onto an Agent node to attach all tools from MCP server ${group.alias}`}
                className="rounded-lg border border-violet-500/25 bg-zinc-900/50 transition-colors hover:border-violet-400/50"
              >
                <div className="flex cursor-grab items-center gap-1.5 px-2 py-1.5 active:cursor-grabbing">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-violet-500/15 text-violet-300">
                    <Plug className="h-3 w-3" aria-hidden="true" />
                  </span>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={`Toggle MCP server ${group.alias} tools`}
                    onClick={() => toggleServerExpanded(group.alias)}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left cursor-pointer"
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" aria-hidden="true" />
                    )}
                    <span className="truncate text-[11px] font-semibold text-zinc-100">
                      {group.alias}
                    </span>
                    <span className="shrink-0 rounded bg-violet-950/70 px-1.5 py-0.5 text-[9px] font-semibold text-violet-200">
                      {group.tools.length}
                    </span>
                  </button>
                  {selectedAgent && selectedAgentNode && (
                    <button
                      type="button"
                      data-testid={`attach-mcp-server-${group.alias}`}
                      onClick={() =>
                        assignToolsToAgent(selectedAgent.id, serverToolIds, selectedAgentNode.id)
                      }
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer",
                        allAttached
                          ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                          : "bg-violet-500/20 text-violet-200 hover:bg-violet-500/35",
                      )}
                    >
                      {allAttached && <Check className="h-2.5 w-2.5" aria-hidden="true" />}
                      {allAttached ? "Attached" : "Attach"}
                    </button>
                  )}
                </div>

                {isExpanded && (
                  <div className="space-y-1 border-t border-zinc-800/80 px-2 py-1.5">
                    {group.tools.map((tool) => {
                      const isAttached = Boolean(selectedAgent && selectedAgentToolSet.has(tool.id));
                      const mcpToolName = getMcpToolName(tool);
                      return (
                        <div
                          key={tool.id}
                          draggable
                          onDragStart={(event) => {
                            event.stopPropagation();
                            event.dataTransfer.setData(PALETTE_TOOL_MIME, tool.id);
                            event.dataTransfer.effectAllowed = "copy";
                          }}
                          title={`Drag onto an Agent node to attach "${tool.name}"`}
                          className="flex cursor-grab items-center gap-1 rounded border border-zinc-800/70 bg-zinc-950/60 px-1.5 py-1 transition-colors hover:border-violet-400/40 active:cursor-grabbing"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="block truncate text-[10px] font-medium text-zinc-200">
                              {tool.name}
                            </span>
                            {mcpToolName && mcpToolName !== tool.name && (
                              <span className="block truncate font-mono text-[9px] text-zinc-500">
                                {mcpToolName}
                              </span>
                            )}
                          </div>
                          {selectedAgent && selectedAgentNode && (
                            <button
                              type="button"
                              aria-label={
                                isAttached
                                  ? `Detach ${tool.name} from ${selectedAgent.name}`
                                  : `Attach ${tool.name} to ${selectedAgent.name}`
                              }
                              onClick={() => {
                                if (isAttached) {
                                  unassignToolFromAgent(selectedAgent.id, tool.id);
                                } else {
                                  assignToolToAgent(selectedAgent.id, tool.id, selectedAgentNode.id);
                                }
                              }}
                              className={cn(
                                "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold transition-colors cursor-pointer",
                                isAttached
                                  ? "bg-emerald-500/15 text-emerald-300 hover:bg-red-500/15 hover:text-red-300"
                                  : "bg-zinc-800 text-zinc-300 hover:bg-violet-500/25 hover:text-violet-200",
                              )}
                            >
                              {isAttached ? "Attached" : "Attach"}
                            </button>
                          )}
                          <Link
                            href={orgUrl(`/org/tools/${encodeURIComponent(tool.id)}`)}
                            aria-label={`Inspect ${tool.name}`}
                            className="rounded px-1 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/15"
                          >
                            Details
                          </Link>
                          <button
                            type="button"
                            aria-label={`Delete tool ${tool.name}`}
                            title={`Delete tool "${tool.name}" and its nodes`}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Delete tool "${tool.name}" and all of its nodes from every saved workflow? This cannot be undone.`,
                                )
                              ) {
                                void deleteTool(tool.id);
                              }
                            }}
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </details>

      <details open className="group/sec space-y-1.5 border-t border-zinc-800/70 pt-2.5" data-testid="palette-tools-section">
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-1 py-1 text-[10px] font-bold uppercase tracking-widest text-zinc-400 hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <h3 className="text-[10px] font-bold uppercase tracking-widest">
            Tools ({regularTools.length})
          </h3>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-500 transition-transform group-open/sec:rotate-90" aria-hidden="true" />
        </summary>
        <p className="px-1 text-[10px] leading-snug text-zinc-400">
          Drag onto an Agent to attach, or use + Step for a deterministic step.
        </p>
        {regularTools.length === 0 && (
          <p className="px-1 text-[11px] leading-snug text-zinc-500">
            {tools.filter((t) => t.category !== "mcp").length === 0
              ? "No tools yet. Click “Tool Step” above to create one."
              : "No matching tools."}
          </p>
        )}
        {regularTools.map((tool) => {
          const isAttached = Boolean(selectedAgent && selectedAgentToolSet.has(tool.id));
          return (
            <div
              key={tool.id}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(PALETTE_TOOL_MIME, tool.id);
                event.dataTransfer.effectAllowed = "copy";
              }}
              className={cn(
                "group rounded-lg border bg-zinc-900/40 px-2 py-1.5 transition-colors active:cursor-grabbing cursor-grab",
                isAttached
                  ? "border-emerald-500/40 hover:border-emerald-400/60"
                  : "border-zinc-800/80 hover:border-amber-500/40",
              )}
              title={
                selectedAgent
                  ? `Drag onto an Agent node or click to ${isAttached ? "detach" : "attach"} "${tool.name}" on ${selectedAgent.name}`
                  : `Drag onto an Agent node to attach "${tool.name}", or use + Step for a deterministic step`
              }
            >
              <div className="flex items-center gap-1.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-amber-500/15 text-amber-300">
                  <Wrench className="h-3 w-3" aria-hidden="true" />
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedAgent && selectedAgentNode) {
                      setHintToolId(null);
                      if (isAttached) {
                        unassignToolFromAgent(selectedAgent.id, tool.id);
                      } else {
                        assignToolToAgent(selectedAgent.id, tool.id, selectedAgentNode.id);
                      }
                    } else {
                      setHintToolId((prev) => (prev === tool.id ? null : tool.id));
                    }
                  }}
                  className="min-w-0 flex-1 text-left cursor-pointer"
                >
                  <span className="flex items-center gap-1">
                    <span className="truncate text-[11px] font-medium text-zinc-200">
                      {tool.name}
                    </span>
                    {isAttached && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-300">
                        <Check className="h-2.5 w-2.5" aria-hidden="true" />
                        Attached
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-[10px] text-zinc-500">
                    {tool.enabled === false ? "Disabled · " : ""}{tool.category}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete tool ${tool.name}`}
                  title={`Delete tool "${tool.name}" and its nodes`}
                  onClick={() => {
                    if (window.confirm(`Delete tool "${tool.name}" and all of its nodes from every saved workflow? This cannot be undone.`)) {
                      void deleteTool(tool.id);
                    }
                  }}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-red-500/15 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
              {hintToolId === tool.id && !selectedAgent && (
                <p className="mt-1 pl-6 text-[10px] text-amber-300/90">
                  Select or drop onto an Agent node to attach, or click + Step below.
                </p>
              )}
              <div className="mt-1 flex items-center justify-between gap-1 pl-6">
                <button
                  type="button"
                  aria-label={`Add ${tool.name} as deterministic step`}
                  title="Add as deterministic step (no LLM)"
                  onClick={() => addNodeForTool(tool.id)}
                  className="inline-flex items-center gap-0.5 rounded border border-amber-500/30 bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 transition-colors hover:border-amber-400/60 hover:bg-amber-900/50 cursor-pointer"
                >
                  <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                  Step
                </button>
                <Link
                  href={orgUrl(`/org/tools/${encodeURIComponent(tool.id)}`)}
                  aria-label={`Inspect ${tool.name}`}
                  className="flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/15 focus-visible:outline-2 focus-visible:outline-indigo-400"
                >
                  Details
                </Link>
              </div>
            </div>
          );
        })}
      </details>

      <p className="mt-auto rounded-lg border border-zinc-800/70 bg-zinc-900/40 p-2 text-[11px] leading-relaxed text-zinc-500">
        Drag a node type onto the canvas or click to insert. Drag MCP servers or tools onto an Agent node to attach them.
      </p>
    </aside>
  );
}
