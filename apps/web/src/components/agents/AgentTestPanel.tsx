"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronRight,
  Clock3,
  Coins,
  Cpu,
  MessageSquare,
  Code2,
  Play,
  RefreshCw,
  Sparkles,
  Square,
} from "lucide-react";
import type { AgentRecord, Run, RunEvent } from "@multi-agent/types";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { runService } from "@/services/runService";
import { Button } from "@/components/ui/button";
import { ExecutionTimeline } from "@/components/runs/ExecutionTimeline";
import { ReadableContent } from "@/components/runs/ReadableContent";
import {
  buildNodeOutcomeLookup,
  formatAnyValueForReading,
  hydrateTruncatedPayload,
} from "@/lib/readableAgentText";
import { Field, fieldClass, Section } from "./AgentFields";

type InputMode = "prompt" | "json";

const SAMPLE_PRESETS = [
  {
    label: "Hello prompt",
    prompt: "Say hello in one sentence.",
    json: '{\n  "input": "Say hello in one sentence."\n}',
  },
  {
    label: "Health check",
    prompt: "Summarize your role and constraints concisely.",
    json: '{\n  "input": "Summarize your role and constraints concisely."\n}',
  },
  {
    label: "Workspace readiness",
    prompt: "Analyze workspace readiness and list any blockers.",
    json: '{\n  "input": "Analyze workspace readiness",\n  "strict": true\n}',
  },
] as const;

