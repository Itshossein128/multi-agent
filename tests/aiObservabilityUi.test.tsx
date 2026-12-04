/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createAgentRecord, type RunEvent } from "@multi-agent/types";
import { ExecutionTimeline } from "../apps/web/src/components/runs/ExecutionTimeline";
import { AgentBackendPanel } from "../apps/web/src/components/agents/AgentBackendPanel";
import { AgentTestPanel } from "../apps/web/src/components/agents/AgentTestPanel";
import { renderUi, setSelectValue } from "./renderUi";

function makeEvent(
  sequence: number,
  type: RunEvent["type"],
  payload: Record<string, unknown>,
  nodeId?: string,
): RunEvent {
  return {
    id: `ev-${sequence}`,
    runId: "run-trace-1",
    sequence,
    type,
    timestamp: new Date(Date.parse("2026-12-04T12:00:00.000Z") + sequence * 400).toISOString(),
    ...(nodeId ? { nodeId } : {}),
    payload,
  };
}

describe("AI Observability & Agent UX", () => {
  test("ExecutionTimeline renders Trace Tree with nested LLM tokens & tool calls and toggles to Event Log", async () => {
    const events: RunEvent[] = [
      makeEvent(1, "node.started", { nodeId: "agent-researcher", label: "Researcher" }, "agent-researcher"),
      makeEvent(2, "tool.started", { toolName: "github:search_issues", arguments: { q: "mcp" } }, "agent-researcher"),
      makeEvent(3, "tool.completed", { toolName: "github:search_issues", durationMs: 240, output: { count: 3 } }, "agent-researcher"),
      makeEvent(
        4,
        "llm.completed",
        { model: "gpt-4o", durationMs: 650, usage: { input_tokens: 300, output_tokens: 120, total_tokens: 420 } },
        "agent-researcher",
      ),
      makeEvent(5, "node.completed", { nodeId: "agent-researcher" }, "agent-researcher"),
    ];

    const view = await renderUi(<ExecutionTimeline events={events} />);
    const text = view.container.textContent ?? "";
    expect(text).toMatch(/Trace tree/i);
    expect(text).toMatch(/Event log/i);
    expect(text).toContain("github:search_issues");
    expect(text).toContain("420");

    // Toggle to Event log view
    const logBtn = Array.from(view.container.querySelectorAll("button")).find((btn) =>
      /Event log/i.test(btn.textContent ?? ""),
    )!;
    await act(async () => {
      logBtn.click();
    });
    const logText = view.container.textContent ?? "";
    expect(logText).toContain("Showing 5 of 5 events");
    expect(logText).toContain("Tool Started");
    await view.unmount();
  });

  test("AgentBackendPanel exposes executionMode, maxToolSteps, and strips blank lines from CLI args", async () => {
    const onChange = jest.fn();
    const onModeChange = jest.fn();
    const onStepsChange = jest.fn();
    const agent = createAgentRecord({ name: "Coder", model: "gpt-4o" });

    const view = await renderUi(
      <AgentBackendPanel
        backend={agent.backend}
        executionMode="react"
        maxToolSteps={6}
        onChange={onChange}
        onExecutionModeChange={onModeChange}
        onMaxToolStepsChange={onStepsChange}
      />,
    );

    const modeSelect = view.container.querySelector<HTMLSelectElement>(
      'select[aria-label="Execution mode"]',
    );
    expect(modeSelect).toBeTruthy();
    expect(modeSelect!.value).toBe("react");
    await setSelectValue(modeSelect!, "single_turn");
    expect(onModeChange).toHaveBeenCalledWith("single_turn");

    const stepsInput = view.container.querySelector<HTMLInputElement>(
      'input[aria-label="Max tool steps"]',
    );
    expect(stepsInput).toBeTruthy();
    expect(stepsInput!.value).toBe("6");

    // Verify CLI args strips trailing blank lines
    await view.rerender(
      <AgentBackendPanel
        backend={{ type: "cli", provider: "codex", executable: "codex", args: ["exec"] }}
        onChange={onChange}
      />,
    );
    const argsTextarea = view.container.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(argsTextarea, "exec\n\n--full-auto\n   \n");
    await act(async () => {
      argsTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      argsTextarea.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const lastCall = onChange.mock.calls.at(-1)?.[0];
    expect(lastCall?.args).toEqual(["exec", "--full-auto"]);
    await view.unmount();
  });

  test("AgentTestPanel defaults to friendly Prompt mode with Raw JSON toggle", async () => {
    const agent = createAgentRecord({ name: "Helper", model: "gpt-4o" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = await renderUi(
      <QueryClientProvider client={queryClient}>
        <AgentTestPanel agent={agent} dirty={false} />
      </QueryClientProvider>,
    );
    const text = view.container.textContent ?? "";
    expect(text).toMatch(/Prompt/i);
    expect(text).toMatch(/Raw JSON/i);
    await view.unmount();
  });
});
