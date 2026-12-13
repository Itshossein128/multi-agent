import { ConfigurationValidationError } from "@multi-agent/types";
import type { StudioStore } from "../../../../../src/studio/contracts";
import type { RequestPrincipal } from "../../auth/principal";
import { ApiError, CodedApiError } from "../shared/http";
import { StudioToolMutationService, type StudioPreparedResult } from "../../studio/studioToolMutationService";
import { StudioOperationError } from "../../studio/studioToolPolicyService";
import { studioFailure, type StudioToolErrorCode } from "../../../../../src/tools/studioToolContracts";

export function restMutationError(error: unknown): never {
  if (error instanceof ConfigurationValidationError) {
    throw new StudioOperationError(studioFailure("INVALID_INPUT", error.message));
  }
  if (error instanceof CodedApiError && ["BOARD_CONFLICT", "INVALID_TRANSITION", "DEPENDENCY_BLOCKED"].includes(error.code)) {
    throw new StudioOperationError(studioFailure(error.code as StudioToolErrorCode, error.message, error.details as Record<string, unknown>));
  }
  if (error instanceof ApiError && error.status < 500) {
    const code = error.status === 404 ? "RESOURCE_UNAVAILABLE" : error.status === 403 ? "PERMISSION_DENIED" : "INVALID_INPUT";
    throw new StudioOperationError(studioFailure(code, code === "RESOURCE_UNAVAILABLE" ? "The requested resource is unavailable." : error.message));
  }
  throw error;
}

export async function studioRestMutation(
  store: StudioStore,
  principal: RequestPrincipal,
  operation: string,
  requestId: string,
  input: Record<string, unknown>,
  apply: (tx: StudioStore) => Promise<StudioPreparedResult>,
  recheck: (tx: StudioStore, references: NonNullable<StudioPreparedResult["references"]>) => Promise<void>,
): Promise<Record<string, unknown>> {
  if (!requestId.trim() || requestId.length > 200) throw new ApiError(400, "Invalid Idempotency-Key");
  const mutation = new StudioToolMutationService(store);
  const result = await mutation.run(
    { tenantId: principal.tenantId, subjectKind: "user", subjectId: principal.userId, actorUserId: principal.userId, operation, requestId },
    input,
    async (tx, refs) => {
      try { await recheck(tx, [...refs]); } catch (error) { restMutationError(error); }
    },
    async (tx) => {
      try { return await apply(tx); } catch (error) { return restMutationError(error); }
    },
  );
  if (result.ok) return result.data;
  const { code, message, details } = result.error;
  const status = code === "RESOURCE_UNAVAILABLE" ? 404 : code === "PERMISSION_DENIED" ? 403
    : code === "TEMPORARILY_UNAVAILABLE" ? 503 : code === "INVALID_INPUT" ? 400 : 409;
  throw new CodedApiError(status, message, code, details);
}

export async function checkStudioRestReferences(
  store: StudioStore, principal: RequestPrincipal, refs: NonNullable<StudioPreparedResult["references"]>,
): Promise<void> {
  for (const { id, kind } of refs) {
    const value = kind === "task" ? await store.getTask(id, principal)
      : kind === "agent" ? await store.getAgent(id, principal)
        : kind === "project" ? await store.getProject(id, principal)
          : kind === "workspace" ? await store.getWorkspace(id, principal)
            : await store.getWorkflow(id, principal);
    if (!value) throw new ApiError(404, "The requested resource is unavailable.");
  }
}
