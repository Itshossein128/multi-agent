---

description: "Actionable, dependency-ordered task list for Agent Conversations (024)"
---

# Tasks: Agent Conversations — Talk Directly to Any Agent Call of a Run

**Input**: Design documents from `/specs/024-run-session-continuation/`

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/agent-conversations.contract.ts](./contracts/agent-conversations.contract.ts), [contracts/http-api.md](./contracts/http-api.md), [quickstart.md](./quickstart.md)

**Tests**: Included per feature specification (deterministic resumable CLI fixture, scenario matrix for all 6 user stories, and PostgreSQL persistence + RLS suite).

**Organization**: Tasks are grouped by user story in priority order (`P1`: US1, US5, US2, US3 → `P2`: US4, US6) so each story can be implemented and validated independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US6]`), used only in user-story phases
- Every task includes exact repository file paths and verbatim constraints from `data-model.md`

---

## Phase 1: Setup (Shared Contracts, Migration & Deterministic Fixture)

**Purpose**: Create the shared type contracts, database schema migration, and public reproducible test fixture required across all stories.

- [X] T001 Create shared conversation types, enums (`ConversationOrigin`, `ConversationContinuationKind`, `ConversationStoredAvailabilityState`, `ConversationAvailability`, `ExchangeSource`, `ExchangeStatus`, `ExchangeErrorCode`, `ConversationApprovalStatus`, `ConversationEventType`), `CONVERSATION_DEFAULTS` (`maxMessageChars: 20_000`, `maxPendingPerConversation: 5`, `retentionDays: 30`, `contextSeedMaxBytes: 16_384`), and `CONVERSATION_AVAILABILITY_COPY` in `packages/types/src/agentConversations.ts` and re-export them from `packages/types/src/index.ts`
- [X] T002 [P] Create PostgreSQL migration `infrastructure/studio/migrations/029_agent_conversations.sql` defining `studio_agent_conversations` (`tenant_id TEXT NOT NULL`, FK to `studio_runs(id)` ON DELETE CASCADE, `session_id_chain JSONB NOT NULL DEFAULT '[]'`, `exchange_count INTEGER NOT NULL DEFAULT 0`, lease columns `execution_owner_id`/`execution_lease_expires_at`/`execution_heartbeat_at`), `studio_agent_conversation_exchanges` (`UNIQUE (conversation_id, sequence)`, partial `UNIQUE (conversation_id, submission_id) WHERE submission_id IS NOT NULL`), `studio_agent_conversation_events` (`UNIQUE (conversation_id, sequence)`), and `studio_agent_conversation_approvals`, plus all indexes from `data-model.md` and forced tenant RLS (`studio_current_tenant_id()`, `ENABLE` + `FORCE ROW LEVEL SECURITY`)
- [X] T003 [P] Build deterministic resumable CLI test fixture in `tests/fixtures/mockResumableCli.cjs` supporting session creation, `--resume <sessionId>` state persistence in a temp directory, unique per-session tag recall, side-effect counter increments, workspace file writes, configurable sleep delay, and fault injection (`session_not_found`, `session_busy`, `approval_required`)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core runtime hooks, durable/in-memory stores, access policy, and FIFO coordinator that block all user stories.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [X] T004 Extend `AgentExecutionInput` in `src/agents/runtime/types.ts` with optional `captureSession?: boolean` and `directConversation?: boolean` flags and export them via `src/agents/runtime/index.ts`
- [X] T005 [P] Implement provider resume error classifiers (`classifySessionResumeError` returning `"SESSION_UNAVAILABLE" | "SESSION_BUSY" | null` for `codex`, `claude-code`, `agy`, `cursor` stderr/stdout/exit patterns and missing worker session state) in `src/agents/runtime/sessionResumeErrors.ts` and export from `src/agents/runtime/index.ts`
- [X] T006 Update `CliAgentExecutor.execute` in `src/agents/runtime/cliAgentExecutor.ts` to compute `sessionPersistenceEnabled = sessionEnabled || Boolean(input.captureSession)` for resume-capable CLI providers (`codex`, `claude-code`, `agy`, `cursor`) so stateless workflow calls persist and capture real provider session IDs via `sessionCommandArgs(backend, workerMode, undefined)` without mutating stateless in-Run behavior, and when `directConversation === true` on resume send the user's message directly without review-loop boilerplate
- [X] T007 Update `AgentRuntime.execute` in `src/agents/runtime/agentRuntime.ts` to support `directConversation` history injection for API-backed agents (`shortTermHistories` replay) and expose captured prompt, reply, tool summary, and updated `AgentSessionState` callbacks cleanly
- [X] T008 [P] Define `ConversationStoreContract`, lease acquisition/renewal interfaces, and persistence helper types in `apps/server/src/runtime/conversation/contracts.ts`
- [X] T009 [P] Implement `InMemoryConversationStore` in `apps/server/src/runtime/conversation/inMemoryConversationStore.ts` enforcing atomic per-conversation `sequence` allocation, `(conversationId, submissionId)` idempotency with `contentHash` conflict checks, bounded/redacted prompt/reply/output storage (`redact` + `boundJsonValue` with `messageTruncated`/`replyTruncated`), pending queue counting, and SSE event listener subscriptions
- [X] T010 [P] Implement `PostgresConversationStore` in `apps/server/src/runtime/conversation/postgresConversationStore.ts` using write-through persistence, `withOrganization` / `scopedDbClient` RLS scoping, conditional lease claim/heartbeat (`execution_owner_id`, `execution_lease_expires_at`, `execution_heartbeat_at`), and `hydrate()` on boot matching `PostgresRunStore` patterns
- [X] T011 Implement `ConversationPolicyService` in `apps/server/src/runtime/conversation/conversationPolicy.ts` enforcing read access via `RunApiService.canAccess` (404 non-disclosure), write access for Run initiator (`ownerId === userId` on user-initiated runs) or org `admin`/`owner` with active org, active membership, and `runs.execute`, plus the 9-level availability precedence (`not_permitted` → `agent_deleted` → `agent_provider_changed` → `retention_expired` → `no_session_created` → `provider_cannot_resume` → `session_unavailable` → `call_in_progress` → `continuable`)
- [X] T012 Implement `ConversationCoordinator` in `apps/server/src/runtime/conversation/conversationCoordinator.ts` providing per-conversation FIFO serialization, lease ownership across instances, idempotent user message queueing (`submissionId` + `contentHash`, queue bound default `5` returning `CONVERSATION_QUEUE_FULL`), and workflow turn recording hooks
- [X] T013 Export conversation runtime modules via barrel `apps/server/src/runtime/conversation/index.ts` and wire `ConversationStore` + `ConversationCoordinator` initialization into `apps/server/src/runtime/runExecutor.ts` and `apps/server/src/index.ts`

**Checkpoint**: Foundation ready — user story implementation can now begin.

---

## Phase 3: User Story 1 - Correct an Agent After the Run Is Done (Priority: P1) 🎯 MVP

**Goal**: Every workflow agent call records a conversation (first exchange = workflow prompt + reply). After a Run completes, an authorized user opens the preselected final-output conversation on the Run page, sends direct commands (bypassing workflow schema/contract validation) to the same provider session (or Studio-managed history for API agents), sees live streamed replies/thinking/tools, and the original Run stays completely unchanged.

**Independent Test**: Run the two-agent fixture (`agent1 -> agent2` using `mockResumableCli.cjs`), open `agent2`'s preselected conversation, send `"Repeat your tag and write it to <allowed path>"`, and verify the reply echoes the tag, the file exists, `agent1`'s conversation is independently controllable, API-backed agents work as `"Studio-managed history"`, and `studio_runs` / `studio_run_events` are unchanged.

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [X] T014 [P] [US1] Write post-run conversation capture, two-agent output redirection, workflow-validation bypass (`FR-010`), Run immutability (`SC-011`), and API `"Studio-managed history"` integration tests in `tests/agentConversations.test.ts`

### Implementation for User Story 1

- [X] T015 [US1] Hook workflow agent calls in `apps/server/src/compiler/workflowCompiler.ts` to call `ConversationCoordinator` with `captureSession: true` so every agent call creates a conversation (or appends to an existing conversation for `node`/`shared` `sessionMode`), records exchange #1 with redacted/bounded workflow prompt, reply, tool activity, and real `AgentSessionState` without writing stateless sessions back into LangGraph `state.agentSessions`
- [X] T016 [US1] Implement `ConversationRunner` in `apps/server/src/runtime/conversation/conversationRunner.ts` executing queued user exchanges directly via `AgentRuntime.execute` (never `workflowCompiler` / `parseResultEnvelope` / `enforceSchema`), passing `resumeSession` + `directConversation: true` for CLI providers or `shortTermHistories` for API (`studio_history`) providers, tracking `sessionIdBefore`/`sessionIdAfter` and `sessionIdChain`, extracting `reportedPaths`, and emitting live `ConversationEvent`s (including `exchange.thinking` chunks from `channel: "thinking"`)
- [X] T017 [P] [US1] Implement `ConversationApiService` core endpoints (`listConversations`, `getConversation`, `submitMessage` with trimmed non-empty message ≤ `20_000` chars and required `submissionId` ≤ `128` chars) in `apps/server/src/api/runs/conversationApiService.ts`
- [X] T018 [P] [US1] Implement SSE endpoint helper `streamConversationEvents` (`event: conversation-event`, `Last-Event-ID` / `sequence` resume, 15s keepalive comments) in `apps/server/src/api/runs/conversationEventStream.ts`
- [X] T019 [US1] Mount `GET /runs/:runId/conversations`, `GET /runs/:runId/conversations/:conversationId`, `POST /runs/:runId/conversations/:conversationId/messages`, and `GET /runs/:runId/conversations/:conversationId/events` under `authorizeRun` in `apps/server/src/api/runs.ts`
- [X] T020 [P] [US1] Create Studio web REST client (`listRunConversations`, `getConversation`, `submitConversationMessage`) in `apps/web/src/services/conversationService.ts` and SSE client with `Last-Event-ID` resume in `apps/web/src/services/conversationEventStream.ts`
- [X] T021 [P] [US1] Build `ConversationThread` component in `apps/web/src/components/runs/ConversationThread.tsx` rendering workflow and user exchanges in sequence order with `ReadableContent`, live thinking transcript (`exchange.thinking`), tool call chips, truncation badges, and `"Studio-managed history"` / `"Workflow prompt"` labels
- [X] T022 [P] [US1] Build `ConversationComposer` component in `apps/web/src/components/runs/ConversationComposer.tsx` managing a stable client-generated `submissionId` UUID across retries, enforcing `maxMessageChars` (`20_000`), and showing disabled/availability explanations
- [X] T023 [US1] Build `AgentConversationsSection` in `apps/web/src/components/runs/AgentConversationsSection.tsx` and integrate it into `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`

**Checkpoint**: User Story 1 (MVP) is fully functional and independently testable end-to-end.

---

## Phase 4: User Story 5 - Only Authorized Users, Only Within Current Policy (Priority: P1)

**Goal**: Enforce strict server-side authorization (initiator + org admin/owner with active membership and `runs.execute`), current authoritative agent/tool/workspace/credential/budget policies on every exchange, workspace boundary blocking, isolated conversation approvals without mutating `studio_runs`, and complete organization audit logging.

**Independent Test**: Verify non-initiator member gets `403`, demoted initiator (`viewer`) gets `403`, cross-org/unauthorized user gets `404`, org `admin`/`owner` succeeds, revoked tool is unavailable and logged in `policyDenials`, out-of-workspace write is blocked (`WORKSPACE_BOUNDARY_VIOLATION`), approval-gated action pauses in `waiting_for_approval` without touching `studio_runs.status`, and every decision appears in `studio_organization_audit`.

### Tests for User Story 5 ⚠️

- [X] T024 [P] [US5] Write RBAC/initiator/admin-owner access, revoked tool/credential, `SandboxExecutionBarrier` out-of-workspace block, isolated conversation approval resolution, and organization audit trail tests in `tests/agentConversationPolicy.test.ts`

### Implementation for User Story 5

- [X] T025 [US5] Extend `ConversationPolicyService` in `apps/server/src/runtime/conversation/conversationPolicy.ts` to re-fetch the authoritative current `AgentRecord` and enabled `ToolRecord`s from `studioStore` at exchange execution start (detecting `AGENT_DELETED` / `AGENT_PROVIDER_CHANGED`), enforce `withResolvedWorkspaceRoot` + `assertExecutionPolicy` + `SandboxExecutionBarrier` against current workspace/repository allowed roots, and check organization budgets/timeouts attributed to `senderUserId` and `runId`
- [X] T026 [US5] Wire turn-scoped `credentialPrincipal = { tenantId, principalId: exchange.senderUserId }` with original `runId` (never reading secrets from Run state) and structured `ExchangePolicyDenial` recording (`access`, `workspace`, `tool`, `credential`, `approval`, `budget`) into `ConversationRunner` in `apps/server/src/runtime/conversation/conversationRunner.ts`
- [X] T027 [US5] Implement isolated `ConversationApproval` pause/resume lifecycle (`waiting_for_approval`, `APPROVAL_REJECTED` on rejection, `assertApprovalDecisionAuthorized` check without mutating `studio_runs.status` or `studio_run_events`) in `apps/server/src/runtime/conversation/conversationRunner.ts` and `apps/server/src/api/runs/conversationApiService.ts`, and mount `POST /runs/:runId/conversations/:conversationId/exchanges/:exchangeId/approvals/:approvalId/resolve` in `apps/server/src/api/runs.ts`
- [X] T028 [US5] Record redacted `OrganizationAuditEntry` events (`conversation.message_submitted`, `conversation.access_denied`, `conversation.policy_denied`, `conversation.approval_requested`, `conversation.approval_resolved`, `conversation.exchange_cancelled`, `conversation.fresh_created`, `conversation.session_unavailable`) via `studioStore.appendOrganizationAudit` in `apps/server/src/runtime/conversation/conversationPolicy.ts` and `apps/server/src/runtime/conversation/conversationRunner.ts`
- [X] T029 [US5] Add `resolveConversationApproval` to `apps/web/src/services/conversationService.ts` and render `policyDenials` callouts and interactive approval controls (reusing `ApprovalPanel` UX) inside `apps/web/src/components/runs/ConversationThread.tsx`

**Checkpoint**: User Stories 1 and 5 are complete — direct conversations are secure and policy-enforced.

---

## Phase 5: User Story 2 - Correct an Agent While the Workflow Is Running (Priority: P1)

**Goal**: Allow users to message finished agents while a Run is still running or waiting for a human, queue messages for an agent whose call is in progress, coordinate shared FIFO ordering with reused (`node`/`shared`) workflow calls, and warn users on Run cancel when user exchanges remain active.

**Independent Test**: Start the fixture workflow with a slow `agent2` (2s delay); message finished `agent1` and verify immediate execution while the Run stays `running`; message working `agent2` and verify queueing (`call_in_progress`) until `agent2`'s call ends; verify reused-session loop steps wait for an active user exchange and receive updated context; verify cancelling the Run leaves active user exchanges running and warns the user.

### Tests for User Story 2 ⚠️

- [X] T030 [P] [US2] Write mid-run steering (finished agent immediate, working agent queued), reused-session workflow-vs-user FIFO coordination, waiting-for-human non-interference, and Run-cancel isolation tests in `tests/agentConversationMidRun.test.ts`

### Implementation for User Story 2

- [X] T031 [US2] Implement `acquireWorkflowTurn` and `releaseWorkflowTurn` in `apps/server/src/runtime/conversation/conversationCoordinator.ts` so stateless workflow calls hold the conversation lease immediately on exchange #1 and automatically pump queued user messages on release, while reused (`node`/`shared`) workflow calls wait in the same FIFO queue behind active user exchanges and read the updated `latestSessionId` / API history before running
- [X] T032 [US2] Integrate `acquireWorkflowTurn` / `releaseWorkflowTurn` and live `conversation.created` / `conversation.updated` emission into `apps/server/src/compiler/workflowCompiler.ts` so conversations appear on the Run page as soon as an agent call starts (in `queued`, `running`, `waiting_for_human`, and terminal Run states)
- [X] T033 [US2] Expose `activeUserExchangesCount` in `apps/server/src/api/runs/conversationApiService.ts` (`GET /runs/:runId/conversations`) and ensure `RunExecutor.cancel` in `apps/server/src/runtime/runExecutor.ts` aborts workflow execution without cancelling user exchanges
- [X] T034 [P] [US2] Create `RunCancelConfirmDialog` in `apps/web/src/components/runs/RunCancelConfirmDialog.tsx` displaying the active user exchange count when `activeUserExchangesCount > 0` (FR-019) and wire it + the active-run workspace concurrency warning banner into `apps/web/src/components/runs/AgentConversationsSection.tsx` and `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`

**Checkpoint**: User Story 2 is independently functional — mid-run and post-run steering both work seamlessly.

---

## Phase 6: User Story 3 - Find the Right Conversation in a Multi-Agent Run (Priority: P1)

**Goal**: Clearly identify every conversation in complex multi-agent Runs (parallel branches, reused vs stateless loops, dynamic fan-out items, subgraphs) and deterministically preselect the single final-output producer when unambiguous.

**Independent Test**: Run the multi-agent fixture (2 parallel branches with same agent, 1 `node`-mode loop of 2 iterations, 1 `stateless` loop of 2 iterations, 1 fan-out of 2 items), confirm every conversation displays `agentName`, `nodeName`, `turnNumber`, `branchKey`, `fanoutItemLabel`, `subgraphPath`, `provider`, and live status, confirm `defaultConversationId` is `null` for a parallel join and preselected for a single producer, and verify messages reach only the selected conversation.

### Tests for User Story 3 ⚠️

- [X] T035 [P] [US3] Add multi-agent identification (parallel branches, reused vs stateless loops, fan-out items, subgraph paths) and final-output single-producer attribution tests in `tests/agentConversations.test.ts`

### Implementation for User Story 3

- [X] T036 [US3] Propagate `nodeName`, `turnNumber` (loop iteration / retry attempt), `branchKey`, `fanoutItemIndex`, `fanoutItemLabel`, and `subgraphPath` from `apps/server/src/compiler/workflowCompiler.ts` and `apps/server/src/compiler/subgraphRunner.ts` when creating/updating conversations via `ConversationCoordinator`
- [X] T037 [US3] Implement deterministic `resolveDefaultConversationId` in `apps/server/src/runtime/conversation/conversationAttribution.ts` walking upstream traversed edges from executed output/terminal node(s) to identify whether exactly one conversation produced the Run's final output (returning `null` on joins or zero producers)
- [X] T038 [US3] Build `ConversationPicker` component in `apps/web/src/components/runs/ConversationPicker.tsx` rendering each conversation with `agentName`, `nodeName`, turn/branch/fan-out/subgraph badges, provider pill, origin badge, live in-progress indicator, availability status with plain-language reason, and default preselection behavior, and connect it in `apps/web/src/components/runs/AgentConversationsSection.tsx`

**Checkpoint**: All P1 user stories (US1, US5, US2, US3) are complete and independently verified.

---

## Phase 7: User Story 4 - Understand Why a Conversation Can't Continue, and Start a Fresh One (Priority: P2)

**Goal**: Show plain-language reasons for legacy Runs (including `run-mxd2nf6o-nclhsw`), missing/expired provider sessions, and deleted/changed agents; never auto-fallback to a new session; offer `"Start new conversation with Run context"` strictly behind explicit user confirmation with bounded, audited context seeding.

**Independent Test**: Open a legacy Run with zero rows in `studio_agent_conversations` and verify synthesized `no_conversation_recorded` descriptors; delete a mock CLI session file and verify `SESSION_UNAVAILABLE` with zero auto-fallback; verify `POST .../conversations/fresh` rejects missing `confirmed: true` with `400` and succeeds with `201` when confirmed, creating a clearly labeled `fresh_with_run_context` conversation seeded with bounded Run context.

### Tests for User Story 4 ⚠️

- [X] T039 [P] [US4] Add legacy Run `no_conversation_recorded` synthesis, expired-session `SESSION_UNAVAILABLE` (no auto-fallback), `SESSION_BUSY`, and explicit `confirmed: true` fresh-conversation seeding tests in `tests/agentConversations.test.ts`

### Implementation for User Story 4

- [X] T040 [US4] Implement legacy Run descriptor synthesis (`synthesizeLegacyConversations` reading `agent.started` events when no conversations exist, marking `legacyPlaceholder: true` and `availability: "no_conversation_recorded"`) in `apps/server/src/runtime/conversation/conversationAttribution.ts`
- [X] T041 [US4] Wire `classifySessionResumeError` into `ConversationRunner` in `apps/server/src/runtime/conversation/conversationRunner.ts` so `SESSION_UNAVAILABLE` transitions the conversation's `availabilityState` to `"session_unavailable"`, audits `conversation.session_unavailable`, and never retries in a fresh session, while `SESSION_BUSY` fails cleanly without marking the conversation unavailable
- [X] T042 [US4] Implement bounded, redacted Run context seed builder (`buildRunContextSeed` ≤ `16_384` bytes with SHA-256 `contextSeedHash`: Run input + source call prompt/output + Run final output) and `startFreshConversation` (`confirmed === true` required, `400 CONFIRMATION_REQUIRED` otherwise, `409 AGENT_DELETED` if agent missing, audits `conversation.fresh_created`) in `apps/server/src/runtime/conversation/conversationRunner.ts` and `apps/server/src/api/runs/conversationApiService.ts`, and mount `POST /runs/:runId/conversations/fresh` in `apps/server/src/api/runs.ts`
- [X] T043 [US4] Add `startFreshConversation` to `apps/web/src/services/conversationService.ts` and add the separate `"Start new conversation with Run context"` button, explicit confirmation modal, `"New conversation"` badges, and default continuation of existing fresh conversations in `apps/web/src/components/runs/ConversationComposer.tsx` and `apps/web/src/components/runs/ConversationPicker.tsx`

**Checkpoint**: User Story 4 is complete — unavailable conversations and explicit fresh fallback are fully handled.

---

## Phase 8: User Story 6 - Ordered, Duplicate-Safe, Restart-Proof Conversations (Priority: P2)

**Goal**: Guarantee cross-instance idempotency, strict FIFO ordering, queue limits, exchange cancellation, PostgreSQL durability & RLS isolation, crash recovery (`running` → `interrupted`, `queued` → resumed), and 30-day session retention enforcement.

**Independent Test**: Run `tests/agentConversationPersistence.test.ts` against PostgreSQL (`MEMORY_TEST_DATABASE_URL`) verifying 50 duplicate-submission trials produce 0 duplicate turns/side effects, 5 rapid submissions execute strictly 1..5, 6th returns `429`, queued & running cancellations work and resume the queue, simulated restart marks running exchanges `interrupted` while pumping queued ones, RLS blocks cross-tenant queries, and expired retention blocks messaging while keeping history readable.

### Tests for User Story 6 ⚠️

- [X] T044 [P] [US6] Write PostgreSQL durability, RLS tenant isolation, duplicate `submissionId` (50 trials + `409 SUBMISSION_ID_CONFLICT`), FIFO ordering & queue cap (`429 CONVERSATION_QUEUE_FULL`), queued/running cancellation, lease-expiry restart recovery (`interrupted` vs `queued`), and 30-day retention tests in `tests/agentConversationPersistence.test.ts`

### Implementation for User Story 6

- [X] T045 [US6] Implement user exchange cancellation (`cancelExchange`: `409 CANNOT_CANCEL_WORKFLOW_EXCHANGE` for `source === "workflow"`, idempotent `200` on terminal status, immediate `cancelled` for `queued`, `AbortController` abort + pending approval cancellation + next-queued pump for `running`/`waiting_for_approval`) in `apps/server/src/runtime/conversation/conversationCoordinator.ts`, `apps/server/src/runtime/conversation/conversationRunner.ts`, and `apps/server/src/api/runs/conversationApiService.ts`, and mount `POST /runs/:runId/conversations/:conversationId/exchanges/:exchangeId/cancel` in `apps/server/src/api/runs.ts`
- [X] T046 [US6] Implement startup crash recovery (`recoverInterruptedConversations`: claim conversations with expired leases, mark `running` user exchanges `interrupted` with `errorCode: "SERVER_RESTART"` without auto-replay, pump remaining `queued` exchanges) and periodic retention pruner (`pruneExpiredConversationSessions`: clear `latest_session_id` past `retention_expires_at` while retaining readable history) in `apps/server/src/runtime/conversation/conversationRecovery.ts` and invoke on boot/shutdown in `apps/server/src/index.ts`
- [X] T047 [US6] Add `cancelConversationExchange` to `apps/web/src/services/conversationService.ts` and wire cancel actions for queued/running user exchanges plus interrupted-turn indicators into `apps/web/src/components/runs/ConversationThread.tsx`

**Checkpoint**: All 6 user stories are complete, durable, and independently verified.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Final cross-story verification, typechecks, builds, documentation, and graph refresh.

- [X] T048 [P] Update architecture and Run-feature documentation in `docs/architecture.md` and `docs/development.md` describing Agent Conversations, retention configuration (`CONVERSATION_SESSION_RETENTION_DAYS`), and Run page usage
- [X] T049 Run full verification suite from `specs/024-run-session-continuation/quickstart.md`: `pnpm run build:types`, `pnpm test --runInBand` (including `tests/agentConversationPersistence.test.ts` with `MEMORY_TEST_DATABASE_URL`), `npx tsc --noEmit`, `pnpm --filter server build`, `pnpm --filter web build`, and `git diff --check`
- [X] T050 Validate acceptance-example legacy/real-provider behavior against `run-mxd2nf6o-nclhsw` (or equivalent legacy/real-provider workspace fixture per `quickstart.md` Scenarios 5 & 8) and run `graphify update .` to refresh the project knowledge graph

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — start immediately (`T001`–`T003`).
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T001`–`T002`) — **BLOCKS** all user stories (`T004`–`T013`).
- **Phase 3 (US1 — P1 🎯 MVP)**: Depends on Phase 2. Delivers post-run conversation capture, direct messaging, API `studio_history`, SSE streaming, and Run page UI.
- **Phase 4 (US5 — P1)**: Depends on Phase 2 + US1 runner/API (`T016`–`T019`) to layer full current-policy, workspace boundary, isolated approvals, and audit logging.
- **Phase 5 (US2 — P1)**: Depends on Phase 2 + US1 compiler hook (`T015`) to add mid-run workflow/user FIFO coordination and Run-cancel warning.
- **Phase 6 (US3 — P1)**: Depends on Phase 2 + US1 UI (`T023`) to add multi-agent metadata, final-output attribution, and `ConversationPicker`.
- **Phase 7 (US4 — P2)**: Depends on Phase 2 + US1/US3 (`T016`, `T022`, `T037`) to add legacy synthesis, `SESSION_UNAVAILABLE`, and explicit fresh-conversation flow.
- **Phase 8 (US6 — P2)**: Depends on Phase 2 + US1 (`T010`, `T012`, `T016`) to finalize cancellation, restart recovery, retention pruning, and PostgreSQL RLS/durability tests.
- **Phase 9 (Polish)**: Depends on all desired user stories being complete.

