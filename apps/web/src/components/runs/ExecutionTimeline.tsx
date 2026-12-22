"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  Cpu,
  GitBranch,
  List,
  Loader2,
  ShieldAlert,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import type { RunEvent } from "@multi-agent/types";
import { formatDateTime } from "@/lib/formatDateTime";
import { ReadableContent } from "@/components/runs/ReadableContent";
import {
  buildNodeOutcomeLookup,
  decodeEscapedNewlines,
  explainRunError,
  extractLatestAgentBlockerContext,
  formatAnyValueForReading,
  humanizeEventLabel,
  humanizeKey,
  hydrateTruncatedPayload,
  isImportantTimelineEvent,
  summarizeEventPreview,
} from "@/lib/readableAgentText";

type DetailView = "readable" | "raw";
type TimelineScope = "important" | "all";
type TimelineViewMode = "trace" | "log";
type SpanStatus = "completed" | "failed" | "running" | "waiting";

interface TraceLlmItem {
  id: string;
  model: string;
  provider?: string;
  status: SpanStatus;
  durationMs?: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  event: RunEvent;
}

interface TraceToolItem {
  id: string;
  name: string;
  toolCallId?: string;
  status: SpanStatus;
  durationMs?: number;
  inputPreview?: unknown;
  outputPreview?: unknown;
  errorText?: string;
  event: RunEvent;
}

interface TraceThinkingItem {
  id: string;
  summary: string;
  fullText: string;
  event: RunEvent;
}

interface TraceApprovalItem {
  id: string;
  label: string;
  status: SpanStatus;
  detail?: string;
  event: RunEvent;
}

interface TraceSpan {
  id: string;
  nodeId?: string;
  agentId?: string;
  label: string;
  status: SpanStatus;
  startMs: number;
  endMs: number;
  durationMs: number;
  offsetPct: number;
  widthPct: number;
  llmCalls: TraceLlmItem[];
  toolCalls: TraceToolItem[];
  thinkingItems: TraceThinkingItem[];
  approvalItems: TraceApprovalItem[];
  totalTokens: number;
  representativeEvent: RunEvent;
  eventIds: ReadonlySet<string>;
  eventCount: number;
}

