"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { RunCheckpointEntry, RunEvent, WorkflowNode } from "@multi-agent/types";
import { X } from "lucide-react";
import { useRunStore } from "@/store/useRunStore";
import { buildNodeExecutionView, projectRunCanvas, selectNodeEvents } from "@/lib/runCanvasProjection";
import { formatAnyValueForReading } from "@/lib/readableAgentText";
import { ReadableContent } from "@/components/runs/ReadableContent";
import { ThinkingTranscript } from "@/components/workflow/live/ThinkingTranscript";

function showThinking(nodeType: string | undefined, events: { type: string; payload: Record<string, unknown> }[]): boolean {
  if (nodeType === "agent") return true;
  return events.some((event) => event.type === "agent.started" || event.payload.channel === "thinking" || typeof event.payload.thoughts === "string" || typeof event.payload.reasoning === "string");
}

function Evidence({ value }: { value: unknown }) {
  if (value === undefined) return <p className="text-xs text-zinc-400">Not available in recorded events.</p>;
  const text = typeof value === "string" ? value : formatAnyValueForReading(value) || JSON.stringify(value, null, 2);
  return <ReadableContent text={text} />;
}

function formatProvenanceBadge(provenance: string, provider: string): string {
  const providerName: Record<string, string> = {
    codex: "Codex",
    "claude-code": "Claude Code",
    agy: "Antigravity",
    cursor: "Cursor",
    grok: "Grok",
  };
  switch (provenance) {
    case "injected_by_studio":
      return "Injected by Studio";
    case "available_on_demand":
      return "On-demand via read_skill";
    case "auto_discovered_by_cli":
      return `Auto-loaded by ${providerName[provider] ?? provider}`;
    case "not_loaded_by_backend":
      return "Not loaded by backend";
    case "disabled":
      return "Disabled";
    default:
      return provenance;
  }
}

