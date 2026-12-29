import type { TopicQueueState } from "@multi-agent/types";
import { commandQueue, dispatchKey, observeRun } from "../apps/server/src/triggers/topicQueueState";
import { TopicQueueWorker } from "../apps/server/src/triggers/topicQueueWorker";
import { runDispatchContext } from "../apps/server/src/runtime/runDispatchContext";
import { createRunsRouter } from "../apps/server/src/api/runs";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { seedUs2, jsonRequest } from "./organizationUs2Fixtures";

const topics = Array.from({ length: 55 }, (_, i) => "topic-" + i);
const preview = () => commandQueue(null, { action: "preview", scope: "ALL" });
const ready = () => observeRun(preview(), { id: "p", status: "completed", output: {
  status: "preview", selector: "all", pending: topics.length, existing: 3, queuePages: [topics.slice(0, 40), topics.slice(40)],
} });
function start() {
  const queue = ready();
  return commandQueue(queue, { id: queue.id, action: "start" });
}
function finish(q: TopicQueueState, status = "complete") {
  return observeRun(q, { id: "run-" + q.receipts.length, status: "completed",
    output: { status, selector: q.topics[q.receipts.length] } });
}

test("validates the full preview and rejects stale or overlapping commands", () => {
  const q = start();
  expect(q.topics).toEqual(topics);
  expect(() => commandQueue(q, { action: "start", id: q.id })).toThrow();
  expect(() => commandQueue(q, { action: "pause", id: "stale" })).toThrow();
  expect(() => commandQueue(q, { action: "preview", scope: "all", id: q.id })).toThrow();
  for (const next of [["one"], ["one", "one"], ["one", "../other"]]) {
    expect(observeRun(preview(), { id: "p", status: "completed", output: {
      status: "preview", selector: "all", next, pending: 2, existing: 0,
    } }).status).toBe("failed");
  }
});

test("pause waits for the current run, reviews stop the queue and resume continues in order", () => {
  let q = start();
  q = commandQueue(q, { action: "pause", id: q.id });
  q = observeRun(q, { id: "run-0", status: "waiting_for_human" });
  expect(q.status).toBe("pausing");
  q = finish(q);
  expect(q.status).toBe("paused");
  q = commandQueue(q, { action: "resume", id: q.id });
  for (let i = 0; i < 3; i++) q = finish(q, "needs_review");
  expect(q.status).toBe("paused");
  expect(q.error).toContain("Three consecutive");
  q = commandQueue(q, { action: "resume", id: q.id });
  for (let i = 4; i < topics.length; i++) q = finish(q);
  expect(q.status).toBe("completed");
  expect(q.receipts.map(r => r.topic)).toEqual(topics);
});

test("runtime errors and mismatched output never advance the cursor", () => {
  const q = start();
  for (const stopped of [observeRun(q, { id: "bad", status: "failed" }), finish(q, "execution_failed"), finish(q, "unrecognized"),
    observeRun(q, { id: "bad", status: "completed", output: { selector: "wrong", status: "complete" } })]) {
    expect(stopped.status).toBe("paused");
    expect(stopped.receipts).toHaveLength(0);
    const retry = commandQueue(stopped, { id: stopped.id, action: "resume" });
    expect(dispatchKey(retry)).not.toBe(dispatchKey(q));
  }
});

