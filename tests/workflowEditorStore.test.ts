import { createAgentRecord, createToolRecord, createEmptyDefinition, createNode } from "@multi-agent/types";
import { workflowService } from "../apps/web/src/services/workflowService";
import { useWorkflowStore } from "../apps/web/src/store/useWorkflowStore";

describe("workflow editor store graph invariants", () => {
  const agent = { ...createAgentRecord({ name: "Editor Agent" }), id: "editor-agent" };

  beforeEach(() => {
    useWorkflowStore.setState({
      ...useWorkflowStore.getInitialState(),
      definition: createEmptyDefinition("Editor test"),
      agents: [agent],
      tools: [],
      loadState: "ready",
      issues: [],
    });
  });

  afterEach(() => { jest.restoreAllMocks(); });

  test("deleting an assigned tool also removes its local agent references", async () => {
    const tool = createToolRecord();
    const node = createNode("agent", { x: 0, y: 0 }, { agentId: agent.id, activeTools: [tool.id] });
    useWorkflowStore.setState(state => ({
      definition: { ...state.definition, nodes: [node] },
      tools: [{ ...tool, enabled: false }],
    }));
    jest.spyOn(workflowService, "updateAgent").mockResolvedValue(agent);
    jest.spyOn(workflowService, "deleteTool").mockResolvedValue(undefined);
    const store = useWorkflowStore.getState();
    store.updateAgentRecord(agent.id, { tools: [tool.id, "missing"] });
    expect(useWorkflowStore.getState().issues.map(issue => issue.code))
      .toEqual(expect.arrayContaining(["DISABLED_AGENT_TOOL", "UNKNOWN_AGENT_TOOL"]));
    await store.deleteTool(tool.id);
    expect(useWorkflowStore.getState().definition.nodes[0].config).toMatchObject({ activeTools: [] });
    expect(useWorkflowStore.getState().agents[0].tools).toEqual(["missing"]);
    expect(useWorkflowStore.getState().issues.map(issue => issue.code)).not.toContain("DISABLED_AGENT_TOOL");
  });

  test("serializes registry updates, skips obsolete drafts and saves the graph last", async () => {
    let resolve!: (value: typeof agent) => void;
    const first = new Promise<typeof agent>(done => { resolve = done; });
    const update = jest.spyOn(workflowService, "updateAgent").mockReturnValueOnce(first).mockResolvedValue(agent);
    const save = jest.spyOn(workflowService, "saveWorkflow").mockImplementation(async d => d);
    const store = useWorkflowStore.getState();
    store.updateAgentRecord(agent.id, { name: "A" });
    await Promise.resolve();
    store.updateAgentRecord(agent.id, { name: "AB" });
    store.updateAgentRecord(agent.id, { name: "ABC" });
    const saving = store.saveWorkflow();
    expect(update).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    resolve(agent);
    await saving;
    expect(update.mock.calls.map(([, patch]) => patch.name)).toEqual(["A", "ABC"]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(useWorkflowStore.getState().isDirty).toBe(false);
  });

  test("failed registry snapshots block save and can be retried", async () => {
    jest.spyOn(workflowService, "updateAgent").mockRejectedValueOnce(new Error("offline")).mockResolvedValue(agent);
    const save = jest.spyOn(workflowService, "saveWorkflow").mockImplementation(async d => d);
    const store = useWorkflowStore.getState();
    store.updateAgentRecord(agent.id, { name: "Retry" });
    await store.saveWorkflow();
    expect(save).not.toHaveBeenCalled();
    expect(useWorkflowStore.getState()).toMatchObject({ isDirty: true, saveError: "offline" });
    await store.saveWorkflow();
    expect(useWorkflowStore.getState()).toMatchObject({ isDirty: false, saveError: null });
  });

  test("changes during a save stay dirty", async () => {
    const store = useWorkflowStore.getState();
    jest.spyOn(workflowService, "saveWorkflow").mockImplementation(async d => {
      store.setWorkflowName("Newer");
      return d;
    });
    await store.saveWorkflow();
    expect(useWorkflowStore.getState().isDirty).toBe(true);
  });

  test("allows a back-edge while rejecting self and duplicate edges", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const worker = createNode("agent", { x: 100, y: 0 }, { agentId: agent.id });
    useWorkflowStore.setState((state) => ({
      definition: { ...state.definition, nodes: [input, worker] },
    }));

    const store = useWorkflowStore.getState();
    store.addEdge({ source: input.id, target: worker.id });
    store.addEdge({ source: input.id, target: worker.id });
    store.addEdge({ source: worker.id, target: input.id });
    store.addEdge({ source: worker.id, target: worker.id });

    expect(useWorkflowStore.getState().definition.edges).toHaveLength(2);
    expect(useWorkflowStore.getState().definition.edges.map((edge) => [edge.source, edge.target])).toEqual([
      [input.id, worker.id],
      [worker.id, input.id],
    ]);
  });

  test("keeps edge endpoints immutable through property updates", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const output = createNode("output", { x: 100, y: 0 });
    useWorkflowStore.setState((state) => ({
      definition: { ...state.definition, nodes: [input, output] },
    }));
    const store = useWorkflowStore.getState();
    store.addEdge({ source: input.id, target: output.id });
    const edge = useWorkflowStore.getState().definition.edges[0];

    store.updateEdge(edge.id, { label: "done" });
    expect(useWorkflowStore.getState().definition.edges[0]).toMatchObject({
      source: input.id,
      target: output.id,
      label: "done",
    });
  });

  test("deletes selected nodes and edges as one undoable operation", () => {
    const input = createNode("input", { x: 0, y: 0 });
    const output = createNode("output", { x: 100, y: 0 });
    useWorkflowStore.setState((state) => ({
      definition: { ...state.definition, nodes: [input, output] },
    }));
    const store = useWorkflowStore.getState();
    store.addEdge({ source: input.id, target: output.id });
    const edgeId = useWorkflowStore.getState().definition.edges[0].id;
    store.removeSelection([input.id], [edgeId]);

    expect(useWorkflowStore.getState().definition.nodes).toHaveLength(1);
    expect(useWorkflowStore.getState().definition.edges).toHaveLength(0);
    store.undo();
    expect(useWorkflowStore.getState().definition.nodes.map((node) => node.id)).toEqual([input.id, output.id]);
    expect(useWorkflowStore.getState().definition.edges).toHaveLength(1);
  });
});
