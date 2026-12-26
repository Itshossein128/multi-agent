/** Studio persistence client. Entities live on the execution server; activeWorkflowId stays local. */
import { assertNoCredentials, createAgentRecord, createEmptyDefinition, createToolRecord, deserializeWorkflowDefinition, isWorkflowArchetypeValid, migrateAgentRecord, migrateSkillRecord, migrateToolRecord, migrateWorkflowToolNodes, nowIso, removeAgentNodes, removeToolNodes, serializeWorkflowDefinition, uid, type AgentDiagnostics, type AgentImpactSummary, type AgentRecord, type McpDiscoverResponse, type McpImportToolsRequest, type McpImportToolsResponse, type McpServerSummary, type SkillRecord, type ToolRecord, type WorkflowArchetypeCategory, type WorkflowArchitectCapabilities, type WorkflowArchitectCommitRequest, type WorkflowArchitectCommitResponse, type WorkflowArchitectSynthesizeRequest, type WorkflowDefinition, type WorkflowScaffoldProposal, type WorkspaceInstructionDiscoveryResult } from "@multi-agent/types";
import { starterWorkflow, type StarterSelection } from "@/lib/workflow/starters";
import { publicAgent } from "../lib/publicAgent";
import { executionApiBase, getCurrentOrgSlug } from "@/lib/orgRoute";
import { ApiRequestError, requestJson } from "./requestJson";
const ACTIVE_WORKFLOW_KEY = "agent-studio.active-workflow.v1";
const WORKSPACE_KEY = "agent-studio.workspace.v3";
const LEGACY_WORKSPACE_V2_KEY = "agent-studio.workspace.v2";
const LEGACY_WORKFLOW_KEY = "agent-studio.workflow.v1";
const LEGACY_AGENTS_KEY = "agent-studio.agents.v1";
const IMPORT_FLAG_KEY = "agent-studio.workspace-imported.v1";

interface Workspace { version: 3; activeWorkflowId: string | null; workflows: WorkflowDefinition[]; agents: AgentRecord[]; tools: ToolRecord[] }
interface WorkspaceV2 { version: 2; activeWorkflowId: string | null; workflows: WorkflowDefinition[]; agents: AgentRecord[] }

type BrowserStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface WorkflowServiceDependencies {
  /** Injectable only to make browser-client contract tests hermetic. */
  fetch?: typeof fetch;
  storage?: BrowserStorage;
  apiUrl?: string;
}

function upgradeFromV2(v2: WorkspaceV2): Workspace {
  const tools: ToolRecord[] = [];
  const workflows = v2.workflows.map((workflow) => {
    const { definition, newTools } = migrateWorkflowToolNodes(workflow, tools);
    tools.push(...newTools);
    return definition;
  });
  return { version: 3, activeWorkflowId: v2.activeWorkflowId, workflows, agents: v2.agents, tools };
}

function readLegacyWorkspace(storage: BrowserStorage | undefined): Workspace | null {
  if (!storage) return null;
  const raw = storage.getItem(WORKSPACE_KEY);
  if (raw) {
    const workspace = JSON.parse(raw) as Workspace;
    if (workspace.version !== 3 || !Array.isArray(workspace.agents) || !Array.isArray(workspace.workflows) || !Array.isArray(workspace.tools)) return null;
    assertNoCredentials(workspace);
    return workspace;
  }
  const rawV2 = storage.getItem(LEGACY_WORKSPACE_V2_KEY);
  if (rawV2) return upgradeFromV2(JSON.parse(rawV2) as WorkspaceV2);
  const oldWorkflow = storage.getItem(LEGACY_WORKFLOW_KEY);
  const oldAgents = storage.getItem(LEGACY_AGENTS_KEY);
  if (!oldWorkflow && !oldAgents) return null;
  const workflow = oldWorkflow ? JSON.parse(oldWorkflow) as WorkflowDefinition : null;
  const agents = oldAgents ? (JSON.parse(oldAgents) as unknown[]).map(publicAgent) : [];
  const tools: ToolRecord[] = [];
  const migratedWorkflow = workflow ? migrateWorkflowToolNodes(workflow, tools) : null;
  if (migratedWorkflow) tools.push(...migratedWorkflow.newTools);
  return { version: 3, activeWorkflowId: migratedWorkflow?.definition.id ?? null, workflows: migratedWorkflow ? [migratedWorkflow.definition] : [], agents, tools };
}

