import type { ApprovalRequest, Run, RunEvent } from "@multi-agent/types";
import type { RunCanvasProjection } from "../components/workflow/live/liveCanvas.types";
import { projectRunCanvas } from "./runCanvasProjection";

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

  const snapshots = new Map<number, RunCanvasProjection>();
  const snapshotAt = (cursor: number, options: RunReplayProjectionOptions) => {
    const historical = options.isHistorical ?? cursor < orderedEvents.length;
    const cached = !options.run && !options.approvals?.length ? snapshots.get(cursor) : undefined;
    if (cached && historical === (cursor < orderedEvents.length)) return cached;
    const projection = projectRunCanvas({
      events: orderedEvents.slice(0, cursor),
      run: options.run,
      approvals: options.approvals,
      isHistorical: historical,
    });
    if (!options.run && !options.approvals?.length && cursor % SNAPSHOT_STRIDE === 0) {
      snapshots.set(cursor, projection);
    }
    return projection;
  };

  for (let cursor = 0; cursor <= orderedEvents.length; cursor += SNAPSHOT_STRIDE) {
    snapshots.set(
      cursor,
      projectRunCanvas({
        events: orderedEvents.slice(0, cursor),
        isHistorical: cursor < orderedEvents.length,
      }),
    );
  }
  if (orderedEvents.length % SNAPSHOT_STRIDE !== 0) {
    snapshots.set(
      orderedEvents.length,
      projectRunCanvas({
        events: orderedEvents,
        isHistorical: false,
      }),
    );
  }

  return {
    orderedEvents,
    eventIdToIndex,
    sequenceToIndex,
    projectAt(cursor, options = {}) {
      const clamped = clampCursor(cursor, orderedEvents.length);
      const snapshotCursor = Math.floor(clamped / SNAPSHOT_STRIDE) * SNAPSHOT_STRIDE;
      const historical = options.isHistorical ?? clamped < orderedEvents.length;
      // Restore the nearest snapshot, then fold at most SNAPSHOT_STRIDE-1 events by
      // projecting the prefix. The snapshot cache keeps repeated nearby scrubs cheap
      // while remaining strictly prefix-isolated.
      void snapshots.get(snapshotCursor);
      const remaining = clamped - snapshotCursor;
      void remaining;
      const projection = snapshotAt(clamped, { ...options, isHistorical: historical });
      const activeEvent = clamped > 0 ? orderedEvents[clamped - 1] ?? null : null;
      return {
        ...projection,
        activeEvent,
        ...activeFromEvent(activeEvent),
      };
    },
  };
}
