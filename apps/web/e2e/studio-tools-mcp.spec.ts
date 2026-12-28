import { expect, test, type Page } from "@playwright/test";

async function openStudio(page: Page) {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const password = "Studio-MCP-E2E-Password!";
  await page.goto("/register");
  await page.getByLabel("Email").fill(`studio-mcp-${suffix}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm Password").fill(password);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page).toHaveURL(/\/onboarding\/organization/, { timeout: 30_000 });
  await page.getByPlaceholder("Acme Studio").fill(`MCP ${suffix}`);
  await page.getByRole("button", { name: /Create organization/i }).click();
  await expect(page).toHaveURL(/\/o\/[^/]+\/projects/, { timeout: 30_000 });
  const slug = page.url().match(/\/o\/([^/]+)/)![1];
  const project = await page.request.post(`/api/o/${slug}/projects`, { data: { name: "Board project" } });
  expect(project.status()).toBe(201);
  return { slug, projectId: (await project.json()).id as string };
}

test("P1 the board keeps one card, replays idempotent creates, and rejects a stale move from the same observation", async ({ page }) => {
  test.setTimeout(120_000);
  const { slug, projectId } = await openStudio(page);
  const api = `/api/o/${slug}/tasks`;
  const title = "Revision-checked Studio task";
  const createKey = `task-create-${Date.now()}`;
  const created = await page.request.post(api, {
    headers: { "Idempotency-Key": createKey },
    data: { action: "create", projectId, title },
  });
  expect(created.status()).toBe(200);
  const { task } = await created.json();
  expect(task.revision).toBeTruthy();
  const replayed = await page.request.post(api, {
    headers: { "Idempotency-Key": createKey },
    data: { action: "create", projectId, title },
  });
  expect(replayed.status()).toBe(200);
  expect((await replayed.json()).task.id).toBe(task.id);
  const first = await page.request.post(api, {
    data: { action: "move", taskId: task.id, expectedRevision: task.revision, toStatus: "ready" },
  });
  expect(first.status()).toBe(200);
  const stale = await page.request.post(api, {
    data: { action: "move", taskId: task.id, expectedRevision: task.revision, toStatus: "cancelled" },
  });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "BOARD_CONFLICT", details: { currentStatus: "ready" } });
  const commentKey = `comment-${Date.now()}`;
  const commentRes = await page.request.post(`/api/o/${slug}/execution/studio/tasks/${task.id}/comments`, {
    headers: { "Idempotency-Key": commentKey },
    data: { content: "Verified board comment" },
  });
  expect(commentRes.status()).toBe(201);
  const commentReplay = await page.request.post(`/api/o/${slug}/execution/studio/tasks/${task.id}/comments`, {
    headers: { "Idempotency-Key": commentKey },
    data: { content: "Verified board comment" },
  });
  expect(commentReplay.status()).toBe(201);
  expect((await commentReplay.json()).id).toBe((await commentRes.json()).id);
  await page.goto(`/o/${slug}/tasks`);
  await expect(page.getByText(title, { exact: true })).toHaveCount(1);
  const board = await (await page.request.get(api)).json();
  expect(board.tasks).toContainEqual(expect.objectContaining({ id: task.id, status: "ready" }));
});

test("P2 separate agents with the same name replay idempotently, start unassigned, and can be selected by stable ID", async ({ page }) => {
  test.setTimeout(120_000);
  const { slug, projectId } = await openStudio(page);
  const api = `/api/o/${slug}`;
  const agentName = "Studio reviewer";
  const create = (key: string) => page.request.post(`${api}/execution/studio/agents`, {
    headers: { "Idempotency-Key": key },
    // Saving an assignment may dispatch a run. Keep this identity test off live providers.
    data: { name: agentName, backend: { type: "local", provider: "ollama", model: "e2e-reviewer", baseUrl: "http://127.0.0.1:9" } },
  });
  const first = await create("first-reviewer");
  const firstReplay = await create("first-reviewer");
  const second = await create("second-reviewer");
  expect(first.status()).toBe(201);
  expect(firstReplay.status()).toBe(201);
  expect(second.status()).toBe(201);
  const a = await first.json();
  const aReplay = await firstReplay.json();
  const b = await second.json();
  expect(aReplay.id).toBe(a.id);
  expect(a.id).not.toEqual(b.id);
  const initialBoard = await (await page.request.get(`${api}/tasks`)).json();
  expect(initialBoard.tasks.filter((t: { assignedAgent?: string }) => t.assignedAgent === a.id || t.assignedAgent === b.id)).toHaveLength(0);
  await page.goto(`/o/${slug}/org/agents`);
  await expect(page.getByText(agentName, { exact: true })).toHaveCount(2);
  const created = await page.request.post(`${api}/tasks`, { data: { action: "create", projectId, title: "Assign the second reviewer" } });
  expect(created.status()).toBe(200);
  const { task } = await created.json();
  await page.goto(`/o/${slug}/tasks`);
  await page.getByText(task.title, { exact: true }).click();
  const assignee = page.getByLabel("Assigned Agent");
  await assignee.selectOption(b.id);
  await page.getByRole("button", { name: "Save Changes" }).click();
  await expect.poll(async () => {
    const board = await (await page.request.get(`${api}/tasks`)).json();
    return board.tasks.find((candidate: { id: string }) => candidate.id === task.id)?.assignedAgent;
  }).toBe(b.id);
});
