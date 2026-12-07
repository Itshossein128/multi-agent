/** @jest-environment jsdom */
import React, { act } from "react";
import { renderUi } from "./renderUi";
import { IOPortalForm } from "../apps/web/src/components/workflow/properties/NodeForms";
import { EditorToolbar } from "../apps/web/src/components/workflow/EditorToolbar";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";
import { resolveInputNodeFormatConfig, parseWorkflowRunInput } from "../apps/web/src/lib/workflowRunInput";
import type { WorkflowNode } from "@multi-agent/types";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/pga${path}`,
}));
jest.mock("@xyflow/react", () => ({
  useReactFlow: () => ({ zoomIn: jest.fn(), zoomOut: jest.fn(), fitView: jest.fn() }),
}));
const mockStartRun = jest.fn(async (..._args: any[]) => ({ runId: "run-test-1" }));
jest.mock("../apps/web/src/services/runService", () => ({
  runService: { startRun: (...args: any[]) => mockStartRun(...args) },
}));

function makeInputNode(config: Record<string, unknown> = {}): WorkflowNode & { type: "input" } {
  return {
    id: "pga-docs-input",
    type: "input",
    position: { x: 0, y: 0 },
    config: { inputKey: "input", description: "", ...config },
  } as WorkflowNode & { type: "input" };
}

beforeEach(() => {
  mockStartRun.mockClear();
});

describe("Input node format configuration & UI/UX", () => {
  it("defaults legacy input nodes to accepting both Text and JSON", () => {
    const resolved = resolveInputNodeFormatConfig({ nodes: [makeInputNode()] });
    expect(resolved.acceptedFormats).toBe("both");
    expect(resolved.defaultFormat).toBe("text");
    expect(resolved.inputKey).toBe("input");
    expect(parseWorkflowRunInput("hello", "text", { inputKey: "query" })).toEqual({ query: "hello" });
  });

  it("IOPortalForm lets authors switch between Text, JSON, and Text & JSON and configure defaults", async () => {
    const inputNode = makeInputNode({ acceptedFormats: "both", defaultFormat: "text" });
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition: {
        ...useWorkflowStore.getInitialState().definition,
        nodes: [inputNode],
      },
    });

    const view = await renderUi(<IOPortalForm node={inputNode} />);
    const radios = [...view.container.querySelectorAll('[role="radio"]')];
    const textBtn = radios.find((el) => el.textContent?.includes("Text") && !el.textContent?.includes("JSON")) as HTMLButtonElement;
    const jsonBtn = radios.find((el) => el.textContent === "JSON") as HTMLButtonElement;
    const bothBtn = radios.find((el) => el.textContent?.includes("Text & JSON")) as HTMLButtonElement;

    expect(textBtn).toBeTruthy();
    expect(jsonBtn).toBeTruthy();
    expect(bothBtn).toBeTruthy();
    expect(bothBtn.getAttribute("aria-checked")).toBe("true");

    // Switch to JSON-only
    await act(async () => jsonBtn.click());
    const updatedJson = useWorkflowStore.getState().definition.nodes[0]!.config as Record<string, unknown>;
    expect(updatedJson.acceptedFormats).toBe("json");
    expect(updatedJson.defaultFormat).toBe("json");

    // Switch to Text-only
    await act(async () => textBtn.click());
    const updatedText = useWorkflowStore.getState().definition.nodes[0]!.config as Record<string, unknown>;
    expect(updatedText.acceptedFormats).toBe("text");
    expect(updatedText.defaultFormat).toBe("text");

    await view.unmount();
  });

  it("EditorToolbar respects Input node format settings, supports segmented Text/JSON toggle, sample insertion, and custom inputKey", async () => {
    const inputNode = makeInputNode({
      inputKey: "request",
      acceptedFormats: "both",
      defaultFormat: "json",
      jsonSample: '{\n  "topic": "scenario-geofences"\n}',
      textPlaceholder: "مثلاً راهنمای صفحه geofences",
    });
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      loadState: "ready",
      issues: [],
      definition: {
        ...useWorkflowStore.getInitialState().definition,
        id: "wf-pga-scenario-documentation",
        nodes: [inputNode],
      },
    });

    const view = await renderUi(<EditorToolbar />);
    // Default mode should follow inputNode.defaultFormat === "json"
    const jsonRadio = view.container.querySelector('[role="radio"][aria-checked="true"]');
    expect(jsonRadio?.textContent).toContain("JSON");

    // Expand editor and click "Use sample"
    const expandBtn = view.container.querySelector('[aria-label="Expand run input editor"]') as HTMLButtonElement;
    await act(async () => expandBtn.click());
    const useSampleBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Use sample") as HTMLButtonElement;
    expect(useSampleBtn).toBeTruthy();
    await act(async () => useSampleBtn.click());

    // Run in JSON mode -> sends parsed JSON object
    const runBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Run") as HTMLButtonElement;
    await act(async () => runBtn.click());
    expect(mockStartRun).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      { topic: "scenario-geofences" },
      undefined,
      expect.anything(),
    );

    // Switch to Text mode -> wraps under custom inputKey ("request")
    const textRadio = [...view.container.querySelectorAll('[role="radio"]')].find((b) => b.textContent?.includes("Text")) as HTMLButtonElement;
    await act(async () => textRadio.click());
    const inlineInput = view.container.querySelector('input[aria-label="Run input"]') as HTMLInputElement;
    expect(inlineInput.placeholder).toBe("مثلاً راهنمای صفحه geofences");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(inlineInput, "مستند صفحه geofences");
      inlineInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => runBtn.click());
    expect(mockStartRun).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      { request: "مستند صفحه geofences" },
      undefined,
      expect.anything(),
    );

    await view.unmount();
  });

  it("EditorToolbar locks format pill when Input node restricts to Text-only", async () => {
    const inputNode = makeInputNode({ acceptedFormats: "text", defaultFormat: "text" });
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      loadState: "ready",
      issues: [],
      definition: {
        ...useWorkflowStore.getInitialState().definition,
        id: "wf-text-only",
        nodes: [inputNode],
      },
    });
    const view = await renderUi(<EditorToolbar />);
    expect(view.container.querySelector('[role="radiogroup"][aria-label="Run input format"]')).toBeNull();
    expect(view.container.textContent).toContain("Text");
    await view.unmount();
  });
});
