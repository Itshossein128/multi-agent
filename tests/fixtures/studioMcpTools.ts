import { createAgentRecord, createToolRecord, type WorkflowDefinition } from "@multi-agent/types";
import { createStudioToolComposition } from "../../apps/server/src/studio/studioToolComposition";
import { TaskService } from "../../apps/server/src/api/studio/taskService";
import { InMemoryRunStore } from "../../apps/server/src/runtime/runStore";
import { studioRunActor } from "../../apps/server/src/runtime/studioToolRunContext";
import { dataOnlyFingerprint } from "../../apps/server/src/studio/studioToolPolicyService";
import { InMemoryStudioStore } from "../../src/studio/infrastructure/in-memory-studio-store";
import type { StudioStore } from "../../src/studio/contracts";
import type { OrganizationScopeRunner } from "../../src/studio/infrastructure/organizationJobScope";
import { ToolRuntime } from "../../src/tools/toolRuntime";
import { studioToolId } from "../../src/tools/studioToolCatalog";
import { STUDIO_OPERATIONS, type StudioOperation, type StudioToolGrant } from "../../src/tools/studioToolContracts";

export const personA = { userId: "studio-user-a", tenantId: "studio-org-a" };
export const personB = { userId: "studio-user-b", tenantId: "studio-org-b" };
export const fixtureStamp = "2026-01-01T00:00:00.000Z";
const firstNode = "studio-node";
export const organizationGrant = { kind: "organization" } as const;

export async function studioFixture(options: {
  store?: StudioStore;
  scope?: OrganizationScopeRunner;
  operations?: readonly StudioOperation[];
} = {}) {
  const store = options.store ?? new InMemoryStudioStore();
  const runScope = <T>(tenantId: string, fn: () => Promise<T>) => options.scope
    ? options.scope({ organizationId: tenantId, source: "studio.tool.test" }, fn) : fn();
  const tasks = new TaskService(store);
  const runs = new InMemoryRunStore();
  const operations = options.operations ?? STUDIO_OPERATIONS;
  const adapter = createStudioToolComposition({
    store, tasks: () => tasks, resolveActor: studioRunActor(store, runs, async () => {}),
    durable: true, scope: options.scope, operations,
  });
  const runtime = new ToolRuntime(5000, false, undefined, undefined, undefined, undefined, adapter);
  for (const [person, projectId] of [[personA, "studio-project-a"], [personB, "studio-project-b"]] as const) {
    await runScope(person.tenantId, async () => {
      await store.createOrganizationProfile({ id: person.tenantId, ownerId: person.userId, name: person.tenantId,
        slug: person.tenantId, description: "", status: "active", config: {}, createdAt: fixtureStamp, updatedAt: fixtureStamp }, person);
      await store.saveProject({ id: projectId, tenantId: person.tenantId, ownerId: person.userId, name: projectId, nameSource: "manual",
        description: "", status: "active", settings: {}, createdAt: fixtureStamp, updatedAt: fixtureStamp }, person);
    });
  }
  const lookup = { ...createToolRecord({ name: "fixture_lookup", impact: "read-only" }), id: "fixture-lookup" };
  const lookupGrant: StudioToolGrant = { toolId: lookup.id, accessLevel: "read", resourceScope: organizationGrant, toolFingerprint: dataOnlyFingerprint(lookup) };
  await runScope(personA.tenantId, () => store.saveTool(lookup, personA));
  const legacy = { ...createToolRecord({ name: "studio_task_tool" }), id: "saved-legacy" };
  await runScope(personA.tenantId, () => store.saveTool(legacy, personA));

  async function begin(agentId: string, names: readonly StudioOperation[], options: { legacy?: boolean; delegates?: boolean; useLookup?: boolean } = {}) {
    const tools = await runScope(personA.tenantId, () => store.listTools(personA));
    const selected = [...names.map(studioToolId), ...(options.legacy ? [legacy.id] : []), ...(options.useLookup ? [lookup.id] : [])];
    const agent = await runScope(personA.tenantId, () => store.saveAgent({
      ...createAgentRecord({ name: agentId, tools: selected, executionMode: "react" }), id: agentId,
    }, personA));
    const invocation = names.map((name): StudioToolGrant => ({
      toolId: studioToolId(name), accessLevel: name === "task_get" || name === "task_list" ? "read" : "write", resourceScope: organizationGrant,
    }));
    if (options.useLookup) invocation.push(lookupGrant);
    if (names.length || !options.legacy) {
      await runScope(personA.tenantId, () => store.putStudioToolPolicy({
        tenantId: personA.tenantId, agentId, version: 1, invocation, delegation: options.delegates ? [lookupGrant] : [],
        updatedAt: fixtureStamp, updatedBy: personA.userId,
      }, 0));
    }
    const workflow: WorkflowDefinition = {
      id: "studio-workflow", name: "Studio test workflow", updatedAt: fixtureStamp,
      nodes: [{ id: firstNode, type: "agent", position: { x: 0, y: 0 }, config: { agentId, activeTools: selected } }], edges: [],
    };
    const newRun = (runId: string) => {
      runs.create({ id: runId, workflowId: workflow.id, status: "running", startedAt: fixtureStamp, input: {}, metadata: {}, ownerId: personA.userId,
        tenantId: personA.tenantId, initiatorKind: "user" }, undefined, { workflow, agents: [agent], tools }, personA);
      return { runId, nodeId: firstNode, agentId, credentialPrincipal: { tenantId: personA.tenantId, principalId: personA.userId },
        authorizedToolIds: selected, approvalGranted: true };
    };
    return { agent, tools, newRun, context: newRun(`run-${agentId}`), resolvedTools: tools.filter((tool) => selected.includes(tool.id)) };
  }

  return { store, tasks, runtime, runs, begin, runScope, lookup, legacy };
}

export async function dropCliReplyAfterCommit(
  runtime: ToolRuntime,
  caller: Awaited<ReturnType<Awaited<ReturnType<typeof studioFixture>>["begin"]>>,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const { request } = await import("node:http");
  const { startCliMcpBridge } = await import("../../src/agents/runtime/cliMcpBridge");
  let drop: (() => void) | undefined;
  let committed = false;
  const bridge = await startCliMcpBridge({
    runId: caller.context.runId, nodeId: caller.context.nodeId, agentId: caller.agent.id,
    credentialPrincipal: caller.context.credentialPrincipal, resolvedTools: caller.resolvedTools, toolRuntime: runtime,
    onEvent(event) {
      if (event.type === "tool.completed") {
        committed = true;
        drop?.();
      }
    },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const body = JSON.stringify({ name, arguments: args });
      const req = request(bridge.url + "/tools/call", {
        method: "POST", headers: { authorization: `Bearer ${bridge.token}`,
          "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      }, (res) => {
        res.resume();
        res.on("end", () => reject(new Error("Received the tool reply before the simulated disconnect")));
      });
      drop = () => req.destroy(new Error("Fixture disconnected after commit"));
      req.on("error", (error) => committed ? resolve() : reject(error));
      req.setTimeout(8000, () => req.destroy(new Error("Fixture tool call timed out")));
      req.end(body);
    });
  } finally { await bridge.close(); }
}
