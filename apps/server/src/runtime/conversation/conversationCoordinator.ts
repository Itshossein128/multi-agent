/**
 * Per-conversation FIFO coordinator (Feature 024).
 * Serializes workflow turns and user exchanges with lease ownership and idempotency.
 */

import {
  nowIso,
  uid,
  type ConversationEvent,
} from "@multi-agent/types";
import { getConversationRuntimeConfig } from "./conversationRuntimeConfig";
import type {
  AppendExchangeInput,
  ConversationStoreContract,
  CreateConversationInput,
  StoredAgentConversation,
  StoredConversationExchange,
} from "./contracts";
import { exchangeContentHash } from "./contracts";

export class ConversationCoordinatorError extends Error {
  readonly code: string;
  readonly status: number;
  readonly exchange?: StoredConversationExchange;
  constructor(code: string, message: string, status = 400, exchange?: StoredConversationExchange) {
    super(message);
    this.name = "ConversationCoordinatorError";
    this.code = code;
    this.status = status;
    this.exchange = exchange;
  }
}

export interface ConversationCoordinatorOptions {
  store: ConversationStoreContract;
  ownerId?: string;
  leaseDurationMs?: number;
  maxPendingPerConversation?: number;
  /** Invoked after a user exchange is enqueued or a workflow turn releases. */
  onPump?: (conversationId: string) => void | Promise<void>;
}

export interface EnsureWorkflowConversationInput extends CreateConversationInput {
  /** When set with sessionMode node/shared, reuse existing conversation. */
  sessionKey?: string;
}

export interface QueueUserMessageInput {
  tenantId: string;
  conversationId: string;
  runId: string;
  message: string;
  submissionId: string;
  senderUserId: string;
  senderDisplayName?: string;
}

export interface QueueUserMessageResult {
  exchange: StoredConversationExchange;
  idempotentReplay: boolean;
}

export class ConversationCoordinator {
  private readonly store: ConversationStoreContract;
  private readonly ownerId: string;
  private readonly leaseDurationMs: number;
  private readonly maxPending: number;
  private readonly onPump?: ConversationCoordinatorOptions["onPump"];
  private readonly localLocks = new Map<string, Promise<void>>();
  private readonly workflowWaiters = new Map<string, Array<{
    resolve: (exchange: StoredConversationExchange) => void;
    reject: (error: unknown) => void;
    exchangeId: string;
  }>>();

  constructor(options: ConversationCoordinatorOptions) {
    this.store = options.store;
    this.ownerId = options.ownerId ?? `conv-coord-${uid("owner")}`;
    this.leaseDurationMs = options.leaseDurationMs ?? 30_000;
    const bounds = getConversationRuntimeConfig();
    this.maxPending = options.maxPendingPerConversation ?? bounds.maxPendingPerConversation;
    this.onPump = options.onPump;
  }

  getStore(): ConversationStoreContract {
    return this.store;
  }

  getOwnerId(): string {
    return this.ownerId;
  }

  async ensureWorkflowConversation(input: EnsureWorkflowConversationInput): Promise<StoredAgentConversation> {
    if (input.sessionKey && (input.sessionMode === "node" || input.sessionMode === "shared")) {
      const existing = await this.store.findBySessionKey(input.runId, input.sessionKey, input.tenantId);
      if (existing) {
        return (await this.store.updateConversation(existing.id, {
          turnNumber: input.turnNumber ?? existing.turnNumber,
          branchKey: input.branchKey ?? existing.branchKey,
          fanoutItemIndex: input.fanoutItemIndex ?? existing.fanoutItemIndex,
          fanoutItemLabel: input.fanoutItemLabel ?? existing.fanoutItemLabel,
          subgraphPath: input.subgraphPath ?? existing.subgraphPath,
          agentName: input.agentName ?? existing.agentName,
          nodeName: input.nodeName ?? existing.nodeName,
        })) ?? existing;
      }
    }
    const conversation = await this.store.createConversation({
      ...input,
      id: input.id || uid("conv"),
      lastActivityAt: input.lastActivityAt || nowIso(),
      retentionExpiresAt: input.retentionExpiresAt || new Date(
        Date.now() + getConversationRuntimeConfig().retentionDays * 86_400_000,
      ).toISOString(),
    });
    await this.store.appendEvent({
      tenantId: conversation.tenantId,
      conversationId: conversation.id,
      type: "conversation.created",
      payload: {
        runId: conversation.runId,
        agentId: conversation.agentId,
        nodeId: conversation.nodeId,
        origin: conversation.origin,
      },
    });
    return conversation;
  }

