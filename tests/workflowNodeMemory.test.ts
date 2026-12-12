import { randomUUID } from "node:crypto";
import { createAgentRecord, nowIso, createEdge, createEmptyDefinition, createNode, type MemoryNodeConfig } from "@multi-agent/types";
import { Command } from "@langchain/langgraph";
import { compileWorkflow } from "../apps/server/src/compiler/workflowCompiler";
import { WorkflowMemoryStore } from "../apps/server/src/runtime/workflowMemory";
import { runStudioMigrations } from "../src/studio/infrastructure/migrate";
import { withOrganization } from "../src/studio/infrastructure/withOrganization";
import type { PgPool } from "../src/memory/infrastructure";

function workflow(id: string, ...steps: Array<[MemoryNodeConfig["memoryType"], MemoryNodeConfig["mode"]]>) {
  const pos = { x: 0, y: 0 };
  const nodes = [createNode("input", pos), ...steps.map(([memoryType, mode]) =>
    createNode("memory", pos, { memoryType, mode, key: "یادداشت" })), createNode("output", pos)];
  return { ...createEmptyDefinition(), id, nodes,
    edges: nodes.slice(1).map((node, i) => createEdge({ source: nodes[i].id, target: node.id })) };
}

test("shared and short term keys never shadow one another or survive a new invocation", async () => {
  const { graph } = compileWorkflow(workflow("local", ["short_term", "write"], ["shared", "read_write"],
    ["short_term", "read"], ["shared", "read_write"]), []);
  for (const input of [{ text: "اول" }, { text: "دوم" }]) {
    const state = await graph.invoke({ input });
    expect(state.output).toEqual({ previous: input, current: input });
    expect(state.memory).toEqual({ یادداشت: input });
    expect(state.sharedMemory).toEqual({ یادداشت: input });
  }
});

test("two agents see the same shared key even after the preceding output changes", async () => {
  const pos = { x: 0, y: 0 };
  const agents = ["Writer", "Reviewer"].map(name => createAgentRecord({ name }));
  const nodes = [createNode("input", pos), createNode("memory", pos, {
    memoryType: "shared", mode: "write", key: "brief",
  }), ...agents.map(agent => createNode("agent", pos, { agentId: agent.id })), createNode("output", pos)];
  const definition = { ...createEmptyDefinition(), nodes,
    edges: nodes.slice(1).map((node, i) => createEdge({ source: nodes[i].id, target: node.id })) };
  const contexts: unknown[] = [];
  const { graph } = compileWorkflow(definition, agents, {
    runtime: { async *execute(execution) {
      contexts.push(execution.runtimeState?.sharedMemory);
      yield { type: "agent.completed" as const, timestamp: nowIso(), agentId: execution.agent.id,
        nodeId: execution.nodeId, runId: execution.runId, payload: { content: "updated" } };
    } },
  });
  const input = { text: "original" };
  await graph.invoke({ input });
  expect(contexts).toEqual([{ brief: input }, { brief: input }]);
});

test.each(["__proto__", "workflowInput", "sharedMemory", " key ", "a".repeat(257)])("reject ambiguous key %s", key => {
  const definition = workflow("invalid", ["short_term", "read"]);
  (definition.nodes[1].config as MemoryNodeConfig).key = key;
  expect(() => compileWorkflow(definition, [])).toThrow(/memory key/);
});

test("persistent mode fails explicitly without storage", async () => {
  const { graph } = compileWorkflow(workflow("local", ["long_term", "write"]), []);
  await expect(graph.invoke({ input: {} })).rejects.toThrow(/Long-term memory/);
});

