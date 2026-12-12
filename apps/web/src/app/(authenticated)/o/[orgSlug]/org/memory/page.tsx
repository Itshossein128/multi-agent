"use client";

import { useOrg, useOrgPath } from "@/components/organization/OrgProvider";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { MemoryEditor } from "./MemoryEditor";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Brain, ChevronDown, ChevronRight, Search, Sparkles, Trash2 } from "lucide-react";
import type {
  AgentRecord,
  Memory,
  MemoryKind,
  MemoryNamespace,
  MemorySearchResult,
  WorkflowDefinition,
} from "@multi-agent/types";
import { PageContainer } from "@/components/layout/PageContainer";
import { memoryService, type MemoryAuthContext } from "@/services/memoryService";
import { workflowService } from "@/services/workflowService";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field, fieldClass, Section } from "@/components/agents/AgentFields";
import { formatDateTime } from "@/lib/formatDateTime";

const ALL_SCOPES: MemoryNamespace["scope"][] = ["organization", "agent", "workflow", "project", "user"];
const KINDS: MemoryKind[] = ["semantic", "episodic", "procedural"];

interface DisplayedMemoryEntry {
  memory: Memory;
  score?: number;
  scores?: MemorySearchResult["scores"];
  matchReasons?: string[];
}

export default function MemoryExplorer() {
  const orgUrl = useOrgPath();
  const { org } = useOrg();
  const { data: session } = useSession();
  const orgMemoryScopeEnabled =
    process.env.NEXT_PUBLIC_ORG_MEMORY_SCOPE !== "false" &&
    process.env.NEXT_PUBLIC_ORG_MEMORY_SCOPE !== "0";

  const availableScopes = useMemo(
    () => (orgMemoryScopeEnabled ? ALL_SCOPES : ALL_SCOPES.filter((s) => s !== "organization")),
    [orgMemoryScopeEnabled],
  );

  const [scope, setScope] = useState<MemoryNamespace["scope"]>(
    orgMemoryScopeEnabled ? "organization" : "agent",
  );
  const [namespaceId, setNamespaceId] = useState(orgMemoryScopeEnabled ? org.id : "");
  const [kind, setKind] = useState<MemoryKind | "">("");
  const [searchText, setSearchText] = useState("");
  const [entries, setEntries] = useState<DisplayedMemoryEntry[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const [editor, setEditor] = useState<Memory | "new" | null>(null);
  const [notice, setNotice] = useState("");
  const requestId = useRef(0);

  // Hydrate scope/scopeId from URL query parameters (?scope=agent&scopeId=...) safely on mount.
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const qScope = params.get("scope") as MemoryNamespace["scope"] | null;
      const qScopeId = params.get("scopeId") ?? params.get("namespaceId") ?? "";
      if (qScope && availableScopes.includes(qScope)) {
        setScope(qScope);
        setNamespaceId(qScope === "organization" ? org.id : qScopeId);
      } else if (orgMemoryScopeEnabled) {
        setNamespaceId(org.id);
      }
    }
    setInitialized(true);
  }, [availableScopes, org.id, orgMemoryScopeEnabled]);

  // Load org agents and workflows so engineers can pick entities by name instead of typing UUIDs.
  useEffect(() => {
    let active = true;
    void fetch(`/api/o/${encodeURIComponent(org.slug)}/projects`)
      .then(response => response.ok ? response.json() : [])
      .then(rows => { if (active && Array.isArray(rows)) setProjects(rows); })
      .catch(() => { if (active) setProjects([]); });
    void Promise.all([
      workflowService.listAgents().catch(() => [] as AgentRecord[]),
      workflowService.listWorkflows().catch(() => [] as WorkflowDefinition[]),
    ]).then(([agentRows, workflowRows]) => {
      if (!active) return;
      setAgents(Array.isArray(agentRows) ? agentRows : []);
      setWorkflows(Array.isArray(workflowRows) ? workflowRows : []);
    });
    return () => {
      active = false;
    };
  }, [org.slug]);

  const authContext: MemoryAuthContext = useMemo(() => ({ orgSlug: org.slug }), [org.slug]);

  const targets = scope === "agent" ? agents : scope === "workflow" ? workflows : projects;
  const activeNamespaceId = scope === "organization" ? org.id
    : scope === "user" ? session?.user?.id ?? ""
    : targets.some(item => item.id === namespaceId) ? namespaceId : "";
  const targetName = scope === "organization" ? org.name : scope === "user" ? session?.user?.email ?? "My account"
    : targets.find(item => item.id === activeNamespaceId)?.name ?? "";
  const namespace: MemoryNamespace | null = useMemo(
    () => (activeNamespaceId ? { scope, id: activeNamespaceId } : null),
    [activeNamespaceId, scope],
  );

  const canWrite = org.role === "owner" || org.role === "admin";
  const run = useCallback(async (action: () => Promise<DisplayedMemoryEntry[]>) => {
    if (!namespace) {
      setError("Select or enter a namespace target first.");
      return;
    }
    const current = ++requestId.current;
    setBusy(true);
    setError("");
    setNotice("");
    setExpandedId(null);
    try {
      const result = await action();
      if (current === requestId.current) setEntries(result);
    } catch (cause) {
      if (current !== requestId.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setEntries([]);
    } finally {
      if (current === requestId.current) setBusy(false);
    }
  }, [namespace]);

  const list = useCallback(() => run(async () => {
    const items = await memoryService.listMemories(authContext, namespace!, { kind: kind || undefined, limit: 50 });
    return items.map(memory => ({ memory }));
  }), [authContext, kind, namespace, run]);

  useEffect(() => {
    setEntries([]);
    setEditor(null);
    setPendingDeleteId(null);
    setError("");
    setNotice("");
    setBusy(false);
    if (initialized && namespace) void list();
    return () => { requestId.current++; };
  }, [initialized, namespace, list]);

  const search = () =>
    run(async () => {
      if (!searchText.trim()) throw new Error("Enter search text.");
      const result = await memoryService.searchMemories(
        authContext,
        namespace!,
        searchText.trim(),
        kind ? [kind] : undefined,
      );
      return result.results.map((item) => ({
        memory: item.memory,
        score: item.score,
        scores: item.scores,
        matchReasons: item.matchReasons,
      }));
    });

  const confirmDelete = async () => {
    const id = pendingDeleteId;
    if (!id) return;
    setPendingDeleteId(null);
    if (!canWrite || !namespace) {
      setError("Deleting memory requires an owner or admin role.");
      return;
    }
    const currentRequest = ++requestId.current;
    try {
      await memoryService.deleteMemory(authContext, id, namespace);
      if (currentRequest !== requestId.current) return;
      setNotice("Memory deleted.");
      setEntries((current) => current.filter((entry) => entry.memory.id !== id));
      if (expandedId === id) setExpandedId(null);
    } catch (cause) {
      if (currentRequest === requestId.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const agentNameById = useMemo(
    () => new Map(agents.map((a) => [a.id, a.name])),
    [agents],
  );
  const workflowNameById = useMemo(
    () => new Map(workflows.map((w) => [w.id, w.name])),
    [workflows],
  );

  const handleScopeChange = (newScope: MemoryNamespace["scope"]) => {
    setScope(newScope);
    setEntries([]);
    setError("");
    setExpandedId(null);
    if (newScope === "organization") {
      setNamespaceId(org.id);
    } else if (newScope === "agent") {
      setNamespaceId(agents[0]?.id ?? "");
    } else if (newScope === "workflow") {
      setNamespaceId(workflows[0]?.id ?? "");
    } else if (newScope === "project") {
      setNamespaceId(projects[0]?.id ?? "");
    } else {
      setNamespaceId("");
    }
  };

  return (
    <PageContainer>
      {/* Top Breadcrumb Navigation */}
      <nav aria-label="Breadcrumbs" className="breadcrumb flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <ol className="flex flex-wrap items-center">
          <li>
            <Link
              className="inline-flex min-h-7 items-center rounded px-1 text-indigo-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              href={orgUrl("/org")}
            >
              Workflows
            </Link>
          </li>
          <li>
            <Link
              href={orgUrl("/org/memory")}
              aria-current="page"
              className="inline-flex min-h-7 items-center rounded px-1 font-medium text-zinc-200 hover:underline"
            >
              Memory explorer
            </Link>
          </li>
        </ol>
        <Link
          className="inline-flex min-h-7 items-center gap-1.5 rounded-md px-2 text-xs text-indigo-300 transition-colors hover:bg-zinc-900 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          href={orgUrl("/org")}
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to Workflows</span>
        </Link>
      </nav>

      {/* Page Header */}
      <div className="flex items-center gap-3 border-b border-zinc-800 pb-5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-purple-500/20 bg-purple-500/10 text-purple-400">
          <Brain className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100">Memory explorer</h1>
          <p className="text-xs text-zinc-400">
            Inspect semantic, episodic, and procedural memories with relevance-scored recall and source provenance.
          </p>
        </div>
      </div>

      {!orgMemoryScopeEnabled && (
        <div className="rounded-xl border border-amber-900/50 bg-amber-950/20 p-3.5 text-xs text-amber-300">
          Organization memory scope is disabled by configuration (ORG_MEMORY_SCOPE=false).
          Namespace scopes are restricted to agent, workflow, project, and user.
        </div>
      )}

      <Section title="Scope & recall">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Namespace scope">
            <select
              aria-label="Namespace scope"
              className={`studio-select ${fieldClass}`}
              value={scope}
              onChange={(event) => handleScopeChange(event.target.value as MemoryNamespace["scope"])}
            >
              {availableScopes.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </Field>

          <Field label={scope === "user" ? "Account" : scope[0].toUpperCase() + scope.slice(1)}>
            {scope === "organization" || scope === "user" ? (
              <input className={fieldClass} value={targetName} readOnly />
            ) : (
              <select aria-label={`Select ${scope}`} className={`studio-select ${fieldClass}`}
                value={activeNamespaceId} onChange={event => setNamespaceId(event.target.value)}>
                <option value="">{targets.length ? `Select ${scope}…` : `No available ${scope}s`}</option>
                {targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            )}
          </Field>

          <Field label="Kind filter">
            <select
              aria-label="Kind filter"
              className={`studio-select ${fieldClass}`}
              value={kind}
              onChange={(event) => setKind(event.target.value as MemoryKind | "")}
            >
              <option value="">All kinds</option>
              {KINDS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <Field label="Semantic search (relevance-scored recall)">
              <input
                className={fieldClass}
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && searchText.trim()) {
                    event.preventDefault();
                    void search();
                  }
                }}
                placeholder="Ask a question or search recalled facts…"
              />
            </Field>
          </div>
          {canWrite && <Button disabled={!namespace || busy} onClick={() => setEditor("new")}>Add memory</Button>}
          <Button disabled={busy || !namespace} onClick={() => void list()}>
            List recent
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void search()} className="gap-1.5">
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            Search
          </Button>
        </div>
        {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      </Section>

      <Section title={`Memories (${entries.length})`}>
        {busy && <p role="status" className="text-sm text-zinc-400">Loading…</p>}
        {!busy && !entries.length && (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/30 px-6 py-10 text-center space-y-2">
            <Brain className="mx-auto h-7 w-7 text-zinc-500" aria-hidden="true" />
            <p className="text-sm text-zinc-400">
              No memories found in this scope yet. Choose a scope above and click List recent or Search.
            </p>
          </div>
        )}
        <ul className="space-y-2.5">
          {entries.map((entry) => {
            const { memory, score, scores, matchReasons } = entry;
            const isExpanded = expandedId === memory.id;
            const relevancePct = typeof score === "number" ? Math.round(Math.max(0, Math.min(1, score)) * 100) : null;
            const sourceAgentLabel = memory.source.agentId
              ? agentNameById.get(memory.source.agentId) ?? memory.source.agentId
              : null;
            const sourceWorkflowLabel = memory.source.workflowId
              ? workflowNameById.get(memory.source.workflowId) ?? memory.source.workflowId
              : null;

            return (
              <li key={memory.id} className="rounded-xl border border-zinc-800 bg-zinc-950/50 p-3.5 transition-colors hover:border-zinc-700">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    className="min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
                    onClick={() => setExpandedId(isExpanded ? null : memory.id)}
                  >
                    <div className="flex items-start gap-2">
                      {isExpanded ? (
                        <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" aria-hidden="true" />
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="break-words text-sm font-medium text-zinc-100">
                          {memory.subject || memory.title || memory.content.slice(0, 120)}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                          <span className="rounded-full border border-purple-500/30 bg-purple-950/30 px-2 py-0.5 text-[10px] font-medium text-purple-300">
                            {memory.kind}
                          </span>
                          <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                            {memory.status}
                          </span>
                          {relevancePct !== null && (
                            <span
                              data-testid="memory-relevance-badge"
                              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                            >
                              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                              {relevancePct}% match
                            </span>
                          )}
                          <span className="text-[11px] text-zinc-400">
                            importance {memory.importance} · created {formatDateTime(memory.createdAt)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </button>
                  {canWrite && <Button size="sm" variant="outline" onClick={() => setEditor(memory)}>Edit</Button>}
                  {canWrite ? (
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => setPendingDeleteId(memory.id)}
                      className="gap-1.5 text-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Delete
                    </Button>
                  ) : (
                    <span
                      className="text-xs text-zinc-500 italic self-center"
                      title="Requires owner or admin role to delete organization memory"
                    >
                      Read-only
                    </span>
                  )}
                </div>

                {/* Clickable provenance links */}
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-xs text-zinc-500">
                  <span>Source: {memory.source.type}</span>
                  {memory.source.agentId && (
                    <>
                      <span>·</span>
                      <Link
                        href={orgUrl(`/org/agents/${encodeURIComponent(memory.source.agentId)}`)}
                        className="text-indigo-300 hover:underline"
                      >
                        Agent: {sourceAgentLabel}
                      </Link>
                    </>
                  )}
                  {memory.source.runId && (
                    <>
                      <span>·</span>
                      <Link
                        href={orgUrl(`/runs/${encodeURIComponent(memory.source.runId)}`)}
                        className="text-indigo-300 hover:underline"
                      >
                        Run: {memory.source.runId}
                      </Link>
                    </>
                  )}
                  {memory.source.workflowId && (
                    <>
                      <span>·</span>
                      <Link
                        href={orgUrl("/org")}
                        className="text-indigo-300 hover:underline"
                      >
                        Workflow: {sourceWorkflowLabel}
                      </Link>
                    </>
                  )}
                </div>

                {/* Structured reader when expanded */}
                {isExpanded && (
                  <div className="mt-3 ml-6 space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3.5">
                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Content</p>
                      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-200">
                        {memory.content}
                      </p>
                    </div>

                    {scores && (
                      <div className="space-y-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                          Recall Score Breakdown
                        </p>
                        <div className="flex flex-wrap gap-2 text-[11px] text-zinc-300">
                          <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5">
                            Semantic: {Math.round(scores.semantic * 100)}%
                          </span>
                          <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5">
                            Lexical: {Math.round(scores.lexical * 100)}%
                          </span>
                          <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5">
                            Recency: {Math.round(scores.recency * 100)}%
                          </span>
                          <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5">
                            Importance: {Math.round(scores.importance * 100)}%
                          </span>
                        </div>
                      </div>
                    )}

                    {matchReasons && matchReasons.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {matchReasons.map((reason) => (
                          <span
                            key={reason}
                            className="rounded border border-indigo-500/30 bg-indigo-950/30 px-2 py-0.5 text-[10px] text-indigo-300"
                          >
                            {reason}
                          </span>
                        ))}
                      </div>
                    )}

                    {(memory.situation || memory.action || memory.result || memory.lesson) && (
                      <div className="grid gap-2 sm:grid-cols-2 text-xs">
                        {memory.situation && (
                          <div className="rounded border border-zinc-800/80 bg-zinc-950/60 p-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Situation</p>
                            <p className="mt-0.5 text-zinc-300">{memory.situation}</p>
                          </div>
                        )}
                        {memory.action && (
                          <div className="rounded border border-zinc-800/80 bg-zinc-950/60 p-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Action</p>
                            <p className="mt-0.5 text-zinc-300">{memory.action}</p>
                          </div>
                        )}
                        {memory.result && (
                          <div className="rounded border border-zinc-800/80 bg-zinc-950/60 p-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Result</p>
                            <p className="mt-0.5 text-zinc-300">{memory.result}</p>
                          </div>
                        )}
                        {memory.lesson && (
                          <div className="rounded border border-emerald-500/20 bg-emerald-950/20 p-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">Lesson</p>
                            <p className="mt-0.5 text-emerald-200">{memory.lesson}</p>
                          </div>
                        )}
                      </div>
                    )}

                    {(memory.trigger || memory.procedure) && (
                      <div className="grid gap-2 sm:grid-cols-2 text-xs">
                        {memory.trigger && (
                          <div className="rounded border border-zinc-800/80 bg-zinc-950/60 p-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Trigger</p>
                            <p className="mt-0.5 text-zinc-300">{memory.trigger}</p>
                          </div>
                        )}
                        {memory.procedure && (
                          <div className="rounded border border-zinc-800/80 bg-zinc-950/60 p-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Procedure</p>
                            <p className="mt-0.5 whitespace-pre-wrap text-zinc-300">{memory.procedure}</p>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 text-[10px] text-zinc-400">
                      <span className="rounded-full border border-zinc-700 bg-zinc-950 px-2 py-0.5">
                        visibility: {memory.visibility}
                      </span>
                      {typeof memory.confidence === "number" && (
                        <span className="rounded-full border border-zinc-700 bg-zinc-950 px-2 py-0.5">
                          confidence: {Math.round(memory.confidence * 100)}%
                        </span>
                      )}
                      {typeof memory.accessCount === "number" && (
                        <span className="rounded-full border border-zinc-700 bg-zinc-950 px-2 py-0.5">
                          accessed: {memory.accessCount}×
                        </span>
                      )}
                    </div>

                    <details className="text-xs">
                      <summary className="cursor-pointer text-[11px] text-zinc-400 hover:text-zinc-200">
                        Raw JSON record
                      </summary>
                      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
                        {JSON.stringify(memory, null, 2)}
                      </pre>
                    </details>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      {canWrite && editor && namespace && (
        <MemoryEditor orgSlug={org.slug} namespace={namespace}
          targetName={targetName}
          memory={editor === "new" ? undefined : editor}
          initialKind={kind || "semantic"}
          onClose={() => setEditor(null)}
          onSaved={(item, duplicate) => {
            setEditor(null);
            setSearchText("");
            if (kind && kind !== item.kind) setKind(item.kind);
            else void list();
            setNotice(duplicate ? "This memory already exists." : "Memory saved.");
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(pendingDeleteId)}
        title="Delete memory"
        description="Delete this memory permanently? This cannot be undone."
        confirmLabel="Delete"
        destructive
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDeleteId(null)}
      />
    </PageContainer>
  );
}
