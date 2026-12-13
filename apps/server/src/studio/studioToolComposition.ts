import { createHash, randomUUID } from "node:crypto";
import { toCanonicalStatus, validateAgainstSchema, type TaskStatus, type ToolRecord } from "@multi-agent/types";
import type { StudioStore } from "../../../../src/studio/contracts";
import type { OrganizationScopeRunner } from "../../../../src/studio/infrastructure/organizationJobScope";
import { isProtectedStudioTool, studioOperation, studioToolCatalog, studioToolDescriptor, studioToolId } from "../../../../src/tools/studioToolCatalog";
import { accessLevel, assertReferences, authorizeRegularTool, forbidden, resolveGrant, StudioOperationError } from "./studioToolPolicyService";
import {
  STUDIO_OPERATIONS, STUDIO_TOOL_REQUEST_BYTES, studioFailure,
  type StudioCallContext, type StudioOperation, type StudioToolRuntimeAdapter,
} from "../../../../src/tools/studioToolContracts";
import { StudioTaskObservations } from "../../../../src/tools/studioTaskObservations";
import type { StudioActor } from "../runtime/studioToolRunContext";
import { TaskService } from "../api/studio/taskService";
import { StudioBoardToolHandlers, wantsAssignment, type BoardOperation } from "./studioBoardToolHandlers";
import { createStudioAgent } from "./studioAgentToolHandlers";
import { prepareAgentCreation } from "./studioAgentCreationPolicy";
import { StudioToolMutationService, studioErrorResult, studioResultFits, type StudioMutationIdentity } from "./studioToolMutationService";

const legacyActions = {
  query_tasks: "task_list", get_task: "task_get", create_task: "task_create", bulk_create_tasks: "task_bulk_create",
  update_task_status: "task_transition", assign_task: "task_assign", add_task_comment: "task_comment_add",
} as const;
type LegacyAction = keyof typeof legacyActions;
type ObjectRecord = Record<string, unknown>;

function object(value: unknown): ObjectRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ObjectRecord : undefined;
}
function legacyTaskArgs(input: ObjectRecord): ObjectRecord {
  const { id, taskId, title, description, priority, status, projectId, workspaceId, parentTaskId, workflowId, dependencies, assignedAgent, assignedAgents, metadata } = input;
  const list = Array.isArray(assignedAgents) ? assignedAgents : [];
  return { legacyAlias: id ?? taskId, title, description, priority, status, projectId, workspaceId, parentTaskId, workflowId, dependencyTaskIds: dependencies, primaryAgentId: assignedAgent ?? list[0], additionalAgentIds: list, metadata };
}
function translateLegacy(action: LegacyAction, raw: ObjectRecord): ObjectRecord {
  const params = object(raw.params) ?? raw;
  const { taskId, includeComments, commentLimit, commentOffset, status, projectId, workspaceId, assignedAgent, limit, offset, expectedRevision, newStatus, reason, assignedAgents, content, metadata } = params;
  switch (action) {
    case "query_tasks": return { status, projectId, workspaceId, assigneeId: assignedAgent, limit, offset };
    case "get_task": return { taskId, includeComments: includeComments !== false, commentLimit, commentOffset };
    case "create_task": return legacyTaskArgs(params);
    case "bulk_create_tasks": return { tasks: Array.isArray(params.tasks) ? params.tasks.map((item) => object(item) ? legacyTaskArgs(item) : item) : params.tasks };
    case "update_task_status": return { taskId, targetStatus: newStatus, expectedRevision, reason };
    case "assign_task": return { taskId, primaryAgentId: assignedAgent, additionalAgentIds: assignedAgents };
    case "add_task_comment": return { taskId, content, metadata };
  }
}
function legacyTask(task: ObjectRecord): ObjectRecord {
  return { ...task, id: task.taskId, ...(task.assignedAgentIds ? { assignedAgents: task.assignedAgentIds, assignedAgent: task.primaryAgentId } : {}) };
}
function legacySuccess(action: LegacyAction, data: ObjectRecord): ObjectRecord {
  switch (action) {
    case "query_tasks": return { ...data, tasks: (data.tasks as ObjectRecord[]).map(legacyTask) };
    case "get_task": return { ...data, task: legacyTask(data.task as ObjectRecord),
      ...(Array.isArray(data.comments) ? { comments: data.comments.map((comment) => ({ ...comment, id: comment.commentId, authorId: comment.authorAgentId })) } : {}) };
    case "bulk_create_tasks": return { ...data, tasks: (data.tasks as ObjectRecord[]).map(legacyTask), count: data.createdCount };
    case "add_task_comment": return { comment: { ...data, id: data.commentId, authorId: data.authorAgentId, authorType: "agent", mentions: data.mentionAgentIds } };
    default: return { task: legacyTask(data) };
  }
}

