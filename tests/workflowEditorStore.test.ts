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

describe("workflow changes during registry requests", () => {
  const store = useWorkflowStore.getState();
  const next = createEmptyDefinition("Next workflow");
  const agent = createAgentRecord({ name: "Original" });
  const tool = createToolRecord();

  beforeEach(async () => {
    jest.spyOn(workflowService, "getWorkflow").mockResolvedValue(next);
    jest.spyOn(workflowService, "listAgents").mockResolvedValue([agent]);
    jest.spyOn(workflowService, "listTools").mockResolvedValue([]);
    jest.spyOn(workflowService, "listSkills").mockResolvedValue([]);
    await store.loadWorkflow(next.id);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  test.each(["loading", "error"] as const)("cannot save a previous graph while load state is %s", async loadState => {
    const save = jest.spyOn(workflowService, "saveWorkflow").mockImplementation(async d => d);
    useWorkflowStore.setState({ loadState });
    await store.saveWorkflow();
    expect(save).not.toHaveBeenCalled();
  });

  test("late agent and tool creation cannot add nodes to another workflow", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    jest.spyOn(workflowService, "createAgent").mockReturnValue(pending.then(() => createAgentRecord()));
    jest.spyOn(workflowService, "createTool").mockReturnValue(pending.then(() => tool));
    const adding = [store.addAgentAndNode(), store.addToolAndNode()];
    const other = createEmptyDefinition("Other");
    jest.spyOn(workflowService, "getWorkflow").mockResolvedValue(other);
    await store.loadWorkflow(other.id);
    finish();
    await Promise.all(adding);
    expect(useWorkflowStore.getState()).toMatchObject({
      definition: other, agents: [agent], tools: [], isDirty: false, canUndo: false, selectedNodeIds: [],
    });
  });

  test("undoing a new agent keeps edits made while creation was pending", async () => {
    jest.spyOn(workflowService, "createAgent").mockResolvedValue(createAgentRecord());
    const adding = store.addAgentAndNode();
    store.setWorkflowName("Edited while waiting");
    await adding;
    expect(useWorkflowStore.getState().definition.nodes).toHaveLength(1);
    store.undo();
    expect(useWorkflowStore.getState().definition).toMatchObject({ name: "Edited while waiting", nodes: [] });
  });
});