export function NodeExecutionInspector({
  nodeId,
  node,
  onClose,
  eventsOverride,
  isHistorical = Boolean(eventsOverride),
  onJumpToSequence,
  checkpoints,
  forkEligible,
  onOpenFork,
  onRestartFromStart,
  onTestThisStep,
}: {
  nodeId: string;
  node?: WorkflowNode;
  onClose: () => void;
  eventsOverride?: readonly RunEvent[];
  isHistorical?: boolean;
  onJumpToSequence?: (sequence: number) => void;
  checkpoints?: readonly RunCheckpointEntry[];
  forkEligible?: boolean;
  onOpenFork?: (nodeId: string, attempt: number, checkpoint?: RunCheckpointEntry) => void;
  onRestartFromStart?: () => void;
  onTestThisStep?: (nodeId: string) => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const storeEvents = useRunStore(useShallow((state) => selectNodeEvents(state.events, nodeId)));
  const storeTopologyEvents = useRunStore(useShallow((state) => state.events.filter((event) =>
    event.nodeId === nodeId
    || event.type === "node.loop_iteration"
    || event.type === "node.loop_limit_reached"
    || event.type.startsWith("subgraph."),
  )));
  const sourceEvents = eventsOverride ?? storeEvents;
  const topologyEvents = eventsOverride ?? storeTopologyEvents;
  const events = useMemo(() => selectNodeEvents(sourceEvents, nodeId), [sourceEvents, nodeId]);
  const run = useRunStore((state) => state.run);
  const approvals = useRunStore(useShallow((state) => state.approvals.filter((approval) => approval.nodeId === nodeId)));
  const view = useMemo(
    () => buildNodeExecutionView(nodeId, { events: sourceEvents, run, approvals, isHistorical }, node),
    [nodeId, sourceEvents, run, approvals, node, isHistorical],
  );
  const [selectedAttempt, setSelectedAttempt] = useState<number | undefined>(view.activeAttemptNumber);
  useEffect(() => {
    setSelectedAttempt(view.activeAttemptNumber);
  }, [view.activeAttemptNumber, nodeId]);
  const attempt = view.attempts.find((item) => item.attempt === selectedAttempt) ?? view.attempts.at(-1);
  const display = attempt ?? view;
  const topologyHints = useMemo(
    () => projectRunCanvas({ events: topologyEvents, run, approvals, isHistorical }).topologyHints,
    [topologyEvents, run, approvals, isHistorical],
  );
  const iteration = topologyHints?.iterationByNodeId?.[nodeId];
  const subgraphFrame = topologyHints?.subgraphFrames?.find((frame) => frame.parentNodeId === nodeId);
  const matchingCheckpoint = checkpoints?.find((entry) => entry.nodeId === nodeId && (!attempt || entry.attempt === attempt.attempt))
    ?? checkpoints?.find((entry) => entry.nodeId === nodeId);
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  const thinkingEvents = attempt?.events ?? events;
  const thinkingAttempts = attempt
    ? (attempt.thinkingAttempt ? [attempt.thinkingAttempt] : [])
    : view.thinkingAttempts;
  return (
    <aside aria-label="Node execution inspector" aria-labelledby={titleId} className="absolute inset-y-0 right-0 z-20 flex w-full max-w-md flex-col border-l border-zinc-700 bg-zinc-950 shadow-2xl">
      <header className="flex items-center justify-between gap-3 border-b border-zinc-800 p-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-sm font-semibold text-zinc-100">Node execution inspector</h2>
          <p className="truncate text-xs text-zinc-400" title={nodeId}>{nodeId} · {("status" in display ? display.status : view.liveStatus) ?? view.liveStatus}</p>
        </div>
        <button ref={closeRef} type="button" aria-label="Close inspector" onClick={onClose} className="rounded p-2 text-zinc-300 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-indigo-400"><X aria-hidden="true" className="h-4 w-4" /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {view.attempts.length > 1 && (
          <section aria-label="Attempt / Iteration Selector">
            <h3 className="mb-2 text-sm font-semibold text-zinc-200">Attempt / Iteration Selector</h3>
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Attempt selector">
              {view.attempts.map((item) => (
                <button
                  key={item.attempt}
                  type="button"
                  role="tab"
                  aria-selected={item.attempt === (attempt?.attempt ?? view.activeAttemptNumber)}
                  className={`rounded border px-2 py-1 text-xs ${item.attempt === attempt?.attempt ? "border-indigo-400 bg-indigo-950/50 text-indigo-100" : "border-zinc-700 text-zinc-300"}`}
                  onClick={() => setSelectedAttempt(item.attempt)}
                >
                  Attempt {item.attempt}
                </button>
              ))}
            </div>
            {attempt && onJumpToSequence && (
              <button
                type="button"
                className="mt-2 text-xs text-indigo-300 hover:underline"
                onClick={() => onJumpToSequence(attempt.startSequence)}
              >
                Jump timeline to Attempt {attempt.attempt}
              </button>
            )}
          </section>
        )}
        <section><h3 className="mb-2 text-sm font-semibold text-zinc-200">Input</h3><Evidence value={display.input} /></section>
        <section><h3 className="mb-2 text-sm font-semibold text-zinc-200">Timing</h3><dl className="grid grid-cols-2 gap-2 text-xs text-zinc-300">
          <dt>Step</dt><dd>{display.stepIndex ?? view.stepIndex ?? "Unavailable"}</dd><dt>Starts / retries</dt><dd>{view.attemptCount}</dd>
          <dt>Started</dt><dd>{display.startedAt ?? "Unavailable"}</dd><dt>Completed</dt><dd>{display.completedAt ?? "Unavailable"}</dd><dt>Duration</dt><dd>{display.durationMs === undefined ? "Unavailable" : `${display.durationMs} ms`}</dd>
          {iteration && (<><dt>Loop iteration</dt><dd>{iteration.current}/{iteration.max}{iteration.phase ? ` (${iteration.phase})` : ""}</dd></>)}
          {subgraphFrame && (<><dt>Subgraph</dt><dd>{subgraphFrame.workflowId || "nested"} · depth {subgraphFrame.depth} · {subgraphFrame.status}</dd></>)}
          {topologyHints?.swarmTerminationReason && (<><dt>Swarm</dt><dd>{topologyHints.swarmTerminationReason}</dd></>)}
        </dl></section>
        {attempt?.routingBranch && (
          <section>
            <h3 className="mb-2 text-sm font-semibold text-zinc-200">Routing output</h3>
            <p className="text-xs text-zinc-200">{attempt.routingBranch}</p>
          </section>
        )}
        {(display.llmUsage || (display.toolCalls?.length ?? 0) > 0) && (
          <section aria-label="LLM and tool summary" data-testid="inspector-llm-summary" className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3">
            <h3 className="mb-2 text-sm font-semibold text-zinc-200">LLM &amp; Tool Summary</h3>
            <dl className="grid grid-cols-2 gap-2 text-xs text-zinc-300">
              {display.llmUsage?.model && (
                <>
                  <dt className="text-zinc-400">Model</dt>
                  <dd className="truncate font-mono text-zinc-200" title={display.llmUsage.model}>{display.llmUsage.model}</dd>
                </>
              )}
              {display.llmUsage?.totalTokens !== undefined && (
                <>
                  <dt className="text-zinc-400">Tokens</dt>
                  <dd className="font-mono text-zinc-200">{display.llmUsage.totalTokens.toLocaleString()}</dd>
                </>
              )}
              <dt className="text-zinc-400">Tool calls</dt>
              <dd className="font-mono text-zinc-200">{display.toolCalls.length}</dd>
            </dl>
          </section>
        )}
        {showThinking(node?.type, thinkingEvents) && <section aria-label="Thinking"><h3 className="mb-2 text-sm font-semibold text-zinc-200">Thinking</h3>
          <ThinkingTranscript attempts={thinkingAttempts.length > 0 ? thinkingAttempts : [{ attempt: 1, outcome: view.liveStatus === "failed" ? "failed" : view.liveStatus === "completed" ? "completed" : "in_progress", availability: view.liveStatus === "running" ? "pending" : "unavailable", text: "", segments: [], recordIncomplete: false }]} />
        </section>}
        {display.contextProvenance && (
          <section
            aria-label="Active Instructions & Skills"
            data-testid="inspector-context-provenance"
            className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-3 space-y-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-zinc-200">Active Instructions &amp; Skills</h3>
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                {display.contextProvenance.executionMode}
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-zinc-300">Workspace Instructions</span>
                <span
                  data-testid="inspector-ws-provenance"
                  className="rounded border border-sky-500/35 bg-sky-950/50 px-1.5 py-0.5 text-[10px] text-sky-200"
                >
                  {formatProvenanceBadge(
                    display.contextProvenance.workspaceInstructions.provenance,
                    display.contextProvenance.provider,
                  )}
                </span>
              </div>
              {display.contextProvenance.workspaceInstructions.files.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No workspace instruction files in scope.</p>
              ) : (
                <ul className="space-y-1">
                  {display.contextProvenance.workspaceInstructions.files.map((file) => (
                    <li
                      key={`${file.repositoryId ?? "root"}:${file.relativePath}`}
                      className="flex flex-wrap items-center justify-between gap-1 rounded border border-zinc-800/80 bg-zinc-950/60 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-mono text-zinc-200">
                        {file.repositoryName ? `[${file.repositoryName}] ` : ""}
                        {file.relativePath}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-[10px] text-zinc-500">
                        <span>
                          {file.byteSize < 1024 ? `${file.byteSize} B` : `${(file.byteSize / 1024).toFixed(1)} KB`}
                        </span>
                        <code title={file.sha256}>sha256:{file.sha256.slice(0, 8)}</code>
                        <span className="rounded bg-zinc-900 px-1 py-0.5 text-zinc-300">
                          {formatProvenanceBadge(file.provenance, display.contextProvenance!.provider)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-1 border-t border-zinc-800/70 pt-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-zinc-300">Skills</span>
                <span
                  data-testid="inspector-skills-provenance"
                  className="rounded border border-emerald-500/35 bg-emerald-950/50 px-1.5 py-0.5 text-[10px] text-emerald-200"
                >
                  {formatProvenanceBadge(
                    display.contextProvenance.skills.provenance,
                    display.contextProvenance.provider,
                  )}
                </span>
              </div>
              {display.contextProvenance.skills.items.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No Studio skills active for this attempt.</p>
              ) : (
                <ul className="space-y-1">
                  {display.contextProvenance.skills.items.map((item) => {
                    const matchingInvocations = display.invokedSkills.filter((inv) => inv.slug === item.slug);
                    const invocation = matchingInvocations.find((inv) => inv.ok) ?? matchingInvocations[0];
                    return (
                      <li
                        key={item.id}
                        data-testid={`inspector-skill-${item.slug}`}
                        data-skill-invoked={invocation ? "true" : "false"}
                        className={`flex flex-wrap items-center justify-between gap-1 rounded border px-2 py-1 text-[11px] ${
                          invocation
                            ? invocation.ok
                              ? "border-emerald-500/50 bg-emerald-950/40 text-emerald-100"
                              : "border-rose-500/50 bg-rose-950/40 text-rose-100"
                            : "border-zinc-800/80 bg-zinc-950/60 text-zinc-300"
                        }`}
                      >
                        <span className="truncate font-medium">
                          {item.name}{" "}
                          <code className="text-[10px] opacity-80">{item.slug}</code>
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-[10px]">
                          <span className="opacity-75">v{invocation?.version ?? item.version}</span>
                          {invocation ? (
                            <span
                              className={`rounded px-1.5 py-0.5 font-semibold ${
                                invocation.ok
                                  ? "bg-emerald-500/20 text-emerald-200"
                                  : "bg-rose-500/20 text-rose-200"
                              }`}
                            >
                              {invocation.ok ? "Invoked" : "Denied"}
                            </span>
                          ) : item.provenance === "available_on_demand" ? (
                            <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-zinc-400">
                              Available (unused)
                            </span>
                          ) : (
                            <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-zinc-400">
                              {formatProvenanceBadge(item.provenance, display.contextProvenance!.provider)}
                            </span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        )}
        <section><h3 className="mb-2 text-sm font-semibold text-zinc-200">Stream</h3><Evidence value={display.streamText || undefined} /></section>
        <section><h3 className="mb-2 text-sm font-semibold text-zinc-200">Tools</h3>
          {display.toolCalls.length === 0 && <p className="text-xs text-zinc-400">No recorded tool calls.</p>}
          {display.toolCalls.map((call) => <details key={call.id} className="mb-2 rounded border border-zinc-800 p-2"><summary className="cursor-pointer text-xs text-zinc-300">{call.toolId ?? call.id} · {call.status}</summary><p className="my-2 text-xs text-zinc-400">Arguments</p><Evidence value={call.arguments} /><p className="my-2 text-xs text-zinc-400">Result</p><Evidence value={call.result} />{call.error && <Evidence value={call.error} />}</details>)}
        </section>
        <section><h3 className="mb-2 text-sm font-semibold text-zinc-200">Result</h3><Evidence value={display.result} /></section>
        <section><h3 className="mb-2 text-sm font-semibold text-zinc-200">Error</h3><Evidence value={display.error} />{display.contractViolation !== undefined && <Evidence value={display.contractViolation} />}</section>
        {forkEligible && (
          <section>
            <button
              type="button"
              className="rounded border border-indigo-500/50 bg-indigo-950/40 px-3 py-1.5 text-xs font-medium text-indigo-100 hover:bg-indigo-900/50 disabled:opacity-50"
              onClick={() => onOpenFork?.(nodeId, attempt?.attempt ?? 1, matchingCheckpoint)}
            >
              Fork from this step
            </button>
            {matchingCheckpoint && matchingCheckpoint.compatible === false && (
              <p role="status" className="mt-2 text-xs text-amber-200">{matchingCheckpoint.incompatibilityMessage ?? "This checkpoint cannot be forked."}</p>
            )}
            {!matchingCheckpoint && (
              <p role="status" className="mt-2 text-xs text-zinc-400">No persisted checkpoint is available for this step.</p>
            )}
            {(!matchingCheckpoint || matchingCheckpoint.compatible === false) && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="rounded border border-zinc-600 px-2 py-1 text-xs" onClick={() => onRestartFromStart?.()}>Restart from start</button>
                <button type="button" className="rounded border border-zinc-600 px-2 py-1 text-xs" onClick={() => onTestThisStep?.(nodeId)}>Test this step</button>
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
