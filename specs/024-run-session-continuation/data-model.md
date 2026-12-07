# Data Model: Agent Conversations (024)

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md) | **Date**: 2026-12-07

---

## 1. Entity Overview

```mermaid
erDiagram
    STUDIO_RUNS ||--o{ STUDIO_AGENT_CONVERSATIONS : "links"
    STUDIO_AGENT_CONVERSATIONS ||--o{ STUDIO_AGENT_CONVERSATION_EXCHANGES : "contains"
    STUDIO_AGENT_CONVERSATIONS ||--o{ STUDIO_AGENT_CONVERSATION_EVENTS : "streams"
    STUDIO_AGENT_CONVERSATION_EXCHANGES ||--o{ STUDIO_AGENT_CONVERSATION_APPROVALS : "pauses_for"
    STUDIO_AGENT_CONVERSATIONS }o--o| STUDIO_AGENT_CONVERSATIONS : "fresh_from"
    STUDIO_ORGANIZATION_AUDIT }o--|| STUDIO_AGENT_CONVERSATIONS : "audits"
```

All new tables live in the Studio PostgreSQL schema via migration `infrastructure/studio/migrations/029_agent_conversations.sql`, carry `tenant_id TEXT NOT NULL`, and enforce the standard tenant RLS policies (`studio_current_tenant_id()`, `ENABLE` + `FORCE ROW LEVEL SECURITY`) established in migrations `023`–`024`.

`studio_runs` and `studio_run_events` are **never modified** by user exchanges or conversation approvals.

---

## 2. Entities & Fields

### 2.1 `AgentConversation` (`studio_agent_conversations`)

Represents one dialogue with a single agent, started either by a workflow agent call (or shared in-Run session) or by an explicit "Start new conversation with Run context".

| Field | Column | Type | Constraints / Notes |
|---|---|---|---|
| `id` | `id` | `TEXT` | PK, `conv_<uid>` |
| `tenantId` | `tenant_id` | `TEXT` | NOT NULL, RLS partition key |
| `runId` | `run_id` | `TEXT` | NOT NULL, FK → `studio_runs(id)` ON DELETE CASCADE |
| `agentId` | `agent_id` | `TEXT` | NOT NULL |
| `agentName` | `agent_name` | `TEXT` | NOT NULL (snapshot label at creation; live agent record used for policy) |
| `nodeId` | `node_id` | `TEXT` | NOT NULL (workflow node id or source node id for fresh conversations) |
| `nodeName` | `node_name` | `TEXT` | NOT NULL |
| `sessionKey` | `session_key` | `TEXT` | Nullable; populated for `node`/`shared`/fan-out session grouping so reused workflow calls attach to the same conversation |
| `sessionMode` | `session_mode` | `TEXT` | `"stateless" \| "node" \| "shared"` |
| `backendType` | `backend_type` | `TEXT` | `"cli" \| "api" \| "local" \| "process" \| "webhook"` |
| `provider` | `provider` | `TEXT` | e.g., `"codex"`, `"claude-code"`, `"agy"`, `"cursor"`, `"openai"`, `"anthropic"` |
| `continuationKind` | `continuation_kind` | `TEXT` | `"provider_session" \| "studio_history" \| "none"` |
| `origin` | `origin` | `TEXT` | `"workflow" \| "fresh_with_run_context"` |
| `sourceConversationId` | `source_conversation_id` | `TEXT` | Nullable FK → `studio_agent_conversations(id)` (set when `origin = "fresh_with_run_context"`) |
| `contextSeedHash` | `context_seed_hash` | `TEXT` | Nullable SHA-256 hex digest of the bounded context seed (auditability for fresh conversations) |
| `turnNumber` | `turn_number` | `INTEGER` | NOT NULL DEFAULT 1 (latest workflow loop iteration / attempt number) |
| `branchKey` | `branch_key` | `TEXT` | Nullable (parallel branch identifier) |
| `fanoutItemIndex` | `fanout_item_index` | `INTEGER` | Nullable (dynamic fan-out 0-based index) |
| `fanoutItemLabel` | `fanout_item_label` | `TEXT` | Nullable (human-readable fan-out item label) |
| `subgraphPath` | `subgraph_path` | `JSONB` | Nullable `string[]` (nested subgraph node labels) |
| `latestSessionId` | `latest_session_id` | `TEXT` | Nullable; current provider session ID (null when `no_session_created`, API, or pruned after retention) |
| `sessionIdChain` | `session_id_chain` | `JSONB` | NOT NULL DEFAULT `'[]'` (`string[]` ordered history of provider session IDs if rotated/forked on resume) |
| `availabilityState` | `availability_state` | `TEXT` | Stored sticky state: `"active" \| "no_session_created" \| "provider_cannot_resume" \| "session_unavailable"` (dynamic checks overlay `agent_deleted`, `agent_provider_changed`, `retention_expired`, `call_in_progress`, `not_permitted` at read/submit time) |
| `availabilityReason` | `availability_reason` | `TEXT` | Nullable detail string (redacted) |
| `exchangeCount` | `exchange_count` | `INTEGER` | NOT NULL DEFAULT 0 |
| `lastActivityAt` | `last_activity_at` | `TIMESTAMPTZ` | NOT NULL |
| `retentionExpiresAt` | `retention_expires_at` | `TIMESTAMPTZ` | NOT NULL (`last_activity_at + retention_days`, updated on each exchange) |
| `executionOwnerId` | `execution_owner_id` | `TEXT` | Nullable server instance ID holding the active turn lease |
| `executionLeaseExpiresAt` | `execution_lease_expires_at` | `TIMESTAMPTZ` | Nullable lease expiry for cross-instance serialization & crash recovery |
| `executionHeartbeatAt` | `execution_heartbeat_at` | `TIMESTAMPTZ` | Nullable last heartbeat timestamp |
| `createdAt` | `created_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `now()` |
| `updatedAt` | `updated_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `now()` |

