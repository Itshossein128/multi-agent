/**
 * Conversation authorization, availability, and audit (Feature 024).
 */

import {
  CONVERSATION_AVAILABILITY_COPY,
  type AgentRecord,
  type ConversationAvailability,
  type Run,
} from "@multi-agent/types";
import type { RequestPrincipal } from "../../auth/principal";
import { permissionsForRole } from "../../auth/organizationPermissions";
import type { OrganizationAuditEntry, StudioStore } from "../../../../../src/studio/contracts";
import {
  asyncLocalOrganizationScopeRunner,
  type OrganizationScopeRunner,
} from "../../../../../src/studio/infrastructure/organizationJobScope";
import { redact } from "../../adapters/langGraphEventAdapter";
import type { RunStoreContract } from "../runStore";
import type { RunInitiatorKind } from "../runOrganizationAccess";
import type { StoredAgentConversation } from "./contracts";

export const CONVERSATION_POLICY_FORBIDDEN = "FORBIDDEN";

export class ConversationAccessError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ConversationAccessError";
    this.status = status;
    this.code = code;
  }
}

export type ConversationAgentContinuityErrorCode = "AGENT_DELETED" | "AGENT_PROVIDER_CHANGED";

export class ConversationAgentContinuityError extends Error {
  constructor(
    readonly errorCode: ConversationAgentContinuityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ConversationAgentContinuityError";
  }
}

export type ConversationWriteDenialReason =
  | "not_found"
  | "organization_inactive"
  | "membership_inactive"
  | "missing_permission"
  | "not_initiator_or_admin";

export interface ConversationPolicyDeps {
  canAccessRun: (principal: RequestPrincipal | undefined, runId: string, readOnly?: boolean) => boolean;
  getRun: (runId: string) => { run: Run } | undefined;
  studioStore?: Pick<StudioStore, "getOrganizationProfile" | "getMembership" | "appendOrganizationAudit" | "getAgent">;
  scopeRunner?: OrganizationScopeRunner;
}

export interface ConversationPolicyAuditContext {
  conversationId?: string;
  runId: string;
  exchangeId?: string;
}

export interface AvailabilityInput {
  conversation: Pick<
    StoredAgentConversation,
    | "availabilityState"
    | "continuationKind"
    | "retentionExpiresAt"
    | "backendType"
    | "provider"
    | "agentId"
    | "executionOwnerId"
    | "executionLeaseExpiresAt"
  >;
  /** Effective write permission for this principal (false → not_permitted). */
  canWrite: boolean;
  /** `null` = agent deleted; `undefined` = skip agent checks; record = compare provider. */
  agent?: AgentRecord | null;
  inProgress?: boolean;
  now?: Date;
  legacyPlaceholder?: boolean;
}

export interface AvailabilityResult {
  availability: ConversationAvailability;
  availabilityMessage: string;
  canSendMessage: boolean;
  canStartFresh: boolean;
}

export interface ResolveAvailabilityInput {
  conversation: StoredAgentConversation;
  run: Run;
  principal: RequestPrincipal | undefined;
  agentRecord?: AgentRecord | null;
  now?: Date;
  pendingInProgress?: boolean;
  legacyPlaceholder?: boolean;
}

export type ConversationPolicyAuditAction =
  | "conversation.message_submitted"
  | "conversation.policy_denied"
  | "conversation.access_denied"
  | "conversation.approval_requested"
  | "conversation.approval_resolved"
  | "conversation.exchange_cancelled"
  | "conversation.fresh_created"
  | "conversation.session_unavailable";

/** Mirrors `RunApiService.canAccess` (404 non-disclosure on denial). */
export function canAccessRun(
  store: RunStoreContract,
  principal: RequestPrincipal | undefined,
  runId: string,
  readOnly = false,
): boolean {
  if (!principal) return false;
  const entry = store.get(runId);
  if (!entry) return false;
  const ownerId = entry.run.ownerId ?? entry.memoryOwner?.principalId;
  const tenantId = entry.run.tenantId ?? entry.memoryOwner?.tenantId;
  return Boolean(
    ownerId
      && tenantId
      && (ownerId === principal.userId || (readOnly && principal.permissions?.includes("runs.read_all")))
      && tenantId === principal.tenantId,
  );
}

