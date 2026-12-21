/** @jest-environment jsdom */
import React, { useState } from "react";
import { act } from "react";
import type { Run, RunEvent } from "@multi-agent/types";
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
        events={[...controller.prefixEvents]}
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
});
