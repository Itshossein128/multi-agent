"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import type { ApprovalRequest, Run, RunEvent } from "@multi-agent/types";
import { buildRunReplayIndex, type RunReplayIndex } from "@/lib/runReplayProjection";
import type { ReplaySpeed, RunReplayController } from "./liveCanvas.types";

const BASE_PLAYBACK_MS = 400;

// null follows live. A null eventId is the position before the first retained event.
type ReplayPosition = { runId: string | null; eventId: string | null; playing: boolean } | null;

function cursorFor(position: ReplayPosition, index: RunReplayIndex): number {
  if (!position) return index.orderedEvents.length;
  if (position.eventId === null) return 0;
  // History may be backfilled or truncated. Never substitute an unrelated event.
  const offset = index.eventIdToIndex.get(position.eventId);
  return offset === undefined ? 0 : offset + 1;
}

export function useRunReplayController(input: {
  events: readonly RunEvent[];
  run?: Run | null;
  approvals?: readonly ApprovalRequest[];
}): RunReplayController {
  const { events, run, approvals } = input;
  const index = useMemo(() => buildRunReplayIndex(events), [events]);
  const totalEvents = index.orderedEvents.length;
  const runId = run?.id ?? events[0]?.runId ?? null;
  const [position, setPosition] = useState<ReplayPosition>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<ReplaySpeed>(1);
  const cursor = cursorFor(position, index);
  const isPlaying = position?.playing ?? false;
  const isFollowingLive = position === null;
  const isHistorical = cursor < totalEvents;

  if (position && position.runId !== runId) setPosition(null);

  const projection = useMemo(
    () => index.projectAt(cursor, { run, approvals, isHistorical }),
    [index, cursor, run, approvals, isHistorical],
  );

  const pinHistorical = useCallback((next: number, pause = false) => {
    const clamped = Math.max(0, Math.min(totalEvents, Math.floor(next)));
    const eventId = index.orderedEvents[clamped - 1]?.id ?? null;
    setPosition(current => clamped >= totalEvents ? null : {
      runId,
      eventId,
      playing: !pause && Boolean(current?.playing),
    });
  }, [index, runId, totalEvents]);

  const stepPrev = useCallback(() => pinHistorical(cursor - 1, true), [cursor, pinHistorical]);
  const stepNext = useCallback(() => pinHistorical(cursor + 1), [cursor, pinHistorical]);
  const jumpToStart = useCallback(() => pinHistorical(0, true), [pinHistorical]);
  const jumpToEndOrLive = useCallback(() => setPosition(null), []);

  const togglePlay = useCallback(() => {
    if (!totalEvents) return;
    setPosition(current => ({
      runId,
      eventId: current?.eventId ?? null,
      playing: !current?.playing,
    }));
  }, [runId, totalEvents]);

  const jumpToEvent = useCallback((event: RunEvent) => {
    const indexInOrder = index.eventIdToIndex.get(event.id);
    if (indexInOrder === undefined) {
      const bySequence = index.sequenceToIndex.get(event.sequence);
      if (bySequence === undefined) return;
      pinHistorical(bySequence + 1);
      return;
    }
    pinHistorical(indexInOrder + 1);
  }, [index, pinHistorical]);

  const jumpToSequence = useCallback((sequence: number) => {
    const indexInOrder = index.sequenceToIndex.get(sequence);
    if (indexInOrder === undefined) return;
    pinHistorical(indexInOrder + 1);
  }, [index, pinHistorical]);

  // Read the latest history on each tick without restarting the timer on every SSE batch.
  const advance = useEffectEvent(() => {
    setPosition(current => {
      if (!current?.playing) return current;
      const next = cursorFor(current, index) + 1;
      if (next >= totalEvents) return null;
      return { ...current, eventId: index.orderedEvents[next - 1]!.id };
    });
  });

  useEffect(() => {
    if (!isPlaying) return;
    const interval = window.setInterval(advance, Math.max(50, BASE_PLAYBACK_MS / playbackSpeed));
    return () => window.clearInterval(interval);
  }, [isPlaying, playbackSpeed]);

  return {
    cursor,
    totalEvents,
    isFollowingLive,
    isHistorical,
    isPlaying,
    playbackSpeed,
    prefixEvents: index.orderedEvents.slice(0, cursor),
    projection,
    activeEvent: projection.activeEvent,
    activeNodeId: projection.activeNodeId,
    activeEdgeId: projection.activeEdgeId,
    setCursor: pinHistorical,
    stepPrev,
    stepNext,
    jumpToStart,
    jumpToEndOrLive,
    togglePlay,
    setPlaybackSpeed,
    jumpToEvent,
    jumpToSequence,
  };
}
