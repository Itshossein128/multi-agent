import {
  buildAgentContextPreview,
  createEdge,
  createEmptyDefinition,
  createNode,
  estimateTokensUtf8,
  NODE_CONTRACT_VERSION,
  resolveModelContextWindow,
  type AgentNodeConfig,
  type AgentRecord,
  type MemoryNodeConfig,
  type ToolRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { Utf8ByteEstimator } from "../src/agents/runtime/contextAssembler";

const NOW = "2026-12-21T00:00:00.000Z";

function makeTools(): ToolRecord[] {
  return [
    {
      id: "tool-search",
      name: "Search Docs",
      description: "Search internal documentation.",
      category: "function",
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
      outputSchema: { type: "object", properties: { hits: { type: "array" } } },
      configuration: {},
      impact: "read-only",
      enabled: true,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
    {
      id: "tool-mcp-gh",
      name: "GitHub Issues",
      description: "Read GitHub issues via MCP.",
      category: "mcp",
      inputSchema: { type: "object", properties: {} },
      outputSchema: { type: "object", properties: {} },
      configuration: { server: "github", tool: "list_issues" },
      impact: "read-only",
      enabled: true,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
    {
      id: "tool-disabled",
      name: "Disabled Tool",
      description: "Should be marked disabled.",
      category: "function",
      inputSchema: { type: "object", properties: {} },
      outputSchema: { type: "object", properties: {} },
      configuration: {},
      impact: "read-only",
      enabled: false,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
    {
      id: "tool-foreign",
      name: "Other Org Tool",
      description: "Must never leak across tenants.",
      category: "function",
      inputSchema: { type: "object", properties: {} },
      outputSchema: { type: "object", properties: {} },
      configuration: {},
      impact: "read-only",
      enabled: true,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-other",
    },
  ];
}

function makeAgents(): AgentRecord[] {
  return [
    {
      id: "ag-writer",
      name: "Spec Writer",
      description: "Writes specs",
      backend: { type: "api", provider: "openai", model: "gpt-4o" },
      systemPrompt: "You are a careful technical writer.",
      tools: ["tool-search", "tool-mcp-gh", "tool-disabled"],
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-1",
    },
    {
      id: "ag-foreign",
      name: "Foreign Secret Agent",
      description: "Must never be exposed",
      backend: {
        type: "webhook",
        provider: "webhook",
        url: "https://evil.test/hook",
        credentialAlias: "vault/secret-key",
        headers: { Authorization: "Bearer sk-secret-token-1234567890" },
      },
      systemPrompt: "TOP SECRET FOREIGN PROMPT sk-ant-secret-999999999999999",
      tools: ["tool-foreign"],
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
      tenantId: "org-other",
    },
  ];
}

describe("buildAgentContextPreview & token estimation", () => {
  test("estimateTokensUtf8 matches runtime Utf8ByteEstimator byte-for-byte including multi-byte UTF-8", () => {
    const runtimeEstimator = new Utf8ByteEstimator();
    const samples = [
      "",
      "Hello world!",
      "بررسی سناریوهای چندعاملی 🚀",
      { objective: "audit", count: 42, nested: ["α", "β", "γ"] },
      null,
      undefined,
    ];
    for (const sample of samples) {
      expect(estimateTokensUtf8(sample)).toBe(runtimeEstimator.estimate(sample));
    }
  });

  test("resolves known model context windows and falls back explicitly to 128k default", () => {
    expect(resolveModelContextWindow({ type: "api", provider: "openai", model: "gpt-4o" })).toEqual({
      contextWindowTokens: 128_000,
      source: "known_model",
    });
    expect(resolveModelContextWindow({ type: "api", provider: "anthropic", model: "claude-3-7-sonnet" })).toEqual({
      contextWindowTokens: 200_000,
      source: "known_model",
    });
    expect(resolveModelContextWindow({ type: "local", provider: "ollama", model: "custom-local" })).toEqual({
      contextWindowTokens: 128_000,
      source: "default_fallback",
    });
  });

  test("assembles 8 priority-ordered sections, resolved tools/MCPs, upstream labels, memory, and delta vs full resume views", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const planner = createNode("agent", { x: 0, y: 150 }, { agentId: "ag-writer" });
    const memRead = createNode("memory", { x: 200, y: 150 });
    const writer = createNode("agent", { x: 0, y: 300 }, { agentId: "ag-writer" });
    const peer = createNode("agent", { x: 200, y: 300 }, { agentId: "ag-writer" });
    const output = createNode("output", { x: 0, y: 450 });

    planner.contract = {
      version: NODE_CONTRACT_VERSION,
      outputSchema: {
        type: "object",
        properties: { outline: { type: "string" } },
        required: ["outline"],
      },
    };
    memRead.config = { memoryType: "long_term", mode: "read", key: "style-guide" } satisfies MemoryNodeConfig;

    (writer.config as AgentNodeConfig).taskInstruction = "Draft the architecture section using the outline.";
    (writer.config as AgentNodeConfig).activeTools = ["tool-mcp-gh"];
    (writer.config as AgentNodeConfig).nodeResultIds = [planner.id, "missing-node"];
    (writer.config as AgentNodeConfig).inputMode = "last_value";
    (writer.config as AgentNodeConfig).sessionMode = "shared";
    (writer.config as AgentNodeConfig).sessionKey = "doc-session";
    (writer.config as AgentNodeConfig).resumePromptMode = "delta";
    writer.contract = {
      version: NODE_CONTRACT_VERSION,
      outputSchema: { type: "object", properties: { markdown: { type: "string" } }, required: ["markdown"] },
      maxPayloadBytes: 65536,
      captureEvidence: true,
    };

    (peer.config as AgentNodeConfig).sessionMode = "shared";
    (peer.config as AgentNodeConfig).sessionKey = "doc-session";

    const def: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: [input, planner, memRead, writer, peer, output],
      edges: [
        createEdge({ source: input.id, target: planner.id }),
        createEdge({ source: planner.id, target: writer.id }),
        createEdge({ source: memRead.id, target: writer.id }),
        createEdge({ source: writer.id, target: output.id }),
      ],
    };

    const agents = makeAgents();
    const tools = makeTools();
    const firstVisit = buildAgentContextPreview({
      definition: def,
      nodeId: writer.id,
      agents,
      tools,
      tenantId: "org-1",
      visitMode: "first_visit",
      getNodeLabel: (n) => (n.id === planner.id ? "Planner Step" : n.id === peer.id ? "Peer Reviewer" : n.type),
    });

    expect(firstVisit.sections.map((s) => s.id)).toEqual([
      "base_system_prompt",
      "workspace_instructions",
      "available_skills",
      "step_instructions",
      "incoming_input",
      "upstream_results",
      "memory_inputs",
      "active_tools",
      "session_continuation",
      "output_contract",
    ]);
    for (let i = 1; i < firstVisit.sections.length; i++) {
      expect(firstVisit.sections[i - 1]!.priority).toBeGreaterThan(firstVisit.sections[i]!.priority);
    }

    expect(firstVisit.supportsResumeView).toBe(true);
    expect(firstVisit.sections[0]!.status).toBe("included");
    expect(firstVisit.sections[0]!.estimatedTokens).toBeGreaterThan(0);
    expect(firstVisit.sections[5]!.content).toContain("Planner Step");
    expect(firstVisit.sections[5]!.content).toContain("Missing node");
    expect(firstVisit.sections[6]!.content).toContain("long_term:style-guide");
    expect(firstVisit.sections[8]!.content).toContain("Peer Reviewer");
    expect(firstVisit.sections[9]!.content).toContain("65536");
    expect(firstVisit.sections[9]!.content).toContain("Evidence capture: enabled");

    expect(firstVisit.tools).toEqual([
      expect.objectContaining({ id: "tool-search", status: "restricted" }),
      expect.objectContaining({ id: "tool-mcp-gh", mcpServerAlias: "github", status: "active" }),
      expect.objectContaining({ id: "tool-disabled", status: "disabled" }),
    ]);

    expect(firstVisit.budget.estimateDisclaimer).toContain("Conservative UTF-8 estimate");
    expect(firstVisit.copyableText).not.toMatch(/\$|\bUSD\b|cost/i);

    // Resume in delta mode omits base_system_prompt (0 resent tokens)
    const resumeDelta = buildAgentContextPreview({
      definition: def,
      nodeId: writer.id,
      agents,
      tools,
      tenantId: "org-1",
      visitMode: "resume",
    });
    expect(resumeDelta.sections[0]!.status).toBe("omitted_on_resume");
    expect(resumeDelta.sections[0]!.estimatedTokens).toBe(0);
    expect(resumeDelta.sections[3]!.status).toBe("included");
    expect(resumeDelta.budget.estimatedInputTokens).toBeLessThan(firstVisit.budget.estimatedInputTokens);

    // Resume in full mode retains base_system_prompt
    (writer.config as AgentNodeConfig).resumePromptMode = "full";
    const resumeFull = buildAgentContextPreview({
      definition: def,
      nodeId: writer.id,
      agents,
      tools,
      tenantId: "org-1",
      visitMode: "resume",
    });
    expect(resumeFull.sections[0]!.status).toBe("included");
    expect(resumeFull.sections[0]!.estimatedTokens).toBeGreaterThan(0);
  });

  test("enforces tenant isolation, scrubs credential-like strings, and marks budget trim risks", () => {
    const node = createNode("agent", { x: 0, y: 0 }, { agentId: "ag-foreign" });
    (node.config as AgentNodeConfig).taskInstruction = "Use token sk-live-secret-1234567890abcdef and Bearer secret_jwt_token_value";
    const def: WorkflowDefinition = { ...createEmptyDefinition(), nodes: [node], edges: [] };

    const preview = buildAgentContextPreview({
      definition: def,
      nodeId: node.id,
      agents: makeAgents(),
      tools: makeTools(),
      tenantId: "org-1",
    });

    expect(preview.linkedAgent).toBeNull();
    expect(preview.warnings.length).toBeGreaterThan(0);
    expect(preview.copyableText).not.toContain("TOP SECRET FOREIGN PROMPT");
    expect(preview.copyableText).not.toContain("sk-live-secret-1234567890abcdef");
    expect(preview.copyableText).not.toContain("secret_jwt_token_value");
    expect(preview.copyableText).not.toContain("vault/secret-key");

    // Webhook backend URL credentials and query API keys are redacted in linkedAgent.backendLabel & copyableText
    const webhookAgent: AgentRecord = {
      ...makeAgents()[0]!,
      id: "ag-webhook",
      backend: {
        type: "webhook",
        provider: "webhook",
        url: "https://svcuser:supersecretpass@hooks.example.test/run?api_key=sk-live-9876543210abcdef",
      },
    };
    const webhookNode = createNode("agent", { x: 0, y: 0 }, { agentId: webhookAgent.id });
    const webhookPreview = buildAgentContextPreview({
      definition: { ...createEmptyDefinition(), nodes: [webhookNode], edges: [] },
      nodeId: webhookNode.id,
      agents: [webhookAgent],
      tools: [],
      tenantId: "org-1",
    });
    expect(webhookPreview.linkedAgent?.backendLabel).not.toContain("supersecretpass");
    expect(webhookPreview.linkedAgent?.backendLabel).not.toContain("sk-live-9876543210abcdef");
    expect(webhookPreview.linkedAgent?.backendLabel).toContain("[REDACTED_CREDENTIALS]");
    expect(webhookPreview.copyableText).not.toContain("supersecretpass");
    expect(webhookPreview.copyableText).not.toContain("sk-live-9876543210abcdef");

    // Over-budget trim risk detection
    const hugePrompt = "x".repeat(600_000);
    const localAgent: AgentRecord = {
      ...makeAgents()[0]!,
      systemPrompt: hugePrompt,
    };
    const bigNode = createNode("agent", { x: 0, y: 0 }, { agentId: localAgent.id });
    (bigNode.config as AgentNodeConfig).taskInstruction = "Short instruction.";
    const bigPreview = buildAgentContextPreview({
      definition: { ...createEmptyDefinition(), nodes: [bigNode], edges: [] },
      nodeId: bigNode.id,
      agents: [localAgent],
      tools: [],
      tenantId: "org-1",
    });
    expect(bigPreview.budget.overBudget).toBe(true);
    expect(bigPreview.sections.some((s) => s.atRiskOfTrimming)).toBe(true);
  });
});
