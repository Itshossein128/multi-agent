"use client";

import { useEffect, useRef, useState } from "react";
import type { TopicQueueCommand, TopicQueueState } from "@multi-agent/types";
import { ListChecks, X } from "lucide-react";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { Button } from "@/components/ui/button";
import { runService } from "@/services/runService";

const messages = {
  previewing: "Reading the queue…", ready: "Ready to start.", running: "Running on the server.",
  pausing: "Stopping after the current topic…", paused: "Queue paused.", failed: "Preview failed.",
  completed: "Queue finished. Preview again to find outstanding topics.",
};

export function TopicQueue({ workflowId, disabled }: { workflowId: string; disabled: boolean }) {
  const orgPath = useOrgPath();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("all");
  const [queue, setQueue] = useState<TopicQueueState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const active = queue && ["previewing", "running", "pausing"].includes(queue.status);
  const current = queue?.runId ?? queue?.failedRunId;
  const done = queue?.receipts.length ?? 0;
  const remaining = (queue?.topics.length ?? 0) - done;
  const reviews = queue?.receipts.filter(r => r.status === "needs_review").length ?? 0;

  // Poll only for display. Closing the dialog never changes the server's queue.
  useEffect(() => {
    if (!open || busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const sequence = ++request.current;
      try {
        const state = await runService.topicQueue(workflowId);
        if (cancelled || sequence !== request.current) return;
        setQueue(state);
        setError("");
        if (state && ["previewing", "running", "pausing"].includes(state.status)) setScope(state.scope);
      } catch (e) {
        if (!cancelled && sequence === request.current) setError(e instanceof Error ? e.message : "Could not read the queue.");
      }
      if (!cancelled) timer = setTimeout(refresh, 4000);
    }
    timer = setTimeout(refresh, 4000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, busy, workflowId]);

  async function send(command?: TopicQueueCommand) {
    ++request.current;
    setBusy(true);
    setError("");
    try {
      const next = await runService.topicQueue(workflowId, command);
      setQueue(next);
      setScope(next?.scope ?? "all");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the queue.");
    } finally { setBusy(false); }
  }

  return <>
    <Button size="sm" variant="outline" disabled={disabled} onClick={() => {
      dialog.current?.showModal(); setOpen(true); void send();
    }}>
      <ListChecks className="mr-1.5 size-4" />Batch
    </Button>
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby="queue-title"
      className="m-auto w-[min(94vw,36rem)] rounded-2xl border border-zinc-700 bg-zinc-950 p-6 text-zinc-100 shadow-xl backdrop:bg-black/60">
      <div className="flex items-center justify-between">
        <h2 id="queue-title" className="text-lg font-semibold">Run a topic queue</h2>
        <Button size="icon" variant="ghost" aria-label="Close queue" onClick={() => dialog.current?.close()}><X size={18}/></Button>
      </div>
      <p className="my-3 text-sm text-zinc-400">Enter a module, a topic ID, or all. The server runs one topic at a time. You can close this tab and reopen Batch to check progress.</p>
      <label htmlFor="queue-scope" className="text-sm font-medium">Scope</label>
      <div className="mt-1 flex gap-2">
        <input id="queue-scope" value={scope} maxLength={54} disabled={busy || !!active} onChange={e => setScope(e.target.value)}
          className="h-10 min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-sm" />
        <Button variant="outline" disabled={busy || !!active || !scope.trim()}
          onClick={() => void send({ action: "preview", scope, id: queue?.id })}>Preview</Button>
      </div>
      <div className="my-4 space-y-2 text-sm" aria-live="polite">
        {queue && <p>{messages[queue.status]} {queue.status === "running" && queue.topics[done]}</p>}
        {queue?.status === "paused" && <p className="text-zinc-400">A new preview replaces this paused queue.</p>}
        {queue && !["previewing", "failed"].includes(queue.status) && <p>{queue.scope} · {remaining} pending · {queue.existing} already documented at preview</p>}
        {(error || queue?.error) && <p role="alert" className="text-amber-400">{error || queue?.error}</p>}
        {current && <a className="underline" target="_blank" rel="noreferrer" href={orgPath("/runs/" + current)}>View run {current}</a>}
      </div>
      {queue && queue.topics.length > 0 && <>
        <div className="flex justify-between text-xs text-zinc-400">
          <span>{done} of {queue.topics.length} processed</span>
          <span>{reviews} {reviews === 1 ? "needs" : "need"} review</span>
        </div>
        <progress value={done} max={queue.topics.length} className="h-2 w-full accent-emerald-500" />
        <ol className="my-4 max-h-[34vh] divide-y divide-zinc-800 overflow-y-auto text-sm">
          {queue.topics.map((topic, i) => <li key={topic} className="flex items-center justify-between gap-3 py-2">
            <span className="break-all">{topic}</span>
            {queue.receipts[i] ? <a href={orgPath("/runs/" + queue.receipts[i].id)} target="_blank" rel="noreferrer"
              className="shrink-0 underline">{queue.receipts[i].status === "complete" ? "Complete" : "Needs review"}</a>
              : <span className="text-zinc-400">{queue.runId && i === done ? "Running" : "Pending"}</span>}
          </li>)}
        </ol>
        {queue.status === "running" && <Button variant="outline" disabled={busy}
          onClick={() => void send({ action: "pause", id: queue.id })}>Pause after this topic</Button>}
        {(queue.status === "ready" || queue.status === "paused") &&
          <Button disabled={busy || scope.trim().toLowerCase() !== queue.scope}
            onClick={() => void send({ action: queue.status === "ready" ? "start" : "resume", id: queue.id })}>
            {queue.status === "ready" ? "Run" : "Resume"} {remaining} {remaining === 1 ? "topic" : "topics"}
          </Button>}
      </>}
    </dialog>
  </>;
}