test("a fresh worker reattaches after admission, handles concurrent ticks and rechecks user access", async () => {
  let state = start();
  const admitted = new Map<string, Record<string, unknown>>();
  const client = {
    release: jest.fn(),
    query: jest.fn(async (sql: string, args: string[] = []) => {
      if (sql.includes("SELECT workflow_id,owner_id")) return { rows: [{ workflow_id: "wf", owner_id: "u" }] };
      if (sql.includes("SELECT state")) {
        expect(sql).toContain("FOR UPDATE SKIP LOCKED");
        expect(args).toEqual(["org", "wf", "u"]);
        return { rows: [{ state }] };
      }
      if (sql.includes("SELECT id,status,output")) return { rows: [admitted.get(args[3])].filter(Boolean) };
      if (sql.includes("UPDATE studio_topic_queues")) state = JSON.parse(args[3]);
      return { rows: [] };
    }),
  };
  const db = { connect: async () => client, query: async () => ({ rows: [{ tenant_id: "org" }] }) };
  const studio = {
    getOrganizationProfile: async () => ({ status: "active" }), isOrganizationUserActive: async () => true,
    getMembership: jest.fn().mockResolvedValue({ status: "active", role: "member" }),
    listAgents: async () => [{ id: "writer" }, { id: "unrelated" }],
    getWorkflow: async (id: string) => ({ id, nodes: id === "wf" ? [
      { type: "input", contract: { inputSchema: { title: "Studio topic queue v1" } }, config: {} },
      { type: "dynamic_fanout", config: { workflowId: "child" } },
    ] : [{ type: "agent", config: { agentId: "writer" } }] }),
  };
  const runs = { startRun: jest.fn(async body => {
    expect(runDispatchContext.getStore()?.organizationId).toBe("org");
    expect(body.agents).toEqual([{ id: "writer" }]);
    expect(body.input).toEqual({ scope: "topic-0", preview: false, limit: 1 });
    admitted.set(body.metadata.triggerDispatchKey, { id: "r", status: "running" });
    return "r";
  }) };
  const worker = () => new TopicQueueWorker(db as never, db as never, studio as never, runs as never);
  const original = state;
  const first = worker();
  await Promise.all([first.tick(), first.tick()]);
  expect(state.runId).toBe("r");
  state = original; // simulate a lost queue commit after the run was saved
  const recovered = worker();
  await recovered.tick();
  expect(state.runId).toBe("r");
  admitted.set(dispatchKey(state), { id: "r", status: "completed", output: { selector: "topic-0", status: "complete" } });
  await recovered.tick();
  expect(state.receipts).toHaveLength(1);
  studio.getMembership.mockResolvedValue({ status: "active", role: "viewer" });
  await recovered.tick();
  expect(state.status).toBe("paused");
  expect(runs.startRun).toHaveBeenCalledTimes(1);
});

afterEach(() => { jest.restoreAllMocks(); });

test("queue routes isolate owners and organizations, enforce permissions and reject stale starts", async () => {
  jest.replaceProperty(process, "env", { ...process.env, ORG_MEMBERSHIP_ENFORCEMENT: "enforce" });
  const studio = new InMemoryStudioStore();
  await seedUs2(studio);
  await seedUs2(studio, "org-b");
  const owner = { userId: "owner", tenantId: "org-a" };
  await studio.saveWorkflow({ id: "wf", nodes: [
    { type: "input", contract: { inputSchema: { title: "Studio topic queue v1" } } },
  ], edges: [] } as never, owner);
  const records = new Map<string, TopicQueueState>();
  const client = {
    release: jest.fn(),
    query: async (sql: string, args: string[] = []) => {
      const key = JSON.stringify(args.slice(0, 3));
      if (sql.includes("INSERT INTO studio_topic_queues")) records.set(key, JSON.parse(args[3]));
      const rows = sql.includes("SELECT state") && records.has(key) ? [{ state: records.get(key) }] : [];
      return { rows, rowCount: rows.length };
    },
  };
  const pool = { query: client.query, connect: async () => client };
  const router = (principal: typeof owner) => createRunsRouter(undefined, undefined, studio,
    () => principal, undefined, { pool, discovery: pool }).app;
  const path = "/topic-queues/wf";
  const api = router(owner);
  const post = (body: unknown) => jsonRequest("POST", body);
  const command = post({ action: "preview", scope: "all", topics: ["injected"] });
  const created = await api.request(path, command);
  expect(created.status).toBe(202);
  const initial = await created.json() as TopicQueueState;
  expect(initial.topics).toEqual([]);
  expect((await api.request(path, command)).status).toBe(409);
  expect((await api.request(path, post({ action: "start", id: "wrong" }))).status).toBe(409);
  expect(await (await api.request(path)).json()).toEqual(initial);
  for (const other of [{ ...owner, tenantId: "org-b" }, { ...owner, userId: "admin" }]) {
    expect(await (await router(other).request(path)).json()).toBeNull();
    expect((await router(other).request(path, command)).status).toBe(404);
  }
  expect((await router({ ...owner, userId: "viewer" }).request(path, command)).status).toBe(403);
  const queue = ready();
  records.set(JSON.stringify(["org-a", "wf", "owner"]), queue);
  for (const action of ["start", "pause"]) {
    const result = await api.request(path, post({ action, id: queue.id }));
    expect(result.status).toBe(202);
    expect(await result.json()).toMatchObject({ status: action === "start" ? "running" : "pausing" });
  }
});
