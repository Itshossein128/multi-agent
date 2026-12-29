"use client";

import "@xyflow/react/dist/style.css";
import Link from "next/link";
import { use, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  Clock3,
  Coins,
  Copy,
  Cpu,
  ExternalLink,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCcw,
  Workflow,
  Wrench,
  XCircle,
} from "lucide-react";
import { useRouter } from "next/navigation";
import type { AgentRecord, RunCheckpointEntry, RunEvent, RunStatus, ToolRecord, WorkflowDefinition } from "@multi-agent/types";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { useRunStore } from "@/store/useRunStore";
import { PageContainer } from "@/components/layout/PageContainer";
import { useRunCheckpoints } from "@/hooks/useRunCheckpoints";
import { runService } from "@/services/runService";
import { Button } from "@/components/ui/button";
import { ExecutionTimeline } from "@/components/runs/ExecutionTimeline";
import { DocumentationRunContext } from "@/components/runs/DocumentationRunContext";
import { RunExecutionGraph } from "@/components/runs/RunExecutionGraph";
import { ForkLineageBadge } from "@/components/runs/ForkLineageBadge";
import { TimeTravelScrubber } from "@/components/workflow/live/TimeTravelScrubber";
import { useRunReplayController } from "@/components/workflow/live/useRunReplayController";
import { NodeExecutionInspector } from "@/components/workflow/live/NodeExecutionInspector";
import { ForkFromCheckpointDialog } from "@/components/workflow/live/ForkFromCheckpointDialog";
import { StepPlaygroundDrawer } from "@/components/workflow/playground/StepPlaygroundDrawer";
import { RunThinkingSection } from "@/components/runs/RunThinkingSection";
import { LiveApprovalBanner } from "@/components/workflow/live/LiveApprovalBanner";
import { ReadableContent } from "@/components/runs/ReadableContent";
import { RunDeliveryBadge, RunDeliveryOutcomeBanner } from "@/components/runs/RunDeliveryOutcomeBanner";
import { AgentConversationsSection } from "@/components/runs/AgentConversationsSection";
import { RunCancelConfirmDialog } from "@/components/runs/RunCancelConfirmDialog";
import { formatDateTime } from "@/lib/formatDateTime";
import { getRunDeliveryOutcome, isAttentionDeliveryOutcome } from "@/lib/runDeliveryOutcome";
import {
  buildNodeOutcomeLookup,
  explainRunError,
  extractLatestAgentBlockerContext,
  formatAnyValueForReading,
  hydrateTruncatedPayload,
} from "@/lib/readableAgentText";

const ACTIVE_RUN_STATUSES: RunStatus[] = ["queued", "running", "waiting_for_human"];

const NODE_LIFECYCLE_EVENTS = new Set<string>([
  "node.started",
  "node.completed",
  "node.failed",
  "node.loop_iteration",
  "agent.started",
  "agent.completed",
  "agent.failed",
  "tool.started",
  "tool.completed",
  "tool.failed",
  "human_approval.requested",
  "human_approval.rejection_halt",
  "subgraph.entered",
  "subgraph.exited",
  "subgraph.failed",
  "parallel.branch_started",
  "parallel.branch_completed",
  "parallel.branch_failed",
  "fanout.started",
  "fanout.completed",
]);

function isNodeFailedEvent(type?: string): boolean {
  return Boolean(
    type &&
      (type.endsWith("failed") ||
        type === "human_approval.rejection_halt" ||
        type === "run.failed" ||
        type === "run.cancelled"),
  );
}

function isNodeCompletedEvent(type?: string): boolean {
  return Boolean(type && (type.endsWith("completed") || type === "subgraph.exited"));
}

function isNodeActiveEvent(type?: string): boolean {
  return Boolean(
    type &&
      (type.endsWith("started") ||
        type.includes("requested") ||
        type === "subgraph.entered" ||
        type === "node.loop_iteration"),
  );
}

type NodeFilterMode = "all" | "executed" | "failed";

