/**
 * HTTP-facing conversation API (Feature 024).
 */

import {
  type AgentConversationSummary,
  type ConversationDetailResponse,
  type ResolveConversationApprovalRequest,
  type RunConversationsResponse,
  type StartFreshConversationRequest,
  type SubmitConversationMessageResponse,
} from "@multi-agent/types";
import { ApiError } from "../shared/http";
import type { RequestPrincipal } from "../../auth/principal";
import {
  ConversationAccessError,
  ConversationCoordinatorError,
  ConversationPolicyService,
  ConversationRunner,
  ConversationCoordinator,
  markFinalOutputProducer,
  resolveDefaultConversationId,
  synthesizeLegacyConversations,
  toApprovalView,
  toExchangeView,
  type ConversationStoreContract,
  type StoredAgentConversation,
  getConversationRuntimeConfig,
} from "../../runtime/conversation";
import type { RunStoreContract } from "../../runtime/runStore";
import type { StudioStore } from "../../../../../src/studio/contracts";
import {
  assertApprovalDecisionAuthorized,
} from "./approvalAuthorization";
import type { StoredConversationApproval } from "../../runtime/conversation/contracts";

export interface ConversationApiServiceDeps {
  runStore: RunStoreContract;
  conversationStore: ConversationStoreContract;
  coordinator: ConversationCoordinator;
  policy: ConversationPolicyService;
  runner: ConversationRunner;
  getAgent: (agentId: string, runId: string) => Promise<import("@multi-agent/types").AgentRecord | null>;
  studioStore?: Pick<StudioStore, "getMembership">;
}

function toSummary(
  conversation: StoredAgentConversation,
  extras: {
    availability: AgentConversationSummary["availability"];
    availabilityMessage: string;
    canSendMessage: boolean;
    canStartFresh: boolean;
    pendingUserCount: number;
    inProgress: boolean;
    isFinalOutputProducer: boolean;
  },
): AgentConversationSummary {
  return {
    id: conversation.id,
    runId: conversation.runId,
    agentId: conversation.agentId,
    agentName: conversation.agentName,
    nodeId: conversation.nodeId,
    nodeName: conversation.nodeName,
    sessionMode: conversation.sessionMode,
    backendType: conversation.backendType,
    provider: conversation.provider,
    continuationKind: conversation.continuationKind,
    origin: conversation.origin,
    sourceConversationId: conversation.sourceConversationId,
    turnNumber: conversation.turnNumber,
    branchKey: conversation.branchKey,
    fanoutItemIndex: conversation.fanoutItemIndex,
    fanoutItemLabel: conversation.fanoutItemLabel,
    subgraphPath: conversation.subgraphPath,
    exchangeCount: conversation.exchangeCount,
    pendingUserCount: extras.pendingUserCount,
    inProgress: extras.inProgress,
    isFinalOutputProducer: extras.isFinalOutputProducer,
    availability: extras.availability,
    availabilityMessage: extras.availabilityMessage,
    canSendMessage: extras.canSendMessage,
    canStartFresh: extras.canStartFresh,
    lastActivityAt: conversation.lastActivityAt,
    retentionExpiresAt: conversation.retentionExpiresAt,
    createdAt: conversation.createdAt,
  };
}

export class ConversationApiService {
  constructor(private readonly deps: ConversationApiServiceDeps) {}

  private async enrichApprovalView(
    approval: StoredConversationApproval,
    principal: RequestPrincipal | undefined,
    tenantId: string,
    canWrite: boolean,
  ) {
    const base = toApprovalView(approval);
    const viewerAllowedDecisions: Array<"approved" | "rejected"> = [];
    if (canWrite && approval.status === "requested" && principal) {
      for (const decision of ["approved", "rejected"] as const) {
        try {
          await assertApprovalDecisionAuthorized({
            studioStore: this.deps.studioStore as StudioStore | undefined,
            principal,
            tenantId,
            approval,
            decision,
          });
          viewerAllowedDecisions.push(decision);
        } catch (error) {
          if (!(error instanceof ApiError) || ![400, 401, 403].includes(error.status)) {
            throw error;
          }
        }
      }
    }
    return {
      ...base,
      canDecide: viewerAllowedDecisions.length > 0,
      viewerAllowedDecisions,
    };
  }

