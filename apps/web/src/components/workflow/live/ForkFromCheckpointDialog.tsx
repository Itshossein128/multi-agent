"use client";

import { useEffect, useMemo, useState } from "react";
import type { ForkRunResponse, Run, RunCheckpointEntry, WorkflowNode } from "@multi-agent/types";
import { runService } from "@/services/runService";
import { formatAnyValueForReading } from "@/lib/readableAgentText";

export function ForkFromCheckpointDialog({
  open,
  run,
  node,
  attempt,
  checkpoint,
  onClose,
  onForked,
  onRestartFromStart,
  onTestThisStep,
}: {
  open: boolean;
  run: Run;
  node: WorkflowNode;
  attempt: number;
  checkpoint?: RunCheckpointEntry;
  onClose: () => void;
  onForked: (response: ForkRunResponse) => void;
  onRestartFromStart: () => void;
  onTestThisStep: (nodeId: string) => void;
}) {
  const [mode, setMode] = useState<"captured" | "override">("captured");
  const [overrideText, setOverrideText] = useState(() =>
    checkpoint?.entryInputPreview === undefined ? "{\n  \n}" : JSON.stringify(checkpoint.entryInputPreview, null, 2),
  );
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMode("captured");
    setOverrideText(checkpoint?.entryInputPreview === undefined ? "{\n  \n}" : JSON.stringify(checkpoint.entryInputPreview, null, 2));
    setError(null);
    setDetails(null);
    setBusy(false);
  }, [checkpoint?.checkpointId, node.id, attempt]);
  const incompatible = !checkpoint || checkpoint.compatible === false;
  const preview = useMemo(() => {
    if (checkpoint?.entryInputPreview === undefined) return "No captured input preview.";
    return typeof checkpoint.entryInputPreview === "string"
      ? checkpoint.entryInputPreview
      : formatAnyValueForReading(checkpoint.entryInputPreview) || JSON.stringify(checkpoint.entryInputPreview, null, 2);
  }, [checkpoint]);

  if (!open) return null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    setDetails(null);
    try {
      let entryPayloadOverride: unknown;
      if (mode === "override") {
        try {
          entryPayloadOverride = JSON.parse(overrideText);
        } catch {
          setError("Entry payload override must be valid JSON.");
          return;
        }
      }
      const response = await runService.forkRun(run.id, {
        nodeId: node.id,
        checkpointId: checkpoint?.checkpointId,
        attempt,
        ...(entryPayloadOverride !== undefined ? { entryPayloadOverride } : {}),
      });
      onForked(response);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Unable to fork this run.";
      setError(message);
      const extra = caught as { details?: unknown };
      if (extra && typeof extra === "object" && "details" in extra) setDetails(extra.details);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="fork-dialog-title">
      <div className="w-full max-w-lg space-y-4 rounded-xl border border-zinc-700 bg-zinc-950 p-4 shadow-2xl">
        <h2 id="fork-dialog-title" className="text-sm font-semibold text-zinc-100">Fork from this step</h2>
        <p className="text-xs text-zinc-400">
          Parent run {run.id} · {typeof node.config === "object" && node.config && "label" in node.config ? String((node.config as { label?: string }).label ?? node.id) : node.id} · Attempt {attempt}
        </p>
        {incompatible ? (
          <div role="alert" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-100">
            <p>{checkpoint?.incompatibilityMessage ?? "This checkpoint is missing, expired, or incompatible with the current workflow topology."}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="rounded border border-zinc-600 px-2 py-1" onClick={onRestartFromStart}>Restart from start</button>
              <button type="button" className="rounded border border-zinc-600 px-2 py-1" onClick={() => onTestThisStep(node.id)}>Test this step</button>
            </div>
          </div>
        ) : (
          <>
            <section>
              <h3 className="mb-1 text-xs font-semibold text-zinc-300">Captured checkpoint input</h3>
              <pre className="max-h-32 overflow-auto rounded border border-zinc-800 bg-zinc-900 p-2 text-[11px] text-zinc-200">{preview}</pre>
            </section>
            <fieldset className="space-y-2 text-xs text-zinc-200">
              <legend className="font-semibold">Launch options</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="fork-mode" checked={mode === "captured"} onChange={() => setMode("captured")} />
                Use captured checkpoint state with latest saved settings
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="fork-mode" checked={mode === "override"} onChange={() => setMode("override")} />
                Override entry payload
              </label>
            </fieldset>
            {mode === "override" && (
              <textarea
                aria-label="Entry payload override"
                className="h-32 w-full rounded border border-zinc-700 bg-zinc-900 p-2 font-mono text-xs text-zinc-100"
                value={overrideText}
                onChange={(event) => setOverrideText(event.target.value)}
              />
            )}
          </>
        )}
        {error && (
          <div role="alert" className="space-y-2 rounded border border-red-500/40 bg-red-950/30 p-2 text-xs text-red-100">
            <p>{error}</p>
            {details !== undefined && <pre className="overflow-auto text-[11px]">{JSON.stringify(details, null, 2)}</pre>}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="rounded border border-zinc-600 px-2 py-1" onClick={onRestartFromStart}>Restart from start</button>
              <button type="button" className="rounded border border-zinc-600 px-2 py-1" onClick={() => onTestThisStep(node.id)}>Test this step</button>
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="rounded border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200" onClick={onClose}>Cancel</button>
          {!incompatible && (
            <button type="button" className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50" disabled={busy} onClick={() => void submit()}>
              {busy ? "Forking…" : "Launch fork"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