function normalizeInput(value: unknown, key = ""): unknown {
  if (typeof value === "string" && !["title", "description", "instructions", "content", "reason"].includes(key)) return value.trim();
  if (Array.isArray(value)) return value.map((item) => normalizeInput(item, key));
  const fields = object(value);
  return fields ? Object.fromEntries(Object.entries(fields).map(([field, item]) => [field, normalizeInput(item, field)])) : value;
}

function normalizedIntent(operation: StudioOperation, source: ObjectRecord): ObjectRecord {
  const values = normalizeInput(source) as ObjectRecord;
  const { requestId: _requestId, ...args } = values;
  if (operation === "task_create") {
    args.priority ??= "medium";
    args.status = toCanonicalStatus((args.status ?? "backlog") as TaskStatus);
    if (typeof args.title === "string") args.title = args.title.trim();
    if (typeof args.description === "string") args.description = args.description.trim();
    if (!args.description) delete args.description;
    for (const key of ["additionalAgentIds", "dependencyTaskIds"] as const) {
      if (Array.isArray(args[key]) && !args[key].length) delete args[key];
    }
  } else if (operation === "task_bulk_create" && Array.isArray(args.tasks)) {
    args.tasks = args.tasks.map((item) => object(item) ? normalizedIntent("task_create", item) : item);
  } else if (operation === "task_transition" && typeof args.targetStatus === "string") {
    args.targetStatus = toCanonicalStatus(args.targetStatus as TaskStatus);
    if (typeof args.reason === "string") args.reason = args.reason.trim();
    if (!args.reason) delete args.reason;
  } else if (operation === "task_comment_add" && typeof args.content === "string") {
    args.content = args.content.trim();
  }
  return args;
}

function requestIdentity(context: StudioCallContext, input: unknown, obsolete: boolean): string | undefined {
  if (typeof input === "string" && input.trim() && input.length <= 200) return input.trim();
  if (input === undefined && obsolete) {
    return `legacy:${context.idempotencyKey ? createHash("sha256").update(context.idempotencyKey).digest("hex") : randomUUID()}`;
  }
  return undefined;
}

