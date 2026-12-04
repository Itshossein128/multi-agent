/**
 * @jest-environment jsdom
 */
import React from "react";
import { createEmptyDefinition, type Run, type RunEvent } from "@multi-agent/types";
import {
  buildNodeExecutionView,
  edgeLiveStyle,
  projectRunCanvas,
  selectNodeEvents,
} from "../apps/web/src/lib/runCanvasProjection";
import { computeAutoArrangePositions } from "../apps/web/src/components/workflow/layout/autoArrange";
import { formatArchetypeLabel } from "../apps/web/src/components/workflow/WorkflowSwitcher";
import { JsonField } from "../apps/web/src/components/workflow/properties/fields";
import { renderUi } from "./renderUi";

function makeRun(status: Run["status"] = "running"): Run {
  return {
    id: "run-live-1",
    workflowId: "wf-1",
    status,
    startedAt: "2026-12-04T10:00:00.000Z",
    input: {},
    metadata: {},
  };
}

function makeEvent(
  sequence: number,
  type: RunEvent["type"],
  payload: Record<string, unknown>,
  nodeId?: string,
): RunEvent {
  return {
    id: `ev-${sequence}`,
    runId: "run-live-1",
    sequence,
    type,
    timestamp: new Date(Date.parse("2026-12-04T10:00:00.000Z") + sequence * 500).toISOString(),
    ...(nodeId ? { nodeId } : {}),
    payload,
  };
}

describe("Live Multi-Agent Canvas Projection & Observability", () => {
  test("projects active tool calls, thinking state, LLM tokens/model, and stops edge animation on terminal run", () => {
    const events: RunEvent[] = [
      makeEvent(1, "node.started", { nodeId: "agent-1" }, "agent-1"),
      makeEvent(2, "log", { channel: "thinking", thoughts: "Checking repo…" }, "agent-1"),
      makeEvent(3, "tool.started", { toolName: "github/list_issues" }, "agent-1"),
      makeEvent(
        4,
        "llm.completed",
        { model: "gpt-4o", durationMs: 820, usage: { input_tokens: 400, output_tokens: 150, total_tokens: 550 } },
        "agent-1",
      ),
      makeEvent(5, "edge.traversed", { edgeId: "edge-1" }),
    ];

    const thinkingState = projectRunCanvas({ events: events.slice(0, 2), run: makeRun("running") });
    expect(thinkingState.nodeTelemetry?.get("agent-1")?.isThinking).toBe(true);

    const toolCallingState = projectRunCanvas({ events: events.slice(0, 3), run: makeRun("running") });
    expect(toolCallingState.nodeTelemetry?.get("agent-1")?.activeTool).toBe("github/list_issues");

    const running = projectRunCanvas({ events, run: makeRun("running") });
    expect(running.nodeStatus.get("agent-1")).toBe("running");
    const telemetry = running.nodeTelemetry?.get("agent-1");
    expect(telemetry?.activeTool).toBe("github/list_issues");
    expect(telemetry?.isThinking).toBe(false);
    expect(telemetry?.tokens).toBe(550);
    expect(telemetry?.model).toBe("gpt-4o");
    expect(running.runActive).toBe(true);
    expect(edgeLiveStyle({ id: "edge-1", source: "a", target: "b" } as never, true, running.runActive).liveAnimated).toBe(true);

    const completed = projectRunCanvas({ events, run: makeRun("completed") });
    expect(completed.runActive).toBe(false);
    expect(edgeLiveStyle({ id: "edge-1", source: "a", target: "b" } as never, true, completed.runActive)).toEqual({
      traversed: true,
      liveAnimated: false,
    });

    const view = buildNodeExecutionView("agent-1", { events, run: makeRun("running") });
    expect(view.llmUsage?.totalTokens).toBe(550);
    expect(view.llmUsage?.model).toBe("gpt-4o");
  });

  test("selectNodeEvents includes dynamic_fanout child item events", () => {
    const events: RunEvent[] = [
      makeEvent(1, "fanout.started", { nodeId: "fan-1", totalItems: 2 }, "fan-1"),
      makeEvent(2, "agent.started", { nodeId: "fan-1:item:0" }, "fan-1:item:0"),
      makeEvent(3, "tool.started", { toolName: "search" }, "fan-1:item:0"),
      makeEvent(4, "node.started", { nodeId: "other-node" }, "other-node"),
    ];
    const selected = selectNodeEvents(events, "fan-1");
    expect(selected.map((e) => e.id)).toEqual(["ev-1", "ev-2", "ev-3"]);
  });
});

describe("Auto-Arrange Layout & Archetype Labels", () => {
  test("produces non-overlapping positions for wide nodes and cyclic graphs", () => {
    const nodes = [
      { id: "in", position: { x: 0, y: 0 }, width: 224, height: 100 },
      { id: "gen", position: { x: 0, y: 0 }, width: 224, height: 200 },
      { id: "eval", position: { x: 0, y: 0 }, width: 224, height: 200 },
      { id: "router", position: { x: 0, y: 0 }, width: 360, height: 140 },
      { id: "out", position: { x: 0, y: 0 }, width: 224, height: 100 },
    ];
    const edges = [
      { source: "in", target: "gen" },
      { source: "gen", target: "eval" },
      { source: "eval", target: "router" },
      { source: "router", target: "gen" }, // cycle back-edge
      { source: "router", target: "out" },
    ];
    const positions = computeAutoArrangePositions(nodes, edges);
    expect(positions.size).toBe(nodes.length);

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!;
        const b = nodes[j]!;
        const pa = positions.get(a.id)!;
        const pb = positions.get(b.id)!;
        const overlapX = pa.x < pb.x + b.width && pb.x < pa.x + a.width;
        const overlapY = pa.y < pb.y + b.height && pb.y < pa.y + a.height;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  test("formatArchetypeLabel distinguishes all 4 workflow archetypes", () => {
    const makeWf = (category: "linear-pipeline" | "hierarchical-supervisor" | "evaluator-optimizer" | "autonomous-swarm") => ({
      ...createEmptyDefinition("W"),
      archetype: category,
    });
    const labels = [
      formatArchetypeLabel(makeWf("linear-pipeline")),
      formatArchetypeLabel(makeWf("hierarchical-supervisor")),
      formatArchetypeLabel(makeWf("evaluator-optimizer")),
      formatArchetypeLabel(makeWf("autonomous-swarm")),
    ];
    expect(new Set(labels).size).toBe(4);
    expect(labels[2]).not.toMatch(/linear/i);
    expect(labels[3]).not.toMatch(/linear/i);
  });
});

describe("JsonField external value sync", () => {
  test("updates textarea when value prop changes externally (e.g. Undo/Redo)", async () => {
    const onChange = jest.fn();
    const view = await renderUi(
      <JsonField label="Config" value={{ retries: 1 }} onChange={onChange} />,
    );
    const textarea = view.container.querySelector("textarea")!;
    expect(textarea.value).toContain('"retries": 1');

    await view.rerender(<JsonField label="Config" value={{ retries: 3 }} onChange={onChange} />);
    expect(textarea.value).toContain('"retries": 3');
    await view.unmount();
  });
});
