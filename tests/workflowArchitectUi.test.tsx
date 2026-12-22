/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createAgentRecord, createEmptyDefinition, createNode, type WorkflowScaffoldProposal } from "@multi-agent/types";
import { archetypeStarters, starterWorkflow } from "../apps/web/src/lib/workflow/starters";
import { renderUi, setInputValue, setSelectValue } from "./renderUi";

const mockGetCapabilities = jest.fn();
const mockSynthesize = jest.fn();
const mockCommit = jest.fn();

jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/acme${path}`,
  useOptionalOrg: () => ({ org: { id: "org-1", slug: "acme", name: "Acme", role: "owner" }, organizations: [] }),
}));

jest.mock("../apps/web/src/services/workflowService", () => ({
  workflowService: {
    getArchitectCapabilities: () => mockGetCapabilities(),
    synthesizeWorkflowScaffold: (payload: unknown) => mockSynthesize(payload),
    commitWorkflowScaffold: (payload: unknown, options: unknown) => mockCommit(payload, options),
    createAgent: jest.fn(),
    updateAgent: jest.fn(),
    getAgentImpact: jest.fn().mockResolvedValue({ agentId: "a1", workflowCount: 0, stepCount: 0, workflows: [] }),
  },
}));

import { CreateWorkflowDialog } from "../apps/web/src/components/workflow/CreateWorkflowDialog";

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("WorkflowArchitectPanel & Multi-Archetype Starters (US2 & US3)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetCapabilities.mockResolvedValue({ modelSynthesisAvailable: false, availableGenerators: [] });
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test.each([
    ["hierarchical-supervisor", archetypeStarters["hierarchical-supervisor"].id],
    ["evaluator-optimizer", archetypeStarters["evaluator-optimizer"].id],
    ["autonomous-swarm", archetypeStarters["autonomous-swarm"].id],
  ] as const)("builds valid role-bound starter for %s with zero unlinked agent nodes", (archetype, starterId) => {
    const wf = starterWorkflow("Test Team", { id: starterId, agents: ["agent-1", "agent-2"] }, archetype);
    expect(wf.archetype).toBe(archetype);
    const agentNodes = wf.nodes.filter((n) => n.type === "agent");
    expect(agentNodes.length).toBeGreaterThanOrEqual(2);
    expect(agentNodes.every((n) => Boolean((n.config as { agentId?: string | null }).agentId))).toBe(true);
  });

  test("Describe a Workflow shows deterministic notice, Review & Confirm, and cancels without committing", async () => {
    const existing = { ...createAgentRecord({ name: "Planner" }), id: "agent-p" };
    const n1 = { ...createNode("agent", { x: 0, y: 0 }), id: "node-p" };
    const proposal: WorkflowScaffoldProposal = {
      proposalId: "prop-1",
      suggestedName: "Code Review Team",
      archetype: "linear-pipeline",
      rationale: "Sequential pipeline with planner.",
      generationMode: "deterministic",
      modelDisclosure: { usedModel: false, fallbackReason: "No generator model configured." },
      workflow: { ...createEmptyDefinition("Code Review Team"), nodes: [n1], edges: [] },
      roleBindings: [
        {
          roleKey: "planner",
          roleLabel: "Planner",
          nodeIds: ["node-p"],
          recommendedMode: "existing",
          matchedAgentId: "agent-p",
          matchReason: "Matched Planner",
        },
      ],
      validation: { valid: true, errorCount: 0, warningCount: 0, issues: [] },
    };
    mockSynthesize.mockResolvedValue(proposal);
    const onClose = jest.fn();
    const onCommitted = jest.fn();

    const view = await renderUi(
      <CreateWorkflowDialog
        isOpen
        initialMode="describe"
        agents={[existing]}
        onClose={onClose}
        onSubmit={async () => undefined}
        onArchitectCommitted={onCommitted}
      />,
    );
    await flush();

    expect(view.container.querySelector('[data-testid="architect-deterministic-notice"]')).toBeTruthy();
    const promptInput = view.container.querySelector<HTMLTextAreaElement>('[data-testid="architect-prompt-input"]')!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(promptInput, "Planner decomposes tasks and prepares review steps.");
    await act(async () => {
      promptInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="architect-generate-btn"]')?.click();
    });
    await flush();

    expect(view.container.querySelector('[data-testid="architect-review-panel"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="architect-fallback-banner"]')?.textContent).toContain("No generator model");

    // Cancel without commit
    const cancelBtn = [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    await act(async () => {
      cancelBtn.click();
    });
    expect(mockCommit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    await view.unmount();
  });

  test("CreateWorkflowDialog displays starters and inline create button for hierarchical-supervisor", async () => {
    const view = await renderUi(
      <CreateWorkflowDialog
        isOpen
        agents={[]}
        onClose={jest.fn()}
        onSubmit={async () => undefined}
      />,
    );
    const supRadio = view.container.querySelector<HTMLInputElement>('input[value="hierarchical-supervisor"]')!;
    await act(async () => {
      supRadio.click();
    });
    const starterSelect = view.container.querySelector<HTMLSelectElement>('[data-testid="create-workflow-starter-select"]')!;
    await setSelectValue(starterSelect, "supervisor-team");
    expect(view.container.querySelector('[data-testid="create-role-agent-0"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="create-role-agent-1"]')).toBeTruthy();

    // Verify input exists cleanly
    const nameInput = view.container.querySelector<HTMLInputElement>('input[aria-label="Workflow name"]')!;
    await setInputValue(nameInput, "Supervisor Team");
    expect(nameInput.value).toBe("Supervisor Team");
    await view.unmount();
  });
});