**Indexes**:
- `idx_agent_conv_tenant_run (tenant_id, run_id, created_at)` — list conversations for a Run.
- `idx_agent_conv_run_session_key (tenant_id, run_id, session_key) WHERE session_key IS NOT NULL AND origin = 'workflow'` — look up reused `node`/`shared` conversations during workflow execution.
- `idx_agent_conv_lease (execution_lease_expires_at) WHERE execution_owner_id IS NOT NULL` — startup orphan recovery.
- `idx_agent_conv_retention (retention_expires_at) WHERE latest_session_id IS NOT NULL` — retention cleanup sweep.

---

### 2.2 `ConversationExchange` (`studio_agent_conversation_exchanges`)

Represents one message/prompt and its execution outcome inside a conversation (either a workflow invocation or a user message).

| Field | Column | Type | Constraints / Notes |
|---|---|---|---|
| `id` | `id` | `TEXT` | PK, `exch_<uid>` |
| `tenantId` | `tenant_id` | `TEXT` | NOT NULL, RLS partition key |
| `conversationId` | `conversation_id` | `TEXT` | NOT NULL, FK → `studio_agent_conversations(id)` ON DELETE CASCADE |
| `runId` | `run_id` | `TEXT` | NOT NULL, FK → `studio_runs(id)` ON DELETE CASCADE |
| `sequence` | `sequence` | `INTEGER` | NOT NULL (1-based strict FIFO order within `conversation_id`) |
| `source` | `source` | `TEXT` | `"workflow" \| "user"` |
| `senderUserId` | `sender_user_id` | `TEXT` | Nullable (NOT NULL when `source = "user"`; null for workflow calls) |
| `senderDisplayName` | `sender_display_name` | `TEXT` | Nullable snapshot for UI attribution |
| `workflowInvocationId` | `workflow_invocation_id` | `TEXT` | Nullable (links workflow exchange to its node execution / attempt) |
| `submissionId` | `submission_id` | `TEXT` | Nullable (NOT NULL for `source = "user"`, client UUID for idempotency) |
| `contentHash` | `content_hash` | `TEXT` | Nullable SHA-256 hex digest of normalized `message` (for conflict detection on duplicate `submissionId`) |
| `message` | `message` | `TEXT` | NOT NULL (redacted, bounded ≤ 20,000 chars for user; bounded for workflow prompts) |
| `messageTruncated` | `message_truncated` | `BOOLEAN` | NOT NULL DEFAULT false |
| `status` | `status` | `TEXT` | `"queued" \| "running" \| "waiting_for_approval" \| "completed" \| "failed" \| "cancelled" \| "interrupted"` |
| `reply` | `reply` | `TEXT` | Nullable (redacted, bounded final text response) |
| `replyTruncated` | `reply_truncated` | `BOOLEAN` | NOT NULL DEFAULT false |
| `output` | `output` | `JSONB` | Nullable structured output / reported artifacts (`{ reportedPaths?: string[], raw?: unknown }`, redacted & bounded) |
| `toolActivity` | `tool_activity` | `JSONB` | NOT NULL DEFAULT `'[]'` (`ExchangeToolActivity[]`: toolCallId, toolId, name, status, summary, deniedReason?) |
| `policyDenials` | `policy_denials` | `JSONB` | NOT NULL DEFAULT `'[]'` (`ExchangePolicyDenial[]`: code, category, message, target?, timestamp) |
| `errorCode` | `error_code` | `TEXT` | Nullable (`SESSION_UNAVAILABLE`, `SESSION_BUSY`, `AGENT_DELETED`, `AGENT_PROVIDER_CHANGED`, `ACCESS_REVOKED`, `POLICY_DENIED`, `BUDGET_EXCEEDED`, `TIMEOUT`, `SERVER_RESTART`, `EXECUTION_FAILED`) |
| `errorMessage` | `error_message` | `TEXT` | Nullable (redacted plain-language error) |
| `sessionIdBefore` | `session_id_before` | `TEXT` | Nullable provider session ID passed into resume |
| `sessionIdAfter` | `session_id_after` | `TEXT` | Nullable provider session ID observed after execution |
| `submittedAt` | `submitted_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `now()` |
| `startedAt` | `started_at` | `TIMESTAMPTZ` | Nullable |
| `completedAt` | `completed_at` | `TIMESTAMPTZ` | Nullable |

**Constraints & Indexes**:
- `UNIQUE (conversation_id, sequence)` — guarantees strict total ordering per conversation.
- `UNIQUE (conversation_id, submission_id) WHERE submission_id IS NOT NULL` — atomic duplicate-submission protection (FR-033).
- `idx_agent_exch_conv_status (conversation_id, status, sequence)` — fast lookup of next queued exchange and pending queue count.
- `idx_agent_exch_run_active (tenant_id, run_id, source, status) WHERE source = 'user' AND status IN ('queued', 'running', 'waiting_for_approval')` — fast `activeUserExchangesCount` for Run cancel warning (FR-019).

---

### 2.3 `ConversationEvent` (`studio_agent_conversation_events`)

Append-only per-conversation live event log used for SSE streaming (`GET .../events`), thinking transcripts (`023`), and tool timelines—completely separate from `studio_run_events`.

| Field | Column | Type | Constraints / Notes |
|---|---|---|---|
| `id` | `id` | `TEXT` | PK, `cevt_<uid>` |
| `tenantId` | `tenant_id` | `TEXT` | NOT NULL, RLS partition key |
| `conversationId` | `conversation_id` | `TEXT` | NOT NULL, FK → `studio_agent_conversations(id)` ON DELETE CASCADE |
| `exchangeId` | `exchange_id` | `TEXT` | Nullable FK → `studio_agent_conversation_exchanges(id)` ON DELETE CASCADE |
| `sequence` | `sequence` | `INTEGER` | NOT NULL (1-based monotonic per `conversation_id`, used as SSE `id` / `Last-Event-ID`) |
| `type` | `type` | `TEXT` | Event type enum (see `contracts/agent-conversations.contract.ts`) |
| `payload` | `payload` | `JSONB` | NOT NULL (redacted & bounded to `RUN_EVENT_MAX_PAYLOAD_BYTES`) |
| `timestamp` | `timestamp` | `TIMESTAMPTZ` | NOT NULL DEFAULT `now()` |

**Indexes**:
- `UNIQUE (conversation_id, sequence)` — ordered replay and SSE resume.

---

### 2.4 `ConversationApproval` (`studio_agent_conversation_approvals`)

Human-approval gate records created during a user exchange without mutating `studio_runs.status` or `studio_run_events`.

| Field | Column | Type | Constraints / Notes |
|---|---|---|---|
| `id` | `id` | `TEXT` | PK, `capr_<uid>` |
| `tenantId` | `tenant_id` | `TEXT` | NOT NULL, RLS partition key |
| `runId` | `run_id` | `TEXT` | NOT NULL, FK → `studio_runs(id)` ON DELETE CASCADE |
| `conversationId` | `conversation_id` | `TEXT` | NOT NULL, FK → `studio_agent_conversations(id)` ON DELETE CASCADE |
| `exchangeId` | `exchange_id` | `TEXT` | NOT NULL, FK → `studio_agent_conversation_exchanges(id)` ON DELETE CASCADE |
| `status` | `status` | `TEXT` | `"requested" \| "approved" \| "rejected" \| "cancelled"` |
| `message` | `message` | `TEXT` | NOT NULL (redacted description of the gated action) |
| `toolId` | `tool_id` | `TEXT` | Nullable (when triggered by an approval-gated tool) |
| `context` | `context` | `JSONB` | Nullable (sanitized action summary, requiredRoles, allowedDecisions) |
| `reviewerId` | `reviewer_id` | `TEXT` | Nullable |
| `reviewerRole` | `reviewer_role` | `TEXT` | Nullable |
| `response` | `response` | `TEXT` | Nullable (reviewer note) |
| `requestedAt` | `requested_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `now()` |
| `resolvedAt` | `resolved_at` | `TIMESTAMPTZ` | Nullable |