  getStore(): ConversationStoreContract {
    return this.deps.conversationStore;
  }

  async assertConversationStreamAccess(
    runId: string,
    conversationId: string,
    principal: RequestPrincipal | undefined,
  ): Promise<void> {
    try {
      this.deps.policy.assertCanRead(principal, runId);
      const entry = this.deps.runStore.get(runId);
      if (!entry) throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      const tenantId = entry.run.tenantId ?? principal?.tenantId;
      if (!tenantId || tenantId !== principal?.tenantId) {
        throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      }
      const conversation = await this.deps.conversationStore.getConversation(conversationId);
      if (!conversation || conversation.runId !== runId || conversation.tenantId !== tenantId) {
        throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      }
    } catch (error) {
      this.mapError(error);
    }
  }

  /** @deprecated alias — prefer getStore() */
  getEventStore(): ConversationStoreContract {
    return this.getStore();
  }

  private mapError(error: unknown): never {
    if (error instanceof ConversationAccessError) {
      throw new ApiError(error.status as 400, error.message, { code: error.code });
    }
    if (error instanceof ConversationCoordinatorError) {
      throw new ApiError(error.status as 400, error.message, { code: error.code });
    }
    if (error && typeof error === "object" && "code" in error && "status" in error) {
      const e = error as { code: string; status: number; message: string };
      throw new ApiError(e.status as 400, e.message || e.code, { code: e.code });
    }
    throw error;
  }

  async listConversations(
    runId: string,
    principal: RequestPrincipal | undefined,
  ): Promise<RunConversationsResponse> {
    try {
      this.deps.policy.assertCanRead(principal, runId);
      const entry = this.deps.runStore.get(runId);
      if (!entry) throw new ConversationAccessError(404, "NOT_FOUND", "Not found");

      const canWrite = principal
        ? (await this.deps.policy.evaluateWriteAccess(principal, entry.run)) === null
        : false;

      let conversations = await this.deps.conversationStore.listByRun(runId, entry.run.tenantId);
      const events = this.deps.runStore.events(runId);
      let summaries: AgentConversationSummary[];

      if (conversations.length === 0) {
        summaries = synthesizeLegacyConversations({ run: entry.run, events });
        summaries = await Promise.all(summaries.map(async (s) => {
          const agent = await this.deps.getAgent(s.agentId, runId);
          const canStartFresh = canWrite && agent !== null;
          return {
            ...s,
            canStartFresh,
            canSendMessage: false,
            availability: canWrite ? s.availability : "not_permitted",
            availabilityMessage: canWrite
              ? s.availabilityMessage
              : "Only the run initiator or an organization admin/owner with run-execution permission can send messages.",
          };
        }));
      } else {
        const defaultId = resolveDefaultConversationId({
          conversations,
          workflow: entry.workflowSnapshot,
          events,
          run: entry.run,
        });
        summaries = [];
        for (const conversation of conversations) {
          const exchanges = await this.deps.conversationStore.listExchanges(conversation.id);
          const pendingUserCount = exchanges.filter((e) => e.source === "user" && e.status === "queued").length;
          const inProgress = exchanges.some((e) => e.status === "running" || e.status === "waiting_for_approval");
          const agent = await this.deps.getAgent(conversation.agentId, runId);
          const availability = this.deps.policy.resolveAvailabilityState({
            conversation,
            canWrite,
            agent: agent === undefined ? undefined : agent,
            inProgress,
          });
          summaries.push(toSummary(conversation, {
            ...availability,
            pendingUserCount,
            inProgress,
            isFinalOutputProducer: conversation.id === defaultId,
          }));
        }
        summaries = markFinalOutputProducer(summaries, defaultId);
      }

      const defaultConversationId = conversations.length
        ? resolveDefaultConversationId({
            conversations,
            workflow: entry.workflowSnapshot,
            events,
            run: entry.run,
          })
        : null;

      const activeUserExchangesCount = await this.deps.conversationStore.countActiveUserExchanges(
        runId,
        entry.run.tenantId,
      );

      return {
        runId,
        runStatus: entry.run.status,
        defaultConversationId,
        activeUserExchangesCount,
        maxMessageChars: getConversationRuntimeConfig().maxMessageChars,
        maxPendingPerConversation: getConversationRuntimeConfig().maxPendingPerConversation,
        conversations: summaries,
      };
    } catch (error) {
      this.mapError(error);
    }
  }

