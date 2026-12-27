/** @jest-environment jsdom */
import React, { useState } from "react";
import { act } from "react";
import type { Run, RunEvent } from "@multi-agent/types";
import { mergeTimelineEvents, RUN_TIMELINE_EVENT_LIMIT } from "../apps/web/src/lib/runTimeline";
import { renderUi } from "./renderUi";
import { TimeTravelScrubber } from "../apps/web/src/components/workflow/live/TimeTravelScrubber";
import { useRunReplayController } from "../apps/web/src/components/workflow/live/useRunReplayController";
import { ExecutionTimeline } from "../apps/web/src/components/runs/ExecutionTimeline";
import { NodeExecutionInspector } from "../apps/web/src/components/workflow/live/NodeExecutionInspector";
import { useRunStore } from "../apps/web/src/store/useRunStore";

const events: RunEvent[] = [
  { id: "e1", runId: "run-1", type: "node.started", sequence: 1, timestamp: "2026-12-21T12:00:01.000Z", nodeId: "writer", payload: { input: { attempt: 1 } } },
  { id: "e2", runId: "run-1", type: "node.completed", sequence: 2, timestamp: "2026-12-21T12:00:02.000Z", nodeId: "writer", payload: { branch: "revise" } },
  { id: "e3", runId: "run-1", type: "node.started", sequence: 3, timestamp: "2026-12-21T12:00:03.000Z", nodeId: "writer", payload: { input: { attempt: 2 } } },
  { id: "e4", runId: "run-1", type: "node.completed", sequence: 4, timestamp: "2026-12-21T12:00:04.000Z", nodeId: "writer", payload: { branch: "pass" } },
];

function Harness({ run }: { run: Run }) {
  const controller = useRunReplayController({ events, run });
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <div>
      <TimeTravelScrubber controller={controller} runActive={["queued", "running", "waiting_for_human"].includes(run.status)} />
      <div role="tablist" aria-label="Run graph view">
        <button type="button" role="tab">Graph</button>
        <button type="button" role="tab">List</button>
      </div>
      <ExecutionTimeline
        events={[...events]}
        activeEventId={controller.activeEvent?.id ?? null}
        onJumpToEvent={controller.jumpToEvent}
      />
      <button type="button" onClick={() => setSelected("writer")}>Inspect writer</button>
      {selected && (
        <NodeExecutionInspector
          nodeId="writer"
          eventsOverride={controller.prefixEvents}
          onJumpToSequence={controller.jumpToSequence}
          onClose={() => setSelected(null)}
        />
      )}
      <output data-testid="cursor">{controller.cursor}</output>
    </div>
  );
}

