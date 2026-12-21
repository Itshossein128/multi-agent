# Quickstart Validation Guide: Time-Travel Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Feature**: `028-time-travel-replay-fork` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

## Prerequisites

- Node.js 20+, pnpm `10.17.0`, and Docker running for local PostgreSQL (see `docs/development.md`).
- Workspace built and migrated:
  ```bash
  pnpm install --frozen-lockfile
  pnpm db:dev:up
  pnpm db:migrate
  ```
- Contracts & entity details: [data-model.md](./data-model.md), [replay-playground-fork-contracts.md](./contracts/replay-playground-fork-contracts.md).

---

## Automated Verification Commands

Run the targeted feature test suites and full workspace verification:

```bash
# 1. Shared types & server/frontend unit + integration suites
pnpm test --runInBand tests/runReplayProjection.test.ts tests/checkpointFork.test.ts tests/stepTrialService.test.ts tests/timeTravelReplayUi.test.tsx tests/stepPlaygroundUi.test.tsx tests/forkFromCheckpointUi.test.tsx

# 2. Full repository test suite
pnpm test --runInBand

# 3. TypeScript & Next.js production builds
pnpm --filter @multi-agent/types build
pnpm --filter server build
pnpm --filter web build

# 4. Playwright E2E scenarios (with dev server running via pnpm dev)
pnpm --filter web test:e2e
```

---

## End-to-End Validation Scenarios

### Scenario 1: Unified Run Detail Visual Graph, Time-Travel Scrubbing & Bi-Directional Sync (`US1`, `SC-001`–`SC-003`)

1. Start local Studio (`pnpm dev`) and execute an **Evaluator–Optimizer Loop** workflow that runs at least 2–3 iterations before completing.
2. Navigate to the run's detail page (`/o/<orgSlug>/runs/<runId>`).
3. **Verify**:
   - The read-only interactive visual execution graph renders by default alongside `ExecutionTimeline` showing workflow topology, traversed edges, loop back-edges, and step telemetry.
   - Toggling **List** displays the compact filterable card grid + edge list; toggling back to **Graph** preserves selection and scrubber position.
   - Dragging the **Time-Travel Replay Scrubber** slider from start (`0`) to end (`M`), clicking **Previous / Next**, **Jump to Start**, **Jump to End**, and playing at `0.5x / 1x / 2x / 4x` accurately replays node statuses, traversed edges, active tool chips, loop iteration badges, token totals, and timings without resetting graph zoom/pan.
   - Clicking a Trace Tree span or Event Log row jumps the scrubber to that exact event and highlights the corresponding node/edge on the graph; moving the scrubber updates the active highlight in `ExecutionTimeline`.
   - Focusing the scrubber and pressing `Space` toggles play/pause; `Left` / `Right` arrows step backward/forward.

### Scenario 2: Live Auto-Follow & Historical Viewing Banner on In-Progress Runs (`US1`, `FR-006`)

1. Open an in-progress multi-stage run on the Live Run canvas (`/o/<orgSlug>/org?runId=<runId>`) and in Run Detail.
2. **Verify**:
   - While new events stream in, the canvas and scrubber follow Live automatically.
   - Scrub backward to an earlier step `N`. Confirm auto-follow pauses, `M` keeps incrementing as new events arrive while cursor stays pinned at `N`, and the banner **"Viewing historical step N / M — Return to Live"** is prominently displayed.
   - Click **Return to Live** and confirm the graph snaps to current live state and resumes auto-follow.

### Scenario 3: Multi-Attempt Inspection in Cyclic Workflows (`US2`, `FR-005`)

1. Open the completed cyclic run from Scenario 1 and click the step that executed multiple times (e.g., Generator or Evaluator).
2. **Verify**:
   - `NodeExecutionInspector` renders the **Attempt / Iteration Selector** (`Attempt 1`, `Attempt 2`, `Attempt 3`).
   - Switching to `Attempt 1` shows Attempt 1's exact input, thinking transcript, tool calls, routing output, duration, and errors—completely intact despite later attempts.
   - Scrubbing the timeline to mid-Attempt 2 aligns the inspector to `Attempt 2` and hides Attempt 3 telemetry that had not occurred yet.

