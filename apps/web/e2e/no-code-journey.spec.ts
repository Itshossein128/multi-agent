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
    await page.getByLabel(/System prompt/).fill("Write a concise draft in the language of the request.");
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