  /**
   * Record a workflow exchange (stateless starts as running; reused waits via acquireWorkflowTurn).
   */
  async recordWorkflowExchange(
    input: Omit<AppendExchangeInput, "source" | "status"> & { status?: StoredConversationExchange["status"] },
  ): Promise<StoredConversationExchange> {
    const exchange = await this.store.appendExchange({
      ...input,
      source: "workflow",
      status: input.status ?? "running",
      startedAt: input.startedAt ?? (input.status === "queued" ? undefined : nowIso()),
    });
    await this.store.appendEvent({
      tenantId: exchange.tenantId,
      conversationId: exchange.conversationId,
      exchangeId: exchange.id,
      type: exchange.status === "queued" ? "exchange.queued" : "exchange.started",
      payload: { sequence: exchange.sequence, source: "workflow" },
    });
    return exchange;
  }

  async completeWorkflowExchange(
    exchangeId: string,
    patch: Partial<StoredConversationExchange>,
  ): Promise<StoredConversationExchange | undefined> {
    const updated = await this.store.updateExchange(exchangeId, {
      ...patch,
      status: patch.status ?? "completed",
      completedAt: patch.completedAt ?? nowIso(),
    });
    if (!updated) return undefined;
    await this.store.appendEvent({
      tenantId: updated.tenantId,
      conversationId: updated.conversationId,
      exchangeId: updated.id,
      type: updated.status === "failed" ? "exchange.failed" : "exchange.completed",
      payload: {
        sequence: updated.sequence,
        source: "workflow",
        errorCode: updated.errorCode,
      },
    });
    await this.store.appendEvent({
      tenantId: updated.tenantId,
      conversationId: updated.conversationId,
      type: "conversation.updated",
      payload: { exchangeId: updated.id, status: updated.status },
    });
    return updated;
  }

  /**
   * Stateless workflow calls: claim lease for exchange #1 immediately.
   * Reused sessions should call acquireWorkflowTurn instead.
   */
  async acquireImmediateLease(conversationId: string): Promise<boolean> {
    const claim = await this.store.claimLease(conversationId, this.ownerId, this.leaseDurationMs);
    return Boolean(claim);
  }

  async releaseWorkflowTurn(conversationId: string): Promise<void> {
    await this.store.releaseLease(conversationId, this.ownerId);
    await this.onPump?.(conversationId);
  }

