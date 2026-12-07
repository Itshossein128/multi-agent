# Quickstart Validation Guide: Agent Conversations (024)

**Feature**: [spec.md](./spec.md) · **Data Model**: [data-model.md](./data-model.md) · **API Contract**: [contracts/http-api.md](./contracts/http-api.md)

This guide lists the runnable validation scenarios that verify Agent Conversations end-to-end once implemented.

---

## Prerequisites

1. Node.js 20+ and `pnpm` installed (`pnpm install` already run).
2. PostgreSQL 16 running for durable persistence and RLS tests (same setup as `tests/brokerPersistence.test.ts`):
   ```powershell
   $env:MEMORY_TEST_DATABASE_URL="postgresql://studio_memory:studio_memory_local@127.0.0.1:55432/studio_memory"
   ```
3. Build shared types before running server/web or tests:
   ```powershell
   pnpm run build:types
   ```
4. Apply Studio migrations (includes `029_agent_conversations.sql`):
   ```powershell
   pnpm run db:migrate
   ```

---

## Automated Verification Commands

```powershell
# 1. Conversation contract, runtime capture, ordering, idempotency, mid-run & policy tests
pnpm test --runInBand tests/agentConversations.test.ts tests/agentConversationPolicy.test.ts tests/agentConversationMidRun.test.ts

# 2. Durable PostgreSQL + RLS + restart recovery tests
pnpm test --runInBand tests/agentConversationPersistence.test.ts

# 3. Full suite + typechecks + builds
pnpm test --runInBand
npx tsc --noEmit
pnpm --filter server build
pnpm --filter web build
```

---

## End-to-End Validation Scenarios

### Scenario 1 — Post-Run Output Redirection on Two-Agent Fixture (`SC-001`, `SC-002`, `SC-003`, `SC-011`)
1. Run the reproducible two-agent fixture workflow (`agent1 -> agent2`) using the deterministic resumable CLI stand-in (`tests/fixtures/mockResumableCli.cjs`), where `agent2` generates a unique tag and outputs a summary without writing to the target folder.
2. Open `GET /runs/:runId/conversations` (or open the Run page in Studio at `http://localhost:3060/o/<orgSlug>/runs/<runId>`).
   - **Expected**: Two conversations exist (`agent1`, `agent2`). `defaultConversationId` points to `agent2`. Opening `agent2` shows exchange #1 = workflow prompt + `agent2`'s reply.
3. Submit a direct user message to `agent2` (`POST .../messages` with `submissionId`): `"Repeat your tag and write it to <allowedWorkspacePath>/result.md"`.
   - **Expected**:
     - Runs in the same provider session without applying workflow step schema validation (`FR-010`).
     - Reply contains the original tag; `<allowedWorkspacePath>/result.md` is created and reported in `exchange.output.reportedPaths`.
     - Original `Run` (`GET /runs/:runId` and `GET /runs/:runId/history`) is identical to its pre-conversation state.
4. Repeat on `agent1`'s conversation to verify independent control over earlier steps.

### Scenario 2 — Mid-Run Steering & Queuing (`SC-004`, `SC-008`)
1. Start the two-agent fixture with `agent2` configured to sleep 2 seconds.
2. As soon as `agent1` completes and `agent2` is running:
   - Send a message to `agent1`'s conversation → **Expected**: runs immediately and completes while the Run is still `running`.
   - Send a message to `agent2`'s conversation → **Expected**: accepted with `status: "queued"` (`availability: "call_in_progress"`), starts only after `agent2`'s workflow call finishes, and completes with `agent2`'s context.
3. Verify the Run's final output matches a control Run with no user messages.
4. Repeat with a looping `sessionMode: "node"` step: send a user message mid-loop and verify the next workflow iteration waits for the user exchange and sees the correction.

### Scenario 3 — Multi-Agent Identification & Isolation (`SC-005`)
1. Run the multi-agent fixture (2 parallel branches using the same agent + 1 `node`-mode loop of 2 iterations + 1 `stateless` loop of 2 iterations + 1 fan-out of 2 items).
2. Inspect `GET /runs/:runId/conversations`.
   - **Expected**: Every conversation has distinct labels (`agentName`, `nodeName`, `turnNumber`, `branchKey`, `fanoutItemLabel`). The reused loop appears once with 2 workflow exchanges; the stateless loop appears twice. `defaultConversationId` is `null` if output is a join.
3. Message each conversation and verify each reply echoes only its own session's unique tag.