export function conversationPolicyDepsFromRunStore(
  runStore: RunStoreContract,
  studioStore?: ConversationPolicyDeps["studioStore"],
  scopeRunner?: OrganizationScopeRunner,
): ConversationPolicyDeps {
  return {
    canAccessRun: (principal, runId, readOnly) => canAccessRun(runStore, principal, runId, readOnly),
    getRun: (runId) => runStore.get(runId),
    studioStore,
    scopeRunner,
  };
}

export function resolvedRunInitiatorKind(run: Run): RunInitiatorKind {
  if (run.serverInitiated === true) return run.initiatorKind ?? "service";
  return run.initiatorKind ?? "user";
}

export function isUserRunInitiator(principal: RequestPrincipal, run: Run): boolean {
  return resolvedRunInitiatorKind(run) === "user" && (run.ownerId ?? "") === principal.userId;
}

function agentProvider(agent: AgentRecord): string {
  const backend = agent.backend;
  return "provider" in backend && typeof backend.provider === "string"
    ? backend.provider
    : backend.type;
}

function agentMatchesConversation(agent: AgentRecord, conversation: Pick<StoredAgentConversation, "backendType" | "provider">): boolean {
  return agent.backend.type === conversation.backendType && agentProvider(agent) === conversation.provider;
}

export class ConversationPolicyService {
  constructor(private readonly deps: ConversationPolicyDeps) {}

  canRead(principal: RequestPrincipal | undefined, runId: string): boolean {
    return this.deps.canAccessRun(principal, runId, true);
  }

  assertCanRead(principal: RequestPrincipal | undefined, runId: string): void {
    if (!this.canRead(principal, runId)) {
      throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
    }
  }

  /**
   * Write authorization (FR-024/025). Throws 404 if no read access, else 403.
   */
  async assertCanWrite(
    principal: RequestPrincipal | undefined,
    runOrId: Run | string,
    audit?: ConversationPolicyAuditContext,
  ): Promise<Run> {
    const run = typeof runOrId === "string" ? this.requireRun(principal, runOrId) : runOrId;
    this.assertCanRead(principal, run.id);
    if (!principal) {
      throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
    }
    const denial = await this.evaluateWriteAccess(principal, run);
    if (denial) {
      await this.auditAccessDenied(principal, run, denial, audit);
      throw new ConversationAccessError(
        403,
        CONVERSATION_POLICY_FORBIDDEN,
        CONVERSATION_AVAILABILITY_COPY.not_permitted,
      );
    }
    return run;
  }

  private requireRun(principal: RequestPrincipal | undefined, runId: string): Run {
    this.assertCanRead(principal, runId);
    const entry = this.deps.getRun(runId);
    if (!entry) throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
    return entry.run;
  }

  private runInScope<T>(organizationId: string, source: string, fn: () => Promise<T>): Promise<T> {
    const normalized = organizationId.trim();
    if (!normalized) return fn();
    const runner = this.deps.scopeRunner ?? asyncLocalOrganizationScopeRunner;
    return runner({ organizationId: normalized, principalKind: "service", source }, fn);
  }