  async getConversation(
    runId: string,
    conversationId: string,
    principal: RequestPrincipal | undefined,
  ): Promise<ConversationDetailResponse> {
    try {
      this.deps.policy.assertCanRead(principal, runId);
      const entry = this.deps.runStore.get(runId);
      if (!entry) throw new ConversationAccessError(404, "NOT_FOUND", "Not found");

      if (conversationId.startsWith("legacy:")) {
        const legacy = synthesizeLegacyConversations({ run: entry.run, events: this.deps.runStore.events(runId) })
          .find((c) => c.id === conversationId);
        if (!legacy) throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
        const canWrite = principal
          ? (await this.deps.policy.evaluateWriteAccess(principal, entry.run)) === null
          : false;
        const agent = await this.deps.getAgent(legacy.agentId, runId);
        return {
          conversation: {
            ...legacy,
            canStartFresh: canWrite && agent !== null,
            canSendMessage: false,
            availability: canWrite ? legacy.availability : "not_permitted",
            availabilityMessage: canWrite
              ? legacy.availabilityMessage
              : "Only the run initiator or an organization admin/owner with run-execution permission can send messages.",
          },
          exchanges: [],
        };
      }

      const conversation = await this.deps.conversationStore.getConversation(conversationId);
      if (!conversation || conversation.runId !== runId) {
        throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      }

      const canWrite = principal
        ? (await this.deps.policy.evaluateWriteAccess(principal, entry.run)) === null
        : false;
      const exchanges = await this.deps.conversationStore.listExchanges(conversationId);
      const agent = await this.deps.getAgent(conversation.agentId, runId);
      const inProgress = exchanges.some((e) => e.status === "running" || e.status === "waiting_for_approval");
      const availability = this.deps.policy.resolveAvailabilityState({
        conversation,
        canWrite,
        agent: agent === undefined ? undefined : agent,
        inProgress,
      });
      const defaultId = resolveDefaultConversationId({
        conversations: await this.deps.conversationStore.listByRun(runId, entry.run.tenantId),
        workflow: entry.workflowSnapshot,
        events: this.deps.runStore.events(runId),
        run: entry.run,
      });

      const views = [];
      for (const exchange of exchanges) {
        const approvals = await Promise.all(
          (await this.deps.conversationStore.listApprovals(conversationId, exchange.id))
            .map((approval) => this.enrichApprovalView(approval, principal, conversation.tenantId, canWrite)),
        );
        views.push(toExchangeView(exchange, approvals));
      }

      return {
        conversation: toSummary(conversation, {
          ...availability,
          pendingUserCount: exchanges.filter((e) => e.source === "user" && e.status === "queued").length,
          inProgress,
          isFinalOutputProducer: conversation.id === defaultId,
        }),
        exchanges: views,
      };
    } catch (error) {
      this.mapError(error);
    }
  }

