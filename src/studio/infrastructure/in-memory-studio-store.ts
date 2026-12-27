import {
  nowIso,
  uid,
  type AgentRecord,
  type SkillRecord,
  type ToolRecord,
  type WorkflowDefinition,
  type TaskComment,
  type TriggerEvent,
  type TriggerEventStatus,
  type RoutineRecord,
  type RoutineHistoryRecord,
  type WebhookTriggerRecord,
  type WebhookDeliveryRecord,
  type AgentHeartbeatSettings,
} from "@multi-agent/types";
import type {
  AcceptWebhookDeliveryParams,
  AcceptWebhookDeliveryResult,
  OrganizationAuditEntry,
  OrganizationMembership,
  OrganizationProfile,
  OrganizationStatus,
  ProjectRepository,
  UpdateOrganizationProfileInput,
  StudioEntityStatusFilter,
  StudioPrincipal,
  StudioProject,
  StudioStore,
  StudioTaskWriteOptions,
  StudioToolReceiptKey,
  StudioToolReceipt,
  StudioToolReference,
  StudioTask,
  StudioWorkspace,
  StudioWorkspaceImport,
  WorkspaceRepositoryMembership,
  WorkspaceRepositoryState,
} from "../contracts";
import { prepareInMemoryCommit } from "./in-memory-transaction";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isReservedStudioCallName, studioOperation } from "../../tools/studioToolCatalog";
import type { StudioToolPolicy } from "../../tools/studioToolContracts";

function slugifyOrganizationName(name: string, fallbackId: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  if (base) return base;
  return fallbackId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "org";
}

function membershipKey(organizationId: string, userId: string): string {
  return `${organizationId}:${userId}`;
}

function matchesStatus(status: StudioProject["status"], filter: StudioEntityStatusFilter = "active"): boolean {
  if (filter === "all") return true;
  return status === filter;
}

function workspaceRepoMembershipKey(workspaceId: string, repoId: string): string {
  return `${workspaceId}:${repoId}`;
}

function workspaceRepoStateKey(
  tenantId: string,
  projectId: string,
  workspaceId: string | null | undefined,
  repoId: string,
): string {
  return `${tenantId}|${projectId}|${workspaceId ?? ""}|${repoId}`;
}

function receiptMemoryKey(key: StudioToolReceiptKey): string {
  return JSON.stringify([key.tenantId, key.subjectKind, key.subjectId, key.operation, key.requestId]);
}

export class InMemoryStudioStore implements StudioStore {
  private builtInTools: readonly ToolRecord[] = [];
  private builtInSkills: readonly SkillRecord[] = [];
  private studioToolPolicies = new Map<string, StudioToolPolicy>();
  private studioToolReceipts = new Map<string, StudioToolReceipt>();
  private studioTaskAliases = new Map<string, string>();
  private readonly organizationLocks = new Map<string, Promise<void>>();
  private workflows = new Map<string, WorkflowDefinition>();
  private agents = new Map<string, AgentRecord>();
  private tools = new Map<string, ToolRecord>();
  private skills = new Map<string, SkillRecord>();
  private tasks = new Map<string, StudioTask>();
  private projects = new Map<string, StudioProject>();
  private workspaces = new Map<string, StudioWorkspace>();
  private organizations = new Map<string, OrganizationProfile>();
  private memberships = new Map<string, OrganizationMembership>();
  private organizationAudit = new Map<string, OrganizationAuditEntry>();
  private userLastOrganization = new Map<string, string | null>();
  private projectRepositories = new Map<string, ProjectRepository>();
  private workspaceRepositories = new Map<string, WorkspaceRepositoryMembership>(); // key: `${workspaceId}:${repoId}`
  private workspaceRepoStates = new Map<string, WorkspaceRepositoryState>(); // key: `${tenantId}|${projectId}|${workspaceId??''}|${repoId}`

  // Feature 005 stores
  private comments = new Map<string, TaskComment>();
  private triggerEvents = new Map<string, TriggerEvent>();
  private routines = new Map<string, RoutineRecord>();
  private routineHistory = new Map<string, RoutineHistoryRecord>();
  private webhookTriggers = new Map<string, WebhookTriggerRecord>();
  private webhookDeliveries = new Map<string, WebhookDeliveryRecord>();
  private heartbeats = new Map<string, AgentHeartbeatSettings>(); // key: `${tenantId}:${agentId}`
  private busyAgents = new Set<string>(); // key: `${tenantId}:${agentId}`
  private deletedOrganizations = new Set<string>();

  private transactionState() {
    return {
      workflows: this.workflows, agents: this.agents, tools: this.tools, skills: this.skills, tasks: this.tasks,
      projects: this.projects, workspaces: this.workspaces, organizations: this.organizations,
      memberships: this.memberships, organizationAudit: this.organizationAudit,
      userLastOrganization: this.userLastOrganization,
      projectRepositories: this.projectRepositories, workspaceRepositories: this.workspaceRepositories,
      workspaceRepoStates: this.workspaceRepoStates, comments: this.comments, triggerEvents: this.triggerEvents,
      routines: this.routines, routineHistory: this.routineHistory, webhookTriggers: this.webhookTriggers,
      webhookDeliveries: this.webhookDeliveries, heartbeats: this.heartbeats, busyAgents: this.busyAgents,
      deletedOrganizations: this.deletedOrganizations,
      studioToolPolicies: this.studioToolPolicies, studioToolReceipts: this.studioToolReceipts,
      studioTaskAliases: this.studioTaskAliases,
    };
  }

  async transaction<T>(operation: (store: StudioStore) => Promise<T>, commitParticipant?: () => void): Promise<T> {
    const before = structuredClone(this.transactionState());
    // Preserve subclass behavior and instance overrides while isolating all persisted collections.
    const staged: InMemoryStudioStore = Object.assign(Object.create(Object.getPrototypeOf(this)), this, structuredClone(before));
    const result = await operation(staged);
    const commit = prepareInMemoryCommit(this.transactionState(), before, staged.transactionState());
    // Both validation and participant commit are synchronous; nothing can interleave here.
    commitParticipant?.();
    commit();
    return result;
  }

  setStudioToolCatalog(tools: readonly ToolRecord[]): void {
    this.builtInTools = tools;
  }

  setStudioSkillCatalog(skills: readonly SkillRecord[]): void {
    this.builtInSkills = skills;
  }

  async getStudioToolPolicy(tenantId: string, agentId: string): Promise<StudioToolPolicy | null> {
    return structuredClone(this.studioToolPolicies.get(JSON.stringify([tenantId, agentId])) ?? null);
  }

  private assertActiveOrganization(tenantId: string): void {
    if (this.deletedOrganizations.has(tenantId)) {
      throw new Error(`Organization ${tenantId} does not exist or has been deleted`);
    }
    const org = this.organizations.get(tenantId);
    if (org && org.status !== "active") {
      throw new Error(`Organization ${tenantId} is not active (${org.status})`);
    }
  }

  async putStudioToolPolicy(policy: StudioToolPolicy, expectedVersion: number): Promise<boolean> {
    this.assertActiveOrganization(policy.tenantId);
    const agent = this.agents.get(policy.agentId);
    if (!agent || agent.tenantId !== policy.tenantId) {
      throw new Error("Foreign key violation: agent does not exist in organization");
    }
    const key = JSON.stringify([policy.tenantId, policy.agentId]);
    if ((this.studioToolPolicies.get(key)?.version ?? 0) !== expectedVersion) return false;
    this.studioToolPolicies.set(key, structuredClone(policy));
    return true;
  }

  async claimStudioToolReceipt(key: StudioToolReceiptKey, fingerprint: string): Promise<boolean> {
    this.assertActiveOrganization(key.tenantId);
    const id = receiptMemoryKey(key);
    if (this.studioToolReceipts.has(id)) return false;
    this.studioToolReceipts.set(id, { fingerprint, data: null, references: [] });
    return true;
  }