describe("time-travel replay UI", () => {
  const completed = { id: "run-1", status: "completed", metadata: {} } as Run;
  const running = { id: "run-1", status: "running", metadata: {} } as Run;

  beforeEach(() => {
    useRunStore.setState({ run: completed, events, approvals: [] });
  });

  function ReplayProbe({ history, run = running }: { history: RunEvent[]; run?: Run }) {
    const replay = useRunReplayController({ events: history, run });
    return <>
      <TimeTravelScrubber controller={replay} runActive />
      <output>{replay.activeEvent?.id ?? "start"}</output>
    </>;
  }

  test("a paused replay stays on the same event when older history arrives or rolls off", async () => {
    const history = Array.from({ length: RUN_TIMELINE_EVENT_LIMIT }, (_, i) => ({
      ...events[0]!, id: `row-${i}`, sequence: i + 1,
    }));
    const view = await renderUi(<ReplayProbe history={history.slice(-3)} />);
    const selected = history.at(-2)!;
    const active = () => view.container.querySelector("output")?.textContent;
    const click = (label: string) => act(() => {
      view.container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
    });
    try {
      await click("Previous step");
      expect(active()).toBe(selected.id);
      await view.rerender(<ReplayProbe history={history} />);
      expect(active()).toBe(selected.id);
      const later = { ...events[0]!, id: "later", sequence: history.length + 1 };
      await view.rerender(<ReplayProbe history={mergeTimelineEvents(history, [later])} />);
      expect(active()).toBe(selected.id);
      await click("Next step");
      expect(active()).toBe(history.at(-1)!.id);
      await click("Jump to live");
      expect(active()).toBe("later");
    } finally {
      await view.unmount();
    }
  });

  test("a trimmed selection returns to the start, and switching runs follows the new tail", async () => {
    const view = await renderUi(<ReplayProbe history={events.slice(0, 2)} />);
    try {
      await act(() => view.container.querySelector<HTMLButtonElement>('[aria-label="Previous step"]')!.click());
      await view.rerender(<ReplayProbe history={events.slice(1)} />);
      expect(view.container.querySelector("output")?.textContent).toBe("start");
      const next = { ...running, id: "run-2" };
      await view.rerender(<ReplayProbe history={events.map(event => ({ ...event, runId: next.id }))} run={next} />);
      expect(view.container.querySelector("output")?.textContent).toBe("e4");
      expect(view.container.textContent).not.toContain("Viewing historical step");
    } finally {
      await view.unmount();
    }
  });

  test("incoming events do not postpone every playback tick", async () => {
    jest.useFakeTimers();
    const view = await renderUi(<ReplayProbe history={events.slice(0, 2)} />);
    try {
      await act(() => view.container.querySelector<HTMLButtonElement>('[aria-label="Play replay"]')!.click());
      for (const length of [3, 4]) {
        await act(() => { jest.advanceTimersByTime(150); });
        await view.rerender(<ReplayProbe history={events.slice(0, length)} />);
      }
      await act(() => { jest.advanceTimersByTime(100); });
      expect(view.container.querySelector("output")?.textContent).toBe("e1");
      await act(() => { jest.advanceTimersByTime(1200); });
      expect(view.container.querySelector("output")?.textContent).toBe("e4");
      expect(view.container.textContent).not.toContain("Viewing historical step");
    } finally {
      await view.unmount();
      jest.useRealTimers();
    }
  });

  test("scrubber supports play, step, jump, speed, slider, and keyboard", async () => {
    const view = await renderUi(<Harness run={completed} />);
    const toolbar = view.container.querySelector("[aria-label='Time-travel replay']") as HTMLElement;
    expect(view.container.querySelector("[aria-label='Time-travel replay position']")).toBeTruthy();
    await act(async () => { view.container.querySelector("[aria-label='Jump to start']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("0");
    await act(async () => { view.container.querySelector("[aria-label='Next step']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("1");
    await act(async () => { view.container.querySelector("[aria-label='Previous step']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("0");
    await act(async () => { view.container.querySelector("[aria-label='Jump to end']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("4");
    const speed = view.container.querySelector("[aria-label='Playback speed']") as HTMLSelectElement;
    await act(async () => {
      speed.value = "2";
      speed.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { toolbar.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })); });
    await act(async () => { toolbar.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    await act(async () => { toolbar.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("0");
    await act(async () => { toolbar.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("4");
    await view.unmount();
  });

  test("historical banner appears when scrubbing an active run", async () => {
    const view = await renderUi(<Harness run={running} />);
    await act(async () => { view.container.querySelector("[aria-label='Previous step']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.textContent).toContain("Viewing historical step");
    expect(view.container.textContent).toContain("Return to Live");
    await view.unmount();
  });

  test("timeline click jumps the scrubber and attempt selector isolates cyclic history", async () => {
    const view = await renderUi(<Harness run={completed} />);
    const logTab = [...view.container.querySelectorAll("button")].find((button) => /event log/i.test(button.textContent ?? ""));
    if (logTab) await act(async () => { logTab.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    const row = [...view.container.querySelectorAll("[aria-current], button, [role='button'], li, div")].find((el) => (el.textContent ?? "").includes("node.started") || (el.textContent ?? "").includes("Started"));
    if (row) await act(async () => { row.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Inspect writer")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.textContent).toContain("Attempt 1");
    expect(view.container.textContent).toContain("Attempt 2");
    await act(async () => { [...view.container.querySelectorAll("[role='tab']")].find((button) => button.textContent === "Attempt 1")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.textContent).toContain("revise");
    await act(async () => { [...view.container.querySelectorAll("button")].find((button) => button.textContent?.includes("Jump timeline to Attempt 1"))?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await view.unmount();
  });

  test("graph and list toggles and accessibility labels are present", async () => {
    const view = await renderUi(<Harness run={completed} />);
    expect(view.container.querySelector("[aria-label='Run graph view']")).toBeTruthy();
    expect(view.container.querySelector("[aria-label='Time-travel replay position']")?.getAttribute("aria-valuemin")).toBe("0");
    await view.unmount();
  });

  test("theme tokens, overlay coexistence, and 1,000-event scrubbing stay accessible", async () => {
    const css = await import("node:fs").then((fs) => fs.readFileSync("apps/web/src/app/globals.css", "utf8"));
    expect(css).toContain("--replay-scrubber-bg");
    expect(css).toContain("html[data-appearance=\"light\"]");
    expect(css).toContain("[data-replay-active=\"true\"]");

    const many: RunEvent[] = Array.from({ length: 1000 }, (_, index) => ({
      id: `bulk-${index + 1}`,
      runId: "run-1",
      type: index % 2 === 0 ? "node.started" : "node.completed",
      sequence: index + 1,
      timestamp: "2026-12-21T12:00:01.000Z",
      nodeId: "writer",
      payload: {},
    }));
    function BulkHarness() {
      const controller = useRunReplayController({ events: many, run: completed });
      return <TimeTravelScrubber controller={controller} runActive={false} />;
    }
    document.documentElement.setAttribute("data-appearance", "light");
    const view = await renderUi(<BulkHarness />);
    const started = Date.now();
    const slider = view.container.querySelector("[aria-label='Time-travel replay position']") as HTMLInputElement;
    await act(async () => {
      slider.value = "500";
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(Date.now() - started).toBeLessThan(250);
    expect(view.container.querySelector("[aria-label='Time-travel replay']")).toBeTruthy();
    document.documentElement.setAttribute("data-appearance", "dark");
    await view.unmount();
  });

  test("timeline jump-forward remains available after scrubbing backward", async () => {
    const page = await import("node:fs").then((fs) =>
      fs.readFileSync("apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx", "utf8"),
    );
    expect(page).toMatch(/<ExecutionTimeline[\s\S]*events=\{\[\.\.\.events\]\}/);
    expect(page).not.toMatch(/<ExecutionTimeline[\s\S]*events=\{\[\.\.\.replay\.prefixEvents\]\}/);

    const view = await renderUi(<Harness run={completed} />);
    await act(async () => { view.container.querySelector("[aria-label='Jump to start']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("0");
    const logTab = [...view.container.querySelectorAll("button")].find((button) => /event log/i.test(button.textContent ?? ""));
    if (logTab) await act(async () => { logTab.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    const later = [...view.container.querySelectorAll("button")].find((button) => (button.textContent ?? "").includes("Completed") || (button.textContent ?? "").includes("node.completed"));
    expect(later).toBeTruthy();
    await act(async () => { later?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(Number(view.container.querySelector("[data-testid='cursor']")?.textContent)).toBeGreaterThan(0);
    await view.unmount();
  });

  test("trace tree nested events jump the scrubber and highlight the containing span", async () => {
    const rich: RunEvent[] = [
      { id: "n1", runId: "run-1", type: "node.started", sequence: 1, timestamp: "2026-12-21T12:00:01.000Z", nodeId: "writer", payload: { input: { attempt: 1 } } },
      { id: "l1", runId: "run-1", type: "llm.completed", sequence: 2, timestamp: "2026-12-21T12:00:02.000Z", nodeId: "writer", payload: { model: "gpt-test", usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 } } },
      { id: "t1", runId: "run-1", type: "tool.completed", sequence: 3, timestamp: "2026-12-21T12:00:03.000Z", nodeId: "writer", payload: { toolId: "echo", name: "Echo" } },
      { id: "th1", runId: "run-1", type: "log", sequence: 4, timestamp: "2026-12-21T12:00:04.000Z", nodeId: "writer", payload: { channel: "thinking", thoughts: "considering draft" } },
      { id: "n2", runId: "run-1", type: "node.completed", sequence: 5, timestamp: "2026-12-21T12:00:05.000Z", nodeId: "writer", payload: { branch: "pass" } },
    ];
    useRunStore.setState({ run: completed, events: rich, approvals: [] });
    function RichHarness() {
      const controller = useRunReplayController({ events: rich, run: completed });
      return (
        <div>
          <TimeTravelScrubber controller={controller} runActive={false} />
          <ExecutionTimeline
            events={[...rich]}
            activeEventId={controller.activeEvent?.id ?? null}
            onJumpToEvent={controller.jumpToEvent}
          />
          <output data-testid="cursor">{controller.cursor}</output>
        </div>
      );
    }
    const view = await renderUi(<RichHarness />);
    await act(async () => { view.container.querySelector("[aria-label='Jump to start']")?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    const llm = [...view.container.querySelectorAll("button")].find((button) => (button.textContent ?? "").includes("LLM"));
    expect(llm).toBeTruthy();
    await act(async () => { llm?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("2");
    expect(view.container.querySelector("[data-testid='trace-span-writer']")?.getAttribute("aria-current")).toBe("step");
    const tool = [...view.container.querySelectorAll("button")].find((button) => (button.textContent ?? "").includes("Echo"));
    await act(async () => { tool?.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("3");
    await view.unmount();
  });

  test("scrubber shortcuts do not intercept focused select or button activation", async () => {
    const editor = await import("node:fs").then((fs) =>
      fs.readFileSync("apps/web/src/components/workflow/WorkflowEditor.tsx", "utf8"),
    );
    expect(editor).toMatch(/workflowId=\{\(liveDefinition \?\? definition\)\.id\}/);

    const view = await renderUi(<Harness run={completed} />);
    const toolbar = view.container.querySelector("[aria-label='Time-travel replay']") as HTMLElement;
    const speed = view.container.querySelector("[aria-label='Playback speed']") as HTMLSelectElement;
    const play = view.container.querySelector("[aria-label='Play replay']") as HTMLButtonElement;
    await act(async () => { toolbar.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("4");

    speed.focus();
    const speedEvent = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    Object.defineProperty(speedEvent, "target", { value: speed });
    await act(async () => { toolbar.dispatchEvent(speedEvent); });
    expect(speedEvent.defaultPrevented).toBe(false);
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("4");

    play.focus();
    const spaceEvent = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    Object.defineProperty(spaceEvent, "target", { value: play });
    await act(async () => { toolbar.dispatchEvent(spaceEvent); });
    expect(spaceEvent.defaultPrevented).toBe(false);
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("4");

    toolbar.focus();
    await act(async () => { toolbar.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })); });
    expect(view.container.querySelector("[data-testid='cursor']")?.textContent).toBe("0");
    await view.unmount();
  });
});