  async submitMessage(
    runId: string,
    conversationId: string,
    body: { message?: string; submissionId?: string },
    principal: RequestPrincipal | undefined,
    idempotencyKey?: string,
  ): Promise<SubmitConversationMessageResponse & { httpStatus: 200 | 202 }> {
    try {
      const run = await this.deps.policy.assertCanWrite(principal, runId);
      const submissionId = (body.submissionId ?? idempotencyKey ?? "").trim();
      const message = typeof body.message === "string" ? body.message : "";

      if (conversationId.startsWith("legacy:")) {
        throw new ApiError(409, "Conversation is not continuable", {
          code: "CONVERSATION_NOT_CONTINUABLE",
          availability: "no_conversation_recorded",
        });
      }

      const conversation = await this.deps.conversationStore.getConversation(conversationId);
      if (!conversation || conversation.runId !== runId) {
        throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      }

      const agent = await this.deps.getAgent(conversation.agentId, runId);
      const exchanges = await this.deps.conversationStore.listExchanges(conversationId);
      const inProgress = exchanges.some((e) => e.status === "running" || e.status === "waiting_for_approval");
      const availability = this.deps.policy.resolveAvailabilityState({
        conversation,
        canWrite: true,
        agent: agent === undefined ? undefined : agent,
        inProgress,
      });

      if (!availability.canSendMessage && availability.availability !== "call_in_progress") {
        throw new ApiError(409, availability.availabilityMessage, {
          code: "CONVERSATION_NOT_CONTINUABLE",
          availability: availability.availability,
          availabilityMessage: availability.availabilityMessage,
        });
      }

      const tenantId = run.tenantId ?? principal!.tenantId;
      if (!tenantId) throw new ApiError(400, "Run tenant is required");

      const result = await this.deps.coordinator.queueUserMessage({
        tenantId,
        conversationId,
        runId,
        message,
        submissionId,
        senderUserId: principal!.userId,
      });

      await this.deps.policy.audit({
        organizationId: tenantId,
        actorUserId: principal!.userId,
        action: "conversation.message_submitted",
        details: {
          runId,
          conversationId,
          exchangeId: result.exchange.id,
          submissionId,
          idempotentReplay: result.idempotentReplay,
        },
      });

      if (!result.idempotentReplay) {
        void this.deps.runner.pump(conversationId);
      }

      const approvals = await Promise.all(
        (await this.deps.conversationStore.listApprovals(conversationId, result.exchange.id))
          .map((approval) => this.enrichApprovalView(approval, principal, tenantId, true)),
      );
      return {
        exchange: toExchangeView(result.exchange, approvals),
        idempotentReplay: result.idempotentReplay,
        httpStatus: result.idempotentReplay ? 200 : 202,
      };
    } catch (error) {
      this.mapError(error);
    }
  }

  async cancelExchange(
    runId: string,
    conversationId: string,
    exchangeId: string,
    principal: RequestPrincipal | undefined,
  ) {
    try {
      await this.deps.policy.assertCanWrite(principal, runId);
      const exchange = await this.deps.conversationStore.getExchange(exchangeId);
      if (!exchange || exchange.runId !== runId || exchange.conversationId !== conversationId) {
        throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      }
      this.deps.runner.abortExchange(exchangeId);
      const result = await this.deps.coordinator.cancelExchange(exchangeId);
      await this.deps.policy.audit({
        organizationId: principal!.tenantId,
        actorUserId: principal!.userId,
        action: "conversation.exchange_cancelled",
        details: { runId, conversationId, exchangeId },
      });
      void this.deps.runner.pump(conversationId);
      return { exchange: result.exchange, httpStatus: result.statusCode as 200 | 202 };
    } catch (error) {
      this.mapError(error);
    }
  }