### Scenario 4: Single-Step Playground ("Test This Step") & Side-Effect Safety (`US3`, `FR-007`–`FR-019`, `SC-004`–`SC-006`)

1. Open a saved workflow in Design Mode (`/o/<orgSlug>/org`).
2. **Condition step (zero side effects)**: Select a Condition node → click **Test This Step** → enter sample JSON → run. Confirm the resolved branch decision displays immediately with zero confirmation prompt, zero downstream execution, and zero Runs History entry.
3. **Unsaved edit warning**: Edit an Agent node's `taskInstruction` without saving → click **Test This Step**. Confirm the unsaved-edits banner appears offering **Save Workflow First** or **Run with Last Saved Settings**.
4. **Recent input reuse**: Click **Load input from recent run** → verify the redacted input from the recent run loads, edit one field, and verify the historical run remains completely unchanged.
5. **Side-effect & quota confirmation gate**:
   - Run an Agent, Memory Write, mutating/MCP Tool, or Approval step without confirming live effects (`confirmLiveSideEffects: false`). Confirm zero model calls, zero memory writes, zero external tool calls, and zero approval notifications occur, and that Approval/Memory Write displays a deterministic preview alongside the confirmation disclosure.
   - Explicitly click **Confirm & Run Live Trial**. Confirm execution runs under authoritative saved configuration, credential broker leasing, and quota/budget checks, displays result/elapsed time/token-tool summary, leaves the saved workflow untouched, and does NOT appear in Runs History.
6. **Unsupported structural steps**: Select a `parallel_split` or `parallel_join` node → verify clear guidance directing the designer to test steps inside a branch instead.

### Scenario 5: Checkpoint-Forked Run Iteration & Fail-Closed Topology Protection (`US4`, `FR-020`–`FR-026`, `SC-007`–`SC-008`)

1. Open a completed or failed 4+ step run (containing a downstream Approval gate after Step 3).
2. Edit Step 3's saved prompt instructions (without changing graph topology) and save the workflow.
3. From `NodeExecutionInspector` (on Time-Travel Canvas or Run Detail), click **Fork from this step** on Step 3.
4. Launch the fork keeping captured checkpoint state (and also test launching a second fork with a valid `entryPayloadOverride`, plus a negative test with an invalid override that fails closed with contract diagnostics).
5. **Verify**:
   - A brand-new immutable child run starts; Steps 1–2 are skipped (preserved from checkpoint), Step 3 executes with the updated saved instructions, and the downstream Approval gate still pauses and requires fresh human approval.
   - The parent run and its event log are completely unchanged.
   - Both the child run's header and Runs History display **"Forked from Run `<parentId>` at `<Step Name>`"** with a clickable link back to the parent run.
6. **Fail-closed topology check**: Remove or change the type of Step 3 (or alter its upstream boundary) and save the workflow; attempt to fork from Step 3 on the parent run. Confirm rejection with a clear explanation (`WORKFLOW_TOPOLOGY_CHANGED`) and working **Restart from start** and **Test this step** recovery buttons.

### Scenario 6: Scale (1,000+ Events), Redaction, Themes & Dataflow Overlay (`US5`, `FR-027`–`FR-031`, `SC-002`, `SC-009`–`SC-010`)

1. Load a run fixture containing 1,000+ recorded events and secrets/large payloads.
2. Scrub continuously across the entire timeline in both Light and Dark Studio themes with the **Dataflow & State** overlay (`027-canvas-dataflow-diagnostics`) toggled on.
3. **Verify**: Smooth scrubbing (< 100 ms cursor-to-graph updates, zero viewport pan/zoom resets), zero unredacted credentials in any replay/trial/checkpoint payload, full keyboard navigation, and accessible labels across all new controls.
