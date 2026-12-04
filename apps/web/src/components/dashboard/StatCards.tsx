"use client";

import React from "react";
import Link from "next/link";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { useStudioStore } from "@/store/useStudioStore";
import { useDashboardQuery } from "@/hooks/useDashboardQuery";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Bot,
  ListOrdered,
  CheckCircle2,
  AlertTriangle,
  Coins,
  Radio,
  RefreshCw,
} from "lucide-react";
import { matchesTimeFilter } from "@/lib/dashboardFilters";

const PERIOD_LABELS = {
  today: "today",
  week: "this week",
  month: "this month",
} as const;

export function StatCards() {
  const orgUrl = useOrgPath();
  const { agents, queue, completedTasks, failedTasks, tokenMetrics, timeFilter, isLive } =
    useStudioStore();

  const { isLoading, isError, error, refetch, isFetching } = useDashboardQuery({ enabled: true });

  if (isError) {
    const message =
      error instanceof Error && error.message
        ? error.message
        : "Unable to load dashboard metrics.";
    return (
      <Card
        role="alert"
        className="border-rose-900/60 bg-rose-950/20"
      >
        <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-rose-200">
                Dashboard metrics unavailable
              </p>
              <p className="mt-0.5 text-xs text-rose-300/80">{message}</p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
            className="h-8 gap-1.5 self-start border-rose-800/70 text-xs text-rose-200 hover:bg-rose-950/50 sm:self-center cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (isLoading) {
    return (
      <div
        aria-busy="true"
        aria-label="Loading dashboard metrics"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5"
      >
        {Array.from({ length: 5 }).map((_, index) => (
          <Card
            key={index}
            className="relative overflow-hidden border-zinc-800/80 bg-zinc-900/60"
          >
            <div className="h-1 w-full bg-zinc-800" />
            <CardContent className="p-5 space-y-3 animate-pulse">
              <div className="flex items-center justify-between">
                <div className="h-3 w-20 rounded bg-zinc-800" />
                <div className="h-8 w-8 rounded-lg bg-zinc-800" />
              </div>
              <div className="h-8 w-16 rounded bg-zinc-800" />
              <div className="h-3 w-28 rounded bg-zinc-800/80" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  const runningCount = agents.filter((a) => a.status === "running").length;
  const filteredQueue = queue.filter((item) => matchesTimeFilter(item.period, timeFilter));
  const filteredCompleted = completedTasks.filter((task) => matchesTimeFilter(task.period, timeFilter));
  const filteredFailed = failedTasks.filter((task) => matchesTimeFilter(task.period, timeFilter));

  const queueTasks = filteredQueue.filter((item) => item.source === "task").length;
  const queueRuns = filteredQueue.filter((item) => item.source === "run").length;
  const failedTasksCount = filteredFailed.filter((item) => item.source === "task").length;
  const failedRunsCount = filteredFailed.filter((item) => item.source === "run").length;
  const completedTasksCount = filteredCompleted.filter((item) => item.source === "task").length;
  const completedRunsCount = filteredCompleted.filter((item) => item.source === "run").length;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <Card className="relative overflow-hidden border-zinc-800/80 bg-zinc-900/60 hover:border-zinc-700 transition-all">
        <div className="absolute top-0 left-0 h-1 w-full bg-emerald-500" />
        <CardContent className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Running Agents
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
              <Bot className="h-4 w-4" aria-hidden="true" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold tracking-tight text-zinc-100">
              {runningCount}
            </span>
            <span className="text-xs text-zinc-500">/ {agents.length} agents</span>
          </div>
          <div className="mt-3 flex items-center gap-1.5 text-xs text-emerald-400">
            <span
              className={`h-2 w-2 rounded-full ${
                isLive ? "bg-emerald-400 animate-pulse" : "bg-zinc-500"
              }`}
            />
            <span className={isLive ? "text-emerald-400" : "text-zinc-400"}>
              {isLive ? "Live" : "Offline"}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card className="relative overflow-hidden border-zinc-800/80 bg-zinc-900/60 hover:border-zinc-700 transition-all">
        <div className="absolute top-0 left-0 h-1 w-full bg-blue-500" />
        <CardContent className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Queue
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-500/10 text-blue-400">
              <ListOrdered className="h-4 w-4" aria-hidden="true" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold tracking-tight text-zinc-100">
              {filteredQueue.length}
            </span>
            <span className="text-xs text-zinc-500">pending</span>
          </div>
          <div className="mt-3 text-xs text-zinc-400">
            {queueTasks} board · {queueRuns} runs
          </div>
        </CardContent>
      </Card>

      <Card className="relative overflow-hidden border-zinc-800/80 bg-zinc-900/60 hover:border-zinc-700 transition-all">
        <div className="absolute top-0 left-0 h-1 w-full bg-purple-500" />
        <CardContent className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Completed
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-purple-500/10 text-purple-400">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            </div>
          </div>

          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold tracking-tight text-zinc-100">
              {filteredCompleted.length}
            </span>
            <span className="text-xs text-zinc-400">
              {PERIOD_LABELS[timeFilter]}
            </span>
          </div>
          <div className="mt-3 text-xs text-zinc-400">
            {completedTasksCount} board · {completedRunsCount} runs
          </div>
        </CardContent>
      </Card>

      <Card className="relative overflow-hidden border-zinc-800/80 bg-zinc-900/60 hover:border-zinc-700 transition-all">
        <div className="absolute top-0 left-0 h-1 w-full bg-rose-500" />
        <CardContent className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Failures
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-500/10 text-rose-400">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold tracking-tight text-zinc-100">
              {filteredFailed.length}
            </span>
            <Badge variant={filteredFailed.length > 0 ? "destructive" : "outline"} className="text-[10px] px-1.5 py-0">
              {filteredFailed.length > 0 ? "Needs Attention" : "All Healthy"}
            </Badge>
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 text-xs text-zinc-500">
            <span>
              {failedTasksCount} board · {failedRunsCount} runs
            </span>
            {failedRunsCount > 0 && (
              <Link href={orgUrl("/runs?status=failed")} className="text-rose-300 hover:underline">
                View runs
              </Link>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="relative overflow-hidden border-zinc-800/80 bg-zinc-900/60 hover:border-zinc-700 transition-all">
        <div className="absolute top-0 left-0 h-1 w-full bg-amber-500" />
        <CardContent className="p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Token / Cost
            </span>
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
              <Coins className="h-4 w-4" aria-hidden="true" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold tracking-tight text-zinc-100">
              ${tokenMetrics.totalCostUsd.toFixed(4)}
            </span>
            <span className="text-xs text-zinc-500">
              {tokenMetrics.budgetUsd === null ? "No cap set" : `/ $${tokenMetrics.budgetUsd.toFixed(0)} cap`}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-zinc-400">
            <span>{(tokenMetrics.totalTokens / 1000).toFixed(1)}k tokens</span>
            <span className="text-emerald-400 flex items-center text-[11px]">
              <Radio className="h-3 w-3 mr-0.5 animate-pulse" aria-hidden="true" /> Real-time
            </span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
