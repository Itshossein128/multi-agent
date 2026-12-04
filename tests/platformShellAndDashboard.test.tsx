/**
 * @jest-environment jsdom
 */
import React from "react";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  createToolRecord,
} from "@multi-agent/types";
import { renderUi } from "./renderUi";

let mockPathname = "/o/acme";

jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

jest.mock("@/components/organization/OrgSwitcher", () => ({
  OrgSwitcher: () => <div data-testid="org-switcher">Acme</div>,
}));

const mockUseDashboardQuery = jest.fn();
jest.mock("@/hooks/useDashboardQuery", () => ({
  useDashboardQuery: (...args: unknown[]) => mockUseDashboardQuery(...args),
}));

import { OrgProvider } from "../apps/web/src/components/organization/OrgProvider";
import { AppSidebar } from "../apps/web/src/components/layout/AppSidebar";
import { StatCards } from "../apps/web/src/components/dashboard/StatCards";
import { CompletedAndCostSection } from "../apps/web/src/components/dashboard/CompletedAndCostSection";
import { ConfirmDialog } from "../apps/web/src/components/ui/ConfirmDialog";
import { workflowToGraph } from "../apps/web/src/components/dashboard/graph/graphMappers";
import { useStudioStore } from "../apps/web/src/store/useStudioStore";

const TEST_ORG = { id: "org-1", slug: "acme", name: "Acme Corp", role: "owner" as const };

function withProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <OrgProvider org={TEST_ORG} organizations={[TEST_ORG]}>
        {ui}
      </OrgProvider>
    </QueryClientProvider>
  );
}

function resetStudioStore() {
  useStudioStore.setState({
    timeFilter: "today",
    agents: [],
    queue: [],
    completedTasks: [],
    failedTasks: [],
    tokenMetrics: {
      totalTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalCostUsd: 0,
      budgetUsd: null,
      costEstimated: false,
      providerBreakdown: [],
    },
    lastUpdated: undefined,
    isLive: false,
  });
}

describe("AppSidebar navigation IA and active state", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    mockPathname = "/o/acme";
  });

  function getActiveLabels(container: HTMLElement): string[] {
    return [...container.querySelectorAll<HTMLAnchorElement>('a[aria-current="page"]')].map(
      (link) => link.getAttribute("aria-label") || link.textContent?.trim() || "",
    );
  }

  test("renders Studio and Operations first-class navigation links", async () => {
    mockPathname = "/o/acme";
    const view = await renderUi(
      withProviders(<AppSidebar open collapsed={false} />),
    );
    const labels = [...view.container.querySelectorAll("nav a")].map((a) =>
      a.textContent?.trim(),
    );
    expect(labels).toEqual(
      expect.arrayContaining([
        "Workflows",
        "Agents",
        "Tools & MCP",
        "Runs",
        "Memory",
        "Dashboard",
        "Tasks",
        "Projects",
        "Routines",
        "Budgets",
        "Goals & Org",
      ]),
    );
    expect(labels).not.toContain("Org");
    expect(getActiveLabels(view.container)).toEqual(["Dashboard"]);
    await view.unmount();
  });

  test("highlights Runs on /o/acme/runs/r1", async () => {
    mockPathname = "/o/acme/runs/r1";
    const view = await renderUi(
      withProviders(<AppSidebar open collapsed={false} />),
    );
    expect(getActiveLabels(view.container)).toEqual(["Runs"]);
    await view.unmount();
  });

  test("highlights Agents and NOT Workflows on /o/acme/org/agents", async () => {
    mockPathname = "/o/acme/org/agents";
    const view = await renderUi(
      withProviders(<AppSidebar open collapsed={false} />),
    );
    expect(getActiveLabels(view.container)).toEqual(["Agents"]);
    await view.unmount();
  });

  test("highlights Tools & MCP and NOT Workflows on /o/acme/org/tools/tool-1", async () => {
    mockPathname = "/o/acme/org/tools/tool-1";
    const view = await renderUi(
      withProviders(<AppSidebar open collapsed={false} />),
    );
    expect(getActiveLabels(view.container)).toEqual(["Tools & MCP"]);
    await view.unmount();
  });

  test("highlights Memory and NOT Workflows on /o/acme/org/memory", async () => {
    mockPathname = "/o/acme/org/memory";
    const view = await renderUi(
      withProviders(<AppSidebar open collapsed={false} />),
    );
    expect(getActiveLabels(view.container)).toEqual(["Memory"]);
    await view.unmount();
  });

  test("highlights Workflows on exact /o/acme/org", async () => {
    mockPathname = "/o/acme/org";
    const view = await renderUi(
      withProviders(<AppSidebar open collapsed={false} />),
    );
    expect(getActiveLabels(view.container)).toEqual(["Workflows"]);
    await view.unmount();
  });
});

