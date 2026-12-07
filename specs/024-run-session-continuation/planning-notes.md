# Planning Notes: Run Session Continuation (input for `/speckit-plan`)

**Feature**: [spec.md](./spec.md) · **Created**: 2026-12-07

This file holds the code-grounded findings and the architecture decisions that `/speckit-plan` must settle. The spec stays technology-agnostic; implementation detail belongs here.

## 1. What already exists (reuse, don't rebuild)

| Capability | Location | Notes |
|---|---|---|
| `AgentSessionMode = "stateless" \| "node" \| "shared"` | `packages/types/src/index.ts` L117-123 | Default is `stateless` (`NodeForms.tsx` L146). Most existing agent steps keep **no** session. |
| `AgentSessionState { sessionId, sessionKey, provider, agentId, nodeId, turnCount, createdAt, updatedAt }` | `packages/types/src/index.ts` L139-149 | Run-scoped; the shape needed to resume. |
| `AgentResumePromptMode = "delta" \| "full"` | same file L125-130 | Reuse to decide whether continuation prompts are sent as delta. |
| `resumeSession` / `onSessionUpdate` on `AgentExecutionInput` | `src/agents/runtime/types.ts` L107-115 | The resume entry point this feature must reuse. |
| CLI resume per provider: `sessionCommandArgs()` | `src/agents/runtime/cliAgentExecutor.ts` L1080-1133 | `codex` → `exec resume <id> -`; `claude-code` → `--resume <id>` (start uses `--session-id <uuid>`); `agy` → `--conversation <id>`; `cursor` → `--resume <id>`. Any other provider falls back to `commandArgs` = **no resume**. Provider mismatch already makes it ignore `resumeSession` (L168-172). |
| Session id detection from provider output | `cliAgentExecutor.ts` L351-400 (`parseAgyStreamOutputWithSession`, `parseCodexOutput`, `parseClaudeOutput`, `parseCursorOutput`) | Gives the *real* provider session id; claude falls back to the provisional `--session-id`. |
| API backends | `src/agents/runtime/agentRuntime.ts` L303-321 | Synthetic id `${provider}-session-${runId}-${key}`; continuity comes from replaying short-term history (`shortTermHistories`), **not** a provider-side session. Relevant to the open question on FR-033. |
| Graph state `agentSessions: Record<sessionKey, AgentSessionState>` | `apps/server/src/compiler/workflowCompiler.ts` L124, L1130-1139, L1420-1440 | Lives in the LangGraph checkpoint (thread = runId). Also emitted as a `state.updated` event with `payload.agentSession { sessionKey, sessionId, turnCount, resumed, agentId, provider }`, so it is recoverable from the durable Run event log as well as the checkpoint. |
| Fan-out item sessions | `workflowCompiler.ts` L985-1040 | Per-item session keys; the picker needs item labels. |
| Work-package transitions **clear** sessions | `workflowCompiler.ts` L1474-1490 (`agentSessions: new Overwrite({})`) | Earlier packages' sessions are gone from the final checkpoint; the `state.updated` events are the only record. |
| Subgraph session merge | `apps/server/src/compiler/subgraphRunner.ts` L22, L215-229 | Needs subgraph path in the execution descriptor. |
| In-Run continuation after clarification | `workflowCompiler.ts` L1140-1200, `apps/server/src/api/clarification.ts`, `runtime/approvalManager.ts` L49 | Precedent: resume a session with a human answer and avoid replaying side effects (`reinvokeOnClarification`). |
| Retry from checkpoint | `apps/server/src/runtime/checkpointResume.ts` (`cloneCheckpointForRetry`, `remapShortTermHistoriesRunId`) | Precedent for reading a finished run's checkpoint. |
| Run access / org activity | `apps/server/src/runtime/runOrganizationAccess.ts` (`assertRunActive`), `runAccessCheckpoint.ts` (`assertRunAccessTenant`) | Reuse for per-submission and per-start checks. |
| Permissions | `apps/server/src/auth/organizationPermissions.ts`, `organizationRoutePermissions.ts` | `runs.execute` (owner/admin/member), `runs.read_all` (owner/admin), viewers read-only. `/runs/*` POST already maps to `runs.execute`. |
| Credentials | `src/security/credentialGateway.ts`, `workerCredentials.ts`, `providerCredentials.ts`, broker (`src/broker/`) | Turn-scoped leases need a principal + `runId`; decide which runId (see D-4). |
| Run page | `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`, `components/runs/*`, `services/runEventStream.ts`, `store/useRunStore.ts` | Host the picker and conversation panel here; reuse `ExecutionTimeline`, `RunThinkingSection`, `ApprovalPanel`, `ReadableContent`. |