  /**
   * Enqueue a reused workflow turn and wait until it owns the FIFO lease.
   */
  async acquireWorkflowTurn(
    conversationId: string,
    input: {
      tenantId: string;
      runId: string;
      message: string;
      messageTruncated?: boolean;
      workflowInvocationId?: string;
      signal?: AbortSignal;
    },
  ): Promise<StoredConversationExchange> {
    const exchange = await this.recordWorkflowExchange({
      tenantId: input.tenantId,
      conversationId,
      runId: input.runId,
      message: input.message,
      messageTruncated: input.messageTruncated,
      workflowInvocationId: input.workflowInvocationId,
      status: "queued",
    });

    return await new Promise<StoredConversationExchange>((resolve, reject) => {
      const waiters = this.workflowWaiters.get(conversationId) ?? [];
      const entry = {
        resolve,
        reject,
        exchangeId: exchange.id,
      };
      waiters.push(entry);
      this.workflowWaiters.set(conversationId, waiters);

      const removeWaiter = () => {
        const current = this.workflowWaiters.get(conversationId);
        if (!current) return;
        const filtered = current.filter((item) => item.exchangeId !== exchange.id);
        if (filtered.length) this.workflowWaiters.set(conversationId, filtered);
        else this.workflowWaiters.delete(conversationId);
      };

      const onAbort = () => {
        removeWaiter();
        reject(new ConversationCoordinatorError("ABORTED", "Workflow turn aborted", 499));
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });

      void this.tryPromoteWorkflowTurn(conversationId).catch((error) => {
        removeWaiter();
        reject(error);
      });
    });
  }

  /** Promote the earliest queued workflow exchange when it leads strict sequence FIFO. */
  async promoteWorkflowQueue(conversationId: string): Promise<void> {
    await this.tryPromoteWorkflowTurn(conversationId);
  }

  private headQueuedExchange(exchanges: StoredConversationExchange[]): StoredConversationExchange | undefined {
    return exchanges
      .filter((exchange) => exchange.status === "queued")
      .sort((a, b) => a.sequence - b.sequence)[0];
  }

  private async tryPromoteWorkflowTurn(conversationId: string): Promise<void> {
    const waiters = this.workflowWaiters.get(conversationId);
    if (!waiters?.length) return;

    const exchanges = await this.store.listExchanges(conversationId);
    const hasActive = exchanges.some((e) =>
      e.status === "running" || e.status === "waiting_for_approval",
    );
    if (hasActive) return;

    const head = this.headQueuedExchange(exchanges);
    if (!head || head.source !== "workflow") return;

    const next = waiters.find((waiter) => waiter.exchangeId === head.id);
    if (!next) return;

    const claim = await this.store.claimLease(conversationId, this.ownerId, this.leaseDurationMs);
    if (!claim) return;

    const remaining = waiters.filter((waiter) => waiter.exchangeId !== next.exchangeId);
    if (remaining.length) this.workflowWaiters.set(conversationId, remaining);
    else this.workflowWaiters.delete(conversationId);

    const updated = await this.store.updateExchange(next.exchangeId, {
      status: "running",
      startedAt: nowIso(),
    });
    if (!updated) {
      await this.store.releaseLease(conversationId, this.ownerId);
      next.reject(new ConversationCoordinatorError("NOT_FOUND", "Workflow exchange missing", 404));
      return;
    }
    await this.store.appendEvent({
      tenantId: updated.tenantId,
      conversationId,
      exchangeId: updated.id,
      type: "exchange.started",
      payload: { sequence: updated.sequence, source: "workflow" },
    });
    next.resolve(updated);
  }

  async cancelRequestedApprovals(conversationId: string, exchangeId: string): Promise<void> {
    const approvals = await this.store.listApprovals(conversationId, exchangeId);
    const stamp = nowIso();
    for (const approval of approvals) {
      if (approval.status !== "requested") continue;
      await this.store.updateApproval(approval.id, { status: "cancelled", resolvedAt: stamp });
    }
  }

  async queueUserMessage(input: QueueUserMessageInput): Promise<QueueUserMessageResult> {
    const message = input.message.trim();
    if (!message) {
      throw new ConversationCoordinatorError("INVALID_MESSAGE", "Message must be non-empty", 400);
    }
    const maxMessageChars = getConversationRuntimeConfig().maxMessageChars;
    if (message.length > maxMessageChars) {
      throw new ConversationCoordinatorError(
        "INVALID_MESSAGE",
        `Message exceeds ${maxMessageChars} characters`,
        400,
      );
    }
    if (!input.submissionId?.trim() || input.submissionId.length > 128) {
      throw new ConversationCoordinatorError("MISSING_SUBMISSION_ID", "submissionId is required", 400);
    }

    const contentHash = exchangeContentHash(message);
    const lookup = await this.store.findBySubmissionId(input.conversationId, input.submissionId, contentHash);
    if (lookup.kind === "replay") {
      return { exchange: lookup.exchange, idempotentReplay: true };
    }
    if (lookup.kind === "conflict") {
      throw new ConversationCoordinatorError(
        "SUBMISSION_ID_CONFLICT",
        "submissionId was reused with different message content",
        409,
        lookup.exchange,
      );
    }

    const pending = await this.store.countPendingUserExchanges(input.conversationId);
    if (pending >= this.maxPending) {
      throw new ConversationCoordinatorError(
        "CONVERSATION_QUEUE_FULL",
        `Conversation queue is full (max ${this.maxPending})`,
        429,
      );
    }

    let exchange: StoredConversationExchange;
    try {
      exchange = await this.store.appendExchange({
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        runId: input.runId,
        source: "user",
        status: "queued",
        message,
        submissionId: input.submissionId,
        contentHash,
        senderUserId: input.senderUserId,
        senderDisplayName: input.senderDisplayName,
      });
    } catch (error) {
      if (error instanceof Error && (error as Error & { code?: string }).code === "SUBMISSION_ID_CONFLICT") {
        const conflictExchange = (error as Error & { exchange?: StoredConversationExchange }).exchange;
        throw new ConversationCoordinatorError(
          "SUBMISSION_ID_CONFLICT",
          "submissionId was reused with different message content",
          409,
          conflictExchange,
        );
      }
      throw error;
    }

    await this.store.appendEvent({
      tenantId: exchange.tenantId,
      conversationId: exchange.conversationId,
      exchangeId: exchange.id,
      type: "exchange.queued",
      payload: { sequence: exchange.sequence, source: "user", submissionId: exchange.submissionId },
    });

    await this.onPump?.(exchange.conversationId);
    return { exchange, idempotentReplay: false };
  }

  async cancelExchange(exchangeId: string): Promise<{ exchange: StoredConversationExchange; statusCode: number }> {
    const exchange = await this.store.getExchange(exchangeId);
    if (!exchange) {
      throw new ConversationCoordinatorError("NOT_FOUND", "Exchange not found", 404);
    }
    if (exchange.source === "workflow") {
      throw new ConversationCoordinatorError(
        "CANNOT_CANCEL_WORKFLOW_EXCHANGE",
        "Workflow exchanges cannot be cancelled",
        409,
        exchange,
      );
    }
    if (["completed", "failed", "cancelled", "interrupted"].includes(exchange.status)) {
      return { exchange, statusCode: 200 };
    }
    if (exchange.status === "queued") {
      const updated = await this.store.updateExchange(exchangeId, {
        status: "cancelled",
        completedAt: nowIso(),
      });
      if (!updated) throw new ConversationCoordinatorError("NOT_FOUND", "Exchange not found", 404);
      await this.store.appendEvent({
        tenantId: updated.tenantId,
        conversationId: updated.conversationId,
        exchangeId: updated.id,
        type: "exchange.cancelled",
        payload: { sequence: updated.sequence },
      });
      await this.onPump?.(updated.conversationId);
      return { exchange: updated, statusCode: 200 };
    }

    await this.cancelRequestedApprovals(exchange.conversationId, exchangeId);

    // running / waiting_for_approval — runner owns AbortController; mark cancelled here as fallback
    const updated = await this.store.updateExchange(exchangeId, {
      status: "cancelled",
      completedAt: nowIso(),
    });
    if (!updated) throw new ConversationCoordinatorError("NOT_FOUND", "Exchange not found", 404);
    await this.store.appendEvent({
      tenantId: updated.tenantId,
      conversationId: updated.conversationId,
      exchangeId: updated.id,
      type: "exchange.cancelled",
      payload: { sequence: updated.sequence },
    });
    await this.store.releaseLease(updated.conversationId, this.ownerId);
    await this.onPump?.(updated.conversationId);
    return { exchange: updated, statusCode: 202 };
  }

  async renewLease(conversationId: string): Promise<boolean> {
    const claim = await this.store.renewLease(conversationId, this.ownerId, this.leaseDurationMs);
    return Boolean(claim);
  }

  /** Serialize local pump attempts per conversation. */
  async withConversationLock<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.localLocks.get(conversationId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = previous.then(() => gate);
    this.localLocks.set(conversationId, next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.localLocks.get(conversationId) === next) this.localLocks.delete(conversationId);
      void this.tryPromoteWorkflowTurn(conversationId);
    }
  }

  async emit(event: {
    tenantId: string;
    conversationId: string;
    exchangeId?: string;
    type: ConversationEvent["type"];
    payload?: Record<string, unknown>;
  }): Promise<ConversationEvent> {
    return this.store.appendEvent(event);
  }
}
