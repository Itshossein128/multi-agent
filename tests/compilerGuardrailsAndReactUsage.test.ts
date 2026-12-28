import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  createToolRecord,
  type ToolRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { ApiAgentExecutor } from "../src/agents/runtime/apiAgentExecutor";
import type { AgentExecutionEvent, AgentExecutionInput } from "../src/agents/runtime/types";
import { compileWorkflow } from "../apps/server/src/compiler/workflowCompiler";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { runtimeGuardrailsFromEnvironment } from "../apps/server/src/runtime/guardrails";
import { RunBudgetController } from "../apps/server/src/budgets/runBudgetController";
import { InMemoryBudgetStore } from "../apps/server/src/budgets/budgetStore";
import {
  scaffoldAutonomousSwarm,
  scaffoldEvaluatorOptimizer,
  scaffoldHierarchicalSupervisor,
} from "../apps/server/src/api/studio/topologyScaffolds";

async function collectEvents(
  executor: ApiAgentExecutor,
  input: AgentExecutionInput,
): Promise<AgentExecutionEvent[]> {
  const events: AgentExecutionEvent[] = [];
  for await (const event of executor.execute(input)) {
    events.push(event);
  }
  return events;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("ApiAgentExecutor multi-round ReAct token accumulation", () => {
  test("accumulates input_tokens, output_tokens, and total_tokens across all ReAct rounds on llm.completed", async () => {
    const tool = createToolRecord({ name: "lookup", description: "Lookup" });
    tool.id = "tool_lookup";
    tool.impact = "read-only";
    tool.executionPolicy = { requiresApproval: false, idempotency: "optional", retryable: true };

    const responses = [
      {
        content: "",
        tool_calls: [{ id: "tc1", name: "lookup", args: { q: "step-1" } }],
        usage_metadata: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
        response_metadata: { finish_reason: "tool_calls" },
      },
      {
        content: "",
        tool_calls: [{ id: "tc2", name: "lookup", args: { q: "step-2" } }],
        usage_metadata: { prompt_tokens: 240, completion_tokens: 45, total_tokens: 285 },
        response_metadata: { finish_reason: "tool_calls" },
      },
      {
        content: "Final synthesized answer",
        usage_metadata: { input_tokens: 360, output_tokens: 85, total_tokens: 445 },
        response_metadata: { finish_reason: "stop" },
      },
    ];

    const model: { bindTools: jest.Mock; invoke: jest.Mock } = {
      bindTools: jest.fn(),
      invoke: jest.fn(async () => responses.shift()!),
    };
    model.bindTools.mockImplementation(() => model);

    const agent = createAgentRecord({ name: "Multi-Round ReAct", provider: "openai", model: "gpt-4o" });
    agent.id = "agent_react_usage";
    agent.tools = [tool.id];
    agent.executionMode = "react";

    const executor = new ApiAgentExecutor(() => ({ getModel: () => model }));
    const events = await collectEvents(executor, {
      agent,
      input: { prompt: "run two lookups" },
      runId: "run_usage_1",
      nodeId: "node_agent",
      resolvedTools: [tool],
      toolRuntime: { execute: jest.fn(async () => ({ ok: true })) },
    });

    const completed = events.find((event) => event.type === "llm.completed");
    expect(completed).toBeDefined();
    expect(completed?.payload).not.toHaveProperty("usageIncomplete", true);
    expect(completed?.payload).toMatchObject({
      provider: "openai",
      model: "gpt-4o",
      finishReason: "stop",
      toolRounds: 2,
      usage: {
        input_tokens: 720,
        output_tokens: 160,
        total_tokens: 880,
        prompt_tokens: 720,
        completion_tokens: 160,
      },
    });
  });

  test("preserves known tokens but charges the reservation when a ReAct round omitted usage", async () => {
    const prevPricing = process.env.MODEL_PRICING_USD_PER_MILLION_JSON;
    process.env.MODEL_PRICING_USD_PER_MILLION_JSON = JSON.stringify({
      "openai:gpt-4o": { input: 2.5, output: 10 },
    });
    try {
      const tool = createToolRecord({ name: "search", description: "Search" });
      tool.id = "tool_search";
      tool.impact = "read-only";
      tool.executionPolicy = { requiresApproval: false, idempotency: "optional", retryable: true };

      const responses = [
        {
          content: "",
          tool_calls: [{ id: "tc1", name: "search", args: { q: "a" } }],
          usage_metadata: { prompt_tokens: 1000, completion_tokens: 200 },
          response_metadata: { finish_reason: "tool_calls" },
        },
        {
          content: "",
          tool_calls: [{ id: "tc2", name: "search", args: { q: "b" } }],
          usage_metadata: undefined,
          response_metadata: { finish_reason: "tool_calls" },
        },
        {
          content: "Done",
          usage_metadata: { prompt_tokens: 2000, completion_tokens: 300 },
          response_metadata: { finish_reason: "stop" },
        },
      ];

      const model: { bindTools: jest.Mock; invoke: jest.Mock } = {
        bindTools: jest.fn(),
        invoke: jest.fn(async () => responses.shift()!),
      };
      model.bindTools.mockImplementation(() => model);

      const agent = createAgentRecord({ name: "OpenAI-style ReAct", provider: "openai", model: "gpt-4o" });
      agent.id = "agent_prompt_usage";
      agent.tools = [tool.id];
      agent.executionMode = "react";

      const executor = new ApiAgentExecutor(() => ({ getModel: () => model }));
      const events = await collectEvents(executor, {
        agent,
        input: { prompt: "search twice" },
        runId: "run_usage_2",
        nodeId: "node_agent",
        resolvedTools: [tool],
        toolRuntime: { execute: jest.fn(async () => ({ items: [] })) },
      });

      const completed = events.find((event) => event.type === "llm.completed")!;
      expect(completed.payload).toMatchObject({
        toolRounds: 2,
        usageIncomplete: true,
        usage: {
          input_tokens: 3000,
          output_tokens: 500,
          total_tokens: 3500,
          prompt_tokens: 3000,
          completion_tokens: 500,
        },
      });

      const budgetController = new RunBudgetController(new InMemoryBudgetStore());
      budgetController.record("run_usage_2", completed);
      const settled = await budgetController.settle("run_usage_2");
      expect(settled.input).toBe(3000);
      expect(settled.output).toBe(500);
      expect(settled.estimated).toBe(true);
      // (3000 * 2.5 + 500 * 10) / 1_000_000 = 0.0125
      expect(settled.cost).toBeCloseTo(0.0125, 8);

      const store = new InMemoryBudgetStore();
      const guarded = new RunBudgetController(store);
      const reserved = guarded.reservationUsd;
      await store.setBudget({ tenantId: "t", scope: "company", scopeId: "t", limitUsd: reserved, thresholdPercent: 80 });
      expect(await guarded.admitInvocation("first", "t", agent.id, [])).toBe(true);
      guarded.record("first", completed);
      const expectedCost = Math.max(reserved, 0.0125);
      expect(await guarded.settle("first")).toMatchObject({ input: 3000, output: 500, estimated: true, cost: expectedCost });
      expect((await store.list("t"))[0]).toMatchObject({ spentUsd: expectedCost, reservedUsd: 0 });
    } finally {
      if (prevPricing === undefined) delete process.env.MODEL_PRICING_USD_PER_MILLION_JSON;
      else process.env.MODEL_PRICING_USD_PER_MILLION_JSON = prevPricing;
    }
  });
});

describe("compileWorkflow and RunExecutor honor runtime guardrails", () => {
  function buildToolWorkflow(tool: ToolRecord): WorkflowDefinition {
    const input = createNode("input", { x: 0, y: 0 });
    const toolNode = createNode("tool", { x: 0, y: 200 }, { toolId: tool.id });
    const output = createNode("output", { x: 0, y: 400 });
    return {
      ...createEmptyDefinition("Deterministic Tool Workflow"),
      nodes: [input, toolNode, output],
      edges: [
        createEdge({ source: input.id, target: toolNode.id }),
        createEdge({ source: toolNode.id, target: output.id }),
      ],
    };
  }

  test("compileWorkflow honors guardrails.supportedToolCategories for deterministic mcp tool nodes", () => {
    const mcpTool: ToolRecord = {
      ...createToolRecord({ name: "MCP Lookup", category: "mcp" }),
      id: "tool_mcp_1",
      impact: "read-only",
      configuration: { server: "docs-mcp", tool: "search_docs" },
    };
    const workflow = buildToolWorkflow(mcpTool);

    expect(() => compileWorkflow(workflow, [], { tools: [mcpTool] })).toThrow(
      /Tool category "mcp" is not executable by this server/,
    );

    expect(() =>
      compileWorkflow(workflow, [], {
        tools: [mcpTool],
        guardrails: {
          supportedToolCategories: ["function", "http", "mcp"],
        },
      }),
    ).not.toThrow();
  });

  test("compileWorkflow honors guardrails.allowToolSideEffects for mutating deterministic tool nodes", () => {
    const writeTool: ToolRecord = {
      ...createToolRecord({ name: "Webhook Mutator", category: "http" }),
      id: "tool_http_write",
      impact: "write",
      configuration: { url: "https://example.internal/mutate", method: "POST" },
    };
    const workflow = buildToolWorkflow(writeTool);

    expect(() => compileWorkflow(workflow, [], { tools: [writeTool] })).toThrow(
      /Tool impact "write" is disabled by server policy/,
    );

    expect(() =>
      compileWorkflow(workflow, [], {
        tools: [writeTool],
        guardrails: {
          allowToolSideEffects: true,
        },
      }),
    ).not.toThrow();
  });

  test("RunExecutor forwards supportedToolCategories and allowToolSideEffects into async compileWorkflow", async () => {
    const mcpWriteTool: ToolRecord = {
      ...createToolRecord({ name: "MCP Writer", category: "mcp" }),
      id: "tool_mcp_write",
      impact: "write",
      configuration: { server: "ops-mcp", tool: "create_ticket" },
    };
    const workflow = buildToolWorkflow(mcpWriteTool);
    const runStore = new InMemoryRunStore();
    const executeTool = jest.fn(async () => ({ ticketId: "T-42" }));
    const guardrails = {
      ...runtimeGuardrailsFromEnvironment({ NODE_ENV: "test" }),
      supportedToolCategories: ["function", "http", "mcp"] as ToolRecord["category"][],
      allowToolSideEffects: true,
    };

    const executor = new RunExecutor(
      runStore,
      undefined,
      undefined,
      undefined,
      guardrails,
      { execute: executeTool },
    );

    const runId = executor.start({
      workflow,
      agents: [],
      tools: [mcpWriteTool],
      input: { title: "Provision broker" },
    });

    await waitFor(() => {
      const status = runStore.get(runId)?.run.status;
      return status === "completed" || status === "failed";
    });

    const entry = runStore.get(runId);
    expect(entry?.run.status).toBe("completed");
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(entry?.run.output).toEqual({ ticketId: "T-42" });
  });
});

describe("topologyScaffolds non-overlapping top-to-bottom coordinates", () => {
  const scaffolds = [
    ["hierarchical-supervisor", scaffoldHierarchicalSupervisor],
    ["evaluator-optimizer", scaffoldEvaluatorOptimizer],
    ["autonomous-swarm", scaffoldAutonomousSwarm],
  ] as const;

  test.each(scaffolds)(
    "%s generates non-overlapping node positions (dx >= 260 or dy >= 180) in top-to-bottom order",
    (_label, buildScaffold) => {
      const def = buildScaffold(createEmptyDefinition("Scaffold Spacing Test"));
      expect(def.nodes.length).toBeGreaterThanOrEqual(4);

      for (let i = 0; i < def.nodes.length; i += 1) {
        for (let j = i + 1; j < def.nodes.length; j += 1) {
          const a = def.nodes[i];
          const b = def.nodes[j];
          const dx = Math.abs(a.position.x - b.position.x);
          const dy = Math.abs(a.position.y - b.position.y);
          expect(dx >= 260 || dy >= 180).toBe(true);
        }
      }

      const inputNode = def.nodes.find((n) => n.type === "input")!;
      const outputNode = def.nodes.find((n) => n.type === "output")!;
      expect(inputNode.position.y).toBeLessThan(outputNode.position.y);
    },
  );
});
