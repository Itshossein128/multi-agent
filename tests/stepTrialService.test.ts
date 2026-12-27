import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  createToolRecord,
  nowIso,
  type AgentRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { createRunsRouter } from "../apps/server/src/api/runs";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import { classifyStepTrialEffects, executeStepTrial, getRecentStepInput } from "../apps/server/src/runtime/stepTrialService";

const principal = { userId: "user-trial", tenantId: "tenant-trial", principalKind: "user" as const };

function json(method: string, body?: unknown) {
  return { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) };
}

async function seedStudio() {
  const studioStore = new InMemoryStudioStore();
  const agent = { ...createAgentRecord({ name: "Writer", backend: { type: "api", provider: "openai", model: "gpt-test" } }), id: "agent-writer" };
  const tool = { ...createToolRecord({ name: "Echo", category: "function" }), id: "tool-echo" };
  const mcp = { ...createToolRecord({ name: "Docs", category: "mcp" }), id: "tool-mcp" };
  const input = createNode("input", { x: 0, y: 0 });
  const writer = createNode("agent", { x: 1, y: 0 }, { agentId: agent.id, label: "Writer" });
  writer.contract = { version: 1, inputSchema: { type: "object", required: ["topic"], properties: { topic: { type: "string" } } } };
  const condition = createNode("condition", { x: 2, y: 0 });
  condition.config = { branches: [{ key: "pass", label: "Pass" }, { key: "revise", label: "Revise" }] };
  const memory = createNode("memory", { x: 3, y: 0 }, { key: "draft", mode: "write" });
  const toolNode = createNode("tool", { x: 4, y: 0 }, { toolId: tool.id });
  const mcpNode = createNode("tool", { x: 5, y: 0 }, { toolId: mcp.id });
  const approval = createNode("approval", { x: 6, y: 0 });
  approval.config = { message: "Approve draft?", approvalType: "manual", timeoutSeconds: 30 };
  const child = {
    ...createEmptyDefinition("Child"),
    id: "wf-child",
    nodes: [createNode("input", { x: 0, y: 0 }), createNode("output", { x: 1, y: 0 })],
    edges: [] as WorkflowDefinition["edges"],
  };
  child.edges = [createEdge({ source: child.nodes[0]!.id, target: child.nodes[1]!.id })];
  const subgraph = createNode("subgraph", { x: 7, y: 0 }, { workflowId: child.id });
  const split = createNode("parallel_split", { x: 8, y: 0 });
  const join = createNode("parallel_join", { x: 9, y: 0 });
  const output = createNode("output", { x: 10, y: 0 });
  const workflow: WorkflowDefinition = {
    ...createEmptyDefinition("Trial Workflow"),
    id: "wf-trial",
    nodes: [input, writer, condition, memory, toolNode, mcpNode, approval, subgraph, split, join, output],
    edges: [
      createEdge({ source: input.id, target: writer.id }),
      createEdge({ source: writer.id, target: condition.id }),
      createEdge({ source: condition.id, target: memory.id, kind: "conditional", branchKey: "pass" }),
      createEdge({ source: condition.id, target: writer.id, kind: "conditional", branchKey: "revise" }),
      createEdge({ source: memory.id, target: toolNode.id }),
      createEdge({ source: toolNode.id, target: mcpNode.id }),
      createEdge({ source: mcpNode.id, target: approval.id }),
      createEdge({ source: approval.id, target: subgraph.id, kind: "conditional", branchKey: "approved" }),
      createEdge({ source: subgraph.id, target: output.id }),
    ],
  };
  await studioStore.saveAgent({ ...agent, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
  await studioStore.saveTool({ ...tool, ownerId: principal.userId, tenantId: principal.tenantId } as never, principal);
  await studioStore.saveTool({ ...mcp, ownerId: principal.userId, tenantId: principal.tenantId } as never, principal);
  await studioStore.saveWorkflow({ ...child, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
  await studioStore.saveWorkflow({ ...workflow, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
  return { studioStore, workflow, agent, tool, mcp, nodes: { input, writer, condition, memory, toolNode, mcpNode, approval, subgraph, split, join, output } };
}

describe("single-step playground service", () => {
  test("classifies effects and executes all runnable types without writing RunStore history", async () => {
    const { studioStore, workflow, agent, tool, mcp, nodes } = await seedStudio();
    const store = new InMemoryRunStore();
    let agentCalls = 0;
    const runtime = {
      async *execute() {
        agentCalls += 1;
        yield { type: "llm.completed" as const, timestamp: nowIso(), payload: { model: "gpt-test", usage: { totalTokens: 12 }, durationMs: 4 } };
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: "drafted" } };
      },
    };
    const toolRuntime = { execute: jest.fn(async () => ({ ok: true })) };
    const memory = { execute: jest.fn(async ({ value }: { value: unknown }) => value) };
    const deps = { store, studioStore, agentRuntime: runtime, toolRuntime, workflowMemory: memory };

    expect(classifyStepTrialEffects(nodes.writer, workflow, [agent], [tool, mcp])).toContain("model_quota");
    expect(classifyStepTrialEffects(nodes.memory, workflow, [agent], [tool, mcp])).toEqual(["memory_write"]);
    expect(classifyStepTrialEffects(nodes.mcpNode, workflow, [agent], [tool, mcp])).toEqual(["mcp_tool"]);

    const condition = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.condition.id, input: { branch: "pass" } }, principal);
    expect(condition.status).toBe("completed");
    expect(condition.conditionDecision?.branch).toBe("pass");

    const inputTrial = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.input.id, input: { topic: "x" } }, principal);
    expect(inputTrial.status).toBe("completed");
    const outputTrial = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.output.id, input: { done: true } }, principal);
    expect(outputTrial.status).toBe("completed");

    for (const node of [nodes.writer, nodes.memory, nodes.toolNode, nodes.mcpNode, nodes.approval, nodes.subgraph]) {
      const gated = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: node.id, input: { topic: "hello" } }, principal);
      expect(gated.status).toBe("confirmation_required");
      expect(gated.requiredEffects.length).toBeGreaterThan(0);
    }
    expect(agentCalls).toBe(0);
    expect(toolRuntime.execute).not.toHaveBeenCalled();
    expect(memory.execute).not.toHaveBeenCalled();

    const liveAgent = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }, principal);
    expect(liveAgent.status).toBe("completed");
    expect(agentCalls).toBe(1);
    const liveTool = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.toolNode.id, input: { q: 1 }, confirmLiveSideEffects: true }, principal);
    expect(liveTool.status).toBe("completed");
    const liveMemory = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.memory.id, input: { draft: "v" }, confirmLiveSideEffects: true }, principal);
    expect(liveMemory.status).toBe("completed");
    const liveApproval = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.approval.id, input: {}, confirmLiveSideEffects: true }, principal);
    expect(liveApproval.status).toBe("completed");
    expect(store.list({}, principal)).toHaveLength(0);

    const liveSubgraph = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.subgraph.id, input: { topic: "nested" }, confirmLiveSideEffects: true }, principal);
    expect(liveSubgraph.status).toBe("completed");
    expect(store.list({}, principal)).toHaveLength(0);
  });

  test("confirmed subgraph trials enforce MAX_SUBGRAPH_DEPTH", async () => {
    const { studioStore, workflow, nodes } = await seedStudio();
    const nest = (id: string, childId?: string) => {
      const inputNode = createNode("input", { x: 0, y: 0 });
      const outputNode = createNode("output", { x: 2, y: 0 });
      const nested = childId ? createNode("subgraph", { x: 1, y: 0 }, { workflowId: childId }) : undefined;
      const definition: WorkflowDefinition = {
        ...createEmptyDefinition(id),
        id,
        nodes: nested ? [inputNode, nested, outputNode] : [inputNode, outputNode],
        edges: nested
          ? [createEdge({ source: inputNode.id, target: nested.id }), createEdge({ source: nested.id, target: outputNode.id })]
          : [createEdge({ source: inputNode.id, target: outputNode.id })],
      };
      return definition;
    };
    const level4 = nest("wf-depth-4");
    const level3 = nest("wf-depth-3", level4.id);
    const level2 = nest("wf-depth-2", level3.id);
    const level1 = nest("wf-depth-1", level2.id);
    for (const definition of [level4, level3, level2, level1]) {
      await studioStore.saveWorkflow({ ...definition, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    }
    await studioStore.saveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((node) => node.id === nodes.subgraph.id ? { ...node, config: { ...node.config, workflowId: level1.id } } : node),
      ownerId: principal.userId,
      tenantId: principal.tenantId,
    }, principal);
    const store = new InMemoryRunStore();
    const deps = { store, studioStore, agentRuntime: { async *execute() { /* unused */ } } };
    const deep = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.subgraph.id, input: {}, confirmLiveSideEffects: true }, principal);
    expect(deep.status === "failed" || deep.errorCode === "SUBGRAPH_DEPTH_EXCEEDED").toBe(true);
    expect(store.list({}, principal)).toHaveLength(0);
  });

  test("rejects structural nodes, contract failures, credentials, and cancelled trials", async () => {
    const { studioStore, workflow, nodes } = await seedStudio();
    const store = new InMemoryRunStore();
    const deps = { store, studioStore, agentRuntime: { async *execute() { /* unused */ } } };
    await expect(executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.split.id, input: {} }, principal))
      .rejects.toMatchObject({ code: "UNSUPPORTED_STEP_TRIAL_TYPE" });
    await expect(executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.join.id, input: {} }, principal))
      .rejects.toMatchObject({ code: "UNSUPPORTED_STEP_TRIAL_TYPE" });
    await expect(executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.writer.id, input: { nope: true } }, principal))
      .rejects.toMatchObject({ code: "CONTRACT_VIOLATION" });
    await expect(executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "x", apiKey: "sk-secret" } }, principal))
      .rejects.toMatchObject({ code: "CONTRACT_VIOLATION" });
    const controller = new AbortController();
    controller.abort();
    await expect(executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.condition.id, input: { branch: "pass" } }, principal, { signal: controller.signal }))
      .rejects.toBeTruthy();
  });

  test("recent input lookup is tenant-scoped, redacted, and does not mutate the source run", async () => {
    const { studioStore, workflow, nodes } = await seedStudio();
    const store = new InMemoryRunStore();
    store.create(
      { id: "run-hist", workflowId: workflow.id, status: "completed", startedAt: nowIso(), metadata: {}, ownerId: principal.userId, tenantId: principal.tenantId },
      { principalId: principal.userId, tenantId: principal.tenantId },
    );
    store.append("run-hist", {
      id: "ev1", runId: "run-hist", type: "node.started", timestamp: nowIso(), sequence: 1, nodeId: nodes.writer.id,
      payload: { input: { topic: "saved", apiKey: "sk-live-secret" } },
    });
    const before = JSON.stringify(store.events("run-hist"));
    const recent = await getRecentStepInput({ store, studioStore, agentRuntime: { async *execute() {} } }, workflow.id, nodes.writer.id, principal);
    expect(recent.available).toBe(true);
    expect(JSON.stringify(recent.input)).not.toContain("sk-live-secret");
    expect(JSON.stringify(store.events("run-hist"))).toBe(before);
    store.create(
      { id: "run-prod", workflowId: workflow.id, status: "completed", startedAt: "2099-01-01T00:00:00.000Z", metadata: {}, ownerId: principal.userId, tenantId: principal.tenantId, input: { topic: "run-input" } },
      { principalId: principal.userId, tenantId: principal.tenantId },
    );
    store.append("run-prod", {
      id: "ev-prod-1", runId: "run-prod", type: "log", timestamp: nowIso(), sequence: 1, nodeId: nodes.input.id,
      payload: { method: "updates", data: { node: nodes.input.id, values: { lastValue: { topic: "from-upstream", apiKey: "sk-live-secret" } } } },
    });
    store.append("run-prod", {
      id: "ev-prod-2", runId: "run-prod", type: "node.started", timestamp: nowIso(), sequence: 2, nodeId: nodes.writer.id,
      payload: { nodeType: "agent", attempt: 1, maxAttempts: 1, step: 2 },
    });
    const reconstructed = await getRecentStepInput({ store, studioStore, agentRuntime: { async *execute() {} } }, workflow.id, nodes.writer.id, principal);
    expect(reconstructed.available).toBe(true);
    expect(reconstructed.sourceRunId).toBe("run-prod");
    expect(JSON.stringify(reconstructed.input)).toContain("from-upstream");
    expect(JSON.stringify(reconstructed.input)).not.toContain("sk-live-secret");
    await expect(getRecentStepInput(
      { store, studioStore, agentRuntime: { async *execute() {} } },
      workflow.id,
      nodes.writer.id,
      { userId: "other", tenantId: "other-tenant" },
    )).rejects.toMatchObject({ status: 404 });
  });

  test("HTTP routes enforce permissions, isolation, and leave Runs History empty", async () => {
    const { studioStore, workflow, nodes, agent } = await seedStudio();
    const store = new InMemoryRunStore();
    const runtime = {
      async *execute(input: { agent: AgentRecord }) {
        if (input.agent.backend && "model" in input.agent.backend && input.agent.backend.model === "quota") {
          yield { type: "agent.failed" as const, timestamp: nowIso(), payload: { error: "quota exceeded" } };
          return;
        }
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: "ok" } };
      },
    };
    const executor = new RunExecutor(store, runtime, undefined, undefined, undefined, { execute: async () => ({ ok: true }) }, undefined, undefined, undefined, undefined, undefined, studioStore);
    const { app } = createRunsRouter(executor, async () => null, studioStore, async () => principal);

    const missing = await app.request("http://localhost/step-trial/recent-input");
    expect(missing.status).toBe(400);
    const recent = await app.request(`http://localhost/step-trial/recent-input?workflowId=${workflow.id}&nodeId=${nodes.writer.id}`);
    expect(recent.status).toBe(200);

    const unsupported = await app.request("http://localhost/step-trial", json("POST", { workflowId: workflow.id, nodeId: nodes.split.id, input: {} }));
    expect(unsupported.status).toBe(400);
    expect((await unsupported.json() as { code: string }).code).toBe("UNSUPPORTED_STEP_TRIAL_TYPE");

    const gated = await app.request("http://localhost/step-trial", json("POST", { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" } }));
    expect(gated.status).toBe(200);
    expect((await gated.json() as { status: string }).status).toBe("confirmation_required");

    const live = await app.request("http://localhost/step-trial", json("POST", { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }));
    expect(live.status).toBe(200);
    expect(store.list({}, principal)).toHaveLength(0);

    const denied = createRunsRouter(executor, async () => null, studioStore, async () => ({ ...principal, permissions: ["resources.read"] })).app;
    const forbidden = await denied.request("http://localhost/step-trial", json("POST", { workflowId: workflow.id, nodeId: nodes.condition.id, input: { branch: "pass" } }));
    expect(forbidden.status).toBe(403);

    const secretRecent = await app.request(`http://localhost/step-trial/recent-input?workflowId=${workflow.id}&nodeId=${nodes.writer.id}`);
    expect(JSON.stringify(await secretRecent.json())).not.toMatch(/sk-|api[_-]?key/i);

    await studioStore.saveAgent({ ...agent, ownerId: principal.userId, tenantId: principal.tenantId, backend: { type: "api", provider: "openai", model: "quota" } }, principal);
    const quota = await app.request("http://localhost/step-trial", json("POST", { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }));
    const quotaBody = await quota.json() as { status: string; errorCode?: string };
    expect(quotaBody.status === "failed" || quota.status >= 400).toBe(true);
  });

  test("applies workflow agent step config, migrates contracts, and validates outputs", async () => {
    const { studioStore, workflow, agent, tool, nodes } = await seedStudio();
    await studioStore.saveAgent({ ...agent, tools: [tool.id], ownerId: principal.userId, tenantId: principal.tenantId } as AgentRecord, principal);
    const configured = {
      ...workflow,
      nodes: workflow.nodes.map((node) => node.id === nodes.writer.id
        ? {
            ...node,
            contract: { inputSchema: { type: "object", required: ["topic"], properties: { topic: { type: "string" } } }, outputSchema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } },
            config: {
              ...node.config,
              activeTools: [tool.id],
              executionMode: "single_turn" as const,
              maxToolSteps: 2,
              modelSettingsOverride: { temperature: 0.1 },
              taskInstruction: "Stay concise",
            },
          }
        : node),
      ownerId: principal.userId,
      tenantId: principal.tenantId,
    };
    await studioStore.saveWorkflow(configured as WorkflowDefinition & { ownerId: string; tenantId: string }, principal);
    const store = new InMemoryRunStore();
    let seen: { nodeExecutionMode?: string; nodeMaxToolSteps?: number; modelSettingsOverride?: unknown; activeTools?: string[]; resolvedTools?: Array<{ id: string }>; taskInstruction?: string } | undefined;
    const runtime = {
      async *execute(input: { nodeExecutionMode?: string; nodeMaxToolSteps?: number; modelSettingsOverride?: unknown; activeTools?: string[]; resolvedTools?: Array<{ id: string }>; taskInstruction?: string }) {
        seen = input;
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: { ok: true } } };
      },
    };
    const deps = { store, studioStore, agentRuntime: runtime };
    const live = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }, principal);
    expect(live.status).toBe("completed");
    expect(seen?.nodeExecutionMode).toBe("single_turn");
    expect(seen?.nodeMaxToolSteps).toBe(2);
    expect(seen?.modelSettingsOverride).toEqual({ temperature: 0.1 });
    expect(seen?.activeTools).toEqual([tool.id]);
    expect(Array.isArray(seen?.resolvedTools)).toBe(true);
    expect((seen?.resolvedTools as Array<{ id: string }>).map((item) => item.id)).toEqual([tool.id]);
    expect(seen?.taskInstruction).toBe("Stay concise");

    const badOutputRuntime = {
      async *execute() {
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: "not-an-object" } };
      },
    };
    const invalid = await executeStepTrial({ store, studioStore, agentRuntime: badOutputRuntime }, { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }, principal);
    expect(invalid.status).toBe("failed");
    expect(invalid.errorCode).toBe("CONTRACT_VIOLATION");
    expect(invalid.contractViolation).toBeTruthy();

    await studioStore.saveAgent({ ...agent, enabled: false, ownerId: principal.userId, tenantId: principal.tenantId } as AgentRecord, principal);
    await expect(executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }, principal))
      .rejects.toMatchObject({ status: 409 });
  });

  test("fails closed when long-term memory access is missing and derives agent namespaces", async () => {
    const { studioStore, workflow, agent, nodes } = await seedStudio();
    await studioStore.saveAgent({
      ...agent,
      ownerId: principal.userId,
      tenantId: principal.tenantId,
      memory: { enabled: true, longTerm: { enabled: true } },
    } as AgentRecord, principal);
    const store = new InMemoryRunStore();
    const runtime = {
      async *execute() {
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: "ok" } };
      },
    };
    await expect(executeStepTrial(
      { store, studioStore, agentRuntime: runtime },
      { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true },
      principal,
    )).rejects.toMatchObject({ status: 401 });

    let captured: { readableNamespaces?: Array<{ scope: string; id: string }> } | undefined;
    const capturing = {
      async *execute(input: { memoryAccess?: { readableNamespaces?: Array<{ scope: string; id: string }> } }) {
        captured = input.memoryAccess;
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: "ok" } };
      },
    };
    const capturingExecutor = new RunExecutor(store, capturing, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, studioStore);
    const allowed = createRunsRouter(capturingExecutor, async () => null, studioStore, async () => principal).app;
    const live = await allowed.request("http://localhost/step-trial", json("POST", { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "hello" }, confirmLiveSideEffects: true }));
    expect(live.status).toBe(200);
    expect(captured?.readableNamespaces?.some((ns) => ns.scope === "agent" && ns.id === agent.id)).toBe(true);
  });

  test("recursively classifies nested subgraph child effects", async () => {
    const { studioStore, workflow, agent, tool, mcp, nodes } = await seedStudio();
    const childInput = createNode("input", { x: 0, y: 0 });
    const childWriter = createNode("agent", { x: 1, y: 0 }, { agentId: agent.id });
    const childMemory = createNode("memory", { x: 2, y: 0 }, { key: "nested", mode: "write" });
    const childTool = createNode("tool", { x: 3, y: 0 }, { toolId: tool.id });
    const childMcp = createNode("tool", { x: 4, y: 0 }, { toolId: mcp.id });
    const childApproval = createNode("approval", { x: 5, y: 0 });
    childApproval.config = { message: "Approve nested?", approvalType: "manual", timeoutSeconds: 30 };
    const childOutput = createNode("output", { x: 6, y: 0 });
    const nestedChild: WorkflowDefinition = {
      ...createEmptyDefinition("Nested child"),
      id: "wf-nested-child",
      nodes: [childInput, childWriter, childMemory, childTool, childMcp, childApproval, childOutput],
      edges: [
        createEdge({ source: childInput.id, target: childWriter.id }),
        createEdge({ source: childWriter.id, target: childMemory.id }),
        createEdge({ source: childMemory.id, target: childTool.id }),
        createEdge({ source: childTool.id, target: childMcp.id }),
        createEdge({ source: childMcp.id, target: childApproval.id }),
        createEdge({ source: childApproval.id, target: childOutput.id, kind: "conditional", branchKey: "approved" }),
      ],
    };
    await studioStore.saveWorkflow({ ...nestedChild, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    await studioStore.saveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((node) => node.id === nodes.subgraph.id ? { ...node, config: { ...node.config, workflowId: nestedChild.id } } : node),
      ownerId: principal.userId,
      tenantId: principal.tenantId,
    }, principal);
    const store = new InMemoryRunStore();
    const deps = { store, studioStore, agentRuntime: { async *execute() { /* unused */ } } };
    const gated = await executeStepTrial(deps, { workflowId: workflow.id, nodeId: nodes.subgraph.id, input: { topic: "nested" } }, principal);
    expect(gated.status).toBe("confirmation_required");
    expect(gated.requiredEffects).toEqual(expect.arrayContaining([
      "subgraph_execution",
      "model_quota",
      "memory_write",
      "external_tool",
      "mcp_tool",
      "approval_notification",
    ]));
  });

  test("extracts snake_case API token usage and tool call metadata, and loads child-only agents for subgraph trials", async () => {
    const { studioStore, workflow, nodes } = await seedStudio();
    const store = new InMemoryRunStore();
    const childOnlyAgent = {
      ...createAgentRecord({ name: "Child Specialist", backend: { type: "api", provider: "openai", model: "gpt-child" } }),
      id: "agent-child-only",
    };
    await studioStore.saveAgent({ ...childOnlyAgent, ownerId: principal.userId, tenantId: principal.tenantId }, principal);

    const childIn = createNode("input", { x: 0, y: 0 });
    const childStep = createNode("agent", { x: 1, y: 0 }, { agentId: childOnlyAgent.id });
    const childOut = createNode("output", { x: 2, y: 0 });
    const childWf: WorkflowDefinition = {
      ...createEmptyDefinition("Child With Agent"),
      id: "wf-child-with-agent",
      nodes: [childIn, childStep, childOut],
      edges: [
        createEdge({ source: childIn.id, target: childStep.id }),
        createEdge({ source: childStep.id, target: childOut.id }),
      ],
    };
    await studioStore.saveWorkflow({ ...childWf, ownerId: principal.userId, tenantId: principal.tenantId }, principal);
    await studioStore.saveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) => (n.id === nodes.subgraph.id ? { ...n, config: { workflowId: childWf.id } } : n)),
      ownerId: principal.userId,
      tenantId: principal.tenantId,
    }, principal);

    const runtime = {
      async *execute(input: { agent: AgentRecord }) {
        yield { type: "tool.started" as const, timestamp: nowIso(), payload: { toolCallId: "tc-1", toolId: "tool-echo", name: "Echo" } };
        yield { type: "tool.completed" as const, timestamp: nowIso(), payload: { toolCallId: "tc-1", toolId: "tool-echo", durationMs: 7 } };
        yield {
          type: "llm.completed" as const,
          timestamp: nowIso(),
          payload: { model: input.agent.backend.type === "api" ? input.agent.backend.model : "unknown", usage: { input_tokens: 42, output_tokens: 18, total_tokens: 60 }, durationMs: 15 },
        };
        yield { type: "agent.completed" as const, timestamp: nowIso(), payload: { content: `done-by-${input.agent.id}` } };
      },
    };
    const deps = { store, studioStore, agentRuntime: runtime };

    const agentTrial = await executeStepTrial(
      deps,
      { workflowId: workflow.id, nodeId: nodes.writer.id, input: { topic: "usage-check" }, confirmLiveSideEffects: true },
      principal,
    );
    expect(agentTrial.status).toBe("completed");
    expect(agentTrial.llmUsage).toEqual({
      model: "gpt-test",
      promptTokens: 42,
      completionTokens: 18,
      totalTokens: 60,
      durationMs: 15,
    });
    expect(agentTrial.toolCalls).toEqual([
      { toolId: "tool-echo", name: "Echo", status: "completed", durationMs: 7, error: undefined },
    ]);

    const subTrial = await executeStepTrial(
      deps,
      { workflowId: workflow.id, nodeId: nodes.subgraph.id, input: { topic: "child-agent" }, confirmLiveSideEffects: true },
      principal,
    );
    expect(subTrial.status).toBe("completed");
    expect(subTrial.output).toEqual({ content: "done-by-agent-child-only" });
  });
});
