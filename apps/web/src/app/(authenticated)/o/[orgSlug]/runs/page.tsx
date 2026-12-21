"use client";

import { useOrgPath, useOrg } from "@/components/organization/OrgProvider";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import {
  Activity,
  AlertCircle,
  Clock3,
  Coins,
  Cpu,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import type { Run, RunStatus } from "@multi-agent/types";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/button";
import { runService } from "@/services/runService";
import { workflowService } from "@/services/workflowService";
import { formatDateTime } from "@/lib/formatDateTime";
import {
  describeDeliveryOutcome,
  getRunDeliveryOutcome,
  isAttentionDeliveryOutcome,
} from "@/lib/runDeliveryOutcome";
import { RunDeliveryBadge } from "@/components/runs/RunDeliveryOutcomeBanner";
import { ForkLineageBadge } from "@/components/runs/ForkLineageBadge";

const STATUSES: Array<RunStatus | ""> = [
  "",
  "queued",
  "running",
  "waiting_for_human",
  "completed",
  "failed",
  "cancelled",
];

function runStatusBadgeClass(status: string): string {
  switch (status) {
    case "completed":
      return "border-emerald-500/30 bg-emerald-950/30 text-emerald-400";
    case "failed":
      return "border-red-500/30 bg-red-950/30 text-red-400";
    case "running":
      return "border-blue-500/30 bg-blue-950/30 text-blue-400";
    case "waiting_for_human":
      return "border-amber-500/30 bg-amber-950/30 text-amber-400";
    default:
      return "border-zinc-700 bg-zinc-900 text-zinc-300";
  }
}

function initialStatus(value: string | null): RunStatus | "" {
  return STATUSES.includes(value as RunStatus) ? (value as RunStatus) : "";
}

function formatDuration(startedAt?: string, completedAt?: string): string {
  if (!startedAt) return "—";
  const startMs = Date.parse(startedAt);
  const endMs = completedAt ? Date.parse(completedAt) : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return "—";
  const diffMs = endMs - startMs;
  if (diffMs < 1000) return `${Math.round(diffMs)}ms`;
  const totalSeconds = Math.floor(diffMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

function extractRunTokensAndCost(run: Run): { tokens: number; costUsd: number | null } {
  const meta = (run.metadata ?? {}) as Record<string, unknown>;
  const rawTokens =
    typeof meta.totalTokens === "number" && Number.isFinite(meta.totalTokens)
      ? meta.totalTokens
      : typeof meta.tokens === "number" && Number.isFinite(meta.tokens)
        ? meta.tokens
        : (typeof meta.promptTokens === "number" ? meta.promptTokens : 0) +
          (typeof meta.completionTokens === "number" ? meta.completionTokens : 0);
  const rawCost = meta.cost ?? meta.costUsd ?? meta.estimatedCostUsd;
  const costUsd =
    typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost > 0 ? rawCost : null;
  return { tokens: rawTokens > 0 ? Math.round(rawTokens) : 0, costUsd };
}

function RunsHistoryContent() {
  const orgUrl = useOrgPath();
  const { org } = useOrg();
  const searchParams = useSearchParams();
  const [workflowId, setWorkflowId] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [taskId, setTaskId] = useState("");
  const [status, setStatus] = useState<RunStatus | "">(() => initialStatus(searchParams.get("status")));
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const hasActiveFilters = Boolean(
    workflowId.trim() || searchQuery.trim() || taskId.trim() || status || from || to,
  );

  const resetFilters = () => {
    setWorkflowId("");
    setSearchQuery("");
    setTaskId("");
    setStatus("");
    setFrom("");
    setTo("");
  };

  const filters = useMemo(
    () => ({
      workflowId: workflowId.trim() || undefined,
      taskId: taskId.trim() || undefined,
      status: status || undefined,
      from: from ? new Date(from).toISOString() : undefined,
      to: to ? new Date(to).toISOString() : undefined,
    }),
    [workflowId, taskId, status, from, to],
  );

  const workflows = useQuery({
    queryKey: ["org", org.id, "workflows"],
    queryFn: () => workflowService.listWorkflows(),
    staleTime: 30_000,
  });

  const workflowNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const wf of workflows.data ?? []) {
      map.set(wf.id, wf.name);
    }
    return map;
  }, [workflows.data]);

  const runs = useQuery({
    queryKey: ["org", org.id, "runs", filters],
    queryFn: () => runService.listRuns(filters),
    refetchInterval: 5000,
  });

  const visibleRuns = useMemo(() => {
    const list = runs.data ?? [];
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((run) => {
      const wfName = workflowNameById.get(run.workflowId) ?? "";
      const delivery = getRunDeliveryOutcome(run);
      return (
        run.id.toLowerCase().includes(needle) ||
        run.workflowId.toLowerCase().includes(needle) ||
        wfName.toLowerCase().includes(needle) ||
        (run.taskId ?? "").toLowerCase().includes(needle) ||
        (run.error ?? "").toLowerCase().includes(needle) ||
        (delivery?.summary ?? "").toLowerCase().includes(needle) ||
        (delivery?.reason ?? "").toLowerCase().includes(needle)
      );
    });
  }, [runs.data, searchQuery, workflowNameById]);

  const totalCount = runs.data?.length ?? 0;

  return (
    <PageContainer className="space-y-5">
      {/* Page Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-500/20 bg-indigo-500/10 text-indigo-400">
            <Activity className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-zinc-100">Execution Runs</h1>
              {!runs.isLoading && (
                <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 font-mono text-[11px] font-medium text-zinc-300">
                  {visibleRuns.length === totalCount
                    ? `${totalCount} run${totalCount === 1 ? "" : "s"}`
                    : `${visibleRuns.length} of ${totalCount} runs`}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              Monitor live workflow executions, inspect trace trees, token usage, and failure diagnostics.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={runs.isFetching}
          onClick={() => void runs.refetch()}
          className="gap-1.5 text-xs"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${runs.isFetching ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          Refresh
        </Button>
      </header>

      {/* Filter Bar */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <label className="space-y-1 text-xs font-medium text-zinc-400">
            <span>Search</span>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-zinc-500"
                aria-hidden="true"
              />
              <input
                type="search"
                placeholder="Run ID, workflow, error…"
                className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 pl-8 pr-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </label>
          <label className="space-y-1 text-xs font-medium text-zinc-400">
            <span>Workflow</span>
            <select
              aria-label="Filter by workflow"
              className="studio-select h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-sm text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              value={workflowId}
              onChange={(e) => setWorkflowId(e.target.value)}
            >
              <option value="">All workflows</option>
              {(workflows.data ?? []).map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.name}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-zinc-400">
            <span>Status</span>
            <select
              aria-label="Filter by status"
              className="studio-select h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-sm text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              value={status}
              onChange={(e) => setStatus(e.target.value as RunStatus | "")}
            >
              {STATUSES.map((item) => (
                <option key={item || "all"} value={item}>
                  {item || "All statuses"}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-zinc-400">
            <span>Task ID</span>
            <input
              placeholder="e.g. task-..."
              className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-zinc-400">
            <span>From</span>
            <input
              type="datetime-local"
              className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-sm text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-zinc-400">
            <span>To</span>
            <input
              type="datetime-local"
              className="h-9 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-sm text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
        {hasActiveFilters && (
          <div className="flex justify-end border-t border-zinc-800/80 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={resetFilters}
              className="h-7 gap-1.5 text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Clear filters
            </Button>
          </div>
        )}
      </section>

      {/* Runs List */}
      <section>
        {runs.isLoading && (
          <p role="status" className="text-sm text-zinc-500">
            Loading runs…
          </p>
        )}
        {runs.error && (
          <p
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-950/20 px-4 py-3 text-sm text-red-300"
          >
            {(runs.error as Error).message}
          </p>
        )}
        {!runs.isLoading && !visibleRuns.length && (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/20 px-6 py-10 text-center">
            <Activity className="mx-auto mb-2 h-6 w-6 text-zinc-500" aria-hidden="true" />
            <p className="text-sm text-zinc-400">No runs match these filters.</p>
          </div>
        )}
        <ul className="space-y-2">
          {visibleRuns.map((run) => {
            const workflowName = workflowNameById.get(run.workflowId);
            const { tokens, costUsd } = extractRunTokensAndCost(run);
            const duration = formatDuration(run.startedAt, run.completedAt);
            const isFailed = run.status === "failed";
            const delivery = getRunDeliveryOutcome(run);
            const attentionDelivery = isAttentionDeliveryOutcome(delivery) ? delivery : undefined;
            const describedDelivery = attentionDelivery ? describeDeliveryOutcome(attentionDelivery) : undefined;
            const techStatusClass =
              attentionDelivery && run.status === "completed"
                ? "border-zinc-700 bg-zinc-900 text-zinc-400"
                : runStatusBadgeClass(run.status);
            return (
              <li
                key={run.id}
                className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3 transition-colors hover:border-zinc-700 space-y-2"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={orgUrl(`/runs/${encodeURIComponent(run.id)}`)}
                        className="truncate text-sm font-semibold text-zinc-100 hover:text-indigo-300 hover:underline"
                      >
                        {workflowName ?? run.workflowId}
                      </Link>
                      <span className="rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                        {run.id}
                      </span>
                      <ForkLineageBadge run={run} />
                    </div>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
                      <span>{formatDateTime(run.startedAt)}</span>
                      {run.taskId && <span>· task {run.taskId}</span>}
                      {workflowName && <span className="font-mono">· {run.workflowId}</span>}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-950/70 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300"
                      title="Run duration"
                    >
                      <Clock3 className="h-3 w-3 text-zinc-500" aria-hidden="true" />
                      {duration}
                    </span>

                    {tokens > 0 && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-950/30 px-2.5 py-0.5 font-mono text-[11px] text-indigo-200"
                        title="Total tokens"
                      >
                        <Cpu className="h-3 w-3 text-indigo-400" aria-hidden="true" />
                        {tokens.toLocaleString()} tok
                      </span>
                    )}

                    {costUsd !== null && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300"
                        title="Estimated cost"
                      >
                        <Coins className="h-3 w-3" aria-hidden="true" />${costUsd.toFixed(4)}
                      </span>
                    )}

                    {attentionDelivery && <RunDeliveryBadge outcome={attentionDelivery} />}

                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${techStatusClass}`}
                      title={attentionDelivery ? `Technical execution status: ${run.status}` : undefined}
                    >
                      {run.status}
                    </span>

                    <Link
                      href={orgUrl(`/runs/${encodeURIComponent(run.id)}`)}
                      className="rounded-lg border border-zinc-700 px-3 py-1 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
                    >
                      Open
                    </Link>
                  </div>
                </div>

                {describedDelivery && (
                  <div
                    dir="auto"
                    className={`flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border px-2.5 py-1.5 text-xs ${
                      describedDelivery.tone === "error"
                        ? "border-red-900/50 bg-red-950/20 text-red-200"
                        : "border-amber-800/50 bg-amber-950/20 text-amber-200"
                    }`}
                  >
                    <AlertCircle
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                        describedDelivery.tone === "error" ? "text-red-400" : "text-amber-400"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="flex-1 break-words">
                      {describedDelivery.reason ?? describedDelivery.summary}
                      {describedDelivery.items.length > 0 && (
                        <span className="ml-2 font-mono text-[11px] opacity-85">
                          ({describedDelivery.items.map((item) => item.id).join(", ")})
                        </span>
                      )}
                    </span>
                  </div>
                )}

                {isFailed && run.error && (
                  <p className="flex items-start gap-1.5 rounded-lg border border-red-900/40 bg-red-950/20 px-2.5 py-1.5 text-xs text-red-300">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />
                    <span className="line-clamp-2 break-words font-mono text-[11px]">
                      {run.error}
                    </span>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </PageContainer>
  );
}

export default function RunsHistoryPage() {
  return (
    <Suspense
      fallback={<PageContainer className="text-sm text-zinc-500">Loading runs…</PageContainer>}
    >
      <RunsHistoryContent />
    </Suspense>
  );
}