export function createStudioToolComposition(deps: {
  store: StudioStore;
  resolveActor(context: StudioCallContext): Promise<StudioActor | null>;
  tasks: () => TaskService;
  durable: boolean;
  scope?: OrganizationScopeRunner;
  operations?: readonly StudioOperation[];
}): StudioToolRuntimeAdapter {
  const { store, resolveActor, durable, scope } = deps;
  const enabled = deps.operations ?? STUDIO_OPERATIONS;
  store.setStudioToolCatalog(studioToolCatalog(enabled));
  const mutations = new StudioToolMutationService(store, scope);

  const observations = new StudioTaskObservations();
  const contextScope = async <T>(context: StudioCallContext, callback: () => Promise<T>): Promise<T> =>
    scope && context.credentialPrincipal?.tenantId
      ? scope({ organizationId: context.credentialPrincipal.tenantId, source: "studio.tool" }, callback)
      : callback();
  const resolve = async (context: StudioCallContext) => {
    try { return await resolveActor(context); } catch { return null; }
  };
  const denial = () => studioFailure("PERMISSION_DENIED", "The operation is not permitted.");

  return {
    handles: isProtectedStudioTool,
    releaseStep(context) {
      observations.endStep(context);
    },
    async discover(tools, context) {
      return contextScope(context, async () => {
        const actor = await resolve(context);
        const policy = context.agentId && context.credentialPrincipal?.tenantId
          ? await store.getStudioToolPolicy(context.credentialPrincipal.tenantId, context.agentId) : null;
        const visible: ToolRecord[] = [];
        for (const tool of tools) {
          if (!tool.enabled) continue;
          if (!isProtectedStudioTool(tool)) {
            if (!policy?.restricted || actor && await authorizeRegularTool(store, actor, tool, policy)) visible.push(tool);
            continue;
          }
          if (!actor) continue;
          const operation = studioOperation(tool.id);
          const candidates = operation ? [operation] : enabled.filter((name) => name !== "agent_create");
          for (const candidate of candidates) {
            if (!enabled.includes(candidate) || !durable && accessLevel(candidate) === "write") continue;
            try {
              await resolveGrant(store, actor, tool, candidate, policy);
              if (operation) visible.push(studioToolDescriptor(tool.id)!);
              else visible.push(tool);
              break;
            } catch { /* Denied tools are omitted from discovery. */ }
          }
        }
        return visible;
      }).catch(() => []);
    },
    async authorizeRegularTool(tool, context) {
      if (!context.agentId || !context.credentialPrincipal?.tenantId) return true;
      return contextScope(context, async () => {
        const policy = await store.getStudioToolPolicy(context.credentialPrincipal!.tenantId, context.agentId!);
        if (!policy?.restricted) return true;
        const actor = await resolve(context);
        return Boolean(actor && await authorizeRegularTool(store, actor, tool, policy));
      }).catch(() => false);
    },
    async invoke(tool, raw, context, signal) {
      const legacy = tool.name === "studio_task_tool";
      const named = raw.action ?? object(raw.params)?.action;
      const action = legacy && typeof named === "string" && Object.hasOwn(legacyActions, named) ? named as LegacyAction : undefined;
      const operation = legacy ? action && legacyActions[action] : studioOperation(tool.id);
      const format = (result: ReturnType<typeof studioFailure> | { ok: true; data: ObjectRecord }): ObjectRecord => {
        if (!legacy) return result;
        const timestamp = new Date().toISOString();
        if (result.ok && action) return { success: true, action, data: legacySuccess(action, result.data), timestamp };
        if (result.ok) return result;
        const codes: Partial<Record<typeof result.error.code, string>> = { PERMISSION_DENIED: "UNAUTHORIZED_ACTION", RESOURCE_UNAVAILABLE: "TASK_NOT_FOUND", INVALID_TRANSITION: "INVALID_STATUS_TRANSITION" };
        return { success: false, action: action ?? "query_tasks", error: { ...result.error, code: codes[result.error.code] ?? result.error.code }, timestamp };
      };

      if (!operation || !enabled.includes(operation)) {
        return format(legacy && !action ? studioFailure("INVALID_INPUT", "Choose a supported Studio task action.") : denial());
      }
      const actor = await contextScope(context, () => resolve(context)).catch(() => null);
      const requestId = requestIdentity(context, raw.requestId ?? object(raw.params)?.requestId, legacy);
      const write = accessLevel(operation) === "write";
      const identity: StudioMutationIdentity | undefined = context.credentialPrincipal?.tenantId && context.agentId && context.runId
        ? { tenantId: context.credentialPrincipal.tenantId, subjectKind: "agent", subjectId: context.agentId,
          operation, requestId: requestId ?? "", runId: context.runId, actorUserId: actor?.user.userId }
        : undefined;
      const finish = async (result: ReturnType<typeof studioFailure>, outcome = "denied") => {
        if (write) {
          if (identity) await mutations.record(identity, outcome, result.error.code);
          else mutations.recordFallback({
            organizationId: context.credentialPrincipal?.tenantId,
            agentId: context.agentId,
            runId: context.runId,
            operation,
            outcome,
            code: result.error.code,
          });
        }
        return format(result);
      };
      if (!actor || !tool.enabled || !actor.toolIds.has(tool.id) || tool.executionPolicy?.requiresApproval === true && !context.approvalGranted) {
        return finish(denial());
      }
      const approvalGranted = context.approvalGranted === true;
      try {
        await contextScope(context, () => resolveGrant(store, actor, tool, operation, undefined, approvalGranted));
      } catch (error) {
        return finish(studioErrorResult(error));
      }
      if (!legacy) {
        const schemaCheck = validateAgainstSchema(studioToolDescriptor(tool.id)!.inputSchema, raw);
        if (!schemaCheck.valid) {
          const issuePath = schemaCheck.issues[0]?.path ?? "";
          const details: Record<string, unknown> = {};
          const taskIndexMatch = /^\$\.tasks\[(\d+)\](?:\.([A-Za-z0-9_]+))?/.exec(issuePath);
          if (taskIndexMatch) {
            details.itemIndex = Number(taskIndexMatch[1]);
            if (taskIndexMatch[2]) details.field = taskIndexMatch[2];
          } else {
            const grantIndexMatch = /^\$\.toolGrants\[(\d+)\](?:\.([A-Za-z0-9_]+))?/.exec(issuePath);
            if (grantIndexMatch) {
              details.grantIndex = Number(grantIndexMatch[1]);
              if (grantIndexMatch[2]) details.field = grantIndexMatch[2];
            } else {
              const fieldMatch = /^\$\.([A-Za-z0-9_]+)/.exec(issuePath);
              if (fieldMatch) details.field = fieldMatch[1];
            }
          }
          return finish(studioFailure(
            "INVALID_INPUT",
            "The supplied fields do not match the Studio tool schema.",
            Object.keys(details).length > 0 ? details : undefined,
          ));
        }
      }
      try {
        if (Buffer.byteLength(JSON.stringify(raw), "utf8") > STUDIO_TOOL_REQUEST_BYTES) {
          return finish(studioFailure("INVALID_INPUT", "The request exceeds the Studio size limit."));
        }
        const args = normalizedIntent(operation, legacy ? translateLegacy(action!, raw) : raw);
        let assignmentScope: Awaited<ReturnType<typeof resolveGrant>> | undefined;
        const execute = async (tx: StudioStore, current: StudioActor, grant: Awaited<ReturnType<typeof resolveGrant>>) =>
          operation === "agent_create" ? createStudioAgent(tx, current, args)
            : new StudioBoardToolHandlers(deps.tasks()).execute(tx, operation, { actor: current, scope: grant, args, legacy, assignmentScope, observedRevision: (id) => observations.get(context, id) });
        if (!write) {
          return await contextScope(context, async () => {
            const current = await resolve(context);
            if (!current) forbidden();
            const grant = await resolveGrant(store, current, tool, operation, undefined, approvalGranted);
            const { data } = await execute(store, current, grant);
            const output = format({ ok: true, data });
            if (!studioResultFits(output)) return format(studioFailure("INVALID_INPUT", "The result exceeds the Studio size limit."));
            const records = Array.isArray(data.tasks) ? data.tasks : data.task ? [data.task] : [];
            for (const value of records) {
              const task = object(value);
              if (typeof task?.taskId === "string" && typeof task.revision === "string") observations.observe(context, task.taskId, task.revision);
            }
            return output;
          });
        }
        if (!requestId || !identity) return finish(studioFailure("INVALID_INPUT", "Provide a logical request ID.", { field: "requestId" }));
        if (!durable) return finish(studioFailure("TEMPORARILY_UNAVAILABLE", "Durable Studio writes are unavailable in this run."), "failed");
        let appliedActor = actor;
        let granted: Awaited<ReturnType<typeof resolveGrant>>;
        const result = await mutations.run(identity, args, async (tx, refs) => {
          const current = await resolve(context);
          if (!current) forbidden();
          appliedActor = current;
          granted = await resolveGrant(tx, current, tool, operation, undefined, approvalGranted);
          await assertReferences(tx, current, granted, refs);
          if (operation === "agent_create") {
            if (granted.kind !== "organization") forbidden();
            await prepareAgentCreation(tx, current, args);
          } else if (wantsAssignment(operation as BoardOperation, args)) {
            const assignId = studioToolId("task_assign");
            const assignTool = legacy ? tool : await tx.getTool(assignId, current.user);
            if (!assignTool) forbidden();
            assignmentScope = await resolveGrant(tx, current, assignTool, "task_assign", undefined, approvalGranted);
            await assertReferences(tx, current, assignmentScope, refs.filter((ref) => ref.kind === "project" || ref.kind === "workspace"));
          }
        }, async (tx) => {
          const prepared = await execute(tx, appliedActor, granted);
          if (!studioResultFits(format({ ok: true, data: prepared.data }))) {
            throw new StudioOperationError(studioFailure("INVALID_INPUT", "The reply is too large. Submit a smaller operation."));
          }
          return prepared;
        }, signal);
        return format(result);
      } catch (error) {
        return finish(studioErrorResult(error), "failed");
      }
    },
  };
}
