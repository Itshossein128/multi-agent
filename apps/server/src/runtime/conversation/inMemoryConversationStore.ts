import { CONVERSATION_DEFAULTS, nowIso, uid, type ConversationEvent, type ExchangeOutput } from "@multi-agent/types";
import { redact } from "../../adapters/langGraphEventAdapter";
import { boundJsonValue, boundedBytesFromEnvironment, type TruncatedValue } from "../../../../../src/runtime/boundedValue";
import type {
  AppendEventInput,
  AppendExchangeInput,
  ConversationLeaseClaim,
  ConversationListener,
  ConversationStoreContract,
  CreateApprovalInput,
  CreateConversationInput,
  StoredAgentConversation,
  StoredConversationApproval,
  StoredConversationEvent,
  StoredConversationExchange,
  SubmissionLookupResult,
} from "./contracts";
import {
  ConversationSubmissionIdConflictError,
  exchangeContentHash,
  isActiveUserExchange,
  isPendingUserExchange,
  submissionIndexKey,
  toConversationEvent,
} from "./contracts";

interface ConversationEntry {
  conversation: StoredAgentConversation;
  exchanges: StoredConversationExchange[];
  events: StoredConversationEvent[];
  approvals: StoredConversationApproval[];
  listeners: Set<ConversationListener>;
}