  /** Re-verify sender at exchange execution (FR-025) using current membership, not JWT claims. */
  async evaluateWriteAccessForUser(
    userId: string,
    tenantId: string,
    run: Run,
  ): Promise<ConversationWriteDenialReason | null> {
    const store = this.deps.studioStore;
    if (store) {
      const organizationId = (run.tenantId ?? tenantId)?.trim();
      if (!organizationId) return "not_found";
      return this.runInScope(organizationId, "conversation.policy_check", async () => {
        const profile = await store.getOrganizationProfile({ userId, tenantId: organizationId });
        if (!profile || profile.status !== "active") return "organization_inactive";
        const membership = await store.getMembership(organizationId, userId);
        if (!membership || membership.status !== "active") return "membership_inactive";
        const permissions = permissionsForRole(membership.role);
        return this.evaluateWriteAccess({ userId, tenantId: organizationId, permissions }, run);
      });
    }
    return this.evaluateWriteAccess({ userId, tenantId }, run);
  }

  async evaluateWriteAccess(
    principal: RequestPrincipal,
    run: Run,
  ): Promise<ConversationWriteDenialReason | null> {
    const organizationId = (run.tenantId ?? principal.tenantId)?.trim();
    if (!organizationId) return "not_found";

    const store = this.deps.studioStore;
    if (store) {
      const profile = await store.getOrganizationProfile({
        userId: principal.userId,
        tenantId: organizationId,
      });
      if (!profile || profile.status !== "active") return "organization_inactive";

      const membership = await store.getMembership(organizationId, principal.userId);
      if (!membership || membership.status !== "active") return "membership_inactive";

      const role = membership.role;
      const isAdminOwner = role === "admin" || role === "owner";
      const hasExecute = permissionsForRole(role).includes("runs.execute");
      if (!hasExecute) return "missing_permission";

      if (isUserRunInitiator(principal, run) || isAdminOwner) return null;
      return "not_initiator_or_admin";
    }

    const hasExecute =
      principal.permissions === undefined
      || principal.permissions.includes("runs.execute");
    if (!hasExecute) return "missing_permission";
    if (isUserRunInitiator(principal, run)) return null;
    const isAdminOwner =
      principal.permissions?.includes("runs.read_all")
      || principal.permissions?.includes("org.update");
    if (!isAdminOwner) return "not_initiator_or_admin";
    return null;
  }

  async resolveAvailability(input: ResolveAvailabilityInput): Promise<AvailabilityResult> {
    const canWrite = input.principal
      ? (await this.evaluateWriteAccess(input.principal, input.run)) === null
      && this.deps.canAccessRun(input.principal, input.run.id, true)
      : false;
    const inProgress = input.pendingInProgress ?? this.conversationTurnInProgress(input.conversation);
    return this.resolveAvailabilityState({
      conversation: input.conversation,
      canWrite,
      agent: input.agentRecord,
      inProgress,
      now: input.now,
      legacyPlaceholder: input.legacyPlaceholder,
    });
  }

  resolveAvailabilityState(input: AvailabilityInput): AvailabilityResult {
    if (input.legacyPlaceholder) {
      return this.result("no_conversation_recorded", false, input.canWrite);
    }
    if (!input.canWrite) {
      return this.result("not_permitted", false, false);
    }
    if (input.agent === null) {
      return this.result("agent_deleted", false, false);
    }
    if (input.agent !== undefined && !agentMatchesConversation(input.agent, input.conversation)) {
      return this.result("agent_provider_changed", false, true);
    }
    const now = input.now ?? new Date();
    if (Date.parse(input.conversation.retentionExpiresAt) <= now.getTime()) {
      return this.result("retention_expired", false, true);
    }
    if (input.conversation.availabilityState === "no_session_created") {
      return this.result("no_session_created", false, true);
    }
    if (input.conversation.availabilityState === "provider_cannot_resume") {
      return this.result("provider_cannot_resume", false, true);
    }
    if (input.conversation.availabilityState === "session_unavailable") {
      return this.result("session_unavailable", false, true);
    }
    if (input.inProgress) {
      return this.result("call_in_progress", true, false);
    }
    return this.result("continuable", true, false);
  }