### Important constraints found

1. **Stateless steps leave nothing to resume.** In `stateless` mode the CLI runs without session args and nothing goes into `agentSessions`. For codex in container mode, `--ephemeral` is added (`cliAgentExecutor.ts` L935), so the provider does not persist the session. This is why the acceptance-example Run probably has no continuable session, and why FR-031 is a scope question.
2. **Session storage location.** CLI sessions live in the provider's local state (the worker's home/config). In `container` worker mode that state may disappear with the container. Continuation needs the same (or equivalent persistent) provider state plus the same credentials identity. Any session not found must map to the `session no longer held by provider` outcome, not a generic failure.
3. **Claude may return a new session id on resume.** Persist the latest id after each turn (FR-010), and keep the chain.
4. **Concurrency.** Nothing today serializes access to a session across processes; in-Run serialization comes from graph execution. Continuation needs its own per-session queue/lock that works across instances.

## 2. Architecture decisions for `/speckit-plan`

Each decision lists the options and a recommended default. The plan must confirm or override each one.

### D-1: How a continuation turn is modeled
- **A (recommended)**: New first-class entities `AgentContinuationSession` + `AgentContinuationTurn` (with their own store tables and events), linked to `runId`. The original `Run` row and event sequence are never touched.
- B: Each turn is a child `Run` (`parentRunId`, single-node synthetic workflow). Reuses run machinery (events, streaming, approvals, leases) but pollutes Run lists/filters and run counts unless filtered everywhere.
- C: Append turn events to the original Run's event log. Rejected: breaks FR-007 / SC-009.
- Evaluate a hybrid: own entities for history, while reusing the run event *stream format* and approval manager keyed by a turn id.

### D-2: Source of truth for continuable sessions
- Recommended: build the execution/session catalog from the durable Run event log (`agent.started` payload `sessionId/sessionResumed/sessionTurn`, `state.updated.agentSession`, node/loop/fan-out/branch events), cross-checked with the final checkpoint's `agentSessions`. Persist it into the continuation store the first time it is computed (or at run completion) so it survives checkpoint cleanup and work-package resets.
- Decide whether to backfill catalogs for legacy runs (read-only, best effort) or compute on demand.

### D-3: Capturing sessions for stateless steps (blocked on FR-031 answer)
- Option "capture always": for resume-capable CLI providers, run stateless steps with persistent session args (`--session-id`, no `--ephemeral`/`--no-session-persistence`), record the reference *without* feeding it back into later in-Run invocations (in-Run behavior unchanged, FR-032). Cost: provider-side session storage on workers; container mode needs persistent provider state.
- Option "opt-in": add a workflow/agent-level "keep session for follow-up" flag (default on or off); `node`/`shared` always qualify.
- Option "existing modes only": no runtime change; only `node`/`shared` steps are continuable.

### D-4: Execution path for a turn
- Reuse `AgentRuntime.execute` → `CliAgentExecutor` with `sessionMode: "node"` (or `"shared"` with the original key), `resumeSession` = latest session reference, and `resumePromptMode: "delta"`. Do not add a parallel executor.
- Decide whether a continuation is wrapped in the existing `continuationPrompt()` preamble or sends the user's text verbatim with a short framing.
- Credential principal: the *continuing* user (FR-019). Decide the `runId` used for broker leases (original runId with turn id in purpose vs. synthetic turn run id) and how the broker's run-membership policy authorizes it.
- Worker placement: the turn must run where the provider session state is reachable (same local worker, or a container with the persisted provider state volume). Define the "session not found" detection per provider (exit code / stderr patterns) → `session_unavailable`.

