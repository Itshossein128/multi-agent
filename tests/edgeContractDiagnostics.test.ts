import {
  createEdge,
  createEmptyDefinition,
  createNode,
  evaluateWorkflowEdgeContracts,
  EDGE_CONTRACT_ISSUE_CODES,
  MAX_CONTRACT_DIAGNOSTICS,
  NODE_CONTRACT_VERSION,
  type ConditionNodeConfig,
  type NodeContract,
  type WorkflowDefinition,
} from "@multi-agent/types";
import {
  SAVE_BLOCKING_ISSUE_CODES,
  validateWorkflow as validateWorkflowServer,
} from "../apps/server/src/compiler/validation";
import { validateWorkflow as validateWorkflowWeb } from "../apps/web/src/lib/workflow/validation";

function contract(partial: Omit<NodeContract, "version">): NodeContract {
  return { version: NODE_CONTRACT_VERSION, ...partial };
}

function makeSimpleWorkflow(
  setup: (nodes: {
    input: ReturnType<typeof createNode>;
    agentA: ReturnType<typeof createNode>;
    agentB: ReturnType<typeof createNode>;
    output: ReturnType<typeof createNode>;
  }) => void,
): { def: WorkflowDefinition; edgeABId: string } {
  const input = createNode("input", { x: 0, y: 0 });
  const agentA = createNode("agent", { x: 0, y: 150 }, { agentId: "ag-1" });
  const agentB = createNode("agent", { x: 0, y: 300 }, { agentId: "ag-2" });
  const output = createNode("output", { x: 0, y: 450 });
  setup({ input, agentA, agentB, output });
  const edgeAB = createEdge({ source: agentA.id, target: agentB.id });
  const def: WorkflowDefinition = {
    ...createEmptyDefinition(),
    nodes: [input, agentA, agentB, output],
    edges: [
      createEdge({ source: input.id, target: agentA.id }),
      edgeAB,
      createEdge({ source: agentB.id, target: output.id }),
    ],
  };
  return { def, edgeABId: edgeAB.id };
}

const NOW = "2026-12-21T00:00:00.000Z";
const TEST_AGENTS = [
  {
    id: "ag-1",
    name: "Agent 1",
    description: "",
    backend: { type: "api" as const, provider: "openai", model: "gpt-4o" },
    systemPrompt: "One",
    tools: [],
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "ag-2",
    name: "Agent 2",
    description: "",
    backend: { type: "api" as const, provider: "openai", model: "gpt-4o" },
    systemPrompt: "Two",
    tools: [],
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  },
];

