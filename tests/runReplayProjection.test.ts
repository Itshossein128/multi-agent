import type { ApprovalRequest, Run, RunEvent } from "@multi-agent/types";
import { SNAPSHOT_STRIDE, buildRunReplayIndex } from "../apps/web/src/lib/runReplayProjection";
import { buildNodeExecutionView, projectRunCanvas } from "../apps/web/src/lib/runCanvasProjection";

const event = (
  type: RunEvent["type"],
  sequence: number,
  payload: Record<string, unknown> = {},
  nodeId = "n",
): RunEvent => ({
  id: `e${sequence}`,
  runId: "r",
  type,
  sequence,
  timestamp: new Date(sequence * 1000).toISOString(),
  nodeId,
  payload,
});

describe("buildRunReplayIndex", () => {
  test("exposes SNAPSHOT_STRIDE 64 and empty/single-event edge cases", () => {
    expect(SNAPSHOT_STRIDE).toBe(64);
    const empty = buildRunReplayIndex([]);
    const emptyState = empty.projectAt(0);
    expect(empty.orderedEvents).toHaveLength(0);
    expect(emptyState.activeEvent).toBeNull();
    expect(emptyState.activeNodeId).toBeNull();

    const one = buildRunReplayIndex([event("node.started", 1)]);
    expect(one.projectAt(0).activeEvent).toBeNull();
    const atOne = one.projectAt(1);
    expect(atOne.activeEvent?.id).toBe("e1");
    expect(atOne.activeNodeId).toBe("n");
    expect(atOne.nodeStatus.get("n")).toBe("running");
  });

  test("historical prefix isolation keeps live waiting_for_human and approvals out of earlier cursors", () => {
    const events = [
      event("node.started", 1, {}, "writer"),
      event("node.completed", 2, {}, "writer"),
      event("human_approval.requested", 3, {}, "gate"),
    ];
    const run = { status: "waiting_for_human", currentNodeId: "gate" } as Run;
    const approvals = [{ id: "a1", runId: "r", nodeId: "gate", status: "requested" }] as ApprovalRequest[];
    const index = buildRunReplayIndex(events);
    const historical = index.projectAt(2, { run, approvals, isHistorical: true });
    expect(historical.nodeStatus.get("gate") ?? "idle").toBe("idle");
    expect(historical.waitingApprovalNodeIds.has("gate")).toBe(false);
    const live = index.projectAt(3, { run, approvals, isHistorical: false });
    expect(live.nodeStatus.get("gate")).toBe("waiting_human");
  });

  test("derives activeNodeId and activeEdgeId from the event at the cursor", () => {
    const events = [
      event("node.started", 1, {}, "writer"),
      event("edge.traversed", 2, { edgeId: "e-writer-review", source: "writer", target: "review" }, "writer"),
    ];
    const index = buildRunReplayIndex(events);
    expect(index.projectAt(1).activeNodeId).toBe("writer");
    const edgeState = index.projectAt(2);
    expect(edgeState.activeEdgeId).toBe("e-writer-review");
    expect(edgeState.activeNodeId).toBe("writer");
    expect(index.eventIdToIndex.get("e2")).toBe(1);
    expect(index.sequenceToIndex.get(2)).toBe(1);
  });

  test("builds snapshots in a single pass and folds at most 63 events incrementally", () => {
    const source = require("node:fs").readFileSync("apps/web/src/lib/runReplayProjection.ts", "utf8") as string;
    expect(source).not.toMatch(/void snapshots\.get/);
    expect(source).not.toMatch(/orderedEvents\.slice\(0,\s*cursor\)/);
    expect(source).toMatch(/SNAPSHOT_STRIDE/);

    const events = Array.from({ length: 2200 }, (_, index) =>
      event(index % 2 === 0 ? "node.started" : "node.completed", index + 1, {}, `n${index % 11}`),
    );
    const replay = buildRunReplayIndex(events);
    const started = Date.now();
    for (let cursor = 0; cursor <= events.length; cursor += 13) {
      const state = replay.projectAt(cursor, { isHistorical: cursor < events.length });
      expect(state.activeEvent?.id ?? null).toBe(cursor === 0 ? null : `e${cursor}`);
    }
    expect(Date.now() - started).toBeLessThan(100 * Math.ceil((events.length + 1) / 13));

    const mid = replay.projectAt(65, { isHistorical: true });
    const fullPrefix = projectRunCanvas({ events: events.slice(0, 65), isHistorical: true });
    expect([...mid.nodeStatus.entries()]).toEqual([...fullPrefix.nodeStatus.entries()]);
    expect([...mid.traversedEdgeIds]).toEqual([...fullPrefix.traversedEdgeIds]);

    const run = { status: "waiting_for_human", currentNodeId: "n0" } as Run;
    const historical = replay.projectAt(64, { run, isHistorical: true });
    expect(historical.nodeStatus.get("n0")).not.toBe("waiting_human");
    const live = replay.projectAt(events.length, { run, isHistorical: false });
    expect(live.nodeStatus.get("n0")).toBe("waiting_human");
  });

  test("scrubs 1,000+ events under 100ms per tick", () => {
    const events = Array.from({ length: 1200 }, (_, index) =>
      event(index % 2 === 0 ? "node.started" : "node.completed", index + 1, {}, `n${index % 8}`),
    );
    const replay = buildRunReplayIndex(events);
    const started = Date.now();
    for (let cursor = 0; cursor <= events.length; cursor += 17) {
      replay.projectAt(cursor, { isHistorical: cursor < events.length });
    }
    expect(Date.now() - started).toBeLessThan(100 * Math.ceil((events.length + 1) / 17));
    const tickStarted = Date.now();
    replay.projectAt(900, { isHistorical: true });
    expect(Date.now() - tickStarted).toBeLessThan(100);
  });
});

