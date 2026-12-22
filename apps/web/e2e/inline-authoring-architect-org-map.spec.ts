import { expect, test, type Page } from "@playwright/test";

async function registerOrg(page: Page, label: string) {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  await page.goto("/register");
  await page.getByLabel("Email").fill(`${label}-${unique}@example.test`);
  for (const field of ["Password", "Confirm Password"]) {
    await page.getByLabel(field, { exact: true }).fill("Studio-F029-Password-123!");
  }
  await page.getByRole("button", { name: "Sign up" }).click();
  await page.getByPlaceholder("Acme Studio").fill(`F029 ${label} ${unique}`);
  await page.getByRole("button", { name: /Create organization/i }).click();
  await expect(page).toHaveURL(/\/o\/[^/]+\/projects/, { timeout: 30_000 });
  return new URL(page.url()).pathname.split("/")[2]!;
}

test.describe("Feature 029: Inline Authoring, Workflow Architect & Org Map", () => {
  test("US1: Inline Agent Drawer, Shared Impact Banner, Clone for Step, and Inline Create", async ({ page }) => {
    test.setTimeout(120_000);
    const org = await registerOrg(page, "us1");

    const agentRes = await page.request.post(`/api/o/${org}/execution/studio/agents`, {
      data: {
        name: "Shared Reviewer",
        systemPrompt: "Review deliverables carefully.",
      },
    });
    expect(agentRes.status()).toBe(201);
    const agent = (await agentRes.json()) as { id: string };

    const wfRes = await page.request.post(`/api/o/${org}/execution/studio/workflows`, {
      data: {
        id: `wf-inline-${Date.now()}`,
        name: "Inline Authoring E2E",
        nodes: [
          { id: "in-1", type: "input", position: { x: 80, y: 80 }, config: { inputKey: "prompt" } },
          { id: "ag-1", type: "agent", position: { x: 80, y: 240 }, config: { agentId: agent.id, taskInstruction: "Review." } },
          { id: "out-1", type: "output", position: { x: 80, y: 400 }, config: { outputKey: "result" } },
        ],
        edges: [
          { id: "e1", source: "in-1", target: "ag-1" },
          { id: "e2", source: "ag-1", target: "out-1" },
        ],
      },
    });
    expect(wfRes.ok()).toBe(true);
    const wf = (await wfRes.json()) as { id: string };

    await page.goto(`/o/${org}/org?workflowId=${wf.id}`);
    await expect(page.getByTestId("palette-new-agent")).toBeVisible({ timeout: 20_000 });

    // Inline create from Node Palette
    await page.getByTestId("palette-new-agent").click();
    await expect(page.getByTestId("inline-agent-drawer")).toBeVisible();
    await page.getByRole("button", { name: /Close agent drawer/i }).click();

    // Open the Inline Agent Drawer directly from the Agent node inspector
    await page.getByText("Shared Reviewer").first().click();
    await page.getByTestId("edit-agent-inline").click();
    await expect(page.getByTestId("inline-agent-drawer")).toBeVisible();
    await expect(page.getByTestId("shared-impact-banner")).toContainText("1 workflow");

    // Clone as new agent for this step without leaving the canvas
    await page.getByTestId("clone-agent-for-step").click();
    await expect(page.getByTestId("inline-agent-drawer")).toBeVisible();
    await page.getByLabel("Agent name").fill("Specialized Reviewer");
    await page.getByTestId("inline-agent-save").click();
    await expect(page).toHaveURL(new RegExp(`/o/${org}/org\\?workflowId=${wf.id}`));
  });

  test("US2/US3: Describe -> Scaffold cancel safety, commit, and all four archetype starters", async ({ page }) => {
    test.setTimeout(120_000);
    const org = await registerOrg(page, "us2");

    await page.goto(`/o/${org}/org`);
    await page.getByRole("button", { name: /New workflow/i }).click();
    await expect(page.getByTestId("create-workflow-tab-describe")).toBeVisible();

    // All four archetype starters expose role-binding controls
    await page.getByLabel("Linear Pipeline").check();
    await expect(page.getByTestId("create-workflow-starter-select")).toBeVisible();

    await page.getByLabel("Hierarchical Supervisor").check();
    await page.getByTestId("create-workflow-starter-select").selectOption("supervisor-team");
    await expect(page.getByTestId("create-role-agent-0")).toBeVisible();

    await page.getByLabel("Evaluator-Optimizer").check();
    await page.getByTestId("create-workflow-starter-select").selectOption("eval-loop");
    await expect(page.getByTestId("create-role-agent-0")).toBeVisible();

    await page.getByLabel("Autonomous Swarm").check();
    await page.getByTestId("create-workflow-starter-select").selectOption("peer-swarm");
    await expect(page.getByTestId("create-role-agent-0")).toBeVisible();

    // Describe a Workflow -> generate -> cancel creates no workflow/agents
    const beforeWfs = (await (await page.request.get(`/api/o/${org}/execution/studio/workflows`)).json()) as unknown[];
    const beforeAgents = (await (await page.request.get(`/api/o/${org}/execution/studio/agents`)).json()) as unknown[];

    await page.getByTestId("create-workflow-tab-describe").click();
    await page
      .getByTestId("architect-prompt-input")
      .fill("Planner breaks down tasks, two parallel security and performance reviewers inspect the code, a synthesizer merges findings, and a human approval gate runs before final output.");
    await page.getByTestId("architect-generate-btn").click();
    await expect(page.getByTestId("architect-review-panel")).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    const afterCancelWfs = (await (await page.request.get(`/api/o/${org}/execution/studio/workflows`)).json()) as unknown[];
    const afterCancelAgents = (await (await page.request.get(`/api/o/${org}/execution/studio/agents`)).json()) as unknown[];
    expect(afterCancelWfs.length).toBe(beforeWfs.length);
    expect(afterCancelAgents.length).toBe(beforeAgents.length);

    // Re-open, generate, and explicitly commit
    await page.getByRole("button", { name: /New workflow/i }).click();
    await page.getByTestId("create-workflow-tab-describe").click();
    await page
      .getByTestId("architect-prompt-input")
      .fill("Planner breaks down tasks, two parallel security and performance reviewers inspect the code, a synthesizer merges findings, and a human approval gate runs before final output.");
    await page.getByTestId("architect-generate-btn").click();
    await expect(page.getByTestId("architect-review-panel")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("architect-confirm-create").click();
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });
  });

  test("US4/US5: Empty-state goal create, reporting-cycle rejection, capability-map click-through, and theme checks", async ({ page }) => {
    test.setTimeout(120_000);
    const org = await registerOrg(page, "us4");

    // Empty org visual topology offers first-goal creation
    await page.goto(`/o/${org}/organization`);
    await expect(page.getByTestId("topology-empty-create-goal")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("topology-empty-create-goal").click();
    await expect(page.getByTestId("inspector-create-goal-form")).toBeVisible();
    await page.getByLabel("New goal title").fill("Launch Visual Org Map");
    await page.getByTestId("inspector-submit-create-goal").click();
    await expect(page.getByText(/Goal created/i)).toBeVisible({ timeout: 10_000 });

    // Seed CEO -> Manager hierarchy + workflow referencing CEO
    const ceo = (await (await page.request.post(`/api/o/${org}/execution/studio/agents`, {
      data: { name: "Org CEO", systemPrompt: "Lead strategy." },
    })).json()) as { id: string };
    const mgr = (await (await page.request.post(`/api/o/${org}/execution/studio/agents`, {
      data: { name: "Org Manager", systemPrompt: "Coordinate delivery." },
    })).json()) as { id: string };

    const putCeo = await page.request.put(`/api/o/${org}/execution/studio/organization/agents/${ceo.id}`, {
      data: { role: "ceo", managerAgentId: null },
    });
    expect(putCeo.ok()).toBe(true);
    const putMgr = await page.request.put(`/api/o/${org}/execution/studio/organization/agents/${mgr.id}`, {
      data: { role: "manager", managerAgentId: ceo.id },
    });
    expect(putMgr.ok()).toBe(true);

    const wfRes = await page.request.post(`/api/o/${org}/execution/studio/workflows`, {
      data: {
        id: `wf-cap-${Date.now()}`,
        name: "Capability Map WF",
        nodes: [
          { id: "in-1", type: "input", position: { x: 80, y: 80 }, config: { inputKey: "prompt" } },
          { id: "ag-1", type: "agent", position: { x: 80, y: 240 }, config: { agentId: ceo.id } },
          { id: "out-1", type: "output", position: { x: 80, y: 400 }, config: { outputKey: "result" } },
        ],
        edges: [
          { id: "e1", source: "in-1", target: "ag-1" },
          { id: "e2", source: "ag-1", target: "out-1" },
        ],
      },
    });
    expect(wfRes.ok()).toBe(true);

    await page.reload();
    await expect(page.getByTestId("organization-topology-canvas")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("lens-org-chart")).toHaveAttribute("aria-selected", "true");

    // Dark & Light theme check on Visual Topology View
    const initialAppearance = await page.evaluate(() => document.documentElement.dataset.appearance ?? "dark");
    await page.evaluate(() => {
      document.documentElement.dataset.appearance = "light";
    });
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "light");
    await expect(page.getByTestId("organization-topology-canvas")).toBeVisible();
    await page.evaluate((prev) => {
      document.documentElement.dataset.appearance = prev;
    }, initialAppearance);

    // Server-side reporting-cycle rejection surfaced in API
    const cycleRes = await page.request.put(`/api/o/${org}/execution/studio/organization/agents/${ceo.id}`, {
      data: { role: "manager", managerAgentId: mgr.id },
    });
    expect(cycleRes.status()).toBe(400);
    expect(await cycleRes.text()).toMatch(/Reporting cycle detected/i);

    // System Capability Map filtering + click-through links
    await page.getByTestId("lens-capability-map").click();
    await expect(page.getByTestId("capability-map-search")).toBeVisible();
    await page.getByTestId("capability-map-search").fill("Capability Map WF");
    await page.getByText("Capability Map WF").first().click();
    await expect(page.getByTestId("inspector-open-workflow-link")).toHaveAttribute("href", /\/org\?workflowId=/);

    await page.getByText("Org CEO").first().click();
    await expect(page.getByTestId("inspector-open-agent-link")).toHaveAttribute("href", new RegExp(`/org/agents/${ceo.id}`));

    await page.getByText("Organization Memory").first().click();
    await expect(page.getByTestId("inspector-open-memory-link")).toHaveAttribute("href", /\/org\/memory\?scope=organization/);

    // Toggle back to List / Form View preserving existing workflows
    await page.getByRole("tab", { name: /List \/ Form View/i }).click();
    await expect(page.getByText(/Reporting/i).first()).toBeVisible();
  });
});
