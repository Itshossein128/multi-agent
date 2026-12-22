/** @jest-environment jsdom */
import React, { useState } from "react";
import { act } from "react";
import { createNode, type Run, type RunCheckpointEntry } from "@multi-agent/types";
import { renderUi } from "./renderUi";
import { ForkFromCheckpointDialog } from "../apps/web/src/components/workflow/live/ForkFromCheckpointDialog";
import { ForkLineageBadge } from "../apps/web/src/components/runs/ForkLineageBadge";
import { NodeExecutionInspector } from "../apps/web/src/components/workflow/live/NodeExecutionInspector";
import { useRunStore } from "../apps/web/src/store/useRunStore";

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

  test("inspector opens fail-closed recovery when checkpoints are missing or incompatible", async () => {
    useRunStore.setState({ run, events: [], approvals: [] });
    const onRestart = jest.fn();
    const onTest = jest.fn();
    const missing = await renderUi(
      <NodeExecutionInspector
        nodeId={node.id}
        node={node}
        onClose={() => undefined}
        forkEligible
        checkpoints={[]}
        onRestartFromStart={onRestart}
        onTestThisStep={onTest}
      />,
    );
    expect(missing.container.textContent).toContain("No persisted checkpoint is available for this step.");
    await act(async () => {
      [...missing.container.querySelectorAll("button")].find((button) => button.textContent === "Restart from start")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      [...missing.container.querySelectorAll("button")].find((button) => button.textContent === "Test this step")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onRestart).toHaveBeenCalled();
    expect(onTest).toHaveBeenCalledWith(node.id);
    await missing.unmount();

    const incompatible = await renderUi(
      <NodeExecutionInspector
        nodeId={node.id}
        node={node}
        onClose={() => undefined}
        forkEligible
        checkpoints={[{ ...checkpoint, compatible: false, incompatibilityMessage: "Incoming connections around this fork step changed." }]}
        onRestartFromStart={onRestart}
        onTestThisStep={onTest}
      />,
    );
    expect(incompatible.container.textContent).toContain("Incoming connections around this fork step changed.");
    expect([...incompatible.container.querySelectorAll("button")].some((button) => button.textContent === "Restart from start")).toBe(true);
    expect([...incompatible.container.querySelectorAll("button")].some((button) => button.textContent === "Test this step")).toBe(true);
    await incompatible.unmount();
  });

  test("restart from start is offered for completed runs and attaches the restarted run", async () => {
    const page = await import("node:fs").then((fs) =>
      fs.readFileSync("apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx", "utf8"),
    );
    const editor = await import("node:fs").then((fs) =>
      fs.readFileSync("apps/web/src/components/workflow/WorkflowEditor.tsx", "utf8"),
    );
    expect(page).toMatch(/run\?\.status === "completed"[\s\S]{0,1200}Restart from start|Restart from start[\s\S]{0,400}completed/);
    expect(editor).toMatch(/retryRun\([^)]*"restart"\)[\s\S]{0,200}enterLive|enterLive[\s\S]{0,200}retryRun/);
  });

  test("fork dialog resets override, mode, and error when checkpoint or node changes", async () => {
    const secondNode = createNode("agent", { x: 1, y: 0 }, { agentId: "a2", label: "Writer" });
    const secondCheckpoint: RunCheckpointEntry = {
      ...checkpoint,
      checkpointId: "ckpt-2",
      nodeId: secondNode.id,
      nodeLabel: "Writer",
      entryInputPreview: { draft: "next" },
    };
    function Switcher() {
      const [current, setCurrent] = useState({ node, checkpoint, attempt: 1 });
      return (
        <div>
          <button type="button" onClick={() => setCurrent({ node: secondNode, checkpoint: secondCheckpoint, attempt: 2 })}>Switch checkpoint</button>
          <ForkFromCheckpointDialog
            open
            run={run}
            node={current.node}
            attempt={current.attempt}
            checkpoint={current.checkpoint}
            onClose={() => undefined}
            onForked={() => undefined}
            onRestartFromStart={() => undefined}
            onTestThisStep={() => undefined}
          />
        </div>
      );
    }
    mockFork.mockRejectedValueOnce(new Error("Entry payload override failed the step contract."));
    const view = await renderUi(<Switcher />);
    await act(async () => {
      [...view.container.querySelectorAll("input")].find((input) => input.parentElement?.textContent?.includes("Override entry payload"))
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const textarea = view.container.querySelector("[aria-label='Entry payload override']") as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = "{ \"draft\": \"edited\" }";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Launch fork")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.textContent).toContain("Entry payload override failed the step contract.");
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Switch checkpoint")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.textContent).not.toContain("Entry payload override failed the step contract.");
    expect(view.container.textContent).toContain("next");
    expect(view.container.querySelector("[aria-label='Entry payload override']")).toBeNull();
    await view.unmount();
  });
});
