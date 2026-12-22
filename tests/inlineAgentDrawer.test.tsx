/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createAgentRecord, createEmptyDefinition, createNode, type AgentImpactSummary, type AgentRecord } from "@multi-agent/types";
import { mergeAgentImpactWithDraft } from "../apps/web/src/lib/workflow/agentImpact";
import { renderUi, setInputValue } from "./renderUi";

const mockGetAgentImpact = jest.fn<Promise<AgentImpactSummary>, [string]>();
const mockUpdateAgent = jest.fn<Promise<AgentRecord>, [string, Partial<AgentRecord>]>();
const mockCreateAgent = jest.fn<Promise<AgentRecord>, [Record<string, unknown>]>();
const mockDuplicateAgent = jest.fn<Promise<AgentRecord>, [string]>();

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

jest.mock("../apps/web/src/components/organization/OrgProvider", () => ({
  useOrgPath: () => (path: string) => `/o/acme${path}`,
  useOptionalOrg: () => ({ org: { id: "org-1", slug: "acme", name: "Acme", role: "owner" }, organizations: [] }),
}));

jest.mock("../apps/web/src/services/workflowService", () => ({
  workflowService: {
    getAgentImpact: (id: string) => mockGetAgentImpact(id),
    updateAgent: (id: string, patch: Partial<AgentRecord>) => mockUpdateAgent(id, patch),
    createAgent: (input: Record<string, unknown>) => mockCreateAgent(input),
    duplicateAgent: (id: string) => mockDuplicateAgent(id),
  },
}));

import { InlineAgentDrawer } from "../apps/web/src/components/workflow/InlineAgentDrawer";

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(textarea, value);
  await act(async () => {
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("mergeAgentImpactWithDraft & InlineAgentDrawer (US1)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("merges unsaved canvas additions and removals into server impact", () => {
    const server: AgentImpactSummary = {
      agentId: "agent-1",
      workflowCount: 2,
      stepCount: 2,
      workflows: [
        { workflowId: "wf-1", workflowName: "Current", stepCount: 1, stepIds: ["n1"] },
        { workflowId: "wf-2", workflowName: "Other", stepCount: 1, stepIds: ["n2"] },
      ],
    };
    const draft = {
      ...createEmptyDefinition("Current"),
      id: "wf-1",
      nodes: [
        { ...createNode("agent", { x: 0, y: 0 }, { agentId: "agent-1" }), id: "n1" },
        { ...createNode("agent", { x: 0, y: 100 }, { agentId: "agent-1" }), id: "n3" },
      ],
      edges: [],
    };
    const merged = mergeAgentImpactWithDraft(server, "agent-1", draft);
    expect(merged.workflowCount).toBe(2);
    expect(merged.stepCount).toBe(3);

    const removed = { ...draft, nodes: [] };
    const afterRemove = mergeAgentImpactWithDraft(server, "agent-1", removed);
    expect(afterRemove.workflowCount).toBe(1);
    expect(afterRemove.stepCount).toBe(1);
  });

  it("shows Shared Impact Banner, warns on unsaved edits, and clones for step", async () => {
    const agent: AgentRecord = {
      ...createAgentRecord({ name: "Reviewer", systemPrompt: "Review code." }),
      id: "agent-shared",
    };
    const cloned: AgentRecord = { ...agent, id: "agent-copy", name: "Reviewer (copy)" };
    mockGetAgentImpact.mockResolvedValue({
      agentId: agent.id,
      workflowCount: 2,
      stepCount: 3,
      workflows: [
        { workflowId: "wf-1", workflowName: "PR Review", stepCount: 2, stepIds: ["n1", "n2"] },
        { workflowId: "wf-2", workflowName: "Release Gate", stepCount: 1, stepIds: ["n3"] },
      ],
    });
    const cloneAction = jest.fn().mockResolvedValue(cloned);
    const onClose = jest.fn();
    const onCloned = jest.fn();

    const view = await renderUi(
      <InlineAgentDrawer
        open
        mode="edit"
        agentId={agent.id}
        nodeId="n1"
        agents={[agent]}
        tools={[]}
        onClose={onClose}
        onSaved={jest.fn()}
        cloneAgentAction={cloneAction}
        onClonedForStep={onCloned}
      />,
    );
    await flush();

    const banner = view.container.querySelector('[data-testid="shared-impact-banner"]')!;
    expect(banner.textContent).toContain("Shared across 2 workflows");

    const toggleBtn = [...view.container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Show affected workflows"),
    )!;
    await act(async () => {
      toggleBtn.click();
    });
    expect(view.container.querySelector('[data-testid="affected-workflows-list"]')?.textContent).toContain("Release Gate");

    // Unsaved edit triggers discard confirmation on close
    const promptArea = view.container.querySelector<HTMLTextAreaElement>('[data-testid="inline-agent-system-prompt"]')!;
    await setTextareaValue(promptArea, "Updated prompt.");
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('button[aria-label="Close agent drawer"]')?.click();
    });
    expect(view.container.querySelector('[role="alertdialog"]')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    // Clone for step
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="clone-agent-for-step"]')?.click();
    });
    await flush();
    expect(cloneAction).toHaveBeenCalledWith("agent-shared", "n1");
    expect(onCloned).toHaveBeenCalledWith(cloned, "n1");
    await view.unmount();
  });

  it("renders read-only controls for viewer role and rejects secret strings", async () => {
    const agent: AgentRecord = { ...createAgentRecord({ name: "Viewer Agent" }), id: "agent-v" };
    mockGetAgentImpact.mockResolvedValue({ agentId: agent.id, workflowCount: 0, stepCount: 0, workflows: [] });

    const view = await renderUi(
      <InlineAgentDrawer
        open
        mode="edit"
        agentId={agent.id}
        nodeId="n1"
        agents={[agent]}
        tools={[]}
        readOnly
        onClose={jest.fn()}
        onSaved={jest.fn()}
      />,
    );
    await flush();

    expect(view.container.querySelector('[data-testid="inline-agent-save"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="clone-agent-for-step"]')).toBeNull();

    await view.rerender(
      <InlineAgentDrawer
        open
        mode="create"
        agentId={null}
        agents={[agent]}
        tools={[]}
        onClose={jest.fn()}
        onSaved={jest.fn()}
      />,
    );
    await flush();
    const nameInput = view.container.querySelector<HTMLInputElement>('[data-testid="inline-agent-name"]')!;
    const promptArea = view.container.querySelector<HTMLTextAreaElement>('[data-testid="inline-agent-system-prompt"]')!;
    await setInputValue(nameInput, "Unsafe");
    await setTextareaValue(promptArea, "sk-1234567890abcdefghijklmnop123456");
    await act(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="inline-agent-save"]')?.click();
    });
    await flush();
    expect(view.container.querySelector('[role="alert"]')).toBeTruthy();
    expect(mockCreateAgent).not.toHaveBeenCalled();
    await view.unmount();
  });
});
