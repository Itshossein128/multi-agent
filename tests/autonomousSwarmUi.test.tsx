/** @jest-environment jsdom */
import React, { act } from "react";
import {
  createAgentRecord,
  createAutonomousSwarmConfig,
  createEdge,
  createEmptyDefinition,
  createNode,
  type ConditionNodeConfig,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { validateWorkflow as validateWorkflowClient } from "../apps/web/src/lib/workflow/validation";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";
import { AutonomousSwarmForm } from "../apps/web/src/components/workflow/properties/ArchetypeForms";
import { renderUi, setSelectValue } from "./renderUi";

function cyclicSwarmDefinition(options?: { terminationBranch?: string; wireDone?: boolean }): WorkflowDefinition {
  const input = createNode("input", { x: 0, y: 0 });
  const peerA = createNode("agent", { x: 1, y: 0 }, { agentId: "agent-a" });
  const peerB = createNode("agent", { x: 2, y: 0 }, { agentId: "agent-b" });
  const router = createNode("condition", { x: 3, y: 0 }, {
    branches: [
      { key: "handoff", label: "Handoff" },
      { key: "complete", label: "Complete" },
    ],
    valueSource: "last_value",
    valueField: "decision",
  } satisfies ConditionNodeConfig);
  const output = createNode("output", { x: 4, y: 0 });
  const edges = [
    createEdge({ source: input.id, target: peerA.id }),
    createEdge({ source: peerA.id, target: router.id }),
    createEdge({ source: router.id, target: peerB.id, kind: "conditional", branchKey: "handoff" }),
    createEdge({ source: peerB.id, target: router.id }),
    ...(options?.wireDone !== false
      ? [createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "complete" })]
      : []),
  ];
  return {
    ...createEmptyDefinition("Cyclic Swarm"),
    archetype: "autonomous-swarm",
    archetypeConfig: createAutonomousSwarmConfig({
      maxHops: 10,
      maxDepth: 5,
      maxActivePeerTasks: 4,
      ...(options?.terminationBranch ? { terminationBranch: options.terminationBranch } : {}),
    }),
    nodes: [input, peerA, peerB, router, output],
    edges,
  };
}

describe("Autonomous Swarm termination branch UI & client validation parity", () => {
  const agents = [
    { ...createAgentRecord({ name: "Peer A" }), id: "agent-a" },
    { ...createAgentRecord({ name: "Peer B" }), id: "agent-b" },
  ];

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("client validation flags cyclic swarms without a wired terminationBranch and clears when configured", () => {
    const missingTermination = cyclicSwarmDefinition();
    expect(validateWorkflowClient(missingTermination, agents).map((i) => i.code)).toContain(
      "SWARM_UNBOUNDED_PEER_LOOP",
    );

    const unwiredTermination = cyclicSwarmDefinition({ terminationBranch: "complete", wireDone: false });
    expect(validateWorkflowClient(unwiredTermination, agents).map((i) => i.code)).toContain(
      "SWARM_UNBOUNDED_PEER_LOOP",
    );

    const fractionalBounds = cyclicSwarmDefinition({ terminationBranch: "complete" });
    fractionalBounds.archetypeConfig!.swarm!.maxHops = 2.5;
    expect(validateWorkflowClient(fractionalBounds, agents).map((i) => i.code)).toContain("SWARM_BOUNDS_INVALID");

    const validSwarm = cyclicSwarmDefinition({ terminationBranch: "complete" });
    expect(validateWorkflowClient(validSwarm, agents).filter((i) => i.severity === "error")).toEqual([]);
  });

  test("AutonomousSwarmForm lets users select a termination branch, clears validation errors, and focuses on issue", async () => {
    const initial = cyclicSwarmDefinition();
    useWorkflowStore.setState({
      definition: initial,
      agents,
      tools: [],
      skills: [],
      issues: validateWorkflowClient(initial, agents),
      focusedIssueCode: null,
      selectedNodeIds: [],
      selectedEdgeIds: [],
    });

    const view = await renderUi(<AutonomousSwarmForm />);
    const select = view.container.querySelector<HTMLSelectElement>(
      '[data-testid="swarm-termination-branch-select"]',
    )!;
    expect(select).toBeTruthy();
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(view.container.querySelector("#swarm-termination-branch-error")?.textContent).toContain(
      "terminationBranch",
    );

    // Focus moves to the termination branch select when focusing SWARM_UNBOUNDED_PEER_LOOP
    await act(async () => {
      useWorkflowStore.setState({ focusedIssueCode: "SWARM_UNBOUNDED_PEER_LOOP" });
    });
    expect(document.activeElement).toBe(select);

    // Selecting the wired "complete" branch persists it and resolves the client validation error
    await setSelectValue(select, "complete");
    expect(useWorkflowStore.getState().definition.archetypeConfig?.swarm?.terminationBranch).toBe("complete");
    expect(
      useWorkflowStore.getState().issues.some((i) => i.code === "SWARM_UNBOUNDED_PEER_LOOP"),
    ).toBe(false);
    expect(select.getAttribute("aria-invalid")).toBeNull();

    // Clearing back to empty removes terminationBranch cleanly
    await setSelectValue(select, "");
    expect(useWorkflowStore.getState().definition.archetypeConfig?.swarm?.terminationBranch).toBeUndefined();
    expect(
      useWorkflowStore.getState().issues.some((i) => i.code === "SWARM_UNBOUNDED_PEER_LOOP"),
    ).toBe(true);

    await view.unmount();
  });
});