### D-5: Per-session ordering and idempotency
- Per-session FIFO queue persisted in Postgres; a single runner per session via advisory lock or a lease row (`executionOwnerId`/`executionLeaseExpiresAt` pattern already on `Run`).
- Idempotency: client-generated `submissionId` (UUID) per message; unique index on `(sessionId, submissionId)`; same id + different content hash → `409`. Pattern matches the broker's partial unique idempotency index.
- Restart handling: on boot, `running` turns whose lease expired → `interrupted` (never auto-replayed); `queued` turns resume.

### D-6: Policy enforcement at turn time
- Re-resolve the agent's *current* record, tool allowlist, `resolvedTools`, workspace roots/destination policy and approval policy at turn start; never reuse the Run's snapshot for authorization.
- Destination enforcement: reuse existing workspace sandbox/allowed roots (CLI worker policy, tool runtime). Decide how "allowed destinations" (such as another repository like `pishgaman-docs`) are configured per workspace if no config exists today. If none exists, record it as a gap rather than inventing org-specific config.
- Human approval: reuse `ApprovalManager` with a turn-scoped context (`kind: "continuation_turn"`), shown in the Run page `ApprovalPanel`.
- `assertRunActive` + membership checks at submit **and** at start (FR-017/018).

### D-7: API-backed agents (blocked on FR-033 answer)
- Option "Studio-managed session": seed from the run's `shortTermHistories` entry for that execution (from checkpoint or persisted catalog) and continue with `sessionMode: "node"`; label as "Studio-managed history".
- Option "not continuable": show `provider_cannot_resume`; only fresh-session fallback.

### D-8: Fresh session with Run context
- Same entities with `origin: "fresh_with_run_context"`; first prompt = bounded context pack (run input, selected execution output, run final output) + user text; record the pack hash in audit.
- One active fresh session per (run, execution) unless the user explicitly creates another.

### D-9: HTTP/API surface (to be designed in contracts)
- `GET /runs/:runId/continuations/sessions` (catalog + availability), `GET /runs/:runId/continuations/sessions/:sessionId/turns`, `POST .../turns` (with `submissionId`), `POST .../turns/:turnId/cancel`, `POST /runs/:runId/continuations/fresh-sessions`. Live updates via the existing run event stream or a turn-scoped SSE channel.
- All routes under `/runs/*` so `organizationRoutePermissions` already applies `runs.execute` / `resources.read`. Add a finer check for FR-024 once answered.

### D-10: Retention, masking, limits
- Retention job for session references and turns (default 30 days, workspace-configurable); expired → `retention_expired`.
- Reuse `sanitizeForTelemetry` / Run history masking for prompts, replies, audit.
- Bounds: prompt ≤ 20,000 chars, queue ≤ 5 per session, output via existing `boundJsonValue` / `maxOutputBytes`.

## 3. Acceptance test plan inputs

- **Legacy/no-session path**: `run-mxd2nf6o-nclhsw` in org `pga` (`http://localhost:3060/o/pga/runs/run-mxd2nf6o-nclhsw`). Expect `no_session_recorded` (stateless writer) unless the catalog finds a session. Verify fresh-session option requires confirmation.
- **Success path fixture**: a public deterministic fake CLI provider (resume-capable, prints a session id, persists per-session state to a temp dir, increments a side-effect counter, writes a tagged artifact) plus fixture workflows: single agent; multi-agent (2 parallel + 1 looped + fan-out of 2).
- **Scenario matrix** (per spec): real continuation, multi-agent selection, old/expired session, unauthorized user (viewer, non-member, other org), duplicate submission (same submissionId ×2, two tabs), destination outside allowed workspace, revoked tool/credential, approval-required action, restart mid-turn, cancel queued/running.
- Persistence tests must run against PostgreSQL (same harness as `tests/brokerPersistence.test.ts`, via `MEMORY_TEST_DATABASE_URL`).
