"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { StepTrialResponse, WorkflowNode } from "@multi-agent/types";
import { isStepTrialRunnableNodeType, STEP_TRIAL_UNSUPPORTED_NODE_TYPES } from "@multi-agent/types";
import { runService } from "@/services/runService";
import { formatAnyValueForReading } from "@/lib/readableAgentText";

function defaultInput(node: WorkflowNode): string {
  const schema = node.contract?.inputSchema;
  if (schema && typeof schema === "object" && schema !== null && "examples" in schema && Array.isArray((schema as { examples?: unknown[] }).examples)) {
    return JSON.stringify((schema as { examples: unknown[] }).examples[0] ?? {}, null, 2);
  }
  if (node.type === "condition") return JSON.stringify({ branch: "pass" }, null, 2);
  return "{\n  \n}";
}

export function StepPlaygroundDrawer({
  open,
  workflowId,
  node,
  isWorkflowDirty,
  onSaveWorkflow,
  onClose,
}: {
  open: boolean;
  workflowId: string;
  node: WorkflowNode;
  isWorkflowDirty: boolean;
  onSaveWorkflow: () => Promise<void>;
  onClose: () => void;
}) {
  const [inputText, setInputText] = useState(() => defaultInput(node));
  const [useLastSaved, setUseLastSaved] = useState(false);
  const [recentAvailable, setRecentAvailable] = useState<boolean | null>(null);
  const [sourceRunId, setSourceRunId] = useState<string | undefined>();
  const [result, setResult] = useState<StepTrialResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const previousNodeIdRef = useRef<string>(node.id);
  const inputFieldId = useId();
  const unsupported = (STEP_TRIAL_UNSUPPORTED_NODE_TYPES as readonly string[]).includes(node.type);

  // Reset playground state only when switching to a different node, not when the
  // same node's object reference updates (e.g. after clicking "Save Workflow First").
  useEffect(() => {
    if (previousNodeIdRef.current === node.id) return;
    previousNodeIdRef.current = node.id;
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setInputText(defaultInput(node));
    setResult(null);
    setError(null);
    setUseLastSaved(false);
    setRecentAvailable(null);
    setSourceRunId(undefined);
  }, [node]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const parsedInput = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(inputText) as unknown };
    } catch {
      return { ok: false as const, value: inputText };
    }
  }, [inputText]);

  if (!open) return null;

  const loadRecent = async () => {
    setError(null);
    try {
      const recent = await runService.getStepTrialRecentInput(workflowId, node.id);
      setRecentAvailable(recent.available);
      if (recent.available) {
        setSourceRunId(recent.sourceRunId);
        setInputText(typeof recent.input === "string" ? recent.input : JSON.stringify(recent.input ?? {}, null, 2));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load recent input.");
    }
  };

  const runTrial = async (confirmLiveSideEffects: boolean) => {
    if (isWorkflowDirty && !useLastSaved) return;
    setBusy(true);
    setError(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await runService.runStepTrial(
        {
          workflowId,
          nodeId: node.id,
          input: parsedInput.ok ? parsedInput.value : inputText,
          confirmLiveSideEffects,
          ...(sourceRunId ? { sourceRunId } : {}),
        },
        controller.signal,
      );
      setResult(response);
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : "Step trial failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside aria-label="Test This Step" className="absolute inset-y-0 right-0 z-30 flex w-full max-w-md flex-col border-l border-zinc-700 bg-zinc-950 shadow-2xl">
      <header className="flex items-center justify-between border-b border-zinc-800 p-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Test This Step</h2>
          <p className="text-xs text-zinc-400">{node.id} · {node.type}</p>
        </div>
        <button type="button" aria-label="Close step playground" className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800" onClick={onClose}>Close</button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs text-zinc-200">
        {unsupported || !isStepTrialRunnableNodeType(node.type) ? (
          <p role="status">Structural fan-out/join steps cannot be tested independently. Test the steps inside a branch instead.</p>
        ) : (
          <>
            {isWorkflowDirty && !useLastSaved && (
              <div role="alert" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-amber-100">
                <p>This workflow has unsaved edits. Trials run against the last saved settings.</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="rounded border border-amber-400/50 px-2 py-1" onClick={() => void onSaveWorkflow()}>Save Workflow First</button>
                  <button type="button" className="rounded border border-amber-400/50 px-2 py-1" onClick={() => setUseLastSaved(true)}>Run with Last Saved Settings</button>
                </div>
              </div>
            )}
            <div className="space-y-1">
              <label htmlFor={inputFieldId} className="block text-zinc-200">
                Sample input (text or JSON)
              </label>
              <textarea
                id={inputFieldId}
                aria-label="Step trial input"
                className="h-36 w-full rounded border border-zinc-700 bg-zinc-900 p-2 font-mono text-[11px]"
                value={inputText}
                onChange={(event) => {
                  setInputText(event.target.value);
                  setSourceRunId(undefined);
                }}
              />
            </div>
            <button type="button" className="rounded border border-zinc-700 px-2 py-1" onClick={() => void loadRecent()}>Load input from recent run</button>
            {sourceRunId && <p role="status" className="text-zinc-400">Reused input from run {sourceRunId}</p>}
            {recentAvailable === false && <p role="status" className="text-zinc-400">No recent run input is available for this step.</p>}
            <button
              type="button"
              className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
              disabled={busy || (isWorkflowDirty && !useLastSaved)}
              onClick={() => void runTrial(false)}
            >
              {busy ? "Running…" : "Run trial"}
            </button>
            {result?.status === "confirmation_required" && (
              <div role="alert" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-950/30 p-3">
                <p>{result.disclosure ?? "This step has live side effects. Confirm to run a live trial."}</p>
                <p>Effects: {result.requiredEffects.join(", ") || "none"}</p>
                {result.preview && <pre className="overflow-auto text-[11px]">{formatAnyValueForReading(result.preview) || JSON.stringify(result.preview, null, 2)}</pre>}
                <button type="button" className="rounded bg-amber-600 px-3 py-1.5 font-medium text-white" onClick={() => void runTrial(true)}>Confirm & Run Live Trial</button>
              </div>
            )}
            {result && result.status !== "confirmation_required" && (
              <section className="space-y-2 rounded-lg border border-zinc-800 p-3">
                <p>Status: {result.status} · {result.durationMs} ms</p>
                {result.conditionDecision && (
                  <p>Branch: {result.conditionDecision.branch}{result.conditionDecision.usedFallback ? " (fallback)" : ""}{result.conditionDecision.matchedRule ? ` · ${result.conditionDecision.matchedRule}` : ""}</p>
                )}
                {result.output !== undefined && <pre className="overflow-auto text-[11px]">{formatAnyValueForReading(result.output) || JSON.stringify(result.output, null, 2)}</pre>}
                {result.llmUsage && (
                  <p>
                    Model: {result.llmUsage.model ?? "n/a"}
                    {" · "}Prompt: {result.llmUsage.promptTokens ?? "n/a"}
                    {" · "}Completion: {result.llmUsage.completionTokens ?? "n/a"}
                    {" · "}Total: {result.llmUsage.totalTokens ?? "n/a"}
                    {result.llmUsage.durationMs !== undefined ? ` · ${result.llmUsage.durationMs} ms` : ""}
                  </p>
                )}
                {result.toolCalls && result.toolCalls.length > 0 && (
                  <ul className="space-y-1">
                    {result.toolCalls.map((call, index) => (
                      <li key={`${call.toolId ?? call.name}-${index}`}>
                        {call.name} · {call.status}{call.durationMs !== undefined ? ` · ${call.durationMs} ms` : ""}{call.error ? ` · ${call.error}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                {result.contractViolation !== undefined && <pre className="overflow-auto text-[11px] text-amber-200">{JSON.stringify(result.contractViolation, null, 2)}</pre>}
                {result.error && <p className="text-red-300">{result.error}</p>}
              </section>
            )}
            {error && <p role="alert" className="text-red-300">{error}</p>}
          </>
        )}
      </div>
    </aside>
  );
}
