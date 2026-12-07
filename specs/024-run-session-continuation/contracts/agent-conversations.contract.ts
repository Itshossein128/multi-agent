/**
 * Agent Conversations contract (Feature 024).
 *
 * Shared across `packages/types`, `apps/server`, and `apps/web`.
 * User exchanges are strictly isolated from `Run` status/result/output/events.
 */

export type ConversationOrigin = "workflow" | "fresh_with_run_context";

export type ConversationContinuationKind =
  | "provider_session"
  | "studio_history"
  | "none";

export type ConversationStoredAvailabilityState =
  | "active"
  | "no_session_created"
  | "provider_cannot_resume"
  | "session_unavailable";

export type ConversationAvailability =
  | "continuable"
  | "call_in_progress"
  | "no_conversation_recorded"
  | "no_session_created"
  | "provider_cannot_resume"
  | "session_unavailable"
  | "agent_deleted"
  | "agent_provider_changed"
  | "retention_expired"
  | "not_permitted";

export type ExchangeSource = "workflow" | "user";

export type ExchangeStatus =
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export type ExchangeErrorCode =
  | "SESSION_UNAVAILABLE"
  | "SESSION_BUSY"
  | "AGENT_DELETED"
  | "AGENT_PROVIDER_CHANGED"
  | "ACCESS_REVOKED"
  | "POLICY_DENIED"
  | "WORKSPACE_BOUNDARY_VIOLATION"
  | "APPROVAL_REJECTED"
  | "BUDGET_EXCEEDED"
  | "TIMEOUT"
  | "SERVER_RESTART"
  | "EXECUTION_FAILED";

export type ConversationApprovalStatus =
  | "requested"
  | "approved"
  | "rejected"
  | "cancelled";

export interface ExchangeToolActivity {
  toolCallId: string;
  toolId?: string;
  name: string;
  status: "started" | "completed" | "failed" | "denied";
  summary?: string;
  deniedReason?: string;
  startedAt: string;
  completedAt?: string;
}

export interface ExchangePolicyDenial {
  code: string;
  category: "access" | "workspace" | "tool" | "credential" | "approval" | "budget";
  message: string;
  target?: string;
  timestamp: string;
}

export interface ExchangeOutput {
  reportedPaths?: string[];
  raw?: unknown;
  truncated?: boolean;
}

export interface ConversationApprovalView {
  id: string;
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
  /** Response-only viewer hint; never trusted on write. */
  canDecide?: boolean;
  viewerAllowedDecisions?: Array<"approved" | "rejected">;
}

export interface ConversationExchangeView {
  id: string;
  conversationId: string;
  runId: string;
  sequence: number;
  source: ExchangeSource;
  senderUserId?: string;
  senderDisplayName?: string;
  workflowInvocationId?: string;
  submissionId?: string;
  message: string;
  messageTruncated: boolean;
  status: ExchangeStatus;
  reply?: string;
  replyTruncated: boolean;
  output?: ExchangeOutput;
  toolActivity: ExchangeToolActivity[];
  policyDenials: ExchangePolicyDenial[];
  approvals: ConversationApprovalView[];
  errorCode?: ExchangeErrorCode;
  errorMessage?: string;
  sessionIdBefore?: string;
  sessionIdAfter?: string;
  submittedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface AgentConversationSummary {
  id: string;
  runId: string;
  agentId: string;
  agentName: string;
  nodeId: string;
  nodeName: string;
  sessionMode: "stateless" | "node" | "shared";
  backendType: "cli" | "api" | "local" | "process" | "webhook";
  provider: string;
  continuationKind: ConversationContinuationKind;
  origin: ConversationOrigin;
  sourceConversationId?: string;
  turnNumber: number;
  branchKey?: string;
  fanoutItemIndex?: number;
  fanoutItemLabel?: string;
  subgraphPath?: string[];
  exchangeCount: number;
  pendingUserCount: number;
  inProgress: boolean;
  isFinalOutputProducer: boolean;
  /** True for synthesized descriptors of legacy runs with no recorded conversations. */
  legacyPlaceholder?: boolean;
  availability: ConversationAvailability;
  availabilityMessage: string;
  canSendMessage: boolean;
  canStartFresh: boolean;
  lastActivityAt: string;
  retentionExpiresAt: string;
  createdAt: string;
}

export interface RunConversationsResponse {
  runId: string;
  runStatus: string;
  defaultConversationId: string | null;
  activeUserExchangesCount: number;
  maxMessageChars: number;
  maxPendingPerConversation: number;
  conversations: AgentConversationSummary[];
}

export interface ConversationDetailResponse {
  conversation: AgentConversationSummary;
  exchanges: ConversationExchangeView[];
}

export interface SubmitConversationMessageRequest {
  /** Client-generated UUID/idempotency key (may also be sent via Idempotency-Key header). */
  submissionId?: string;
  message: string;
}

export interface SubmitConversationMessageResponse {
  exchange: ConversationExchangeView;
  idempotentReplay: boolean;
}

export interface StartFreshConversationRequest {
  /** Source conversation id (or legacy placeholder id) to seed context from. */
  sourceConversationId?: string;
  sourceNodeId?: string;
  agentId: string;
  /** Must be literally true; prevents accidental/automatic fresh starts. */
  confirmed: true;
  /** Optional initial message to enqueue immediately in the new conversation. */
  initialMessage?: string;
  submissionId?: string;
}

export interface StartFreshConversationResponse {
  conversation: AgentConversationSummary;
  initialExchange?: ConversationExchangeView;
}

export interface ResolveConversationApprovalRequest {
  decision: "approved" | "rejected";
  response?: string;
}

export type ConversationEventType =
  | "conversation.created"
  | "conversation.updated"
  | "exchange.queued"
  | "exchange.started"
  | "exchange.thinking"
  | "exchange.tool_started"
  | "exchange.tool_completed"
  | "exchange.tool_failed"
  | "exchange.policy_denied"
  | "exchange.approval_requested"
  | "exchange.approval_resolved"
  | "exchange.completed"
  | "exchange.failed"
  | "exchange.cancelled"
  | "exchange.interrupted";

export interface ConversationEvent {
  id: string;
  conversationId: string;
  exchangeId?: string;
  sequence: number;
  type: ConversationEventType;
  timestamp: string;
  payload: Record<string, unknown>;
}

/** Default bounds (workspace-configurable). */
export const CONVERSATION_DEFAULTS = {
  maxMessageChars: 20_000,
  maxPendingPerConversation: 5,
  retentionDays: 30,
  contextSeedMaxBytes: 16_384,
} as const;

/** Fixed plain-language availability messages for UI and contract testing. */
export const CONVERSATION_AVAILABILITY_COPY: Record<ConversationAvailability, string> = {
  continuable: "Ready to continue this conversation.",
  call_in_progress: "An agent call is in progress; new messages will queue and run in order.",
  no_conversation_recorded: "No conversation was recorded for this agent call.",
  no_session_created: "No session was created before this agent call ended.",
  provider_cannot_resume: "This provider does not support continuing a previous session.",
  session_unavailable: "This conversation is no longer available on the provider.",
  agent_deleted: "This agent has been deleted and cannot be continued.",
  agent_provider_changed: "This agent's provider has changed since the run.",
  retention_expired: "The workspace session retention period for this conversation has expired.",
  not_permitted: "Only the run initiator or an organization admin/owner with run-execution permission can send messages.",
};
