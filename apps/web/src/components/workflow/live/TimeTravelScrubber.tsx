"use client";

import type { KeyboardEvent } from "react";
import { Pause, Play, SkipBack, SkipForward, Rewind, FastForward } from "lucide-react";
import type { ReplaySpeed, RunReplayController } from "./liveCanvas.types";
import { cn } from "@/lib/utils";

const SPEEDS: ReplaySpeed[] = [0.5, 1, 2, 4];

export function TimeTravelScrubber({
  controller,
  runActive,
  compact = false,
  className,
}: {
  controller: RunReplayController;
  runActive: boolean;
  compact?: boolean;
  className?: string;
}) {
  const atStart = controller.cursor <= 0;
  const atEnd = controller.cursor >= controller.totalEvents;
  const showHistoricalBanner = runActive && !controller.isFollowingLive;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (target instanceof HTMLElement && target !== event.currentTarget) {
      const interactive = target.closest("select, button, input, textarea");
      if (interactive && interactive !== event.currentTarget) return;
    }
    if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      controller.togglePlay();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      controller.stepPrev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      controller.stepNext();
    } else if (event.key === "Home") {
      event.preventDefault();
      controller.jumpToStart();
    } else if (event.key === "End") {
      event.preventDefault();
      controller.jumpToEndOrLive();
    }
  };

  return (
    <div
      className={cn("time-travel-scrubber space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3", className)}
      role="toolbar"
      aria-label="Time-travel replay"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      {showHistoricalBanner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs text-amber-100"
        >
          <span>
            Viewing historical step {controller.cursor} / {controller.totalEvents} — Return to Live
          </span>
          <button
            type="button"
            className="rounded border border-amber-400/50 px-2 py-1 font-medium text-amber-50 hover:bg-amber-900/50 focus-visible:outline-2 focus-visible:outline-amber-300"
            onClick={controller.jumpToEndOrLive}
          >
            Return to Live
          </button>
        </div>
      )}
      <div className={cn("flex flex-wrap items-center gap-2", compact && "gap-1")}>
        <button type="button" aria-label="Jump to start" disabled={atStart} onClick={controller.jumpToStart} className="rounded p-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-indigo-400">
          <Rewind className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" aria-label="Previous step" disabled={atStart} onClick={controller.stepPrev} className="rounded p-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-indigo-400">
          <SkipBack className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={controller.isPlaying ? "Pause replay" : "Play replay"}
          aria-pressed={controller.isPlaying}
          disabled={controller.totalEvents === 0}
          onClick={controller.togglePlay}
          className="rounded p-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-indigo-400"
        >
          {controller.isPlaying ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
        </button>
        <button type="button" aria-label="Next step" disabled={atEnd} onClick={controller.stepNext} className="rounded p-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-indigo-400">
          <SkipForward className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" aria-label={runActive ? "Jump to live" : "Jump to end"} onClick={controller.jumpToEndOrLive} className="rounded p-1.5 text-zinc-200 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-indigo-400">
          <FastForward className="h-4 w-4" aria-hidden="true" />
        </button>
        <label className="flex items-center gap-1 text-[11px] text-zinc-400">
          <span className="sr-only">Playback speed</span>
          <select
            aria-label="Playback speed"
            className="studio-select rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-100"
            value={controller.playbackSpeed}
            onChange={(event) => controller.setPlaybackSpeed(Number(event.target.value) as ReplaySpeed)}
          >
            {SPEEDS.map((speed) => (
              <option key={speed} value={speed}>
                {speed}x
              </option>
            ))}
          </select>
        </label>
        <span className="font-mono text-[11px] text-zinc-400">
          {controller.cursor} / {controller.totalEvents}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={Math.max(0, controller.totalEvents)}
        value={controller.cursor}
        aria-label="Time-travel replay position"
        aria-valuemin={0}
        aria-valuemax={controller.totalEvents}
        aria-valuenow={controller.cursor}
        disabled={controller.totalEvents === 0}
        onChange={(event) => controller.setCursor(Number(event.target.value))}
        className="w-full accent-indigo-400"
      />
    </div>
  );
}
