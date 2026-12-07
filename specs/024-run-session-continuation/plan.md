# Implementation Plan: Agent Conversations — Talk Directly to Any Agent Call of a Run

**Branch**: `024-run-session-continuation` | **Date**: 2026-12-07 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/024-run-session-continuation/spec.md`

---

## Summary

Every agent call inside a workflow Run creates (or appends to, when `sessionMode` is `"node"` or `"shared"`) a durable **Agent Conversation** whose first exchange is the workflow's prompt and the agent's reply. From the Run detail page, authorized users (the Run's initiator plus organization admins/owners who currently hold `runs.execute`) can talk directly to any agent's conversation—both **after** the Run ends and **while** the workflow is still running—bypassing workflow schema/contract validation while strictly enforcing current access, workspace, tool, credential, budget, and human-approval policies.

Technical approach (from [research.md](./research.md)):

1. **First-class isolated storage (`029_agent_conversations.sql`)**: Store `studio_agent_conversations`, `studio_agent_conversation_exchanges`, `studio_agent_conversation_events`, and `studio_agent_conversation_approvals` with tenant RLS and execution leases. Never mutate `studio_runs`, `studio_run_events`, or LangGraph checkpoints on user exchanges.
2. **Reuse existing runtime & session continuation**: Extend `AgentExecutionInput` with `captureSession` and `directConversation`. Keep resume-capable CLI sessions (`codex`, `claude-code`, `agy`, `cursor`) resumable via existing `sessionCommandArgs()` and session parsers without altering stateless in-Run semantics. Continue API-backed agents via `shortTermHistories` labeled `"Studio-managed history"`.
3. **Unified per-conversation FIFO coordinator & idempotency**: Serialize workflow calls and user exchanges per conversation via lease-backed FIFO queuing, client `submissionId` idempotency (partial unique index + content hash), queue bounds (default 5), cancellation, and restart recovery (`running` → `interrupted`, `queued` → resumed).
4. **Current-policy enforcement & explicit fallback**: Enforce RBAC + initiator/admin-owner rules at submit and start, re-resolve authoritative current agent/tools/workspace roots/broker credentials, isolate exchange approvals from `studio_runs`, classify missing/expired provider sessions (`SESSION_UNAVAILABLE`), and gate `"Start new conversation with Run context"` behind explicit confirmation.
5. **Run page UI & SSE streaming**: Add an Agent Conversations panel on the Run detail page backed by `GET /runs/:runId/conversations/:conversationId/events` (SSE), reusing `ReadableContent`, thinking transcripts (`023`), and `ApprovalPanel`.

---

## Technical Context

**Language/Version**: TypeScript 5.7, Node.js 20+ (server & shared runtime), React 19 / Next.js 16 (Studio web app)

**Primary Dependencies**: Hono (`@hono/node-server`, `hono/streaming`), PostgreSQL (`pg`), LangGraph (`@langchain/langgraph`), Zod, `@multi-agent/types`, existing `AgentRuntime` / `CliAgentExecutor` / `ApiAgentExecutor`, `SandboxExecutionBarrier`, `RunOrganizationAccess`, Credential Broker resolvers (`src/security/*`), React Query + Zustand + Tailwind CSS (`apps/web`)

**Storage**: PostgreSQL (new migration `infrastructure/studio/migrations/029_agent_conversations.sql` with 4 RLS-enforced tables + indexes) paired with an `InMemoryConversationStore` for unit/dev mode, matching the existing `RunStoreContract` (`InMemoryRunStore` / `PostgresRunStore`) architecture

**Testing**: Jest (`pnpm test --runInBand`) with deterministic mock resumable CLI fixture (`tests/fixtures/mockResumableCli.cjs`) and PostgreSQL persistence suite (`MEMORY_TEST_DATABASE_URL`, matching `tests/brokerPersistence.test.ts`); `npx tsc --noEmit`, `pnpm --filter server build`, `pnpm --filter web build`

**Target Platform**: Node.js execution server (`apps/server`) + Agent Studio web UI (`apps/web`) in modern browsers

**Project Type**: Monorepo web application (`packages/types`, `src/agents/runtime`, `apps/server`, `apps/web`, `infrastructure/studio/migrations`, `tests`)

**Performance Goals**:
- Conversation list (`GET /runs/:runId/conversations`) responds in < 100 ms for Runs with up to 100 agent calls.
- User message enqueue (`POST .../messages`) acknowledges (`202 Accepted` or `200 OK` replay) in < 150 ms without waiting for provider completion.
- Live SSE events (`exchange.thinking`, `exchange.tool_*`, `exchange.completed`) stream to the Run page immediately upon emission.

**Constraints**:
- Zero mutation of `studio_runs`, `studio_run_events`, or Run replay outputs by user exchanges (FR-011 / SC-011).
- Strict tenant isolation via `tenant_id` NOT NULL + forced PostgreSQL RLS + 404 non-disclosure on unauthorized Run access (FR-030).
- Fail-closed credential resolution via broker/gateway using the *continuing* user's principal; never read secrets from Run state (FR-027).
- Zero automatic fallback to a fresh session on `SESSION_UNAVAILABLE` (FR-021 / SC-012).
- Bounds: user message ≤ 20,000 chars, pending queue ≤ 5 per conversation, context seed ≤ 16 KiB, retention default 30 days, redaction via `redact()` / `sanitizeForTelemetry()`.

**Scale/Scope**: 4 new DB tables, 1 shared contract module in `@multi-agent/types`, runtime capture & resume hooks in `src/agents/runtime`, conversation store/coordinator/runner/policy/API modules in `apps/server`, Run page conversation UI in `apps/web`, and 4 test suites + deterministic CLI fixture.

---

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design.*

`.specify/memory/constitution.md` is still a template stub. Gates follow the monorepo security, tenancy, and runtime governance norms established across features 007–023:

| Gate | Pre-Design | Post-Phase 1 | Notes |
| :--- | :---: | :---: | :--- |
| **Tenant Isolation & RLS** | PASS | PASS | All 4 new tables require `tenant_id NOT NULL` and forced RLS (`studio_current_tenant_id()`). Unauthorized Run/conversation access returns `404` without existence disclosure. |
| **Control-Plane Authority & Immutability** | PASS | PASS | Original `Run` record, status, result, output, and `studio_run_events` are never modified by user exchanges or conversation approvals. Workflow data routing is never altered by user chat. |
| **Least-Privilege & Current Policy** | PASS | PASS | Write access restricted to Run initiator + org admin/owner with active membership and `runs.execute`, checked at submit and execution start. Authoritative current agent/tools/workspace boundaries/broker credentials enforced on every turn. |
| **Human Governance** | PASS | PASS | Approval-gated actions pause the exchange (`waiting_for_approval`) and resolve via authorized reviewers in `studio_agent_conversation_approvals`, surfaced in Run page `ApprovalPanel`. Fresh sessions require explicit `confirmed: true`. |
| **Reuse Over Duplication** | PASS | PASS | Reuses `AgentRuntime`, `CliAgentExecutor.sessionCommandArgs()`, provider session parsers, `ApiAgentExecutor` short-term history, `SandboxExecutionBarrier`, `RunOrganizationAccess`, `redact()`, and SSE `streamSSE` pattern. |
| **Durability, Ordering & Idempotency** | PASS | PASS | Lease-backed FIFO serialization per conversation, partial unique `(conversation_id, submission_id)` with `content_hash` conflict detection, crash recovery (`running` → `interrupted`, `queued` → resumed). |
| **Backward Compatibility & Generic Scope** | PASS | PASS | Stateless in-Run workflow semantics unchanged. Legacy Runs synthesize `no_conversation_recorded` descriptors. Zero PGA / `pishgaman-docs` hardcoding. |

No constitutional violations.

---

## Project Structure

### Documentation (this feature)

```text
specs/024-run-session-continuation/
├── spec.md                              # Clarified feature specification
├── planning-notes.md                    # Initial code-grounded findings
├── research.md                          # Phase 0 architectural decisions (D1–D9)
├── data-model.md                        # Phase 1 entities, DDL schema, state machines, bounds
├── quickstart.md                        # Phase 1 runnable validation & acceptance guide
├── contracts/
│   ├── agent-conversations.contract.ts  # Shared TypeScript types, bounds, availability copy
│   └── http-api.md                      # HTTP endpoints, status codes, SSE framing
├── checklists/
│   └── requirements.md                  # Spec quality checklist (all passing)
├── plan.md                              # This file
└── tasks.md                             # Phase 2 (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
infrastructure/studio/migrations/
└── 029_agent_conversations.sql                      # 4 RLS-enforced tables + indexes

packages/types/src/
├── agentConversations.ts                            # Public types & defaults (from contracts/)
└── index.ts                                         # Re-export agentConversations types

src/agents/runtime/
├── types.ts                                         # Add captureSession, directConversation to AgentExecutionInput
├── sessionResumeErrors.ts                           # Provider session-not-found & session-busy classifiers
├── cliAgentExecutor.ts                              # Support captureSession on stateless calls & directConversation prompt mode
├── agentRuntime.ts                                  # Expose captured prompt/reply/session hooks for conversation recording
└── index.ts                                         # Export sessionResumeErrors helpers

apps/server/src/
├── compiler/
│   └── workflowCompiler.ts                          # Hook workflow agent calls into ConversationCoordinator (capture + shared-session turn lock)
├── runtime/
│   ├── conversation/
│   │   ├── contracts.ts                             # ConversationStoreContract & lease interfaces
│   │   ├── inMemoryConversationStore.ts             # In-memory store (unit/dev)
│   │   ├── postgresConversationStore.ts             # Write-through Postgres store with RLS & leases
│   │   ├── conversationPolicy.ts                    # FR-024/025/026/029 authz, current agent/tools/workspace checks, audit
│   │   ├── conversationAttribution.ts               # Final-output conversation detection + legacy run descriptor synthesis
│   │   ├── conversationCoordinator.ts               # Per-conversation FIFO queue, idempotency, mid-run workflow lock
│   │   ├── conversationRunner.ts                    # Direct AgentRuntime execution, approvals, SSE events, cancellation, fresh seed
│   │   ├── conversationRecovery.ts                  # Startup recovery (running→interrupted, queued→pump) + retention pruning
│   │   └── index.ts
│   └── runExecutor.ts                               # Wire ConversationCoordinator into compileWorkflow & startup recovery
├── api/
│   ├── runs.ts                                      # Mount /runs/:runId/conversations/* routes
│   └── runs/
│       ├── conversationApiService.ts                # Request validation, authz, idempotency, fresh fallback
│       └── conversationEventStream.ts               # SSE stream for /runs/:runId/conversations/:conversationId/events
└── index.ts                                         # Instantiate Postgres/InMemory ConversationStore + run recovery on boot

apps/web/src/
├── services/
│   ├── conversationService.ts                       # REST client for /runs/:runId/conversations/*
│   └── conversationEventStream.ts                   # SSE client with Last-Event-ID resume
├── components/runs/
│   ├── AgentConversationsSection.tsx                # Main Run page section (picker + thread + composer + mid-run banner)
│   ├── ConversationPicker.tsx                       # Multi-agent list with turn/branch/item/provider/availability badges
│   ├── ConversationThread.tsx                       # Ordered workflow + user exchanges, thinking, tools, denials, approvals
│   ├── ConversationComposer.tsx                     # Message input with stable submissionId, cancel, fresh-session confirmation modal
│   └── RunCancelConfirmDialog.tsx                   # Shows activeUserExchangesCount warning on Run cancel (FR-019)
└── app/(authenticated)/o/[orgSlug]/runs/[runId]/
    └── page.tsx                                     # Integrate AgentConversationsSection + cancel dialog warning

tests/
├── fixtures/
│   └── mockResumableCli.cjs                         # Deterministic resumable CLI provider fixture
├── agentConversations.test.ts                       # Post-run continuation, multi-agent, API studio_history, fresh fallback, idempotency
├── agentConversationMidRun.test.ts                  # Mid-run steering, queuing, reused-session ordering, Run cancel isolation
├── agentConversationPolicy.test.ts                  # RBAC/initiator/admin-owner, revoked tool/cred, workspace boundary, approvals, audit
└── agentConversationPersistence.test.ts             # PostgreSQL durability, RLS tenant isolation, lease contention, restart recovery
```

**Structure Decision**: Place runtime session capture/error classification in `src/agents/runtime/`, conversation orchestration/persistence/API under `apps/server/src/runtime/conversation/` and `apps/server/src/api/runs/`, shared contracts in `packages/types/`, schema in `infrastructure/studio/migrations/029_agent_conversations.sql`, and UI components under `apps/web/src/components/runs/`. This mirrors the exact layering of `runStore` / `runExecutor` / `runs.ts` / `runs/[runId]/page.tsx` without creating any new package or standalone service.

---

## Complexity Tracking

*No constitutional violations.* All new abstractions map directly to spec requirements:

- **4 dedicated conversation tables** (instead of reusing `studio_runs` / `studio_run_events`): Required by FR-011 / SC-011 (original Run and event history must remain untouched) and FR-028 (approvals on user exchanges must not move `studio_runs.status` to `waiting_for_human`).
- **Lease-backed `ConversationCoordinator`** (instead of in-memory mutex): Required by FR-032 (strict per-conversation FIFO ordering across instances and between workflow calls and user messages) and FR-036 (restart recovery without auto-replaying interrupted turns).

---

## Phase Outputs

| Phase | Artifact | Status |
| :--- | :--- | :--- |
| Pre-Plan | [spec.md](./spec.md) & [checklists/requirements.md](./checklists/requirements.md) | Complete (all clarifications resolved) |
| Phase 0 | [research.md](./research.md) | Complete |
| Phase 1 | [data-model.md](./data-model.md) | Complete |
| Phase 1 | [contracts/agent-conversations.contract.ts](./contracts/agent-conversations.contract.ts) & [contracts/http-api.md](./contracts/http-api.md) | Complete |
| Phase 1 | [quickstart.md](./quickstart.md) | Complete |
| Phase 1 | [plan.md](./plan.md) | Complete |
| Phase 2 | `tasks.md` | Pending (`/speckit-tasks`) |
