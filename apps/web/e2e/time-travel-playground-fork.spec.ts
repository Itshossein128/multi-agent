import { expect, test, type Page } from "@playwright/test";

async function setup(page: Page) {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await page.goto("/register");
  await page.getByLabel("Display Name (Optional)").fill("Replay E2E");
  await page.getByLabel("Email", { exact: true }).fill(`replay-${unique}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill("Replay-E2E-Local!");
  await page.getByLabel("Confirm Password").fill("Replay-E2E-Local!");
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await expect(page).toHaveURL(/onboarding\/organization/);
  await page.getByLabel("Organization name", { exact: false }).fill(`Replay E2E ${unique}`);
  await page.getByRole("button", { name: "Create organization", exact: true }).click();
  await expect(page).toHaveURL(/\/o\//);
  const slug = new URL(page.url()).pathname.split("/")[2];
  const base = `/api/o/${slug}/execution/studio`;
  const create = async (path: string, body: unknown, method = "POST") => {
    const response = await page.request.fetch(`${base}${path}`, { method, data: body });
    expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
    return response.json();
  };
  const tool = await create("/tools", { name: `Replay echo ${unique}`, category: "function", configuration: {} });
  const workflow = await create("/workflows", { name: `Replay ${unique}` });
  const node = (id: string, type: string, x: number, config: unknown) => ({ id, type, position: { x, y: 100 }, config });
  const edge = (id: string, source: string, target: string, extra: Record<string, string> = {}) => ({ id, source, target, kind: extra.kind ?? "normal", label: "", branchKey: extra.branchKey ?? "" });
  const saved = await create(`/workflows/${workflow.id}`, {
    ...workflow,
    nodes: [
      node("input-e2e", "input", 0, { inputKey: "input", description: "" }),
      node("tool-e2e", "tool", 270, { toolId: tool.id }),
      node("cond-e2e", "condition", 540, { branches: [{ key: "pass", label: "Pass" }, { key: "revise", label: "Revise" }] }),
      node("output-e2e", "output", 810, { outputKey: "output", description: "" }),
    ],
    edges: [
      edge("e1", "input-e2e", "tool-e2e"),
      edge("e2", "tool-e2e", "cond-e2e"),
      edge("e3", "cond-e2e", "output-e2e", { kind: "conditional", branchKey: "pass" }),
      edge("e4", "cond-e2e", "tool-e2e", { kind: "conditional", branchKey: "revise" }),
    ],
    updatedAt: new Date().toISOString(),
  }, "PUT");
  expect(saved.nodes?.map((item: { id: string }) => item.id)).toEqual(["input-e2e", "tool-e2e", "cond-e2e", "output-e2e"]);
  await page.goto(`/o/${slug}/org?workflowId=${workflow.id}`);
  await expect(page.getByRole("textbox", { name: "Workflow name", exact: true })).toHaveValue(workflow.name);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.locator('[data-id="cond-e2e"]')).toBeVisible();
  return { slug, workflowId: workflow.id };
}

async function clickCanvasNode(page: Page, nodeId: string) {
  const node = page.locator(`[data-id="${nodeId}"]`).last();
  await expect(node).toHaveCount(1);
  try {
    await node.click({ timeout: 5_000, force: true });
  } catch {
    await node.evaluate((element) => (element as HTMLElement).click());
  }
}

async function startJsonRun(page: Page, input: Record<string, unknown>) {
  await page.getByRole("radio", { name: "JSON" }).click();
  await page.getByLabel("Run input", { exact: true }).fill(JSON.stringify(input));
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page).toHaveURL(/runId=/);
  return new URL(page.url()).searchParams.get("runId")!;
}

test("run detail graph, time-travel scrubber, test this step, and fork lineage surfaces", async ({ page }) => {
  test.setTimeout(180_000);
  const { slug, workflowId } = await setup(page);

  await clickCanvasNode(page, "cond-e2e");
  await page.getByRole("button", { name: "Test This Step" }).click();
  const playground = page.getByRole("complementary", { name: "Test This Step" });
  await expect(playground).toBeVisible();
  await expect(playground.getByText("cond-e2e · condition")).toBeVisible();
  await page.getByLabel("Step trial input").fill(JSON.stringify({ branch: "pass" }));
  await page.getByRole("button", { name: "Run trial" }).click();
  await expect(page.getByText(/Branch: pass/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/confirmation/i)).toHaveCount(0);
  await page.getByRole("button", { name: "Close step playground" }).click();

  await clickCanvasNode(page, "tool-e2e");
  await page.getByRole("button", { name: "Test This Step" }).click();
  await expect(playground).toBeVisible();
  await expect(playground.getByText("tool-e2e · tool")).toBeVisible();
  await page.getByLabel("Step trial input").fill(JSON.stringify({ branch: "pass" }));
  await page.getByRole("button", { name: "Run trial" }).click();
  await expect(page.getByRole("button", { name: "Confirm & Run Live Trial" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Effects: external_tool")).toBeVisible();
  await page.getByRole("button", { name: "Close step playground" }).click();

  const runId = await startJsonRun(page, { branch: "pass" });
  const tray = page.getByLabel("Live run controls", { exact: true });
  await expect(tray.getByRole("status").filter({ hasText: /^completed$/ })).toBeVisible({ timeout: 30_000 });

  await page.goto(`/o/${slug}/runs/${runId}`);
  await expect(page.getByRole("toolbar", { name: "Time-travel replay" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("tab", { name: "Graph" })).toBeVisible();
  await page.getByRole("tab", { name: "List" }).click();
  await page.getByRole("tab", { name: "Graph" }).click();
  const slider = page.getByLabel("Time-travel replay position");
  await slider.fill("0");
  await expect(page.getByLabel("Jump to start")).toBeDisabled();
  await expect(page.getByLabel("Next step")).toBeEnabled();
  await page.getByLabel("Next step").click();
  await expect(page.getByLabel("Jump to start")).toBeEnabled();
  await page.getByRole("toolbar", { name: "Time-travel replay" }).press("ArrowRight");
  const timeline = page.getByLabel("Execution timeline");
  if (await timeline.count()) {
    await timeline.getByRole("button").first().click();
  }
  await page.getByLabel("Jump to end").click();
  await expect(page.locator('[data-id="cond-e2e"]')).toHaveCount(1);
  const fitView = page.getByRole("button", { name: "Fit View" });
  if (await fitView.count()) await fitView.click();
  await page.getByRole("tab", { name: "List" }).click();
  await page.getByTitle("Click to filter timeline by cond-e2e").click();
  const inspector = page.getByLabel("Node execution inspector", { exact: true });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("button", { name: "Fork from this step" })).toBeEnabled({ timeout: 20_000 });
  await inspector.getByRole("button", { name: "Fork from this step" }).click();
  const forkDialog = page.getByRole("dialog", { name: "Fork from this step" });
  await expect(forkDialog).toBeVisible();
  await forkDialog.getByRole("button", { name: "Launch fork" }).click();
  await expect(page.getByText(/Forked from Run /)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("link", { name: new RegExp(`Forked from Run ${runId}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/runs/${runId}`));

  await page.goto(`/o/${slug}/org?workflowId=${workflowId}&runId=${runId}`);
  await expect(page.getByRole("toolbar", { name: "Time-travel replay" })).toBeVisible();
});

test("cyclic condition loop exposes per-attempt inspection", async ({ page }) => {
  test.setTimeout(180_000);
  const { slug } = await setup(page);
  const runId = await startJsonRun(page, { branch: "revise" });
  const tray = page.getByLabel("Live run controls", { exact: true });
  await expect(tray.getByRole("status").filter({ hasText: /^(completed|failed)$/ })).toBeVisible({ timeout: 45_000 });
  await page.goto(`/o/${slug}/runs/${runId}`);
  await expect(page.getByRole("toolbar", { name: "Time-travel replay" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: "List" }).click();
  await page.getByTitle("Click to filter timeline by tool-e2e").click();
  const inspector = page.getByLabel("Node execution inspector", { exact: true });
  await expect(inspector.getByRole("tablist", { name: "Attempt selector" })).toBeVisible();
  await inspector.getByRole("tab", { name: "Attempt 1", exact: true }).click();
  await expect(inspector.getByRole("tab", { name: "Attempt 2", exact: true })).toBeVisible();
  await expect(inspector.getByRole("tab", { name: "Attempt 1", exact: true })).toHaveAttribute("aria-selected", "true");
});
