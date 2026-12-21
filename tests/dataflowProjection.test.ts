import {
  createEdge,
  createEmptyDefinition,
  createNode,
  projectWorkflowDataflow,
  type AgentNodeConfig,
  type MemoryNodeConfig,
  type ToolNodeConfig,
  type WorkflowDefinition,
} from "@multi-agent/types";

describe("projectWorkflowDataflow", () => {
  test("projects valid, missing, self, and unreachable nodeResultIds with deterministic IDs", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const planner = createNode("agent", { x: 0, y: 150 }, { agentId: "a1" });
    const reviewer = createNode("agent", { x: 0, y: 300 }, { agentId: "a2" });
    const island = createNode("tool", { x: 320, y: 150 });
    const consumer = createNode("tool", { x: 0, y: 450 });
    const output = createNode("output", { x: 0, y: 600 });

    (reviewer.config as AgentNodeConfig).nodeResultIds = [input.id, "missing-node", reviewer.id];
    (consumer.config as ToolNodeConfig).nodeResultIds = [planner.id, island.id];

    const definition: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: [input, planner, reviewer, island, consumer, output],
      edges: [
        createEdge({ source: input.id, target: planner.id }),
        createEdge({ source: planner.id, target: reviewer.id }),
        createEdge({ source: reviewer.id, target: consumer.id }),
        createEdge({ source: consumer.id, target: output.id }),
      ],
    };

    const projection = projectWorkflowDataflow(definition, {
      getNodeLabel: (node) => `${node.type}:${node.id}`,
    });

    expect(projection.resultDependencies).toEqual([
      expect.objectContaining({
        id: `result:${input.id}:${reviewer.id}`,
        sourceNodeId: input.id,
        targetNodeId: reviewer.id,
        status: "valid",
      }),
      expect.objectContaining({
        id: `result:missing-node:${reviewer.id}`,
        sourceNodeId: "missing-node",
        sourceLabel: "Missing node",
        targetNodeId: reviewer.id,
        status: "missing",
      }),
      expect.objectContaining({
        id: `result:${reviewer.id}:${reviewer.id}`,
        sourceNodeId: reviewer.id,
        targetNodeId: reviewer.id,
        status: "self",
      }),
      expect.objectContaining({
        id: `result:${planner.id}:${consumer.id}`,
        sourceNodeId: planner.id,
        targetNodeId: consumer.id,
        status: "valid",
      }),
      expect.objectContaining({
        id: `result:${island.id}:${consumer.id}`,
        sourceNodeId: island.id,
        targetNodeId: consumer.id,
        status: "unreachable",
      }),
    ]);

    expect(projection.brokenResultRefsByNodeId[reviewer.id]).toHaveLength(2);
    expect(projection.brokenResultRefsByNodeId[consumer.id]).toHaveLength(1);
    expect(projection.relatedNodeIdsByNodeId[consumer.id]).toEqual(
      expect.arrayContaining([planner.id, island.id]),
    );
  });

  test("groups shared session agents deterministically and handles singleton + per-node sessions", () => {
    const a1 = createNode("agent", { x: 0, y: 100 }, { agentId: "ag-1" });
    const a2 = createNode("agent", { x: 0, y: 260 }, { agentId: "ag-2" });
    const a3 = createNode("agent", { x: 250, y: 100 }, { agentId: "ag-3" });
    const a4 = createNode("agent", { x: 250, y: 260 }, { agentId: "ag-4" });
    const a5 = createNode("agent", { x: 500, y: 100 }, { agentId: "ag-5" });

    (a1.config as AgentNodeConfig).sessionMode = "shared";
    (a1.config as AgentNodeConfig).sessionKey = "impl-loop";
    (a2.config as AgentNodeConfig).sessionMode = "shared";
    (a2.config as AgentNodeConfig).sessionKey = "impl-loop";
    (a2.config as AgentNodeConfig).resumePromptMode = "full";

    (a3.config as AgentNodeConfig).sessionMode = "shared";
    (a3.config as AgentNodeConfig).sessionKey = "solo-key";

    (a4.config as AgentNodeConfig).sessionMode = "node";
    // a5 stays stateless

    const definition: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: [a1, a2, a3, a4, a5],
      edges: [],
    };

    const projection = projectWorkflowDataflow(definition);

    expect(projection.sessionGroups).toHaveLength(2);
    expect(projection.sessionGroups[0]).toEqual({
      id: "session:impl-loop",
      sessionKey: "impl-loop",
      groupIndex: 0,
      nodeIds: [a1.id, a2.id],
      isSingleton: false,
      links: [{ id: `session-link:impl-loop:${a1.id}:${a2.id}`, sourceNodeId: a1.id, targetNodeId: a2.id }],
    });
    expect(projection.sessionGroups[1]).toEqual({
      id: "session:solo-key",
      sessionKey: "solo-key",
      groupIndex: 1,
      nodeIds: [a3.id],
      isSingleton: true,
      links: [],
    });

    expect(projection.sessionByNodeId[a1.id]).toEqual({
      nodeId: a1.id,
      mode: "shared",
      sessionKey: "impl-loop",
      groupIndex: 0,
      isSingleton: false,
      resumePromptMode: "delta",
    });
    expect(projection.sessionByNodeId[a2.id].resumePromptMode).toBe("full");
    expect(projection.sessionByNodeId[a3.id]).toEqual({
      nodeId: a3.id,
      mode: "shared",
      sessionKey: "solo-key",
      groupIndex: 1,
      isSingleton: true,
      resumePromptMode: "delta",
    });
    expect(projection.sessionByNodeId[a4.id]).toEqual({
      nodeId: a4.id,
      mode: "node",
      resumePromptMode: "delta",
    });
    expect(projection.sessionByNodeId[a5.id]).toBeUndefined();
    expect(projection.relatedNodeIdsByNodeId[a1.id]).toContain(a2.id);
    expect(projection.relatedNodeIdsByNodeId[a2.id]).toContain(a1.id);
  });

  test("couples Memory nodes strictly on matching (memoryType, key) and avoids self-loops on standalone read_write", () => {
    const mWrite = createNode("memory", { x: 0, y: 100 });
    const mRead = createNode("memory", { x: 0, y: 260 });
    const mOtherScope = createNode("memory", { x: 250, y: 260 });
    const mSoloRw = createNode("memory", { x: 500, y: 100 });
    const mRwPeer = createNode("memory", { x: 500, y: 260 });

    mWrite.config = { memoryType: "short_term", mode: "write", key: "draft" } satisfies MemoryNodeConfig;
    mRead.config = { memoryType: "short_term", mode: "read", key: "draft" } satisfies MemoryNodeConfig;
    mOtherScope.config = { memoryType: "long_term", mode: "read", key: "draft" } satisfies MemoryNodeConfig;
    mSoloRw.config = { memoryType: "shared", mode: "read_write", key: "notes" } satisfies MemoryNodeConfig;
    mRwPeer.config = { memoryType: "shared", mode: "read_write", key: "notes" } satisfies MemoryNodeConfig;

    const soloDefinition: WorkflowDefinition = {
      ...createEmptyDefinition(),
      nodes: [mWrite, mRead, mOtherScope, mSoloRw],
      edges: [],
    };
    const soloProjection = projectWorkflowDataflow(soloDefinition);

    expect(soloProjection.memoryCouplings).toEqual([
      {
        id: `memory:short_term:draft:${mWrite.id}:${mRead.id}`,
        memoryType: "short_term",
        key: "draft",
        writerNodeId: mWrite.id,
        readerNodeId: mRead.id,
      },
    ]);
    // Standalone read_write must not emit a self-loop
    expect(soloProjection.memoryCouplings.some((c) => c.writerNodeId === mSoloRw.id)).toBe(false);
    expect(soloProjection.memoryByNodeId[mOtherScope.id]).toEqual({
      nodeId: mOtherScope.id,
      memoryType: "long_term",
      key: "draft",
      mode: "read",
      coupledCount: 0,
    });
    expect(soloProjection.memoryByNodeId[mSoloRw.id].coupledCount).toBe(0);

    // With a distinct peer read_write node on same (shared, notes), directional couplings connect both ways without self-loops
    const pairedProjection = projectWorkflowDataflow({
      ...soloDefinition,
      nodes: [...soloDefinition.nodes, mRwPeer],
    });
    expect(pairedProjection.memoryCouplings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `memory:shared:notes:${mSoloRw.id}:${mRwPeer.id}`,
          writerNodeId: mSoloRw.id,
          readerNodeId: mRwPeer.id,
        }),
        expect.objectContaining({
          id: `memory:shared:notes:${mRwPeer.id}:${mSoloRw.id}`,
          writerNodeId: mRwPeer.id,
          readerNodeId: mSoloRw.id,
        }),
      ]),
    );
    expect(pairedProjection.memoryByNodeId[mSoloRw.id].coupledCount).toBe(1);
  });
});
