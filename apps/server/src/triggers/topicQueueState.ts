import { randomUUID } from "node:crypto";
import type { TopicQueueCommand, TopicQueueState } from "@multi-agent/types";
import { ApiError } from "../api/shared/http";

const topicId = /^[a-z0-9-]{1,54}$/;

export function commandQueue(queue: TopicQueueState | null, command: TopicQueueCommand): TopicQueueState {
  if (!command || command.id !== queue?.id) throw new ApiError(409, "Queue changed. Refresh before continuing.");
  if (command.action === "preview" && (!queue || ["ready", "failed", "paused", "completed"].includes(queue.status))) {
    const scope = typeof command.scope === "string" ? command.scope.trim().toLowerCase() : "";
    if (!topicId.test(scope)) throw new ApiError(400, "Invalid topic scope.");
    return { id: randomUUID(), scope, status: "previewing", topics: [], existing: 0, receipts: [],
      attempt: 0, consecutiveReviews: 0 };
  }
  if (queue && command.action === "pause" && queue.status === "running") {
    return { ...queue, status: "pausing" };
  }
  if (queue && ((command.action === "start" && queue.status === "ready") ||
      (command.action === "resume" && queue.status === "paused"))) {
    return { ...queue, status: "running", consecutiveReviews: 0, error: undefined, failedRunId: undefined };
  }
  throw new ApiError(409, "Queue action unavailable. Refresh before continuing.");
}

// Key is stable across worker restarts, including a crash after run admission but
// before the queue transaction commits. Only a known terminal failure advances attempt.
export function dispatchKey(queue: TopicQueueState) {
  return `topic:${queue.id}:${queue.status === "previewing" ? "preview" : queue.receipts.length}:${queue.attempt}`;
}

export function stopQueue(queue: TopicQueueState, error: string, failedRunId?: string): TopicQueueState {
  return { ...queue, status: queue.status === "previewing" ? "failed" : "paused",
    error, failedRunId, runId: undefined, attempt: queue.attempt + (failedRunId ? 1 : 0) };
}

export function observeRun(queue: TopicQueueState, run: {
  id: string; status: string; output?: Record<string, unknown> | null;
}): TopicQueueState {
  if (["queued", "running", "waiting_for_human"].includes(run.status)) {
    return queue.runId === run.id ? queue : { ...queue, runId: run.id };
  }
  if (run.status !== "completed") return stopQueue(queue, "Run " + run.status + ". Check the run before retrying.", run.id);
  const output = run.output;
  if (queue.status === "previewing") {
    const pending = Array.isArray(output?.queuePages) ? output.queuePages.flat() : output?.next;
    if (output?.status !== "preview" || output.selector !== queue.scope || !Array.isArray(pending) ||
        pending.length !== output.pending || pending.length > 2000 ||
        !pending.every(id => typeof id === "string" && topicId.test(id)) || new Set(pending).size !== pending.length ||
        typeof output.existing !== "number" || !Number.isSafeInteger(output.existing) || output.existing < 0) {
      return stopQueue(queue, "Incomplete queue preview. Check the workflow and adapter versions.", run.id);
    }
    return { ...queue, topics: pending, existing: output.existing, runId: undefined,
      status: pending.length ? "ready" : "completed" };
  }
  const topic = queue.topics[queue.receipts.length];
  if (output?.status === "execution_failed") {
    return stopQueue(queue, "Topic execution failed. Check the run and provider availability before resuming.", run.id);
  }
  if (!topic || output?.selector !== topic || (output.status !== "complete" && output.status !== "needs_review")) {
    return stopQueue(queue, "Unexpected topic result. Inspect the run before retrying.", run.id);
  }
  const next: TopicQueueState = { ...queue, runId: undefined, attempt: 0,
    receipts: [...queue.receipts, { topic, id: run.id, status: output.status }],
    consecutiveReviews: output.status === "complete" ? 0 : queue.consecutiveReviews + 1 };
  if (next.receipts.length === queue.topics.length) return { ...next, status: "completed" };
  if (next.consecutiveReviews >= 3) return stopQueue(next, "Three consecutive topics need review. Check the runs before resuming.");
  if (queue.status === "pausing") next.status = "paused";
  return next;
}