  async getStudioToolReceipt(key: StudioToolReceiptKey): Promise<StudioToolReceipt | null> {
    return structuredClone(this.studioToolReceipts.get(receiptMemoryKey(key)) ?? null);
  }

  async completeStudioToolReceipt(key: StudioToolReceiptKey, data: Record<string, unknown>, references: StudioToolReference[]): Promise<void> {
    const id = receiptMemoryKey(key);
    const pending = this.studioToolReceipts.get(id);
    if (!pending || pending.data !== null) throw new Error("Missing mutation reservation");
    this.studioToolReceipts.set(id, structuredClone({ ...pending, data, references }));
  }

  async getStudioTaskAlias(tenantId: string, alias: string): Promise<string | null> {
    return this.studioTaskAliases.get(JSON.stringify([tenantId, alias])) ?? null;
  }

  async insertStudioTaskAlias(tenantId: string, alias: string, taskId: string): Promise<boolean> {
    this.assertActiveOrganization(tenantId);
    const key = JSON.stringify([tenantId, alias]);
    if (this.studioTaskAliases.has(key)) return false;
    this.studioTaskAliases.set(key, taskId);
    return true;
  }

  async lockTaskRows(_ids: readonly string[], _principal: StudioPrincipal): Promise<void> {
    // The staging transaction validates every changed row at commit.
  }

