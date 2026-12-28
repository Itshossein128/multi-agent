import { expect, test, type Page } from "@playwright/test";

async function registerOrgAndAgent(page: Page) {
  const unique = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  await page.goto("/register");
  await page.getByLabel("Email").fill(`df-${unique}@example.test`);
  for (const label of ["Password", "Confirm Password"]) {
    await page.getByLabel(label, { exact: true }).fill("Studio-DF-Password-123!");
  }
  await page.getByRole("button", { name: "Sign up" }).click();
  await page.getByPlaceholder("Acme Studio").fill(`DF Studio ${unique}`);
  await page.getByRole("button", { name: /Create organization/i }).click();
  await expect(page).toHaveURL(/\/o\/[^/]+\/projects/, { timeout: 30_000 });
  const org = new URL(page.url()).pathname.split("/")[2]!;

  const agentRes = await page.request.post(`/api/o/${org}/execution/studio/agents`, {
    data: {
      name: "Dataflow Analyst",
      systemPrompt: "Analyze incoming data and summarize findings.",
    },
  });
  expect(agentRes.status()).toBe(201);
  const agent = (await agentRes.json()) as { id: string };
  return { org, agentId: agent.id };
}

test("Dataflow & State overlay, edge contract diagnostics, Status Bar focus, and Effective Context Preview", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { org, agentId } = await registerOrgAndAgent(page);

  const wfId = `wf-df-${Date.now()}`;
  const workflowPayload = {
    id: wfId,
    name: "Dataflow Diagnostics E2E",
    nodes: [
      {
        id: "in-1",
        type: "input",
        position: { x: 100, y: 40 },
        config: { inputKey: "prompt", description: "Request" },
        contract: {
          version: 1,
          inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
        },
      },
      {
        id: "ag-1",
        type: "agent",
        position: { x: 100, y: 220 },
        config: {
          agentId,
          taskInstruction: "Produce structured draft.",
          sessionMode: "shared",
          sessionKey: "pair-loop",
          resumePromptMode: "delta",
          nodeResultIds: ["in-1"],
        },
        contract: {
          version: 1,
          outputSchema: {
            type: "object",
            properties: { count: { type: "string" } },
            required: ["count"],
            additionalProperties: false,
          },
        },
      },
      {
        id: "ag-2",
        type: "agent",
        position: { x: 100, y: 420 },
        config: {
          agentId,
          taskInstruction: "Verify draft.",
          sessionMode: "shared",
          sessionKey: "pair-loop",
          nodeResultIds: ["in-1"],
        },
        contract: {
          version: 1,
          inputSchema: {
            type: "object",
            properties: { count: { type: "number" }, requiredExtra: { type: "string" } },
            required: ["count", "requiredExtra"],
          },
        },
      },
      {
        id: "mem-w",
        type: "memory",
        position: { x: 420, y: 220 },
        config: { memoryType: "short_term", mode: "write", key: "notes" },
      },
      {
        id: "mem-r",
        type: "memory",
        position: { x: 420, y: 420 },
        config: { memoryType: "short_term", mode: "read", key: "notes" },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 100, y: 620 },
        config: { outputKey: "result", description: "Done" },
      },
    ],
    edges: [
      { id: "e-in-ag1", source: "in-1", target: "ag-1", kind: "normal", branchKey: "", label: "" },
      { id: "e-ag1-ag2", source: "ag-1", target: "ag-2", kind: "normal", branchKey: "", label: "" },
      { id: "e-ag2-out", source: "ag-2", target: "out-1", kind: "normal", branchKey: "", label: "" },
    ],
  };

  const saveRes = await page.request.put(`/api/o/${org}/execution/studio/workflows/${wfId}`, {
    data: workflowPayload,
  });
  expect(saveRes.ok()).toBe(true);

  await page.goto(`/o/${org}/org?workflowId=${wfId}`);
  const toggleBtn = page.getByTestId("toggle-dataflow-overlay");
  await expect(toggleBtn).toBeVisible({ timeout: 30_000 });
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");

  // Toggle overlay via Shift+D and verify legend & overlay layer
  await page.getByRole("textbox", { name: "Workflow name", exact: true }).blur();
  await page.locator(".react-flow").click({ position: { x: 12, y: 12 }, force: true });
  await page.keyboard.press("Shift+D");
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("dataflow-legend")).toBeVisible();
  await expect(page.getByTestId("dataflow-overlay-layer")).toBeVisible();

  // Verify toolbar toggle button turns overlay off and back on
  await toggleBtn.click();
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("dataflow-overlay-layer")).toBeHidden();
  await toggleBtn.click();
  await expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("dataflow-overlay-layer")).toBeVisible();

  // Verify focus/selection dimming when selecting the memory writer node
  await page.locator('[data-id="mem-w"]').click({ force: true });
  await expect(page.locator('[data-overlay-kind="memory"]').first()).toHaveAttribute("data-dimmed", "false");
  await expect(page.locator('[data-overlay-kind="session"]').first()).toHaveAttribute("data-dimmed", "true");

  // Click edge mismatch pill -> Edge Inspector diagnostics appear
  const mismatchPill = page.getByTestId("edge-contract-pill-e-ag1-ag2");
  await expect(mismatchPill).toBeVisible();
  await mismatchPill.click();
  await expect(page.getByTestId("edge-contract-section")).toContainText("requiredExtra");

  // Jump to offending edge via Status Bar validation issues popover
  await page.locator('[data-id="in-1"]').click({ force: true });
  const statusIssuesBtn = page.locator('button[aria-controls="workflow-validation-issues"]');
  await expect(statusIssuesBtn).toBeVisible();
  await statusIssuesBtn.click();
  await page.locator("#workflow-validation-issues button", { hasText: "requiredExtra" }).first().click();
  await expect(page.getByTestId("edge-contract-section")).toContainText("requiredExtra");

  // Select Agent node and inspect Effective Context Preview + First Visit / Resume toggle + Copy
  await page.locator('[data-id="ag-1"]').click({ force: true });
  const previewToggle = page.getByTestId("toggle-context-preview");
  await expect(previewToggle).toBeVisible();
  await previewToggle.click();
  const drawer = page.getByTestId("agent-context-preview-drawer");
  await expect(drawer).toContainText("Conservative UTF-8 estimate");
  await expect(drawer).toContainText("Produce structured draft.");
  await page.getByTestId("context-preview-visit-resume").click();
  await expect(drawer).toContainText("Retained in active session");
  await page.getByTestId("copy-context-preview").click();
  await expect(page.getByTestId("copy-context-preview")).toContainText("Copied");
});
