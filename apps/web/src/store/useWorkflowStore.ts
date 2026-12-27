"use client";

import { create } from "zustand";
import {
  AgentNodeConfig,
  AgentRecord,
  CreateEdgeInput,
  NodeContract,
  ToolRecord,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNodeType,
  WorkflowPosition,
  createEdge,
  createEmptyDefinition,
  createNode,
  nowIso,
} from "@/lib/workflow/types";
import { validateWorkflow, WorkflowIssue } from "@/lib/workflow/validation";
import { workflowService } from "@/services/workflowService";
import {
  assertNoCredentials,
  removeAgentNodes,
  removeToolNodes,
  type SkillRecord,
  type WorkflowArchetypeCategory,
  type WorkflowArchetypeConfig,
  type WorkflowRecursionGuardConfig,
} from "@multi-agent/types";
import { RegistryWrites } from "./registryWrites";
import { WorkflowHistory } from "./workflowHistory";
import { cloneDefinition, resolveNodePosition } from "./workflowDefinition";
import { edgeSemanticsFromSourceHandle } from "@/lib/workflow/canvasRoutingHandles";
import { computeAutoArrangePositions } from "@/components/workflow/layout/autoArrange";

const DATAFLOW_OVERLAY_STORAGE_KEY = "studio:dataflow-overlay";

