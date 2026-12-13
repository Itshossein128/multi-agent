import { createHash, randomUUID } from "node:crypto";
import { ConfigurationValidationError } from "@multi-agent/types";
import { STUDIO_TOOL_RESULT_BYTES, studioFailure, type StudioToolResult } from "../../../../src/tools/studioToolContracts";
import type { StudioStore, StudioToolReceiptKey, StudioToolReference } from "../../../../src/studio/contracts";
import type { OrganizationScopeRunner } from "../../../../src/studio/infrastructure/organizationJobScope";
import { InMemoryStudioStore } from "../../../../src/studio/infrastructure/in-memory-studio-store";
import { log } from "../logging";
import { StudioOperationError } from "./studioToolPolicyService";

export interface StudioMutationIdentity extends StudioToolReceiptKey {
  runId?: string;
  actorUserId?: string;
}

export interface StudioPreparedResult {
  data: Record<string, unknown>;
  references?: StudioToolReference[];
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
  });
}

export function studioResultFits(value: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(value), "utf8") <= STUDIO_TOOL_RESULT_BYTES;
}

export function studioErrorResult(error: unknown): StudioToolResult & { ok: false } {
  if (error instanceof StudioOperationError) return error.result;
  if (error instanceof ConfigurationValidationError) return studioFailure("INVALID_INPUT", "The supplied fields contain disallowed secret or configuration values.");
  if (error instanceof Error && error.message === "REQUEST_CONFLICT") return studioFailure("REQUEST_CONFLICT", "The logical request conflicts with an existing request.");
  if (error instanceof Error && error.message === "BOARD_CONFLICT") return studioFailure("BOARD_CONFLICT", "The task changed. Read the current task before retrying.");
  return studioFailure("TEMPORARILY_UNAVAILABLE", "The operation could not be completed. Retry the same request ID.", undefined, true);
}

function auditOutcome(code: string): string {
  if (["PERMISSION_DENIED", "RESOURCE_UNAVAILABLE", "GRANT_NOT_DELEGABLE", "INVALID_INPUT", "INVALID_TRANSITION", "DEPENDENCY_BLOCKED"].includes(code)) return "denied";
  if (["REQUEST_CONFLICT", "BOARD_CONFLICT"].includes(code)) return "conflicted";
  return "failed";
}

export class StudioToolMutationService {
  constructor(private readonly store: StudioStore, private readonly scope?: OrganizationScopeRunner) {}

  async record(id: StudioMutationIdentity, outcome: string, code?: string, tx?: StudioStore, attemptId = randomUUID()): Promise<void> {
    const details = {
      attemptId,
      agentId: id.subjectKind === "agent" ? id.subjectId : undefined,
      runId: id.runId,
      operation: id.operation,
      outcome,
      ...(code ? { code } : {}),
    };
    const persist = (store: StudioStore) => store.appendOrganizationAudit({
      organizationId: id.tenantId, actorUserId: id.actorUserId, action: "studio.tool.mutation", details,
    });
    if (tx) {
      await persist(tx);
      return;
    }
    try {
      if (this.scope) await this.scope({ organizationId: id.tenantId, source: "studio.tool.audit" }, () => persist(this.store));
      else await persist(this.store);
    } catch {
      log.warn("studio.tool.mutation", { organizationId: id.tenantId, ...details });
    }
  }

  recordFallback(
    entry: { organizationId?: string; agentId?: string; runId?: string; operation: string; outcome: string; code?: string },
    attemptId = randomUUID(),
  ): void {
    log.warn("studio.tool.mutation", {
      attemptId,
      ...(entry.organizationId ? { organizationId: entry.organizationId } : {}),
      ...(entry.agentId ? { agentId: entry.agentId } : {}),
      ...(entry.runId ? { runId: entry.runId } : {}),
      operation: entry.operation,
      outcome: entry.outcome,
      ...(entry.code ? { code: entry.code } : {}),
    });
  }

  async run(
    id: StudioMutationIdentity,
    input: Record<string, unknown>,
    authorize: (store: StudioStore, references: readonly StudioToolReference[]) => Promise<void>,
    apply: (store: StudioStore) => Promise<StudioPreparedResult>,
    signal?: AbortSignal,
  ): Promise<StudioToolResult> {
    const attemptId = randomUUID();
    try {
      const fingerprint = createHash("sha256").update("studio-tool-v1:").update(stableJson(input)).digest("hex");
      const operation = async (tx: StudioStore): Promise<StudioToolResult> => {
        signal?.throwIfAborted();
        await authorize(tx, []);
        const reserved = await tx.claimStudioToolReceipt(id, fingerprint);
        if (!reserved) {
          const receipt = await tx.getStudioToolReceipt(id);
          if (!receipt?.data) throw new Error("Missing committed replay");
          await authorize(tx, receipt.references);
          if (receipt.fingerprint !== fingerprint) {
            throw new StudioOperationError(studioFailure("REQUEST_CONFLICT", "The request ID was already used for different inputs."));
          }
          await this.record(id, "replayed", undefined, tx, attemptId);
          return { ok: true, data: receipt.data };
        }
        const { data, references } = await apply(tx);
        const result = { ok: true, data } as const;
        if (!studioResultFits(result)) {
          throw new StudioOperationError(studioFailure("INVALID_INPUT", "The result exceeds the size limit. Submit a smaller request."));
        }
        await tx.completeStudioToolReceipt(id, data, references ?? []);
        await this.record(id, "committed", undefined, tx, attemptId);
        signal?.throwIfAborted();
        return result;
      };
      const execute = () => this.store instanceof InMemoryStudioStore
        ? this.store.organizationTransaction(id.tenantId, operation) : this.store.transaction(operation);
      return this.scope ? await this.scope({ organizationId: id.tenantId, source: "studio.tool.mutation" }, execute) : await execute();
    } catch (error) {
      const result = studioErrorResult(error);
      await this.record(id, auditOutcome(result.error.code), result.error.code, undefined, attemptId);
      return result;
    }
  }
}