function isTruncatedValue(value: unknown): value is TruncatedValue {
  return Boolean(value && typeof value === "object" && (value as TruncatedValue).truncated === true);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function boundText(value: string, maxChars: number): { text: string; truncated: boolean } {
  const redacted = String(redact(value));
  if (redacted.length <= maxChars) {
    return { text: redacted, truncated: false };
  }
  return { text: redacted.slice(0, maxChars), truncated: true };
}

function boundExchangeOutput(value: ExchangeOutput | undefined, maxBytes: number): ExchangeOutput | undefined {
  if (value === undefined) return undefined;
  const redacted = redact(value);
  const bounded = boundJsonValue(redacted, maxBytes);
  if (isTruncatedValue(bounded)) {
    return {
      reportedPaths: value.reportedPaths,
      raw: bounded,
      truncated: true,
    };
  }
  const record = asRecord(bounded) ?? { raw: bounded };
  if (record.truncated === true) {
    return { ...record, truncated: true } as ExchangeOutput;
  }
  return record as ExchangeOutput;
}

function addRetentionDays(fromIso: string, days: number): string {
  return new Date(Date.parse(fromIso) + days * 86_400_000).toISOString();
}

/** In-process conversation store for unit tests and as the hot cache for durable adapters. */
export class InMemoryConversationStore implements ConversationStoreContract {
  private readonly entries = new Map<string, ConversationEntry>();
  private readonly exchangeIndex = new Map<string, string>();
  private readonly submissionIndex = new Map<string, string>();
  private readonly approvalIndex = new Map<string, string>();
  private readonly maxEventPayloadBytes: number;
  private readonly maxMessageChars: number;
  private readonly maxOutputBytes: number;
  private readonly defaultLeaseDurationMs: number;
  private readonly retentionDays: number;

  constructor(options: {
    maxEventPayloadBytes?: number;
    maxMessageChars?: number;
    maxOutputBytes?: number;
    defaultLeaseDurationMs?: number;
    retentionDays?: number;
  } = {}) {
    this.maxEventPayloadBytes = options.maxEventPayloadBytes
      ?? boundedBytesFromEnvironment(process.env.RUN_EVENT_MAX_PAYLOAD_BYTES, 64 * 1024);
    this.maxMessageChars = options.maxMessageChars ?? CONVERSATION_DEFAULTS.maxMessageChars;
    this.maxOutputBytes = options.maxOutputBytes
      ?? boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);
    this.defaultLeaseDurationMs = options.defaultLeaseDurationMs ?? 120_000;
    this.retentionDays = options.retentionDays ?? CONVERSATION_DEFAULTS.retentionDays;
  }

  createConversation(input: CreateConversationInput): StoredAgentConversation {
    const stamp = nowIso();
    const conversation: StoredAgentConversation = {
      ...structuredClone(input),
      sessionIdChain: input.sessionIdChain ? [...input.sessionIdChain] : [],
      exchangeCount: input.exchangeCount ?? 0,
      lastActivityAt: input.lastActivityAt ?? stamp,
      retentionExpiresAt: input.retentionExpiresAt ?? addRetentionDays(input.lastActivityAt ?? stamp, this.retentionDays),
      createdAt: input.createdAt ?? stamp,
      updatedAt: input.updatedAt ?? stamp,
      executionOwnerId: undefined,
      executionLeaseExpiresAt: undefined,
      executionHeartbeatAt: undefined,
    };
    this.entries.set(conversation.id, {
      conversation,
      exchanges: [],
      events: [],
      approvals: [],
      listeners: new Set(),
    });
    return structuredClone(conversation);
  }

  getConversation(conversationId: string): StoredAgentConversation | undefined {
    const entry = this.entries.get(conversationId);
    return entry ? structuredClone(entry.conversation) : undefined;
  }

  listByRun(runId: string, tenantId?: string): StoredAgentConversation[] {
    return [...this.entries.values()]
      .map((entry) => entry.conversation)
      .filter((conversation) => conversation.runId === runId && (!tenantId || conversation.tenantId === tenantId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((conversation) => structuredClone(conversation));
  }

  findBySessionKey(runId: string, sessionKey: string, tenantId?: string): StoredAgentConversation | undefined {
    for (const entry of this.entries.values()) {
      const { conversation } = entry;
      if (
        conversation.runId === runId
        && conversation.sessionKey === sessionKey
        && conversation.origin === "workflow"
        && (!tenantId || conversation.tenantId === tenantId)
      ) {
        return structuredClone(conversation);
      }
    }
    return undefined;
  }

  updateConversation(conversationId: string, patch: Partial<StoredAgentConversation>): StoredAgentConversation | undefined {
    const entry = this.entries.get(conversationId);
    if (!entry) return undefined;
    entry.conversation = {
      ...entry.conversation,
      ...structuredClone(patch),
      updatedAt: nowIso(),
    };
    return structuredClone(entry.conversation);
  }

  appendExchange(input: AppendExchangeInput): StoredConversationExchange {
    const entry = this.entries.get(input.conversationId);
    if (!entry) {
      throw new Error(`Conversation not found: ${input.conversationId}`);
    }

    const contentHash = input.contentHash ?? (input.submissionId ? exchangeContentHash(input.message) : undefined);
    if (input.submissionId) {
      const lookup = this.findBySubmissionId(input.conversationId, input.submissionId, contentHash);
      if (lookup.kind === "replay") {
        return structuredClone(lookup.exchange);
      }
      if (lookup.kind === "conflict") {
        throw new ConversationSubmissionIdConflictError(input.conversationId, input.submissionId);
      }
    }

    const sequence = input.sequence ?? entry.exchanges.length + 1;
    const exchangeId = input.id ?? uid("exch");
    const sanitized = this.sanitizeExchange({
      ...input,
      id: exchangeId,
      sequence,
      contentHash,
      submittedAt: input.submittedAt ?? nowIso(),
    });
    entry.exchanges.push(sanitized);
    this.exchangeIndex.set(sanitized.id, input.conversationId);
    if (sanitized.submissionId) {
      this.submissionIndex.set(submissionIndexKey(input.conversationId, sanitized.submissionId), sanitized.id);
    }

    this.touchConversationActivity(entry);
    return structuredClone(sanitized);
  }

  getExchange(exchangeId: string): StoredConversationExchange | undefined {
    const conversationId = this.exchangeIndex.get(exchangeId);
    if (!conversationId) return undefined;
    const exchange = this.entries.get(conversationId)?.exchanges.find((candidate) => candidate.id === exchangeId);
    return exchange ? structuredClone(exchange) : undefined;
  }

  listExchanges(conversationId: string): StoredConversationExchange[] {
    return structuredClone(this.entries.get(conversationId)?.exchanges ?? []);
  }

  findBySubmissionId(conversationId: string, submissionId: string, contentHash?: string): SubmissionLookupResult {
    const exchangeId = this.submissionIndex.get(submissionIndexKey(conversationId, submissionId));
    if (!exchangeId) return { kind: "miss" };
    const exchange = this.getExchange(exchangeId);
    if (!exchange) return { kind: "miss" };
    if (contentHash && exchange.contentHash && exchange.contentHash !== contentHash) {
      return { kind: "conflict", exchange };
    }
    return { kind: "replay", exchange };
  }

  countPendingUserExchanges(conversationId: string): number {
    const exchanges = this.entries.get(conversationId)?.exchanges ?? [];
    return exchanges.filter(isPendingUserExchange).length;
  }

  countActiveUserExchanges(runId: string, tenantId?: string): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.conversation.runId !== runId) continue;
      if (tenantId && entry.conversation.tenantId !== tenantId) continue;
      count += entry.exchanges.filter(isActiveUserExchange).length;
    }
    return count;
  }

  updateExchange(exchangeId: string, patch: Partial<StoredConversationExchange>): StoredConversationExchange | undefined {
    const conversationId = this.exchangeIndex.get(exchangeId);
    if (!conversationId) return undefined;
    const entry = this.entries.get(conversationId);
    const exchange = entry?.exchanges.find((candidate) => candidate.id === exchangeId);
    if (!entry || !exchange) return undefined;

    const merged = { ...exchange, ...structuredClone(patch) };
    const sanitized = this.sanitizeExchange(merged);
    Object.assign(exchange, sanitized);

    if (
      patch.status !== undefined
      || patch.reply !== undefined
      || patch.output !== undefined
      || patch.completedAt !== undefined
    ) {
      this.touchConversationActivity(entry);
    }
    return structuredClone(exchange);
  }

  appendEvent(input: AppendEventInput): ConversationEvent {
    const entry = this.entries.get(input.conversationId);
    if (!entry) {
      throw new Error(`Conversation not found: ${input.conversationId}`);
    }

    const sequence = entry.events.length + 1;
    const redacted = redact(input.payload ?? {});
    const bounded = boundJsonValue(redacted, this.maxEventPayloadBytes);
    const payload = asRecord(bounded) ?? { value: bounded };
    const stored: StoredConversationEvent = {
      id: input.id ?? uid("cevt"),
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      exchangeId: input.exchangeId,
      sequence,
      type: input.type,
      payload,
      timestamp: input.timestamp ?? nowIso(),
    };
    entry.events.push(stored);
    const event = toConversationEvent(stored);
    entry.listeners.forEach((listener) => listener(structuredClone(event)));
    return event;
  }

  listEventsAfter(conversationId: string, afterSequence = 0): ConversationEvent[] {
    const events = this.entries.get(conversationId)?.events ?? [];
    return events
      .filter((event) => event.sequence > afterSequence)
      .map(toConversationEvent)
      .map((event) => structuredClone(event));
  }

  subscribe(conversationId: string, listener: ConversationListener): () => void {
    const entry = this.entries.get(conversationId);
    if (!entry) return () => undefined;
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  addApproval(input: CreateApprovalInput): StoredConversationApproval {
    const entry = this.entries.get(input.conversationId);
    if (!entry) {
      throw new Error(`Conversation not found: ${input.conversationId}`);
    }
    const approval: StoredConversationApproval = this.sanitizeApproval({
      id: input.id ?? uid("capr"),
      tenantId: input.tenantId,
      runId: input.runId,
      conversationId: input.conversationId,
      exchangeId: input.exchangeId,
      status: input.status ?? "requested",
      message: input.message,
      toolId: input.toolId,
      context: input.context,
      reviewerId: input.reviewerId,
      reviewerRole: input.reviewerRole,
      response: input.response,
      requestedAt: input.requestedAt ?? nowIso(),
      resolvedAt: undefined,
    });
    entry.approvals.push(approval);
    this.approvalIndex.set(approval.id, input.conversationId);
    return structuredClone(approval);
  }

  getApproval(approvalId: string): StoredConversationApproval | undefined {
    const conversationId = this.approvalIndex.get(approvalId);
    if (!conversationId) return undefined;
    const approval = this.entries.get(conversationId)?.approvals.find((candidate) => candidate.id === approvalId);
    return approval ? structuredClone(approval) : undefined;
  }

  listApprovals(conversationId: string, exchangeId?: string): StoredConversationApproval[] {
    const approvals = this.entries.get(conversationId)?.approvals ?? [];
    return structuredClone(exchangeId ? approvals.filter((approval) => approval.exchangeId === exchangeId) : approvals);
  }

  updateApproval(approvalId: string, patch: Partial<StoredConversationApproval>): StoredConversationApproval | undefined {
    const conversationId = this.approvalIndex.get(approvalId);
    if (!conversationId) return undefined;
    const approval = this.entries.get(conversationId)?.approvals.find((candidate) => candidate.id === approvalId);
    if (!approval) return undefined;
    Object.assign(approval, structuredClone(patch));
    if (patch.message !== undefined) {
      approval.message = String(redact(approval.message)).slice(0, 12_000);
    }
    if (patch.response !== undefined) {
      approval.response = String(redact(patch.response)).slice(0, 12_000);
    }
    if (patch.context !== undefined) {
      const bounded = boundJsonValue(redact(approval.context), this.maxEventPayloadBytes);
      approval.context = asRecord(bounded) ?? {};
    }
    return structuredClone(approval);
  }

  claimLease(conversationId: string, ownerId: string, leaseDurationMs: number): ConversationLeaseClaim | null {
    const entry = this.entries.get(conversationId);
    if (!entry) return null;

    const now = Date.now();
    const conversation = entry.conversation;
    const leaseExpires = conversation.executionLeaseExpiresAt ? Date.parse(conversation.executionLeaseExpiresAt) : 0;
    const heldByOther = conversation.executionOwnerId
      && conversation.executionOwnerId !== ownerId
      && leaseExpires > now;

    if (heldByOther) {
      return null;
    }

    const duration = leaseDurationMs > 0 ? leaseDurationMs : this.defaultLeaseDurationMs;
    const stamp = nowIso();
    const leaseExpiresAt = new Date(now + duration).toISOString();
    entry.conversation = {
      ...conversation,
      executionOwnerId: ownerId,
      executionLeaseExpiresAt: leaseExpiresAt,
      executionHeartbeatAt: stamp,
      updatedAt: stamp,
    };
    return {
      conversationId,
      ownerId,
      leaseExpiresAt,
      heartbeatAt: stamp,
    };
  }

  renewLease(conversationId: string, ownerId: string, leaseDurationMs: number): ConversationLeaseClaim | null {
    const entry = this.entries.get(conversationId);
    if (!entry) return null;

    const conversation = entry.conversation;
    const now = Date.now();
    const expires = conversation.executionLeaseExpiresAt ? Date.parse(conversation.executionLeaseExpiresAt) : 0;
    if (conversation.executionOwnerId !== ownerId || expires <= now) {
      return null;
    }

    const duration = leaseDurationMs > 0 ? leaseDurationMs : this.defaultLeaseDurationMs;
    const stamp = nowIso();
    const leaseExpiresAt = new Date(now + duration).toISOString();
    entry.conversation = {
      ...conversation,
      executionLeaseExpiresAt: leaseExpiresAt,
      executionHeartbeatAt: stamp,
      updatedAt: stamp,
    };
    return {
      conversationId,
      ownerId,
      leaseExpiresAt,
      heartbeatAt: stamp,
    };
  }

  releaseLease(conversationId: string, ownerId: string): boolean {
    const entry = this.entries.get(conversationId);
    if (!entry || entry.conversation.executionOwnerId !== ownerId) return false;
    entry.conversation = {
      ...entry.conversation,
      executionOwnerId: undefined,
      executionLeaseExpiresAt: undefined,
      executionHeartbeatAt: undefined,
      updatedAt: nowIso(),
    };
    return true;
  }

  listExpiredLeaseConversationIds(now = new Date()): string[] {
    const stamp = now.getTime();
    return [...this.entries.values()]
      .filter((entry) => {
        const { conversation } = entry;
        if (!conversation.executionOwnerId || !conversation.executionLeaseExpiresAt) return false;
        return Date.parse(conversation.executionLeaseExpiresAt) <= stamp;
      })
      .map((entry) => entry.conversation.id);
  }

  listByRetention(now = new Date()): string[] {
    const stamp = now.getTime();
    return [...this.entries.values()]
      .filter((entry) => {
        const { conversation } = entry;
        if (!conversation.latestSessionId) return false;
        return Date.parse(conversation.retentionExpiresAt) <= stamp;
      })
      .map((entry) => entry.conversation.id);
  }

  listWithExecutionOwner(ownerId: string): StoredAgentConversation[] {
    return [...this.entries.values()]
      .filter((entry) => entry.conversation.executionOwnerId === ownerId)
      .map((entry) => structuredClone(entry.conversation));
  }

  restoreFromPersistence(
    conversation: StoredAgentConversation,
    exchanges: StoredConversationExchange[],
    events: StoredConversationEvent[],
    approvals: StoredConversationApproval[],
  ): void {
    this.entries.set(conversation.id, {
      conversation: structuredClone(conversation),
      exchanges: exchanges.map((exchange) => structuredClone(exchange)),
      events: events.map((event) => structuredClone(event)),
      approvals: approvals.map((approval) => structuredClone(approval)),
      listeners: new Set(),
    });
    for (const exchange of exchanges) {
      this.exchangeIndex.set(exchange.id, conversation.id);
      if (exchange.submissionId) {
        this.submissionIndex.set(submissionIndexKey(conversation.id, exchange.submissionId), exchange.id);
      }
    }
    for (const approval of approvals) {
      this.approvalIndex.set(approval.id, conversation.id);
    }
  }

  async hydrate(): Promise<void> {}

  close(): void {}

  purgeTenantConversations(tenantId: string): void {
    for (const [conversationId, entry] of Array.from(this.entries.entries())) {
      if (entry.conversation.tenantId !== tenantId) {
        continue;
      }
      entry.listeners.clear();
      for (const exchange of entry.exchanges) {
        this.exchangeIndex.delete(exchange.id);
        if (exchange.submissionId) {
          this.submissionIndex.delete(submissionIndexKey(conversationId, exchange.submissionId));
        }
      }
      for (const approval of entry.approvals) {
        this.approvalIndex.delete(approval.id);
      }
      this.entries.delete(conversationId);
    }
  }

  private touchConversationActivity(entry: ConversationEntry): void {
    const stamp = nowIso();
    entry.conversation = {
      ...entry.conversation,
      exchangeCount: entry.exchanges.length,
      lastActivityAt: stamp,
      retentionExpiresAt: addRetentionDays(stamp, this.retentionDays),
      updatedAt: stamp,
    };
  }

  private sanitizeExchange(
    exchange: AppendExchangeInput & { id: string; sequence: number; submittedAt: string },
  ): StoredConversationExchange {
    const message = boundText(exchange.message, this.maxMessageChars);
    const reply = exchange.reply !== undefined ? boundText(exchange.reply, this.maxMessageChars) : undefined;
    return {
      id: exchange.id,
      tenantId: exchange.tenantId,
      conversationId: exchange.conversationId,
      runId: exchange.runId,
      sequence: exchange.sequence,
      source: exchange.source,
      senderUserId: exchange.senderUserId,
      senderDisplayName: exchange.senderDisplayName,
      workflowInvocationId: exchange.workflowInvocationId,
      submissionId: exchange.submissionId,
      contentHash: exchange.contentHash,
      message: message.text,
      messageTruncated: exchange.messageTruncated === true || message.truncated,
      status: exchange.status,
      reply: reply?.text,
      replyTruncated: exchange.replyTruncated === true || Boolean(reply?.truncated),
      output: boundExchangeOutput(exchange.output, this.maxOutputBytes),
      toolActivity: structuredClone(exchange.toolActivity ?? []),
      policyDenials: structuredClone(exchange.policyDenials ?? []),
      errorCode: exchange.errorCode,
      errorMessage: exchange.errorMessage !== undefined ? String(redact(exchange.errorMessage)).slice(0, 12_000) : undefined,
      sessionIdBefore: exchange.sessionIdBefore,
      sessionIdAfter: exchange.sessionIdAfter,
      submittedAt: exchange.submittedAt,
      startedAt: exchange.startedAt,
      completedAt: exchange.completedAt,
    };
  }

  private sanitizeApproval(approval: StoredConversationApproval): StoredConversationApproval {
    const boundedContext = approval.context !== undefined
      ? asRecord(boundJsonValue(redact(approval.context), this.maxEventPayloadBytes)) ?? {}
      : undefined;
    return {
      ...approval,
      message: String(redact(approval.message)).slice(0, 12_000),
      response: approval.response !== undefined ? String(redact(approval.response)).slice(0, 12_000) : undefined,
      context: boundedContext,
    };
  }
}