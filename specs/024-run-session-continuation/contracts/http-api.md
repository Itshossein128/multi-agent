# HTTP & SSE API Contract: Agent Conversations (024)

**Feature**: [spec.md](../spec.md) | **Types**: [agent-conversations.contract.ts](./agent-conversations.contract.ts)

All routes mount under `/runs/:runId/conversations` inside `apps/server/src/api/runs.ts`, inheriting:
- `bodyLimit` (1 MiB)
- `requireOrganizationContext(studioStore, "/runs")` (`GET` → `resources.read`, `POST` → `runs.execute`)
- `authorizeRun` middleware (`RunApiService.canAccess(principal, runId, readOnly)` → **404 Not found** on unauthorized/cross-tenant reads or writes, never revealing existence — FR-030)

Additionally, every write route enforces **FR-024 / FR-025** (`ConversationPolicyService.assertCanWrite`): active organization, active membership, `runs.execute` permission, AND (`run.ownerId === principal.userId` for user-initiated runs OR organization role `admin` / `owner`), returning **403 Forbidden** when a user can read the Run but cannot message it.

---

## Endpoints

### 1. List Conversations for a Run
`GET /runs/:runId/conversations`

- **Auth**: Run read access (else `404`).
- **Response `200 OK`**: `RunConversationsResponse`
  - Returns all conversations for `:runId` (including synthesized `legacyPlaceholder: true` entries with `availability: "no_conversation_recorded"` when the Run predates conversation recording and had agent calls).
  - Includes `defaultConversationId` (preselected when final output traces to exactly one conversation, else `null`) and `activeUserExchangesCount` (for Run cancel confirmation — FR-019).

---

### 2. Get Conversation Detail & Exchange History
`GET /runs/:runId/conversations/:conversationId`

- **Auth**: Run read access (else `404`). Returns `404` if `:conversationId` does not belong to `:runId` or current tenant.
- **Response `200 OK`**: `ConversationDetailResponse`
  - `conversation`: `AgentConversationSummary` (with live `availability`, `canSendMessage`, `canStartFresh`)
  - `exchanges`: `ConversationExchangeView[]` ordered by `sequence ASC` (workflow exchanges + user exchanges, redacted & bounded).

---

### 3. Send a Message to a Conversation
`POST /runs/:runId/conversations/:conversationId/messages`

- **Headers**: Optional `Idempotency-Key: <uuid>` (fallback if `submissionId` omitted from body; at least one MUST be provided).
- **Body**: `SubmitConversationMessageRequest` (`{ message, submissionId? }`)
- **Auth**: Run read access (else `404`) + Write authorization (else `403`).
- **Validation & Behavior**:
  - Empty message or length > `maxMessageChars` (default 20,000) → `400 Bad Request` (`INVALID_MESSAGE`).
  - Missing/invalid `submissionId` → `400 Bad Request` (`MISSING_SUBMISSION_ID`).
  - Existing `(conversationId, submissionId)` with **same** `contentHash` → **`200 OK`** `{ exchange, idempotentReplay: true }` (no new turn, no duplicate side effect).
  - Existing `(conversationId, submissionId)` with **different** `contentHash` → **`409 Conflict`** (`SUBMISSION_ID_CONFLICT`).
  - Conversation not continuable (`no_conversation_recorded`, `no_session_created`, `provider_cannot_resume`, `session_unavailable`, `agent_deleted`, `agent_provider_changed`, `retention_expired`) → **`409 Conflict`** (`CONVERSATION_NOT_CONTINUABLE`, includes `availability` & `availabilityMessage`).
  - Pending user queue full (`>= maxPendingPerConversation`, default 5) → **`429 Too Many Requests`** (`CONVERSATION_QUEUE_FULL`).
  - Success → inserts exchange in `queued` state, appends `conversation.message_submitted` audit record, triggers `ConversationRunner.pump(conversationId)`, returns **`202 Accepted`** `{ exchange, idempotentReplay: false }`.

---

