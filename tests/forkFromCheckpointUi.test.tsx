/** @jest-environment jsdom */
import React from "react";
import { act } from "react";
import { createNode, type Run, type RunCheckpointEntry } from "@multi-agent/types";
import { renderUi } from "./renderUi";
import { ForkFromCheckpointDialog } from "../apps/web/src/components/workflow/live/ForkFromCheckpointDialog";
import { ForkLineageBadge } from "../apps/web/src/components/runs/ForkLineageBadge";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/pga${path}`,
}));

const mockFork = jest.fn();
jest.mock("../apps/web/src/services/runService", () => ({
  runService: {
    forkRun: (...args: unknown[]) => mockFork(...args),
  },
}));

const run = { id: "run-parent", status: "completed", metadata: {} } as Run;
const node = createNode("agent", { x: 0, y: 0 }, { agentId: "a1", label: "Reviewer" });
const checkpoint: RunCheckpointEntry = {
  checkpointId: "ckpt-1",
  nodeId: node.id,
  nodeLabel: "Reviewer",
  nodeType: "agent",
  attempt: 1,
  step: 2,
  completedNodeIds: ["input"],
  compatible: true,
  entryInputPreview: { draft: "hello" },
};

describe("checkpoint fork UI", () => {
  beforeEach(() => mockFork.mockReset());

  test("dialog supports captured state, override, and contract errors", async () => {
    mockFork.mockRejectedValueOnce(new Error("Entry payload override failed the step contract."));
    const view = await renderUi(
      <ForkFromCheckpointDialog
        open
        run={run}
        node={node}
        attempt={1}
        checkpoint={checkpoint}
        onClose={() => undefined}
        onForked={() => undefined}
        onRestartFromStart={() => undefined}
        onTestThisStep={() => undefined}
      />,
    );
    expect(view.container.textContent).toContain("hello");
    await act(async () => {
      [...view.container.querySelectorAll("input")].find((input) => input.parentElement?.textContent?.includes("Override entry payload"))
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.querySelector("[aria-label='Entry payload override']")).toBeTruthy();
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Launch fork")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.textContent).toContain("Entry payload override failed the step contract.");
    await view.unmount();
  });

  test("fail-closed panel offers restart and test-this-step recovery", async () => {
    const onRestart = jest.fn();
    const onTest = jest.fn();
    const view = await renderUi(
      <ForkFromCheckpointDialog
        open
        run={run}
        node={node}
        attempt={1}
        checkpoint={{ ...checkpoint, compatible: false, incompatibilityMessage: "Incoming connections around this fork step changed." }}
        onClose={() => undefined}
        onForked={() => undefined}
        onRestartFromStart={onRestart}
        onTestThisStep={onTest}
      />,
    );
    expect(view.container.textContent).toContain("Incoming connections around this fork step changed.");
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Restart from start")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Test this step")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onRestart).toHaveBeenCalled();
    expect(onTest).toHaveBeenCalledWith(node.id);
    await view.unmount();
  });

  test("lineage badge links back to the parent run", async () => {
    const view = await renderUi(
      <ForkLineageBadge
        run={{
          metadata: { forkedAtNodeLabel: "Reviewer" },
          forkedFromRunId: "run-parent",
          forkedFromCheckpointId: "ckpt-1",
          forkedAtNodeId: node.id,
        }}
      />,
    );
    expect(view.container.textContent).toContain("Forked from Run run-parent at Reviewer");
    expect(view.container.querySelector("a")?.getAttribute("href")).toBe("/o/pga/runs/run-parent");
    await view.unmount();
  });
});
