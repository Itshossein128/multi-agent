export interface TopicQueueState {
  id: string;
  scope: string;
  status: "previewing" | "ready" | "running" | "pausing" | "paused" | "completed" | "failed";
  topics: string[];
  existing: number;
  receipts: { topic: string; id: string; status: "complete" | "needs_review" }[];
  runId?: string;
  error?: string;
  failedRunId?: string;
  attempt: number;
  consecutiveReviews: number;
}

export type TopicQueueCommand =
  | { action: "preview"; scope: string; id?: string }
  | { action: "start" | "pause" | "resume"; id: string };
