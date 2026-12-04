"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Plug,
  RefreshCw,
  Search,
  Server,
  X,
} from "lucide-react";
import type {
  AgentRecord,
  McpDiscoverResponse,
  McpImportToolSpec,
  McpImportToolsResponse,
  McpServerSummary,
} from "@multi-agent/types";
import { workflowService } from "@/services/workflowService";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/agents/AgentFields";

function getSchemaPropertyKeys(schema: Record<string, unknown> | undefined): string[] {
  if (!schema || typeof schema !== "object") return [];
  const properties = (schema as { properties?: unknown }).properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return [];
  return Object.keys(properties as Record<string, unknown>);
}

export interface McpServerImportPanelProps {
  agents?: AgentRecord[];
  onImported?: (result: McpImportToolsResponse) => void;
  onClose?: () => void;
}

export function McpServerImportPanel({
  agents = [],
  onImported,
  onClose,
}: McpServerImportPanelProps) {
  const [servers, setServers] = useState<McpServerSummary[]>([]);
  const [loadingServers, setLoadingServers] = useState(true);
  const [serversError, setServersError] = useState("");
  const [selectedAlias, setSelectedAlias] = useState("");

  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState("");
  const [discovered, setDiscovered] = useState<McpDiscoverResponse | null>(null);
  const [selectedToolNames, setSelectedToolNames] = useState<Set<string>>(() => new Set());

  const [assignToAgentId, setAssignToAgentId] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [importResult, setImportResult] = useState<McpImportToolsResponse | null>(null);

  const loadServers = useCallback(async (opts?: { preserveSelection?: boolean }) => {
    setLoadingServers(true);
    setServersError("");
    try {
      const response = await workflowService.listMcpServers();
      const list = response.servers ?? [];
      setServers(list);
      if (!opts?.preserveSelection) {
        setSelectedAlias((current) => {
          if (current.trim()) return current;
          const preferred = list.find((item) => item.configured) ?? list[0];
          return preferred?.alias ?? "";
        });
      }
    } catch (cause) {
      setServersError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingServers(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoadingServers(true);
      setServersError("");
      try {
        const response = await workflowService.listMcpServers();
        if (!active) return;
        const list = response.servers ?? [];
        setServers(list);
        setSelectedAlias((current) => {
          if (current.trim()) return current;
          const preferred = list.find((item) => item.configured) ?? list[0];
          return preferred?.alias ?? "";
        });
      } catch (cause) {
        if (!active) return;
        setServersError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (active) setLoadingServers(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleSelectServer = (alias: string) => {
    setSelectedAlias(alias);
    setDiscoverError("");
    setImportError("");
    setImportResult(null);
  };

  const handleDiscover = async () => {
    const alias = selectedAlias.trim();
    if (!alias) return;
    setDiscovering(true);
    setDiscoverError("");
    setImportError("");
    setImportResult(null);
    try {
      const response = await workflowService.discoverMcpServerTools(alias);
      setDiscovered(response);
      const unregistered = response.tools
        .filter((tool) => !tool.alreadyRegisteredToolId)
        .map((tool) => tool.name);
      setSelectedToolNames(new Set(unregistered));
    } catch (cause) {
      setDiscovered(null);
      setSelectedToolNames(new Set());
      setDiscoverError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDiscovering(false);
    }
  };

  const toggleTool = (name: string) => {
    setSelectedToolNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectAll = () => {
    if (!discovered) return;
    setSelectedToolNames(new Set(discovered.tools.map((tool) => tool.name)));
  };

  const clearSelection = () => {
    setSelectedToolNames(new Set());
  };

  const handleImport = async () => {
    if (!discovered || selectedToolNames.size === 0) return;
    setImporting(true);
    setImportError("");
    setImportResult(null);
    try {
      const tools: McpImportToolSpec[] = discovered.tools
        .filter((tool) => selectedToolNames.has(tool.name))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }));
      const result = await workflowService.importMcpServerTools(discovered.alias, {
        tools,
        ...(assignToAgentId ? { assignToAgentId } : {}),
      });
      setImportResult(result);

      // Reflect newly registered tools in the current discovery list.
      const registeredByToolName = new Map<string, string>();
      for (const record of [...result.created, ...result.existing]) {
        const mcpTool = record.configuration?.tool ?? record.configuration?.toolName;
        if (typeof mcpTool === "string" && mcpTool.trim()) {
          registeredByToolName.set(mcpTool.trim(), record.id);
        }
      }
      setDiscovered((prev) =>
        prev
          ? {
              ...prev,
              tools: prev.tools.map((tool) => ({
                ...tool,
                alreadyRegisteredToolId:
                  registeredByToolName.get(tool.name) ?? tool.alreadyRegisteredToolId,
              })),
            }
          : prev,
      );

      onImported?.(result);
      void loadServers({ preserveSelection: true });
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setImporting(false);
    }
  };

  const assignedAgentName = useMemo(() => {
    if (!importResult?.assignedAgentId) return null;
    const match = agents.find((agent) => agent.id === importResult.assignedAgentId);
    return match?.name ?? importResult.assignedAgentId;
  }, [agents, importResult]);

  const trimmedAlias = selectedAlias.trim();

  return (
    <section
      aria-label="Import tools from MCP Server"
      className="space-y-5 rounded-xl border border-violet-500/30 bg-zinc-900/60 p-5 shadow-sm"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-violet-500/30 bg-violet-500/15 text-violet-300">
            <Plug className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-zinc-100">Import from MCP Server</h2>
            <p className="text-xs text-zinc-400">
              Discover tools exposed by a server-configured MCP endpoint and register them into the
              organization tool library.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingServers || discovering || importing}
            onClick={() => void loadServers({ preserveSelection: true })}
            className="gap-1.5 text-xs cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingServers ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Reload servers
          </Button>
          {onClose ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Close MCP import panel"
              onClick={onClose}
              className="h-8 w-8 p-0 text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* Server Selection & Custom Alias */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            MCP Servers
          </h3>
          <span className="text-[11px] text-zinc-500">
            Endpoints are configured server-side via{" "}
            <code className="rounded bg-zinc-950 px-1 py-0.5 font-mono text-zinc-300">
              TOOL_MCP_&lt;ALIAS&gt;_URL
            </code>
          </span>
        </div>

        {loadingServers ? (
          <div
            role="status"
            className="rounded-lg border border-zinc-800 bg-zinc-950/50 px-4 py-3 text-xs text-zinc-400"
          >
            Loading MCP servers…
          </div>
        ) : serversError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-300"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {serversError}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadServers({ preserveSelection: true })}
              className="h-7 text-xs"
            >
              Retry
            </Button>
          </div>
        ) : servers.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {servers.map((server) => {
              const isSelected = trimmedAlias === server.alias;
              return (
                <button
                  key={server.alias}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => handleSelectServer(server.alias)}
                  className={`flex flex-col gap-2 rounded-lg border p-3 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    isSelected
                      ? "border-violet-400/70 bg-violet-950/35"
                      : "border-zinc-800 bg-zinc-950/50 hover:border-zinc-700 hover:bg-zinc-900/70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs font-semibold text-zinc-100">
                      <Server className="h-3.5 w-3.5 shrink-0 text-violet-300" aria-hidden="true" />
                      <span className="truncate">{server.alias}</span>
                    </span>
                    <span
                      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                        server.configured
                          ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-300"
                          : "border-amber-500/30 bg-amber-950/40 text-amber-300"
                      }`}
                    >
                      {server.configured ? "Configured" : "Registered only"}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    {server.registeredToolCount}{" "}
                    {server.registeredToolCount === 1 ? "registered tool" : "registered tools"}
                  </p>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 px-4 py-3 text-xs text-zinc-400">
            No MCP servers listed yet. Set{" "}
            <code className="rounded bg-zinc-900 px-1 py-0.5 font-mono text-zinc-200">
              TOOL_MCP_&lt;ALIAS&gt;_URL
            </code>{" "}
            on the execution server, or enter a configured alias below to discover tools.
          </div>
        )}

        {/* Custom Alias + Discover Action */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="block flex-1 space-y-1.5 text-sm">
            <span className="block text-xs font-medium text-zinc-300">MCP server alias</span>
            <input
              type="text"
              aria-label="MCP server alias"
              value={selectedAlias}
              onChange={(event) => handleSelectServer(event.target.value)}
              placeholder="e.g. github, bookstack"
              className={`${fieldClass} font-mono`}
            />
          </label>
          <Button
            type="button"
            size="sm"
            disabled={!trimmedAlias || discovering || importing}
            onClick={() => void handleDiscover()}
            className="h-9 gap-1.5 bg-violet-600 text-xs text-white hover:bg-violet-500 cursor-pointer"
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {discovering ? "Discovering…" : "Discover tools"}
          </Button>
        </div>
      </div>

      {/* Discovery Error */}
      {discoverError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{discoverError}</span>
        </div>
      )}

      {/* Discovered Tools */}
      {discovered && (
        <div className="space-y-3 border-t border-zinc-800 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-zinc-100">
                Discovered tools on{" "}
                <span className="font-mono text-violet-300">{discovered.alias}</span>
              </h3>
              <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[11px] text-zinc-400">
                {selectedToolNames.size} of {discovered.tools.length} selected
              </span>
            </div>
            {discovered.tools.length > 0 && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={selectAll}
                  disabled={importing}
                  className="h-7 text-xs cursor-pointer"
                >
                  Select all
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={clearSelection}
                  disabled={importing}
                  className="h-7 text-xs cursor-pointer"
                >
                  Clear
                </Button>
              </div>
            )}
          </div>

          {discovered.tools.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 px-4 py-6 text-center text-xs text-zinc-400">
              Server <span className="font-mono text-zinc-200">{discovered.alias}</span> returned no
              tools.
            </div>
          ) : (
            <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
              {discovered.tools.map((tool) => {
                const checked = selectedToolNames.has(tool.name);
                const propKeys = getSchemaPropertyKeys(tool.inputSchema);
                return (
                  <li
                    key={tool.name}
                    className={`rounded-lg border p-3 transition-colors ${
                      checked
                        ? "border-indigo-500/40 bg-indigo-950/20"
                        : "border-zinc-800 bg-zinc-950/50"
                    }`}
                  >
                    <label className="flex cursor-pointer items-start gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${tool.name}`}
                        checked={checked}
                        disabled={importing}
                        onChange={() => toggleTool(tool.name)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-500"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-all font-mono text-xs font-semibold text-zinc-100">
                            {tool.name}
                          </span>
                          {tool.alreadyRegisteredToolId ? (
                            <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-950/40 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                              Already registered
                            </span>
                          ) : null}
                        </div>
                        {tool.description ? (
                          <p className="text-xs leading-relaxed text-zinc-400">{tool.description}</p>
                        ) : null}
                        {propKeys.length > 0 ? (
                          <p className="font-mono text-[11px] text-zinc-500">
                            Inputs: {propKeys.slice(0, 6).join(", ")}
                            {propKeys.length > 6 ? ` (+${propKeys.length - 6} more)` : ""}
                          </p>
                        ) : null}
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Optional Agent Assignment + Import CTA */}
          {discovered.tools.length > 0 && (
            <div className="flex flex-col gap-3 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-3.5 sm:flex-row sm:items-end">
              <label className="block flex-1 space-y-1.5 text-sm">
                <span className="block text-xs font-medium text-zinc-300">
                  Attach imported tools to Agent
                </span>
                <select
                  aria-label="Attach imported tools to Agent"
                  value={assignToAgentId}
                  disabled={importing}
                  onChange={(event) => setAssignToAgentId(event.target.value)}
                  className={`studio-select ${fieldClass}`}
                >
                  <option value="">None — register in library only</option>
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                type="button"
                size="sm"
                disabled={selectedToolNames.size === 0 || importing}
                onClick={() => void handleImport()}
                className="h-9 gap-1.5 bg-indigo-600 text-xs text-white hover:bg-indigo-500 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {importing
                  ? "Importing…"
                  : `Import selected (${selectedToolNames.size})`}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Import Error */}
      {importError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{importError}</span>
        </div>
      )}

      {/* Import Success */}
      {importResult && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-emerald-500/35 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-300"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-medium">
              Created {importResult.created.length}, matched {importResult.existing.length} existing
            </p>
            {assignedAgentName ? (
              <p className="text-emerald-200/90">
                Attached imported tools to agent{" "}
                <span className="font-semibold">{assignedAgentName}</span>.
              </p>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
