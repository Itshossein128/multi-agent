import { toCanonicalStatus, type TaskComment, type TaskStatus } from "@multi-agent/types";
import type { StudioStore, StudioTask, StudioToolReference } from "../../../../src/studio/contracts";
import { studioFailure, type StudioOperation, type StudioResourceScope } from "../../../../src/tools/studioToolContracts";
import type { StudioActor } from "../runtime/studioToolRunContext";
import { redact } from "../adapters/langGraphEventAdapter";
import { TaskService } from "../api/studio/taskService";
import { TaskCommentService } from "../api/studio/taskCommentService";
import { ApiError, CodedApiError } from "../api/shared/http";
import { assertReferences, invalid, scopedTask, StudioOperationError, unavailable, withinScope } from "./studioToolPolicyService";
import { studioResultFits, type StudioPreparedResult } from "./studioToolMutationService";

export type BoardOperation = Exclude<StudioOperation, "agent_create">;
interface BoardCall {
  actor: StudioActor;
  scope: StudioResourceScope;
  args: Record<string, unknown>;
  legacy: boolean;
  observedRevision?: (id: string) => string | undefined;
  assignmentScope?: StudioResourceScope;
}

function ref(kind: StudioToolReference["kind"], id: string | undefined): StudioToolReference[] {
  return id ? [{ kind, id }] : [];
}
function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function ids(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => !stringValue(entry))) invalid("Use an array of nonblank identifiers.");
  return value.map((entry) => String(entry).trim());
}
function maxReference(value: string | undefined, field: string): string | undefined {
  if (value && value.length > 200) invalid("Use an identifier of at most 200 characters.", field);
  return value;
}
function publicText(value: string): string {
  return String(redact(value));
}
function summary(task: StudioTask): Record<string, unknown> {
  return { taskId: task.id, title: publicText(task.title), status: task.status, revision: task.revision, projectId: task.projectId, workspaceId: task.workspaceId ?? null };
}
function essentials(task: StudioTask): Record<string, unknown> {
  return { taskId: task.id, status: task.status, revision: task.revision };
}
function commentProjection(comment: TaskComment): Record<string, unknown> {
  return { commentId: comment.id, taskId: comment.taskId, content: publicText(comment.content),
    authorAgentId: comment.authorType === "agent" ? comment.authorId : undefined,
    mentionAgentIds: comment.mentions, createdAt: comment.createdAt };
}
function domainInputField(message: string): string | undefined {
  if (message.startsWith("Comment ")) return "content";
  if (/^workspaceId |^Unknown workspace|^Workspace /.test(message)) return "workspaceId";
  if (/^projectId |^Unknown project|^Project /.test(message)) return "projectId";
  if (/depend/i.test(message)) return "dependencyTaskIds";
  if (/parent/i.test(message)) return "parentTaskId";
  if (/title/i.test(message)) return "title";
  if (/description/i.test(message)) return "description";
  if (/status/i.test(message) || message.includes("created directly")) return "status";
  if (/priority/i.test(message)) return "priority";
  if (/metadata/i.test(message)) return "metadata";
  if (/workflow/i.test(message)) return "workflowId";
  if (/assignedAgent/i.test(message)) return "additionalAgentIds";
  return undefined;
}

function domainInputMessage(field: string | undefined): string {
  switch (field) {
    case "content": return "Use nonblank comment content of at most 10,000 characters.";
    case "workspaceId": return "Choose an active workspace for this project.";
    case "projectId": return "Choose an active project.";
    case "dependencyTaskIds": return "Choose dependencies that do not form a cycle.";
    case "parentTaskId": return "Choose a parent task that does not form a cycle.";
    case "title": return "Provide a nonblank title of at most 200 characters.";
    case "description": return "Use a description of at most 2,000 characters.";
    case "status": return "Choose a status the board allows for this task.";
    default: return "The requested task fields or relationships are invalid.";
  }
}

/** Map a domain 400 onto INVALID_INPUT with a safe field and no echoed identifiers. */
export function rejectBoardDomainInput(error: ApiError): never {
  const supplied = error.details && typeof error.details === "object" && !Array.isArray(error.details)
    ? (error.details as { field?: unknown }).field : undefined;
  const field = typeof supplied === "string" && supplied.trim() ? supplied : domainInputField(error.message);
  invalid(domainInputMessage(field), field);
}