### Parallel Opportunities

- **Phase 1**: `T002` (SQL migration) and `T003` (mock CLI fixture) run in parallel with `T001` (shared types).
- **Phase 2**: `T005`, `T008`, `T009`, `T010` touch distinct files and run in parallel once `T001`/`T004` are ready.
- **Phase 3 (US1)**: `T017` + `T018` (server API/SSE) and `T020` + `T021` + `T022` (web services/components) run in parallel.
- **Cross-Story**: After Phase 3 (US1) completes, **US5 (Phase 4)**, **US2 (Phase 5)**, **US3 (Phase 6)**, and **US6 (Phase 8)** can proceed largely in parallel across backend/frontend/test tracks.

---

## Parallel Example: User Story 1

```text
# Backend API + SSE + Web clients & UI components in parallel (after T015–T016):
Task T017: Implement ConversationApiService in apps/server/src/api/runs/conversationApiService.ts
Task T018: Implement streamConversationEvents in apps/server/src/api/runs/conversationEventStream.ts
Task T020: Create conversationService.ts and conversationEventStream.ts in apps/web/src/services/
Task T021: Build ConversationThread in apps/web/src/components/runs/ConversationThread.tsx
Task T022: Build ConversationComposer in apps/web/src/components/runs/ConversationComposer.tsx
```

