/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import type { OrganizationTopologyResponse } from "@multi-agent/types";
import {
  buildCapabilityMapLayout,
  buildOrgChartLayout,
  filterCapabilityMap,
} from "../apps/web/src/components/organization/organizationTopologyLayout";
import { renderUi } from "./renderUi";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/acme${path}`,
  useOrg: () => ({ org: { id: "org-1", slug: "acme", name: "Acme", role: "owner" }, organizations: [] }),
}));

import { OrganizationTopologyInspector } from "../apps/web/src/components/organization/OrganizationTopologyInspector";

const sampleTopology: OrganizationTopologyResponse = {
  organizationId: "org-1",
  agents: [
    {
      id: "agent-ceo",
      name: "Lead CEO",
      description: "Runs org strategy",
      enabled: true,
      backendType: "api",
      backendLabel: "gpt-4o",
      toolIds: ["t1"],
      mcpServerAliases: ["github"],
      workflowIds: ["wf-1"],
    },
    {
      id: "agent-worker",
      name: "Disabled Worker",
      description: "",
      enabled: false,
      backendType: "api",
      backendLabel: "gpt-4o-mini",
      toolIds: ["t1"],
      mcpServerAliases: ["github"],
      workflowIds: ["wf-1"],
    },
  ],
  reportingLines: [{ agentId: "agent-ceo", managerAgentId: null, role: "ceo" }],
  goals: [
    {
      id: "g-1",
      title: "Ship v3",
      description: "Launch visual authoring",
      status: "active",
      parentGoalId: null,
      ownerAgentId: "agent-ceo",
      projectId: "proj-1",
      proposedByAgentId: null,
    },
    {
      id: "g-2",
      title: "Orphan Goal",
      description: "",
      status: "active",
      parentGoalId: "g-1",
      ownerAgentId: null,
      projectId: null,
      proposedByAgentId: null,
    },
  ],
  goalTasks: [{ id: "task-1", title: "Draft spec", status: "done", output: "ok", goalId: "g-1", parentTaskId: null, strategyProposal: false }],
  workflows: [
    {
      id: "wf-1",
      name: "Review Flow",
      archetype: "linear-pipeline",
      agentIds: ["agent-ceo", "agent-worker"],
      toolIds: ["t1"],
      memoryKeys: [{ memoryType: "long_term", key: "notes" }],
    },
  ],
  toolGroups: [
    {
      id: "mcp:github",
      kind: "mcp_server",
      label: "MCP: github",
      category: "mcp",
      enabled: true,
      toolIds: ["t1"],
      agentIds: ["agent-ceo", "agent-worker"],
      workflowIds: ["wf-1"],
    },
  ],
  memoryNamespaces: [
    {
      id: "mem:workflow:wf-1",
      scope: "workflow",
      targetId: "wf-1",
      label: "Review Flow",
      linkedAgentIds: [],
      linkedWorkflowIds: ["wf-1"],
    },
  ],
  healthSignals: [
    {
      id: "h-1",
      kind: "disabled_agent_in_workflow",
      severity: "error",
      title: "Disabled agent in 1 workflow",
      description: "Disabled Worker is referenced by Review Flow.",
      entityType: "agent",
      entityId: "agent-worker",
      relatedEntityIds: ["wf-1"],
    },
    {
      id: "h-2",
      kind: "shared_mcp_server",
      severity: "info",
      title: "Shared across 2 agents",
      description: "MCP: github shared.",
      entityType: "mcp_server",
      entityId: "mcp:github",
      relatedEntityIds: ["agent-ceo", "agent-worker"],
    },
  ],
};

describe("OrganizationTopology Layout & Inspector (US4 & US5)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("builds Org Chart & Goal Hierarchy layout with reporting, ownership, and subgoal edges", () => {
    const graph = buildOrgChartLayout(sampleTopology);
    expect(graph.nodes.some((n) => n.id === "agent:agent-ceo")).toBe(true);
    expect(graph.nodes.some((n) => n.id === "agent:agent-worker")).toBe(true);
    expect(graph.nodes.some((n) => n.id === "goal:g-1")).toBe(true);
    expect(graph.edges.some((e) => e.id === "own:agent-ceo->g-1")).toBe(true);
    expect(graph.edges.some((e) => e.id === "subgoal:g-1->g-2")).toBe(true);
  });

  it("filters System Capability Map by search query and health signal kind", () => {
    const byMcp = filterCapabilityMap(sampleTopology, { search: "github", entityTypes: [], healthKind: "all" });
    expect(byMcp.matchingIds.has("tool_group:mcp:github")).toBe(true);
    expect(byMcp.matchingIds.has("agent:agent-ceo")).toBe(true);
    expect(byMcp.matchingIds.has("memory:mem:workflow:wf-1")).toBe(false);

    const byHealth = buildCapabilityMapLayout(sampleTopology, {
      search: "",
      entityTypes: [],
      healthKind: "disabled_agent_in_workflow",
    });
    const workerNode = byHealth.nodes.find((n) => n.id === "agent:agent-worker");
    const memNode = byHealth.nodes.find((n) => n.id === "memory:mem:workflow:wf-1");
    expect((workerNode?.data as { dimmed?: boolean }).dimmed).toBe(false);
    expect((memNode?.data as { dimmed?: boolean }).dimmed).toBe(true);
  });

  it("renders direct click-through links for Workflow, Agent, and Memory and hides writes for viewer", async () => {
    const view = await renderUi(
      <OrganizationTopologyInspector
        topology={sampleTopology}
        selection={{ type: "workflow", id: "wf-1" }}
        projects={[]}
        readOnly
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.querySelector<HTMLAnchorElement>('[data-testid="inspector-open-workflow-link"]')?.getAttribute("href"))
      .toBe("/o/acme/org?workflowId=wf-1");

    await view.rerender(
      <OrganizationTopologyInspector
        topology={sampleTopology}
        selection={{ type: "memory", id: "mem:workflow:wf-1" }}
        projects={[]}
        readOnly
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.querySelector<HTMLAnchorElement>('[data-testid="inspector-open-memory-link"]')?.getAttribute("href"))
      .toBe("/o/acme/org/memory?scope=workflow&scopeId=wf-1");

    await view.rerender(
      <OrganizationTopologyInspector
        topology={sampleTopology}
        selection={{ type: "agent", id: "agent-ceo" }}
        projects={[]}
        readOnly
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.querySelector('[data-testid="inspector-save-reporting-line"]')).toBeNull();
    expect(view.container.querySelector<HTMLAnchorElement>('[data-testid="inspector-open-agent-link"]')?.getAttribute("href"))
      .toBe("/o/acme/org/agents/agent-ceo");

    await act(async () => {
      await view.unmount();
    });
  });

  it("renders in-place Create Goal, Edit Goal, Strategy Proposal forms, and memory entry counts", async () => {
    const withCount = {
      ...sampleTopology,
      memoryNamespaces: sampleTopology.memoryNamespaces.map((ns) => ({ ...ns, entryCount: 4 })),
    };

    const view = await renderUi(
      <OrganizationTopologyInspector
        topology={withCount}
        selection={null}
        mode="create-goal"
        projects={[{ id: "proj-1", name: "Core" }]}
        readOnly={false}
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.querySelector('[data-testid="inspector-create-goal-form"]')).toBeTruthy();

    await view.rerender(
      <OrganizationTopologyInspector
        topology={withCount}
        selection={null}
        mode="request-strategy"
        projects={[{ id: "proj-1", name: "Core" }]}
        readOnly={false}
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.querySelector('[data-testid="inspector-strategy-form"]')).toBeTruthy();

    await view.rerender(
      <OrganizationTopologyInspector
        topology={withCount}
        selection={{ type: "goal", id: "g-1" }}
        projects={[{ id: "proj-1", name: "Core" }]}
        readOnly={false}
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.querySelector('[data-testid="inspector-edit-goal-form"]')).toBeTruthy();

    await view.rerender(
      <OrganizationTopologyInspector
        topology={withCount}
        selection={{ type: "memory", id: "mem:workflow:wf-1" }}
        projects={[]}
        readOnly={false}
        onClose={jest.fn()}
        onMutated={jest.fn()}
      />,
    );
    expect(view.container.textContent).toContain("4 stored entries");

    await act(async () => {
      await view.unmount();
    });
  });
});
