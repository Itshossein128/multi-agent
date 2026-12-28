import { expect, test, type Page } from "@playwright/test";

async function openStudio(page: Page) {
  const unique = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  await page.goto("/register");
  await page.getByLabel("Email").fill(`studio-${unique}@example.test`);
  for (const label of ["Password", "Confirm Password"]) {
    await page.getByLabel(label, { exact: true }).fill("Studio-Test-Password-123!");
  }
  await page.getByRole("button", { name: "Sign up" }).click();
  await page.getByPlaceholder("Acme Studio").fill(`Studio ${unique}`);
  await page.getByRole("button", { name: /Create organization/i }).click();
  await expect(page).toHaveURL(/\/o\/[^/]+\/projects/, { timeout: 30000 });
  const org = new URL(page.url()).pathname.split("/")[2];
  await page.goto(`/o/${org}/org`);
  await expect(page.getByRole("button", { name: "New workflow" })).toBeVisible({ timeout: 30000 });
  return org;
}

async function start(page: Page, starter: string) {
  await page.getByRole("button", { name: "New workflow" }).click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByLabel("Start with").selectOption(starter);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Fill fields" }).click();
  const form = page.getByRole("dialog", { name: "Run input fields" });
  await form.getByLabel(/request/).fill("بررسی درخواست خرید");
  await form.getByLabel(/urgent/).selectOption("false");
  await form.getByRole("button", { name: "Use values" }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page).toHaveURL(/runId=run-/);
  return new URL(page.url()).searchParams.get("runId")!;
}

