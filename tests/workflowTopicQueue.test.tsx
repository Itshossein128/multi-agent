/** @jest-environment jsdom */
import React, { act } from "react";
import { renderUi } from "./renderUi";
import { TopicQueue } from "../apps/web/src/components/workflow/TopicQueue";

const mockQueue = jest.fn();
jest.mock("../apps/web/src/services/runService", () => ({
  runService: { topicQueue: (...args: unknown[]) => mockQueue(...args) },
}));
jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => "/o/test" + path,
}));

const saved = { id: "batch", scope: "all", topics: ["first", "second"], existing: 3, receipts: [], status: "ready" };
beforeEach(() => {
  mockQueue.mockReset();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
});

async function click(container: HTMLElement, text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent === text);
  expect(button).toBeDefined();
  await act(async () => { button!.click(); });
}

test("only sends commands, allows closing during execution and restores server progress", async () => {
  const running = { ...saved, status: "running", runId: "run1" };
  mockQueue.mockResolvedValueOnce(null).mockResolvedValueOnce(saved).mockResolvedValueOnce(running)
    .mockResolvedValueOnce({ ...running, runId: "run2", receipts: [{ topic: "first", id: "run1", status: "needs_review" }] });
  const ui = await renderUi(<TopicQueue workflowId="wf" disabled={false} />);
  try {
    await click(ui.container, "Batch");
    await click(ui.container, "Preview");
    await click(ui.container, "Run 2 topics");
    expect(mockQueue.mock.calls[2]).toEqual(["wf", { action: "start", id: "batch" }]);
    await act(async () => { ui.container.querySelector<HTMLButtonElement>('[aria-label="Close queue"]')!.click(); });
    expect(ui.container.querySelector("dialog")!.open).toBe(false);
    expect(mockQueue).toHaveBeenCalledTimes(3);
    await click(ui.container, "Batch");
    expect(ui.container.textContent).toContain("1 of 2 processed");
    expect(ui.container.textContent).toContain("1 needs review");
    expect(ui.container.querySelector('a[href="/o/test/runs/run2"]')).toBeTruthy();
  } finally { await ui.unmount(); }
});

test("pause and resume address the persisted batch", async () => {
  mockQueue.mockResolvedValueOnce({ ...saved, status: "running" })
    .mockResolvedValueOnce({ ...saved, status: "paused" })
    .mockResolvedValueOnce({ ...saved, status: "running" });
  const ui = await renderUi(<TopicQueue workflowId="wf" disabled={false} />);
  try {
    await click(ui.container, "Batch");
    await click(ui.container, "Pause after this topic");
    await click(ui.container, "Resume 2 topics");
    expect(mockQueue.mock.calls.slice(1)).toEqual([
      ["wf", { action: "pause", id: "batch" }], ["wf", { action: "resume", id: "batch" }],
    ]);
  } finally { await ui.unmount(); }
});