function page<T>(all: T[], offset: number, limit: number, envelope: (values: T[], next?: number) => unknown): { values: T[]; next?: number } {
  const values: T[] = [];
  for (const entry of all.slice(offset, offset + limit)) {
    if (!studioResultFits(envelope([...values, entry], offset + values.length + 1))) break;
    values.push(entry);
  }
  if (values.length === 0 && offset < all.length) invalid("The selected entry exceeds the reply limit.");
  const end = offset + values.length;
  return { values, ...(end < all.length ? { next: end } : {}) };
}

export function wantsAssignment(operation: BoardOperation, args: Record<string, unknown>): boolean {
  if (operation === "task_create") return Boolean(args.primaryAgentId) || (Array.isArray(args.additionalAgentIds) && args.additionalAgentIds.length > 0);
  return operation === "task_bulk_create" && Array.isArray(args.tasks) && args.tasks.some(
    (item) => item && typeof item === "object" && wantsAssignment("task_create", item as Record<string, unknown>),
  );
}

export class StudioBoardToolHandlers {
  constructor(private readonly tasks: TaskService) {}

  async execute(store: StudioStore, operation: BoardOperation, call: BoardCall): Promise<StudioPreparedResult> {
    try {
      return await this.run(store, operation, call);
    } catch (error) {
      if (error instanceof CodedApiError && ["BOARD_CONFLICT", "INVALID_TRANSITION", "DEPENDENCY_BLOCKED"].includes(error.code)) {
        throw new StudioOperationError(studioFailure(error.code as "BOARD_CONFLICT" | "INVALID_TRANSITION" | "DEPENDENCY_BLOCKED",
          error.message, error.details as Record<string, unknown>));
      }
      if (error instanceof ApiError) {
        if (error.status === 404) unavailable();
        if (error.status === 400) rejectBoardDomainInput(error);
        if (error.status === 409) {
          throw new StudioOperationError(studioFailure("DEPENDENCY_BLOCKED", "An unfinished dependency blocks this operation."));
        }
      }
      throw error;
    }
  }