function normalizeForCompare(value?: string | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function humanizeSpanLabel(nodeId?: string, agentId?: string): string {
  const raw = nodeId ?? agentId;
  if (!raw) return "Workflow run";
  return raw
    .replace(/^node[-_]/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/\bstage(\d+)\b/gi, "Stage $1")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

function readTokenNumber(record: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
  }
  return 0;
}

function extractUsageTokens(payload: Record<string, unknown>): {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
} {
  const usage = isRecord(payload.usage) ? payload.usage : payload;
  const promptTokens = readTokenNumber(
    usage,
    "input_tokens",
    "inputTokens",
    "prompt_tokens",
    "promptTokens",
  );
  const completionTokens = readTokenNumber(
    usage,
    "output_tokens",
    "outputTokens",
    "completion_tokens",
    "completionTokens",
  );
  const totalTokens =
    readTokenNumber(usage, "total_tokens", "totalTokens") || promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function isStructuredTraceEvent(event: RunEvent): boolean {
  if (event.nodeId) return true;
  return (
    event.type.startsWith("node.") ||
    event.type.startsWith("agent.") ||
    event.type.startsWith("llm.") ||
    event.type.startsWith("tool.") ||
    event.type.startsWith("human_approval.") ||
    event.type.startsWith("subgraph.") ||
    event.type.startsWith("parallel.") ||
    event.type.startsWith("fanout.")
  );
}

const MAX_PREVIEW_JSON_CHARS = 4_000;
const MAX_THINKING_ITEMS_PER_SPAN = 20;
const EVENT_LOG_PAGE_SIZE = 150;

function formatPreviewJson(value: unknown): string {
  if (value === undefined || value === null) return "";
  let text: string;
  if (typeof value === "string") {
    text = decodeEscapedNewlines(value);
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  return text.length > MAX_PREVIEW_JSON_CHARS
    ? `${text.slice(0, MAX_PREVIEW_JSON_CHARS)}\n… (${(text.length - MAX_PREVIEW_JSON_CHARS).toLocaleString()} chars truncated)`
    : text;
}

function LazyToolIoPreview({
  inputPreview,
  outputPreview,
  errorText,
}: {
  inputPreview?: unknown;
  outputPreview?: unknown;
  errorText?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
      >
        <ChevronRight
          className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
        <span>Input / Output</span>
      </button>
      {open && (
        <div className="mt-1.5 space-y-1.5 border-t border-zinc-800/70 pt-1.5">
          {inputPreview !== undefined && (
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Input</p>
              <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950/90 p-2 font-mono text-[11px] text-zinc-300">
                {formatPreviewJson(inputPreview)}
              </pre>
            </div>
          )}
          {outputPreview !== undefined && (
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Output</p>
              <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950/90 p-2 font-mono text-[11px] text-emerald-200/90">
                {formatPreviewJson(outputPreview)}
              </pre>
            </div>
          )}
          {errorText && (
            <div>
              <p className="text-[10px] uppercase tracking-wider text-red-400">Error</p>
              <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-red-950/40 p-2 font-mono text-[11px] text-red-200">
                {errorText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function buildTraceSpans(orderedEvents: RunEvent[]): TraceSpan[] {
  interface MutableSpan {
    id: string;
    key: string;
    nodeId?: string;
    agentId?: string;
    label: string;
    status: SpanStatus;
    startMs: number;
    endMs: number;
    explicitDurationMs?: number;
    events: RunEvent[];
    llmCalls: TraceLlmItem[];
    toolCalls: TraceToolItem[];
    thinkingItems: TraceThinkingItem[];
    approvalItems: TraceApprovalItem[];
  }

  const spans: MutableSpan[] = [];
  const activeByKey = new Map<string, MutableSpan>();
  let spanCounter = 0;

  const getOrCreateSpan = (event: RunEvent, forceNew = false): MutableSpan => {
    const key = event.nodeId ?? (event.agentId ? `agent:${event.agentId}` : "run");
    const existing = activeByKey.get(key);
    const ts = Date.parse(event.timestamp);
    const validTs = Number.isFinite(ts) ? ts : 0;

    if (
      existing &&
      !forceNew &&
      !(event.type === "node.started" && (existing.status === "completed" || existing.status === "failed"))
    ) {
      if (!existing.agentId && event.agentId) existing.agentId = event.agentId;
      if (validTs > 0 && (existing.startMs === 0 || validTs < existing.startMs)) existing.startMs = validTs;
      if (validTs > existing.endMs) existing.endMs = validTs;
      existing.events.push(event);
      return existing;
    }

    const span: MutableSpan = {
      id: `span-${++spanCounter}-${key}`,
      key,
      nodeId: event.nodeId,
      agentId: event.agentId,
      label: humanizeSpanLabel(event.nodeId, event.agentId),
      status: "running",
      startMs: validTs,
      endMs: validTs,
      events: [event],
      llmCalls: [],
      toolCalls: [],
      thinkingItems: [],
      approvalItems: [],
    };
    spans.push(span);
    activeByKey.set(key, span);
    return span;
  };

  for (const event of orderedEvents) {
    if (!isStructuredTraceEvent(event)) continue;
    const span = getOrCreateSpan(event);
    const payload = event.payload ?? {};
    const eventTs = Date.parse(event.timestamp);

    if (
      (event.type === "node.completed" ||
        event.type === "node.failed" ||
        event.type === "agent.completed" ||
        event.type === "agent.failed") &&
      typeof payload.durationMs === "number" &&
      Number.isFinite(payload.durationMs) &&
      payload.durationMs >= 0
    ) {
      span.explicitDurationMs = Math.max(span.explicitDurationMs ?? 0, payload.durationMs);
      if (span.startMs > 0 && span.endMs - span.startMs < payload.durationMs) {
        span.endMs = span.startMs + payload.durationMs;
      }
    }

    if (
      event.type === "node.failed" ||
      event.type === "agent.failed" ||
      event.type === "subgraph.failed" ||
      event.type === "human_approval.rejection_halt"
    ) {
      span.status = "failed";
    } else if (event.type === "human_approval.requested") {
      if (span.status !== "failed") span.status = "waiting";
    } else if (
      event.type === "node.completed" ||
      event.type === "agent.completed" ||
      event.type === "subgraph.exited"
    ) {
      if (span.status !== "failed") span.status = "completed";
    }

    // LLM calls
    if (event.type === "llm.started") {
      const model = typeof payload.model === "string" && payload.model ? payload.model : "LLM call";
      const provider = typeof payload.provider === "string" ? payload.provider : undefined;
      span.llmCalls.push({
        id: event.id,
        model,
        provider,
        status: "running",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        event,
      });
    } else if (event.type === "llm.completed" || event.type === "llm.failed") {
      const model = typeof payload.model === "string" && payload.model ? payload.model : undefined;
      const provider = typeof payload.provider === "string" ? payload.provider : undefined;
      const tokens = extractUsageTokens(payload);
      const durationMs =
        typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)
          ? payload.durationMs
          : undefined;
      let pending: TraceLlmItem | undefined;
      for (let i = span.llmCalls.length - 1; i >= 0; i--) {
        if (span.llmCalls[i]!.status === "running") {
          pending = span.llmCalls[i];
          break;
        }
      }
      if (pending) {
        if (model) pending.model = model;
        if (provider) pending.provider = provider;
        pending.status = event.type === "llm.failed" ? "failed" : "completed";
        pending.durationMs =
          durationMs ??
          (Number.isFinite(eventTs) && Number.isFinite(Date.parse(pending.event.timestamp))
            ? Math.max(0, eventTs - Date.parse(pending.event.timestamp))
            : undefined);
        pending.promptTokens = tokens.promptTokens;
        pending.completionTokens = tokens.completionTokens;
        pending.totalTokens = tokens.totalTokens;
        pending.event = event;
      } else {
        span.llmCalls.push({
          id: event.id,
          model: model ?? "LLM generation",
          provider,
          status: event.type === "llm.failed" ? "failed" : "completed",
          durationMs,
          promptTokens: tokens.promptTokens,
          completionTokens: tokens.completionTokens,
          totalTokens: tokens.totalTokens,
          event,
        });
      }
      if (durationMs && span.startMs > 0 && span.endMs - span.startMs < durationMs) {
        span.endMs = span.startMs + durationMs;
      }
    }

    // Tool calls
    if (event.type === "tool.started") {
      const toolCallId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
      const name =
        (typeof payload.toolName === "string" && payload.toolName.trim()) ||
        (typeof payload.name === "string" && payload.name.trim()) ||
        (typeof payload.tool === "string" && payload.tool.trim()) ||
        event.toolId ||
        (typeof payload.toolId === "string" ? payload.toolId : undefined) ||
        "Tool call";
      span.toolCalls.push({
        id: event.id,
        name,
        toolCallId,
        status: "running",
        inputPreview: payload.arguments ?? payload.input ?? payload.args,
        event,
      });
    } else if (event.type === "tool.completed" || event.type === "tool.failed") {
      const toolCallId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
      const name =
        (typeof payload.toolName === "string" && payload.toolName.trim()) ||
        (typeof payload.name === "string" && payload.name.trim()) ||
        (typeof payload.tool === "string" && payload.tool.trim()) ||
        event.toolId ||
        (typeof payload.toolId === "string" ? payload.toolId : undefined) ||
        "Tool call";
      const durationMs =
        typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)
          ? payload.durationMs
          : undefined;
      let pending: TraceToolItem | undefined;
      for (let i = span.toolCalls.length - 1; i >= 0; i--) {
        const item = span.toolCalls[i]!;
        if (
          item.status === "running" &&
          ((toolCallId && item.toolCallId === toolCallId) ||
            (!toolCallId && (item.name === name || item.event.toolId === event.toolId)))
        ) {
          pending = item;
          break;
        }
      }
      if (pending) {
        pending.status = event.type === "tool.failed" ? "failed" : "completed";
        pending.durationMs =
          durationMs ??
          (Number.isFinite(eventTs) && Number.isFinite(Date.parse(pending.event.timestamp))
            ? Math.max(0, eventTs - Date.parse(pending.event.timestamp))
            : undefined);
        if (event.type === "tool.completed") {
          pending.outputPreview = payload.output ?? payload.result ?? payload.data;
        } else {
          pending.errorText =
            typeof payload.error === "string" ? payload.error : "Tool execution failed";
        }
        pending.event = event;
      } else {
        span.toolCalls.push({
          id: event.id,
          name,
          toolCallId,
          status: event.type === "tool.failed" ? "failed" : "completed",
          durationMs,
          inputPreview: payload.arguments ?? payload.input ?? payload.args,
          outputPreview:
            event.type === "tool.completed" ? (payload.output ?? payload.result ?? payload.data) : undefined,
          errorText:
            event.type === "tool.failed"
              ? typeof payload.error === "string"
                ? payload.error
                : "Tool execution failed"
              : undefined,
          event,
        });
      }
    }

    // Thinking summaries
    const thoughtText =
      typeof payload.thoughts === "string"
        ? payload.thoughts.trim()
        : payload.channel === "thinking" && typeof payload.message === "string"
          ? payload.message.trim()
          : payload.channel === "thinking" && typeof payload.text === "string"
            ? payload.text.trim()
            : "";
    if (thoughtText) {
      const compact = thoughtText.replace(/\s+/g, " ");
      const isStreamChunk = payload.channel === "thinking" && payload.final !== true;
      const lastThought = span.thinkingItems[span.thinkingItems.length - 1];
      // Coalesce consecutive streaming thinking chunks into one bounded summary so
      // long CLI/ReAct reasoning streams never spawn thousands of DOM nodes.
      if (isStreamChunk && lastThought && lastThought.event.payload?.channel === "thinking" && lastThought.event.payload?.final !== true) {
        const merged = `${lastThought.fullText} ${compact}`.trim();
        const boundedFull = merged.length > 600 ? `…${merged.slice(-600)}` : merged;
        lastThought.fullText = boundedFull;
        lastThought.summary = boundedFull.length > 140 ? `${boundedFull.slice(0, 140)}…` : boundedFull;
        lastThought.event = event;
      } else if (span.thinkingItems.length < MAX_THINKING_ITEMS_PER_SPAN) {
        span.thinkingItems.push({
          id: event.id,
          summary: compact.length > 140 ? `${compact.slice(0, 140)}…` : compact,
          fullText: thoughtText.length > 600 ? `${thoughtText.slice(0, 600)}…` : thoughtText,
          event,
        });
      }
    }

    // Human approvals
    if (event.type.startsWith("human_approval.")) {
      const detail =
        typeof payload.message === "string"
          ? payload.message
          : typeof payload.decision === "string"
            ? `Decision: ${payload.decision}`
            : typeof payload.response === "string"
              ? payload.response
              : undefined;
      span.approvalItems.push({
        id: event.id,
        label: humanizeEventLabel(event.type),
        status:
          event.type === "human_approval.rejected" || event.type === "human_approval.rejection_halt"
            ? "failed"
            : event.type === "human_approval.requested"
              ? "waiting"
              : "completed",
        detail,
        event,
      });
    }
  }

  if (spans.length === 0) return [];

  const validStarts = spans.map((s) => s.startMs).filter((v) => v > 0);
  const validEnds = spans.map((s) => s.endMs).filter((v) => v > 0);
  const traceStartMs = validStarts.length ? Math.min(...validStarts) : 0;
  const traceEndMs = validEnds.length ? Math.max(...validEnds) : traceStartMs;
  const totalSpanMs = Math.max(1, traceEndMs - traceStartMs);

  return spans.map((span) => {
    const computedDuration =
      span.explicitDurationMs ??
      (span.endMs >= span.startMs ? span.endMs - span.startMs : 0);
    const llmDurationSum = span.llmCalls.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);
    const toolDurationSum = span.toolCalls.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);
    const durationMs = computedDuration > 0 ? computedDuration : Math.max(llmDurationSum, toolDurationSum);
    const offsetPct =
      traceStartMs > 0 && span.startMs >= traceStartMs
        ? Math.min(96, Math.max(0, ((span.startMs - traceStartMs) / totalSpanMs) * 100))
        : 0;
    const rawWidth =
      traceEndMs > traceStartMs
        ? (Math.max(1, durationMs) / totalSpanMs) * 100
        : 100 / Math.max(1, spans.length);
    const widthPct = Math.min(100 - offsetPct, Math.max(4, rawWidth));
    const totalTokens = span.llmCalls.reduce((sum, call) => sum + call.totalTokens, 0);
    const representativeEvent =
      [...span.events]
        .reverse()
        .find(
          (e) =>
            e.type === "agent.failed" ||
            e.type === "node.failed" ||
            e.type === "agent.completed" ||
            e.type === "node.completed",
        ) ?? span.events[span.events.length - 1];

    return {
      id: span.id,
      nodeId: span.nodeId,
      agentId: span.agentId,
      label: span.label,
      status: span.status,
      startMs: span.startMs,
      endMs: span.endMs,
      durationMs,
      offsetPct,
      widthPct,
      llmCalls: span.llmCalls,
      toolCalls: span.toolCalls,
      thinkingItems: span.thinkingItems,
      approvalItems: span.approvalItems,
      totalTokens,
      representativeEvent,
      eventIds: new Set(span.events.map((event) => event.id)),
      eventCount: span.events.length,
    };
  });
}

function SpanStatusIcon({ status }: { status: SpanStatus }) {
  if (status === "failed") {
    return <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />;
  }
  if (status === "waiting") {
    return <Clock3 className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />;
  }
  if (status === "completed") {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />;
  }
  return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" aria-hidden="true" />;
}

function spanStatusBadgeClass(status: SpanStatus): string {
  switch (status) {
    case "completed":
      return "border-emerald-500/30 bg-emerald-950/30 text-emerald-300";
    case "failed":
      return "border-red-500/30 bg-red-950/30 text-red-300";
    case "waiting":
      return "border-amber-500/30 bg-amber-950/30 text-amber-300";
    default:
      return "border-indigo-500/30 bg-indigo-950/30 text-indigo-300";
  }
}

function waterfallBarClass(status: SpanStatus): string {
  switch (status) {
    case "completed":
      return "bg-emerald-500/75";
    case "failed":
      return "bg-red-500/80";
    case "waiting":
      return "bg-amber-500/75";
    default:
      return "bg-indigo-500/80";
  }
}

/** One normalized timeline for run and agent inspection. Payloads are sanitized by the server. */
export function ExecutionTimeline({
  events,
  emptyMessage = "No execution events yet.",
  nodeFilter,
  onClearNodeFilter,
  activeEventId,
  onJumpToEvent,
}: {
  events: RunEvent[];
  emptyMessage?: string;
  nodeFilter?: string | null;
  onClearNodeFilter?: () => void;
  activeEventId?: string | null;
  onJumpToEvent?: (event: RunEvent) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailView, setDetailView] = useState<DetailView>("readable");
  const [scope, setScope] = useState<TimelineScope>("important");
  const [userViewMode, setUserViewMode] = useState<TimelineViewMode | null>(null);
  const [collapsedSpans, setCollapsedSpans] = useState<Record<string, boolean>>({});
  const [logPageLimit, setLogPageLimit] = useState(EVENT_LOG_PAGE_SIZE);
  const listRef = useRef<HTMLOListElement>(null);
  const followTail = useRef(true);

  const ordered = useMemo(() => {
    // Avoid cloning/sorting if already monotonically ordered (common case from useRunStore)
    let isSorted = true;
    for (let i = 1; i < events.length; i++) {
      if (events[i]!.sequence < events[i - 1]!.sequence) {
        isSorted = false;
        break;
      }
    }
    return isSorted ? events : [...events].sort((a, b) => a.sequence - b.sequence);
  }, [events]);

  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < ordered.length; i++) {
      map.set(ordered[i]!.id, i);
    }
    return map;
  }, [ordered]);

  const scopedOrdered = useMemo(
    () => (nodeFilter ? ordered.filter((event) => event.nodeId === nodeFilter) : ordered),
    [ordered, nodeFilter],
  );

  const traceSpans = useMemo(() => buildTraceSpans(scopedOrdered), [scopedOrdered]);
  const hasStructuredTrace = traceSpans.length > 0;
  const viewMode: TimelineViewMode = userViewMode ?? (hasStructuredTrace ? "trace" : "log");

  const visible = useMemo(() => {
    if (scope === "all") return scopedOrdered;
    const important = scopedOrdered.filter(isImportantTimelineEvent);
    return important.length > 0 ? important : scopedOrdered;
  }, [scopedOrdered, scope]);

  const displayedLogEvents = useMemo(
    () => (visible.length > logPageLimit ? visible.slice(-logPageLimit) : visible),
    [visible, logPageLimit],
  );
  const hiddenLogCount = Math.max(0, visible.length - displayedLogEvents.length);

  const effectiveSelectedId =
    (activeEventId && indexById.has(activeEventId) ? activeEventId : null) ??
    (selectedId && indexById.has(selectedId)
      ? selectedId
      : visible.at(-1)?.id ?? scopedOrdered.at(-1)?.id ?? null);
  const selected = effectiveSelectedId ? ordered[indexById.get(effectiveSelectedId) ?? -1] : undefined;
  const nodeOutcomeLookup = useMemo(() => buildNodeOutcomeLookup(ordered), [ordered]);
  const normalized = useMemo(
    () => (selected ? normalizePayload(hydrateTruncatedPayload(selected.payload, nodeOutcomeLookup)) : null),
    [selected, nodeOutcomeLookup],
  );
  const isFailureEvent = Boolean(
    selected && (selected.type.endsWith("failed") || selected.type === "run.cancelled"),
  );
  const explainedError = useMemo(() => {
    if (!selected || !isFailureEvent) return null;
    const rawError = typeof selected.payload.error === "string" ? selected.payload.error : undefined;
    const code = typeof selected.payload.code === "string" ? selected.payload.code : undefined;
    return explainRunError(rawError, code);
  }, [selected, isFailureEvent]);
  const blockerContext = useMemo(() => {
    if (!selected || !isFailureEvent) return null;
    if (selected.type === "agent.failed") return null;
    return extractLatestAgentBlockerContext(ordered, selected.sequence - 1);
  }, [selected, isFailureEvent, ordered]);

  useEffect(() => {
    const list = listRef.current;
    if (list && followTail.current) list.scrollTop = list.scrollHeight;
  }, [visible.length, viewMode]);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    followTail.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
  };

  const showBlockerContext = useMemo(() => {
    if (!blockerContext) return null;
    const explainedNorm = normalizeForCompare(explainedError?.explanation);
    const distinctBlockers = blockerContext.blockers.filter(
      (item) => normalizeForCompare(item) && normalizeForCompare(item) !== explainedNorm,
    );
    const mdNorm = normalizeForCompare(blockerContext.formattedMarkdown);
    const blockersJoinedNorm = normalizeForCompare(distinctBlockers.join(" "));
    const showMarkdown =
      Boolean(mdNorm) &&
      mdNorm !== explainedNorm &&
      mdNorm !== blockersJoinedNorm &&
      !distinctBlockers.some((b) => normalizeForCompare(b) === mdNorm);
    if (distinctBlockers.length === 0 && !showMarkdown) return null;
    return {
      ...blockerContext,
      blockers: distinctBlockers,
      showMarkdown,
    };
  }, [blockerContext, explainedError]);

  const toggleSpan = (spanId: string, currentlyCollapsed: boolean) => {
    setCollapsedSpans((prev) => ({ ...prev, [spanId]: !currentlyCollapsed }));
  };

  return (
    <div className="min-w-0 space-y-3" aria-label="Execution timeline">
      {!events.length && <p className="text-sm text-zinc-400">{emptyMessage}</p>}
      {events.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400">
              {viewMode === "trace"
                ? `${traceSpans.length} span${traceSpans.length === 1 ? "" : "s"} · ${scopedOrdered.length} events`
                : `Showing ${visible.length} of ${ordered.length} events`}
            </span>
            {nodeFilter && (
              <button
                type="button"
                onClick={() => onClearNodeFilter?.()}
                className="inline-flex items-center gap-1 rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 font-mono text-[11px] text-indigo-300 transition-colors hover:bg-indigo-500/20"
                title="Clear step filter"
              >
                <span className="max-w-44 truncate">{nodeFilter}</span>
                <X className="h-3 w-3 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950/60 p-0.5"
              role="group"
              aria-label="Timeline view mode"
            >
              <button
                type="button"
                aria-pressed={viewMode === "trace"}
                onClick={() => setUserViewMode("trace")}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-indigo-600 aria-pressed:text-white cursor-pointer"
              >
                <GitBranch className="h-3 w-3" aria-hidden="true" />
                Trace Tree
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "log"}
                onClick={() => setUserViewMode("log")}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-indigo-600 aria-pressed:text-white cursor-pointer"
              >
                <List className="h-3 w-3" aria-hidden="true" />
                Event Log
              </button>
            </div>
            {viewMode === "log" && (
              <div
                className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950/60 p-0.5"
                role="group"
                aria-label="Timeline filter"
              >
                {(["important", "all"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={scope === mode}
                    onClick={() => setScope(mode)}
                    className="rounded-md px-2.5 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-indigo-600 aria-pressed:text-white cursor-pointer"
                  >
                    {mode === "important" ? "Key steps" : "All events"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {events.length > 0 && scopedOrdered.length === 0 && nodeFilter && (
        <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-center text-xs text-zinc-400">
          No events recorded for <span className="font-mono text-zinc-200">{nodeFilter}</span>.
        </div>
      )}

      {/* Trace Tree View */}
      {events.length > 0 && viewMode === "trace" && (
        <div
          className="max-h-96 space-y-2.5 overflow-y-auto pr-1"
          aria-label="Execution trace tree"
          data-testid="trace-tree-view"
        >
          {traceSpans.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 p-4 text-center text-xs text-zinc-400">
              No structured node or tool spans recorded yet. Switch to{" "}
              <button
                type="button"
                onClick={() => setUserViewMode("log")}
                className="font-medium text-indigo-300 hover:underline cursor-pointer"
              >
                Event Log
              </button>{" "}
              to inspect raw events.
            </div>
          ) : (
            traceSpans.map((span, spanIndex) => {
              const defaultCollapsed =
                traceSpans.length > 3 &&
                spanIndex < traceSpans.length - 1 &&
                span.status === "completed";
              const isCollapsed =
                collapsedSpans[span.id] !== undefined ? collapsedSpans[span.id]! : defaultCollapsed;
              const hasChildren =
                span.llmCalls.length > 0 ||
                span.toolCalls.length > 0 ||
                span.thinkingItems.length > 0 ||
                span.approvalItems.length > 0;
              const isSpanSelected = span.eventIds.has(effectiveSelectedId ?? "") || span.representativeEvent.id === effectiveSelectedId;
              const isSpanActive = Boolean(activeEventId && span.eventIds.has(activeEventId));

              return (
                <div
                  key={span.id}
                  data-testid={`trace-span-${span.nodeId ?? span.id}`}
                  aria-current={isSpanActive ? "step" : undefined}
                  className={`rounded-xl border transition-colors ${
                    isSpanSelected || isSpanActive
                      ? "border-indigo-500/60 bg-indigo-950/20"
                      : "border-zinc-800 bg-zinc-950/70"
                  }`}
                >
                  <div className="p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {hasChildren ? (
                          <button
                            type="button"
                            aria-expanded={!isCollapsed}
                            aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${span.label}`}
                            onClick={() => toggleSpan(span.id, isCollapsed)}
                            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        ) : (
                          <span className="inline-block w-5 shrink-0" aria-hidden="true" />
                        )}
                        <SpanStatusIcon status={span.status} />
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(span.representativeEvent.id);
                            onJumpToEvent?.(span.representativeEvent);
                          }}
                          className="min-w-0 truncate text-left text-xs font-semibold text-zinc-100 hover:text-indigo-200 cursor-pointer"
                        >
                          {span.label}
                        </button>
                        {span.nodeId && (
                          <span className="hidden sm:inline rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                            {span.nodeId}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {span.totalTokens > 0 && (
                          <span className="rounded-full border border-indigo-500/30 bg-indigo-950/40 px-2 py-0.5 font-mono text-[10px] text-indigo-200">
                            {span.totalTokens.toLocaleString()} tok
                          </span>
                        )}
                        {span.toolCalls.length > 0 && (
                          <span className="rounded-full border border-amber-500/30 bg-amber-950/30 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                            {span.toolCalls.length} tool{span.toolCalls.length === 1 ? "" : "s"}
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-zinc-300">
                          {formatDurationMs(span.durationMs)}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${spanStatusBadgeClass(span.status)}`}
                        >
                          {span.status}
                        </span>
                      </div>
                    </div>

                    {/* Proportional Waterfall Latency Bar */}
                    <div
                      className="relative h-1.5 w-full overflow-hidden rounded-full bg-zinc-900"
                      aria-label={`Latency bar for ${span.label}: ${formatDurationMs(span.durationMs)}`}
                    >
                      <div
                        className={`absolute top-0 h-full rounded-full ${waterfallBarClass(span.status)}`}
                        style={{
                          left: `${span.offsetPct}%`,
                          width: `${span.widthPct}%`,
                        }}
                      />
                    </div>
                  </div>

                  {/* Nested Children: LLM Generations, Tool/MCP Calls, Thinking, Approvals */}
                  {hasChildren && !isCollapsed && (
                    <div className="space-y-1.5 border-t border-zinc-800/80 bg-zinc-950/40 px-3 py-2.5 pl-6">
                      {span.llmCalls.map((llm) => (
                        <button
                          key={llm.id}
                          type="button"
                          onClick={() => {
                            setSelectedId(llm.event.id);
                            onJumpToEvent?.(llm.event);
                          }}
                          aria-pressed={effectiveSelectedId === llm.event.id}
                          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5 text-left text-xs transition-colors hover:border-indigo-500/40 aria-pressed:border-indigo-500/70 aria-pressed:bg-indigo-950/30 cursor-pointer"
                        >
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <Cpu className="h-3.5 w-3.5 shrink-0 text-indigo-400" aria-hidden="true" />
                            <span className="truncate font-medium text-zinc-200">
                              LLM · {llm.provider ? `${llm.provider}/` : ""}{llm.model}
                            </span>
                          </span>
                          <span className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400">
                            {llm.totalTokens > 0 && (
                              <span className="text-indigo-200">
                                {llm.totalTokens.toLocaleString()} tokens
                                {llm.promptTokens > 0 || llm.completionTokens > 0
                                  ? ` (${llm.promptTokens}→${llm.completionTokens})`
                                  : ""}
                              </span>
                            )}
                            {llm.durationMs !== undefined && (
                              <span>{formatDurationMs(llm.durationMs)}</span>
                            )}
                          </span>
                        </button>
                      ))}

                      {span.toolCalls.map((tool) => {
                        const hasIo =
                          tool.inputPreview !== undefined ||
                          tool.outputPreview !== undefined ||
                          Boolean(tool.errorText);
                        return (
                          <div
                            key={tool.id}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                              effectiveSelectedId === tool.event.id
                                ? "border-indigo-500/70 bg-indigo-950/25"
                                : "border-zinc-800/80 bg-zinc-900/40"
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedId(tool.event.id);
                                  onJumpToEvent?.(tool.event);
                                }}
                                className="inline-flex min-w-0 items-center gap-1.5 text-left hover:text-amber-200 cursor-pointer"
                              >
                                <Wrench className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                                <span className="truncate font-mono font-medium text-zinc-100">
                                  {tool.name}
                                </span>
                              </button>
                              <div className="flex items-center gap-1.5">
                                {tool.durationMs !== undefined && (
                                  <span className="font-mono text-[11px] text-zinc-400">
                                    {formatDurationMs(tool.durationMs)}
                                  </span>
                                )}
                                <span
                                  className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium capitalize ${spanStatusBadgeClass(tool.status)}`}
                                >
                                  {tool.status}
                                </span>
                              </div>
                            </div>

                            {hasIo && (
                              <LazyToolIoPreview
                                inputPreview={tool.inputPreview}
                                outputPreview={tool.outputPreview}
                                errorText={tool.errorText}
                              />
                            )}
                          </div>
                        );
                      })}

                      {span.thinkingItems.map((thought) => (
                        <button
                          key={thought.id}
                          type="button"
                          onClick={() => {
                            setSelectedId(thought.event.id);
                            onJumpToEvent?.(thought.event);
                          }}
                          className="flex w-full items-start gap-1.5 rounded-lg border border-purple-500/20 bg-purple-950/15 px-2.5 py-1.5 text-left text-xs text-purple-200/90 transition-colors hover:border-purple-500/40 cursor-pointer"
                        >
                          <Brain className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-400" aria-hidden="true" />
                          <span className="line-clamp-2 break-words">{thought.summary}</span>
                        </button>
                      ))}

                      {span.approvalItems.map((approval) => (
                        <button
                          key={approval.id}
                          type="button"
                          onClick={() => {
                            setSelectedId(approval.event.id);
                            onJumpToEvent?.(approval.event);
                          }}
                          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-950/15 px-2.5 py-1.5 text-left text-xs transition-colors hover:border-amber-500/50 cursor-pointer"
                        >
                          <span className="inline-flex min-w-0 items-center gap-1.5 text-amber-200">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                            <span className="truncate font-medium">{approval.label}</span>
                            {approval.detail && (
                              <span className="truncate text-zinc-400">· {approval.detail}</span>
                            )}
                          </span>
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium capitalize ${spanStatusBadgeClass(approval.status)}`}
                          >
                            {approval.status}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Event Log View */}
      {events.length > 0 && viewMode === "log" && (
        <ol
          ref={listRef}
          onScroll={onScroll}
          className="max-h-80 space-y-2 overflow-y-auto overflow-x-hidden pr-1"
          data-testid="event-log-view"
        >
          {hiddenLogCount > 0 && (
            <li className="text-center">
              <button
                type="button"
                onClick={() => setLogPageLimit((prev) => prev + EVENT_LOG_PAGE_SIZE)}
                className="rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-1 text-[11px] font-medium text-indigo-300 transition-colors hover:border-indigo-500/40 hover:bg-zinc-800 cursor-pointer"
              >
                Show older events ({hiddenLogCount.toLocaleString()} hidden)
              </button>
            </li>
          )}
          {displayedLogEvents.map((event) => {
            const preview = summarizeEventPreview(event);
            const fullIndex = indexById.get(event.id) ?? -1;
            const dur = durationFor(event, ordered, fullIndex);
            return (
              <li key={event.id} className="min-w-0">
                <button
                  type="button"
                  aria-pressed={event.id === effectiveSelectedId}
                  aria-current={activeEventId === event.id ? "step" : undefined}
                  onClick={() => {
                    setSelectedId(event.id);
                    onJumpToEvent?.(event);
                  }}
                  className="w-full min-w-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-left text-xs transition-colors hover:border-indigo-500/50 focus-visible:outline-2 focus-visible:outline-indigo-400 aria-pressed:border-indigo-500/70 aria-pressed:bg-indigo-950/25 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate font-medium ${
                        event.type.endsWith("failed") || event.type === "run.cancelled"
                          ? "text-red-300"
                          : event.type.endsWith("completed")
                            ? "text-emerald-300"
                            : event.type.includes("requested") || event.type === "run.paused"
                              ? "text-amber-300"
                              : "text-zinc-100"
                      }`}
                    >
                      {humanizeEventLabel(event.type)}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                      #{event.sequence}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400">
                    <time dateTime={event.timestamp}>{formatDateTime(event.timestamp)}</time>
                    <span aria-hidden="true">·</span>
                    <span>
                      {eventStatus(event.type)}
                      {dur ? ` · ${dur}` : ""}
                    </span>
                  </div>
                  {event.nodeId && (
                    <span
                      className="mt-1 block truncate font-mono text-[11px] text-zinc-400"
                      title={`${event.nodeId}${event.agentId ? ` · ${event.agentId}` : ""}`}
                    >
                      Step: {event.nodeId}
                      {event.agentId ? ` · Agent: ${event.agentId}` : ""}
                      {event.toolId ? ` · Tool: ${event.toolId}` : ""}
                    </span>
                  )}
                  {preview && (
                    <span dir="auto" className="mt-1.5 block truncate text-zinc-200">
                      {preview}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {/* Selected Event Inspector */}
      {selected && (
        <section
          className="min-w-0 rounded-xl border border-zinc-800 bg-zinc-950/50 p-3.5"
          aria-label="Event detail"
        >
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-zinc-100">
                {humanizeEventLabel(selected.type)}
              </h3>
              <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                {selected.type}
              </span>
              <span className="font-mono text-[10px] text-zinc-500">#{selected.sequence}</span>
            </div>
            <div
              className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950/60 p-0.5"
              role="group"
              aria-label="Payload view"
            >
              {(["readable", "raw"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={detailView === mode}
                  onClick={() => setDetailView(mode)}
                  className="rounded-md px-2 py-0.5 text-[11px] font-medium capitalize text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100 cursor-pointer"
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs text-zinc-300">
            {Object.entries({
              Timestamp: formatDateTime(selected.timestamp),
              Run: selected.runId,
              Step: selected.nodeId,
              Agent: selected.agentId,
              Tool: selected.toolId,
              Duration:
                typeof selected.payload.durationMs === "number" &&
                Number.isFinite(selected.payload.durationMs)
                  ? formatDurationMs(selected.payload.durationMs)
                  : undefined,
            }).map(
              ([label, value]) =>
                value !== undefined && (
                  <div key={label} className="contents">
                    <dt className="text-zinc-500">{label}</dt>
                    <dd
                      className={
                        label === "Run" || label === "Step" || label === "Agent" || label === "Tool"
                          ? "font-mono text-[11px] break-all"
                          : "break-words"
                      }
                    >
                      {String(value)}
                    </dd>
                  </div>
                ),
            )}
          </dl>
          {detailView === "readable" && normalized ? (
            <div className="mt-3 space-y-3">
              {explainedError && (
                <div className="space-y-2 rounded-lg border border-red-800/50 bg-red-950/20 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-semibold text-red-200">{explainedError.title}</p>
                    {explainedError.code && (
                      <span className="rounded border border-red-800/70 bg-red-950/60 px-1.5 py-0.5 font-mono text-[10px] text-red-200">
                        {explainedError.code}
                      </span>
                    )}
                  </div>
                  <pre
                    dir="auto"
                    className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md bg-zinc-950/60 p-2.5 font-mono text-xs leading-relaxed text-red-100"
                  >
                    {explainedError.explanation}
                  </pre>
                  {explainedError.hint && (
                    <p dir="auto" className="text-xs text-amber-200/90">
                      {explainedError.hint}
                    </p>
                  )}
                </div>
              )}
              {showBlockerContext && (
                <div className="space-y-2 rounded-lg border border-amber-800/50 bg-zinc-950/80 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                    Reason reported by {showBlockerContext.nodeId ?? "previous agent"} (#
                    {showBlockerContext.sequence})
                  </p>
                  {showBlockerContext.blockers.length > 0 && (
                    <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-100">
                      {showBlockerContext.blockers.map((item, idx) => (
                        <li key={idx} dir="auto" className="break-words">
                          {item}
                        </li>
                      ))}
                    </ul>
                  )}
                  {showBlockerContext.showMarkdown && (
                    <ReadableContent text={showBlockerContext.formattedMarkdown} />
                  )}
                </div>
              )}
              {normalized.sections
                .filter((section) => !(explainedError && section.label.toLowerCase() === "error"))
                .map((section) => (
                  <div key={section.label}>
                    <p className="mb-1 text-[11px] uppercase tracking-wider text-zinc-500">
                      {section.label}
                    </p>
                    <ReadableContent text={section.text} />
                  </div>
                ))}
              {normalized.meta && Object.keys(normalized.meta).length > 0 && (
                <div>
                  <p className="mb-1 text-[11px] uppercase tracking-wider text-zinc-500">Details</p>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-md border border-zinc-800/80 bg-zinc-950/80 p-3 text-xs">
                    {Object.entries(normalized.meta).map(([key, value]) => (
                      <div key={key} className="contents">
                        <dt className="font-medium text-zinc-400">{humanizeKey(key)}</dt>
                        <dd dir="auto" className="break-words text-zinc-200">
                          {formatMetaCell(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {!explainedError && normalized.sections.length === 0 && !normalized.meta && (
                <p className="text-xs text-zinc-500">No payload fields.</p>
              )}
            </div>
          ) : (
            <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-zinc-800/80 bg-zinc-950/80 p-3 font-mono text-xs text-zinc-300">
              {JSON.stringify(selected.payload, null, 2)}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}

function eventStatus(type: string): string {
  if (type.endsWith("failed") || type === "run.cancelled") return "Failed / cancelled";
  if (type.endsWith("completed")) return "Completed";
  if (type.endsWith("started")) return "Running";
  if (type.includes("requested") || type === "run.paused") return "Waiting";
  return "Recorded";
}

function formatDurationMs(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.round(milliseconds)}ms`;
  const totalSeconds = milliseconds / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const rounded = Math.round(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

function durationFor(event: RunEvent, events: RunEvent[], index: number): string | undefined {
  const raw = event.payload.durationMs;
  const milliseconds =
    typeof raw === "number" && Number.isFinite(raw)
      ? raw
      : (() => {
          if (
            index < 0 ||
            (!event.type.endsWith("completed") && !event.type.endsWith("failed"))
          )
            return undefined;
          const start = [...events.slice(0, index)]
            .reverse()
            .find(
              (candidate) =>
                candidate.type === event.type.replace(/completed$|failed$/, "started") &&
                candidate.nodeId === event.nodeId &&
                candidate.agentId === event.agentId,
            );
          if (!start) return undefined;
          const value = Date.parse(event.timestamp) - Date.parse(start.timestamp);
          return Number.isFinite(value) && value >= 0 ? value : undefined;
        })();
  return milliseconds === undefined ? undefined : formatDurationMs(milliseconds);
}

const TEXT_KEYS = [
  "content",
  "output",
  "error",
  "message",
  "text",
  "log",
  "stdout",
  "stderr",
  "summary",
  "thoughts",
  "outcome",
  "result",
  "data",
  "nodeOutcomes",
  "handoffs",
] as const;
const META_SKIP = new Set(["durationMs", ...TEXT_KEYS]);

type NormalizedPayload = {
  sections: Array<{ label: string; text: string }>;
  meta: Record<string, unknown> | null;
};

/** Pull nested log/output strings AND structured agent objects out of JSON so they render as readable prose. */
function normalizePayload(payload: Record<string, unknown>): NormalizedPayload {
  const sections: Array<{ label: string; text: string }> = [];
  const used = new Set<string>();

  for (const key of TEXT_KEYS) {
    if (!(key in payload)) continue;
    const label = key === "thoughts" ? "Thinking" : humanizeKey(key);
    const extracted = extractReadableSection(payload[key], label);
    if (!extracted) continue;
    sections.push(extracted);
    used.add(key);
  }

  const meta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (META_SKIP.has(key) && used.has(key)) continue;
    if (key === "durationMs") continue;
    if (used.has(key) && isRecord(value)) {
      const rest = { ...value };
      for (const textKey of TEXT_KEYS) delete rest[textKey];
      if (Object.keys(rest).length) meta[key] = rest;
      continue;
    }
    if (used.has(key)) continue;
    meta[key] = value;
  }

  if (sections.length === 0 && Object.keys(meta).length === 0) {
    const fallback = formatAnyValueForReading(payload);
    if (fallback) sections.push({ label: "Payload", text: fallback });
  }

  return { sections, meta: Object.keys(meta).length ? meta : null };
}

function extractReadableSection(
  value: unknown,
  label: string,
): { label: string; text: string } | null {
  if (typeof value === "string") {
    const text = decodeEscapedNewlines(value).trim();
    return text ? { label, text } : null;
  }
  if (isRecord(value)) {
    const formatted = formatAnyValueForReading(value).trim();
    return formatted ? { label, text: formatted } : null;
  }
  if (Array.isArray(value) && value.length > 0) {
    const formatted = formatAnyValueForReading(value).trim();
    return formatted ? { label, text: formatted } : null;
  }
  return null;
}

function formatMetaCell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return decodeEscapedNewlines(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    if (
      value.every(
        (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean",
      )
    ) {
      return value.join(", ");
    }
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
