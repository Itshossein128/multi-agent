"use client";

import { create } from "zustand";
import { extractDeliveryOutcome, type ApprovalRequest, type DeliveryOutcome, type Run, type RunEvent } from "@multi-agent/types";
import { runService } from "@/services/runService";
import { createRunEventStream } from "@/services/runEventStream";
import { notifyLiveDeliveryOutcome } from "@/lib/runDeliveryOutcome";
import {
  applyRunEvent,
  applyTerminalEvent,
  findTerminalEvent,
  mergeTimelineEvents,
  RUN_TIMELINE_EVENT_LIMIT,
} from "@/lib/runTimeline";

type StreamStatus = "idle" | "connecting" | "live" | "error" | "closed";

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);

interface RunStoreState {
  runId: string | null;
  run: Run | null;
  events: RunEvent[];
  approvals: ApprovalRequest[];
  selectedEventId: string | null;
  streamStatus: StreamStatus;
  error: string | null;
  refreshApprovals: (runId: string) => Promise<void>;
  load: (runId: string) => Promise<void>;
  attach: (runId: string, options?: { afterSequence?: number }) => () => void;
  selectEvent: (id: string | null) => void;
  clear: () => void;
}

// Match the API when a run ends before a pending approval response arrives.
function approvalsForRun(run: Run | null, approvals: ApprovalRequest[]): ApprovalRequest[] {
  if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) return approvals;
  return approvals.map(approval => approval.status === "requested"
    ? { ...approval, status: "cancelled", metadata: { ...approval.metadata, canDecide: false, viewerAllowedDecisions: [] } }
    : approval);
}

function appendOrMergeEvents(existing: RunEvent[], incoming: RunEvent[]): RunEvent[] {
  if (incoming.length === 0) return existing;
  // Fast O(k) path when incoming events are strictly newer than existing tail (99% of SSE arrivals)
  const lastSeq = existing.length > 0 ? existing[existing.length - 1]!.sequence : -Infinity;
  let monotonic = true;
  let prev = lastSeq;
  for (const event of incoming) {
    if (event.sequence <= prev) {
      monotonic = false;
      break;
    }
    prev = event.sequence;
  }
  if (monotonic) {
    const combined = existing.length === 0 ? [...incoming] : [...existing, ...incoming];
    return combined.length > RUN_TIMELINE_EVENT_LIMIT
      ? combined.slice(-RUN_TIMELINE_EVENT_LIMIT)
      : combined;
  }
  return mergeTimelineEvents(existing, incoming);
}

