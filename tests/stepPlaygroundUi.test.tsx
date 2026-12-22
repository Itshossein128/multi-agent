/** @jest-environment jsdom */
import React from "react";
import { act } from "react";
import { createNode, type WorkflowNode } from "@multi-agent/types";
import { renderUi } from "./renderUi";
import { StepPlaygroundDrawer } from "../apps/web/src/components/workflow/playground/StepPlaygroundDrawer";

const mockRecent = jest.fn();
const mockTrial = jest.fn();

jest.mock("../apps/web/src/services/runService", () => ({
  runService: {
    getStepTrialRecentInput: (...args: unknown[]) => mockRecent(...args),
    runStepTrial: (...args: unknown[]) => mockTrial(...args),
  },
}));

function agentNode(): WorkflowNode {
  return createNode("agent", { x: 0, y: 0 }, { agentId: "agent-1", label: "Writer" });
}

describe("StepPlaygroundDrawer", () => {
  beforeEach(() => {
    mockRecent.mockReset();
    mockTrial.mockReset();
  });

  test("shows unsaved-edit actions, prefills input, and reuses recent run input", async () => {
    mockRecent.mockResolvedValue({ available: true, sourceRunId: "run-9", input: { topic: "from-run" } });
    const view = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={agentNode()} isWorkflowDirty onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    expect(view.container.textContent).toContain("Save Workflow First");
    expect(view.container.textContent).toContain("Run with Last Saved Settings");
    expect(view.container.querySelector("[aria-label='Step trial input']")).toBeTruthy();
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Run with Last Saved Settings")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Load input from recent run")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect((view.container.querySelector("[aria-label='Step trial input']") as HTMLTextAreaElement).value).toContain("from-run");
    await view.unmount();
  });

  test("shows confirmation disclosure, condition branch, contract diagnostics, and structural guidance", async () => {
    mockTrial.mockResolvedValueOnce({
      status: "confirmation_required",
      workflowId: "wf-1",
      nodeId: "n",
      nodeType: "agent",
      durationMs: 0,
      confirmed: false,
      requiredEffects: ["model_quota"],
      disclosure: "Confirm to execute a live trial.",
    });
    const view = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={agentNode()} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Run trial")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.textContent).toContain("Confirm to execute a live trial.");
    await view.unmount();

    mockTrial.mockResolvedValueOnce({
      status: "completed",
      workflowId: "wf-1",
      nodeId: "cond",
      nodeType: "condition",
      durationMs: 2,
      confirmed: false,
      requiredEffects: [],
      conditionDecision: { branch: "pass", usedFallback: false, targetNodeIds: ["out"], matchedRule: "pass == pass" },
    });
    const condition = createNode("condition", { x: 0, y: 0 });
    const conditionView = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={condition} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    await act(async () => {
      [...conditionView.container.querySelectorAll("button")].find((button) => button.textContent === "Run trial")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(conditionView.container.textContent).toContain("Branch: pass");
    await conditionView.unmount();

    mockTrial.mockRejectedValueOnce(Object.assign(new Error("Sample input failed the step contract."), { details: { diagnostics: [{ path: "topic" }] } }));
    const contractView = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={agentNode()} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    await act(async () => {
      [...contractView.container.querySelectorAll("button")].find((button) => button.textContent === "Run trial")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(contractView.container.textContent).toContain("Sample input failed the step contract.");
    await contractView.unmount();

    const split = createNode("parallel_split", { x: 0, y: 0 });
    const splitView = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={split} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    expect(splitView.container.textContent).toContain("cannot be tested independently");
    await splitView.unmount();
  });

  test("renders tool calls, full llm usage, and reused source run provenance", async () => {
    mockRecent.mockResolvedValue({ available: true, sourceRunId: "run-42", input: { topic: "reused" } });
    mockTrial.mockResolvedValue({
      status: "completed",
      workflowId: "wf-1",
      nodeId: "n",
      nodeType: "agent",
      durationMs: 18,
      confirmed: true,
      requiredEffects: ["model_quota"],
      output: { ok: true },
      llmUsage: { model: "gpt-test", promptTokens: 11, completionTokens: 7, totalTokens: 18, durationMs: 9 },
      toolCalls: [{ toolId: "echo", name: "Echo", status: "completed", durationMs: 3 }],
    });
    const view = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={agentNode()} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Load input from recent run")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.textContent).toContain("run-42");
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Run trial")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(view.container.textContent).toContain("Echo");
    expect(view.container.textContent).toContain("gpt-test");
    expect(view.container.textContent).toContain("11");
    expect(view.container.textContent).toContain("7");
    expect(view.container.textContent).toContain("18");
    await view.unmount();
  });

  test("aborts an in-flight trial when the drawer closes", async () => {
    let aborted = false;
    mockTrial.mockImplementation((_body: unknown, signal?: AbortSignal) => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("Aborted", "AbortError"));
      });
    }));
    const view = await renderUi(
      <StepPlaygroundDrawer open workflowId="wf-1" node={createNode("condition", { x: 0, y: 0 })} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    await act(async () => {
      [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Run trial")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await view.rerender(
      <StepPlaygroundDrawer open={false} workflowId="wf-1" node={createNode("condition", { x: 0, y: 0 })} isWorkflowDirty={false} onSaveWorkflow={async () => undefined} onClose={() => undefined} />,
    );
    expect(aborted).toBe(true);
    await view.unmount();
  });
});
