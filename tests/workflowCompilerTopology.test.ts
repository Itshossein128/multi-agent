import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createLinearPipelineConfig,
  createNode,
  createToolRecord,
} from "@multi-agent/types";
import { Command } from "@langchain/langgraph";
import { compileWorkflow, evaluateParallelJoinResult, NodeOutcomeError } from "../apps/server/src/compiler/workflowCompiler";
import { extractStructuredResultEnvelope } from "../apps/server/src/runtime/execUtils";
import { AgentExecutionFailedError } from "../src/agents/runtime";
import { scaffoldEvaluatorOptimizer, scaffoldAutonomousSwarm } from "../apps/server/src/api/studio/topologyScaffolds";
import { validateWorkflow } from "../apps/server/src/compiler/validation";

function linkAgents(definition: ReturnType<typeof createEmptyDefinition>) {
  const agents = definition.nodes
    .filter((node) => node.type === "agent")
    .map((node, index) => {
      const agent = createAgentRecord({ name: `Agent ${index}` });
      (node.config as { agentId: string | null }).agentId = agent.id;
      return agent;
    });
  return agents;
}

describe("workflowCompiler topology (014)", () => {
  test.each(["approved", "rejected"])("parallel review forwards only the %s result", async decision => {
    const pos = { x: 0, y: 0 };
    const input = createNode("input", pos);
    const approval = createNode("approval", pos, {
      message: "Review", approvalType: "manual", requireFreshApproval: true, reviewInput: true, timeoutSeconds: 0,
    });
    const candidate = createNode("agent", pos);
    const join = createNode("parallel_join", pos, {
      reviewSelection: { approvalId: approval.id, candidateId: candidate.id },
    });
    const output = createNode("output", pos);
    const definition = {
      ...createEmptyDefinition(), nodes: [input, approval, candidate, join, output],
      edges: [[input, approval], [input, candidate], [approval, join], [candidate, join], [join, output]]
        .map(([source, target]) => createEdge({ source: source.id, target: target.id })),
    };
    const agents = linkAgents(definition);
    const agentRunner = jest.fn(async () => ({ page: "next" }));
    const { graph } = compileWorkflow(definition, agents, { runId: "review", agentRunner });
    await graph.invoke({ input: { page: "current" } } as never);
    expect(agentRunner).toHaveBeenCalledTimes(1);
    const resumed = await graph.invoke(new Command({ resume: { decision, response: "fix search" } }) as Parameters<typeof graph.invoke>[0]);
    expect(resumed.output).toEqual(decision === "approved" ? { page: "next" } : { status: "revise", feedback: "fix search" });
    expect(agentRunner).toHaveBeenCalledTimes(1);
    Object.assign(approval.config, { requireFreshApproval: false });
    expect(validateWorkflow(definition, agents)).toContainEqual(expect.objectContaining({ code: "PARALLEL_JOIN_POLICY_INVALID" }));
  });

  test("compilation applies the server's allowed tool categories", () => {
    const tool = createToolRecord({ category: "mcp" });
    const input = createNode("input", { x: 0, y: 0 });
    const step = createNode("tool", { x: 100, y: 0 });
    (step.config as { toolId: string }).toolId = tool.id;
    const output = createNode("output", { x: 200, y: 0 });
    const definition = {
      ...createEmptyDefinition("Managed integration"),
      nodes: [input, step, output],
      edges: [createEdge({ source: input.id, target: step.id }), createEdge({ source: step.id, target: output.id })],
    };
    expect(() => compileWorkflow(definition, [], { tools: [tool] })).toThrow(/not executable/);
    expect(() => compileWorkflow(definition, [], {
      tools: [tool],
      guardrails: { supportedToolCategories: ["mcp"], maxWorkflowSteps: 10, maxConcurrentBranches: 1,
        maxNodeRetryAttempts: 1, maxNodeRetryBackoffMs: 1000 },
    })).not.toThrow();
  });

  test("evaluator-optimizer scaffold validates without EO error codes", () => {
    const definition = scaffoldEvaluatorOptimizer(createEmptyDefinition("EO Compile"));
    const issues = validateWorkflow(definition, []);
    expect(issues.some((issue) => issue.code.startsWith("EVALUATOR_OPTIMIZER_") || issue.code === "INVALID_ARCHETYPE")).toBe(false);
  });

  test("evaluator-optimizer scaffold compiles when agents are linked", () => {
    const definition = scaffoldEvaluatorOptimizer(createEmptyDefinition("EO Compile"));
    const agents = linkAgents(definition);
    expect(() => compileWorkflow(definition, agents)).not.toThrow();
  });

  test("autonomous-swarm scaffold validates without SWARM_BOUNDS_REQUIRED", () => {
    const definition = scaffoldAutonomousSwarm(createEmptyDefinition("Swarm Compile"));
    expect(validateWorkflow(definition, []).some((issue) => issue.code === "SWARM_BOUNDS_REQUIRED")).toBe(false);
  });

  test("parallel join all_success graph validates and compiles under budget", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const split = createNode("parallel_split", { x: 80, y: 0 });
    const a = createNode("agent", { x: 200, y: -40 });
    const b = createNode("agent", { x: 200, y: 40 });
    const join = createNode("parallel_join", { x: 360, y: 0 });
    const output = createNode("output", { x: 480, y: 0 });
    const definition = {
      ...createEmptyDefinition("Scatter"),
      archetype: "linear-pipeline" as const,
      archetypeConfig: createLinearPipelineConfig(),
      nodes: [input, split, a, b, join, output],
      edges: [
        createEdge({ source: input.id, target: split.id }),
        createEdge({ source: split.id, target: a.id }),
        createEdge({ source: split.id, target: b.id }),
        createEdge({ source: a.id, target: join.id }),
        createEdge({ source: b.id, target: join.id }),
        createEdge({ source: join.id, target: output.id }),
      ],
    };
    const agents = linkAgents(definition);
    expect(validateWorkflow(definition, agents).some((issue) => issue.code === "PARALLEL_BRANCH_LIMIT_EXCEEDED")).toBe(false);
    expect(() => compileWorkflow(definition, agents)).not.toThrow();
  });

  test("subgraph node type is accepted by compiler when agents unused", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const sub = createNode("subgraph", { x: 120, y: 0 });
    (sub.config as { workflowId: string }).workflowId = "child-wf";
    const output = createNode("output", { x: 240, y: 0 });
    const definition = {
      ...createEmptyDefinition("Parent"),
      archetype: "linear-pipeline" as const,
      archetypeConfig: createLinearPipelineConfig(),
      nodes: [input, sub, output],
      edges: [
        createEdge({ source: input.id, target: sub.id }),
        createEdge({ source: sub.id, target: output.id }),
      ],
    };
    expect(() => compileWorkflow(definition, [])).not.toThrow();
  });

  test("subgraph without runner fails closed on invoke", async () => {
    const input = createNode("input", { x: 0, y: 0 });
    const sub = createNode("subgraph", { x: 120, y: 0 });
    (sub.config as { workflowId: string }).workflowId = "child-wf";
    const output = createNode("output", { x: 240, y: 0 });
    const definition = {
      ...createEmptyDefinition("ParentFail"),
      archetype: "linear-pipeline" as const,
      archetypeConfig: createLinearPipelineConfig(),
      nodes: [input, sub, output],
      edges: [
        createEdge({ source: input.id, target: sub.id }),
        createEdge({ source: sub.id, target: output.id }),
      ],
    };
    const { graph } = compileWorkflow(definition, []);
    await expect(
      (graph as { invoke: (state: Record<string, unknown>) => Promise<unknown> }).invoke({
        input: { hello: "world" },
        output: {},
        memory: {},
        workingMemory: {},
        lastValue: { hello: "world" },
      }),
    ).rejects.toThrow(/subgraph|nested workflow resolver/i);
  });

  test("parallel join all_success completes when every required branch finishes", async () => {
    const input = createNode("input", { x: 0, y: 0 });
    const split = createNode("parallel_split", { x: 80, y: 0 });
    const a = createNode("agent", { x: 200, y: -40 });
    const b = createNode("agent", { x: 200, y: 40 });
    const join = createNode("parallel_join", { x: 360, y: 0 });
    (join.config as { joinPolicy: string }).joinPolicy = "all_success";
    const output = createNode("output", { x: 480, y: 0 });
    const definition = {
      ...createEmptyDefinition("JoinOk"),
      archetype: "linear-pipeline" as const,
      archetypeConfig: createLinearPipelineConfig(),
      nodes: [input, split, a, b, join, output],
      edges: [
        createEdge({ source: input.id, target: split.id }),
        createEdge({ source: split.id, target: a.id }),
        createEdge({ source: split.id, target: b.id }),
        createEdge({ source: a.id, target: join.id }),
        createEdge({ source: b.id, target: join.id }),
        createEdge({ source: join.id, target: output.id }),
      ],
    };
    const agents = linkAgents(definition);
    const { graph } = compileWorkflow(definition, agents, {
      agentRunner: async () => ({ status: "success", value: { ok: true } }),
    });
    const state = await (graph as { invoke: (s: Record<string, unknown>) => Promise<Record<string, unknown>> }).invoke({
      input: { brief: "review" },
      output: {},
      memory: {},
      workingMemory: {},
      lastValue: { brief: "review" },
    });
    expect(state.lastValue).toMatchObject({ partial: false });
  });

  test("parallel join all_success fails closed when a required branch is missing", () => {
    const join = createNode("parallel_join", { x: 0, y: 0 });
    Object.assign(join.config, { joinPolicy: "all_success", requiredBranchKeys: ["a", "b"], branchTimeoutMs: 10 });
    expect(() => evaluateParallelJoinResult(join, ["a", "b"], { a: { ok: true } })).toThrow(NodeOutcomeError);
    try {
      evaluateParallelJoinResult(join, ["a", "b"], { a: { ok: true } });
    } catch (error) {
      expect(error).toBeInstanceOf(NodeOutcomeError);
      const envelope = (error as NodeOutcomeError).envelope;
      expect(envelope.error?.code).toBe("PARALLEL_JOIN_FAILED");
      expect((envelope.value as { timedOut?: string[] }).timedOut).toContain("b");
    }
  });

  test("parallel join partial_allowed delivers failed/timedOut carrier", () => {
    const join = createNode("parallel_join", { x: 0, y: 0 });
    Object.assign(join.config, { joinPolicy: "partial_allowed", requiredBranchKeys: ["a", "b"], branchTimeoutMs: 5 });
    const carrier = evaluateParallelJoinResult(join, ["a", "b"], { a: { ok: true } });
    expect(carrier.partial).toBe(true);
    expect(carrier.timedOut).toContain("b");
    expect(carrier.failed?.b?.code).toBe("PARALLEL_BRANCH_TIMEOUT");
  });

  describe("Grok trailing-brace envelope repair", () => {
    const validInner = '{"contractVersion":1,"status":"success","value":{"status":"implement","page":"catalog"}';
    const fencedWithProse = `Preparing next page.\n\n\`\`\`json\n${validInner}\n\`\`\`\n`;

    test("repairs a single missing envelope brace only when repairGrokWrapper is enabled", () => {
      expect(extractStructuredResultEnvelope(validInner, false)).toBe(validInner);
      expect(extractStructuredResultEnvelope(validInner, true)).toEqual({
        contractVersion: 1,
        status: "success",
        value: { status: "implement", page: "catalog" },
      });
      expect(extractStructuredResultEnvelope(fencedWithProse, true)).toEqual({
        contractVersion: 1,
        status: "success",
        value: { status: "implement", page: "catalog" },
      });

      const unfencedWithProse = `در حال بررسی ساختار...\n\n{"contractVersion":1,"status":"success","value":{"status":"implement","page":"assignments"}}`;
      expect(extractStructuredResultEnvelope(unfencedWithProse, false)).toEqual({
        contractVersion: 1,
        status: "success",
        value: { status: "implement", page: "assignments" },
      });

      const unfencedAfterCodeSnippet = `Updated snippet:\n\`\`\`ts\nexport const x = 1;\n\`\`\`\n\n{"contractVersion":1,"status":"success","value":{"status":"implement","page":"assignments"}}`;
      expect(extractStructuredResultEnvelope(unfencedAfterCodeSnippet, false)).toEqual({
        contractVersion: 1,
        status: "success",
        value: { status: "implement", page: "assignments" },
      });

      const unfencedMissingBrace = `در حال بررسی...\n\n${validInner}`;
      expect(extractStructuredResultEnvelope(unfencedMissingBrace, false)).toBe(unfencedMissingBrace);
      expect(extractStructuredResultEnvelope(unfencedMissingBrace, true)).toEqual({
        contractVersion: 1,
        status: "success",
        value: { status: "implement", page: "catalog" },
      });

      const inlineJsonInProse = `Summary mentions {"contractVersion":1,"status":"success","value":{"page":"assignments"}}`;
      expect(extractStructuredResultEnvelope(inlineJsonInProse, true)).toBe(inlineJsonInProse);
    });

    test("refuses to repair non-success envelopes, extra keys, or multiple code fences", () => {
      const needsHuman = '{"contractVersion":1,"status":"needs_human","value":{"question":"ok"}';
      expect(extractStructuredResultEnvelope(needsHuman, true)).toBe(needsHuman);

      const extraKey = '{"contractVersion":1,"status":"success","branch":"next","value":{"page":"catalog"}';
      expect(extractStructuredResultEnvelope(extraKey, true)).toBe(extraKey);

      const twoFences = `\`\`\`json\n{"a":1}\n\`\`\`\n\`\`\`json\n${validInner}\n\`\`\``;
      expect(extractStructuredResultEnvelope(twoFences, true)).toBe(twoFences);
    });

    test("Grok CLI agent node with outputSchema repairs missing final brace and still enforces schema", async () => {
      const pos = { x: 0, y: 0 };
      const input = createNode("input", pos);
      const checker = createNode("agent", pos);
      checker.contract = {
        version: 1,
        outputSchema: {
          type: "object",
          required: ["status", "page"],
          properties: { status: { enum: ["implement"] }, page: { type: "string", minLength: 1 } },
        },
      };
      const output = createNode("output", pos);
      const definition = {
        ...createEmptyDefinition("GrokRepair"),
        nodes: [input, checker, output],
        edges: [
          createEdge({ source: input.id, target: checker.id }),
          createEdge({ source: checker.id, target: output.id }),
        ],
      };
      const agent = createAgentRecord({
        name: "Grok Checker",
        backend: { type: "cli", provider: "grok", model: "composer-2.5" },
      });
      (checker.config as { agentId: string }).agentId = agent.id;

      const { graph } = compileWorkflow(definition, [agent], {
        runId: "grok-repair-ok",
        agentRunner: async () => fencedWithProse,
      });
      const res = await graph.invoke({ input: {} } as never);
      expect(res.output).toEqual({ status: "implement", page: "catalog" });

      const badSchemaPayload = '```json\n{"contractVersion":1,"status":"success","value":{"status":"wrong","page":""}\n```';
      const { graph: badGraph } = compileWorkflow(definition, [agent], {
        runId: "grok-repair-bad-schema",
        agentRunner: async () => badSchemaPayload,
      });
      await expect(badGraph.invoke({ input: {} } as never)).rejects.toMatchObject({ code: "AGENT_OUTPUT_INVALID" });
    });
  });

  describe("parallel review speculative read failure handling", () => {
    function buildReviewWorkflow(filesystem: "read" | "read-write" = "read", withTool = false) {
      const pos = { x: 0, y: 0 };
      const input = createNode("input", pos);
      const writer = createNode("agent", pos);
      const approval = createNode("approval", pos, {
        message: "Review", approvalType: "manual", requireFreshApproval: true, reviewInput: true, timeoutSeconds: 0,
      });
      const candidate = createNode("agent", pos);
      candidate.contract = {
        version: 1,
        outputSchema: {
          type: "object",
          required: ["page"],
          properties: { page: { type: "string", minLength: 1 } },
        },
      };
      const join = createNode("parallel_join", pos, {
        reviewSelection: { approvalId: approval.id, candidateId: candidate.id },
      });
      const output = createNode("output", pos);
      const definition = {
        ...createEmptyDefinition("SpeculativeReview"),
        nodes: [input, writer, approval, candidate, join, output],
        edges: [
          [input, writer],
          [writer, approval],
          [writer, candidate],
          [approval, join],
          [candidate, join],
          [join, output],
        ].map(([source, target]) => createEdge({ source: source.id, target: target.id })),
      };
      const writerAgent = createAgentRecord({
        name: "Implementer",
        executionPolicy: { filesystem: "read-write", shell: "full", network: true },
      });
      const candidateAgent = createAgentRecord({
        name: "Checker",
        executionPolicy: { filesystem, shell: "full", network: true },
        tools: withTool ? ["tool-1"] : [],
      });
      (writer.config as { agentId: string }).agentId = writerAgent.id;
      (candidate.config as { agentId: string }).agentId = candidateAgent.id;
      return { definition, agents: [writerAgent, candidateAgent], writer, candidate };
    }

    test("reject prioritizes human feedback even when parallel read-only candidate fails unrecoverably", async () => {
      const { definition, agents, writer, candidate } = buildReviewWorkflow("read");
      const calls: string[] = [];
      const { graph } = compileWorkflow(definition, agents, {
        runId: "review-reject-on-failed-candidate",
        agentRunner: async (_agent, _state, meta) => {
          calls.push(meta.nodeId);
          if (meta.nodeId === writer.id) return { page: "assignments", summary: "done" };
          return "completely unparseable non-json garbage";
        },
      });
      await graph.invoke({ input: {} } as never);
      expect(calls).toEqual([writer.id, candidate.id]);

      const resumed = await graph.invoke(
        new Command({ resume: { decision: "rejected", response: "align shared/components with fleet_web" } }) as Parameters<typeof graph.invoke>[0],
      );
      expect(resumed.output).toEqual({ status: "revise", feedback: "align shared/components with fleet_web" });
      expect(calls).toEqual([writer.id, candidate.id]);
    });

    test("approve retries a failed read-only candidate once without replaying writer or approval", async () => {
      const { definition, agents, writer, candidate } = buildReviewWorkflow("read");
      let candidateCalls = 0;
      let writerCalls = 0;
      const { graph } = compileWorkflow(definition, agents, {
        runId: "review-approve-retries-candidate",
        agentRunner: async (_agent, state, meta) => {
          if (meta.nodeId === writer.id) {
            writerCalls += 1;
            return { page: "assignments", summary: "done" };
          }
          candidateCalls += 1;
          expect(state.lastValue).toEqual({ page: "assignments", summary: "done" });
          if (candidateCalls === 1) throw new AgentExecutionFailedError("transient grok error");
          return { page: "catalog" };
        },
      });
      await graph.invoke({ input: {} } as never);
      expect(writerCalls).toBe(1);
      expect(candidateCalls).toBe(1);

      const resumed = await graph.invoke(
        new Command({ resume: { decision: "approved" } }) as Parameters<typeof graph.invoke>[0],
      );
      expect(resumed.output).toEqual({ page: "catalog" });
      expect(writerCalls).toBe(1);
      expect(candidateCalls).toBe(2);
      expect(resumed.reviewRetry).toBeNull();
    });

    test("approve fails terminally if the retried read-only candidate fails a second time", async () => {
      const { definition, agents, writer } = buildReviewWorkflow("read");
      const { graph } = compileWorkflow(definition, agents, {
        runId: "review-approve-retry-still-fails",
        agentRunner: async (_agent, _state, meta) => {
          if (meta.nodeId === writer.id) return { page: "assignments" };
          return "still broken output";
        },
      });
      await graph.invoke({ input: {} } as never);
      await expect(
        graph.invoke(new Command({ resume: { decision: "approved" } }) as Parameters<typeof graph.invoke>[0]),
      ).rejects.toMatchObject({ code: "AGENT_OUTPUT_INVALID" });
    });

    test("candidate with write access is never deferred as a speculative read", async () => {
      const { definition, agents, writer } = buildReviewWorkflow("read-write");
      const { graph } = compileWorkflow(definition, agents, {
        runId: "review-non-readonly-fails-immediately",
        agentRunner: async (_agent, _state, meta) => {
          if (meta.nodeId === writer.id) return { page: "assignments" };
          return "broken output";
        },
      });
      await expect(graph.invoke({ input: {} } as never)).rejects.toMatchObject({ code: "AGENT_OUTPUT_INVALID" });
    });
  });
});