### 4. Cancel a Queued or Running User Exchange
`POST /runs/:runId/conversations/:conversationId/exchanges/:exchangeId/cancel`

- **Auth**: Run read access (else `404`) + Write authorization (else `403`).
- **Behavior**:
  - Cannot cancel workflow exchanges (`source === "workflow"`) → `409 Conflict` (`CANNOT_CANCEL_WORKFLOW_EXCHANGE`).
  - Already in terminal state (`completed`, `failed`, `cancelled`, `interrupted`) → `200 OK` (idempotent no-op with current exchange).
  - `queued` → marks `cancelled` immediately, audits `conversation.exchange_cancelled`, returns `200 OK`.
  - `running` / `waiting_for_approval` → signals `AbortController` (stopping CLI child / API call), marks any pending approval `cancelled`, transitions exchange to `cancelled`, audits `conversation.exchange_cancelled`, pumps next queued exchange, returns `202 Accepted`.

---

### 5. Resolve a Pending Approval on a User Exchange
`POST /runs/:runId/conversations/:conversationId/exchanges/:exchangeId/approvals/:approvalId/resolve`

- **Body**: `ResolveConversationApprovalRequest` (`{ decision: "approved" | "rejected", response? }`)
- **Auth**: Run read access (else `404`) + approval decision authorization (`assertApprovalDecisionAuthorized` + active org/membership + `runs.execute`, else `403`).
- **Behavior**:
  - Resolves `ConversationApproval` without touching `studio_runs` or `studio_run_events`.
  - Appends `conversation.approval_resolved` audit entry.
  - Resumes the waiting exchange (on `approved`) or fails it with `APPROVAL_REJECTED` (on `rejected`) and pumps the next queued exchange.
  - Returns `202 Accepted` `{ approval, exchange }`.

---

### 6. Start a Fresh Conversation with Run Context (Explicit Fallback)
`POST /runs/:runId/conversations/fresh`

- **Body**: `StartFreshConversationRequest` (`{ sourceConversationId?, sourceNodeId?, agentId, confirmed: true, initialMessage?, submissionId? }`)
- **Auth**: Run read access (else `404`) + Write authorization (else `403`).
- **Validation & Behavior**:
  - `confirmed !== true` → `400 Bad Request` (`CONFIRMATION_REQUIRED`).
  - Agent deleted or missing from current `studioStore` → `409 Conflict` (`AGENT_DELETED`).
  - Builds bounded, redacted context seed (Run input + source call prompt/output + Run final output, ≤ 16 KiB), computes `contextSeedHash`.
  - Creates new `AgentConversation` with `origin: "fresh_with_run_context"`, `sourceConversationId`, `contextSeedHash`.
  - Appends `conversation.fresh_created` audit entry.
  - If `initialMessage` provided, validates and enqueues exchange #1 (using `submissionId`) under the same rules as endpoint #3.
  - Returns **`201 Created`** `StartFreshConversationResponse`.

---

### 7. Stream Live Conversation Events (SSE)
`GET /runs/:runId/conversations/:conversationId/events`

- **Query / Headers**: `?sequence=<n>` or `Last-Event-ID: <n>` (defaults to `0`).
- **Auth**: Run read access (else `404`).
- **Behavior**:
  - Uses Hono `streamSSE` matching `apps/server/src/api/runs/eventStream.ts`.
  - Emits `event: conversation-event`, `id: <event.sequence>`, `data: <JSON ConversationEvent>`.
  - Replays all events with `sequence > after`, then stays open streaming live thinking chunks (`exchange.thinking`), tool activity, approvals, and terminal exchange events until client disconnect (with periodic heartbeat comments `: keepalive\n\n` every 15s so long-lived conversations stay open across idle gaps between user messages).

---

## Error Envelope

All error responses use Studio's standard `ApiError` JSON shape:

```json
{
  "error": "Human-readable plain-language message",
  "code": "CONVERSATION_QUEUE_FULL",
  "details": {}
}
```