describe("buildNodeExecutionView attempts", () => {
  test("keeps a single attempt for a non-cyclic node", () => {
    const events = [
      event("node.started", 1, { input: { q: 1 } }),
      event("node.completed", 2, { result: { status: "success", value: { ok: true } } }),
    ];
    const view = buildNodeExecutionView("n", { events });
    expect(view.attempts).toHaveLength(1);
    expect(view.attempts[0]?.attempt).toBe(1);
    expect(view.attempts[0]?.input).toEqual({ q: 1 });
  });

  test("partitions three cyclic attempts and isolates telemetry", () => {
    const events: RunEvent[] = [];
    const thoughts = ["first pass", "second pass", "third pass"];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const base = (attempt - 1) * 5;
      events.push(event("node.started", base + 1, { input: { attempt } }));
      events.push(event("log", base + 2, { channel: "thinking", thoughts: thoughts[attempt - 1], thinkingStatus: "shared" }));
      events.push(event("llm.completed", base + 3, { usage: { totalTokens: attempt * 10 }, model: "m" }));
      events.push(event("tool.started", base + 4, { toolId: "search" }));
      events.push(event("node.completed", base + 5, { branch: attempt === 3 ? "pass" : "revise", result: { status: "success", value: { attempt } } }));
    }
    const view = buildNodeExecutionView("n", { events });
    expect(view.attempts).toHaveLength(3);
    expect(view.attempts.map((item) => item.input)).toEqual([{ attempt: 1 }, { attempt: 2 }, { attempt: 3 }]);
    expect(view.attempts[0]?.llmUsage?.totalTokens).toBe(10);
    expect(view.attempts[1]?.llmUsage?.totalTokens).toBe(20);
    expect(view.attempts[2]?.routingBranch).toBe("pass");
    expect(view.attempts[0]?.toolCalls).toHaveLength(1);
    expect(view.input).toEqual({ attempt: 3 });
    expect(view.attempts.map((item) => item.thinkingAttempt?.attempt)).toEqual([1, 2, 3]);
    expect(view.attempts[0]?.thinkingAttempt?.text).toContain("first pass");
    expect(view.attempts[1]?.thinkingAttempt?.text).toContain("second pass");
    expect(view.attempts[2]?.thinkingAttempt?.text).toContain("third pass");
  });

  test("prefix-scoped attempt alignment hides future attempts", () => {
    const events: RunEvent[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const base = (attempt - 1) * 2;
      events.push(event("node.started", base + 1, { input: { attempt } }));
      events.push(event("node.completed", base + 2, { result: { status: "success", value: { attempt } } }));
    }
    const prefix = events.slice(0, 4);
    const view = buildNodeExecutionView("n", { events: prefix, isHistorical: true });
    expect(view.attempts).toHaveLength(2);
    expect(view.activeAttemptNumber).toBe(2);
    expect(view.attempts.at(-1)?.input).toEqual({ attempt: 2 });
    expect(projectRunCanvas({ events: prefix, isHistorical: true }).nodeStatus.get("n")).toBe("completed");
  });

  test("reconstructs attempt input from the preceding recorded lastValue", () => {
    const events = [
      event("node.started", 1, { nodeType: "input" }, "start"),
      event("log", 2, { method: "updates", data: { node: "start", values: { lastValue: { topic: "alpha" } } } }, "start"),
      event("node.completed", 3, {}, "start"),
      event("node.started", 4, { nodeType: "agent", attempt: 1 }, "n"),
      event("node.completed", 5, {}, "n"),
      event("log", 6, { method: "updates", data: { node: "n", values: { lastValue: { topic: "beta" } } } }, "n"),
      event("node.started", 7, { nodeType: "input" }, "start"),
      event("log", 8, { method: "updates", data: { node: "start", values: { lastValue: { topic: "gamma" } } } }, "start"),
      event("node.started", 9, { nodeType: "agent", attempt: 2 }, "n"),
      event("node.completed", 10, {}, "n"),
    ];
    const view = buildNodeExecutionView("n", { events });
    expect(view.attempts.map((item) => item.input)).toEqual([{ topic: "alpha" }, { topic: "gamma" }]);
    expect(view.input).toEqual({ topic: "gamma" });
  });
});