describe("StatCards loading and error states", () => {
  beforeEach(() => {
    resetStudioStore();
    mockUseDashboardQuery.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("shows loading skeletons and never 'All Healthy' while loading", async () => {
    mockUseDashboardQuery.mockReturnValue({
      isLoading: true,
      isError: false,
      error: null,
      refetch: jest.fn(),
      isFetching: true,
    });

    const view = await renderUi(withProviders(<StatCards />));
    expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(view.container.textContent).not.toContain("All Healthy");
    await view.unmount();
  });

  test("shows error alert with retry and never 'All Healthy' on query failure", async () => {
    const refetch = jest.fn();
    mockUseDashboardQuery.mockReturnValue({
      isLoading: false,
      isError: true,
      error: new Error("Dashboard backend unreachable"),
      refetch,
      isFetching: false,
    });

    const view = await renderUi(withProviders(<StatCards />));
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(view.container.textContent).toContain("Dashboard backend unreachable");
    expect(view.container.textContent).not.toContain("All Healthy");

    const retryBtn = [...view.container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Retry"),
    );
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn!.click();
    });
    expect(refetch).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  test("shows 'All Healthy' once loaded with zero failures", async () => {
    useStudioStore.setState({ isLive: true });
    mockUseDashboardQuery.mockReturnValue({
      isLoading: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
      isFetching: false,
    });

    const view = await renderUi(withProviders(<StatCards />));
    expect(view.container.textContent).toContain("All Healthy");
    await view.unmount();
  });
});

describe("CompletedAndCostSection zero budget handling", () => {
  beforeEach(() => {
    resetStudioStore();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test.each([
    { label: "$0 spent / $0 budget", totalCostUsd: 0, budgetUsd: 0 },
    { label: "$1.25 spent / $0 budget", totalCostUsd: 1.25, budgetUsd: 0 },
  ])("handles $label without NaN or Infinity", async ({ totalCostUsd, budgetUsd }) => {
    useStudioStore.setState({
      tokenMetrics: {
        totalTokens: 1500,
        promptTokens: 1000,
        completionTokens: 500,
        totalCostUsd,
        budgetUsd,
        costEstimated: false,
        providerBreakdown: [],
      },
    });

    const view = await renderUi(withProviders(<CompletedAndCostSection />));
    const text = view.container.textContent ?? "";
    expect(text).not.toContain("NaN");
    expect(text).not.toContain("Infinity");
    expect(text).toContain("0.00% used");

    const progress = view.container.querySelector<HTMLElement>('[role="progressbar"]');
    expect(progress?.getAttribute("aria-valuenow")).toBe("0");
    await view.unmount();
  });
});

describe("ConfirmDialog", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("renders nothing when closed", async () => {
    const view = await renderUi(
      <ConfirmDialog
        open={false}
        title="Delete task?"
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
    await view.unmount();
  });

  test("renders accessible dialog and invokes confirm/cancel/Escape handlers", async () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();

    const view = await renderUi(
      <ConfirmDialog
        open
        title="Delete task?"
        description="This action cannot be undone."
        confirmLabel="Delete Task"
        cancelLabel="Keep Task"
        destructive
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    const dialog = view.container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(view.container.textContent).toContain("Delete task?");
    expect(view.container.textContent).toContain("This action cannot be undone.");

    const buttons = [...view.container.querySelectorAll("button")];
    const confirmBtn = buttons.find((b) => b.textContent?.trim() === "Delete Task");
    const cancelBtn = buttons.find((b) => b.textContent?.trim() === "Keep Task");

    await act(async () => {
      confirmBtn!.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      cancelBtn!.click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});

describe("workflowToGraph static preview enhancements", () => {
  test("resolves tool names, disables edge animation, and applies semantic edge colors", () => {
    const agent = createAgentRecord({
      name: "Planner",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
    });
    const tool = createToolRecord({ name: "GitHub PR Reader" });
    const start = createNode("input", { x: 0, y: 0 });
    const toolNode = createNode("tool", { x: 100, y: 0 }, { toolId: tool.id });
    const cond = createNode("condition", { x: 200, y: 0 });
    const end = createNode("output", { x: 300, y: 0 });

    const def = {
      ...createEmptyDefinition("Preview test"),
      nodes: [start, toolNode, cond, end],
      edges: [
        createEdge({ source: start.id, target: toolNode.id }),
        createEdge({ source: cond.id, target: end.id, kind: "conditional", branchKey: "approved" }),
        createEdge({ source: cond.id, target: end.id, kind: "conditional", branchKey: "rejected" }),
      ],
    };

    const graph = workflowToGraph(def, [agent], { tools: [tool], staticPreview: true });
    const mappedTool = graph.nodes.find((n) => n.id === toolNode.id);
    expect((mappedTool?.data as { label: string }).label).toBe("GitHub PR Reader");
    expect(graph.edges.every((e) => e.animated === false)).toBe(true);
    expect((graph.edges[0].style as { stroke: string }).stroke).toBe("#6366f1");
    expect((graph.edges[1].style as { stroke: string }).stroke).toBe("#10b981");
    expect((graph.edges[2].style as { stroke: string }).stroke).toBe("#f43f5e");
  });
});
