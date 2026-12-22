import type { ApprovalRequest, Run, RunEvent } from "@multi-agent/types";
import type { RunCanvasProjection } from "../components/workflow/live/liveCanvas.types";
import {
  applyCanvasProjectionEvent,
  cloneCanvasProjectionAccumulator,
  createCanvasProjectionAccumulator,
  finalizeCanvasProjection,
  type CanvasProjectionAccumulator,
} from "./runCanvasProjection";

export const SNAPSHOT_STRIDE = 64;

export interface RunReplayProjectionOptions {
  run?: Run | null;
  approvals?: readonly ApprovalRequest[];
  isHistorical?: boolean;
}

export interface RunReplayProjectedState extends RunCanvasProjection {
  activeEvent: RunEvent | null;
  activeNodeId: string | null;
  activeEdgeId: string | null;
}

export interface RunReplayIndex {
  orderedEvents: readonly RunEvent[];
  eventIdToIndex: ReadonlyMap<string, number>;
  sequenceToIndex: ReadonlyMap<number, number>;
  projectAt(cursor: number, options?: RunReplayProjectionOptions): RunReplayProjectedState;
}

function sortEvents(events: readonly RunEvent[]): RunEvent[] {
  let sorted = true;
  for (let i = 1; i < events.length; i++) {
    if (events[i]!.sequence < events[i - 1]!.sequence) {
      sorted = false;
      break;
    }
  }
  return sorted ? [...events] : [...events].sort((a, b) => a.sequence - b.sequence);
}

function clampCursor(cursor: number, total: number): number {
  if (!Number.isFinite(cursor)) return 0;
  return Math.max(0, Math.min(total, Math.floor(cursor)));
}

function activeFromEvent(event: RunEvent | null): { activeNodeId: string | null; activeEdgeId: string | null } {
  if (!event) return { activeNodeId: null, activeEdgeId: null };
  const payload = event.payload ?? {};
  const edgeId = typeof payload.edgeId === "string" ? payload.edgeId : null;
  const nodeId =
    event.nodeId ||
    (typeof payload.nodeId === "string" ? payload.nodeId : null) ||
    (typeof payload.source === "string" ? payload.source : null);
  return {
    activeNodeId: nodeId,
    activeEdgeId: event.type === "edge.traversed" ? edgeId : null,
  };
}

export function buildRunReplayIndex(events: readonly RunEvent[]): RunReplayIndex {
  const orderedEvents = sortEvents(events);
  const eventIdToIndex = new Map<string, number>();
  const sequenceToIndex = new Map<number, number>();
  orderedEvents.forEach((event, index) => {
    eventIdToIndex.set(event.id, index);
    sequenceToIndex.set(event.sequence, index);
  });

  const snapshots = new Map<number, CanvasProjectionAccumulator>();
  const accumulator = createCanvasProjectionAccumulator();
  snapshots.set(0, cloneCanvasProjectionAccumulator(accumulator));
  for (let index = 0; index < orderedEvents.length; index++) {
    applyCanvasProjectionEvent(accumulator, orderedEvents[index]!);
    const cursor = index + 1;
    if (cursor % SNAPSHOT_STRIDE === 0) {
      snapshots.set(cursor, cloneCanvasProjectionAccumulator(accumulator));
    }
  }

  return {
    orderedEvents,
    eventIdToIndex,
    sequenceToIndex,
    projectAt(cursor, options = {}) {
      const clamped = clampCursor(cursor, orderedEvents.length);
      const snapshotCursor = Math.floor(clamped / SNAPSHOT_STRIDE) * SNAPSHOT_STRIDE;
      const historical = options.isHistorical ?? clamped < orderedEvents.length;
      const snapshot = snapshots.get(snapshotCursor) ?? snapshots.get(0) ?? createCanvasProjectionAccumulator();
      const folded = cloneCanvasProjectionAccumulator(snapshot);
      const remaining = Math.min(SNAPSHOT_STRIDE - 1, clamped - snapshotCursor);
      for (let offset = 0; offset < remaining; offset++) {
        applyCanvasProjectionEvent(folded, orderedEvents[snapshotCursor + offset]!);
      }
      const projection = finalizeCanvasProjection(folded, {
        run: options.run,
        approvals: options.approvals,
        isHistorical: historical,
      });
      const activeEvent = clamped > 0 ? orderedEvents[clamped - 1] ?? null : null;
      return {
        ...projection,
        activeEvent,
        ...activeFromEvent(activeEvent),
      };
    },
  };
}