function persistDataflowOverlay(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DATAFLOW_OVERLAY_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

/** Imperative helpers registered by the canvas (React Flow instance). */
export interface FlowHelpers {
  getCanvasCenter: () => WorkflowPosition;
  fitView: () => void;
  setCenter: (x: number, y: number, zoom?: number) => void;
}

type LoadState = "loading" | "ready" | "error";
type SaveState = "idle" | "saving" | "saved" | "error";

interface WorkflowStoreState {
  definition: WorkflowDefinition;
  agents: AgentRecord[];
  tools: ToolRecord[];
  skills: SkillRecord[];
  loadState: LoadState;
  loadError: string | null;
  isDirty: boolean;
  saveState: SaveState;
  saveError: string | null;
  lastSavedAt: string | null;
  selectedNodeIds: string[];
  selectedEdgeIds: string[];
  issues: WorkflowIssue[];
  /** Issue code the properties panel should move focus to after Validate. */
  focusedIssueCode: string | null;
  canUndo: boolean;
  canRedo: boolean;
  flowHelpers: FlowHelpers | null;
  showDataflowOverlay: boolean;

  // lifecycle
  loadWorkflow: (workflowId?: string) => Promise<void>;
  saveWorkflow: () => Promise<void>;
  setWorkflowName: (name: string) => void;
  setWorkflowArchetype: (archetype: WorkflowArchetypeCategory) => void;
  updateSupervisorConfig: (patch: Partial<Omit<WorkflowArchetypeConfig, "category">>) => void;
  addRecursionGuard: (guard: WorkflowRecursionGuardConfig) => void;
  updateRecursionGuard: (index: number, patch: Partial<WorkflowRecursionGuardConfig>) => void;
  removeRecursionGuard: (index: number) => void;
  setFlowHelpers: (helpers: FlowHelpers) => void;

  // structure
  addNode: (
    type: WorkflowNodeType,
    position?: WorkflowPosition,
    options?: { agentId?: string }
  ) => void;
  addAgentAndNode: (position?: WorkflowPosition) => Promise<void>;
  addNodeForAgent: (agentId: string, position?: WorkflowPosition) => void;
  addToolAndNode: (position?: WorkflowPosition) => Promise<void>;
  addNodeForTool: (toolId: string, position?: WorkflowPosition) => void;
  moveNodes: (positions: Map<string, WorkflowPosition>) => void;
  removeNodes: (nodeIds: string[]) => void;
  removeEdges: (edgeIds: string[]) => void;
  removeSelection: (nodeIds: string[], edgeIds: string[]) => void;
  addEdge: (connection: { source: string; target: string; sourceHandle?: string | null }) => void;
  /** Hierarchical layout of current nodes; Undo restores prior positions. Layout only. */
  autoArrangeNodes: () => void;
  updateNodeConfig: (nodeId: string, patch: Record<string, unknown>) => void;
  /** Set (or clear with undefined) a node's versioned input/output contract. */
  updateNodeContract: (nodeId: string, patch: NodeContract | undefined) => void;
  updateEdge: (
    edgeId: string,
    patch: Partial<Pick<WorkflowEdge, "kind" | "branchKey" | "label" | "metadata">>
  ) => void;
  updateAgentRecord: (
    agentId: string,
    patch: Partial<Omit<AgentRecord, "id" | "createdAt">>
  ) => void;
  /** Upsert a saved registry agent into local state without discarding unsaved workflow draft or undo history. */
  upsertAgentRecord: (agent: AgentRecord) => void;
  /** Duplicate an agent on the server and rebind only `nodeId` to the clone (undoable, keeps other steps untouched). */
  cloneAgentForNode: (agentId: string, nodeId: string) => Promise<AgentRecord>;
  /** Insert a newly created agent into local state and bind `nodeId` to it without losing canvas draft/history. */
  bindNewAgentToNode: (agent: AgentRecord, nodeId: string) => void;
  assignToolToAgent: (agentId: string, toolId: string, nodeId?: string) => void;
  assignToolsToAgent: (agentId: string, toolIds: string[], nodeId?: string) => void;
  unassignToolFromAgent: (agentId: string, toolId: string) => void;
  deleteAgent: (agentId: string) => Promise<void>;
  updateToolRecord: (
    toolId: string,
    patch: Partial<Omit<ToolRecord, "id" | "createdAt">>
  ) => void;
  deleteTool: (toolId: string) => Promise<void>;

  // history
  beginHistory: () => void;
  undo: () => void;
  redo: () => void;

  // selection
  setSelection: (nodeIds: string[], edgeIds: string[]) => void;
  selectNodeOnly: (nodeId: string | null) => void;
  selectEdgeOnly: (edgeId: string | null) => void;
  focusIssue: (issue: WorkflowIssue) => void;
  clearSelection: () => void;

  // read-only canvas projection preferences (never mutates definition or history)
  hydrateDataflowOverlay: () => void;
  toggleDataflowOverlay: () => void;
  setDataflowOverlay: (enabled: boolean) => void;
}

export const useWorkflowStore = create<WorkflowStoreState>()((set, get) => {
  const history = new WorkflowHistory();
  /** Mirror history availability into store state for reactive toolbar state. */
  const syncHistoryFlags = () => set({ canUndo: history.canUndo, canRedo: history.canRedo });
  let loadSequence = 0;
  const writes = new RegistryWrites();
  /** Apply a definition mutation, recompute validation, prune selection. */
  const withDefinition = (
    mutator: (draft: WorkflowDefinition) => void,
    options?: { keepSelection?: boolean }
  ) => {
    set((state) => {
      const draft = cloneDefinition(state.definition);
      mutator(draft);
      try { assertNoCredentials(draft); } catch (error) {
        return { saveError: error instanceof Error ? error.message : "Credentials are not allowed in workflow data." };
      }
      const issues = validateWorkflow(draft, state.agents, state.tools, state.skills);
      const nodeIds = new Set(draft.nodes.map((n) => n.id));
      const edgeIds = new Set(draft.edges.map((e) => e.id));
      return {
        definition: draft,
        isDirty: true,
        issues,
        selectedNodeIds: options?.keepSelection
          ? state.selectedNodeIds.filter((id) => nodeIds.has(id))
          : [],
        selectedEdgeIds: options?.keepSelection
          ? state.selectedEdgeIds.filter((id) => edgeIds.has(id))
          : [],
      };
    });
  };  const pushHistory = () => {
    history.push(get().definition);
    syncHistoryFlags();
  };

  /** Push a history snapshot unless it belongs to the same rapid edit burst. */
  const pushHistoryCoalesced = (key: string) => {
    history.pushCoalesced(get().definition, key);
    syncHistoryFlags();
  };

  return {
    definition: createEmptyDefinition(),
    agents: [],
    tools: [],
    skills: [],
    loadState: "loading",
    loadError: null,
    isDirty: false,
    saveState: "idle",
    saveError: null,
    lastSavedAt: null,
    selectedNodeIds: [],
    selectedEdgeIds: [],
    issues: [],
    focusedIssueCode: null,
    canUndo: false,
    canRedo: false,
    flowHelpers: null,
    showDataflowOverlay: false,

    loadWorkflow: async (workflowId) => {
      const sequence = ++loadSequence;
      set({ loadState: "loading", loadError: null });
      try {
        await writes.leave();
        const [storedDefinition, agents, tools, skills] = await Promise.all([
          workflowService.getWorkflow(workflowId),
          workflowService.listAgents(),
          workflowService.listTools(),
          workflowService.listSkills().catch(() => [] as SkillRecord[]),
        ]);
        if (sequence !== loadSequence) return;
        if (workflowId && !storedDefinition) throw new Error("Workflow not found.");
        const definition = storedDefinition ?? createEmptyDefinition();
        history.clear();
        set({
          definition,
          agents,
          tools,
          skills,
          loadState: "ready",
          canUndo: false,
          canRedo: false,
          isDirty: false,
          saveState: "idle",
          saveError: null,
          issues: validateWorkflow(definition, agents, tools, skills),
          focusedIssueCode: null,
          selectedNodeIds: [],
          selectedEdgeIds: [],
        });
      } catch (err) {
        if (sequence !== loadSequence) return;
        set({
          loadState: "error",
          loadError: err instanceof Error ? err.message : "Failed to load workflow",
        });
      }
    },

    saveWorkflow: async () => {
      if (get().loadState !== "ready" || get().saveState === "saving") return;
      const { definition, agents, tools } = get();
      const sequence = loadSequence;
      set({ saveState: "saving", saveError: null });
      try {
        await writes.flush();
        if (sequence !== loadSequence) return;
        const saved = await workflowService.saveWorkflow(definition);
        if (sequence !== loadSequence) return;
        const current = get();
        if (definition !== current.definition || agents !== current.agents || tools !== current.tools) {
          set({ saveState: "idle", isDirty: true });
          return;
        }
        set({ saveState: "saved", lastSavedAt: saved.updatedAt, isDirty: false });
      } catch (err) {
        if (sequence !== loadSequence) return;
        set({
          saveState: "error",
          saveError: err instanceof Error ? err.message : "Failed to save workflow",
          isDirty: true,
        });
      }
    },

    setWorkflowArchetype: (archetype) => {
      const current = get().definition;
      if (current.archetype === archetype && current.archetypeConfig?.category === archetype) return;
      pushHistory();
      withDefinition((draft) => {
        draft.archetype = archetype;
        const previous = draft.archetypeConfig;
        draft.archetypeConfig = {
          ...previous,
          category: archetype,
          ...(archetype === "hierarchical-supervisor" && previous?.maxExecutionSteps === undefined
            ? { maxExecutionSteps: 1000 }
            : {}),
          ...(archetype === "hierarchical-supervisor" && previous?.humanApprovalGateRequired === undefined
            ? { humanApprovalGateRequired: true }
            : {}),
          ...(archetype === "hierarchical-supervisor" && previous?.recursionGuards === undefined
            ? { recursionGuards: [] }
            : {}),
          ...(archetype === "evaluator-optimizer" && previous?.evaluatorOptimizer === undefined
            ? {
                evaluatorOptimizer: {
                  generatorNodeIds: [],
                  evaluatorNodeIds: [],
                  maxIterations: 3,
                  passBranch: "pass",
                  failBranch: "fail",
                  exhaustionOutcome: "exit_path" as const,
                  exhaustionBranch: "exhausted",
                },
              }
            : {}),
          ...(archetype === "autonomous-swarm" && previous?.swarm === undefined
            ? {
                swarm: {
                  maxHops: 10,
                  maxDepth: 5,
                  maxActivePeerTasks: 4,
                  ...(draft.nodes.some(
                    (node) =>
                      node.type === "condition" &&
                      Array.isArray((node.config as { branches?: Array<{ key?: string }> }).branches) &&
                      (node.config as { branches: Array<{ key?: string }> }).branches.some(
                        (branch) => branch.key === "done",
                      ),
                  )
                    ? { terminationBranch: "done" }
                    : {}),
                },
              }
            : {}),
        };
      });
    },

    updateSupervisorConfig: (patch) => {
      pushHistory();
      withDefinition((draft) => {
        const category = draft.archetypeConfig?.category ?? draft.archetype ?? "hierarchical-supervisor";
        draft.archetypeConfig = { category, ...draft.archetypeConfig, ...patch };
      });
    },

    addRecursionGuard: (guard) => {
      pushHistory();
      withDefinition((draft) => {
        const category = draft.archetypeConfig?.category ?? draft.archetype ?? "hierarchical-supervisor";
        const recursionGuards = [...(draft.archetypeConfig?.recursionGuards ?? []), guard];
        draft.archetypeConfig = { category, ...draft.archetypeConfig, recursionGuards };
      });
    },

    updateRecursionGuard: (index, patch) => {
      const guards = get().definition.archetypeConfig?.recursionGuards ?? [];
      if (!guards[index]) return;
      pushHistory();
      withDefinition((draft) => {
        const category = draft.archetypeConfig?.category ?? draft.archetype ?? "hierarchical-supervisor";
        const recursionGuards = [...(draft.archetypeConfig?.recursionGuards ?? [])];
        const current = recursionGuards[index];
        if (!current) return;
        recursionGuards[index] = { ...current, ...patch };
        draft.archetypeConfig = { category, ...draft.archetypeConfig, recursionGuards };
      });
    },

    removeRecursionGuard: (index) => {
      const guards = get().definition.archetypeConfig?.recursionGuards ?? [];
      if (!guards[index]) return;
      pushHistory();
      withDefinition((draft) => {
        const category = draft.archetypeConfig?.category ?? draft.archetype ?? "hierarchical-supervisor";
        const recursionGuards = (draft.archetypeConfig?.recursionGuards ?? []).filter((_, guardIndex) => guardIndex !== index);
        draft.archetypeConfig = { category, ...draft.archetypeConfig, recursionGuards };
      });
    },

    setWorkflowName: (name) => {
      try { assertNoCredentials(name); } catch (error) { set({ saveError: String(error) }); return; }
      pushHistoryCoalesced("workflow-name");
      set((state) => ({ definition: { ...state.definition, name }, isDirty: true }));
    },

    setFlowHelpers: (helpers) => set({ flowHelpers: helpers }),

    addNode: (type, position, options) => {
      pushHistory();
      const pos = resolveNodePosition(position, get().flowHelpers);
      const node = createNode(type, pos, options);
      withDefinition((draft) => {
        draft.nodes.push(node);
      });
      set({ selectedNodeIds: [node.id], selectedEdgeIds: [] });
    },

    addAgentAndNode: async (position) => {
      const sequence = loadSequence;
      set({ saveError: null });
      let agent: AgentRecord;
      try {
        agent = await workflowService.createAgent({ name: "New Agent" });
      } catch (error) {
        if (sequence !== loadSequence) return;
        set({ saveError: error instanceof Error ? error.message : "Failed to create agent" });
        return;
      }
      if (sequence !== loadSequence) return;
      pushHistory();
      const pos = resolveNodePosition(position, get().flowHelpers);
      const node = createNode("agent", pos, { agentId: agent.id });
      set((state) => ({ agents: [...state.agents, agent] }));
      withDefinition((draft) => {
        draft.nodes.push(node);
      });
      set({ selectedNodeIds: [node.id], selectedEdgeIds: [] });
    },

    addNodeForAgent: (agentId, position) => {
      pushHistory();
      const pos = resolveNodePosition(position, get().flowHelpers);
      const node = createNode("agent", pos, { agentId });
      withDefinition((draft) => {
        draft.nodes.push(node);
      });
      set({ selectedNodeIds: [node.id], selectedEdgeIds: [] });
    },

    addToolAndNode: async (position) => {
      const sequence = loadSequence;
      set({ saveError: null });
      let tool: ToolRecord;
      try {
        tool = await workflowService.createTool({ name: "New Tool" });
      } catch (error) {
        if (sequence !== loadSequence) return;
        set({ saveError: error instanceof Error ? error.message : "Failed to create tool" });
        return;
      }
      if (sequence !== loadSequence) return;
      pushHistory();
      const pos = resolveNodePosition(position, get().flowHelpers);
      const node = createNode("tool", pos, { toolId: tool.id });
      set((state) => ({ tools: [...state.tools, tool] }));
      withDefinition((draft) => {
        draft.nodes.push(node);
      });
      set({ selectedNodeIds: [node.id], selectedEdgeIds: [] });
    },

    addNodeForTool: (toolId, position) => {
      pushHistory();
      const pos = resolveNodePosition(position, get().flowHelpers);
      const node = createNode("tool", pos, { toolId });
      withDefinition((draft) => {
        draft.nodes.push(node);
      });
      set({ selectedNodeIds: [node.id], selectedEdgeIds: [] });
    },

    moveNodes: (positions) => {
      set((state) => {
        if (positions.size === 0) return state;
        const nodes = state.definition.nodes.map((node) => {
          const position = positions.get(node.id);
          return position
            ? { ...node, position: { x: Math.round(position.x), y: Math.round(position.y) } }
            : node;
        });
        return {
          definition: { ...state.definition, nodes },
          isDirty: true,
        };
      });
    },

    removeNodes: (nodeIds) => {
      if (nodeIds.length === 0) return;
      pushHistory();
      const idSet = new Set(nodeIds);
      // Agent records intentionally survive node deletion — they stay in the
      // registry (palette) until explicitly deleted via deleteAgent.
      withDefinition((draft) => {
        draft.nodes = draft.nodes.filter((n) => !idSet.has(n.id));
        draft.edges = draft.edges.filter((e) => !idSet.has(e.source) && !idSet.has(e.target));
      });
    },

    removeEdges: (edgeIds) => {
      if (edgeIds.length === 0) return;
      pushHistory();
      const idSet = new Set(edgeIds);
      withDefinition((draft) => {
        draft.edges = draft.edges.filter((e) => !idSet.has(e.id));
      });
    },

    removeSelection: (nodeIds, edgeIds) => {
      const nodeIdSet = new Set(nodeIds);
      const edgeIdSet = new Set(edgeIds);
      if (nodeIdSet.size === 0 && edgeIdSet.size === 0) return;
      pushHistory();
      withDefinition((draft) => {
        draft.nodes = draft.nodes.filter((node) => !nodeIdSet.has(node.id));
        draft.edges = draft.edges.filter(
          (edge) =>
            !edgeIdSet.has(edge.id) &&
            !nodeIdSet.has(edge.source) &&
            !nodeIdSet.has(edge.target)
        );
      });
    },

    addEdge: (connection) => {
      const { definition } = get();
      if (!connection.source || !connection.target) return;
      if (connection.source === connection.target) return;
      const sourceNode = definition.nodes.find((n) => n.id === connection.source);
      const targetNode = definition.nodes.find((n) => n.id === connection.target);
      if (!sourceNode || !targetNode) return;
      const { kind, branchKey } = edgeSemanticsFromSourceHandle({
        sourceNodeType: sourceNode.type,
        sourceHandle: connection.sourceHandle,
      });
      const duplicate = definition.edges.some(
        (edge) =>
          edge.source === connection.source &&
          edge.target === connection.target &&
          edge.kind === kind &&
          edge.branchKey === branchKey
      );
      if (duplicate) return;
      pushHistory();
      withDefinition((draft) => {
        const input: CreateEdgeInput = {
          source: connection.source,
          target: connection.target,
          kind,
          branchKey,
        };
        draft.edges.push(createEdge(input));
      });
    },

    autoArrangeNodes: () => {
      const { definition, flowHelpers } = get();
      if (definition.nodes.length === 0) return;
      const next = computeAutoArrangePositions(
        definition.nodes.map((n) => ({ id: n.id, position: n.position })),
        definition.edges.map((e) => ({ source: e.source, target: e.target })),
      );
      let changed = false;
      for (const node of definition.nodes) {
        const pos = next.get(node.id);
        if (!pos) continue;
        if (pos.x !== node.position.x || pos.y !== node.position.y) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      pushHistory();
      get().moveNodes(next);
      flowHelpers?.fitView();
    },

    updateNodeConfig: (nodeId, patch) => {
      pushHistoryCoalesced(`node:${nodeId}`);
      withDefinition(
        (draft) => {
          const node = draft.nodes.find((n) => n.id === nodeId);
          if (node) {
            node.config = { ...node.config, ...patch } as typeof node.config;
          }
        },
        { keepSelection: true }
      );
    },

    updateNodeContract: (nodeId, patch) => {
      pushHistoryCoalesced(`node-contract:${nodeId}`);
      withDefinition(
        (draft) => {
          const node = draft.nodes.find((n) => n.id === nodeId);
          if (!node) return;
          if (patch === undefined) delete node.contract;
          else node.contract = patch;
        },
        { keepSelection: true }
      );
    },

    updateEdge: (edgeId, patch) => {
      const current = get().definition.edges.find((edge) => edge.id === edgeId);
      if (!current) return;
      const nextKind = patch.kind ?? current.kind;
      if (nextKind !== "normal" && nextKind !== "conditional") return;
      if (patch.branchKey !== undefined && typeof patch.branchKey !== "string") return;
      if (patch.label !== undefined && typeof patch.label !== "string") return;
      const next = {
        ...current,
        kind: nextKind,
        branchKey: nextKind === "normal" ? "" : patch.branchKey ?? current.branchKey,
        label: patch.label ?? current.label,
        ...(patch.metadata !== undefined ? { metadata: patch.metadata } : {}),
      };
      if (JSON.stringify(current) === JSON.stringify(next)) return;
      pushHistoryCoalesced(`edge:${edgeId}`);
      withDefinition(
        (draft) => {
          const edge = draft.edges.find((e) => e.id === edgeId);
          if (edge) {
            Object.assign(edge, next);
          }
        },
        { keepSelection: true }
      );
    },

    updateAgentRecord: (agentId, patch) => {
      try { assertNoCredentials(patch); } catch (error) {
        set({ saveError: error instanceof Error ? error.message : "Credentials are not allowed in agent data." });
        return;
      }
      set((state) => ({
        agents: state.agents.map((a) =>
          a.id === agentId ? { ...a, ...patch, updatedAt: nowIso() } : a
        ),
        isDirty: true,
      }));
      const { agents, tools, skills, definition } = get();
      set({ issues: validateWorkflow(definition, agents, tools, skills) });
      const agent = agents.find((a) => a.id === agentId);
      if (agent) {
        const { id: _id, createdAt: _createdAt, ...recordPatch } = agent;
        void _id;
        void _createdAt;
        const sequence = loadSequence;
        void writes.enqueue(`agent:${agentId}`, () => workflowService.updateAgent(agentId, recordPatch)).catch((error) => {
          if (sequence === loadSequence && get().saveState !== "saving") {
            set({ saveState: "error", saveError: error instanceof Error ? error.message : "Failed to persist agent changes" });
          }
        });
      }
    },

    assignToolsToAgent: (agentId, toolIds, nodeId) => {
      const uniqueIds = Array.from(new Set(toolIds.filter((id) => typeof id === "string" && id.trim().length > 0)));
      if (uniqueIds.length === 0) return;
      const agent = get().agents.find((a) => a.id === agentId);
      if (!agent) return;
      const existing = new Set(agent.tools);
      const merged = [...agent.tools];
      for (const id of uniqueIds) {
        if (!existing.has(id)) {
          existing.add(id);
          merged.push(id);
        }
      }
      if (merged.length !== agent.tools.length) {
        get().updateAgentRecord(agentId, { tools: merged });
      }
      if (nodeId) {
        const targetNode = get().definition.nodes.find((n) => n.id === nodeId);
        if (targetNode && targetNode.type === "agent") {
          const config = targetNode.config as AgentNodeConfig;
          if (Array.isArray(config.activeTools) && config.activeTools.length > 0) {
            const activeSet = new Set(config.activeTools);
            const nextActiveTools = [...config.activeTools];
            for (const id of uniqueIds) {
              if (!activeSet.has(id)) {
                activeSet.add(id);
                nextActiveTools.push(id);
              }
            }
            if (nextActiveTools.length !== config.activeTools.length) {
              get().updateNodeConfig(nodeId, { activeTools: nextActiveTools });
            }
          }
        }
      }
    },

    assignToolToAgent: (agentId, toolId, nodeId) => {
      get().assignToolsToAgent(agentId, [toolId], nodeId);
    },

    unassignToolFromAgent: (agentId, toolId) => {
      const agent = get().agents.find((a) => a.id === agentId);
      if (!agent) return;
      if (agent.tools.includes(toolId)) {
        const nextTools = agent.tools.filter((id) => id !== toolId);
        get().updateAgentRecord(agentId, { tools: nextTools });
      }
      const affectedNodes = get().definition.nodes.filter((n) => {
        if (n.type !== "agent") return false;
        const config = n.config as AgentNodeConfig;
        return (
          config.agentId === agentId &&
          Array.isArray(config.activeTools) &&
          config.activeTools.includes(toolId)
        );
      });
      if (affectedNodes.length > 0) {
        pushHistoryCoalesced(`agent-tools:${agentId}`);
        withDefinition(
          (draft) => {
            for (const node of draft.nodes) {
              if (node.type !== "agent") continue;
              const config = node.config as AgentNodeConfig;
              if (
                config.agentId === agentId &&
                Array.isArray(config.activeTools) &&
                config.activeTools.includes(toolId)
              ) {
                node.config = {
                  ...config,
                  activeTools: config.activeTools.filter((id) => id !== toolId),
                };
              }
            }
          },
          { keepSelection: true }
        );
      }
    },

    upsertAgentRecord: (agent) => {
      set((state) => {
        const exists = state.agents.some((item) => item.id === agent.id);
        const agents = exists
          ? state.agents.map((item) => (item.id === agent.id ? agent : item))
          : [...state.agents, agent];
        return {
          agents,
          issues: validateWorkflow(state.definition, agents, state.tools, state.skills),
        };
      });
    },

    cloneAgentForNode: async (agentId, nodeId) => {
      const sequence = loadSequence;
      const cloned = await workflowService.duplicateAgent(agentId);
      if (sequence !== loadSequence) return cloned;
      pushHistory();
      set((state) => {
        const exists = state.agents.some((item) => item.id === cloned.id);
        const agents = exists
          ? state.agents.map((item) => (item.id === cloned.id ? cloned : item))
          : [...state.agents, cloned];
        const draft = cloneDefinition(state.definition);
        const node = draft.nodes.find((item) => item.id === nodeId);
        if (node && node.type === "agent") {
          node.config = { ...(node.config as AgentNodeConfig), agentId: cloned.id };
        }
        return {
          agents,
          definition: draft,
          isDirty: true,
          issues: validateWorkflow(draft, agents, state.tools, state.skills),
        };
      });
      return cloned;
    },

    bindNewAgentToNode: (agent, nodeId) => {
      pushHistory();
      set((state) => {
        const exists = state.agents.some((item) => item.id === agent.id);
        const agents = exists
          ? state.agents.map((item) => (item.id === agent.id ? agent : item))
          : [...state.agents, agent];
        const draft = cloneDefinition(state.definition);
        const node = draft.nodes.find((item) => item.id === nodeId);
        if (node && node.type === "agent") {
          node.config = { ...(node.config as AgentNodeConfig), agentId: agent.id };
        }
        return {
          agents,
          definition: draft,
          isDirty: true,
          issues: validateWorkflow(draft, agents, state.tools, state.skills),
        };
      });
    },

    deleteAgent: async (agentId) => {
      await writes.settle(`agent:${agentId}`);
      try { await workflowService.deleteAgent(agentId, { removeReferences: true }); }
      catch (error) { set({ saveError: error instanceof Error ? error.message : "Could not delete agent." }); return; }
      writes.discard(`agent:${agentId}`);
      pushHistory();
      withDefinition((draft) => {
        Object.assign(draft, removeAgentNodes(draft, agentId));
      });
      set((state) => {
        const agents = state.agents.filter((a) => a.id !== agentId);
        history.clear();
        return { agents, issues: validateWorkflow(state.definition, agents, state.tools, state.skills), canUndo: false, canRedo: false };
      });
    },

    updateToolRecord: (toolId, patch) => {
      try { assertNoCredentials(patch); } catch (error) {
        set({ saveError: error instanceof Error ? error.message : "Credentials are not allowed in tool data." });
        return;
      }
      set((state) => ({
        tools: state.tools.map((t) =>
          t.id === toolId ? { ...t, ...patch, updatedAt: nowIso() } : t
        ),
        isDirty: true,
      }));
      const { agents, tools, skills, definition } = get();
      set({ issues: validateWorkflow(definition, agents, tools, skills) });
      const tool = tools.find((t) => t.id === toolId);
      if (tool) {
        const { id: _id, createdAt: _createdAt, ...recordPatch } = tool;
        void _id;
        void _createdAt;
        const sequence = loadSequence;
        void writes.enqueue(`tool:${toolId}`, () => workflowService.updateTool(toolId, recordPatch)).catch((error) => {
          if (sequence === loadSequence && get().saveState !== "saving") {
            set({ saveState: "error", saveError: error instanceof Error ? error.message : "Failed to persist tool changes" });
          }
        });
      }
    },

    deleteTool: async (toolId) => {
      await writes.settle(`tool:${toolId}`);
      try {
        // The server removes assignments transactionally. Finish pending agent edits first.
        await writes.flush("agent:");
        await workflowService.deleteTool(toolId, { removeReferences: true });
      }
      catch (error) { set({ saveError: error instanceof Error ? error.message : "Could not delete tool." }); return; }
      writes.discard(`tool:${toolId}`);
      pushHistory();
      withDefinition((draft) => {
        Object.assign(draft, removeToolNodes(draft, toolId));
      });
      set((state) => {
        const tools = state.tools.filter((t) => t.id !== toolId);
        history.clear();
        const agents = state.agents.map(agent => agent.tools.includes(toolId)
          ? { ...agent, tools: agent.tools.filter(id => id !== toolId) }
          : agent);
        return { tools, agents, issues: validateWorkflow(state.definition, agents, tools, state.skills), canUndo: false, canRedo: false };
      });
    },

    beginHistory: () => {
      pushHistory();
    },

    undo: () => {
      const previous = history.undo(get().definition);
      if (!previous) return;
      syncHistoryFlags();
      set((state) => ({
        definition: previous,
        isDirty: true,
        issues: validateWorkflow(previous, state.agents, state.tools, state.skills),
        selectedNodeIds: [],
        selectedEdgeIds: [],
      }));
    },

    redo: () => {
      const next = history.redo(get().definition);
      if (!next) return;
      syncHistoryFlags();
      set((state) => ({
        definition: next,
        isDirty: true,
        issues: validateWorkflow(next, state.agents, state.tools, state.skills),
        selectedNodeIds: [],
        selectedEdgeIds: [],
      }));
    },

    setSelection: (nodeIds, edgeIds) => {
      const { selectedNodeIds, selectedEdgeIds } = get();
      const sameNodes =
        nodeIds.length === selectedNodeIds.length &&
        nodeIds.every((id) => selectedNodeIds.includes(id));
      const sameEdges =
        edgeIds.length === selectedEdgeIds.length &&
        edgeIds.every((id) => selectedEdgeIds.includes(id));
      if (sameNodes && sameEdges) return;
      set({ selectedNodeIds: nodeIds, selectedEdgeIds: edgeIds });
    },

    selectNodeOnly: (nodeId) => {
      set({
        selectedNodeIds: nodeId ? [nodeId] : [],
        selectedEdgeIds: [],
      });
    },

    selectEdgeOnly: (edgeId) => {
      set({
        selectedEdgeIds: edgeId ? [edgeId] : [],
        selectedNodeIds: [],
      });
    },

    focusIssue: (issue) => {
      const { definition, flowHelpers } = get();
      set({ focusedIssueCode: issue.code ?? null });
      if (!issue.nodeId && !issue.edgeId) {
        set({ selectedNodeIds: [], selectedEdgeIds: [] });
        return;
      }
      if (issue.edgeId) {
        const edge = definition.edges.find((e) => e.id === issue.edgeId);
        if (edge) {
          const source = definition.nodes.find((n) => n.id === edge.source);
          const target = definition.nodes.find((n) => n.id === edge.target);
          if (source && target) {
            flowHelpers?.setCenter(
              (source.position.x + target.position.x) / 2 + 100,
              (source.position.y + target.position.y) / 2 + 40
            );
          }
        }
        set({ selectedEdgeIds: [issue.edgeId], selectedNodeIds: [] });
        return;
      }
      if (issue.nodeId) {
        const node = definition.nodes.find((n) => n.id === issue.nodeId);
        if (node) {
          flowHelpers?.setCenter(node.position.x + 110, node.position.y + 50);
        }
        set({ selectedNodeIds: [issue.nodeId], selectedEdgeIds: [] });
      }
    },

    clearSelection: () => set({ selectedNodeIds: [], selectedEdgeIds: [] }),

    hydrateDataflowOverlay: () => {
      if (typeof window === "undefined") return;
      try {
        const stored = window.sessionStorage.getItem(DATAFLOW_OVERLAY_STORAGE_KEY);
        if (stored === "true" || stored === "false") {
          set({ showDataflowOverlay: stored === "true" });
        }
      } catch {
        // Ignore storage errors.
      }
    },

    toggleDataflowOverlay: () => {
      const next = !get().showDataflowOverlay;
      persistDataflowOverlay(next);
      set({ showDataflowOverlay: next });
    },

    setDataflowOverlay: (enabled) => {
      const next = Boolean(enabled);
      persistDataflowOverlay(next);
      set({ showDataflowOverlay: next });
    },
  };
});