export const useRunStore = create<RunStoreState>((set, get) => {
  let generation = 0;
  let approvalRequest = 0;
  let approvalCommit = 0;
  const refreshApprovals = async (runId: string, attachment: number) => {
    const request = ++approvalRequest;
    const approvals = await runService.getApprovals(runId);
    if (generation !== attachment || get().runId !== runId || request !== approvalRequest) return;
    approvalCommit = request;
    set({ approvals: approvalsForRun(get().run, approvals) });
  };
  return {
    runId: null,
    run: null,
    events: [],
    approvals: [],
    selectedEventId: null,
    streamStatus: "idle",
    error: null,
    refreshApprovals: (runId) =>
      get().runId === runId ? refreshApprovals(runId, generation) : Promise.resolve(),
    load: async (runId) => {
      const loading = ++generation;
      const loadedApprovalCommit = approvalCommit;
      set({
        runId,
        run: null,
        events: [],
        approvals: [],
        selectedEventId: null,
        streamStatus: "idle",
        error: null,
      });
      try {
        const [run, approvals, history] = await Promise.all([
          runService.getRun(runId),
          runService.getApprovals(runId).catch(() => []),
          runService.getRunEvents(runId).catch(() => []),
        ]);
        set((state) => {
          if (state.runId !== runId || generation !== loading) return state;
          const events = mergeTimelineEvents(state.events, history);
          const terminal = findTerminalEvent(events);
          // Live lifecycle events may arrive while the fetched snapshot is loading.
          // Keep fetched terminal state authoritative over older nonterminal history.
          const observed = TERMINAL_RUN_STATUSES.has(run.status)
            ? run
            : events.reduce(applyRunEvent, run);
          const finalRun = terminal ? applyTerminalEvent(observed, terminal) : observed;
          return {
            run: finalRun,
            approvals: approvalsForRun(finalRun, approvalCommit === loadedApprovalCommit ? approvals : state.approvals),
            events,
            streamStatus: TERMINAL_RUN_STATUSES.has(finalRun.status) ? "closed" : state.streamStatus,
            error: null,
          };
        });
      } catch (error) {
        set((state) =>
          state.runId === runId && generation === loading
            ? { error: error instanceof Error ? error.message : String(error) }
            : state,
        );
      }
    },
    attach: (runId, options) => {
      if (get().runId !== runId) ++generation;
      const attachment = generation;
      const current = get();
      const sameRun = current.runId === runId;
      const derivedAfter =
        typeof options?.afterSequence === "number"
          ? options.afterSequence
          : sameRun && current.events.length > 0
            ? current.events[current.events.length - 1]!.sequence
            : 0;

      set((state) =>
        state.runId === runId
          ? { runId, streamStatus: "idle" }
          : { runId, run: null, error: null, events: [], approvals: [], selectedEventId: null, streamStatus: "idle" },
      );

      const applyIncomingBatch = (batch: RunEvent[]) => {
        if (batch.length === 0) return;
        if (get().runId !== runId || generation !== attachment) return;
        let needsApprovalRefresh = false;
        let liveAttentionDelivery: DeliveryOutcome | undefined;
        set((state) => {
          if (state.runId !== runId) return state;
          const wasTerminal = Boolean(state.run && TERMINAL_RUN_STATUSES.has(state.run.status));
          const existingIds = new Set(state.events.map((item) => item.id));
          const fresh: RunEvent[] = [];
          for (const event of batch) {
            if (event.type.startsWith("human_approval.")) needsApprovalRefresh = true;
            if (!existingIds.has(event.id)) {
              existingIds.add(event.id);
              fresh.push(event);
            }
          }
          if (fresh.length === 0) return state;
          const events = appendOrMergeEvents(state.events, fresh);
          let run = state.run;
          if (run) {
            for (const event of fresh) {
              if (TERMINAL_RUN_STATUSES.has(run.status)) break;
              run = applyRunEvent(run, event);
            }
          }
          if (!wasTerminal) {
            for (const event of fresh) {
              if (event.type === "run.completed") {
                liveAttentionDelivery = extractDeliveryOutcome(event.payload) ?? run?.result?.delivery;
              }
            }
          }
          return { events, run, approvals: approvalsForRun(run, state.approvals) };
        });
        if (liveAttentionDelivery) {
          notifyLiveDeliveryOutcome(runId, liveAttentionDelivery);
        }
        if (needsApprovalRefresh) {
          void refreshApprovals(runId, attachment).catch(() => undefined);
        }
      };

      const stream = createRunEventStream(
        runId,
        {
          onStatus: (streamStatus) =>
            set((state) =>
              state.runId === runId && generation === attachment && state.streamStatus !== streamStatus
                ? { streamStatus }
                : state,
            ),
          onEvent: (event) => applyIncomingBatch([event]),
          onEvents: applyIncomingBatch,
        },
        derivedAfter,
      );
      return stream.close;
    },
    selectEvent: (selectedEventId) => set({ selectedEventId }),
    clear: () => {
      const current = get();
      if (!current.runId && !current.run && current.events.length === 0 && current.approvals.length === 0 && !current.error && current.streamStatus === "idle") {
        return;
      }
      ++generation;
      set({
        runId: null,
        run: null,
        events: [],
        approvals: [],
        selectedEventId: null,
        streamStatus: "idle",
        error: null,
      });
    },
  };
});
