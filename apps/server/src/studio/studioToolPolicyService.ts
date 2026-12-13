import { createHash } from "node:crypto";
import type { ToolRecord } from "@multi-agent/types";
import type { StudioStore, StudioTask, StudioToolReference } from "../../../../src/studio/contracts";
import { studioOperation, studioToolId } from "../../../../src/tools/studioToolCatalog";
import { studioFailure, type StudioOperation, type StudioResourceScope, type StudioToolGrant, type StudioToolPolicy, type StudioToolResult } from "../../../../src/tools/studioToolContracts";
import type { StudioActor } from "../runtime/studioToolRunContext";

export class StudioOperationError extends Error {
  constructor(readonly result: StudioToolResult & { ok: false }) {
    super(result.error.message);
  }
}

export function forbidden(): never {
  throw new StudioOperationError(studioFailure("PERMISSION_DENIED", "The operation is not permitted."));
}
export function unavailable(): never {
  throw new StudioOperationError(studioFailure("RESOURCE_UNAVAILABLE", "The requested resource is unavailable."));
}
export function invalid(message: string, field?: string): never {
  throw new StudioOperationError(studioFailure("INVALID_INPUT", message, field ? { field } : undefined));
}
export function deniedGrant(index?: number): never {
  throw new StudioOperationError(studioFailure("GRANT_NOT_DELEGABLE", "The requested grant cannot be delegated.", index === undefined ? undefined : { grantIndex: index }));
}

export const organizationScope: StudioResourceScope = { kind: "organization" };

export function accessLevel(operation: StudioOperation): "read" | "write" {
  return operation === "task_get" || operation === "task_list" ? "read" : "write";
}

export function withinScope(scope: StudioResourceScope, projectId: string, workspaceId?: string | null): boolean {
  switch (scope.kind) {
    case "organization": return true;
    case "project": return scope.projectId === projectId;
    case "workspace": return scope.workspaceId === workspaceId;
  }
}

export async function resolveGrant(
  store: StudioStore,
  actor: StudioActor,
  tool: ToolRecord,
  operation: StudioOperation,
  policy?: StudioToolPolicy | null,
  approvalGranted?: boolean,
): Promise<StudioResourceScope> {
  const role = accessLevel(operation) === "read" ? "resources.read" : "resources.write";
  if (!actor.toolIds.has(tool.id) || !actor.user.permissions?.includes(role)) forbidden();
  const live = await store.getTool(tool.id, actor.user);
  if (!live || !live.enabled || live.name !== tool.name || live.executionPolicy?.requiresApproval === true && approvalGranted === false) forbidden();
  const current = policy === undefined ? await store.getStudioToolPolicy(actor.tenantId, actor.agentId) : policy;
  if (!current && tool.name === "studio_task_tool" && operation !== "agent_create") return organizationScope;
  const grant = current?.invocation.find((entry) => entry.toolId === studioToolId(operation) && entry.accessLevel === accessLevel(operation));
  if (!grant) forbidden();
  return grant.resourceScope;
}

export function dataOnlyFingerprint(tool: ToolRecord): string | undefined {
  if (!tool.enabled || tool.category !== "function" || tool.impact !== "read-only" || Object.keys(tool.configuration).length !== 0 || studioOperation(tool.id)) return undefined;
  return createHash("sha256").update(JSON.stringify([tool.id, tool.name, tool.inputSchema, tool.outputSchema])).digest("hex");
}

export async function authorizeRegularTool(store: StudioStore, actor: StudioActor, tool: ToolRecord, policy: StudioToolPolicy | null): Promise<boolean> {
  if (!actor.toolIds.has(tool.id)) return false;
  if (!policy?.restricted) return true;
  const live = await store.getTool(tool.id, actor.user);
  const grant = policy.invocation.find((entry) => entry.toolId === tool.id && entry.accessLevel === "read");
  return Boolean(live && grant?.toolFingerprint && dataOnlyFingerprint(live) === grant.toolFingerprint && dataOnlyFingerprint(tool) === grant.toolFingerprint);
}

export async function assertReferences(store: StudioStore, actor: StudioActor, scope: StudioResourceScope, refs: readonly StudioToolReference[]): Promise<void> {
  for (const { kind, id } of refs) {
    const principal = actor.user;
    if (kind === "task") {
      const task = await store.getTask(id, principal);
      if (!task || !withinScope(scope, task.projectId, task.workspaceId)) unavailable();
    } else if (kind === "project") {
      const project = await store.getProject(id, principal);
      if (!project || (scope.kind === "project" && scope.projectId !== id)) unavailable();
      if (scope.kind === "workspace") {
        const workspace = await store.getWorkspace(scope.workspaceId, principal);
        if (!workspace || workspace.projectId !== id) unavailable();
      }
    } else if (kind === "workspace") {
      const workspace = await store.getWorkspace(id, principal);
      if (!workspace || !withinScope(scope, workspace.projectId, workspace.id)) unavailable();
    } else if (kind === "workflow") {
      if (!await store.getWorkflow(id, principal)) unavailable();
    } else if (!await store.getAgent(id, principal)) {
      unavailable();
    }
  }
}

export async function scopedTask(store: StudioStore, actor: StudioActor, scope: StudioResourceScope, id: string): Promise<StudioTask> {
  const task = await store.getTask(id, actor.user);
  if (!task || !withinScope(scope, task.projectId, task.workspaceId)) unavailable();
  return task;
}

export async function scopeCanDelegate(store: StudioStore, actor: StudioActor, parent: StudioResourceScope, child: StudioResourceScope): Promise<boolean> {
  if (child.kind === "organization") return parent.kind === "organization";
  if (child.kind === "project") {
    return Boolean(await store.getProject(child.projectId, actor.user))
      && (parent.kind === "organization" || (parent.kind === "project" && parent.projectId === child.projectId));
  }
  const workspace = await store.getWorkspace(child.workspaceId, actor.user);
  return Boolean(workspace && withinScope(parent, workspace.projectId, workspace.id));
}