function readPositiveNumber(record: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}m ${secs}s`;
}

function extractReadableOutput(output: unknown, events: RunEvent[]): string {
  const hydrated = hydrateTruncatedPayload(output, buildNodeOutcomeLookup(events));
  if (typeof hydrated === "string") return hydrated.trim();
  if (hydrated && typeof hydrated === "object" && !Array.isArray(hydrated)) {
    const record = hydrated as Record<string, unknown>;
    const keys = Object.keys(record);
    for (const candidateKey of ["output", "content", "answer", "response", "text", "message", "result"]) {
      const value = record[candidateKey];
      if (typeof value === "string" && value.trim() && keys.length <= 2) {
        return value.trim();
      }
    }
  }
  return formatAnyValueForReading(hydrated);
}

function extractRunMetadataSummary(run: Run, events: RunEvent[], agent: AgentRecord) {
  let durationMs: number | undefined;
  if (run.startedAt && run.completedAt) {
    const diff = Date.parse(run.completedAt) - Date.parse(run.startedAt);
    if (Number.isFinite(diff) && diff >= 0) durationMs = diff;
  }

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let model: string | undefined;
  let llmDurationSum = 0;

  for (const event of events) {
    if (event.type !== "llm.completed") continue;
    const payload = event.payload ?? {};
    if (!model && typeof payload.model === "string" && payload.model.trim()) {
      model = payload.model.trim();
    }
    if (typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)) {
      llmDurationSum += payload.durationMs;
    }
    const usage =
      payload.usage && typeof payload.usage === "object" && !Array.isArray(payload.usage)
        ? (payload.usage as Record<string, unknown>)
        : null;
    if (usage) {
      const inp = readPositiveNumber(usage, "input_tokens", "inputTokens", "prompt_tokens", "promptTokens");
      const out = readPositiveNumber(usage, "output_tokens", "outputTokens", "completion_tokens", "completionTokens");
      const tot = readPositiveNumber(usage, "total_tokens", "totalTokens") || inp + out;
      promptTokens += inp;
      completionTokens += out;
      totalTokens += tot;
    }
  }

  if (durationMs === undefined && llmDurationSum > 0) {
    durationMs = llmDurationSum;
  }

  const meta = (run.metadata ?? {}) as Record<string, unknown>;
  const metaPrompt = readPositiveNumber(meta, "promptTokens");
  const metaCompletion = readPositiveNumber(meta, "completionTokens");
  const metaTotal = readPositiveNumber(meta, "totalTokens", "tokens");
  if (metaTotal > 0 || metaPrompt > 0 || metaCompletion > 0) {
    promptTokens = metaPrompt || promptTokens;
    completionTokens = metaCompletion || completionTokens;
    totalTokens = metaTotal || promptTokens + completionTokens;
  }

  if (!model && "model" in agent.backend && agent.backend.model) {
    model = agent.backend.model;
  }

  const rawCost = meta.cost ?? meta.costUsd ?? meta.estimatedCostUsd;
  const costUsd = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost > 0 ? rawCost : undefined;

  return {
    durationMs,
    model,
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
  };
}

export function AgentTestPanel({ agent, dirty }: { agent: AgentRecord; dirty: boolean }) {
  const orgId = useOptionalOrg()?.org.id ?? "none";
  const [inputMode, setInputMode] = useState<InputMode>("prompt");
  const [promptInput, setPromptInput] = useState("Say hello in one sentence.");
  const [jsonInput, setJsonInput] = useState('{\n  "input": "Say hello in one sentence."\n}');
  const [runId, setRunId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");

  const result = useQuery({
    queryKey: ["org", orgId, "agent-test", runId],
    enabled: Boolean(runId),
    retry: false,
    queryFn: async () => {
      const [run, events] = await Promise.all([
        runService.getRun(runId!),
        runService.getRunEvents(runId!),
      ]);
      return { run, events };
    },
    refetchInterval: (query) =>
      query.state.error ||
      (query.state.data &&
        ["completed", "failed", "cancelled"].includes(query.state.data.run.status))
        ? false
        : 1000,
  });

  const active =
    starting ||
    Boolean(
      runId &&
        !result.isError &&
        (!result.data ||
          !["completed", "failed", "cancelled"].includes(result.data.run.status)),
    );

  const switchMode = (nextMode: InputMode) => {
    if (nextMode === inputMode) return;
    setError("");
    if (nextMode === "json") {
      try {
        const parsed = JSON.parse(jsonInput);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          setJsonInput(JSON.stringify({ ...parsed, input: promptInput }, null, 2));
        } else {
          setJsonInput(JSON.stringify({ input: promptInput }, null, 2));
        }
      } catch {
        setJsonInput(JSON.stringify({ input: promptInput }, null, 2));
      }
    } else {
      try {
        const parsed = JSON.parse(jsonInput);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const rec = parsed as Record<string, unknown>;
          const candidate = rec.input ?? rec.prompt ?? rec.message ?? rec.query;
          if (typeof candidate === "string") setPromptInput(candidate);
        }
      } catch {
        // Preserve current promptInput if JSON is invalid
      }
    }
    setInputMode(nextMode);
  };

  function formatInput() {
    try {
      const parsed = JSON.parse(jsonInput);
      setJsonInput(JSON.stringify(parsed, null, 2));
      setError("");
    } catch {
      setError("Sample input must be a valid JSON object.");
    }
  }

  const telemetry = useMemo(
    () => (result.data ? extractRunMetadataSummary(result.data.run, result.data.events, agent) : null),
    [result.data, agent],
  );

  const formattedOutput = useMemo(() => {
    if (!result.data?.run.output) return "";
    return extractReadableOutput(result.data.run.output, result.data.events);
  }, [result.data]);

  return (
    <Section
      title="Test agent"
      description="Runs the saved API, CLI, or local-model agent through the execution server and records real run events. Provider credentials, CLI allowlists, and local-model origins are configured on the server."
      action={
        <div className="flex items-center gap-2">
          <div
            className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950/60 p-0.5"
            role="group"
            aria-label="Test input mode"
          >
            <button
              type="button"
              aria-pressed={inputMode === "prompt"}
              onClick={() => switchMode("prompt")}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-indigo-600 aria-pressed:text-white cursor-pointer"
            >
              <MessageSquare className="h-3 w-3" aria-hidden="true" />
              Prompt
            </button>
            <button
              type="button"
              aria-pressed={inputMode === "json"}
              onClick={() => switchMode("json")}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-zinc-400 transition-colors hover:text-zinc-100 aria-pressed:bg-indigo-600 aria-pressed:text-white cursor-pointer"
            >
              <Code2 className="h-3 w-3" aria-hidden="true" />
              Raw JSON
            </button>
          </div>
          {inputMode === "json" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={formatInput}
              className="h-7 gap-1.5 text-xs"
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Format JSON
            </Button>
          ) : null}
        </div>
      }
    >
      {dirty ? (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 [html[data-appearance='light']_&]:text-amber-700">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Save or discard changes before testing.</span>
        </div>
      ) : null}

      {agent.enabled === false ? (
        <div className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900/60 px-3.5 py-2.5 text-xs text-zinc-300">
          <span>This agent is disabled. Enable it in Configuration before running tests.</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-zinc-500">Presets:</span>
        {SAMPLE_PRESETS.map((preset) => (
          <Button
            key={preset.label}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setPromptInput(preset.prompt);
              setJsonInput(preset.json);
              setError("");
            }}
            className="h-7 px-2.5 text-xs text-zinc-300"
          >
            {preset.label}
          </Button>
        ))}
      </div>

      {inputMode === "prompt" ? (
        <Field label="Prompt / message">
          <textarea
            aria-label="Prompt message"
            rows={4}
            placeholder="Ask this agent anything…"
            className={fieldClass}
            value={promptInput}
            onChange={(event) => setPromptInput(event.target.value)}
          />
        </Field>
      ) : (
        <Field label="Sample input (JSON object)">
          <textarea
            aria-label="Sample input JSON"
            rows={5}
            className={`${fieldClass} font-mono`}
            value={jsonInput}
            onChange={(event) => setJsonInput(event.target.value)}
          />
        </Field>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={active || dirty || agent.enabled === false}
          onClick={async () => {
            setStarting(true);
            setError("");
            try {
              let payload: Record<string, unknown>;
              if (inputMode === "prompt") {
                const trimmed = promptInput.trim();
                if (!trimmed) {
                  throw new Error("Enter a prompt message before testing.");
                }
                payload = { input: trimmed };
              } else {
                const sample: unknown = JSON.parse(jsonInput);
                if (!sample || typeof sample !== "object" || Array.isArray(sample)) {
                  throw new Error("Sample input must be a JSON object.");
                }
                payload = sample as Record<string, unknown>;
              }
              setRunId((await runService.testAgent(agent, payload)).runId);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause));
            } finally {
              setStarting(false);
            }
          }}
          className="gap-1.5"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          {active ? "Testing…" : "Test agent"}
        </Button>

        {active && runId ? (
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              try {
                await runService.cancelRun(runId);
              } catch (cause) {
                setError(String(cause));
              }
            }}
            className="gap-1.5"
          >
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            Cancel test
          </Button>
        ) : null}

        {result.isError ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void result.refetch()}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry loading result
          </Button>
        ) : null}
      </div>

      {error || result.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300 [html[data-appearance='light']_&]:text-red-700"
        >
          {error || result.error?.message}
        </p>
      ) : null}

      {result.data ? (
        <div className="space-y-4 rounded-xl border border-zinc-800/80 bg-zinc-950/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <p
                role="status"
                className="inline-flex items-center rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1 text-xs font-medium text-zinc-200"
              >
                Run: {result.data.run.status}
              </p>
              {telemetry?.model ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900/80 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300">
                  <Cpu className="h-3 w-3 text-indigo-400" aria-hidden="true" />
                  {telemetry.model}
                </span>
              ) : null}
              {telemetry?.durationMs !== undefined ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900/80 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300">
                  <Clock3 className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                  {formatDurationMs(telemetry.durationMs)}
                </span>
              ) : null}
              {telemetry && telemetry.totalTokens > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-950/30 px-2.5 py-0.5 font-mono text-[11px] text-indigo-200">
                  {telemetry.totalTokens.toLocaleString()} tokens
                  {telemetry.promptTokens > 0 && telemetry.completionTokens > 0
                    ? ` (${telemetry.promptTokens} in / ${telemetry.completionTokens} out)`
                    : ""}
                </span>
              ) : null}
              {telemetry?.costUsd !== undefined ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-950/30 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                  <Coins className="h-3 w-3" aria-hidden="true" />
                  ${telemetry.costUsd.toFixed(4)}
                </span>
              ) : null}
            </div>
            <span className="font-mono text-xs text-zinc-500">{result.data.run.id}</span>
          </div>

          {result.data.run.error ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300 [html[data-appearance='light']_&]:text-red-700"
            >
              {result.data.run.error}
            </p>
          ) : null}

          {result.data.run.output ? (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/15 p-3">
                <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Agent response
                </p>
                <ReadableContent text={formattedOutput || JSON.stringify(result.data.run.output, null, 2)} />
              </div>
              <details className="group rounded-lg border border-zinc-800 bg-zinc-950/70">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200">
                  <ChevronRight
                    className="h-3.5 w-3.5 transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  />
                  <span>Raw JSON output</span>
                </summary>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-zinc-800 p-3 font-mono text-xs text-zinc-300">
                  {JSON.stringify(result.data.run.output, null, 2)}
                </pre>
              </details>
            </div>
          ) : null}

          <ExecutionTimeline events={result.data.events} />
        </div>
      ) : null}
    </Section>
  );
}