  async listWorkflows(principal?: StudioPrincipal) {
    return [...this.workflows.values()]
      .filter((wf) => {
        if (!principal) return true;
        const isSystem = principal.principalKind === "service" && principal.allowOwnershipBypass !== false;
        return Boolean(wf.tenantId && wf.tenantId === principal.tenantId && (isSystem || !wf.ownerId || wf.ownerId === principal.userId));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getWorkflow(id: string, principal?: StudioPrincipal) {
    const wf = this.workflows.get(id);
    if (!wf) return null;
    if (principal) {
      const isSystem = principal.principalKind === "service" && principal.allowOwnershipBypass !== false;
      if (!wf.tenantId || wf.tenantId !== principal.tenantId) return null;
      if (!isSystem && wf.ownerId && wf.ownerId !== principal.userId) return null;
    }
    return structuredClone(wf);
  }

  private assertWriteIdentity(
    existing: { tenantId?: string | null; ownerId?: string | null; isSystem?: boolean } | undefined,
    record: { tenantId?: string | null; ownerId?: string | null; isSystem?: boolean },
    principal?: StudioPrincipal,
    personal = false,
  ): void {
    const tenantId = principal?.tenantId ?? record.tenantId;
    if (tenantId && !record.isSystem) {
      if (this.deletedOrganizations.has(tenantId)) {
        throw new Error(`Organization ${tenantId} does not exist or has been deleted`);
      }
      const org = this.organizations.get(tenantId);
      if (org && org.status !== "active") {
        throw new Error(`Organization ${tenantId} is not active (${org.status})`);
      }
    }
    if (!existing) return;
    if ((existing.tenantId ?? null) !== (principal?.tenantId ?? record.tenantId ?? null)) throw new Error("Access denied to resource");
    if (!principal && ((personal && (existing.ownerId ?? null) !== (record.ownerId ?? null)) || Boolean(existing.isSystem) !== Boolean(record.isSystem))) {
      throw new Error("Access denied to resource");
    }
  }

  async saveWorkflow(definition: WorkflowDefinition, principal?: StudioPrincipal) {
    this.assertWriteIdentity(this.workflows.get(definition.id), definition, principal, true);
    if (principal) {
      const existing = this.workflows.get(definition.id);
      if (existing && (!existing.tenantId || !existing.ownerId || existing.tenantId !== principal.tenantId || existing.ownerId !== principal.userId)) {
        throw new Error("Access denied to workflow");
      }
      definition = { ...definition, ownerId: principal.userId, tenantId: principal.tenantId };
    }
    this.workflows.set(definition.id, structuredClone(definition));
    return structuredClone(definition);
  }

  async deleteWorkflow(id: string, principal?: StudioPrincipal) {
    if (principal) {
      const existing = this.workflows.get(id);
      if (existing && (!existing.tenantId || !existing.ownerId || existing.tenantId !== principal.tenantId || existing.ownerId !== principal.userId)) {
        throw new Error("Access denied to workflow");
      }
    }
    this.workflows.delete(id);
  }

  async listAgents(principal?: StudioPrincipal) {
    return [...this.agents.values()]
      .filter((agent) => {
        if (!principal) return true;
        if (agent.isSystem) return true;
        const isSystem = principal.principalKind === "service" && principal.allowOwnershipBypass !== false;
        return Boolean(agent.tenantId && agent.tenantId === principal.tenantId && (isSystem || !agent.ownerId || agent.ownerId === principal.userId));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getAgent(id: string, principal?: StudioPrincipal) {
    const agent = this.agents.get(id);
    if (!agent) return null;
    if (principal) {
      if (agent.isSystem) return structuredClone(agent);
      if (!agent.tenantId || agent.tenantId !== principal.tenantId) return null;
      const isSystem = principal.principalKind === "service" && principal.allowOwnershipBypass !== false;
      if (!isSystem && agent.ownerId && agent.ownerId !== principal.userId) return null;
    }
    return structuredClone(agent);
  }

  async saveAgent(agent: AgentRecord, principal?: StudioPrincipal) {
    this.assertWriteIdentity(this.agents.get(agent.id), agent, principal, true);
    if (principal) {
      const existing = this.agents.get(agent.id);
      let targetOwnerId: string | undefined = principal.userId;
      if (existing) {
        if (existing.isSystem) throw new Error("Cannot modify system agent");
        if (!existing.tenantId || existing.tenantId !== principal.tenantId || (existing.ownerId && existing.ownerId !== principal.userId)) {
          throw new Error("Access denied to agent");
        }
        targetOwnerId = existing.ownerId ? existing.ownerId : undefined;
      }
      agent = { ...agent, ownerId: targetOwnerId, tenantId: principal.tenantId, isSystem: false };
    }
    this.agents.set(agent.id, structuredClone(agent));
    return structuredClone(agent);
  }

  async insertAgent(agent: AgentRecord, principal: StudioPrincipal): Promise<AgentRecord> {
    if (this.agents.has(agent.id)) throw new Error("REQUEST_CONFLICT");
    return this.saveAgent(agent, principal);
  }

  async deleteAgent(id: string, principal?: StudioPrincipal) {
    if (principal) {
      const existing = this.agents.get(id);
      if (existing) {
        if (existing.isSystem) throw new Error("Cannot delete system agent");
        if (!existing.tenantId || existing.tenantId !== principal.tenantId || (existing.ownerId && existing.ownerId !== principal.userId)) {
          throw new Error("Access denied to agent");
        }
      }
    }
    const tenantId = this.agents.get(id)?.tenantId;
    if (tenantId) this.studioToolPolicies.delete(JSON.stringify([tenantId, id]));
    this.agents.delete(id);
  }

  async listTools(principal?: StudioPrincipal) {
    const visible = [...this.tools.values()]
      .filter((tool) => {
        if (!principal) return true;
        if (tool.isSystem) return true;
        const allowBypass = principal.principalKind === "service" && principal.allowOwnershipBypass !== false;
        return Boolean(tool.tenantId && tool.tenantId === principal.tenantId && (!tool.ownerId || tool.ownerId === principal.userId || allowBypass));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return [...structuredClone(this.builtInTools), ...visible];
  }

  async getTool(id: string, principal?: StudioPrincipal) {
    const tool = this.builtInTools.find((tool) => tool.id === id) ?? this.tools.get(id);
    if (!tool) return null;
    if (principal) {
      if (tool.isSystem) return structuredClone(tool);
      if (!tool.tenantId || tool.tenantId !== principal.tenantId) return null;
      const allowBypass = principal.principalKind === "service" && principal.allowOwnershipBypass !== false;
      if (tool.ownerId && tool.ownerId !== principal.userId && !allowBypass) return null;
    }
    return structuredClone(tool);
  }

  async saveTool(tool: ToolRecord, principal?: StudioPrincipal) {
    if (studioOperation(tool.id) || isReservedStudioCallName(tool.name)) throw new Error("Reserved Studio tool");
    this.assertWriteIdentity(this.tools.get(tool.id), tool, principal, true);
    if (principal) {
      const existing = this.tools.get(tool.id);
      let targetOwnerId: string | undefined = principal.userId;
      if (existing) {
        if (existing.isSystem) throw new Error("Cannot modify system tool");
        if (!existing.tenantId || existing.tenantId !== principal.tenantId || (existing.ownerId && existing.ownerId !== principal.userId)) {
          throw new Error("Access denied to tool");
        }
        targetOwnerId = existing.ownerId ? existing.ownerId : undefined;
      }
      tool = { ...tool, ownerId: targetOwnerId, tenantId: principal.tenantId, isSystem: false };
    }
    this.tools.set(tool.id, structuredClone(tool));
    return structuredClone(tool);
  }

  async deleteTool(id: string, principal?: StudioPrincipal) {
    if (principal) {
      const existing = this.tools.get(id);
      if (existing) {
        if (existing.isSystem) throw new Error("Cannot delete system tool");
        if (!existing.tenantId || existing.tenantId !== principal.tenantId || (existing.ownerId && existing.ownerId !== principal.userId)) {
          throw new Error("Access denied to tool");
        }
      }
    }
    this.tools.delete(id);
  }

  async listSkills(principal?: StudioPrincipal): Promise<SkillRecord[]> {
    const persisted = [...this.skills.values()]
      .filter((skill) => {
        if (!principal) return true;
        if (skill.isSystem) return true;
        return Boolean(skill.tenantId && skill.tenantId === principal.tenantId);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map((skill) => structuredClone(skill));
    const persistedIds = new Set(persisted.map((skill) => skill.id));
    const builtIns = this.builtInSkills
      .filter((skill) => !persistedIds.has(skill.id))
      .map((skill) => structuredClone(skill));
    return [...persisted, ...builtIns];
  }

  async getSkill(id: string, principal?: StudioPrincipal): Promise<SkillRecord | undefined> {
    const builtIn = this.builtInSkills.find((item) => item.id === id);
    if (builtIn) return structuredClone(builtIn);
    const skill = this.skills.get(id);
    if (!skill) return undefined;
    if (principal) {
      if (skill.isSystem) return structuredClone(skill);
      if (!skill.tenantId || skill.tenantId !== principal.tenantId) return undefined;
    }
    return structuredClone(skill);
  }

  async getSkillBySlug(slug: string, principal?: StudioPrincipal): Promise<SkillRecord | undefined> {
    const normalized = slug.trim().toLowerCase();
    const candidates = [...this.skills.values(), ...this.builtInSkills].filter((skill) => {
      if (skill.slug !== normalized) return false;
      if (!principal) return true;
      return Boolean(skill.isSystem || (skill.tenantId && skill.tenantId === principal.tenantId));
    });
    // Prefer tenant skill over system skill when both exist.
    const match = candidates.find((s) => !s.isSystem) ?? candidates[0];
    return match ? structuredClone(match) : undefined;
  }

  async saveSkill(skill: SkillRecord, principal?: StudioPrincipal): Promise<SkillRecord> {
    if (this.builtInSkills.some((item) => item.id === skill.id)) {
      throw new Error("Cannot modify system skill");
    }
    const existing = this.skills.get(skill.id);
    this.assertWriteIdentity(existing, skill, principal, true);
    let nextSkill = structuredClone(skill);
    if (principal) {
      this.assertActiveOrganization(principal.tenantId);
      let targetOwnerId: string | undefined = principal.userId;
      if (existing) {
        if (existing.isSystem) throw new Error("Cannot modify system skill");
        if (!existing.tenantId || existing.tenantId !== principal.tenantId) {
          throw new Error("Access denied to skill");
        }
        targetOwnerId = existing.ownerId ? existing.ownerId : undefined;
      }
      nextSkill = { ...nextSkill, ownerId: targetOwnerId, tenantId: principal.tenantId, isSystem: false };
    } else if (nextSkill.tenantId) {
      this.assertActiveOrganization(nextSkill.tenantId);
    }

    const normalizedSlug = nextSkill.slug.trim().toLowerCase();
    for (const other of [...this.skills.values(), ...this.builtInSkills]) {
      if (other.id === nextSkill.id) continue;
      if (other.slug !== normalizedSlug) continue;
      if (nextSkill.isSystem && other.isSystem) {
        throw new Error(`A system skill with slug "${normalizedSlug}" already exists.`);
      }
      if (!nextSkill.isSystem && !other.isSystem && other.tenantId === nextSkill.tenantId) {
        throw new Error(`A skill with slug "${normalizedSlug}" already exists in this organization.`);
      }
    }
    nextSkill.slug = normalizedSlug;
    this.skills.set(nextSkill.id, structuredClone(nextSkill));
    return structuredClone(nextSkill);
  }

  async deleteSkill(id: string, principal?: StudioPrincipal): Promise<boolean> {
    if (this.builtInSkills.some((item) => item.id === id)) {
      if (principal) throw new Error("Cannot delete system skill");
      return false;
    }
    const existing = this.skills.get(id);
    if (!existing) return false;
    if (principal) {
      if (existing.isSystem) throw new Error("Cannot delete system skill");
      if (!existing.tenantId || existing.tenantId !== principal.tenantId) return false;
    }
    return this.skills.delete(id);
  }

  async listTasks(principal?: StudioPrincipal) {
    return [...this.tasks.values()]
      .filter((task) => {
        if (!principal) return true;
        return Boolean(task.tenantId && task.tenantId === principal.tenantId);
      })
      .sort((a, b) => ((b.updatedAt ?? b.createdAt) || "").localeCompare((a.updatedAt ?? a.createdAt) || ""))
      .map((task) => structuredClone(task));
  }

  async getTask(id: string, principal?: StudioPrincipal) {
    const task = this.tasks.get(id);
    if (!task) return null;
    if (principal && (!task.tenantId || task.tenantId !== principal.tenantId)) {
      return null;
    }
    return structuredClone(task);
  }

  async listTasksByWorkspace(workspaceId: string, principal?: StudioPrincipal) {
    return (await this.listTasks(principal)).filter((task) => task.workspaceId === workspaceId);
  }

  async listTasksByProject(projectId: string, principal?: StudioPrincipal) {
    return (await this.listTasks(principal)).filter((task) => task.projectId === projectId);
  }

  async saveTask(task: StudioTask, principal?: StudioPrincipal, options?: StudioTaskWriteOptions) {
    const current = this.tasks.get(task.id);
    if (options?.insertOnly && current) throw new Error("REQUEST_CONFLICT");
    const expectedRevision = options?.expectedRevision ?? (options?.insertOnly ? undefined : task.revision);
    if ((expectedRevision !== undefined && current?.revision !== expectedRevision)
      || (options?.expectedUpdatedAt !== undefined && current?.updatedAt !== options.expectedUpdatedAt)) {
      throw new Error("BOARD_CONFLICT");
    }
    this.assertWriteIdentity(current, task, principal, false);
    const assignedAgents = Array.isArray(task.assignedAgents)
      ? task.assignedAgents
      : task.assignedAgent
        ? [task.assignedAgent]
        : [];
    const assignedAgent = task.assignedAgent ?? (assignedAgents[0] ?? null);
    const updatedAt = task.updatedAt ?? task.createdAt ?? new Date().toISOString();
    const projectId = task.projectId?.trim();
    if (!projectId) throw new Error("Task projectId is required");
    const workspaceId = task.workspaceId === undefined || task.workspaceId === "" ? null : task.workspaceId;
    let record: StudioTask = {
      ...task,
      assignedAgent,
      assignedAgents,
      workflowId: task.workflowId ?? null,
      startedAt: task.startedAt ?? null,
      completedAt: task.completedAt ?? null,
      parentTaskId: task.parentTaskId ?? null,
      runId: task.runId ?? null,
      lastError: task.lastError ?? null,
      metadata: task.metadata ?? {},
      projectId,
      workspaceId,
      updatedAt,
    };
    if (principal) {
      const existing = this.tasks.get(task.id);
      if (existing && (!existing.tenantId || existing.tenantId !== principal.tenantId)) {
        throw new Error("Access denied to task");
      }
      record = { ...record, tenantId: principal.tenantId, ownerId: task.ownerId ?? principal.userId };
    }
    record.revision = current?.revision;
    if (!record.revision || !isDeepStrictEqual(current, record)) record.revision = randomUUID();
    this.tasks.set(task.id, structuredClone(record));
    return structuredClone(record);
  }

  async deleteTask(id: string, principal?: StudioPrincipal) {
    if (principal) {
      const existing = this.tasks.get(id);
      if (existing && (!existing.tenantId || existing.tenantId !== principal.tenantId)) {
        throw new Error("Access denied to task");
      }
    }
    this.tasks.delete(id);
  }

  async listProjects(principal?: StudioPrincipal, status: StudioEntityStatusFilter = "active") {
    return [...this.projects.values()]
      .filter((project) => {
        if (principal && project.tenantId !== principal.tenantId) return false;
        return matchesStatus(project.status, status);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((project) => structuredClone(project));
  }

  async getProject(id: string, principal?: StudioPrincipal) {
    const project = this.projects.get(id);
    if (!project) return null;
    if (principal && project.tenantId !== principal.tenantId) return null;
    return structuredClone(project);
  }

  async saveProject(project: StudioProject, principal?: StudioPrincipal) {
    this.assertWriteIdentity(this.projects.get(project.id), project, principal, false);
    if (principal) {
      const existing = this.projects.get(project.id);
      if (existing && existing.tenantId !== principal.tenantId) throw new Error("Access denied to project");
      project = { ...project, tenantId: principal.tenantId, ownerId: project.ownerId || principal.userId };
    }
    const nameSource = project.nameSource ?? "manual";
    project = { ...project, nameSource };
    this.projects.set(project.id, structuredClone(project));
    return structuredClone(project);
  }

  async claimPlaceholderProjectName(
    projectId: string,
    name: string,
    principal?: StudioPrincipal,
  ): Promise<boolean> {
    const current = this.projects.get(projectId);
    if (!current) return false;
    if (principal && current.tenantId !== principal.tenantId) return false;
    if (current.nameSource !== "placeholder") return false;
    this.projects.set(projectId, {
      ...current,
      name,
      nameSource: "derived",
      updatedAt: nowIso(),
    });
    return true;
  }

  async listWorkspaces(principal?: StudioPrincipal, status: StudioEntityStatusFilter = "active") {
    return [...this.workspaces.values()]
      .filter((workspace) => {
        if (principal && workspace.tenantId !== principal.tenantId) return false;
        return matchesStatus(workspace.status, status);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((workspace) => structuredClone(workspace));
  }

  async listWorkspacesByProject(
    projectId: string,
    principal?: StudioPrincipal,
    status: StudioEntityStatusFilter = "active",
  ) {
    return [...this.workspaces.values()]
      .filter((workspace) => {
        if (workspace.projectId !== projectId) return false;
        if (principal && workspace.tenantId !== principal.tenantId) return false;
        return matchesStatus(workspace.status, status);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((workspace) => structuredClone(workspace));
  }

  async getWorkspace(id: string, principal?: StudioPrincipal) {
    const workspace = this.workspaces.get(id);
    if (!workspace) return null;
    if (principal && workspace.tenantId !== principal.tenantId) return null;
    return structuredClone(workspace);
  }

  async saveWorkspace(workspace: StudioWorkspace, principal?: StudioPrincipal) {
    this.assertWriteIdentity(this.workspaces.get(workspace.id), workspace, principal, false);
    if (!workspace.projectId?.trim()) throw new Error("Workspace projectId is required");
    if (principal) {
      const existing = this.workspaces.get(workspace.id);
      if (existing && existing.tenantId !== principal.tenantId) throw new Error("Access denied to workspace");
      workspace = { ...workspace, tenantId: principal.tenantId, ownerId: workspace.ownerId || principal.userId };
    }
    const nameSource = workspace.nameSource ?? "manual";
    const settingsOverrides = workspace.settingsOverrides ?? {};
    const overriddenKeys = Object.keys(settingsOverrides);
    workspace = {
      ...workspace,
      nameSource,
      settingsOverrides,
      overriddenKeys,
      effectiveSettings: workspace.effectiveSettings ?? { ...(workspace.settings ?? {}), ...settingsOverrides },
      settings: workspace.settings ?? {},
    };
    this.workspaces.set(workspace.id, structuredClone(workspace));
    return structuredClone(workspace);
  }

  async claimPlaceholderWorkspaceName(
    workspaceId: string,
    name: string,
    principal?: StudioPrincipal,
  ): Promise<boolean> {
    const current = this.workspaces.get(workspaceId);
    if (!current) return false;
    if (principal && current.tenantId !== principal.tenantId) return false;
    if (current.nameSource !== "placeholder") return false;
    this.workspaces.set(workspaceId, {
      ...current,
      name,
      nameSource: "derived",
      updatedAt: nowIso(),
    });
    return true;
  }

  async getOrganizationProfile(principal: StudioPrincipal): Promise<OrganizationProfile | null> {
    const profile = this.organizations.get(principal.tenantId);
    return profile ? structuredClone(profile) : null;
  }

  async getOrganizationBySlug(slug: string): Promise<OrganizationProfile | null> {
    const normalized = slug.trim().toLowerCase();
    const profile = [...this.organizations.values()].find((org) => org.slug === normalized);
    return profile ? structuredClone(profile) : null;
  }

  async createOrganizationProfile(
    profile: OrganizationProfile,
    principal: StudioPrincipal,
  ): Promise<OrganizationProfile> {
    if (profile.id !== principal.tenantId) {
      throw new Error("Organization profile id must equal tenant id");
    }
    return this.transaction(async (store) => {
      const existing = await store.getOrganizationProfile(principal);
      if (existing) throw new Error("Organization already exists for this tenant");
      const stamp = profile.createdAt;
      const record: OrganizationProfile = {
        ...profile,
        id: principal.tenantId,
        ownerId: profile.ownerId || principal.userId,
        description: profile.description ?? "",
        config: profile.config ?? {},
        status: profile.status ?? "active",
        slug: profile.slug?.trim()
          ? profile.slug.trim().toLowerCase()
          : slugifyOrganizationName(profile.name, principal.tenantId),
        createdBy: profile.createdBy ?? principal.userId,
      };
      (store as InMemoryStudioStore).organizations.set(record.id, structuredClone(record));
      await store.saveMembership({
        organizationId: record.id,
        userId: principal.userId,
        role: "owner",
        status: "active",
        invitedBy: principal.userId,
        version: 1,
        createdAt: stamp,
        updatedAt: stamp,
        removedAt: null,
      });
      await store.appendOrganizationAudit({
        organizationId: record.id,
        actorUserId: principal.userId,
        action: "organization.created",
        targetUserId: principal.userId,
        details: { role: "owner", slug: record.slug },
        createdAt: stamp,
      });
      await store.setUserLastOrganization(principal.userId, record.id);
      return structuredClone(record);
    });
  }

  async updateOrganizationProfile(
    updates: UpdateOrganizationProfileInput,
    principal: StudioPrincipal,
  ): Promise<OrganizationProfile> {
    if (!principal?.tenantId?.trim()) {
      throw new Error("Organization profile requires tenant context");
    }
    return this.transaction(async (store) => {
      const existing = (store as InMemoryStudioStore).organizations.get(principal.tenantId);
      if (!existing) throw new Error("Organization not found");

      let slug = existing.slug;
      if (updates.slug !== undefined) {
        const candidate = updates.slug.trim().toLowerCase();
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(candidate) || candidate.length > 80) {
          throw new Error("slug must be lowercase URL-safe (a-z, 0-9, hyphen) and at most 80 characters");
        }
        for (const [orgId, org] of (store as InMemoryStudioStore).organizations.entries()) {
          if (orgId !== existing.id && org.slug === candidate) {
            throw new Error("Organization slug already in use");
          }
        }
        slug = candidate;
      }

      const updated: OrganizationProfile = {
        ...existing,
        name: updates.name !== undefined ? updates.name : existing.name,
        description: updates.description !== undefined ? updates.description : existing.description,
        config: updates.config !== undefined ? updates.config : existing.config,
        slug,
        updatedAt: nowIso(),
      };
      (store as InMemoryStudioStore).organizations.set(existing.id, structuredClone(updated));
      return structuredClone(updated);
    });
  }

  async listOrganizationsForUser(userId: string): Promise<OrganizationProfile[]> {
    return [...this.memberships.values()]
      .filter((m) => m.userId === userId && m.status === "active")
      .map((m) => this.organizations.get(m.organizationId))
      .filter((org): org is OrganizationProfile => Boolean(org && org.status === "active"))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((org) => structuredClone(org));
  }

  async updateOrganizationStatus(organizationId: string, status: OrganizationStatus): Promise<void> {
    const org = this.organizations.get(organizationId);
    if (!org) throw new Error("Organization not found");
    org.status = status;
    org.updatedAt = nowIso();
  }

  async purgeOrganizationData(organizationId: string): Promise<void> {
    for (const map of [this.studioToolPolicies, this.studioToolReceipts, this.studioTaskAliases]) {
      for (const key of map.keys()) if (JSON.parse(key)[0] === organizationId) map.delete(key);
    }
    for (const [id, wf] of Array.from(this.workflows.entries())) {
      if (wf.tenantId === organizationId) this.workflows.delete(id);
    }
    for (const [id, agent] of Array.from(this.agents.entries())) {
      if (agent.tenantId === organizationId && !agent.isSystem) this.agents.delete(id);
    }
    for (const [id, tool] of Array.from(this.tools.entries())) {
      if (tool.tenantId === organizationId && !tool.isSystem) this.tools.delete(id);
    }
    for (const [id, skill] of Array.from(this.skills.entries())) {
      if (skill.tenantId === organizationId && !skill.isSystem) this.skills.delete(id);
    }
    for (const [id, task] of Array.from(this.tasks.entries())) {
      if (task.tenantId === organizationId) this.tasks.delete(id);
    }
    for (const [id, comment] of Array.from(this.comments.entries())) {
      if (comment.tenantId === organizationId) this.comments.delete(id);
    }
    for (const [id, project] of Array.from(this.projects.entries())) {
      if (project.tenantId === organizationId) this.projects.delete(id);
    }
    const orgWorkspaceIds = new Set<string>();
    for (const [id, ws] of Array.from(this.workspaces.entries())) {
      if (ws.tenantId === organizationId) {
        orgWorkspaceIds.add(id);
        this.workspaces.delete(id);
      }
    }
    for (const [id, repo] of Array.from(this.projectRepositories.entries())) {
      if (repo.tenantId === organizationId) this.projectRepositories.delete(id);
    }
    for (const [key, wsRepo] of Array.from(this.workspaceRepositories.entries())) {
      if (orgWorkspaceIds.has(wsRepo.workspaceId)) this.workspaceRepositories.delete(key);
    }
    for (const [key, state] of Array.from(this.workspaceRepoStates.entries())) {
      if (state.tenantId === organizationId) this.workspaceRepoStates.delete(key);
    }
    for (const [id, event] of Array.from(this.triggerEvents.entries())) {
      if (event.tenantId === organizationId) this.triggerEvents.delete(id);
    }
    for (const [id, routine] of Array.from(this.routines.entries())) {
      if (routine.tenantId === organizationId) this.routines.delete(id);
    }
    for (const [id, hist] of Array.from(this.routineHistory.entries())) {
      if (hist.tenantId === organizationId) this.routineHistory.delete(id);
    }
    for (const [id, trig] of Array.from(this.webhookTriggers.entries())) {
      if (trig.tenantId === organizationId) this.webhookTriggers.delete(id);
    }
    for (const [id, deliv] of Array.from(this.webhookDeliveries.entries())) {
      if (deliv.tenantId === organizationId) this.webhookDeliveries.delete(id);
    }
    for (const key of Array.from(this.heartbeats.keys())) {
      if (key.startsWith(`${organizationId}:`)) this.heartbeats.delete(key);
    }
    for (const key of Array.from(this.busyAgents.keys())) {
      if (key.startsWith(`${organizationId}:`)) this.busyAgents.delete(key);
    }
    for (const [key, mem] of Array.from(this.memberships.entries())) {
      if (mem.organizationId === organizationId) this.memberships.delete(key);
    }
    // Preserve append-only organization audit, matching the durable adapter.
    for (const [userId, lastOrg] of Array.from(this.userLastOrganization.entries())) {
      if (lastOrg === organizationId) this.userLastOrganization.set(userId, null);
    }
    this.organizations.delete(organizationId);
    this.deletedOrganizations.add(organizationId);
  }

  async organizationTransaction<T>(organizationId: string, operation: (store: StudioStore) => Promise<T>): Promise<T> {
    const previous = this.organizationLocks.get(organizationId) ?? Promise.resolve();
    let release!: () => void;
    const lock = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => lock);
    this.organizationLocks.set(organizationId, tail);
    await previous;
    try { return await this.transaction(operation); }
    finally { release(); if (this.organizationLocks.get(organizationId) === tail) this.organizationLocks.delete(organizationId); }
  }

  async listOrganizationAudit(organizationId: string): Promise<OrganizationAuditEntry[]> {
    return [...this.organizationAudit.values()].filter(e => e.organizationId === organizationId).map(e => structuredClone(e));
  }

  async listInvitationsForUser(userId: string): Promise<OrganizationMembership[]> {
    return [...this.memberships.values()].filter(m => m.userId === userId && m.status === "invited" && this.organizations.get(m.organizationId)?.status === "active").map(m => structuredClone(m));
  }

  async findOrganizationUser(identifier: { userId?: string; email?: string }): Promise<string | null> {
    // This adapter has no account directory. Test/development identities are explicit ids.
    return identifier.userId ?? null;
  }

  async isOrganizationUserActive(_userId: string): Promise<boolean> { return true; }

  async getMembership(organizationId: string, userId: string): Promise<OrganizationMembership | null> {
    const membership = this.memberships.get(membershipKey(organizationId, userId));
    return membership ? structuredClone(membership) : null;
  }

  async listMemberships(organizationId: string): Promise<OrganizationMembership[]> {
    return [...this.memberships.values()]
      .filter((m) => m.organizationId === organizationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.userId.localeCompare(b.userId))
      .map((m) => structuredClone(m));
  }

  async saveMembership(membership: OrganizationMembership): Promise<OrganizationMembership> {
    const record = structuredClone(membership);
    this.memberships.set(membershipKey(record.organizationId, record.userId), record);
    return structuredClone(record);
  }

  async appendOrganizationAudit(entry: OrganizationAuditEntry): Promise<void> {
    const id = entry.id ?? uid("org-audit");
    if (this.organizationAudit.has(id)) throw new Error("Organization audit is append-only.");
    this.organizationAudit.set(id, {
      ...structuredClone(entry),
      id,
      createdAt: entry.createdAt ?? nowIso(),
    });
  }

  async setUserLastOrganization(userId: string, organizationId: string | null): Promise<void> {
    this.userLastOrganization.set(userId, organizationId);
  }

  async listProjectRepositories(projectId: string, principal?: StudioPrincipal): Promise<ProjectRepository[]> {
    return [...this.projectRepositories.values()]
      .filter((repo) => {
        if (repo.projectId !== projectId) return false;
        if (principal && repo.tenantId !== principal.tenantId) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((repo) => structuredClone(repo));
  }

  async getProjectRepository(id: string, principal?: StudioPrincipal): Promise<ProjectRepository | null> {
    const repo = this.projectRepositories.get(id);
    if (!repo) return null;
    if (principal && repo.tenantId !== principal.tenantId) return null;
    return structuredClone(repo);
  }

  async saveProjectRepository(repo: ProjectRepository, principal?: StudioPrincipal): Promise<ProjectRepository> {
    this.assertWriteIdentity(this.projectRepositories.get(repo.id), repo, principal, false);
    if (principal) {
      const existing = this.projectRepositories.get(repo.id);
      if (existing && existing.tenantId !== principal.tenantId) {
        throw new Error("Access denied to project repository");
      }
      repo = { ...repo, tenantId: principal.tenantId };
    }
    this.projectRepositories.set(repo.id, structuredClone(repo));
    return structuredClone(repo);
  }

  async deleteProjectRepository(id: string, principal?: StudioPrincipal): Promise<void> {
    if (principal) {
      const existing = this.projectRepositories.get(id);
      if (!existing || existing.tenantId !== principal.tenantId) return;
    }
    this.projectRepositories.delete(id);
  }

  async listWorkspaceRepositories(
    workspaceId: string,
    principal?: StudioPrincipal,
  ): Promise<WorkspaceRepositoryMembership[]> {
    if (principal) {
      const workspace = await this.getWorkspace(workspaceId, principal);
      if (!workspace) return [];
    }
    return [...this.workspaceRepositories.values()]
      .filter((membership) => membership.workspaceId === workspaceId)
      .sort((a, b) => a.projectRepositoryId.localeCompare(b.projectRepositoryId))
      .map((membership) => structuredClone(membership));
  }

  async replaceWorkspaceRepositories(
    workspaceId: string,
    memberships: WorkspaceRepositoryMembership[],
    principal?: StudioPrincipal,
  ): Promise<WorkspaceRepositoryMembership[]> {
    if (principal) {
      const workspace = await this.getWorkspace(workspaceId, principal);
      if (!workspace) throw new Error("Access denied to workspace");
    }
    for (const [key, membership] of [...this.workspaceRepositories.entries()]) {
      if (membership.workspaceId === workspaceId) {
        this.workspaceRepositories.delete(key);
      }
    }
    const stamp = nowIso();
    const saved: WorkspaceRepositoryMembership[] = [];
    for (const membership of memberships) {
      const record: WorkspaceRepositoryMembership = {
        workspaceId,
        projectRepositoryId: membership.projectRepositoryId,
        branch: membership.branch,
        createdAt: membership.createdAt ?? stamp,
        updatedAt: stamp,
      };
      this.workspaceRepositories.set(
        workspaceRepoMembershipKey(workspaceId, record.projectRepositoryId),
        structuredClone(record),
      );
      saved.push(structuredClone(record));
    }
    return saved;
  }

  async listWorkspaceRepoStates(params: {
    tenantId: string;
    projectId: string;
    workspaceId?: string | null;
    projectRepositoryId?: string;
  }): Promise<WorkspaceRepositoryState[]> {
    return [...this.workspaceRepoStates.values()]
      .filter((state) => {
        if (state.tenantId !== params.tenantId) return false;
        if (state.projectId !== params.projectId) return false;
        if (params.workspaceId === null) {
          if (state.workspaceId !== null) return false;
        } else if (params.workspaceId !== undefined) {
          if (state.workspaceId !== params.workspaceId) return false;
        }
        if (params.projectRepositoryId && state.projectRepositoryId !== params.projectRepositoryId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((state) => structuredClone(state));
  }

  async saveWorkspaceRepoState(state: WorkspaceRepositoryState): Promise<WorkspaceRepositoryState> {
    const key = workspaceRepoStateKey(
      state.tenantId,
      state.projectId,
      state.workspaceId,
      state.projectRepositoryId,
    );
    this.workspaceRepoStates.set(key, structuredClone(state));
    return structuredClone(state);
  }

  async rekeyWorkspaceRepoStates(params: {
    tenantId: string;
    projectId: string;
    fromWorkspaceId: string | null;
    toWorkspaceId: string;
  }): Promise<number> {
    const matching = [...this.workspaceRepoStates.entries()].filter(([, state]) => {
      if (state.tenantId !== params.tenantId) return false;
      if (state.projectId !== params.projectId) return false;
      return state.workspaceId === params.fromWorkspaceId;
    });
    let count = 0;
    for (const [oldKey, state] of matching) {
      this.workspaceRepoStates.delete(oldKey);
      const updated: WorkspaceRepositoryState = {
        ...state,
        workspaceId: params.toWorkspaceId,
        updatedAt: nowIso(),
      };
      const newKey = workspaceRepoStateKey(
        updated.tenantId,
        updated.projectId,
        updated.workspaceId,
        updated.projectRepositoryId,
      );
      this.workspaceRepoStates.set(newKey, structuredClone(updated));
      count += 1;
    }
    return count;
  }

  async importWorkspace(workspace: StudioWorkspaceImport, principal?: StudioPrincipal) {
    await this.transaction(async store => {
      // Imports may update personal records, but cannot claim existing shared/system IDs.
      for (const [records, read] of [
        [workspace.workflows, store.getWorkflow.bind(store)],
        [workspace.agents, store.getAgent.bind(store)],
        [workspace.tools, store.getTool.bind(store)],
      ] as const) {
        for (const record of records) {
          const existing = await read(record.id);
          if (principal && existing && (existing.tenantId !== principal.tenantId || existing.ownerId !== principal.userId || ('isSystem' in existing && existing.isSystem))) {
            throw new Error('Access denied to imported resource');
          }
        }
      }
      for (const workflow of workspace.workflows) await store.saveWorkflow(workflow, principal);
      for (const agent of workspace.agents) await store.saveAgent(agent, principal);
      for (const tool of workspace.tools) await store.saveTool(tool, principal);
    }).catch(error => {
      if (error instanceof Error && error.message === 'In-memory transaction conflict') {
        throw new Error('Access denied to imported resource');
      }
      throw error;
    });
  }

  // --- Task Comments ---

  async listComments(taskId: string, principal?: StudioPrincipal): Promise<TaskComment[]> {
    return [...this.comments.values()]
      .filter((c) => c.taskId === taskId && (!principal || c.tenantId === principal.tenantId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => structuredClone(c));
  }

  async getComment(id: string, principal?: StudioPrincipal): Promise<TaskComment | null> {
    const comment = this.comments.get(id);
    if (!comment) return null;
    if (principal && comment.tenantId !== principal.tenantId) return null;
    return structuredClone(comment);
  }

  async saveComment(comment: TaskComment, principal?: StudioPrincipal): Promise<TaskComment> {
    this.assertWriteIdentity(this.comments.get(comment.id), comment, principal, false);
    if (principal) {
      const existing = this.comments.get(comment.id);
      if (existing && existing.tenantId !== principal.tenantId) throw new Error("Access denied to task comment");
      comment = { ...comment, tenantId: principal.tenantId };
    }
    this.comments.set(comment.id, structuredClone(comment));
    return structuredClone(comment);
  }

  async deleteComment(id: string, principal?: StudioPrincipal): Promise<void> {
    const comment = this.comments.get(id);
    if (!comment) return;
    if (principal && comment.tenantId !== principal.tenantId) throw new Error("Access denied to task comment");
    this.comments.delete(id);
  }

  // --- Trigger Events (Outbox) ---

  async enqueueTriggerEvent(
    event: Omit<TriggerEvent, "id" | "createdAt" | "updatedAt" | "retryCount" | "status" | "maxRetries"> &
      Partial<Pick<TriggerEvent, "id" | "retryCount" | "status" | "maxRetries">>
  ): Promise<TriggerEvent> {
    // Idempotency check: unique (tenant_id, idempotency_key)
    for (const existing of this.triggerEvents.values()) {
      if (existing.tenantId === event.tenantId && existing.idempotencyKey === event.idempotencyKey) {
        return structuredClone(existing);
      }
    }

    const id = event.id || uid("trig");
    const record: TriggerEvent = {
      id,
      tenantId: event.tenantId,
      eventType: event.eventType,
      targetType: event.targetType,
      targetId: event.targetId,
      idempotencyKey: event.idempotencyKey,
      payload: event.payload ?? {},
      status: event.status ?? "pending",
      retryCount: event.retryCount ?? 0,
      maxRetries: event.maxRetries ?? 3,
      nextRetryAt: event.nextRetryAt ?? null,
      lockedBy: null,
      lockedUntil: null,
      lastError: null,
      dispatchedRunId: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.triggerEvents.set(id, structuredClone(record));
    return structuredClone(record);
  }

  async claimNextTriggerEvent(workerId: string, leaseDurationSeconds = 60): Promise<TriggerEvent | null> {
    const now = Date.now();
    const candidates = [...this.triggerEvents.values()]
      .filter((e) => {
        const isDueStatus =
          e.status === "pending" ||
          e.status === "failed" ||
          (e.status === "processing" && Boolean(e.lockedUntil && Date.parse(e.lockedUntil) <= now));
        if (!isDueStatus) return false;
        if (e.retryCount >= e.maxRetries) return false;
        if (e.nextRetryAt && Date.parse(e.nextRetryAt) > now) return false;
        if (e.lockedUntil && Date.parse(e.lockedUntil) > now) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    if (!candidates.length) return null;
    const claimed = candidates[0];
    claimed.status = "processing";
    claimed.lockedBy = workerId;
    claimed.lockedUntil = new Date(now + leaseDurationSeconds * 1000).toISOString();
    claimed.updatedAt = nowIso();
    this.triggerEvents.set(claimed.id, claimed);
    return structuredClone(claimed);
  }

  async updateTriggerEvent(id: string, patch: Partial<TriggerEvent>, expectedLockedBy?: string): Promise<TriggerEvent | null> {
    const existing = this.triggerEvents.get(id);
    if (!existing) return null;
    if (expectedLockedBy !== undefined && existing.lockedBy !== expectedLockedBy) {
      return null; // CAS failure: lease ownership mismatch!
    }
    const updated: TriggerEvent = {
      ...existing,
      ...patch,
      updatedAt: nowIso(),
    };
    this.triggerEvents.set(id, updated);
    return structuredClone(updated);
  }

  async listTriggerEvents(filters?: { status?: TriggerEventStatus; tenantId?: string; limit?: number; idempotencyKey?: string }): Promise<TriggerEvent[]> {
    let items = [...this.triggerEvents.values()];
    if (filters?.status) items = items.filter((e) => e.status === filters.status);
    if (filters?.tenantId) items = items.filter((e) => e.tenantId === filters.tenantId);
    if (filters?.idempotencyKey) items = items.filter((e) => e.idempotencyKey === filters.idempotencyKey);
    items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (filters?.limit) items = items.slice(0, filters.limit);
    return items.map((e) => structuredClone(e));
  }

  // --- Recurring Routines ---

  async listRoutines(principal?: StudioPrincipal): Promise<RoutineRecord[]> {
    return [...this.routines.values()]
      .filter((r) => !principal || r.tenantId === principal.tenantId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((r) => structuredClone(r));
  }

  async getRoutine(id: string, principal?: StudioPrincipal): Promise<RoutineRecord | null> {
    const routine = this.routines.get(id);
    if (!routine) return null;
    if (principal && routine.tenantId !== principal.tenantId) return null;
    return structuredClone(routine);
  }

  async saveRoutine(routine: RoutineRecord, principal?: StudioPrincipal): Promise<RoutineRecord> {
    this.assertWriteIdentity(this.routines.get(routine.id), routine, principal, false);
    if (principal) {
      const existing = this.routines.get(routine.id);
      if (existing && existing.tenantId !== principal.tenantId) throw new Error("Access denied to routine");
      routine = { ...routine, tenantId: principal.tenantId, ownerId: routine.ownerId || principal.userId };
    }
    this.routines.set(routine.id, structuredClone(routine));
    return structuredClone(routine);
  }

  async deleteRoutine(id: string, principal?: StudioPrincipal): Promise<void> {
    const routine = this.routines.get(id);
    if (!routine) return;
    if (principal && routine.tenantId !== principal.tenantId) throw new Error("Access denied to routine");
    this.routines.delete(id);
  }

  async claimDueRoutines(workerId: string, limit = 5): Promise<RoutineRecord[]> {
    const now = Date.now();
    const due = [...this.routines.values()]
      .filter((r) => r.enabled && r.nextRunAt && Date.parse(r.nextRunAt) <= now)
      .slice(0, limit);
    return due.map((r) => structuredClone(r));
  }

  async recordRoutineHistory(history: RoutineHistoryRecord): Promise<RoutineHistoryRecord> {
    this.routineHistory.set(history.id, structuredClone(history));
    return structuredClone(history);
  }

  async listRoutineHistory(routineId: string, principal?: StudioPrincipal, limit = 50): Promise<RoutineHistoryRecord[]> {
    return [...this.routineHistory.values()]
      .filter((h) => h.routineId === routineId && (!principal || h.tenantId === principal.tenantId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((h) => structuredClone(h));
  }

  // --- Webhook Triggers ---

  async listWebhookTriggers(principal?: StudioPrincipal): Promise<WebhookTriggerRecord[]> {
    return [...this.webhookTriggers.values()]
      .filter((w) => !principal || w.tenantId === principal.tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((w) => structuredClone(w));
  }

  async getWebhookTrigger(id: string, principal?: StudioPrincipal): Promise<WebhookTriggerRecord | null> {
    const trigger = this.webhookTriggers.get(id);
    if (!trigger) return null;
    if (principal && trigger.tenantId !== principal.tenantId) return null;
    return structuredClone(trigger);
  }

  async saveWebhookTrigger(trigger: WebhookTriggerRecord, principal?: StudioPrincipal): Promise<WebhookTriggerRecord> {
    this.assertWriteIdentity(this.webhookTriggers.get(trigger.id), trigger, principal, false);
    if (principal) {
      const existing = this.webhookTriggers.get(trigger.id);
      if (existing && existing.tenantId !== principal.tenantId) throw new Error("Access denied to webhook trigger");
      trigger = { ...trigger, tenantId: principal.tenantId, ownerId: trigger.ownerId || principal.userId };
    }
    this.webhookTriggers.set(trigger.id, structuredClone(trigger));
    return structuredClone(trigger);
  }

  async deleteWebhookTrigger(id: string, principal?: StudioPrincipal): Promise<void> {
    const trigger = this.webhookTriggers.get(id);
    if (!trigger) return;
    if (principal && trigger.tenantId !== principal.tenantId) throw new Error("Access denied to webhook trigger");
    this.webhookTriggers.delete(id);
  }

  async recordWebhookDelivery(delivery: WebhookDeliveryRecord): Promise<WebhookDeliveryRecord> {
    this.webhookDeliveries.set(delivery.id, structuredClone(delivery));
    return structuredClone(delivery);
  }

  async listWebhookDeliveries(triggerId: string, principal?: StudioPrincipal, limit = 50): Promise<WebhookDeliveryRecord[]> {
    return [...this.webhookDeliveries.values()]
      .filter((d) => d.triggerId === triggerId && (!principal || d.tenantId === principal.tenantId))
      .sort((a, b) => b.deliveredAt.localeCompare(a.deliveredAt))
      .slice(0, limit)
      .map((d) => structuredClone(d));
  }

  async countRecentWebhookDeliveries(triggerId: string, windowSeconds: number): Promise<number> {
    const threshold = Date.now() - windowSeconds * 1000;
    let count = 0;
    for (const d of this.webhookDeliveries.values()) {
      if (d.triggerId === triggerId && d.status === "accepted" && Date.parse(d.deliveredAt) >= threshold) {
        count++;
      }
    }
    return count;
  }

  private readonly webhookDeliveryLocks = new Map<string, Promise<void>>();

  async acceptWebhookDelivery(params: AcceptWebhookDeliveryParams): Promise<AcceptWebhookDeliveryResult> {
    const previous = this.webhookDeliveryLocks.get(params.triggerId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.webhookDeliveryLocks.set(params.triggerId, current);
    await previous;
    try {
      return await this.acceptWebhookDeliveryLocked(params);
    } finally {
      release();
      if (this.webhookDeliveryLocks.get(params.triggerId) === current) this.webhookDeliveryLocks.delete(params.triggerId);
    }
  }

  private async acceptWebhookDeliveryLocked(params: AcceptWebhookDeliveryParams): Promise<AcceptWebhookDeliveryResult> {
    const trigger = this.webhookTriggers.get(params.triggerId);
    const deliveryId = params.deliveryId ?? uid("deliv");
    const stamp = nowIso();

    if (!trigger) {
      const dummyDelivery: WebhookDeliveryRecord = {
        id: deliveryId,
        tenantId: "unknown",
        triggerId: params.triggerId,
        deliveredAt: stamp,
        status: "rejected",
        httpStatus: 404,
        errorReason: `Webhook trigger "${params.triggerId}" not found`,
        payloadSummary: params.payloadSummary ?? {},
        durationMs: params.durationMs ?? 0,
      };
      return { decision: "rejected", httpStatus: 404, delivery: dummyDelivery, error: dummyDelivery.errorReason ?? undefined };
    }

    if (!trigger.enabled) {
      const delivery: WebhookDeliveryRecord = {
        id: deliveryId,
        tenantId: trigger.tenantId,
        triggerId: trigger.id,
        idempotencyKey: params.idempotencyKey ?? null,
        deliveredAt: stamp,
        status: "rejected",
        httpStatus: 400,
        errorReason: "Webhook trigger is disabled",
        payloadSummary: params.payloadSummary ?? {},
        durationMs: params.durationMs ?? 0,
      };
      await this.recordWebhookDelivery(delivery);
      return { decision: "rejected", httpStatus: 400, delivery, error: delivery.errorReason ?? undefined };
    }

    // Replay check (must precede rate-limiting so replay returns 409)
    if (params.idempotencyKey || typeof params.payloadSummary?.replayFingerprint === "string") {
      const existingAccepted = [...this.webhookDeliveries.values()].find(
        (d) => d.triggerId === trigger.id && d.status === "accepted" && (
          (!!params.idempotencyKey && d.idempotencyKey === params.idempotencyKey) ||
          (typeof params.payloadSummary?.replayFingerprint === "string" && d.payloadSummary?.replayFingerprint === params.payloadSummary.replayFingerprint)
        )
      );
      if (existingAccepted) {
        return {
          decision: "replay",
          httpStatus: 409,
          delivery: existingAccepted,
          error: "Duplicate delivery or replay detected",
        };
      }
    }

    // Rate limit check (rejected 429s must not extend lockout)
    const recentCount = await this.countRecentWebhookDeliveries(trigger.id, 60);
    if (recentCount >= trigger.rateLimitPerMinute) {
      const delivery: WebhookDeliveryRecord = {
        id: deliveryId,
        tenantId: trigger.tenantId,
        triggerId: trigger.id,
        idempotencyKey: params.idempotencyKey ?? null,
        deliveredAt: stamp,
        status: "rejected",
        httpStatus: 429,
        errorReason: `Rate limit of ${trigger.rateLimitPerMinute}/min exceeded (${recentCount} deliveries in last 60s)`,
        payloadSummary: params.payloadSummary ?? {},
        durationMs: params.durationMs ?? 0,
      };
      await this.recordWebhookDelivery(delivery);
      return { decision: "rejected", httpStatus: 429, delivery, error: delivery.errorReason ?? undefined };
    }

    // Accept delivery and enqueue outbox event atomically
    const acceptedDelivery: WebhookDeliveryRecord = {
      id: deliveryId,
      tenantId: trigger.tenantId,
      triggerId: trigger.id,
      idempotencyKey: params.idempotencyKey ?? null,
      deliveredAt: stamp,
      status: "accepted",
      httpStatus: 202,
      payloadSummary: params.payloadSummary ?? {},
      durationMs: params.durationMs ?? 0,
    };
    await this.recordWebhookDelivery(acceptedDelivery);

    const outboxKey = params.idempotencyKey
      ? `wh:${trigger.id}:${params.idempotencyKey}`
      : `wh:${trigger.id}:${deliveryId}`;

    const outboxEvent = await this.enqueueTriggerEvent({
      tenantId: trigger.tenantId,
      eventType: "webhook_inbound",
      targetType: trigger.targetType,
      targetId: trigger.targetId,
      idempotencyKey: outboxKey,
      payload: {
        triggerId: trigger.id,
        triggerName: trigger.name,
        deliveryId,
        payload: params.payload,
      },
    });

    return {
      decision: "accepted",
      httpStatus: 202,
      delivery: acceptedDelivery,
      outboxEvent,
    };
  }

  // --- Agent Heartbeats ---

  async getAgentHeartbeat(agentId: string, principal?: StudioPrincipal): Promise<AgentHeartbeatSettings | null> {
    for (const [key, hb] of this.heartbeats.entries()) {
      if (hb.agentId === agentId) {
        if (!principal || hb.tenantId === principal.tenantId) {
          return structuredClone(hb);
        }
      }
    }
    return null;
  }

  async saveAgentHeartbeat(settings: AgentHeartbeatSettings, principal?: StudioPrincipal): Promise<AgentHeartbeatSettings> {
    if (principal) {
      settings = { ...settings, tenantId: principal.tenantId };
    }
    const key = `${settings.tenantId}:${settings.agentId}`;
    this.heartbeats.set(key, structuredClone(settings));
    return structuredClone(settings);
  }

  async claimDueHeartbeats(workerId: string, limit = 10): Promise<AgentHeartbeatSettings[]> {
    const now = Date.now();
    const due: AgentHeartbeatSettings[] = [];
    for (const [key, hb] of this.heartbeats.entries()) {
      if (
        hb.enabled &&
        hb.nextHeartbeatAt &&
        Date.parse(hb.nextHeartbeatAt) <= now &&
        (!hb.lockedUntil || Date.parse(hb.lockedUntil) <= now)
      ) {
        hb.lockedBy = workerId;
        hb.lockedUntil = new Date(now + 60_000).toISOString();
        due.push(structuredClone(hb));
        if (due.length >= limit) break;
      }
    }
    return due;
  }

  setAgentBusy(agentId: string, tenantId: string, busy: boolean): void {
    const key = `${tenantId}:${agentId}`;
    if (busy) this.busyAgents.add(key);
    else this.busyAgents.delete(key);
  }

  async isAgentBusy(agentId: string, tenantId: string): Promise<boolean> {
    return this.busyAgents.has(`${tenantId}:${agentId}`);
  }
}