  assertCurrentAgentContinuable(
    conversation: Pick<StoredAgentConversation, "backendType" | "provider" | "agentId">,
    agent: AgentRecord | null | undefined,
  ): void {
    const denial = this.currentAgentContinuityDenial(conversation, agent);
    if (denial) {
      throw new ConversationAgentContinuityError(denial.code, denial.message);
    }
  }

  currentAgentContinuityDenial(
    conversation: Pick<StoredAgentConversation, "backendType" | "provider" | "agentId">,
    agent: AgentRecord | null | undefined,
  ): { code: ConversationAgentContinuityErrorCode; message: string } | null {
    if (!agent) {
      return { code: "AGENT_DELETED", message: CONVERSATION_AVAILABILITY_COPY.agent_deleted };
    }
    if (!agentMatchesConversation(agent, conversation)) {
      return {
        code: "AGENT_PROVIDER_CHANGED",
        message: CONVERSATION_AVAILABILITY_COPY.agent_provider_changed,
      };
    }
    return null;
  }

  /**
   * Re-fetch authoritative agent at exchange start (FR-026).
   * Returns null when deleted.
   */
  async fetchAuthoritativeAgent(agentId: string): Promise<AgentRecord | null> {
    const store = this.deps.studioStore;
    if (!store?.getAgent) return null;
    try {
      return await store.getAgent(agentId);
    } catch {
      return null;
    }
  }

  private conversationTurnInProgress(conversation: Pick<StoredAgentConversation, "executionOwnerId" | "executionLeaseExpiresAt">): boolean {
    return Boolean(
      conversation.executionOwnerId
        && conversation.executionLeaseExpiresAt
        && Date.parse(conversation.executionLeaseExpiresAt) > Date.now(),
    );
  }

  async auditAccessDenied(
    principal: RequestPrincipal | undefined,
    run: Run,
    reason: ConversationWriteDenialReason | string,
    context?: ConversationPolicyAuditContext,
  ): Promise<void> {
    await this.auditConversationEvent("conversation.access_denied", principal, run, { reason }, context);
  }

  async auditPolicyDenied(
    principal: RequestPrincipal | undefined,
    run: Run,
    reason: string,
    context?: ConversationPolicyAuditContext,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    await this.auditConversationEvent(
      "conversation.policy_denied",
      principal,
      run,
      { reason, ...extra },
      context,
    );
  }

  async auditConversationEvent(
    action: ConversationPolicyAuditAction,
    principal: RequestPrincipal | undefined,
    run: Run,
    details?: Record<string, unknown>,
    context?: ConversationPolicyAuditContext,
  ): Promise<void> {
    const organizationId = (run.tenantId ?? principal?.tenantId)?.trim();
    if (!organizationId) return;
    await this.audit({
      organizationId,
      actorUserId: principal?.userId ?? null,
      action,
      details: {
        ...this.auditPayload(context),
        ...details,
      },
    });
  }

  async audit(entry: OrganizationAuditEntry): Promise<void> {
    const store = this.deps.studioStore;
    if (!store?.appendOrganizationAudit) return;
    try {
      await this.runInScope(entry.organizationId, "conversation.audit", () =>
        store.appendOrganizationAudit({
          ...entry,
          details: entry.details ? redact(entry.details) as Record<string, unknown> : undefined,
        }),
      );
    } catch {
      // Audit failures must not block conversation control plane.
    }
  }

  private auditPayload(context?: ConversationPolicyAuditContext): Record<string, unknown> {
    if (!context) return {};
    return redact({
      runId: context.runId,
      ...(context.conversationId ? { conversationId: context.conversationId } : {}),
      ...(context.exchangeId ? { exchangeId: context.exchangeId } : {}),
    }) as Record<string, unknown>;
  }

  private result(
    availability: ConversationAvailability,
    canSendMessage: boolean,
    canStartFresh: boolean,
  ): AvailabilityResult {
    return {
      availability,
      availabilityMessage: CONVERSATION_AVAILABILITY_COPY[availability],
      canSendMessage,
      canStartFresh,
    };
  }
}