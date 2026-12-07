/** @jest-environment jsdom */
import React from "react";
import { createResultEnvelope, type DeliveryOutcome, type Run, type RunEvent } from "@multi-agent/types";
import { renderUi } from "./renderUi";
import { applyTerminalEvent } from "../apps/web/src/lib/runTimeline";
import {
  notifyLiveDeliveryOutcome,
  resetDeliveryNotificationsForTests,
} from "../apps/web/src/lib/runDeliveryOutcome";
import { useToastStore } from "../apps/web/src/store/useToastStore";
import { RunDeliveryBadge, RunDeliveryOutcomeBanner } from "../apps/web/src/components/runs/RunDeliveryOutcomeBanner";
import { useRunStore } from "../apps/web/src/store/useRunStore";

const mockStreamHandlers: Array<{
  onEvent: (event: RunEvent) => void;
  onEvents?: (events: RunEvent[]) => void;
  onStatus?: (status: string) => void;
}> = [];

jest.mock("../apps/web/src/services/runEventStream", () => ({
  createRunEventStream: jest.fn((_runId: string, handlers: any) => {
    mockStreamHandlers.push(handlers);
    return { close: jest.fn() };
  }),
}));

const mockGetRun = jest.fn();
const mockGetApprovals = jest.fn();
const mockGetRunEvents = jest.fn();

jest.mock("../apps/web/src/services/runService", () => ({
  runService: {
    getRun: (...args: any[]) => mockGetRun(...args),
    getApprovals: (...args: any[]) => mockGetApprovals(...args),
    getRunEvents: (...args: any[]) => mockGetRunEvents(...args),
    getRunDefinition: jest.fn(async () => ({ workflow: { nodes: [], edges: [] } })),
  },
}));

const NEEDS_REVIEW_DELIVERY: DeliveryOutcome = {
  status: "needs_review",
  code: "DOCS_SKIPPED_REVIEW",
  summary: "نیاز به بازبینی · صفحات منتشر نشدند",
  reason: "Isolated Fumadocs build failed.",
  issues: ["Isolated Fumadocs build failed.", "Reviewer requested clearer examples."],
  nextAction: "ایرادهای بازبینی یا اعتبارسنجی را بررسی و برطرف کنید و سپس اجرا را دوباره انجام دهید.",
  items: [
    {
      id: "scenario-geofences",
      label: "scenario-geofences",
      status: "skipped_review",
      path: "content/docs/scenario-geofences/index.mdx",
    },
  ],
  counts: { delivered: 0, notDelivered: 1, total: 1 },
};

beforeEach(() => {
  mockStreamHandlers.length = 0;
  mockGetRun.mockReset();
  mockGetApprovals.mockReset();
  mockGetRunEvents.mockReset();
  resetDeliveryNotificationsForTests();
  useToastStore.setState({ toasts: [] });
  useRunStore.getState().clear();
});

describe("DeliveryOutcome timeline & live notification deduplication", () => {
  it("applyTerminalEvent attaches deliveryOutcome from run.completed onto run.result.delivery", () => {
    const running: Run = {
      id: "run-mxcsm2dg-9ljx1z",
      workflowId: "wf-1",
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      metadata: {},
    };
    const completedEvent: RunEvent = {
      id: "ev-9",
      runId: running.id,
      type: "run.completed",
      timestamp: "2026-01-01T00:01:00.000Z",
      sequence: 9,
      payload: {
        output: { status: "needs_review" },
        resultStatus: "success",
        deliveryOutcome: NEEDS_REVIEW_DELIVERY,
      },
    };
    const next = applyTerminalEvent(running, completedEvent);
    expect(next.status).toBe("completed");
    expect(next.result?.delivery).toEqual(NEEDS_REVIEW_DELIVERY);
  });

  it("emits a single live warning toast on completion and never repeats on replay, reconnect, or refresh", async () => {
    const runId = "run-live-1";
    const runningSnapshot: Run = {
      id: runId,
      workflowId: "wf-1",
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      metadata: {},
    };
    mockGetRun.mockResolvedValue(runningSnapshot);
    mockGetApprovals.mockResolvedValue([]);
    mockGetRunEvents.mockResolvedValue([]);

    await useRunStore.getState().load(runId);
    const close1 = useRunStore.getState().attach(runId);

    const completionEvent: RunEvent = {
      id: "ev-complete",
      runId,
      type: "run.completed",
      timestamp: "2026-01-01T00:02:00.000Z",
      sequence: 5,
      payload: {
        output: { status: "needs_review" },
        resultStatus: "success",
        deliveryOutcome: NEEDS_REVIEW_DELIVERY,
      },
    };

    // Live arrival -> 1 warning toast
    mockStreamHandlers[0]!.onEvents?.([completionEvent]);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0]!.variant).toBe("warning");
    expect(useToastStore.getState().toasts[0]!.message).toContain("نیاز به بازبینی · صفحات منتشر نشدند");
    expect(useToastStore.getState().toasts[0]!.message).toContain("Isolated Fumadocs build failed.");

    // Event replay on same stream -> still 1 toast
    mockStreamHandlers[0]!.onEvents?.([completionEvent]);
    expect(useToastStore.getState().toasts).toHaveLength(1);

    // Reconnect and replay -> still 1 toast
    close1();
    const close2 = useRunStore.getState().attach(runId);
    mockStreamHandlers[1]!.onEvents?.([{ ...completionEvent, id: "ev-complete-replayed", sequence: 6 }]);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    close2();

    // Refresh / direct load of already-completed run -> retains deliveryOutcome and does NOT toast again
    mockGetRun.mockResolvedValue({
      ...runningSnapshot,
      status: "completed",
      completedAt: "2026-01-01T00:02:00.000Z",
      result: createResultEnvelope("success", { delivery: NEEDS_REVIEW_DELIVERY }),
    });
    mockGetRunEvents.mockResolvedValue([completionEvent]);
    await useRunStore.getState().load(runId);
    expect(useRunStore.getState().run?.status).toBe("completed");
    expect(useRunStore.getState().run?.result?.delivery).toEqual(NEEDS_REVIEW_DELIVERY);
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  it("does not emit toast for normal delivered outcome", () => {
    const fired = notifyLiveDeliveryOutcome("run-ok-1", {
      status: "delivered",
      summary: "مستندات با موفقیت منتشر شد",
    });
    expect(fired).toBe(false);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});

describe("RunDeliveryOutcomeBanner & RunDeliveryBadge UI", () => {
  it("renders persistent badge, reason, unpublished pages, next action, and technical execution status", async () => {
    const view = await renderUi(
      <div>
        <RunDeliveryBadge outcome={NEEDS_REVIEW_DELIVERY} />
        <RunDeliveryOutcomeBanner outcome={NEEDS_REVIEW_DELIVERY} executionStatus="completed" />
      </div>,
    );
    const text = view.container.textContent ?? "";
    expect(text).toContain("نیاز به بازبینی · صفحات منتشر نشدند");
    expect(text).toContain("Isolated Fumadocs build failed.");
    expect(text).toContain("Reviewer requested clearer examples.");
    expect(text).toContain("scenario-geofences");
    expect(text).toContain("skipped_review");
    expect(text).toContain("Execution: completed");
    expect(text).toContain("Next action:");
    await view.unmount();
  });
});
