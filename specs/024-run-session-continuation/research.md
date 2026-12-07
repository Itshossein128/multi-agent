# Research & Architectural Decisions: Agent Conversations (024)

**Feature**: [spec.md](./spec.md) | **Date**: 2026-12-07

This document resolves every architectural and technical decision for implementing Agent Conversations on top of Agent Studio's existing runtime, storage, authorization, credential broker, and Run page UI.

---

## Decision 1: First-Class Conversation & Exchange Entities (Strict Isolation from `Run`)

- **Decision**: Introduce dedicated domain entities and PostgreSQL tables (`studio_agent_conversations`, `studio_agent_conversation_exchanges`, `studio_agent_conversation_events`) paired with a `ConversationStoreContract` (`InMemoryConversationStore` + `PostgresConversationStore`), linked by foreign key to `studio_runs(id)` and scoped by `tenant_id` with forced Row Level Security (RLS).
- **Rationale**:
  - Satisfies FR-011 / SC-011 by construction: user exchanges never write to `studio_runs`, `studio_run_events`, or LangGraph checkpoints. Run status, result, output, replay, and run-list filters stay byte-identical before and after any user conversation activity.
  - Supports both post-run and mid-run conversations without colliding with the Run's own execution lease (`studio_runs.execution_owner_id`) or LangGraph thread lock.
  - Preserves conversation history even after LangGraph checkpoints expire or work-package transitions reset `agentSessions: new Overwrite({})` (`apps/server/src/compiler/workflowCompiler.ts` L1484).
