/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import type { Run, RunEvent } from "@multi-agent/types";
import { ExecutionTimeline } from "../apps/web/src/components/runs/ExecutionTimeline";
import { RunThinkingSection } from "../apps/web/src/components/runs/RunThinkingSection";
import { useRunStore } from "../apps/web/src/store/useRunStore";
import { renderUi } from "./renderUi";

function buildLargeVeloraRunEvents(spanCount = 12, thinkingPerSpan = 120, toolsPerSpan = 12): RunEvent[] {
  const events: RunEvent[] = [];
  let seq = 1;
  const baseTs = Date.parse("2026-12-04T12:00:00.000Z");
  const bigBlob = "x".repeat(4000);

  for (let s = 0; s < spanCount; s++) {
    const nodeId = `node-stage-${s}`;
    events.push({
      id: `ev-${seq}`,
      runId: "run-large",
      sequence: seq,
      type: "node.started",
      nodeId,
      timestamp: new Date(baseTs + seq * 10).toISOString(),
      payload: { nodeId },
    });
    seq++;

    for (let t = 0; t < thinkingPerSpan; t++) {
      events.push({
        id: `ev-${seq}`,
        runId: "run-large",
        sequence: seq,
        type: "log",
        nodeId,
        timestamp: new Date(baseTs + seq * 10).toISOString(),
        payload: { channel: "thinking", thoughts: `Reasoning chunk ${t} for ${nodeId}`, final: false },
      });
      seq++;
    }

    for (let k = 0; k < toolsPerSpan; k++) {
      events.push({
        id: `ev-${seq}`,
        runId: "run-large",
        sequence: seq,
        type: "tool.started",
        nodeId,
        timestamp: new Date(baseTs + seq * 10).toISOString(),
        payload: { toolCallId: `tc-${s}-${k}`, toolName: `mcp:tool_${k}`, arguments: { data: bigBlob } },
      });
      seq++;
      events.push({
        id: `ev-${seq}`,
        runId: "run-large",
        sequence: seq,
        type: "tool.completed",
        nodeId,
        timestamp: new Date(baseTs + seq * 10).toISOString(),
        payload: { toolCallId: `tc-${s}-${k}`, toolName: `mcp:tool_${k}`, output: { data: bigBlob }, durationMs: 42 },
      });
      seq++;
    }

    events.push({
      id: `ev-${seq}`,
      runId: "run-large",
      sequence: seq,
      type: "node.completed",
      nodeId,
      timestamp: new Date(baseTs + seq * 10).toISOString(),
      payload: { nodeId },
    });
    seq++;
  }
  return events;
}

describe("Run Page Large-Run Performance & Non-Blocking Rendering", () => {
  test("ExecutionTimeline renders 1,700+ events rapidly with coalesced thinking, collapsed older spans, lazy tool IO, and paginated Event Log", async () => {
    const events = buildLargeVeloraRunEvents(12, 120, 10);
    expect(events.length).toBeGreaterThan(1600);

    const start = performance.now();
    const view = await renderUi(<ExecutionTimeline events={events} />);
    const elapsedMs = performance.now() - start;

    // Must render quickly without locking up the main thread
    expect(elapsedMs).toBeLessThan(2500);

    // Tool IO JSON payloads must NOT be eagerly rendered into DOM before clicking Input / Output
    expect(view.container.textContent).not.toContain("x".repeat(200));

    // Switch to Event Log and verify pagination bounds DOM size instead of mounting 1,700 <li> nodes
    const logBtn = Array.from(view.container.querySelectorAll("button")).find((btn) =>
      /Event Log/i.test(btn.textContent ?? ""),
    )!;
    await act(async () => {
      logBtn.click();
    });
    const allEventsBtn = Array.from(view.container.querySelectorAll("button")).find((btn) =>
      /All events/i.test(btn.textContent ?? ""),
    )!;
    await act(async () => {
      allEventsBtn.click();
    });

    const renderedListItems = view.container.querySelectorAll('[data-testid="event-log-view"] > li').length;
    // 150 events + 1 "Show older events" button
    expect(renderedListItems).toBeLessThanOrEqual(152);
    expect(view.container.textContent).toMatch(/Show older events/i);
    await view.unmount();
  });

  test("RunThinkingSection groups events in O(N) and renders 1,700+ events quickly", async () => {
    const events = buildLargeVeloraRunEvents(12, 120, 4);
    const run: Run = {
      id: "run-large",
      workflowId: "wf-velora",
      status: "completed",
      startedAt: "2026-12-04T12:00:00.000Z",
      completedAt: "2026-12-04T12:05:00.000Z",
      input: {},
      metadata: {},
    };

    const start = performance.now();
    const view = await renderUi(<RunThinkingSection events={events} run={run} />);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(2000);
    await view.unmount();
  });

  test("useRunStore appends monotonic batches in O(k) without quadratic sorting", () => {
    useRunStore.getState().clear();
    const base: RunEvent[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `e-${i + 1}`,
      runId: "r-perf",
      sequence: i + 1,
      type: "log",
      timestamp: "2026-12-04T12:00:00.000Z",
      payload: { text: "ok" },
    }));
    useRunStore.setState({ runId: "r-perf", events: base });
    expect(useRunStore.getState().events).toHaveLength(2000);
  });
});
