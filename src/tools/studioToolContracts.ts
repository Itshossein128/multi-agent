import type { SkillRecord, ToolRecord } from "@multi-agent/types";

export const STUDIO_TOOL_REQUEST_BYTES = 1024 * 1024;
export const STUDIO_TOOL_RESULT_BYTES = 256 * 1024;
export const STUDIO_TASK_LEGACY = "studio_task_tool";

export const STUDIO_OPERATIONS = [
  "task_get", "task_create", "task_transition", "task_list", "task_bulk_create",
  "task_assign", "task_comment_add", "agent_create",
] as const;
export type StudioOperation = typeof STUDIO_OPERATIONS[number];
export type StudioResourceScope =
  | { kind: "organization" }
  | { kind: "project"; projectId: string }
  | { kind: "workspace"; workspaceId: string };
export interface StudioToolGrant {
  toolId: string;
  accessLevel: "read" | "write";
  resourceScope: StudioResourceScope;
  toolFingerprint?: string;
}
export interface StudioToolPolicy {
  tenantId: string;
  agentId: string;
  version: number;
  restricted?: boolean;
  invocation: StudioToolGrant[];
  delegation: StudioToolGrant[];
  updatedBy: string;
  updatedAt: string;
}
export interface StudioCallContext {
  runId?: string;
  nodeId?: string;
  agentId?: string;
  authorizedToolIds?: readonly string[];
  /** Step-scoped snapshotted Studio skills authorized for read-only `read_skill` lookup. */
  authorizedSkills?: readonly SkillRecord[];
  credentialPrincipal?: { tenantId: string; principalId: string };
  idempotencyKey?: string;
  approvalGranted?: boolean;
}
export type StudioToolErrorCode =
  | "INVALID_INPUT" | "PERMISSION_DENIED" | "RESOURCE_UNAVAILABLE" | "INVALID_TRANSITION"
  | "DEPENDENCY_BLOCKED" | "BOARD_CONFLICT" | "GRANT_NOT_DELEGABLE" | "REQUEST_CONFLICT"
  | "TEMPORARILY_UNAVAILABLE";
export type StudioToolResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: { code: StudioToolErrorCode; message: string; retryable: boolean; details?: Record<string, unknown> } };

export function studioFailure(code: StudioToolErrorCode, message: string, details?: Record<string, unknown>, retryable = false): StudioToolResult & { ok: false } {
  return { ok: false, error: { code, message, retryable, ...(details ? { details } : {}) } };
}

export interface StudioToolRuntimeAdapter {
  handles(tool: ToolRecord): boolean;
  discover(tools: readonly ToolRecord[], context: StudioCallContext): Promise<ToolRecord[]>;
  authorizeRegularTool(tool: ToolRecord, context: StudioCallContext): Promise<boolean>;
  invoke(tool: ToolRecord, args: Record<string, unknown>, context: StudioCallContext, signal: AbortSignal): Promise<Record<string, unknown>>;
  /** Drop legacy task observations bound to this execution step. */
  releaseStep?(context: StudioCallContext): void;
}
