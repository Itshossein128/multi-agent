/**
 * Conversation store contracts (Feature 024).
 * User exchanges are strictly isolated from Run status/result/output/events.
 */

import { createHash } from "node:crypto";
import type {
  ConversationApprovalStatus,
  ConversationApprovalView,
  ConversationContinuationKind,
  ConversationEvent,
  ConversationEventType,
  ConversationExchangeView,
  ConversationOrigin,
  ConversationStoredAvailabilityState,
  ExchangeErrorCode,
  ExchangeOutput,
  ExchangePolicyDenial,
  ExchangeSource,
  ExchangeStatus,
  ExchangeToolActivity,
} from "@multi-agent/types";

export type ConversationListener = (event: ConversationEvent) => void;

export interface StoredAgentConversation {
  id: string;
  tenantId: string;
  runId: string;
  agentId: string;
  agentName: string;
  nodeId: string;
  nodeName: string;
  sessionKey?: string;
  sessionMode: "stateless" | "node" | "shared";
  backendType: "cli" | "api" | "local" | "process" | "webhook";
  provider: string;
  continuationKind: ConversationContinuationKind;
  origin: ConversationOrigin;
  sourceConversationId?: string;
  contextSeedHash?: string;
  turnNumber: number;
  branchKey?: string;
  fanoutItemIndex?: number;
  fanoutItemLabel?: string;
  subgraphPath?: string[];
  latestSessionId?: string;
  sessionIdChain: string[];
  availabilityState: ConversationStoredAvailabilityState;
  availabilityReason?: string;
  exchangeCount: number;
  lastActivityAt: string;
  retentionExpiresAt: string;
  executionOwnerId?: string;
  executionLeaseExpiresAt?: string;
  executionHeartbeatAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredConversationExchange {
  id: string;
  tenantId: string;
  conversationId: string;
  runId: string;
  sequence: number;
  source: ExchangeSource;
  senderUserId?: string;
  senderDisplayName?: string;
  workflowInvocationId?: string;
  submissionId?: string;
  contentHash?: string;
  message: string;
  messageTruncated: boolean;
  status: ExchangeStatus;
  reply?: string;
  replyTruncated: boolean;
  output?: ExchangeOutput;
  toolActivity: ExchangeToolActivity[];
  policyDenials: ExchangePolicyDenial[];
  errorCode?: ExchangeErrorCode;
  errorMessage?: string;
  sessionIdBefore?: string;
  sessionIdAfter?: string;
  submittedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface StoredConversationEvent {
  id: string;
  tenantId: string;
  conversationId: string;
  exchangeId?: string;
  sequence: number;
  type: ConversationEventType;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface StoredConversationApproval {
  id: string;
  tenantId: string;
  runId: string;
  conversationId: string;
  exchangeId: string;
  status: ConversationApprovalStatus;
  message: string;
  toolId?: string;
  context?: Record<string, unknown>;
  reviewerId?: string;
  reviewerRole?: string;
  response?: string;
  requestedAt: string;
  resolvedAt?: string;
}

export type CreateConversationInput = Omit<
  StoredAgentConversation,
  | "exchangeCount"
  | "sessionIdChain"
  | "createdAt"
  | "updatedAt"
  | "executionOwnerId"
  | "executionLeaseExpiresAt"
  | "executionHeartbeatAt"
> & {
  sessionIdChain?: string[];
  exchangeCount?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type AppendExchangeInput = Omit<
  StoredConversationExchange,
  "id" | "sequence" | "messageTruncated" | "replyTruncated" | "toolActivity" | "policyDenials" | "submittedAt"
> & {
  id?: string;
  sequence?: number;
  messageTruncated?: boolean;
  replyTruncated?: boolean;
  toolActivity?: ExchangeToolActivity[];
  policyDenials?: ExchangePolicyDenial[];
  submittedAt?: string;
};

export type AppendEventInput = {
  tenantId: string;
  conversationId: string;
  exchangeId?: string;
  type: ConversationEventType;
  payload?: Record<string, unknown>;
  timestamp?: string;
  id?: string;
};

export type CreateApprovalInput = Omit<StoredConversationApproval, "id" | "status" | "requestedAt" | "resolvedAt"> & {
  id?: string;
  status?: ConversationApprovalStatus;
  requestedAt?: string;
};

export type SubmissionLookupResult =
  | { kind: "miss" }
  | { kind: "replay"; exchange: StoredConversationExchange }
  | { kind: "conflict"; exchange: StoredConversationExchange };

export interface ConversationLeaseClaim {
  conversationId: string;
  ownerId: string;
  leaseExpiresAt: string;
  heartbeatAt: string;
}

export interface ConversationStoreContract {
  createConversation(input: CreateConversationInput): StoredAgentConversation | Promise<StoredAgentConversation>;
  getConversation(conversationId: string): StoredAgentConversation | undefined | Promise<StoredAgentConversation | undefined>;
  listByRun(runId: string, tenantId?: string): StoredAgentConversation[] | Promise<StoredAgentConversation[]>;
  updateConversation(
    conversationId: string,
    patch: Partial<StoredAgentConversation>,
  ): StoredAgentConversation | undefined | Promise<StoredAgentConversation | undefined>;
  findBySessionKey(
    runId: string,
    sessionKey: string,
    tenantId?: string,
  ): StoredAgentConversation | undefined | Promise<StoredAgentConversation | undefined>;

  appendExchange(input: AppendExchangeInput): StoredConversationExchange | Promise<StoredConversationExchange>;
  getExchange(exchangeId: string): StoredConversationExchange | undefined | Promise<StoredConversationExchange | undefined>;
  listExchanges(conversationId: string): StoredConversationExchange[] | Promise<StoredConversationExchange[]>;
  findBySubmissionId(
    conversationId: string,
    submissionId: string,
    contentHash?: string,
  ): SubmissionLookupResult | Promise<SubmissionLookupResult>;
  countPendingUserExchanges(conversationId: string): number | Promise<number>;
  countActiveUserExchanges(runId: string, tenantId?: string): number | Promise<number>;
  updateExchange(
    exchangeId: string,
    patch: Partial<StoredConversationExchange>,
  ): StoredConversationExchange | undefined | Promise<StoredConversationExchange | undefined>;

  appendEvent(input: AppendEventInput): ConversationEvent | Promise<ConversationEvent>;
  listEventsAfter(conversationId: string, afterSequence?: number): ConversationEvent[] | Promise<ConversationEvent[]>;
  subscribe(conversationId: string, listener: ConversationListener): () => void;

  addApproval(input: CreateApprovalInput): StoredConversationApproval | Promise<StoredConversationApproval>;
  getApproval(approvalId: string): StoredConversationApproval | undefined | Promise<StoredConversationApproval | undefined>;
  listApprovals(conversationId: string, exchangeId?: string): StoredConversationApproval[] | Promise<StoredConversationApproval[]>;
  updateApproval(
    approvalId: string,
    patch: Partial<StoredConversationApproval>,
  ): StoredConversationApproval | undefined | Promise<StoredConversationApproval | undefined>;

  claimLease(
    conversationId: string,
    ownerId: string,
    leaseDurationMs: number,
  ): ConversationLeaseClaim | null | Promise<ConversationLeaseClaim | null>;
  renewLease(
    conversationId: string,
    ownerId: string,
    leaseDurationMs: number,
  ): ConversationLeaseClaim | null | Promise<ConversationLeaseClaim | null>;
  releaseLease(conversationId: string, ownerId: string): boolean | Promise<boolean>;
  listExpiredLeaseConversationIds?(now?: Date): string[] | Promise<string[]>;

  hydrate?(): Promise<void>;
  flush?(): Promise<void>;
  close?(): void;
  assertHealthy?(): void;
}

export function normalizeExchangeMessage(message: string): string {
  return message.trim();
}

export function exchangeContentHash(message: string): string {
  return createHash("sha256").update(normalizeExchangeMessage(message)).digest("hex");
}

export function submissionIndexKey(conversationId: string, submissionId: string): string {
  return `${conversationId}:${submissionId}`;
}

const PENDING_USER_STATUSES: ReadonlySet<ExchangeStatus> = new Set(["queued"]);
const ACTIVE_USER_STATUSES: ReadonlySet<ExchangeStatus> = new Set(["queued", "running", "waiting_for_approval"]);

export function isPendingUserExchange(exchange: StoredConversationExchange): boolean {
  return exchange.source === "user" && PENDING_USER_STATUSES.has(exchange.status);
}

export function isActiveUserExchange(exchange: StoredConversationExchange): boolean {
  return exchange.source === "user" && ACTIVE_USER_STATUSES.has(exchange.status);
}

export class ConversationSubmissionIdConflictError extends Error {
  readonly code = "SUBMISSION_ID_CONFLICT";

  constructor(
    readonly conversationId: string,
    readonly submissionId: string,
  ) {
    super(`submissionId "${submissionId}" already exists for conversation "${conversationId}" with different content`);
    this.name = "ConversationSubmissionIdConflictError";
  }
}

export function toConversationEvent(stored: StoredConversationEvent): ConversationEvent {
  return {
    id: stored.id,
    conversationId: stored.conversationId,
    exchangeId: stored.exchangeId,
    sequence: stored.sequence,
    type: stored.type,
    timestamp: stored.timestamp,
    payload: stored.payload,
  };
}

export function toExchangeView(
  exchange: StoredConversationExchange,
  approvals: ConversationApprovalView[] = [],
): ConversationExchangeView {
  return {
    id: exchange.id,
    conversationId: exchange.conversationId,
    runId: exchange.runId,
    sequence: exchange.sequence,
    source: exchange.source,
    senderUserId: exchange.senderUserId,
    senderDisplayName: exchange.senderDisplayName,
    workflowInvocationId: exchange.workflowInvocationId,
    submissionId: exchange.submissionId,
    message: exchange.message,
    messageTruncated: exchange.messageTruncated,
    status: exchange.status,
    reply: exchange.reply,
    replyTruncated: exchange.replyTruncated,
    output: exchange.output,
    toolActivity: exchange.toolActivity,
    policyDenials: exchange.policyDenials,
    approvals,
    errorCode: exchange.errorCode,
    errorMessage: exchange.errorMessage,
    sessionIdBefore: exchange.sessionIdBefore,
    sessionIdAfter: exchange.sessionIdAfter,
    submittedAt: exchange.submittedAt,
    startedAt: exchange.startedAt,
    completedAt: exchange.completedAt,
  };
}

export function toApprovalView(approval: StoredConversationApproval): ConversationApprovalView {
  return {
    id: approval.id,
    runId: approval.runId,
    conversationId: approval.conversationId,
    exchangeId: approval.exchangeId,
    status: approval.status,
    message: approval.message,
    toolId: approval.toolId,
    context: approval.context,
    reviewerId: approval.reviewerId,
    reviewerRole: approval.reviewerRole,
    response: approval.response,
    requestedAt: approval.requestedAt,
    resolvedAt: approval.resolvedAt,
  };
}