  async resolveApproval(
    runId: string,
    conversationId: string,
    exchangeId: string,
    approvalId: string,
    body: ResolveConversationApprovalRequest,
    principal: RequestPrincipal | undefined,
  ) {
    try {
      const run = await this.deps.policy.assertCanWrite(principal, runId);
      const approval = await this.deps.conversationStore.getApproval(approvalId);
      if (!approval || approval.conversationId !== conversationId || approval.exchangeId !== exchangeId) {
        throw new ConversationAccessError(404, "NOT_FOUND", "Not found");
      }
      if (approval.status !== "requested") {
        const exchange = await this.deps.conversationStore.getExchange(exchangeId);
        return {
          approval: await this.enrichApprovalView(approval, principal, run.tenantId ?? principal!.tenantId, true),
          exchange: toExchangeView(exchange!),
        };
      }
      const decision = body.decision;
      if (decision !== "approved" && decision !== "rejected") {
        throw new ApiError(400, "decision must be approved or rejected");
      }
      const tenantId = run.tenantId ?? principal!.tenantId ?? "";
      const authorized = await assertApprovalDecisionAuthorized({
        studioStore: this.deps.studioStore as StudioStore | undefined,
        principal,
        tenantId,
        approval,
        decision,
      });
      const updated = await this.deps.conversationStore.updateApproval(approvalId, {
        status: decision,
        reviewerId: authorized.reviewerId,
        reviewerRole: String(authorized.reviewerRole),
        response: body.response,
        resolvedAt: new Date().toISOString(),
      });
      if (decision === "rejected") {
        await this.deps.conversationStore.updateExchange(exchangeId, {
          status: "failed",
          errorCode: "APPROVAL_REJECTED",
          errorMessage: "Approval rejected",
          completedAt: new Date().toISOString(),
        });
      }
      this.deps.runner.notifyApprovalResolved(approvalId, decision);
      await this.deps.policy.audit({
        organizationId: tenantId,
        actorUserId: principal!.userId,
        action: "conversation.approval_resolved",
        details: { runId, conversationId, exchangeId, approvalId, decision },
      });
      const exchange = await this.deps.conversationStore.getExchange(exchangeId);
      const enrichedApproval = await this.enrichApprovalView(updated!, principal, tenantId, true);
      await this.deps.coordinator.emit({
        tenantId,
        conversationId,
        exchangeId,
        type: "exchange.approval_resolved",
        payload: {
          decision,
          approval: enrichedApproval,
          exchange: exchange ? toExchangeView(exchange, [enrichedApproval]) : undefined,
        },
      });
      if (decision === "rejected") {
        void this.deps.runner.pump(conversationId);
      }
      return {
        approval: enrichedApproval,
        exchange: toExchangeView(exchange!),
      };
    } catch (error) {
      this.mapError(error);
    }
  }

  async startFresh(
    runId: string,
    body: StartFreshConversationRequest,
    principal: RequestPrincipal | undefined,
    idempotencyKey?: string,
  ) {
    try {
      const run = await this.deps.policy.assertCanWrite(principal, runId);
      const initialMessage = typeof body.initialMessage === "string" ? body.initialMessage.trim() : "";
      const submissionId = (body.submissionId ?? idempotencyKey ?? "").trim();
      if (initialMessage && !submissionId) {
        throw new ApiError(400, "submissionId or Idempotency-Key is required when initialMessage is provided", {
          code: "MISSING_SUBMISSION_ID",
        });
      }
      const maxMessageChars = getConversationRuntimeConfig().maxMessageChars;
      if (initialMessage.length > maxMessageChars) {
        throw new ApiError(400, `Message exceeds ${maxMessageChars} characters`, {
          code: "INVALID_MESSAGE",
        });
      }
      const result = await this.deps.runner.startFreshConversation({
        run,
        agentId: body.agentId,
        confirmed: body.confirmed,
        sourceConversationId: body.sourceConversationId,
        sourceNodeId: body.sourceNodeId,
        tenantId: run.tenantId ?? principal!.tenantId ?? "",
        actorUserId: principal!.userId,
        initialMessage: initialMessage || undefined,
        submissionId: submissionId || undefined,
      });
      const detail = await this.getConversation(runId, result.conversation.id, principal);
      return {
        conversation: detail.conversation,
        initialExchange: result.initialExchange
          ? toExchangeView(result.initialExchange)
          : undefined,
      };
    } catch (error) {
      this.mapError(error);
    }
  }

  /** Alias used by HTTP router. */
  startFreshConversation(
    runId: string,
    body: StartFreshConversationRequest,
    principal: RequestPrincipal | undefined,
    idempotencyKey?: string,
  ) {
    return this.startFresh(runId, body, principal, idempotencyKey);
  }
}