/**
 * Only a genuine server 404 means "this resource does not exist". Transport,
 * authentication, and server failures must surface to the caller so the UI can
 * offer a retry instead of presenting a missing resource.
 */
function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 404;
}

export interface CreateAgentInput {
  name?: string;
  description?: string;
  systemPrompt?: string;
  model?: string;
  provider?: string;
  backend?: AgentRecord["backend"];
  executionMode?: AgentRecord["executionMode"];
  maxToolSteps?: number;
  tools?: string[];
  skills?: string[];
  enabled?: boolean;
}

export interface SkillUsageSummary {
  agents: Array<{ id: string; name: string }>;
  workflows: Array<{ id: string; name: string; nodeIds: string[] }>;
}

export interface SkillDetailPayload {
  skill: SkillRecord;
  usage: SkillUsageSummary;
}

export interface CreateSkillInput {
  slug: string;
  name: string;
  description: string;
  instructions: string;
  tags?: string[];
  recommendedToolIds?: string[];
  enabled?: boolean;
  metadata?: Record<string, string | number | boolean>;
}

/**
 * Creates a Studio client. The application uses the default instance below;
 * injected transports/storage let tests exercise the exact HTTP contract with
 * an isolated in-memory router rather than a process running on localhost.
 */
export function createWorkflowService(dependencies: WorkflowServiceDependencies = {}) {
  const fetchImpl = dependencies.fetch ?? globalThis.fetch;
  const storage = () => dependencies.storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
  let importPromise: Promise<void> | null = null;
  const activeKey = () => {
    const slug = getCurrentOrgSlug();
    return slug ? `${ACTIVE_WORKFLOW_KEY}:${slug}` : ACTIVE_WORKFLOW_KEY;
  };

  function request<T>(path: string, init?: RequestInit): Promise<T> {
    const apiUrl = dependencies.apiUrl ?? executionApiBase();
    return requestJson<T>(path, init, { apiUrl: `${apiUrl}/studio`, fetchImpl });
  }

  async function ensureImported(): Promise<void> {
    const currentStorage = storage();
    if (!currentStorage || currentStorage.getItem(IMPORT_FLAG_KEY) === "1") return;
    if (!importPromise) {
      importPromise = (async () => {
        const legacy = readLegacyWorkspace(currentStorage);
        if (legacy && (legacy.workflows.length || legacy.agents.length || legacy.tools.length)) {
          await request("/workspace/import", { method: "POST", body: JSON.stringify({ workflows: legacy.workflows, agents: legacy.agents, tools: legacy.tools }) });
          if (legacy.activeWorkflowId) currentStorage.setItem(activeKey(), legacy.activeWorkflowId);
        }
        currentStorage.setItem(IMPORT_FLAG_KEY, "1");
        currentStorage.removeItem(WORKSPACE_KEY);
        currentStorage.removeItem(LEGACY_WORKSPACE_V2_KEY);
        currentStorage.removeItem(LEGACY_WORKFLOW_KEY);
        currentStorage.removeItem(LEGACY_AGENTS_KEY);
      })().catch((error) => { importPromise = null; throw error; });
    }
    await importPromise;
  }

  const getActiveWorkflowId = (key = activeKey()) => storage()?.getItem(key) ?? null;
  const setActiveWorkflowId = (id: string | null, key = activeKey()) => {
    const currentStorage = storage();
    if (!currentStorage) return;
    if (id) currentStorage.setItem(key, id); else currentStorage.removeItem(key);
  };

  return {
    async getAgent(agentId: string): Promise<AgentRecord | null> {
      await ensureImported();
      try {
        const agent = await request<AgentRecord>(`/agents/${encodeURIComponent(agentId)}`);
        return publicAgent(agent);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async listAgents(): Promise<AgentRecord[]> {
      await ensureImported();
      return (await request<AgentRecord[]>("/agents")).map(publicAgent);
    },
    async getAgentDiagnostics(agentId: string): Promise<AgentDiagnostics> {
      await ensureImported();
      return request<AgentDiagnostics>(`/agents/${encodeURIComponent(agentId)}/diagnostics`);
    },
    async getAgentImpact(agentId: string): Promise<AgentImpactSummary> {
      await ensureImported();
      return request<AgentImpactSummary>(`/agents/${encodeURIComponent(agentId)}/impact`);
    },
    async getArchitectCapabilities(): Promise<WorkflowArchitectCapabilities> {
      await ensureImported();
      return request<WorkflowArchitectCapabilities>("/workflows/architect/capabilities");
    },
    async synthesizeWorkflowScaffold(payload: WorkflowArchitectSynthesizeRequest): Promise<WorkflowScaffoldProposal> {
      await ensureImported();
      assertNoCredentials(payload);
      return request<WorkflowScaffoldProposal>("/workflows/architect/synthesize", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    async commitWorkflowScaffold(
      payload: WorkflowArchitectCommitRequest,
      options?: { idempotencyKey?: string },
    ): Promise<WorkflowArchitectCommitResponse> {
      const key = activeKey();
      await ensureImported();
      if (key !== activeKey()) throw new Error("Organization changed. Reopen the workflow.");
      assertNoCredentials(payload);
      const idempotencyKey = options?.idempotencyKey ?? crypto.randomUUID();
      const response = await request<WorkflowArchitectCommitResponse>("/workflows/architect/commit", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          ...payload,
          workflow: serializeWorkflowDefinition(payload.workflow),
        }),
      });
      const workflow = deserializeWorkflowDefinition(response.workflow);
      setActiveWorkflowId(workflow.id, key);
      return {
        workflow,
        createdAgents: response.createdAgents.map(publicAgent),
      };
    },
    async listWorkflows(): Promise<WorkflowDefinition[]> {
      await ensureImported();
      const workflows = await request<unknown[]>("/workflows");
      return workflows.map(deserializeWorkflowDefinition);
    },
    async getWorkflow(workflowId?: string): Promise<WorkflowDefinition | null> {
      const key = activeKey();
      await ensureImported();
      if (key !== activeKey()) throw new Error("Organization changed. Reopen the workflow.");
      const loadFirst = async () => {
        const workflows = await request<unknown[]>("/workflows");
        const first = workflows[0] ? deserializeWorkflowDefinition(workflows[0]) : null;
        setActiveWorkflowId(first?.id ?? null, key);
        return first;
      };
      const id = workflowId ?? getActiveWorkflowId(key);
      if (!id) {
        return loadFirst();
      }
      try {
        return deserializeWorkflowDefinition(await request(`/workflows/${encodeURIComponent(id)}`));
      } catch (error) {
        if (isNotFound(error)) {
          if (!workflowId) {
            setActiveWorkflowId(null, key);
            return loadFirst();
          }
          return null;
        }
        throw error;
      }
    },
    async saveWorkflow(definition: WorkflowDefinition): Promise<WorkflowDefinition> {
      const key = activeKey();
      await ensureImported();
      if (key !== activeKey()) throw new Error("Organization changed. Reopen the workflow.");
      assertNoCredentials(definition);
      assertArchetypeConsistent(definition);
      const stamped = { ...definition, updatedAt: nowIso() };
      const saved = deserializeWorkflowDefinition(await request<unknown>(`/workflows/${encodeURIComponent(stamped.id)}`, { method: "PUT", body: JSON.stringify(serializeWorkflowDefinition(stamped)) }));
      setActiveWorkflowId(saved.id, key);
      return saved;
    },
    async createWorkflow(name = "Untitled Workflow", archetype?: WorkflowArchetypeCategory, starter?: StarterSelection): Promise<WorkflowDefinition> {
      const key = activeKey();
      await ensureImported();
      if (key !== activeKey()) throw new Error("Organization changed. Reopen the workflow.");
      const trimmed = name.trim();
      if (trimmed.length < 1 || trimmed.length > 200) {
        throw new Error("Workflow name must be 1-200 characters.");
      }
      if (archetype !== undefined && !isWorkflowArchetypeValid(archetype)) {
        throw new Error("Workflow archetype must match archetypeConfig.category");
      }
      const body = starter ? { workflow: starterWorkflow(trimmed, starter, archetype) } : archetype ? { name: trimmed, archetype } : { name: trimmed };
      assertNoCredentials(body);
      const created = await request<WorkflowDefinition>("/workflows", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setActiveWorkflowId(created.id, key);
      return created;
    },
    async deleteWorkflow(id: string): Promise<void> {
      const key = activeKey();
      await ensureImported();
      if (key !== activeKey()) throw new Error("Organization changed. Reopen the workflow.");
      await request(`/workflows/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (getActiveWorkflowId(key) === id) setActiveWorkflowId(null, key);
    },
    async createAgent(input?: CreateAgentInput, options?: { idempotencyKey?: string }): Promise<AgentRecord> {
      await ensureImported();
      assertNoCredentials(input);
      const idempotencyKey = options?.idempotencyKey ?? crypto.randomUUID();
      const init = { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: JSON.stringify(input ?? {}) };
      const send = () => request<AgentRecord>("/agents", init);
      const agent = await send().catch((error: unknown) => {
        if (!(error instanceof TypeError)) throw error;
        return send();
      });
      return publicAgent(agent);
    },
    async duplicateAgent(agentId: string): Promise<AgentRecord> {
      await ensureImported();
      return publicAgent(await request<AgentRecord>(`/agents/${encodeURIComponent(agentId)}/duplicate`, { method: "POST", body: "{}" }));
    },
    async updateAgent(agentId: string, patch: Partial<Omit<AgentRecord, "id" | "createdAt">>): Promise<AgentRecord> {
      await ensureImported();
      assertNoCredentials(patch);
      return publicAgent(await request<AgentRecord>(`/agents/${encodeURIComponent(agentId)}`, { method: "PATCH", body: JSON.stringify(patch) }));
    },
    async deleteAgent(agentId: string, options?: { removeReferences?: boolean }): Promise<void> {
      await ensureImported();
      const query = options?.removeReferences ? "?removeReferences=true" : "";
      await request(`/agents/${encodeURIComponent(agentId)}${query}`, { method: "DELETE" });
    },

    async getTool(toolId: string): Promise<ToolRecord | null> {
      await ensureImported();
      try { return await request(`/tools/${encodeURIComponent(toolId)}`); }
      catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async listTools(): Promise<ToolRecord[]> {
      await ensureImported();
      return request("/tools");
    },
    async createTool(input?: Parameters<typeof createToolRecord>[0]): Promise<ToolRecord> {
      await ensureImported();
      assertNoCredentials(input);
      return request("/tools", { method: "POST", body: JSON.stringify(input ?? {}) });
    },
    async duplicateTool(toolId: string): Promise<ToolRecord> {
      await ensureImported();
      return request(`/tools/${encodeURIComponent(toolId)}/duplicate`, { method: "POST", body: "{}" });
    },
    async updateTool(toolId: string, patch: Partial<Omit<ToolRecord, "id" | "createdAt">>): Promise<ToolRecord> {
      await ensureImported();
      assertNoCredentials(patch);
      return request(`/tools/${encodeURIComponent(toolId)}`, { method: "PATCH", body: JSON.stringify(patch) });
    },
    async deleteTool(toolId: string, options?: { removeReferences?: boolean }): Promise<void> {
      await ensureImported();
      const query = options?.removeReferences ? "?removeReferences=true" : "";
      await request(`/tools/${encodeURIComponent(toolId)}${query}`, { method: "DELETE" });
    },
    async listSkills(): Promise<SkillRecord[]> {
      await ensureImported();
      const data = await request<{ skills: SkillRecord[] } | SkillRecord[]>("/skills");
      const raw = Array.isArray(data) ? data : data.skills ?? [];
      return raw.map(migrateSkillRecord);
    },
    async getSkill(skillId: string): Promise<SkillDetailPayload | null> {
      await ensureImported();
      try {
        const data = await request<{ skill: SkillRecord; usage: SkillUsageSummary }>(
          `/skills/${encodeURIComponent(skillId)}`,
        );
        return { skill: migrateSkillRecord(data.skill), usage: data.usage };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async createSkill(input: CreateSkillInput): Promise<SkillRecord> {
      await ensureImported();
      assertNoCredentials(input);
      const data = await request<{ skill: SkillRecord }>("/skills", {
        method: "POST",
        body: JSON.stringify(input),
      });
      return migrateSkillRecord(data.skill);
    },
    async updateSkill(skillId: string, patch: Partial<CreateSkillInput>): Promise<SkillRecord> {
      await ensureImported();
      assertNoCredentials(patch);
      const data = await request<{ skill: SkillRecord }>(`/skills/${encodeURIComponent(skillId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      return migrateSkillRecord(data.skill);
    },
    async deleteSkill(skillId: string, options?: { removeReferences?: boolean }): Promise<void> {
      await ensureImported();
      const query = options?.removeReferences ? "?removeReferences=true" : "";
      await request(`/skills/${encodeURIComponent(skillId)}${query}`, { method: "DELETE" });
    },
    async getAgentWorkspaceInstructions(agentId: string): Promise<WorkspaceInstructionDiscoveryResult> {
      await ensureImported();
      return request<WorkspaceInstructionDiscoveryResult>(
        `/agents/${encodeURIComponent(agentId)}/workspace-instructions`,
      );
    },
    async listMcpServers(): Promise<{ servers: McpServerSummary[] }> {
      await ensureImported();
      return request<{ servers: McpServerSummary[] }>("/mcp/servers");
    },
    async discoverMcpServerTools(alias: string): Promise<McpDiscoverResponse> {
      await ensureImported();
      return request<McpDiscoverResponse>(`/mcp/servers/${encodeURIComponent(alias)}/discover`, {
        method: "POST",
        body: "{}",
      });
    },
    async importMcpServerTools(alias: string, payload: McpImportToolsRequest): Promise<McpImportToolsResponse> {
      await ensureImported();
      assertNoCredentials(payload);
      return request<McpImportToolsResponse>(`/mcp/servers/${encodeURIComponent(alias)}/import`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    async importWorkspace(workspace: { workflows?: WorkflowDefinition[]; agents?: AgentRecord[]; tools?: ToolRecord[] }): Promise<void> {
      const key = activeKey();
      await ensureImported();
      if (key !== activeKey()) throw new Error("Organization changed. Reopen the workflow.");
      assertNoCredentials(workspace);
      await request("/workspace/import", {
        method: "POST",
        body: JSON.stringify({
          workflows: (workspace.workflows ?? []).map(serializeWorkflowDefinition),
          agents: workspace.agents ?? [],
          tools: workspace.tools ?? [],
        }),
      });
      const firstWorkflowId = workspace.workflows?.[0]?.id;
      if (firstWorkflowId) setActiveWorkflowId(firstWorkflowId, key);
    },
  };
}

export const workflowService = createWorkflowService();

export function assertArchetypeConsistent(definition: {
  archetype?: WorkflowDefinition["archetype"];
  archetypeConfig?: WorkflowDefinition["archetypeConfig"];
}): void {
  const category = definition.archetypeConfig?.category;
  if (definition.archetype !== undefined && category !== undefined && definition.archetype !== category) {
    throw new Error("Workflow archetype must match archetypeConfig.category");
  }
  if (definition.archetype !== undefined && !isWorkflowArchetypeValid(definition.archetype)) {
    throw new Error("Workflow archetype must match archetypeConfig.category");
  }
  if (category !== undefined && !isWorkflowArchetypeValid(category)) {
    throw new Error("Workflow archetype must match archetypeConfig.category");
  }
}

export function findUnreferencedAgentIds(definition: WorkflowDefinition, agents: AgentRecord[]): string[] {
  const referenced = new Set(definition.nodes.filter((node) => node.type === "agent").map((node) => (node.config as { agentId?: string }).agentId));
  return agents.filter((agent) => !referenced.has(agent.id)).map((agent) => agent.id);
}

export function findToolUsages(toolId: string, agents: AgentRecord[], workflows: WorkflowDefinition[]) {
  const assignedAgents = agents.filter((agent) => agent.tools.includes(toolId));
  const nodeUsages = workflows.flatMap((workflow) =>
    workflow.nodes
      .filter((node) => node.type === "tool" && (node.config as { toolId?: string | null }).toolId === toolId)
      .map((node) => ({ workflow, node }))
  );
  return { assignedAgents, nodeUsages };
}

export { uid as generateId, createAgentRecord, createEmptyDefinition, createToolRecord, migrateAgentRecord, migrateToolRecord, removeAgentNodes, removeToolNodes };