function normalizeForCompare(value?: string | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function humanizeNodeId(nodeId: string, config?: Record<string, unknown>): string {
  const configLabel = typeof config?.label === "string" ? config.label.trim() : "";
  if (configLabel) return configLabel;
  return nodeId
    .replace(/^node[-_]/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/\bstage(\d+)\b/gi, "Stage $1")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

function formatRunDuration(startedAt?: string, completedAt?: string, nowMs?: number): string {
  if (!startedAt) return "—";
  const startMs = Date.parse(startedAt);
  const endMs = completedAt ? Date.parse(completedAt) : (nowMs ?? Date.now());
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return "—";
  const totalSeconds = Math.floor((endMs - startMs) / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

function readNum(record: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
  }
  return 0;
}

interface RunTelemetrySummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number | null;
  costEstimated: boolean;
  toolCallsCount: number;
  failedToolCallsCount: number;
  episodicStatus?: string;
  proceduralStatus?: string;
  memoryOpsCount: number;
}

function aggregateRunTelemetry(
  run: ReturnType<typeof useRunStore.getState>["run"],
  events: RunEvent[],
): RunTelemetrySummary {
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let toolStartedCount = 0;
  let toolTerminalCount = 0;
  let failedToolCallsCount = 0;
  let memoryOpsCount = 0;

  for (const event of events) {
    if (event.type === "llm.completed") {
      const payload = event.payload ?? {};
      const usage =
        payload.usage && typeof payload.usage === "object" && !Array.isArray(payload.usage)
          ? (payload.usage as Record<string, unknown>)
          : payload;
      const inp = readNum(usage, "input_tokens", "inputTokens", "prompt_tokens", "promptTokens");
      const out = readNum(usage, "output_tokens", "outputTokens", "completion_tokens", "completionTokens");
      const tot = readNum(usage, "total_tokens", "totalTokens") || inp + out;
      promptTokens += inp;
      completionTokens += out;
      totalTokens += tot;
    } else if (event.type === "tool.started") {
      toolStartedCount += 1;
    } else if (event.type === "tool.completed") {
      toolTerminalCount += 1;
    } else if (event.type === "tool.failed") {
      toolTerminalCount += 1;
      failedToolCallsCount += 1;
    } else if (event.type === "memory.read" || event.type === "memory.write") {
      memoryOpsCount += 1;
    }
  }

  const meta = (run?.metadata ?? {}) as Record<string, unknown>;
  const metaPrompt = readNum(meta, "promptTokens");
  const metaCompletion = readNum(meta, "completionTokens");
  const metaTotal = readNum(meta, "totalTokens", "tokens");
  if (metaTotal > 0 || metaPrompt > 0 || metaCompletion > 0) {
    promptTokens = metaPrompt || promptTokens;
    completionTokens = metaCompletion || completionTokens;
    totalTokens = metaTotal || promptTokens + completionTokens;
  }

  const rawCost = meta.cost ?? meta.costUsd ?? meta.estimatedCostUsd;
  const costUsd = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : null;
  const costEstimated = meta.costEstimated === true;

  const runExtras = (run ?? {}) as unknown as Record<string, unknown>;
  const episodicStatus =
    typeof meta.episodicMemoryStatus === "string"
      ? meta.episodicMemoryStatus
      : typeof runExtras.episodicMemoryStatus === "string"
        ? runExtras.episodicMemoryStatus
        : undefined;
  const proceduralStatus =
    typeof meta.proceduralMemoryStatus === "string"
      ? meta.proceduralMemoryStatus
      : typeof runExtras.proceduralMemoryStatus === "string"
        ? runExtras.proceduralMemoryStatus
        : undefined;

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
    costEstimated,
    toolCallsCount: Math.max(toolStartedCount, toolTerminalCount),
    failedToolCallsCount,
    episodicStatus,
    proceduralStatus,
    memoryOpsCount,
  };
}

function extractRunInputSummary(input: unknown): string | null {
  if (typeof input === "string" && input.trim()) return input.trim();
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const record = input as Record<string, unknown>;
    for (const key of ["input", "prompt", "message", "task", "query"]) {
      if (typeof record[key] === "string" && record[key].trim()) {
        return record[key].trim();
      }
    }
    const serialized = JSON.stringify(record);
    if (serialized && serialized !== "{}") return serialized;
  }
  return null;
}

function LiveRunDuration({
  startedAt,
  completedAt,
  active,
}: {
  startedAt?: string;
  completedAt?: string;
  active: boolean;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active || completedAt) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, completedAt]);
  return <>{formatRunDuration(startedAt, completedAt, active ? nowMs : undefined)}</>;
}