### Scenario 4 — API-Backed Agent (`Studio-Managed History`) (`SC-002`)
1. Run the API-backed agent fixture (`backend.type === "api"`).
2. Open its conversation → **Expected**: `continuationKind: "studio_history"`, labeled `"Studio-managed history"`.
3. Send two consecutive messages referencing the first exchange → **Expected**: replies retain full conversation history across exchanges.

### Scenario 5 — Legacy / Expired Session & Explicit Fresh Fallback (`SC-006`, `SC-012`, `SC-013`)
1. **Legacy Run (acceptance example)**: Open `http://localhost:3060/o/pga/runs/run-mxd2nf6o-nclhsw` (or the legacy fixture Run with no rows in `studio_agent_conversations`).
   - **Expected**: Agent call(s) appear with `availability: "no_conversation_recorded"` and `"No conversation was recorded for this agent call."`. Message composer is disabled; `"Start new conversation with Run context"` is shown as a separate action.
   - Calling `POST .../conversations/fresh` without `confirmed: true` returns `400 CONFIRMATION_REQUIRED`.
   - Confirming creates a new conversation labeled `fresh_with_run_context` seeded with Run input + call output + Run output.
2. **Expired/missing provider session**: Delete the mock CLI's temp session file for an active conversation and send a message.
   - **Expected**: Exchange fails with `errorCode: "SESSION_UNAVAILABLE"`, conversation transitions to `availability: "session_unavailable"`, no fresh session is auto-created.

### Scenario 6 — Authorization, Workspace Boundary & Approvals (`SC-010`)
1. **Access checks**:
   - User from another org or without Run read access → `404 Not found`.
   - Non-initiator `member` who can read the Run → `GET` succeeds with `availability: "not_permitted"`, `POST .../messages` returns `403`.
   - Initiator demoted to `viewer` (no `runs.execute`) → `403`.
   - Organization `admin` or `owner` with `runs.execute` → `202 Accepted`.
2. **Current-policy checks**:
   - Revoke a tool on the authoritative `AgentRecord` after the Run finishes → tool is absent/denied in the exchange and recorded in `policyDenials`.
   - Prompt the agent to write outside the workspace's allowed root (e.g., `/etc/passwd` or a sibling directory outside `SANDBOX_CANONICAL_ROOT`) → blocked before taking effect, recorded in `policyDenials` (`WORKSPACE_BOUNDARY_VIOLATION`), zero bytes written outside the boundary.
   - Trigger an approval-gated tool → exchange enters `waiting_for_approval`, approval appears on the Run page without changing `studio_runs.status`, and proceeds only after an authorized approver approves via `POST .../approvals/:approvalId/resolve`.

### Scenario 7 — Idempotency, Ordering, Cancellation & Restart Durability (`SC-007`, `SC-008`, `SC-009`)
1. **Duplicate submission**: Send the same `submissionId` + `message` twice concurrently → first returns `202`, second returns `200` (`idempotentReplay: true`); mock CLI side-effect counter increments **once**. Reusing `submissionId` with a different `message` returns `409 SUBMISSION_ID_CONFLICT`.
2. **Queue ordering & cap**: Submit 5 messages rapidly → run strictly one at a time in sequence 1..5. Submit a 6th while 5 are queued → `429 CONVERSATION_QUEUE_FULL`.
3. **Cancel**: Cancel a queued message (`200`, skipped) and a running message (`202`, child process terminated, next queued message runs). Cancel the parent Run while a user exchange is running → Run cancels, user exchange finishes unaffected.
4. **Restart**: Kill/recreate the server instance mid-exchange against PostgreSQL → `recoverInterruptedConversations()` marks the in-flight exchange `interrupted` (not re-run), runs remaining `queued` exchanges in order, preserves 100% of history, and allows new messages to continue the provider session.

### Scenario 8 — Real-Provider Manual Acceptance Check (`SC-013`)
1. Start Studio (`pnpm run dev:all`) with an authorized workspace containing a target documentation repo (e.g. `pishgaman-docs` within configured allowed workspace roots).
2. Run a writer workflow that generates a user guide and technical document.
3. Open the Run page, confirm the writer's conversation is preselected, and send: *"همان راهنمای کاربر و مستند فنی را در صفحات موجود و مرتبط قرار بده و مسیر فایل‌های به‌روزشده را گزارش کن."*
4. Confirm the agent updates the authorized pages using its session context, reports the updated file paths in the conversation reply, and leaves the original Run intact.