  private async run(store: StudioStore, operation: BoardOperation, call: BoardCall): Promise<StudioPreparedResult> {
    const { args, actor, scope, legacy } = call;
    const service = this.tasks.withStore(store);
    if (operation === "task_create") return this.create(store, service, call);
    if (operation === "task_bulk_create") {
      const tasks = args.tasks;
      if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 100) invalid("Provide between 1 and 100 tasks.", "tasks");
      const data: Record<string, unknown>[] = [];
      const references: StudioToolReference[] = [];
      for (const [itemIndex, item] of tasks.entries()) {
        if (!item || typeof item !== "object" || Array.isArray(item)) invalid("Each task must be an object.", "tasks");
        try {
          const saved = await this.execute(store, "task_create", { ...call, args: item });
          data.push(saved.data);
          references.push(...(saved.references ?? []));
        } catch (error) {
          if (!(error instanceof StudioOperationError)) throw error;
          const { code, message, details, retryable } = error.result.error;
          throw new StudioOperationError(studioFailure(code, message, { ...details, itemIndex }, retryable));
        }
      }
      return { data: { tasks: data, createdCount: data.length }, references };
    }
    if (operation === "task_list") {
      const projectId = maxReference(stringValue(args.projectId), "projectId");
      const workspaceId = maxReference(stringValue(args.workspaceId), "workspaceId");
      const assigneeId = await this.agentId(store, call, stringValue(args.assigneeId));
      await assertReferences(store, actor, scope, [...ref("project", projectId), ...ref("workspace", workspaceId), ...ref("agent", assigneeId)]);
      const limit = args.limit ?? 20;
      const offset = args.offset ?? 0;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) invalid("Use a limit from 1 to 100.", "limit");
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) invalid("Use a nonnegative offset.", "offset");
      const status = stringValue(args.status);
      const tasks = (await service.list(actor.user, (task) => withinScope(scope, task.projectId, task.workspaceId)
        && (!projectId || task.projectId === projectId) && (!workspaceId || task.workspaceId === workspaceId)
        && (!assigneeId || (task.assignedAgents ?? [task.assignedAgent]).includes(assigneeId))))
        .filter((task) => !status || toCanonicalStatus(task.status) === toCanonicalStatus(status as TaskStatus));
      const make = (values: Record<string, unknown>[], nextOffset?: number) => ({
        tasks: values, total: tasks.length, ...(nextOffset === undefined ? {} : { nextOffset }),
      });
      const result = page(tasks.map(summary), offset, limit, (values, next) => ({ ok: true, data: make(values, next) }));
      return { data: make(result.values, result.next) };
    }

    const namedId = maxReference(stringValue(args.taskId), "taskId");
    if (!namedId) invalid("Provide a task ID.", "taskId");
    const id = (legacy ? await store.getStudioTaskAlias(actor.tenantId, namedId) : null) ?? namedId;
    if (operation !== "task_get") {
      const prior = await scopedTask(store, actor, scope, id);
      await store.lockTaskRows(operation === "task_transition" ? [id, ...prior.dependencies] : [id], actor.user);
    }
    const task = await scopedTask(store, actor, scope, id);
    const references = ref("task", task.id);
    switch (operation) {
      case "task_get": {
        const current = await service.get(id, actor.user);
        if (!withinScope(scope, current.projectId, current.workspaceId)) unavailable();
        const view = { ...summary(current), priority: current.priority, description: publicText(current.description) };
        if (args.includeComments !== true) return { data: { task: view } };
        const offset = args.commentOffset ?? 0;
        const limit = args.commentLimit ?? (legacy ? Number.MAX_SAFE_INTEGER : 20);
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) invalid("Use a nonnegative comment offset.", "commentOffset");
        if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || (args.commentLimit !== undefined && limit > 50)) invalid("Use a comment limit from 1 to 50.", "commentLimit");
        const values = (await new TaskCommentService(store).list(id, actor.user)).map(commentProjection);
        const make = (comments: Record<string, unknown>[], commentsNextOffset?: number) =>
          ({ task: view, comments, ...(commentsNextOffset === undefined ? {} : { commentsNextOffset }) });
        const result = page(values, offset, limit, (comments, next) => ({ ok: true, data: make(comments, next) }));
        return { data: make(result.values, result.next) };
      }
      case "task_transition": {
        const target = stringValue(args.targetStatus);
        if (!target) invalid("Provide a board status.", "targetStatus");
        const expected = stringValue(args.expectedRevision) ?? call.observedRevision?.(id) ?? "unobserved";
        const reason = stringValue(args.reason);
        if (reason && reason.length > 500) invalid("Use a reason of at most 500 characters.", "reason");
        const saved = await service.patchInTransaction(id, { status: toCanonicalStatus(target as TaskStatus) }, actor.user,
          { expectedRevision: expected, requireRevision: true, boardOnly: true, reason });
        return { data: { ...essentials(saved), changed: saved.revision !== task.revision }, references };
      }
      case "task_assign": {
        const primary = await this.agentId(store, call, stringValue(args.primaryAgentId));
        if (!primary) invalid("Provide a primary agent ID.", "primaryAgentId");
        const extra = await Promise.all(ids(args.additionalAgentIds).map((id) => this.agentId(store, call, id)));
        const assigned = [...new Set([primary, ...extra.filter((id): id is string => Boolean(id))])];
        if (assigned.length > 32) invalid("Use no more than 32 assignees.", "additionalAgentIds");
        references.push(...assigned.flatMap((id) => ref("agent", id)));
        await assertReferences(store, actor, scope, references);
        const saved = await service.patchInTransaction(id, { assignedAgents: assigned }, actor.user);
        return { data: { ...essentials(saved), primaryAgentId: primary, assignedAgentIds: assigned }, references };
      }
      case "task_comment_add": {
        const saved = await new TaskCommentService(store).postInTransaction(id, args, actor.user, { id: actor.agentId, type: "agent" });
        return { data: commentProjection(saved), references };
      }
    }
  }

  private async agentId(store: StudioStore, call: BoardCall, id: string | undefined): Promise<string | undefined> {
    const safeId = maxReference(id, "agentId");
    if (!safeId || !call.legacy || await store.getAgent(safeId, call.actor.user)) return safeId;
    const matches = (await store.listAgents(call.actor.user)).filter((agent) => agent.name === safeId);
    if (matches.length !== 1) unavailable();
    return matches[0].id;
  }

  private async create(store: StudioStore, service: TaskService, call: BoardCall): Promise<StudioPreparedResult> {
    const { actor, scope, args, legacy } = call;
    let projectId = maxReference(stringValue(args.projectId), "projectId");
    let workspaceId = maxReference(stringValue(args.workspaceId), "workspaceId");
    if (!projectId && legacy) {
      const projects = (await store.listProjects(actor.user, "active"))
        .filter((project) => scope.kind !== "project" || project.id === scope.projectId);
      if (scope.kind === "workspace") {
        const workspace = await store.getWorkspace(scope.workspaceId, actor.user);
        projectId = workspace?.projectId;
      } else if (projects.length === 1) projectId = projects[0].id;
    }
    if (!projectId) invalid("Choose an active project.", "projectId");
    if (!workspaceId && legacy) {
      const workspaces = (await store.listWorkspacesByProject(projectId, actor.user, "active"))
        .filter((workspace) => withinScope(scope, projectId!, workspace.id));
      if (workspaces.length === 1) workspaceId = workspaces[0].id;
    }
    if (!withinScope(scope, projectId, workspaceId)) unavailable();
    const additional = await Promise.all(ids(args.additionalAgentIds).map((id) => this.agentId(store, call, id)));
    const primary = await this.agentId(store, call, stringValue(args.primaryAgentId));
    if (!primary && additional.length) invalid("Provide the primary agent when adding assignees.", "primaryAgentId");
    const assignees = [...new Set([primary, ...additional].filter((id): id is string => Boolean(id)))];
    if (assignees.length && (!call.assignmentScope || !withinScope(call.assignmentScope, projectId, workspaceId))) {
      throw new StudioOperationError(studioFailure("PERMISSION_DENIED", "The assignment is not permitted."));
    }
    if (assignees.length > 32) invalid("Use no more than 32 assignees.", "additionalAgentIds");
    const workspace = workspaceId ? await store.getWorkspace(workspaceId, actor.user) : undefined;
    if (workspaceId && (!workspace || workspace.projectId !== projectId)) unavailable();
    const resolveTask = async (id: string) => (legacy ? await store.getStudioTaskAlias(actor.tenantId, id) : null) ?? id;
    const dependencies = await Promise.all(ids(args.dependencyTaskIds).map(resolveTask));
    const namedParent = stringValue(args.parentTaskId);
    const parentTaskId = namedParent ? await resolveTask(namedParent) : undefined;
    const workflowId = stringValue(args.workflowId);
    const references = [...ref("project", projectId), ...ref("workspace", workspaceId), ...ref("task", parentTaskId),
      ...ref("workflow", workflowId), ...dependencies.flatMap((id) => ref("task", id)), ...assignees.flatMap((id) => ref("agent", id))];
    await assertReferences(store, actor, scope, references);
    const alias = maxReference(stringValue(args.legacyAlias), "id");
    if (alias && (await store.getStudioTaskAlias(actor.tenantId, alias) || await store.getTask(alias, actor.user))) {
      throw new StudioOperationError(studioFailure("REQUEST_CONFLICT", "That legacy creation reference is already used."));
    }
    const target = stringValue(args.status);
    const saved = await service.createInTransaction({
      title: typeof args.title === "string" ? args.title : undefined,
      description: typeof args.description === "string" ? args.description : undefined,
      status: target ? toCanonicalStatus(target as TaskStatus) : undefined,
      priority: args.priority as StudioTask["priority"] | undefined,
      projectId, workspaceId, dependencies, parentTaskId, workflowId, assignedAgents: assignees,
      metadata: legacy && args.metadata && typeof args.metadata === "object" ? args.metadata as Record<string, unknown> : undefined,
    }, actor.user, { forbidInlineProject: true });
    if (alias && !await store.insertStudioTaskAlias(actor.tenantId, alias, saved.id)) throw new Error("REQUEST_CONFLICT");
    references.push(...ref("task", saved.id));
    return { data: summary(saved), references };
  }
}