**Indexes**:
- `idx_agent_conv_apr_run_status (tenant_id, run_id, status)` — fetch pending conversation approvals for the Run page's `ApprovalPanel`.

---

## 3. State Transitions

### 3.1 Exchange Lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued : User submits message (or reused workflow turn waits)
    [*] --> running : Stateless workflow call starts immediately
    queued --> running : Conversation lease acquired (FIFO)
    queued --> cancelled : User cancels queued message
    running --> waiting_for_approval : Approval-gated tool or action reached
    waiting_for_approval --> running : Authorized reviewer approves
    waiting_for_approval --> failed : Reviewer rejects (errorCode=APPROVAL_REJECTED)
    waiting_for_approval --> cancelled : User cancels exchange
    running --> completed : Provider / runtime returns reply
    running --> failed : Provider error, policy denial, timeout, SESSION_UNAVAILABLE, SESSION_BUSY
    running --> cancelled : User cancels running exchange (AbortSignal)
    running --> interrupted : Studio restarts with expired lease (never auto-replayed)
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
    interrupted --> [*]
```

### 3.2 Effective Availability Resolution (Read & Submit Time)

Computed in strict priority order so the UI always displays the most specific plain-language reason (FR-008):

1. `not_permitted`: Caller can read the Run, but fails FR-024 write authorization (not initiator and not admin/owner, or lacks `runs.execute`, or inactive membership/org). *(Read view stays visible; composer disabled with plain reason.)*
2. `agent_deleted`: Authoritative `AgentRecord` no longer exists in `studioStore`.
3. `agent_provider_changed`: Current `AgentRecord`'s `backend.type` or `provider` differs from the conversation's recorded `backendType` / `provider`.
4. `retention_expired`: `now > conversation.retentionExpiresAt`.
5. `no_session_created`: `availabilityState === "no_session_created"` (e.g., CLI call failed before yielding a session ID).
6. `provider_cannot_resume`: `availabilityState === "provider_cannot_resume"` (`continuationKind === "none"`).
7. `session_unavailable`: `availabilityState === "session_unavailable"` (provider previously reported missing/expired session).
8. `call_in_progress`: Conversation has a `running` or `waiting_for_approval` exchange (workflow or user). Still **accepts** messages into the queue (up to queue cap); UI clearly indicates messages will wait.
9. `continuable`: Ready to accept and run immediately.

For legacy Runs created before this feature (`conversations.length === 0` while `studio_run_events` contains `agent.started` events), the read endpoint synthesizes read-only legacy descriptor entries with availability `no_conversation_recorded` (`origin: "workflow"`, `continuationKind: "none"`) so the Run page displays `"No conversation was recorded for this agent call"` and offers only the explicit `"Start new conversation with Run context"` action (FR-008, FR-022, SC-013).

---

## 4. Validation & Bounding Rules

| Rule | Limit / Constraint | Enforcement Point |
|---|---|---|
| User message non-empty | Trimmed length ≥ 1 | HTTP router + `ConversationService.submitMessage` |
| Max user message length | ≤ 20,000 chars (configurable) | HTTP router + `ConversationService.submitMessage` (HTTP 400) |
| Submission identity | Non-empty string, ≤ 128 chars, UUID/idempotency token | Required on `POST .../messages`; unique `(conversation_id, submission_id)` |
| Queue bound per conversation | ≤ 5 `queued` user exchanges (workspace-configurable) | Atomic check on insert (HTTP 429 `CONVERSATION_QUEUE_FULL`) |
| Fresh conversation confirmation | `confirmed === true` literal boolean | Required on `POST .../conversations/fresh` (HTTP 400 otherwise) |
| Context seed bound | ≤ 16 KiB serialized JSON/text, redacted | `buildRunContextSeed()` before creating fresh conversation |
| Stored reply / output / prompt bound | Same `maxOutputBytes` / `boundJsonValue` as Run outputs, plus `truncated: boolean` | At persist boundary in `ConversationStore` |
| Secret redaction | `redact()` / `sanitizeForTelemetry()` | Before storing messages, replies, tool summaries, events, and audit entries |
| Retention window | Default 30 days from `last_activity_at` (workspace-configurable) | Read/submit check + periodic pruner |