test.describe("No-code workflows", () => {
  test.setTimeout(120000);

  test("configure an agent and bind it to a new workflow", async ({ page }) => {
    const org = await openStudio(page);
    await page.goto(`/o/${org}/org/agents`);
    await page.getByRole("button", { name: "Create agent" }).first().click();
    await page.getByRole("button", { name: "Edit agent", exact: true }).click();
    await page.getByRole("button", { name: "Configuration", exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill("Studio writer");
    await page.getByLabel("Base Role Prompt").fill("Write a concise draft in the language of the request.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Agent saved.", { exact: true }).first()).toBeVisible();
    await page.goto(`/o/${org}/org`);
    await page.getByRole("button", { name: "New workflow" }).click();
    const dialog = page.getByRole("dialog", { name: "New workflow" });
    await dialog.getByLabel("Start with").selectOption("assistant");
    await dialog.getByRole("combobox", { name: "Assistant", exact: true }).selectOption({ label: "Studio writer" });
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page).toHaveURL(/workflowId=wf-/);
    await page.reload();
    await expect(page.getByText("Studio writer", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  });
  test("structured request survives execution and reload", async ({ page }) => {
    const org = await openStudio(page);
    const id = await start(page, "intake");
    const run = async () => (await page.request.get(`/api/o/${org}/execution/runs/${id}`)).json();
    await expect.poll(async () => (await run()).status).toBe("completed");
    await page.reload();
    await expect(page.getByRole("button", { name: "New Run" })).toBeVisible();
    expect((await run()).output).toMatchObject({ request: "بررسی درخواست خرید", urgent: false });
  });

  test("remember starter recalls the previous request in a second run", async ({ page }) => {
    const org = await openStudio(page);
    const id = await start(page, "remember");
    const run = async (runId: string) => (await page.request.get(`/api/o/${org}/execution/runs/${runId}`)).json();
    await expect.poll(async () => (await run(id)).status).toBe("completed");
    const first = (await run(id)).output;
    expect(first).toMatchObject({ previous: null, current: { request: "بررسی درخواست خرید", urgent: false } });
    await page.reload();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "New Run" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("runId")).not.toBe(id);
    await expect(page).toHaveURL(/runId=run-/);
    const second = new URL(page.url()).searchParams.get("runId")!;
    expect(second).not.toBe(id);
    await expect.poll(async () => (await run(second)).status).toBe("completed");
    expect((await run(second)).output.previous).toEqual(first.current);
  });

  for (const decision of ["Approve", "Reject", "Cancel"]) test(`reviewer can ${decision} after reloading the pending run`, async ({ page }) => {
    const org = await openStudio(page);
    const id = await start(page, "approval");
    const status = async () => (await (await page.request.get(`/api/o/${org}/execution/runs/${id}`)).json()).status;
    await expect.poll(status).toBe("waiting_for_human");
    await page.reload();
    const banner = page.getByRole("region", { name: "Live human approval" }).first();
    await expect(banner).toBeVisible();
    if (decision === "Cancel") {
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect.poll(status).toBe("cancelled");
      return;
    }
    const review = banner.getByRole("button", { name: "Review decisions" });
    if (await review.isVisible()) await review.click();
    await expect(banner.getByLabel("Review preview")).toContainText("بررسی درخواست خرید");
    await banner.getByRole("button", { name: decision, exact: true }).click();
    await expect.poll(status).toBe("completed");
    const result = await (await page.request.get(`/api/o/${org}/execution/runs/${id}`)).json();
    expect(result.output.decision).toBe(decision === "Approve" ? "approved" : "rejected");
  });
});

test("curate and recall three memory kinds without code", async ({ page }) => {
  test.setTimeout(120000);
  const org = await openStudio(page);
  await start(page, "intake");
  const project = await page.request.post(`/api/o/${org}/projects`, { data: { name: "Shipping project" } });
  expect(project.status()).toBe(201);
  await page.goto(`/o/${org}/org/agents`);
  await page.getByRole("button", { name: "Create agent" }).first().click();
  await expect(page.getByRole("button", { name: "Edit agent", exact: true })).toBeVisible();
  await page.goto(`/o/${org}/org/memory`);
  await expect(page.getByRole("heading", { name: "Memory explorer" })).toBeVisible();
  const scope = page.getByLabel("Namespace scope");
  const add = page.getByRole("button", { name: "Add memory" });
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save memory" });
  await expect(add).toBeEnabled();
  for (const [kind, content, field, value] of [
    ["semantic", "مقصد ارسال سفارش‌ها شیراز است", "Subject", "پيگيري كالا"],
    ["episodic", "The shipment arrived ahead of schedule", "Lesson", "Allow extra transit time"],
    ["procedural", "Check the shipping address before dispatch", "Steps", "Check the postal code"],
  ]) {
    await add.click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Memory kind").selectOption(kind);
    await dialog.getByLabel("Memory content").fill(content);
    await dialog.getByLabel(field, { exact: true }).fill(value);
    await save.click();
    await expect(dialog).toBeHidden();
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Memories (3)" })).toBeVisible();
  await page.getByPlaceholder("Ask a question or search recalled facts…").fill("پیگیری کالا");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByTestId("memory-relevance-badge")).toHaveCount(1);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await dialog.getByLabel("Subject").fill("اصلاح مقصد");
  await save.click();
  const row = page.getByRole("listitem").filter({ hasText: "اصلاح مقصد" });
  await row.getByRole("button", { name: "Delete" }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(row).toHaveCount(0);
  await scope.selectOption("agent");
  await expect(page.getByLabel("Select agent")).toBeVisible();
  await add.click();
  await dialog.getByLabel("Memory content").fill("Reserve a courier for the morning shift.");
  await save.click();
  await expect(page.getByText("Reserve a courier for the morning shift.")).toBeVisible();
  await scope.selectOption("workflow");
  await expect(page.getByLabel("Select workflow")).toBeVisible();
  await add.click();
  await dialog.getByLabel("Memory content").fill("Return the tracking number to the customer.");
  await save.click();
  await expect(page.getByText("Return the tracking number to the customer.")).toBeVisible();
  await expect(page.getByText("Reserve a courier for the morning shift.")).toHaveCount(0);
  await scope.selectOption("project");
  await page.getByLabel("Select project").selectOption({ label: "Shipping project" });
  await add.click();
  await dialog.getByLabel("Memory content").fill("Ship the tracking labels separately.");
  await save.click();
  await expect(page.getByText("Ship the tracking labels separately.")).toBeVisible();
  await scope.selectOption("user");
  await add.click();
  await dialog.getByLabel("Memory content").fill("I prefer to receive notifications by email.");
  await save.click();
  await expect(page.getByText("I prefer to receive notifications by email.")).toBeVisible();
  await scope.selectOption("organization");
  await expect(page.getByRole("heading", { name: "Memories (2)" })).toBeVisible();
  await expect(page.getByText("Reserve a courier for the morning shift.")).toHaveCount(0);
});
