/** @jest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createResultEnvelope, type DeliveryOutcome, type Run } from "@multi-agent/types";
import { renderUi } from "./renderUi";
import RunPage from "../apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page";
import RunsHistoryPage from "../apps/web/src/app/(authenticated)/o/[orgSlug]/runs/page";

const NEEDS_REVIEW: DeliveryOutcome = {
  status: "needs_review",
  code: "DOCS_SKIPPED_REVIEW",
  summary: "نیاز به بازبینی · صفحات منتشر نشدند",
  reason: "Isolated Fumadocs build failed (ENOENT).",
  issues: ["Isolated Fumadocs build failed (ENOENT)."],
  nextAction: "ایرادهای بازبینی یا اعتبارسنجی را بررسی و برطرف کنید و سپس اجرا را دوباره انجام دهید.",
  items: [
    {
      id: "scenario-definitions",
      label: "scenario-definitions",
      status: "skipped_review",
      path: "content/docs/scenario-definitions/index.mdx",
    },
  ],
  counts: { delivered: 0, notDelivered: 1, total: 1 },
};

jest.mock("react", () => ({
  ...jest.requireActual("react"),
  use: () => ({ runId: "run-mxcsm2dg-9ljx1z" }),
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/pga${path}`,
  useOrg: () => ({ org: { id: "org-1", slug: "pga", name: "PGA" } }),
}));

const mockRunStoreState: any = {
  run: null,
  events: [],
  approvals: [],
  streamStatus: "closed",
  error: null,
  load: jest.fn(async () => {}),
  attach: jest.fn(() => jest.fn()),
};

jest.mock("../apps/web/src/store/useRunStore", () => ({
  useRunStore: Object.assign((selector: any) => selector(mockRunStoreState), {
    getState: () => mockRunStoreState,
  }),
}));

const mockListRuns = jest.fn();
jest.mock("../apps/web/src/services/runService", () => ({
  runService: {
    listRuns: (...args: any[]) => mockListRuns(...args),
    getRunDefinition: jest.fn(async () => ({ workflow: { id: "wf-1", name: "PGA Docs", nodes: [], edges: [] } })),
  },
}));

jest.mock("../apps/web/src/services/workflowService", () => ({
  workflowService: {
    listWorkflows: jest.fn(async () => [{ id: "wf-1", name: "PGA Docs" }]),
  },
}));

jest.mock("../apps/web/src/components/runs/ExecutionTimeline", () => ({
  ExecutionTimeline: () => <div>Timeline</div>,
}));

jest.mock("../apps/web/src/components/runs/RunThinkingSection", () => ({
  RunThinkingSection: () => null,
}));

jest.mock("../apps/web/src/components/workflow/live/LiveApprovalBanner", () => ({
  LiveApprovalBanner: () => <div data-testid="approval-banner">Approval Required</div>,
}));

describe("RunPage and RunsHistoryPage delivery outcome presentation", () => {
  it("RunPage shows persistent needs_review badge and banner without converting to waiting_for_human approval banner", async () => {
    mockRunStoreState.run = {
      id: "run-mxcsm2dg-9ljx1z",
      workflowId: "wf-1",
      status: "completed",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:01:00.000Z",
      metadata: {},
      output: { status: "needs_review", pages: [] },
      result: createResultEnvelope("success", { delivery: NEEDS_REVIEW }),
    } satisfies Run;
    mockRunStoreState.approvals = [];

    const view = await renderUi(<RunPage params={Promise.resolve({ runId: "run-mxcsm2dg-9ljx1z" })} />);
    const text = view.container.textContent ?? "";
    expect(text).toContain("نیاز به بازبینی · صفحات منتشر نشدند");
    expect(text).toContain("Isolated Fumadocs build failed (ENOENT).");
    expect(text).toContain("scenario-definitions");
    expect(text).toContain("skipped_review");
    expect(text).toContain("completed");
    expect(view.container.querySelector('[data-testid="approval-banner"]')).toBeNull();
    await view.unmount();
  });

  it("RunPage preserves waiting_for_human approval UI when a genuine approval is requested", async () => {
    mockRunStoreState.run = {
      id: "run-wfh-1",
      workflowId: "wf-1",
      status: "waiting_for_human",
      startedAt: "2026-01-01T00:00:00.000Z",
      metadata: {},
    } satisfies Run;
    mockRunStoreState.approvals = [{ id: "apr-1", status: "requested" }];

    const view = await renderUi(<RunPage params={Promise.resolve({ runId: "run-wfh-1" })} />);
    expect(view.container.querySelector('[data-testid="approval-banner"]')).not.toBeNull();
    expect(view.container.querySelector('[data-delivery-outcome-banner]')).toBeNull();
    await view.unmount();
  });

  it("RunsHistoryPage displays persistent needs_review badge and reason alongside legacy completed runs", async () => {
    mockListRuns.mockResolvedValue([
      {
        id: "run-mxcsm2dg-9ljx1z",
        workflowId: "wf-1",
        status: "completed",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:01:00.000Z",
        metadata: {},
        result: createResultEnvelope("success", { delivery: NEEDS_REVIEW }),
      },
      {
        id: "run-legacy-ok",
        workflowId: "wf-1",
        status: "completed",
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:30.000Z",
        metadata: {},
      },
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = await renderUi(
      <QueryClientProvider client={queryClient}>
        <RunsHistoryPage />
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 30));
    const text = view.container.textContent ?? "";
    expect(text).toContain("run-mxcsm2dg-9ljx1z");
    expect(text).toContain("نیاز به بازبینی · صفحات منتشر نشدند");
    expect(text).toContain("Isolated Fumadocs build failed (ENOENT).");
    expect(text).toContain("scenario-definitions");
    expect(text).toContain("run-legacy-ok");
    await view.unmount();
  });
});