- **Alternatives considered**:
  - *Child `Run` per turn*: Pollutes run lists, task links, and run-status aggregates unless filtered everywhere; forces single-node synthetic workflows and breaks the unified conversation transcript model.
  - *Appending events to `studio_run_events`*: Violates FR-011 / SC-011 (mutates the original Run's event history and breaks `replayRunEvents`).

---

## Decision 2: Capturing a Conversation for Every Agent Call Without Changing Workflow Behavior

- **Decision**: Add `captureSession?: boolean` to `AgentExecutionInput` (set to `true` by `workflowCompiler` for all workflow agent calls).
  - For **resume-capable CLI providers** (`codex`, `claude-code`, `agy`, `cursor`):
    - In `CliAgentExecutor.execute()`, compute `sessionPersistenceEnabled = sessionEnabled || Boolean(input.captureSession)`.
    - When `sessionMode` is `"stateless"` (or omitted) and `captureSession` is `true`, pass `sessionCommandArgs(backend, workerMode, undefined)` (no `--ephemeral` for Codex, no `--no-session-persistence` for Claude, `--session-id <uuid>` for Claude, JSON/stream-JSON output parsing to capture the real provider session ID).
    - Emit `onSessionUpdate(updatedSession)` so the conversation recorder persists the real provider session ID, **without** writing into `state.agentSessions` when `sessionMode === "stateless"`. Thus subsequent workflow nodes or loop iterations still start fresh in-Run sessions exactly as before (FR-003).
    - Note on container worker mode: persistent CLI session state requires the provider state volume to remain mounted for the worker; if the container/state is ephemeral or removed later, continuation fails cleanly with `SESSION_UNAVAILABLE` rather than silently starting a new session.
  - For **reused in-Run sessions** (`sessionMode === "node"` or `"shared"`):
    - Preserve existing `AgentSessionState` and `resumeSession` behavior verbatim; map all workflow invocations sharing `(runId, effectiveSessionKey)` to the **same** `AgentConversation` as consecutive workflow exchanges.
  - For **API-backed agents** (`backend.type === "api"`):
    - Mark the conversation `continuationKind = "studio_history"`. Record every workflow exchange's prompt, reply, and tool summary. When continuing, supply the recorded conversation exchanges as `shortTermHistories` to `AgentRuntime.execute()` with `sessionMode: "node"` so `ApiAgentExecutor.buildMessages()` replays the full dialogue seamlessly (FR-004).
  - For **non-resumable backends** (`local`, `process`, `webhook`, or unknown CLI provider):
    - Still record the `AgentConversation` and its workflow exchange (prompt + reply) for inspection, with `continuationKind = "none"` and `availability = "provider_cannot_resume"` (or `"no_session_created"` if a CLI call failed before producing a session ID).
- **Rationale**: Reuses 100% of existing `sessionCommandArgs()`, provider output parsers (`parseCodexOutput`, `parseClaudeOutput`, `parseAgyStreamOutputWithSession`, `parseCursorOutput`), `AgentSessionState`, `resumeSession`, and `shortTermHistories` without creating a parallel execution path.
- **Alternatives considered**:
  - *Changing default `sessionMode` from `"stateless"` to `"node"`*: Would change in-Run loop semantics for existing workflows, violating FR-003.
  - *Reconstructing conversations purely on-demand from `studio_run_events`*: Loses the full prompt sent to the agent (not stored in `agent.started`), loses sessions across work-package resets, and cannot host mid-run or post-run user exchanges durably.

---

## Decision 3: Direct User Exchanges — Reuse `AgentRuntime`, Bypass Workflow Data Validation

- **Decision**: Execute every user exchange directly through `AgentRuntime.execute()` (same runtime, executors, thinking log emission, tool runtime, and credential resolvers used by workflow nodes), **outside** `workflowCompiler`.
  - Add `directConversation?: boolean` to `AgentExecutionInput`:
    - When `directConversation === true` and resuming a CLI session, send the user's message directly (using `resumePromptMode: "delta"`, skipping the review-loop `continuationPrompt()` boilerplate that refers to "prior to review").
    - Never run `parseResultEnvelope()`, `enforceSchema()`, `ContractViolationError`, or `WorkflowDefinition` edge routing on user messages or replies (FR-010).
    - Forward all `AgentExecutionEvent`s (`agent.started`, `llm.*`, `tool.*`, `log` including `channel: "thinking"`, `agent.completed`, `agent.failed`) into `studio_agent_conversation_events` (redacted and bounded via existing `redact` and `boundJsonValue`).
    - When `onSessionUpdate` returns an updated `sessionId` (e.g., Claude forking/rotating a session ID on `--resume`), update `latest_session_id`, append to `session_id_chain`, and record `session_id_before` / `session_id_after` on the exchange (FR-015).
- **Rationale**: Guarantees identical provider invocation, thinking visibility (`023`), tool execution, redaction, and telemetry while completely decoupling direct user chat from workflow contracts.
- **Alternatives considered**:
  - *Invoking `CliAgentExecutor` directly, bypassing `AgentRuntime`*: Loses short-term history assembly for API agents, abort/timeout composition, working-memory stripping, and uniform event handling.

---

## Decision 4: Per-Conversation Ordering, Mid-Run Coordination & Cross-Instance Idempotency

- **Decision**: Introduce `ConversationCoordinator` + `ConversationRunner` with database-backed FIFO serialization and lease ownership (mirroring `PostgresRunStore` execution leases):
  - **Queue & sequence**: Every exchange (workflow or user) gets a monotonically increasing `sequence` per `conversation_id`, allocated atomically in the store.
  - **Idempotency**: User submissions require a client-supplied `submissionId` (UUID, or `Idempotency-Key` header / body field). Enforce a partial unique index `UNIQUE (conversation_id, submission_id) WHERE submission_id IS NOT NULL` alongside `content_hash = sha256(message)`:
    - Same `(conversation_id, submission_id)` + identical `content_hash` → return existing exchange (HTTP 200, no second execution).
    - Same `(conversation_id, submission_id)` + different `content_hash` → HTTP 409 `SUBMISSION_ID_CONFLICT`.
  - **Queue bound**: Before enqueueing a user exchange, verify `pendingUserExchanges < workspaceMaxPending` (default `5`); otherwise return HTTP 429 `CONVERSATION_QUEUE_FULL`.
  - **Single-active lease**: `studio_agent_conversations` carries `execution_owner_id`, `execution_lease_expires_at`, `execution_heartbeat_at`. A runner claims a conversation atomically (`UPDATE ... WHERE (execution_owner_id IS NULL OR execution_lease_expires_at < now())`) and renews heartbeats while running.
  - **Mid-run coordination (FR-017, FR-018)**:
    - When `workflowCompiler` starts a stateless agent call, it creates the conversation with exchange #1 already `running` under the workflow's lease. Any user message arriving meanwhile is stored as `queued` and automatically pumped once the workflow call completes and releases the lease.
    - When `workflowCompiler` re-enters a reused (`node`/`shared`) conversation, it calls `coordinator.acquireWorkflowTurn(conversationId, signal)` which enqueues a workflow exchange and awaits its turn in the same FIFO order. Once an active user exchange finishes, the workflow call reads the conversation's latest `AgentSessionState` (and updated API history) and proceeds with the agent's updated context.
  - **Restart recovery (FR-036)**: On server boot, `recoverInterruptedConversations()` claims conversations with expired leases:
    - Any `running` user exchange → transitioned to `interrupted` (`errorCode: "SERVER_RESTART"`, never auto-replayed).
    - Any conversation with remaining `queued` user exchanges → pumped in sequence order.
  - **Cancellation (FR-016, FR-019)**:
    - Cancelling a `queued` user exchange marks it `cancelled` immediately; the runner skips it.
    - Cancelling a `running` user exchange aborts its `AbortController` (stopping the CLI child process / API request), marks it `cancelled`, releases the turn, and pumps the next queued exchange.
    - Cancelling a `Run` only aborts workflow execution; user exchanges continue untouched. `GET /runs/:runId/conversations` exposes `activeUserExchangesCount` so the Run cancel confirmation modal displays the warning.
- **Rationale**: Matches existing `PostgresRunStore` lease mechanics and broker partial-unique idempotency patterns; works across multiple Studio server replicas without introducing Redis or an external queue.
- **Alternatives considered**:
  - *In-memory `Map<conversationId, Promise>` only*: Breaks under multi-instance deployments and loses queue state on restart.
  - *PostgreSQL advisory locks held across long CLI runs*: Ties up pooled DB connections for minutes per turn; lease rows with heartbeats avoid connection exhaustion.

---

## Decision 5: Authorization, Current-Policy Enforcement, Workspace Boundaries & Approvals

- **Decision**: Implement `ConversationPolicyService` invoked at **both** submission time and exchange execution start:
  - **Read access (FR-030)**: Reuse `RunApiService.canAccess(principal, runId, true)`. If denied, return HTTP 404 (`Not found`) without leaking Run or conversation existence.
  - **Write access (FR-024, FR-025)**:
    1. Pass read access first (else 404).
    2. Assert organization is `active` and caller's membership is `active` (reusing `RunOrganizationAccess` / `studioStore`).
    3. Assert caller currently holds `"runs.execute"` permission.
    4. Assert caller is EITHER the Run's initiator (`run.ownerId === principal.userId && run.initiatorKind === "user"`, where absent `initiatorKind` on legacy user-started runs defaults to `"user"` per `RunOrganizationAccess`) OR holds organization role `"admin"` or `"owner"`. (Schedule/trigger/service runs have no user initiator, so only admins/owners can message them.)
    5. Refusals return HTTP 403 (`FORBIDDEN`) with a clear reason and append an audit entry.
  - **Current agent, tools & provider (FR-026)**:
    - Fetch authoritative `AgentRecord` from `studioStore` at execution start (never use `run.agentsSnapshot` for authorization).
    - Deleted agent → mark conversation `agent_deleted`, fail exchange with `AGENT_DELETED`.
    - Changed backend type or provider → mark conversation `agent_provider_changed`, fail exchange with `AGENT_PROVIDER_CHANGED`.
    - Resolve active tools solely from the agent's current `tools` list intersected with current enabled `ToolRecord`s in `studioStore`.
  - **Workspace & destination boundaries (FR-029)**:
    - Apply `withResolvedWorkspaceRoot` + `assertExecutionPolicy` + `SandboxExecutionBarrier` using the agent's *current* `executionPolicy.workspaceRoot` and the workspace's currently configured allowed roots (including attached workspace repository paths from `studioStore` / `CLI_AGENT_WORKSPACE_ROOTS`).
    - Enforce confinement in both CLI worker spawn/sandbox and `ToolRuntime` calls; any `SandboxBoundaryViolationError` / `ExecutionPolicyError` / `ToolPolicyError` is captured as a structured policy denial on the exchange and audited.
  - **Turn-scoped credentials (FR-027)**:
    - Pass `credentialPrincipal = { tenantId: run.tenantId, principalId: exchange.senderUserId }` and `runId` (original Run ID) to `AgentRuntime.execute()`, so `BrokerApiCredentialResolver` / `BrokerWorkerCredentialResolver` / `ToolRuntime` lease fresh short-lived credentials under the *continuing user's* current broker policy. Never read or cache credentials from the Run's stored state.
  - **Human approval gates during a user exchange (FR-028)**:
    - Support approval-gated tool calls (or agent `needs_human` approval requests) inside a user exchange via a dedicated `ConversationApproval` record (stored in `studio_agent_conversation_approvals` or a JSONB/child table linked to `exchange_id`, **never** writing `status = 'waiting_for_human'` to `studio_runs`).
    - Surface pending conversation approvals on the Run detail page inside the existing `ApprovalPanel` UX, resolved via `POST /runs/:runId/conversations/:conversationId/exchanges/:exchangeId/approvals/:approvalId/resolve` using the same `assertApprovalDecisionAuthorized()` rules.
    - When paused on approval, the exchange enters `waiting_for_approval` and holds its place in the conversation queue until approved/rejected/cancelled.
  - **Audit trail (FR-031)**:
    - Append `OrganizationAuditEntry` records via `studioStore.appendOrganizationAudit(...)` for `conversation.message_submitted`, `conversation.policy_denied`, `conversation.access_denied`, `conversation.approval_requested`, `conversation.approval_resolved`, `conversation.exchange_cancelled`, `conversation.fresh_created`, and `conversation.session_unavailable`, with payload redaction via `redact()`.
  - **Budgets & timeouts (FR-039)**:
    - Enforce `AgentRuntime.maxExecutionMs` and existing organization budget reservation/check attributed to `exchange.senderUserId` and `runId`.
- **Rationale**: Guarantees that bypassing workflow data validation (FR-010) never weakens tenant isolation, RBAC, workspace confinement, credential least-privilege, or human governance.
- **Alternatives considered**:
  - *Reusing `ApprovalManager.handleApprovalRequested` directly*: Mutates `studio_runs.status` to `"waiting_for_human"` and appends `run.paused` to `studio_run_events`, violating FR-011 / SC-011.

---

## Decision 6: Provider Session-Unavailable Detection & Explicit Fresh Fallback

- **Decision**:
  - Add `src/agents/runtime/sessionResumeErrors.ts` classifying provider resume failures into:
    - `SESSION_UNAVAILABLE`: provider explicitly reports missing/expired/unknown session ID (e.g., Codex unknown thread/session, Claude `--resume` session not found, Agy conversation not found, Cursor session not found, or missing worker session directory). Marks the conversation `availability = "session_unavailable"`, ends the exchange as `failed` with `errorCode = "SESSION_UNAVAILABLE"`, emits audit, and **never** retries in a fresh session (FR-021).
    - `SESSION_BUSY`: provider reports session locked/in-use elsewhere. Ends the exchange as `failed` with `errorCode = "SESSION_BUSY"`, leaves conversation `continuable`, does not auto-retry.
    - General execution error: normal `failed` outcome; conversation remains `continuable`.
  - **Fresh conversation with Run context (FR-022, FR-023)**:
    - Separate endpoint `POST /runs/:runId/conversations/fresh` requiring `confirmed: true`.
    - Builds a bounded, redacted seed payload containing: Run input, source call's prompt and reply (if a source conversation/call was chosen), and the Run's final output (capped to a configurable byte budget, e.g., 16 KiB total, with truncation markers).
    - Stores `origin = "fresh_with_run_context"`, `source_conversation_id`, and `context_seed_hash` (SHA-256) for auditability.
    - UI defaults to continuing an existing fresh conversation for the same `(runId, sourceConversationId)`; creating an additional fresh conversation requires another explicit confirmation.
- **Rationale**: Prevents silent context loss while giving operators a clear, auditable recovery path for legacy Runs (including `run-mxd2nf6o-nclhsw`).

---

## Decision 7: Final-Output Attribution & Multi-Agent Identification

- **Decision**:
  - **Execution identity (FR-006)**: Capture structured descriptor metadata on every `AgentConversation`: `agentId`, `agentName`, `nodeId`, `nodeName`, `turnNumber` (loop iteration / attempt), `branchKey`, `fanoutItemIndex`, `fanoutItemLabel`, `subgraphPath`, `provider`, `backendType`, `continuationKind`, `origin`.
  - **Default preselection (FR-007)**: Compute `defaultConversationId` deterministically from the Run's workflow definition and event log:
    1. Identify the terminal `output` node(s) that executed (or the final `node.completed` node if no explicit `output` node exists).
    2. Walk upstream edges through passthrough/output nodes along actually traversed edges (`edge.traversed` / `node.completed`).
    3. Collect the distinct `AgentConversation` IDs of the immediately producing agent node(s).
    4. If `producingConversations.length === 1`, set `defaultConversationId = producingConversations[0]`. Otherwise (`0` or `> 1`, e.g., parallel join or fan-out merge), set `defaultConversationId = null` (user must choose).
- **Rationale**: Covers single-agent runs, sequential chains (`agent1 → agent2`), and safely avoids guessing on parallel joins.

---

## Decision 8: Retention, Bounds, Live Streaming & Run Page UI Integration

- **Decision**:
  - **Retention (FR-037)**: Store `retention_expires_at = last_activity_at + (workspaceRetentionDays * 86400s)` (default 30 days, configurable via workspace settings / env `CONVERSATION_SESSION_RETENTION_DAYS`). Once expired, `availability` resolves to `"retention_expired"`, messaging is refused, and provider session references may be pruned while conversation history remains readable alongside the Run.
  - **Limits (FR-034, FR-038)**:
    - Max user message length: `20_000` characters (configurable, rejected with HTTP 400 before queueing).
    - Max pending user messages per conversation: `5` (configurable per workspace).
    - Stored prompts, replies, and outputs bounded via existing `boundJsonValue` / `RUN_EVENT_MAX_PAYLOAD_BYTES` with explicit `truncated: true` marker shown in the UI.
  - **Live streaming (FR-014)**: Add `GET /runs/:runId/conversations/:conversationId/events` using Hono's `streamSSE` (identical pattern to `apps/server/src/api/runs/eventStream.ts`), supporting `Last-Event-ID` / `sequence` resume and emitting `conversation-event` frames (`exchange.queued`, `exchange.started`, `exchange.thinking`, `exchange.tool_started`, `exchange.tool_completed`, `exchange.tool_failed`, `exchange.approval_requested`, `exchange.approval_resolved`, `exchange.completed`, `exchange.failed`, `exchange.cancelled`, `exchange.interrupted`, `conversation.updated`).
  - **Run page UI (`apps/web`)**:
    - Add an "Agent Conversations" workspace panel on `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx` with:
      - Conversation picker sidebar/dropdown showing all conversations of the Run with agent name, step name, turn/branch/item badge, provider, `Studio-managed history` or `New conversation` badge, live in-progress spinner, and availability pill (with plain-language reason).
      - Active conversation thread showing workflow exchanges (starting with the workflow prompt + reply) and user exchanges in strict sequence order, reusing `ReadableContent`, `ThinkingTranscript` / `RunThinkingSection` styling, tool call chips, policy-denial callouts, and `ApprovalPanel` for approval-gated exchanges.
      - Composer generating a client-side `submissionId` (UUID) retained across retries of the same send action, disabled with clear explanation when unavailable or unauthorized, plus a distinct "Start new conversation with Run context" button with explicit confirmation modal for unavailable conversations.
      - Mid-run banner warning when the Run is still active, and Run-cancel confirmation text showing `activeUserExchangesCount` when `> 0`.
- **Rationale**: Integrates naturally into the existing Run detail page and reuses proven SSE, thinking, and approval UI components.

---

## Decision 9: Deterministic Acceptance Fixture & Legacy Verification

- **Decision**: Build a reusable, public test fixture (`tests/fixtures/mockResumableCli.cjs` + helper workflows):
  - Deterministic CLI stand-in that supports session creation, `--resume <sessionId>` persistence in a temp directory, unique per-session tag recall, side-effect counter increments, workspace file writes (to test `SandboxExecutionBarrier`), artificial delay (for mid-run concurrency tests), and fault injection (`session_not_found`, `session_busy`, `approval_required`).
  - Covers every acceptance scenario in `spec.md` (single-agent post-run, two-agent output redirection, mid-run steering & queueing, multi-agent parallel/loop/fan-out, API Studio-managed history, legacy/expired session, unauthorized users, duplicate submissions, workspace boundary block, restart recovery, cancellation).
  - Verify the legacy/no-session behavior against the acceptance-example Run (`run-mxd2nf6o-nclhsw` in org `pga`) when present, and via an equivalent legacy fixture Run in automated CI.
- **Rationale**: Makes all 13 success criteria deterministically testable without external provider keys or org-specific dependencies (FR-040).