---

## Implementation Strategy

### MVP First (Phases 1–3: US1)

1. Complete Phase 1 (Setup) + Phase 2 (Foundational).
2. Complete Phase 3 (User Story 1) and validate `tests/agentConversations.test.ts` (post-run continuation + API `studio_history` + Run immutability).
3. **Checkpoint**: Core value delivered — users can talk directly to any completed agent call from the Run page.

### Incremental Delivery

1. **MVP**: Phases 1–3 (US1 — Post-run direct conversations).
2. **Security & Governance**: Phase 4 (US5 — Full current-policy, workspace boundaries, isolated approvals, audit trail).
3. **Mid-Run & Multi-Agent**: Phases 5–6 (US2 — Mid-run steering & shared queue; US3 — Multi-agent picker & attribution).
4. **Resilience & Legacy**: Phases 7–8 (US4 — Legacy/expired explanations & explicit fresh fallback; US6 — Cancellation, crash recovery, retention, PG RLS tests).
5. **Release Readiness**: Phase 9 (Docs, full suite, builds, acceptance-example verification, `graphify update .`).

---

## Notes

- `[P]` tasks modify separate files with no unmet dependencies.
- Keep `studio_runs` and `studio_run_events` strictly untouched by user exchanges and conversation approvals across all phases (`FR-011` / `SC-011`).
- Never hardcode organization-specific paths or repositories (`PGA`, `pishgaman-docs`); use generic workspace configuration (`FR-040`).
- Stop at each phase checkpoint to run the phase's independent test suite before proceeding.

