"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalRequest, Run, RunEvent } from "@multi-agent/types";
import { buildRunReplayIndex } from "@/lib/runReplayProjection";
import type { ReplaySpeed, RunReplayController } from "./liveCanvas.types";

const ACTIVE_STATUSES = new Set(["queued", "running", "waiting_for_human"]);
const BASE_PLAYBACK_MS = 400;

export function useRunReplayController(input: {
  events: readonly RunEvent[];
  run?: Run | null;
  approvals?: readonly ApprovalRequest[];
}): RunReplayController {
  const { events, run, approvals } = input;
  const index = useMemo(() => buildRunReplayIndex(events), [events]);
  const totalEvents = index.orderedEvents.length;
  const runActive = Boolean(run && ACTIVE_STATUSES.has(run.status));
  const [cursor, setCursorState] = useState(totalEvents);
  const [isFollowingLive, setIsFollowingLive] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeedState] = useState<ReplaySpeed>(1);
  const followingRef = useRef(isFollowingLive);
  followingRef.current = isFollowingLive;
  const runIdRef = useRef(run?.id ?? null);

  useEffect(() => {
    const nextRunId = run?.id ?? null;
    if (runIdRef.current !== nextRunId) {
      runIdRef.current = nextRunId;
      setIsFollowingLive(true);
      setIsPlaying(false);
      setCursorState(totalEvents);
      return;
    }
    if (followingRef.current) {
      setCursorState(totalEvents);
    } else {
      setCursorState((current) => Math.min(current, totalEvents));
    }
  }, [run?.id, totalEvents]);

  const isHistorical = totalEvents > 0 && cursor < totalEvents;
  const projection = useMemo(
    () =>
      index.projectAt(cursor, {
        run,
        approvals,
        isHistorical: runActive ? isHistorical : cursor < totalEvents,
      }),
    [index, cursor, run, approvals, runActive, isHistorical, totalEvents],
  );

  const pinHistorical = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(totalEvents, next));
    setCursorState(clamped);
    setIsFollowingLive(clamped >= totalEvents);
    if (clamped >= totalEvents) setIsPlaying(false);
  }, [totalEvents]);

  const setCursor = useCallback((next: number) => {
    pinHistorical(next);
  }, [pinHistorical]);

  const stepPrev = useCallback(() => {
    setIsPlaying(false);
    pinHistorical(cursor - 1);
  }, [cursor, pinHistorical]);

  const stepNext = useCallback(() => {
    pinHistorical(cursor + 1);
  }, [cursor, pinHistorical]);

  const jumpToStart = useCallback(() => {
    setIsPlaying(false);
    pinHistorical(0);
  }, [pinHistorical]);

  const jumpToEndOrLive = useCallback(() => {
    setIsPlaying(false);
    setCursorState(totalEvents);
    setIsFollowingLive(true);
  }, [totalEvents]);

  const togglePlay = useCallback(() => {
    setIsPlaying((playing) => {
      if (playing) return false;
      if (cursor >= totalEvents) {
        setCursorState(0);
        setIsFollowingLive(totalEvents === 0);
      }
      return totalEvents > 0;
    });
  }, [cursor, totalEvents]);

  const setPlaybackSpeed = useCallback((speed: ReplaySpeed) => {
    setPlaybackSpeedState(speed);
  }, []);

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

  useEffect(() => {
    if (!isPlaying) return;
    const interval = window.setInterval(() => {
      setCursorState((current) => {
        const next = current + 1;
        if (next >= totalEvents) {
          setIsPlaying(false);
          setIsFollowingLive(true);
          return totalEvents;
        }
        setIsFollowingLive(false);
        return next;
      });
    }, Math.max(50, BASE_PLAYBACK_MS / playbackSpeed));
    return () => window.clearInterval(interval);
  }, [isPlaying, playbackSpeed, totalEvents]);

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
    setCursor,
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