describe("evaluateWorkflowEdgeContracts", () => {
  test("legacy workflows without NodeContract schemas produce status 'none' and zero issues", () => {
    const { def, edgeABId } = makeSimpleWorkflow(() => {});
    const report = evaluateWorkflowEdgeContracts(def);
    expect(report.issues).toEqual([]);
    expect(report.byEdgeId[edgeABId].status).toBe("none");

    const serverIssues = validateWorkflowServer(def, TEST_AGENTS, {}, []);
    const webIssues = validateWorkflowWeb(def, TEST_AGENTS, []);
    expect(serverIssues.filter((i) => i.code?.startsWith("EDGE_CONTRACT_") || i.code?.startsWith("CONDITION_CONTRACT_"))).toEqual([]);
    expect(webIssues.filter((i) => i.code?.startsWith("EDGE_CONTRACT_") || i.code?.startsWith("CONDITION_CONTRACT_"))).toEqual([]);
  });

  test("marks compatible schemas (including local $ref) as 'compatible' with zero issues", () => {
    const { def, edgeABId } = makeSimpleWorkflow(({ agentA, agentB }) => {
      agentA.contract = contract({
        outputSchema: {
          $defs: { Status: { type: "string", enum: ["ready", "done"] } },
          type: "object",
          properties: {
            id: { type: "string" },
            status: { $ref: "#/$defs/Status" },
          },
          required: ["id", "status"],
          additionalProperties: false,
        },
      });
      agentB.contract = contract({
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
            status: { type: "string", enum: ["ready", "done", "archived"] },
          },
          required: ["id", "status"],
        },
      });
    });

    const report = evaluateWorkflowEdgeContracts(def);
    expect(report.byEdgeId[edgeABId].status).toBe("compatible");
    expect(report.issues).toEqual([]);
  });

  test("detects partial coverage, open object unverified fields, type narrowing, and enum superset as warnings", () => {
    const partial = makeSimpleWorkflow(({ agentA }) => {
      agentA.contract = contract({
        outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      });
    });
    const partialReport = evaluateWorkflowEdgeContracts(partial.def);
    expect(partialReport.byEdgeId[partial.edgeABId].status).toBe("warning");
    expect(partialReport.issues.map((i) => i.code)).toContain(
      EDGE_CONTRACT_ISSUE_CODES.PARTIAL_COVERAGE,
    );

    const openAndNarrow = makeSimpleWorkflow(({ agentA, agentB }) => {
      agentA.contract = contract({
        outputSchema: {
          type: "object",
          properties: {
            score: { type: "number" },
            tier: { type: "string", enum: ["gold", "silver", "bronze"] },
          },
          required: ["score", "tier"],
        },
      });
      agentB.contract = contract({
        inputSchema: {
          type: "object",
          properties: {
            score: { type: "integer" },
            tier: { type: "string", enum: ["gold", "silver"] },
            extraRequired: { type: "string" },
          },
          required: ["score", "tier", "extraRequired"],
        },
      });
    });
    const openReport = evaluateWorkflowEdgeContracts(openAndNarrow.def);
    const diag = openReport.byEdgeId[openAndNarrow.edgeABId];
    expect(diag.status).toBe("warning");
    const codes = diag.findings.map((f) => f.code);
    expect(codes).toContain(EDGE_CONTRACT_ISSUE_CODES.TYPE_NARROWING);
    expect(codes).toContain(EDGE_CONTRACT_ISSUE_CODES.ENUM_SUPERSET);
    expect(codes).toContain(EDGE_CONTRACT_ISSUE_CODES.OPEN_OBJECT_UNVERIFIED);
  });

  test("detects root type mismatch, missing required field on closed object, property type mismatch, and disjoint enums as incompatible", () => {
    const rootMismatch = makeSimpleWorkflow(({ agentA, agentB }) => {
      agentA.contract = contract({ outputSchema: { type: "string" } });
      agentB.contract = contract({ inputSchema: { type: "object", properties: {} } });
    });
    expect(
      evaluateWorkflowEdgeContracts(rootMismatch.def).byEdgeId[rootMismatch.edgeABId].findings.map((f) => f.code),
    ).toContain(EDGE_CONTRACT_ISSUE_CODES.ROOT_TYPE_MISMATCH);

    const propAndReq = makeSimpleWorkflow(({ agentA, agentB }) => {
      agentA.contract = contract({
        outputSchema: {
          type: "object",
          properties: {
            count: { type: "string" },
            kind: { const: "legacy" },
          },
          required: ["count", "kind"],
          additionalProperties: false,
        },
      });
      agentB.contract = contract({
        inputSchema: {
          type: "object",
          properties: {
            count: { type: "number" },
            kind: { type: "string", enum: ["modern", "beta"] },
            mustExist: { type: "string" },
          },
          required: ["count", "kind", "mustExist"],
        },
      });
    });
    const report = evaluateWorkflowEdgeContracts(propAndReq.def);
    const diag = report.byEdgeId[propAndReq.edgeABId];
    expect(diag.status).toBe("incompatible");
    const codes = diag.findings.map((f) => f.code);
    expect(codes).toContain(EDGE_CONTRACT_ISSUE_CODES.MISSING_REQUIRED_FIELD);
    expect(codes).toContain(EDGE_CONTRACT_ISSUE_CODES.PROPERTY_TYPE_MISMATCH);
    expect(codes).toContain(EDGE_CONTRACT_ISSUE_CODES.ENUM_MISMATCH);
  });

  test("evaluates Condition last_value and input routing fields, branches, and unknownRoute fallbacks", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const producer = createNode("agent", { x: 0, y: 150 }, { agentId: "ag-1" });
    const condLast = createNode("condition", { x: 0, y: 300 });
    const condInput = createNode("condition", { x: 250, y: 300 });
    const output = createNode("output", { x: 0, y: 500 });

    input.contract = contract({
      inputSchema: {
        type: "object",
        properties: { mode: { type: "string", enum: ["fast", "deep"] } },
        required: ["mode"],
        additionalProperties: false,
      },
    });
    producer.contract = contract({
      outputSchema: {
        type: "object",
        properties: {
          decision: { type: "string", enum: ["pass", "fail", "escalate"] },
        },
        required: ["decision"],
        additionalProperties: false,
      },
    });

    condLast.config = {
      valueSource: "last_value",
      valueField: "decision",
      branches: [
        { key: "PASS", label: "Pass" },
        { key: "fail", label: "Fail" },
        { key: "dead_branch", label: "Never" },
      ],
    } satisfies ConditionNodeConfig;

    condInput.config = {
      valueSource: "input",
      valueField: "missing_field",
      branches: [{ key: "fast", label: "Fast" }],
    } satisfies ConditionNodeConfig;

    const eProdToCond = createEdge({ source: producer.id, target: condLast.id });
    const eInputToCond = createEdge({ source: input.id, target: condInput.id });

    const def: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: [input, producer, condLast, condInput, output],
      edges: [
        createEdge({ source: input.id, target: producer.id }),
        eProdToCond,
        eInputToCond,
        createEdge({ source: condLast.id, target: output.id, kind: "conditional", branchKey: "PASS" }),
        createEdge({ source: condLast.id, target: output.id, kind: "conditional", branchKey: "fail" }),
        createEdge({ source: condInput.id, target: output.id, kind: "conditional", branchKey: "fast" }),
      ],
    };

    const report = evaluateWorkflowEdgeContracts(def);
    const lastDiag = report.byEdgeId[eProdToCond.id];
    expect(lastDiag.status).toBe("incompatible");
    expect(lastDiag.findings.map((f) => f.code)).toContain(
      EDGE_CONTRACT_ISSUE_CODES.CONDITION_UNMAPPED_ENUM_VALUE,
    );
    expect(lastDiag.findings.map((f) => f.code)).toContain(
      EDGE_CONTRACT_ISSUE_CODES.CONDITION_UNREACHABLE_BRANCH,
    );

    const inputDiag = report.byEdgeId[eInputToCond.id];
    expect(inputDiag.status).toBe("incompatible");
    expect(inputDiag.findings.map((f) => f.code)).toContain(
      EDGE_CONTRACT_ISSUE_CODES.CONDITION_MISSING_FIELD,
    );

    // Adding unknownRoute turns unmapped enum into warning instead of error
    (condLast.config as ConditionNodeConfig).branches = [
      { key: "pass", label: "Pass" },
      { key: "fallback", label: "Fallback" },
    ];
    (condLast.config as ConditionNodeConfig).unknownRoute = "fallback";
    const withFallback = evaluateWorkflowEdgeContracts(def);
    expect(withFallback.byEdgeId[eProdToCond.id].status).toBe("warning");
    expect(withFallback.byEdgeId[eProdToCond.id].findings.map((f) => f.code)).toContain(
      EDGE_CONTRACT_ISSUE_CODES.CONDITION_ENUM_FALLBACK_USED,
    );

    // Zero reachable branches + non-object source
    (condLast.config as ConditionNodeConfig).unknownRoute = undefined;
    (condLast.config as ConditionNodeConfig).branches = [{ key: "never", label: "Never" }];
    expect(
      evaluateWorkflowEdgeContracts(def).byEdgeId[eProdToCond.id].findings.map((f) => f.code),
    ).toContain(EDGE_CONTRACT_ISSUE_CODES.CONDITION_NO_REACHABLE_BRANCH);

    producer.contract = contract({ outputSchema: { type: "string" } });
    expect(
      evaluateWorkflowEdgeContracts(def).byEdgeId[eProdToCond.id].findings.map((f) => f.code),
    ).toContain(EDGE_CONTRACT_ISSUE_CODES.CONDITION_NON_OBJECT_SOURCE);

    // Open object with undeclared valueField -> warning
    producer.contract = contract({ outputSchema: { type: "object", properties: {} } });
    expect(
      evaluateWorkflowEdgeContracts(def).byEdgeId[eProdToCond.id].findings.map((f) => f.code),
    ).toContain(EDGE_CONTRACT_ISSUE_CODES.CONDITION_OPEN_FIELD_UNVERIFIED);
  });

  test("defers fail-closed on unsupported schema keywords, caps diagnostics, and preserves server/web parity", () => {
    const unsupported = makeSimpleWorkflow(({ agentA, agentB }) => {
      agentA.contract = contract({ outputSchema: { type: "object", patternProperties: { "^x": { type: "string" } } } });
      agentB.contract = contract({ inputSchema: { type: "object", properties: {} } });
    });
    const unsupportedReport = evaluateWorkflowEdgeContracts(unsupported.def);
    expect(unsupportedReport.byEdgeId[unsupported.edgeABId].status).not.toBe("compatible");

    // Verify MAX_CONTRACT_DIAGNOSTICS cap
    const manyProps: Record<string, unknown> = {};
    const required: string[] = [];
    for (let i = 0; i < 40; i++) {
      const k = `f${i}`;
      manyProps[k] = { type: "string" };
      required.push(k);
    }
    const capped = makeSimpleWorkflow(({ agentA, agentB }) => {
      agentA.contract = contract({
        outputSchema: { type: "object", properties: {}, additionalProperties: false },
      });
      agentB.contract = contract({
        inputSchema: { type: "object", properties: manyProps, required },
      });
    });
    const cappedReport = evaluateWorkflowEdgeContracts(capped.def);
    expect(cappedReport.byEdgeId[capped.edgeABId].findings.length).toBeLessThanOrEqual(
      MAX_CONTRACT_DIAGNOSTICS,
    );

    // Verify server/web parity and that edge contract codes stay draft-saveable (not in SAVE_BLOCKING_ISSUE_CODES)
    const serverIssues = validateWorkflowServer(capped.def, TEST_AGENTS, {}, []);
    const webIssues = validateWorkflowWeb(capped.def, TEST_AGENTS, []);
    const serverEdgeCodes = serverIssues
      .filter((i) => i.edgeId === capped.edgeABId)
      .map((i) => i.code);
    const webEdgeCodes = webIssues
      .filter((i) => i.edgeId === capped.edgeABId)
      .map((i) => i.code);
    expect(serverEdgeCodes).toEqual(webEdgeCodes);
    expect(serverEdgeCodes.length).toBeGreaterThan(0);

    for (const code of Object.values(EDGE_CONTRACT_ISSUE_CODES)) {
      expect(SAVE_BLOCKING_ISSUE_CODES.has(code)).toBe(false);
    }
  });
});