---

## Phase 10: Convergence

- [X] T051 Allow read-authorized callers through `authorizeRun` for `/runs/:runId/conversations/*` write routes in `apps/server/src/api/runs.ts` so `ConversationPolicyService.assertCanWrite` enforces initiator/admin-owner rules with 403 + audit while preserving 404 non-disclosure for unreadable Runs per FR-024 (contradicts)
- [X] T052 Fix `getAgent` wiring in `apps/server/src/index.ts` and `apps/server/src/api/runs/conversationApiService.ts` to resolve the authoritative current agent inside the Run's `tenantId` using a service-scoped principal instead of `tenantId: ""` per FR-026 (contradicts)
- [X] T053 Skip `runs.update` metadata mutation in `apps/server/src/budgets/budgetedAgentRuntime.ts` when `input.directConversation === true`, attribute budget lookups to the sending user (`credentialPrincipal.principalId`), and map budget/timeout/execution-policy/workspace-boundary errors in `apps/server/src/runtime/conversation/conversationRunner.ts` to typed `ExchangeErrorCode`, `policyDenials`, and `conversation.policy_denied` audit entries per FR-011 (contradicts)
- [X] T054 Verify `:conversationId` belongs to `:runId` and caller tenant before opening the SSE stream in `apps/server/src/api/runs.ts`, and verify `exchange.runId` and `exchange.conversationId` before aborting or cancelling in `apps/server/src/api/runs/conversationApiService.ts` per FR-030 (contradicts)
- [X] T055 Re-verify active organization, active membership, initiator/admin-owner rule, and `runs.execute` for `exchange.senderUserId` at exchange start in `apps/server/src/runtime/conversation/conversationRunner.ts` (failing with `ACCESS_REVOKED` + `conversation.access_denied`), and derive/enforce `runs.execute` from `membership.role` in `apps/server/src/runtime/conversation/conversationPolicy.ts` so demoted `viewer` initiators are denied per FR-025 (missing)
- [X] T056 Implement end-to-end `ConversationApproval` pause (`waiting_for_approval`), resume/rejection continuation, `assertApprovalDecisionAuthorized` enforcement, viewer `canDecide`/`viewerAllowedDecisions` hints, `exchange.approval_requested`/`exchange.approval_resolved` SSE events, and pending-approval cancellation on exchange cancel across `apps/server/src/runtime/conversation/conversationRunner.ts`, `conversationCoordinator.ts`, and `apps/server/src/api/runs/conversationApiService.ts` per FR-028 (missing)
- [X] T057 Align `exchange.thinking` (`thoughts`) and `exchange.tool_*` SSE event payload shapes between `apps/server/src/runtime/conversation/conversationRunner.ts` and `apps/web/src/lib/conversationEventMerge.ts`, and add `Idempotency-Key` to `Access-Control-Allow-Headers` in `apps/server/src/index.ts` per FR-014 (contradicts)
- [X] T058 Set `canStartFresh: false` when the agent is deleted (including synthesized legacy descriptors) and enforce `canWrite` in legacy `getConversation`; deliver the Run context seed on the first CLI turn of fresh conversations; validate `initialMessage` + `submissionId`/`Idempotency-Key` on `POST .../fresh`; and move the optional first-message textarea inside `ConfirmDialog` in `apps/web/src/components/runs/ConversationComposer.tsx` per FR-022 (contradicts)
- [X] T059 Mark `provider_session` workflow conversations as `availabilityState: "no_session_created"` in `apps/server/src/runtime/conversation/workflowConversationCapture.ts` when exchange #1 fails or ends without a captured `latestSessionId`, and refuse execution in `ConversationRunner` if a `provider_session` workflow conversation lacks `latestSessionId` per FR-008 (missing)
- [X] T060 Enforce strict sequence-order FIFO dispatch across queued `workflow` and `user` exchanges in `apps/server/src/runtime/conversation/conversationCoordinator.ts` and `conversationRunner.ts`, re-read `conversation` after `acquireWorkflowTurn` acquires the lease in `workflowConversationCapture.ts`, remove the duplicate `exchangeCount` increment, and clean up aborted workflow waiters per FR-018 (contradicts)
- [X] T061 Extract `reportedPaths` and structured `output` from agent replies/tool results in `apps/server/src/runtime/conversation/conversationRunner.ts` and persist them on completed user exchanges per FR-013 (missing)
- [X] T062 Leave `selectedId` unselected (`null`) in `apps/web/src/components/runs/AgentConversationsSection.tsx` when `defaultConversationId` is `null`, and prefer continuing an existing `fresh_with_run_context` conversation when one already exists for an unavailable source conversation per FR-007 (contradicts)
- [X] T063 Pass `recoveryPool` into `PostgresConversationStore` and flush/close `conversationStore` on shutdown in `apps/server/src/index.ts`, await the conditional PostgreSQL lease `UPDATE` in `PostgresConversationStore.claimLease`, emit `exchange.interrupted` and cancel pending approvals when recovering `waiting_for_approval` exchanges in `conversationRecovery.ts`, and wire `CONVERSATION_SESSION_RETENTION_DAYS` plus configurable message/queue bounds into conversation runtime services per FR-035 (partial)
- [X] T064 Propagate human-readable node labels (`nodeName`) and workflow loop iteration counts (`turnNumber`) in `apps/server/src/compiler/workflowCompiler.ts`, display `lastActivityAt` in `apps/web/src/components/runs/ConversationPicker.tsx`, show conversation metadata on single-agent Runs, and refresh the conversation list during active Runs in `AgentConversationsSection.tsx` per FR-006 (partial)
- [X] T065 Expand `tests/agentConversations.test.ts`, `tests/agentConversationMidRun.test.ts`, and `tests/agentConversationPolicy.test.ts` to execute real end-to-end tests with `tests/fixtures/mockResumableCli.cjs` and `createRunsRouter` covering CLI session resume & file writes, mid-run steering & reused-session FIFO, Run-cancel isolation, HTTP RBAC/non-disclosure, `SandboxExecutionBarrier` out-of-workspace blocking, and conversation approval pause/resume per SC-002 (partial)