export default function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const orgUrl = useOrgPath();
  const { runId } = use(params);
  const router = useRouter();
  const run = useRunStore((state) => state.run);
  const events = useRunStore((state) => state.events);
  const approvals = useRunStore((state) => state.approvals);
  const status = useRunStore((state) => state.streamStatus);
  const loadError = useRunStore((state) => state.error);
  const [definition, setDefinition] = useState<WorkflowDefinition | undefined>();
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [tools, setTools] = useState<ToolRecord[]>([]);
  const [loadingRun, setLoadingRun] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"id" | "error" | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [graphMode, setGraphMode] = useState<"graph" | "list">("graph");
  const [showDataflowOverlay, setShowDataflowOverlay] = useState(false);
  const checkpoints = useRunCheckpoints(runId, run?.status);
  const [forkTarget, setForkTarget] = useState<{ nodeId: string; attempt: number; checkpoint?: RunCheckpointEntry } | null>(null);
  const [playgroundNodeId, setPlaygroundNodeId] = useState<string | null>(null);
  const replay = useRunReplayController({ events, run, approvals });
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancellingRun, setCancellingRun] = useState(false);
  const [activeUserExchangesCount, setActiveUserExchangesCount] = useState(0);
  const load = useRunStore((state) => state.load);
  const attach = useRunStore((state) => state.attach);

  useEffect(() => {
    let active = true;
    let closeStream: (() => void) | undefined;
    setLoadingRun(true);
    setDefinition(undefined);
    setAgents([]);
    setTools([]);
    setSelectedNodeId(null);

    void Promise.resolve(load(runId))
      .then(() => {
        if (!active) return;
        const storeState = typeof useRunStore.getState === "function" ? useRunStore.getState() : undefined;
        const loadedRun = storeState?.run;
        const isTerminal = Boolean(
          loadedRun &&
            (loadedRun.status === "completed" ||
              loadedRun.status === "failed" ||
              loadedRun.status === "cancelled"),
        );
        // Never open an SSE stream for already-finished runs (avoids replaying thousands of events).
        if (!isTerminal && !storeState?.error) {
          const loadedEvents = storeState?.events ?? [];
          const lastSequence =
            loadedEvents.length > 0 ? loadedEvents[loadedEvents.length - 1]!.sequence : 0;
          closeStream = attach(runId, { afterSequence: lastSequence });
        }
      })
      .finally(() => {
        if (active) setLoadingRun(false);
      });

    void runService.getRunDefinition(runId)
      .then((snapshot) => {
        if (!active) return;
        setDefinition(snapshot.workflow);
        setAgents(snapshot.agents ?? []);
        setTools(snapshot.tools ?? []);
      })
      .catch(() => {
        if (!active) return;
        try {
          const stored = sessionStorage.getItem(`run-definition:${runId}`);
          if (stored) setDefinition(JSON.parse(stored) as WorkflowDefinition);
        } catch {
          // Ignore corrupted cached snapshot
        }
      });

    return () => {
      active = false;
      closeStream?.();
    };
  }, [runId, load, attach]);

  useEffect(() => {
    setForkTarget(null);
    setPlaygroundNodeId(null);
  }, [runId]);

  const nodeStatus = useMemo(() => {
    const map = new Map<string, RunEvent["type"]>();
    const source = replay.prefixEvents;
    let prefixSorted = true;
    for (let i = 1; i < source.length; i++) {
      if (source[i]!.sequence < source[i - 1]!.sequence) {
        prefixSorted = false;
        break;
      }
    }
    const ordered = prefixSorted ? source : [...source].sort((a, b) => a.sequence - b.sequence);
    for (const event of ordered) {
      if (event.nodeId && NODE_LIFECYCLE_EVENTS.has(event.type)) {
        map.set(event.nodeId, event.type);
      }
    }
    return map;
  }, [replay.prefixEvents]);

  const traversedEdges = useMemo(
    () =>
      new Set(
        replay.prefixEvents
          .filter((event) => event.type === "edge.traversed" && typeof event.payload.edgeId === "string")
          .map((event) => String(event.payload.edgeId)),
      ),
    [replay.prefixEvents],
  );

  const nodeStats = useMemo(() => {
    const nodes = definition?.nodes ?? [];
    let completed = 0;
    let failed = 0;
    let running = 0;
    for (const node of nodes) {
      const t = nodeStatus.get(node.id);
      if (!t) continue;
      if (isNodeFailedEvent(t)) failed++;
      else if (isNodeCompletedEvent(t)) completed++;
      else if (isNodeActiveEvent(t)) running++;
    }
    return {
      total: nodes.length,
      completed,
      failed,
      running,
      executed: completed + failed + running,
    };
  }, [definition, nodeStatus]);

  const runTelemetry = useMemo(() => aggregateRunTelemetry(run, events), [run, events]);

  const errorBannerModel = useMemo(() => {
    if (!run?.error) return null;
    const explained = explainRunError(run.error, run.result?.error?.code);
    const blockerCtx = extractLatestAgentBlockerContext(events);
    const explainedNorm = normalizeForCompare(explained.explanation);
    const distinctBlockers = blockerCtx
      ? blockerCtx.blockers.filter(
          (item) => normalizeForCompare(item) && normalizeForCompare(item) !== explainedNorm,
        )
      : [];
    const mdNorm = normalizeForCompare(blockerCtx?.formattedMarkdown);
    const showBlockerMarkdown =
      Boolean(blockerCtx && mdNorm) &&
      mdNorm !== explainedNorm &&
      !distinctBlockers.some((b) => normalizeForCompare(b) === mdNorm);
    const hasDistinctBlockerDetails = distinctBlockers.length > 0 || showBlockerMarkdown;
    return {
      explained,
      blockerCtx,
      distinctBlockers,
      showBlockerMarkdown,
      hasDistinctBlockerDetails,
    };
  }, [run?.error, run?.result?.error?.code, events]);

  const formattedRunOutput = useMemo(() => {
    if (run?.output === undefined || run.output === null) return null;
    return formatAnyValueForReading(
      hydrateTruncatedPayload(run.output, buildNodeOutcomeLookup(events)),
    );
  }, [run?.output, events]);

  const runActive = !!run && ACTIVE_RUN_STATUSES.includes(run.status);
  const currentStatus = run?.status ?? status;
  const runInputSummary = useMemo(() => extractRunInputSummary(run?.input), [run?.input]);
  const deliveryOutcome = useMemo(() => getRunDeliveryOutcome(run), [run]);
  const hasAttentionDelivery = isAttentionDeliveryOutcome(deliveryOutcome);

  const copyText = (value: string, field: "id" | "error") => {
    void navigator.clipboard?.writeText(value);
    setCopiedField(field);
    window.setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 1800);
  };

  return (
    <PageContainer className="flex flex-1 flex-col gap-4 space-y-0">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="breadcrumb text-xs text-zinc-400">
        <ol className="flex flex-wrap items-center">
          <li>
            <Link href={orgUrl("/runs")} className="text-indigo-400 transition-colors hover:text-indigo-300 hover:underline">
              Runs
            </Link>
          </li>
          <li aria-current="page" className="font-mono text-zinc-300">
            {runId}
          </li>
        </ol>
      </nav>

      {/* Header */}
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-800 pb-4">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Back to runs"
          title="Back to runs"
          onClick={() => router.push(orgUrl("/runs"))}
          className="shrink-0"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </Button>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="truncate text-base font-semibold text-zinc-100">
              {definition?.name ?? `Run ${runId}`}
            </h1>
            {deliveryOutcome && hasAttentionDelivery && (
              <RunDeliveryBadge outcome={deliveryOutcome} />
            )}
            {run && <ForkLineageBadge run={run} />}
            <p
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
                hasAttentionDelivery && currentStatus === "completed"
                  ? "border-zinc-700 bg-zinc-900 text-zinc-400"
                  : currentStatus === "completed"
                    ? "border-emerald-500/30 bg-emerald-950/30 text-emerald-400"
                    : currentStatus === "failed"
                      ? "border-red-500/30 bg-red-950/30 text-red-400"
                      : currentStatus === "running"
                        ? "border-blue-500/30 bg-blue-950/30 text-blue-400"
                        : currentStatus === "waiting_for_human"
                          ? "border-amber-500/30 bg-amber-950/30 text-amber-400"
                          : "border-zinc-700 bg-zinc-900 text-zinc-400"
              }`}
              title={hasAttentionDelivery ? `Technical execution status: ${currentStatus}` : undefined}
            >
              {currentStatus}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
            <button
              type="button"
              onClick={() => copyText(runId, "id")}
              className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/70 px-2 py-0.5 font-mono text-[11px] text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
              title="Copy run ID"
            >
              <span>{runId}</span>
              {copiedField === "id" ? (
                <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3 text-zinc-500" aria-hidden="true" />
              )}
            </button>
            {run?.startedAt && (
              <span>Started {formatDateTime(run.startedAt)}</span>
            )}
            {run?.startedAt && (
              <span className="font-mono text-zinc-300">
                Duration: <LiveRunDuration startedAt={run.startedAt} completedAt={run.completedAt} active={runActive} />
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {run?.workflowId && (
            <a
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-indigo-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
              href={orgUrl(`/org?${new URLSearchParams({ workflowId: run.workflowId, runId })}`)}
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Open on canvas
            </a>
          )}
          {(run?.status === "failed" || run?.status === "cancelled") && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={retrying}
                title="Resume from the last saved checkpoint using current workflow & agent settings"
                onClick={async () => {
                  setRetrying(true);
                  setControlError(null);
                  try {
                    const retried = await runService.retryRun(runId, "resume");
                    router.push(orgUrl(`/runs/${encodeURIComponent(retried.runId)}`));
                  } catch (error) {
                    setControlError(error instanceof Error ? error.message : "Unable to retry run.");
                    setRetrying(false);
                  }
                }}
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {retrying ? "Retrying…" : "Retry run"}
              </Button>
            </>
          )}
          {(run?.status === "failed" || run?.status === "cancelled" || run?.status === "completed") && (
              <Button
                variant="ghost"
                size="sm"
                disabled={retrying}
                title="Restart the workflow from the very beginning"
                onClick={async () => {
                  setRetrying(true);
                  setControlError(null);
                  try {
                    const retried = await runService.retryRun(runId, "restart");
                    router.push(orgUrl(`/runs/${encodeURIComponent(retried.runId)}`));
                  } catch (error) {
                    setControlError(error instanceof Error ? error.message : "Unable to restart run.");
                    setRetrying(false);
                  }
                }}
              >
                Restart from start
              </Button>
          )}
          {runActive && (
            <Button variant="destructive" size="sm" onClick={() => setCancelDialogOpen(true)}>
              <Ban className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Cancel
            </Button>
          )}
        </div>
      </header>

      {/* Run Summary Strip */}
      {run && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Progress</p>
            <p className="mt-1 text-sm font-semibold text-zinc-100">
              {nodeStats.total > 0 ? (
                <>
                  {nodeStats.completed} / {nodeStats.total} steps
                  {nodeStats.failed > 0 && <span className="ml-1.5 text-red-400">· {nodeStats.failed} failed</span>}
                </>
              ) : (
                `${events.length} events`
              )}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              {run.status === "failed" ? "Stopped at step" : "Current step"}
            </p>
            <p className="mt-1 truncate text-sm font-semibold text-zinc-100" title={run.currentNodeId ?? undefined}>
              {run.currentNodeId ? humanizeNodeId(run.currentNodeId) : "—"}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Duration</p>
            <p className="mt-1 font-mono text-sm font-semibold text-zinc-100">
              <LiveRunDuration startedAt={run.startedAt} completedAt={run.completedAt} active={runActive} />
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Run input</p>
            <p className="mt-1 truncate text-xs text-zinc-300" title={runInputSummary ?? undefined}>
              {runInputSummary ?? "No input prompt"}
            </p>
          </div>
        </div>
      )}

      {/* AI Telemetry Strip (Tokens, Cost, Tool Calls, Memory) */}
      {run &&
        (runTelemetry.totalTokens > 0 ||
          runTelemetry.costUsd !== null ||
          runTelemetry.toolCallsCount > 0 ||
          runTelemetry.memoryOpsCount > 0 ||
          runTelemetry.episodicStatus ||
          runTelemetry.proceduralStatus) && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/30 px-4 py-2.5 text-xs">
            {runTelemetry.totalTokens > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/25 bg-indigo-950/30 px-2.5 py-1 font-mono text-indigo-200">
                <Cpu className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                {runTelemetry.totalTokens.toLocaleString()} tokens
                {runTelemetry.promptTokens > 0 || runTelemetry.completionTokens > 0
                  ? ` (${runTelemetry.promptTokens.toLocaleString()}→${runTelemetry.completionTokens.toLocaleString()})`
                  : ""}
              </span>
            )}
            {runTelemetry.costUsd !== null && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-950/30 px-2.5 py-1 font-mono text-emerald-200">
                <Coins className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                ${runTelemetry.costUsd.toFixed(4)}
                {runTelemetry.costEstimated ? " est." : ""}
              </span>
            )}
            {runTelemetry.toolCallsCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/25 bg-amber-950/30 px-2.5 py-1 font-mono text-amber-200">
                <Wrench className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                {runTelemetry.toolCallsCount} tool call{runTelemetry.toolCallsCount === 1 ? "" : "s"}
                {runTelemetry.failedToolCallsCount > 0
                  ? ` (${runTelemetry.failedToolCallsCount} failed)`
                  : ""}
              </span>
            )}
            {(runTelemetry.memoryOpsCount > 0 ||
              runTelemetry.episodicStatus ||
              runTelemetry.proceduralStatus) && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-purple-500/25 bg-purple-950/30 px-2.5 py-1 text-purple-200">
                <Brain className="h-3.5 w-3.5 text-purple-400" aria-hidden="true" />
                Memory
                {runTelemetry.memoryOpsCount > 0 ? `: ${runTelemetry.memoryOpsCount} ops` : ""}
                {runTelemetry.episodicStatus ? ` · episodic ${runTelemetry.episodicStatus}` : ""}
                {runTelemetry.proceduralStatus ? ` · procedural ${runTelemetry.proceduralStatus}` : ""}
              </span>
            )}
          </div>
        )}

      {!run && loadingRun && !loadError && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-6 text-sm text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-400" aria-hidden="true" />
          <span>Loading run {runId}…</span>
        </div>
      )}

      {!run && loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-800/50 bg-red-950/20 px-4 py-4 text-sm text-red-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load(runId)} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </Button>
        </div>
      )}

      {controlError && (
        <p role="alert" className="rounded-lg border border-red-800/50 bg-red-950/20 px-4 py-2.5 text-sm text-red-300">
          {controlError}
        </p>
      )}

      {/* Deduplicated Run Error Banner */}
      {run?.error && errorBannerModel && (() => {
        const {
          explained,
          blockerCtx,
          distinctBlockers,
          showBlockerMarkdown,
          hasDistinctBlockerDetails,
        } = errorBannerModel;

        return (
          <section
            className="space-y-3 rounded-xl border border-red-800/60 bg-red-950/20 p-4"
            aria-label="Run error"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-red-300">
                  {run.status === "cancelled" ? "Run Cancelled" : explained.title}
                </h2>
                {explained.code && (
                  <span className="rounded border border-red-800/70 bg-red-950/60 px-1.5 py-0.5 font-mono text-[10px] text-red-200">
                    {explained.code}
                  </span>
                )}
                {blockerCtx?.nodeId && (
                  <button
                    type="button"
                    onClick={() => setSelectedNodeId(blockerCtx.nodeId ?? null)}
                    className="rounded border border-amber-500/30 bg-amber-950/30 px-2 py-0.5 font-mono text-[10px] text-amber-300 transition-colors hover:border-amber-400/50"
                    title="Filter timeline to this step"
                  >
                    {blockerCtx.nodeId} · #{blockerCtx.sequence}
                  </button>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1.5 px-2 text-xs text-zinc-400 hover:text-zinc-100"
                onClick={() => copyText(explained.explanation, "error")}
              >
                {copiedField === "error" ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy error
                  </>
                )}
              </Button>
            </div>

            <pre
              dir="auto"
              className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-red-900/40 bg-zinc-950/65 p-3 font-mono text-xs leading-relaxed text-red-100"
            >
              {explained.explanation}
            </pre>

            {explained.hint && (
              <p dir="auto" className="text-xs text-amber-200/90">
                {explained.hint}
              </p>
            )}

            {blockerCtx && hasDistinctBlockerDetails && (
              <div className="space-y-2 rounded-lg border border-amber-800/50 bg-zinc-950/70 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                  Details from {blockerCtx.nodeId ?? "latest agent"} (#{blockerCtx.sequence})
                </p>
                {distinctBlockers.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-100">
                    {distinctBlockers.map((item, idx) => (
                      <li key={idx} dir="auto" className="break-words">
                        {item}
                      </li>
                    ))}
                  </ul>
                )}
                {showBlockerMarkdown && <ReadableContent text={blockerCtx.formattedMarkdown} />}
              </div>
            )}
          </section>
        );
      })()}

      {run?.workflowId === "wf-pga-modules-documentation" && (
        <DocumentationRunContext input={run.input} output={run.output}
          workflowUrl={orgUrl("/org?workflowId=wf-pga-modules-topic")} />
      )}
      {deliveryOutcome && hasAttentionDelivery && (
        <RunDeliveryOutcomeBanner outcome={deliveryOutcome} executionStatus={run?.status} />
      )}

      {approvals.some((approval) => approval.status === "requested") && (
        <LiveApprovalBanner
          runId={runId}
          variant="inline"
          onAttachRun={(nextId) => router.push(orgUrl(`/runs/${encodeURIComponent(nextId)}`))}
        />
      )}

      {formattedRunOutput !== null && (
        <section
          className={`rounded-xl border p-4 ${
            hasAttentionDelivery
              ? "border-amber-800/50 bg-zinc-900/50"
              : "border-emerald-800/60 bg-emerald-950/20"
          }`}
          aria-label="Final run output"
        >
          <h2
            className={`mb-2 text-xs font-semibold uppercase tracking-wider ${
              hasAttentionDelivery ? "text-amber-300" : "text-emerald-300"
            }`}
          >
            Final Run Result / Agent Output
          </h2>
          <ReadableContent text={formattedRunOutput} />
        </section>
      )}

      {run && (
        <AgentConversationsSection
          runId={runId}
          runStatus={run.status}
          onMetaChange={({ activeUserExchangesCount: count }) => setActiveUserExchangesCount(count)}
        />
      )}

      <RunCancelConfirmDialog
        open={cancelDialogOpen}
        activeUserExchangesCount={activeUserExchangesCount}
        busy={cancellingRun}
        onCancel={() => {
          if (!cancellingRun) setCancelDialogOpen(false);
        }}
        onConfirm={() => {
          setCancellingRun(true);
          setControlError(null);
          void runService
            .cancelRun(runId)
            .then(() => setCancelDialogOpen(false))
            .catch((error) => {
              setControlError(error instanceof Error ? error.message : "Unable to cancel run.");
            })
            .finally(() => setCancellingRun(false));
        }}
      />

      <RunThinkingSection events={replay.prefixEvents as RunEvent[]} run={run} definition={definition} />

      <TimeTravelScrubber controller={replay} runActive={runActive} />

      {/* Balanced 2-column execution & timeline layout */}
      <div className="relative grid min-h-0 flex-1 items-start gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <section className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/30 p-4">
          <div className="mb-3 flex items-center gap-2" role="tablist" aria-label="Run graph view">
            <button type="button" role="tab" aria-selected={graphMode === "graph"} className={`rounded px-2 py-1 text-xs ${graphMode === "graph" ? "bg-indigo-600 text-white" : "border border-zinc-700 text-zinc-300"}`} onClick={() => setGraphMode("graph")}>Graph</button>
            <button type="button" role="tab" aria-selected={graphMode === "list"} className={`rounded px-2 py-1 text-xs ${graphMode === "list" ? "bg-indigo-600 text-white" : "border border-zinc-700 text-zinc-300"}`} onClick={() => setGraphMode("list")}>List</button>
          </div>
          {graphMode === "graph" && definition ? (
            <RunExecutionGraph
              definition={definition}
              agents={agents}
              tools={tools}
              projection={replay.projection}
              selectedNodeId={selectedNodeId}
              activeReplayNodeId={replay.activeNodeId}
              activeReplayEdgeId={replay.activeEdgeId}
              showDataflowOverlay={showDataflowOverlay}
              onToggleDataflowOverlay={() => setShowDataflowOverlay((value) => !value)}
              onSelectNode={(nodeId) => setSelectedNodeId(nodeId)}
            />
          ) : (
            <RuntimeGraph
              definition={definition}
              nodeStatus={nodeStatus}
              traversedEdges={traversedEdges}
              runActive={runActive}
              selectedNodeId={selectedNodeId}
              onSelectNode={(nodeId) => setSelectedNodeId((prev) => (prev === nodeId ? null : nodeId))}
            />
          )}
        </section>
        <section className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/30 p-4">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Event timeline
          </h2>
          <ExecutionTimeline
            events={[...events]}
            emptyMessage="Waiting for execution events…"
            nodeFilter={selectedNodeId}
            onClearNodeFilter={() => setSelectedNodeId(null)}
            activeEventId={replay.activeEvent?.id ?? null}
            onJumpToEvent={replay.jumpToEvent}
          />
        </section>
        {selectedNodeId && definition && (
          <NodeExecutionInspector
            nodeId={selectedNodeId}
            node={definition.nodes.find((node) => node.id === selectedNodeId)}
            onClose={() => setSelectedNodeId(null)}
            eventsOverride={replay.prefixEvents}
            isHistorical={replay.isHistorical}
            onJumpToSequence={replay.jumpToSequence}
            checkpoints={checkpoints?.checkpoints}
            forkEligible={Boolean(checkpoints?.forkEligible)}
            onOpenFork={(nodeId, attempt, checkpoint) => setForkTarget({ nodeId, attempt, checkpoint })}
            onRestartFromStart={() => {
              void runService.retryRun(runId, "restart").then((created) => router.push(orgUrl(`/runs/${encodeURIComponent(created.runId)}`)));
            }}
            onTestThisStep={(id) => setPlaygroundNodeId(id)}
          />
        )}
        {run && forkTarget && definition?.nodes.find((node) => node.id === forkTarget.nodeId) && (
          <ForkFromCheckpointDialog
            open
            run={run}
            node={definition.nodes.find((node) => node.id === forkTarget.nodeId)!}
            attempt={forkTarget.attempt}
            checkpoint={forkTarget.checkpoint}
            onClose={() => setForkTarget(null)}
            onForked={(response) => {
              setForkTarget(null);
              router.push(orgUrl(`/runs/${encodeURIComponent(response.runId)}`));
            }}
            onRestartFromStart={() => {
              setForkTarget(null);
              void runService.retryRun(runId, "restart").then((created) => router.push(orgUrl(`/runs/${encodeURIComponent(created.runId)}`)));
            }}
            onTestThisStep={(nodeId) => {
              setForkTarget(null);
              setPlaygroundNodeId(nodeId);
            }}
          />
        )}
        {playgroundNodeId && definition?.nodes.find((node) => node.id === playgroundNodeId) && (
          <StepPlaygroundDrawer
            open
            workflowId={definition.id}
            node={definition.nodes.find((node) => node.id === playgroundNodeId)!}
            isWorkflowDirty={false}
            onSaveWorkflow={async () => undefined}
            onClose={() => setPlaygroundNodeId(null)}
          />
        )}
      </div>
    </PageContainer>
  );
}

function RuntimeGraph({
  definition,
  nodeStatus,
  traversedEdges,
  runActive,
  selectedNodeId,
  onSelectNode,
}: {
  definition?: WorkflowDefinition;
  nodeStatus: Map<string, RunEvent["type"]>;
  traversedEdges: Set<string>;
  runActive: boolean;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}) {
  const [filterMode, setFilterMode] = useState<NodeFilterMode>("all");
  const [edgeScope, setEdgeScope] = useState<"traversed" | "all">("traversed");

  const nodes = definition?.nodes ?? [];
  const edges = definition?.edges ?? [];

  const counts = useMemo(() => {
    let executed = 0;
    let failed = 0;
    for (const node of nodes) {
      const t = nodeStatus.get(node.id);
      if (t) {
        executed++;
        if (t.endsWith("failed") || t === "run.failed" || t === "run.cancelled") failed++;
      }
    }
    return { all: nodes.length, executed, failed };
  }, [nodes, nodeStatus]);

  const filteredNodes = useMemo(() => {
    if (filterMode === "all") return nodes;
    if (filterMode === "executed") return nodes.filter((node) => nodeStatus.has(node.id));
    return nodes.filter((node) => {
      const t = nodeStatus.get(node.id);
      return Boolean(t && (t.endsWith("failed") || t === "run.failed" || t === "run.cancelled"));
    });
  }, [nodes, nodeStatus, filterMode]);

  const visibleEdges = useMemo(() => {
    if (edgeScope === "all" || traversedEdges.size === 0) return edges;
    return edges.filter((edge) => traversedEdges.has(edge.id));
  }, [edges, edgeScope, traversedEdges]);

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Workflow className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Workflow execution
          </h2>
          {nodes.length > 0 && (
            <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
              {counts.executed}/{counts.all}
            </span>
          )}
        </div>

        {nodes.length > 0 && (
          <div
            className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950/60 p-0.5"
            role="group"
            aria-label="Filter workflow steps"
          >
            {(
              [
                { id: "all", label: `All (${counts.all})` },
                { id: "executed", label: `Executed (${counts.executed})` },
                ...(counts.failed > 0 ? [{ id: "failed" as const, label: `Failed (${counts.failed})` }] : []),
              ] as Array<{ id: NodeFilterMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={filterMode === tab.id}
                onClick={() => setFilterMode(tab.id)}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-indigo-600 aria-pressed:text-white"
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {!definition ? (
        <div className="flex min-h-48 items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-6 text-xs text-zinc-500">
          Graph state is represented by the live event stream.
        </div>
      ) : (
        <>
          <div className="grid max-h-[34rem] gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
            {filteredNodes.map((node) => {
              const statusType = nodeStatus.get(node.id);
              const isSelected = selectedNodeId === node.id;
              const isFailed = Boolean(
                statusType &&
                  (statusType.endsWith("failed") || statusType === "run.failed" || statusType === "run.cancelled"),
              );
              const isCompleted = Boolean(statusType && statusType.endsWith("completed"));
              const isActive = Boolean(statusType && (statusType.endsWith("started") || statusType.includes("requested")));
              const label = humanizeNodeId(node.id, node.config as Record<string, unknown> | undefined);

              return (
                <button
                  key={node.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectNode(node.id)}
                  title={`Click to filter timeline by ${node.id}`}
                  className={`group flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 ${
                    isSelected
                      ? "border-indigo-500 bg-indigo-950/30"
                      : isFailed
                        ? "border-red-500/40 bg-red-950/15 hover:border-red-400/60"
                        : isCompleted
                          ? "border-emerald-500/25 bg-emerald-950/10 hover:border-emerald-500/45"
                          : isActive
                            ? "border-indigo-500/40 bg-indigo-950/15 hover:border-indigo-400/60"
                            : "border-zinc-800/80 bg-zinc-950/50 opacity-75 hover:border-zinc-700 hover:opacity-100"
                  }`}
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <EventIcon type={statusType} runActive={runActive} />
                      <span className="truncate text-xs font-semibold text-zinc-100">{label}</span>
                    </div>
                    <span className="shrink-0 rounded border border-zinc-800 bg-zinc-900/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {node.type}
                    </span>
                  </div>
                  <p className="truncate font-mono text-[10px] text-zinc-500">{node.id}</p>
                </button>
              );
            })}
          </div>

          {edges.length > 0 && (
            <details open={edges.length <= 8} className="group rounded-lg border border-zinc-800/80 bg-zinc-950/40">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-xs font-medium text-zinc-300 transition-colors hover:text-zinc-100">
                <span className="inline-flex items-center gap-2">
                  <ChevronRight
                    className="h-3.5 w-3.5 text-zinc-500 transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  />
                  <GitBranch className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                  <span>Edges</span>
                </span>
                <span className="font-mono text-[11px] text-zinc-400">
                  {traversedEdges.size} traversed · {edges.length} total
                </span>
              </summary>
              <div className="space-y-2 border-t border-zinc-800/80 p-3">
                {traversedEdges.size > 0 && traversedEdges.size < edges.length && (
                  <div className="flex items-center justify-end">
                    <div
                      className="inline-flex rounded-md border border-zinc-800 bg-zinc-900/60 p-0.5"
                      role="group"
                      aria-label="Edge filter"
                    >
                      {(["traversed", "all"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={edgeScope === mode}
                          onClick={() => setEdgeScope(mode)}
                          className="rounded px-2 py-0.5 text-[10px] font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100"
                        >
                          {mode === "traversed" ? `Traversed (${traversedEdges.size})` : `All (${edges.length})`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {visibleEdges.map((edge) => {
                    const traversed = traversedEdges.has(edge.id);
                    return (
                      <div
                        key={edge.id}
                        className={`flex min-w-0 items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 font-mono text-[11px] ${
                          traversed
                            ? "border-indigo-500/40 bg-indigo-950/25 text-indigo-200"
                            : "border-zinc-800/80 bg-zinc-950/60 text-zinc-500"
                        }`}
                      >
                        <span className="truncate" title={`${edge.source} → ${edge.target}`}>
                          {edge.source} → {edge.target}
                        </span>
                        {edge.branchKey && (
                          <span className="shrink-0 rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-300">
                            {edge.branchKey}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function EventIcon({ type, runActive }: { type?: string; runActive: boolean }) {
  if (type?.endsWith("failed") || type === "run.failed" || type === "run.cancelled") {
    return <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />;
  }
  if (type?.includes("approval.requested") || type === "run.paused") {
    return <Clock3 className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />;
  }
  if (type?.endsWith("completed") || type === "run.completed") {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />;
  }
  if (type?.endsWith("started") || type === "run.started") {
    // Only spin while the run is actually in progress; a stale "started" after
    // failure/cancel/timeout should not look like live work.
    if (runActive) return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" aria-hidden="true" />;
    return <CircleDot className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />;
  }
  return <Circle className="h-3.5 w-3.5 shrink-0 text-zinc-600" aria-hidden="true" />;
}
