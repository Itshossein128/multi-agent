/**
 * @jest-environment jsdom
 */
import { act, useState } from "react";
import type { AgentBackend } from "@multi-agent/types";
import { AgentBackendPanel } from "../apps/web/src/components/agents/AgentBackendPanel";
import { renderUi } from "./renderUi";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function Wrapper({ initial }: { initial: AgentBackend }) {
  const [backend, setBackend] = useState<AgentBackend>(initial);
  return <AgentBackendPanel backend={backend} onChange={setBackend} />;
}

async function flushTimersAndMicrotasks(ms = 300) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
  });
}

describe("AgentBackendPanel discovery and manual override", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test("loads providers and models, displays Live badge, and Refresh sends refresh=true", async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/agents/capabilities")) {
        return jsonResponse({
          type: "cli",
          providers: [{ id: "agy", label: "Antigravity", backendType: "cli", available: true, source: "live" }],
        });
      }
      return jsonResponse({
        type: "cli",
        provider: "agy",
        source: "live",
        models: [{ id: "gemini-3-pro-high", label: "Gemini 3 Pro (High)", reasoningEfforts: ["high"], source: "live" }],
        reasoningEfforts: [{ value: "high", label: "High", source: "curated" }],
        message: null,
        fetchedAt: "2026-12-22T00:00:00.000Z",
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const view = await renderUi(<Wrapper initial={{ type: "cli", provider: "agy", model: "gemini-3-pro-high" }} />);
    await flushTimersAndMicrotasks(300);

    expect(view.container.textContent).toContain("Live");

    const refreshBtn = view.container.querySelector('button[aria-label="Refresh capabilities"]') as HTMLButtonElement | null;
    expect(refreshBtn).not.toBeNull();
    await act(async () => {
      refreshBtn!.click();
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
    });

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("refresh=true"))).toBe(true);

    await view.unmount();
  });

  test("shows curated fallback message and retains manual provider, model, and effort", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/agents/capabilities")) {
        return jsonResponse({ type: "cli", providers: [] });
      }
      return jsonResponse({
        type: "cli",
        provider: "my-custom-provider",
        source: "curated",
        models: [{ id: "auto", source: "curated" }],
        reasoningEfforts: [],
        message: "Authentication required on the server; showing curated defaults.",
        fetchedAt: "2026-12-22T00:00:00.000Z",
      });
    }) as unknown as typeof fetch;

    const view = await renderUi(
      <Wrapper
        initial={{
          type: "cli",
          provider: "my-custom-provider",
          model: "custom-model-v9",
          settings: { reasoningEffort: "ultra-1" },
        }}
      />,
    );
    await flushTimersAndMicrotasks(300);

    const msg = view.container.querySelector('[data-testid="capability-discovery-message"]');
    expect(msg?.textContent).toContain("Authentication required");

    const providerInput = view.container.querySelector('input[aria-label="Provider"]') as HTMLInputElement | null;
    const modelInput = view.container.querySelector('input[aria-label="Model"]') as HTMLInputElement | null;
    const effortInput = view.container.querySelector('input[aria-label="Reasoning effort"]') as HTMLInputElement | null;

    expect(providerInput?.value).toBe("my-custom-provider");
    expect(modelInput?.value).toBe("custom-model-v9");
    expect(effortInput?.value).toBe("ultra-1");
    expect(view.container.textContent).toContain("Manual");

    await view.unmount();
  });
});