---

## Phase 11: Convergence

- [X] T066 Create and register a fresh `AbortController` in `this.aborts` before calling `waitForApprovalDecision` in `apps/server/src/runtime/conversation/conversationRunner.ts` (avoiding instant self-abort after pausing the tool stream, and avoiding duplicate cancellation when already cancelled), and add end-to-end approval pause→approve→resume and pause→reject tests in `tests/agentConversationPolicy.test.ts` per FR-028 (contradicts)
- [X] T067 Wrap `ConversationRunner.executeUserExchange` execution inside `studioScope` (`OrganizationScopeRunner`) for `exchange.tenantId` so background PostgreSQL RLS queries (`getOrganizationProfile`, `getMembership`, `getAgent`, `listTools`, `getTask`, `appendOrganizationAudit`) have `app.tenant_id` set, and pass `principalKind: "service"` in `getAgent` and `getTools` wiring in `apps/server/src/index.ts` so org-shared agents/tools owned by another member resolve properly per FR-026 (contradicts)
- [X] T068 Update `workflowNodeDisplayName` in `apps/server/src/compiler/workflowCompiler.ts` to use the node's configured step label (`(node.config as { label?: string })?.label?.trim()`) falling back to `node.id` rather than `agent.name` so agent name and step name are distinct in `ConversationPicker` and `ConversationThread` per FR-006 (partial)
- [X] T069 Add integration tests in `tests/agentConversations.test.ts`, `tests/agentConversationMidRun.test.ts`, and `tests/agentConversationPolicy.test.ts` covering reused-session workflow-vs-user FIFO waiting and updated-session handoff, HTTP `createRunsRouter` admin/owner `POST` + cross-run SSE/cancel `404` + execution-start `ACCESS_REVOKED`, and `CliAgentExecutor` + `ConversationRunner` resuming `tests/fixtures/mockResumableCli.cjs` end-to-end per SC-002 (partial)

---

## Phase 12: Convergence

- [X] T070 Inject `scopeRunner?: OrganizationScopeRunner` (defaulting to `asyncLocalOrganizationScopeRunner`, wired to `studioScope` in `apps/server/src/index.ts`) into `ConversationRunner`, `ConversationPolicyService`, and `BudgetedAgentRuntime` and wrap each short `studioStore` DB call during background user exchanges (`evaluateWriteAccessForUser`, `getAgent`, `getTools`, `audit*`, `getTask`) in `scopeRunner({ organizationId: tenantId, principalKind: "service", source })` so PostgreSQL RLS (`SET LOCAL app.tenant_id` / `scopedDbClient`) succeeds without holding a transaction open across LLM/CLI or approval waits, and add a PostgreSQL test verifying background `ConversationRunner` execution under forced RLS per FR-026 (contradicts)