const connectionString = process.env.MEMORY_TEST_DATABASE_URL;
(connectionString ? describe : describe.skip)("workflow memory in PostgreSQL", () => {
  const schema = "wm_" + randomUUID().replace(/-/g, "");
  const scope = { tenantId: "tenant", principalId: "user", workflowId: "workflow", key: "یادداشت" };
  let pool: PgPool & { end(): Promise<void> };
  beforeAll(async () => {
    const { Pool } = require("pg");
    pool = new Pool({ connectionString, options: `-c search_path=${schema},public` });
    await pool.query(`CREATE SCHEMA ${schema}`);
    await runStudioMigrations(pool);
    await withOrganization(pool, scope.tenantId, "service", async client => {
      await client.query(`INSERT INTO studio_workflows (id, tenant_id, owner_id, name, definition, created_at, updated_at)
        VALUES ('workflow','tenant','user','test','{}',now(),now())`);
    });
  }, 30000);
  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  });
  const execute = (mode: MemoryNodeConfig["mode"], input: Record<string, unknown>, principal = scope) =>
    compileWorkflow(workflow(principal.workflowId, ["long_term", mode]), [], {
      workflowMemory: new WorkflowMemoryStore(pool), credentialPrincipal: principal,
    }).graph.invoke({ input }).then(state => state.output);

  test("new runtime instances recall only the same workflow, tenant and user", async () => {
    const first = { text: "تهران", urgent: false };
    const second = { text: "شیراز" };
    expect(await execute("write", first)).toEqual(first);
    for (const other of [{ tenantId: "other" }, { principalId: "other" }, { workflowId: "other" }]) {
      expect(await execute("read", second, { ...scope, ...other })).toEqual({ found: false });
    }
    expect(await execute("read_write", second)).toEqual({ previous: first, current: second });
    expect(await execute("read", {})).toEqual(second);
  });

  test("approval checkpoints defer durable writes until resume", async () => {
    const definition = workflow(scope.workflowId, ["long_term", "write"]);
    const approval = createNode("approval", { x: 0, y: 0 }, {
      message: "Save?", approvalType: "manual", reviewInput: true, allowedDecisions: ["approved"],
    });
    definition.nodes.splice(1, 0, approval);
    definition.edges.splice(0, 1, createEdge({ source: definition.nodes[0].id, target: approval.id }),
      createEdge({ source: approval.id, target: definition.nodes[2].id }));
    const principal = { ...scope, principalId: "reviewer" };
    const options = { runId: randomUUID(), credentialPrincipal: principal, workflowMemory: new WorkflowMemoryStore(pool) };
    const { graph } = compileWorkflow(definition, [], options);
    const input = { note: "بازبینی" };
    await graph.invoke({ input });
    expect(await execute("read", {}, principal)).toEqual({ found: false });
    await graph.invoke(new Command({ resume: { decision: "approved" } }) as Parameters<typeof graph.invoke>[0]);
    expect(await execute("read", {}, principal)).toMatchObject({ reviewedInput: input });
  });

  test("deleting a workflow removes its stored values", async () => {
    const principal = { ...scope, workflowId: "temporary" };
    await withOrganization(pool, scope.tenantId, "service", async client => {
      await client.query(`INSERT INTO studio_workflows (id, tenant_id, owner_id, name, definition, created_at, updated_at)
        VALUES ('temporary','tenant','user','temporary','{}',now(),now())`);
    });
    await execute("write", { text: "temporary" }, principal);
    await withOrganization(pool, scope.tenantId, "service", async client => {
      await client.query("DELETE FROM studio_workflows WHERE tenant_id=$1 AND id=$2", [scope.tenantId, principal.workflowId]);
    });
    expect(await execute("read", {}, principal)).toEqual({ found: false });
  });

  test("concurrent first writes form one chain, invalid replacements leave the value intact", async () => {
    const store = new WorkflowMemoryStore(pool);
    const exchange = (value: unknown, validate = () => {}) =>
      store.execute({ ...scope, key: "race", mode: "read_write", value, validate });
    const results = await Promise.all([exchange(1), exchange(2)]);
    expect(results).toContainEqual(expect.objectContaining({ previous: null }));
    expect(results).toContainEqual(expect.objectContaining({ previous: expect.any(Number) }));
    await expect(exchange({ password: "private" })).rejects.toThrow(/sensitive/);
    await expect(exchange("x".repeat(70000))).rejects.toThrow(/bounded/);
    await expect(exchange(5, () => { throw new Error("invalid schema"); })).rejects.toThrow("invalid schema");
    expect(await exchange(6)).toMatchObject({ previous: (results[0] as { previous: number | null }).previous === null ? 2 : 1 });
  });
});
