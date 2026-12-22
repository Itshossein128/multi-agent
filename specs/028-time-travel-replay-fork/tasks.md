# Tasks: Interactive Time-Travel Canvas Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Input**: Design documents from `/specs/028-time-travel-replay-fork/`

**Prerequisites**: `plan.md` (required), `spec.md` (required for user stories), `research.md`, `data-model.md`, `contracts/replay-playground-fork-contracts.md`, `quickstart.md`

**Tests**: Explicitly requested by the feature specification — server unit/integration tests for checkpoint lookup/forking, topology-change fail-closed checks, and single-step trial isolation/side-effect gating, plus frontend unit/component/accessibility/E2E tests for time-travel scrubbing, per-iteration inspection, and run-detail visual graph synchronization.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) so each story can be implemented, tested, and verified independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story this task belongs to (`US1`, `US2`, `US3`, `US4`, `US5`)
- Exact file paths are included in every task description

## Path Conventions

- Shared contracts: `packages/types/src/`
- Execution server: `apps/server/src/`
- Web control plane: `apps/web/src/`
- Jest unit/integration/UI tests: `tests/`
- Playwright E2E tests: `apps/web/e2e/`

---

## Phase 1: Setup (Shared Contracts & Exports)

**Purpose**: Establish shared TypeScript domain types and guards consumed by server, web, and tests with zero runtime dependencies.

- [X] T001 Create shared domain contracts module `packages/types/src/replayPlaygroundFork.ts` defining `RunForkLineage` (`forkedFromRunId`, `forkedFromCheckpointId`, `forkedAtNodeId`, optional `forkedAtNodeLabel`, `forkedAtAttempt`, `hasEntryOverride`), `extractRunForkLineage()`, `StepTrialEffectKind` (`"model_quota" | "memory_write" | "external_tool" | "mcp_tool" | "approval_notification" | "subgraph_execution"`), `StepTrialRequest`, `StepTrialResponse` (`status: "completed" | "preview" | "confirmation_required" | "failed"`), `StepTrialPreview`, `StepTrialConditionDecision`, `StepTrialRecentInputResponse`, `RunCheckpointEntry` (`incompatibilityReason: "workflow_topology_changed" | "checkpoint_expired" | "node_removed" | "node_type_changed" | "upstream_boundary_changed"`), `RunCheckpointsResponse` (`ineligibleReason: "run_active" | "workflow_missing" | "checkpointer_unavailable"`), `ForkRunRequest`, `ForkRunResponse`, `ForkRejectionCode` (`"RUN_NOT_FORKABLE_STATUS" | "CHECKPOINT_MISSING" | "CHECKPOINT_EXPIRED" | "WORKFLOW_TOPOLOGY_CHANGED" | "FORK_ENTRY_CONTRACT_VIOLATION"`), `STEP_TRIAL_RUNNABLE_NODE_TYPES` (`["agent", "tool", "condition", "memory", "input", "output", "approval", "subgraph"]`), `STEP_TRIAL_UNSUPPORTED_NODE_TYPES` (`["parallel_split", "parallel_join"]`), and `isStepTrialRunnableNodeType()`
- [X] T002 Add optional `forkedFromRunId?: string`, `forkedFromCheckpointId?: string`, and `forkedAtNodeId?: string` fields to `Run` and re-export all symbols from `./replayPlaygroundFork` in `packages/types/src/index.ts`
- [X] T003 [P] Re-export all new replay, step-trial, checkpoint, and fork types/helpers from `@multi-agent/types` in `apps/web/src/lib/workflow/types.ts`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core client/server types, HTTP client methods, and run-store lineage projection required before user story work begins.

**⚠️ CRITICAL**: Complete this phase before starting User Story phases.

- [X] T004 Extend `apps/web/src/components/workflow/live/liveCanvas.types.ts` with `NodeExecutionAttemptView` (1-indexed `attempt`, `status`, `startEventIndex`, `endEventIndex`, `startSequence`, `endSequence`, `stepIndex`, `startedAt`, `completedAt`, `durationMs`, `input`, `streamText`, `thinkingAttempt`, `toolCalls`, `routingBranch`, `llmUsage`, `result`, `error`, `contractViolation`, `approval`, `events`), `attempts: NodeExecutionAttemptView[]` and `activeAttemptNumber?: number` on `NodeExecutionView`, `isReplayActive?: boolean` on `LiveWorkflowNodeDataFields` and `LiveWorkflowEdgeDataFields`, `ReplaySpeed` (`0.5 | 1 | 2 | 4`), and `RunReplayController`
- [X] T005 [P] Add `getStepTrialRecentInput(workflowId, nodeId)`, `runStepTrial(request, signal)`, `getRunCheckpoints(runId)`, and `forkRun(runId, request)` methods to `apps/web/src/services/runService.ts`
- [X] T006 [P] Project persisted `forkedFromRunId`, `forkedFromCheckpointId`, and `forkedAtNodeId` from `run.metadata` onto `Run` records during creation and hydration (zero database schema migration) in `apps/server/src/runtime/store/postgresRunStore.ts` and `apps/server/src/runtime/store/inMemoryRunStore.ts`
- [X] T007 Verify `@multi-agent/types` compiles cleanly (`pnpm --filter @multi-agent/types build`) for all new exports in `packages/types/src/index.ts`

**Checkpoint**: Foundation ready — User Story phases (`US1`–`US5`) can now proceed independently or in parallel.

---

## Phase 3: User Story 1 - Time-Travel Replay on the Unified Visual Run Graph (Priority: P1) 🎯 MVP

**Goal**: Embed a read-only interactive React Flow execution graph on `/runs/[runId]` (with a toggleable compact List view) and provide a Time-Travel Replay Scrubber bar with event-prefix projection, bi-directional `ExecutionTimeline` synchronization, and live auto-follow / historical banner across both `/org?runId=...` and `/runs/[runId]`.

**Independent Test**: Open a completed run and an in-progress run on both `/runs/[runId]` and `/org?runId=...`. Verify the visual graph renders alongside `ExecutionTimeline` with a **Graph | List** toggle, scrubbing replays node statuses, traversed edges, active tool indicators, loop counters, token totals, and timings from `events.slice(0, cursor)`, Trace Tree spans and Event Log rows synchronize bi-directionally with the scrubber and graph, and scrubbing backward on an in-progress run pauses live auto-follow and displays `"Viewing historical step N / M — Return to Live"`.

### Tests for User Story 1

- [X] T008 [P] [US1] Write unit tests for `buildRunReplayIndex()` (`SNAPSHOT_STRIDE = 64`), historical prefix isolation (live `waiting_for_human` / live approvals do not bleed into earlier cursors), `activeNodeId`/`activeEdgeId` derivation, 0/1-event edge cases, and 1,000+ event scrubbing latency (`< 100 ms`) in `tests/runReplayProjection.test.ts`
- [X] T009 [P] [US1] Write UI component tests (`@jest-environment jsdom`) for `<TimeTravelScrubber />` (Play/Pause, Prev/Next, Jump to Start/End, `0.5x`/`1x`/`2x`/`4x`, slider, `"Viewing historical step N / M — Return to Live"` banner on active runs), Run Detail **Graph | List** toggle, and bi-directional `<ExecutionTimeline />` sync in `tests/timeTravelReplayUi.test.tsx`

### Implementation for User Story 1

- [X] T010 [US1] Implement snapshot-indexed `buildRunReplayIndex()` (`SNAPSHOT_STRIDE = 64`, `eventIdToIndex`, `sequenceToIndex`, `projectAt(cursor, { run, approvals, isHistorical })` returning `RunCanvasProjection` plus `activeEvent`, `activeNodeId`, `activeEdgeId`) in `apps/web/src/lib/runReplayProjection.ts` and add `isHistorical?: boolean` handling to `projectRunCanvas()` in `apps/web/src/lib/runCanvasProjection.ts` so historical cursors derive `waiting_human` and `runActive` strictly from prefix events
- [X] T011 [US1] Implement shared `useRunReplayController()` hook (defaulting `isFollowingLive = true` on active runs, pinning `cursor` when scrubbing backward while `totalEvents` grows live, managing playback interval for `0.5 | 1 | 2 | 4`, and exposing `setCursor`, `stepPrev`, `stepNext`, `jumpToStart`, `jumpToEndOrLive`, `togglePlay`, `setPlaybackSpeed`, `jumpToEvent`, `jumpToSequence`) in `apps/web/src/components/workflow/live/useRunReplayController.ts`
- [X] T012 [P] [US1] Build `<TimeTravelScrubber />` bar (Play/Pause, Previous/Next step, Jump to Start, Jump to End/Live, speed selector `0.5x`/`1x`/`2x`/`4x`, draggable slider with `aria-label="Time-travel replay position"` and `aria-valuemin`/`aria-valuemax`/`aria-valuenow`, focused keyboard shortcuts `Space`/`ArrowLeft`/`ArrowRight`/`Home`/`End`, and `"Viewing historical step N / M — Return to Live"` banner with **Return to Live** button) in `apps/web/src/components/workflow/live/TimeTravelScrubber.tsx`
- [X] T013 [P] [US1] Build read-only `<RunExecutionGraph />` component (`@xyflow/react` wrapped in `<ReactFlowProvider>`, `nodesDraggable={false}`, `nodesConnectable={false}`, reusing `workflowNodeTypes`, `workflowEdgeTypes`, `<DataflowOverlayLayer />`, `<DataflowLegend />`, calling `fitView` only on initial definition mount so scrubbing never resets pan/zoom) in `apps/web/src/components/runs/RunExecutionGraph.tsx`
- [X] T014 [P] [US1] Update `<WorkflowEdge />` in `apps/web/src/components/workflow/edges/WorkflowEdge.tsx` and `<WorkflowNodes />` in `apps/web/src/components/workflow/nodes/WorkflowNodes.tsx` to render accessible `isReplayActive` visual highlights on the active replayed node and traversed edge without layout shifts
- [X] T015 [US1] Extend `<ExecutionTimeline />` in `apps/web/src/components/runs/ExecutionTimeline.tsx` with optional `activeEventId?: string | null` highlight (`aria-current="step"` on matching Trace Tree span and Event Log row) and `onJumpToEvent?: (event: RunEvent) => void` triggered when clicking a Trace Tree span or Event Log row
- [X] T016 [US1] Integrate `useRunReplayController`, `<TimeTravelScrubber />`, `<RunExecutionGraph />` with a **Graph | List** segmented toggle (preserving the existing filterable `RuntimeGraph` card/edge list view), and bi-directional `<ExecutionTimeline />` synchronization into `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`
- [X] T017 [US1] Wire `useRunReplayController` and `<TimeTravelScrubber />` into Studio Live Mode across `apps/web/src/components/workflow/WorkflowEditor.tsx`, `apps/web/src/components/workflow/FlowCanvas.tsx` (driving Live node/edge chrome from the active replay projection without remounting or resetting viewport), and `apps/web/src/components/workflow/live/LiveRunTray.tsx` (clicking tray event rows jumps the scrubber to that event)

**Checkpoint**: User Story 1 (MVP) is complete and independently verifiable on both `/org?runId=...` and `/runs/[runId]`.

---

## Phase 4: User Story 2 - Inspect Individual Loop Attempts Without Losing History (Priority: P1)

**Goal**: Preserve per-attempt telemetry across cyclic workflows (`evaluator-optimizer`, `hierarchical-supervisor`, `autonomous-swarm`) via an **Attempt / Iteration Selector** inside `NodeExecutionInspector` on both the Live Canvas and Run Detail views.

**Independent Test**: Open a completed run where a step ran 3 times. Select the step in `NodeExecutionInspector`, switch between `Attempt 1`, `Attempt 2`, and `Attempt 3`, and verify each attempt displays its own intact input, thinking transcript, tool calls, routing output, elapsed timing, and errors; scrub mid-run to Attempt 2 and confirm the inspector aligns to Attempt 2 without showing future Attempt 3 telemetry.

### Tests for User Story 2

- [X] T018 [P] [US2] Add unit tests for `buildNodeExecutionView()` multi-attempt partitioning (`attempts: NodeExecutionAttemptView[]`, isolated `input`, `thinkingAttempt`, `toolCalls`, `routingBranch`, `llmUsage`, `durationMs`, `result`, `error`, `contractViolation`, single-attempt vs. 3-attempt cyclic runs, and prefix-scoped attempt alignment) in `tests/runReplayProjection.test.ts`
- [X] T019 [P] [US2] Add UI tests for `<NodeExecutionInspector />` **Attempt / Iteration Selector** switching, routing output display, `"Jump to attempt"` timeline sync, and single-attempt clean display in `tests/timeTravelReplayUi.test.tsx`

### Implementation for User Story 2

- [X] T020 [US2] Extend `buildNodeExecutionView()` in `apps/web/src/lib/runCanvasProjection.ts` to partition node events into 1-indexed `attempts: NodeExecutionAttemptView[]` (opening a new attempt on `node.started`, `node.retrying`, or new `node.loop_iteration` pass; scoping `input`, `streamText`, `thinkingAttempt`, `toolCalls`, `routingBranch`, `llmUsage`, `durationMs`, `result`, `error`, `contractViolation`, `approval`, `startSequence`, and `endSequence` strictly per attempt while preserving backward-compatible top-level `NodeExecutionView` fields)
- [X] T021 [US2] Upgrade `<NodeExecutionInspector />` in `apps/web/src/components/workflow/live/NodeExecutionInspector.tsx` to accept `eventsOverride?: readonly RunEvent[]` and `onJumpToSequence?: (sequence: number) => void`, render an accessible **Attempt / Iteration Selector** (`Attempt 1`, `Attempt 2`, ...) whenever `view.attempts.length > 1` (defaulting to the active attempt at the current replay cursor), show per-attempt routing output and a `"Jump timeline to Attempt N"` action, and mount `<NodeExecutionInspector />` as a slide-over panel in `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx` when inspecting a node

**Checkpoint**: User Stories 1 and 2 deliver complete time-travel and cyclic loop-iteration debugging across both canvas and Run Detail views.

---

## Phase 5: User Story 3 - Test a Single Workflow Step Safely from the Canvas ("Test This Step") (Priority: P1)

**Goal**: Implement and subsume draft `021-step-playground` so designers can test any single runnable workflow step (`agent`, `tool`, `condition`, `memory`, `input`, `output`, `approval`, `subgraph`) authoritatively from the canvas using hand-entered or recent-run inputs, with strict zero-side-effect confirmation gates and complete isolation from saved workflows and production Runs History.

**Independent Test**: On a saved workflow, run **Test This Step** on (1) a Condition step and confirm immediate branch resolution with zero downstream execution; (2) an Agent, Memory write, external/MCP Tool, or Approval step without confirmation and confirm zero side effects / zero model calls (with deterministic previews for Approval & Memory write); (3) a confirmed live trial reusing and editing a recent run's input and confirm authoritative execution, elapsed time, token/tool summary, unchanged historical run, unchanged saved workflow, and zero entry in Runs History; (4) `parallel_split`/`parallel_join` and confirm clear rejection guidance.

### Tests for User Story 3

- [X] T022 [P] [US3] Write server unit & integration tests covering all 8 runnable step types (`agent`, `tool`, `condition`, `memory`, `input`, `output`, `approval`, `subgraph`), `parallel_split`/`parallel_join` `400 UNSUPPORTED_STEP_TRIAL_TYPE` rejection, `NodeContract` input validation (`400 CONTRACT_VIOLATION`), unconfirmed zero-side-effect confirmation gates & previews (`model_quota`, `memory_write`, `external_tool`, `mcp_tool`, `approval_notification`, `subgraph_execution`), confirmed live execution enforcing `runs.execute`/tenant isolation/Credential Broker/budget-quota denials, `GET /runs/step-trial/recent-input` without mutating historical runs, subgraph `MAX_SUBGRAPH_DEPTH` enforcement, `AbortSignal` cancellation, and zero `RunStore` production entries in `tests/stepTrialService.test.ts`
- [X] T023 [P] [US3] Write frontend component & accessibility tests (`@jest-environment jsdom`) for `<StepPlaygroundDrawer />` (unsaved-edit banner with **Save Workflow First** vs. **Run with Last Saved Settings**, text/JSON editor prefill, one-click recent-run input reuse, confirmation disclosure gate, Condition branch display, structured contract diagnostics, abort-on-close, and `parallel_split`/`parallel_join` guidance) in `tests/stepPlaygroundUi.test.tsx`

### Implementation for User Story 3

- [X] T024 [US3] Implement `StepTrialService` in `apps/server/src/runtime/stepTrialService.ts` with `classifyStepTrialEffects()` (deterministic server classification across `agent`, `tool`, `condition`, `memory`, `input`, `output`, `approval`, `subgraph`), `getRecentStepInput()` (tenant-scoped lookup across accessible runs returning redacted/bounded input without mutating runs), and `executeStepTrial()` (loading authoritative `StudioStore` workflow/agents/tools, rejecting `parallel_split`/`parallel_join` with `UNSUPPORTED_STEP_TRIAL_TYPE`, validating `NodeContract` & `assertNoCredentials`, returning zero-side-effect `confirmation_required` + deterministic `preview` when `confirmLiveSideEffects !== true`, executing confirmed trials via `AgentRuntime`/`ToolRuntime`/`WorkflowMemoryStore`/`createStudioSubgraphRunner` with `credentialPrincipal`, `memoryAccess`, `MAX_SUBGRAPH_DEPTH`, and `AbortSignal`, applying `redact()` + `boundJsonValue()`, and never inserting into `RunStore`)
- [X] T025 [US3] Expose step-trial runtime dependencies from `RunExecutor` (`apps/server/src/runtime/runExecutor.ts`), add `getStepTrialRecentInput()` and `executeStepTrial()` to `apps/server/src/api/runs/runApiService.ts` (enforcing `assertRunActive` / org access and `runs.execute`), and mount `GET /step-trial/recent-input` and `POST /step-trial` before the `/:runId` middleware (updating `authorizeRun` bypass list for `"step-trial"`) in `apps/server/src/api/runs.ts`
- [X] T026 [US3] Build `<StepPlaygroundDrawer />` in `apps/web/src/components/workflow/playground/StepPlaygroundDrawer.tsx` supporting unsaved-edits detection (`isWorkflowDirty` warning with **Save Workflow First** and **Run with Last Saved Settings**), text/JSON input editor prefilled from `NodeContract.inputSchema` or node sample, one-click **Load input from recent run** button, two-stage live confirmation disclosure listing `requiredEffects`, deterministic preview display, single-step result / Condition branch / structured contract diagnostics / elapsed time / LLM & tool summary display, and `AbortController` abort-on-close
- [X] T027 [US3] Add the **Test This Step** launch button (and unsupported structural step notice for `parallel_split`/`parallel_join`) to `NodeProperties` in `apps/web/src/components/workflow/properties/panels.tsx` and mount `<StepPlaygroundDrawer />` inside `apps/web/src/components/workflow/WorkflowEditor.tsx`

**Checkpoint**: User Story 3 ("Test This Step") is complete, safe, isolated from production runs, and independently testable.

---

## Phase 6: User Story 4 - Fork & Replay a Workflow Forward from a Persisted Checkpoint (Priority: P2)

**Goal**: Enable authorized operators to fork any completed, failed, or cancelled run from any valid persisted step/attempt checkpoint into a brand-new immutable child run with latest saved settings or a contract-validated entry override, strict fail-closed topology & approval-gate protection, and visible fork lineage in the Run header and Runs History.

**Independent Test**: On a completed or failed 4-step run with a downstream approval gate, update Step 3's saved instructions without changing topology, click **Fork from this step** on Step 3, and launch the fork. Verify Steps 1–2 are skipped, Step 3 executes with the updated settings, the downstream approval gate is still enforced, the parent run and its events remain untouched, and `"Forked from Run X at <Step Name>"` links appear in both the Run header and Runs History. Confirm invalid entry overrides fail closed (`400`) and topology changes around Step 3 fail closed (`409 WORKFLOW_TOPOLOGY_CHANGED`) with **Restart from start** and **Test this step** actions.

### Tests for User Story 4

- [X] T028 [P] [US4] Write server unit & integration tests covering `listForkableCheckpoints()`, `cloneCheckpointForFork()` at arbitrary prior checkpoints across multi-attempt cycles, skipping completed upstream nodes while applying latest saved non-structural edits, `entryPayloadOverride` contract validation (`400 FORK_ENTRY_CONTRACT_VIOLATION`), resetting sticky `humanApproval`/`approvedGateNodeId` when approval gates sit at or downstream of the fork point, fail-closed `409` rejections (`RUN_NOT_FORKABLE_STATUS`, `CHECKPOINT_MISSING`, `CHECKPOINT_EXPIRED`, `WORKFLOW_TOPOLOGY_CHANGED` with `recoveryActions`), parent run immutability, chained forks, and `runs.execute`/tenant isolation in `tests/checkpointFork.test.ts`
- [X] T029 [P] [US4] Write frontend component tests (`@jest-environment jsdom`) for `<ForkFromCheckpointDialog />` (captured state vs. entry payload override, contract error display, fail-closed error panel with **Restart from start** and **Test this step** triggers) and `<ForkLineageBadge />` display in Run Detail header, `LiveRunTray`, and Runs History in `tests/forkFromCheckpointUi.test.tsx`

### Implementation for User Story 4

- [X] T030 [US4] Extend `apps/server/src/runtime/checkpointResume.ts` with `listForkableCheckpoints()` (iterating `checkpointer.list({ configurable: { thread_id: sourceRunId } })`, mapping each checkpoint to `(nodeId, attempt, step, completedNodeIds, redacted & bounded entryInputPreview)`, and checking live workflow compatibility) and `cloneCheckpointForFork()` (verifying checkpoint presence and topology compatibility — target node exists with same type, all `nextNodes` exist, required upstream `nodeResultIds` & incoming boundary intact; validating optional `entryPayloadOverride` against `NodeContract` and injecting into `lastValue`/`input`; dropping `__error__`/`__interrupt__`; clearing `humanApproval`/`approvedGateNodeId` whenever `approvedGateNodeId` is not strictly in `completedNodeOutcomes`; remapping `shortTermHistories` via `remapShortTermHistoriesRunId`; pruning non-completed `agentSessions`; cloning checkpoint into `targetRunId`)
- [X] T031 [US4] Add `listCheckpoints()` and `fork()` to `apps/server/src/runtime/runExecutor.ts` and extend `executeWorkflow()` to execute checkpoint-forked runs via `cloneCheckpointForFork()`, persist `RunForkLineage` in `run.metadata` and top-level `Run` fields, and emit `run.resumed` plus preserved upstream `node.completed`/`edge.traversed` markers without mutating the parent run
- [X] T032 [US4] Add `listCheckpoints()` and `fork()` to `apps/server/src/api/runs/runApiService.ts` (enforcing `completed | failed | cancelled` status check, authoritative `StudioStore` reload, `assertRunActive`, `memoryAccess`, and fail-closed `CodedApiError` with `recoveryActions: ["restart_from_start", "test_this_step"]`) and mount `GET /:runId/checkpoints` and `POST /:runId/fork` in `apps/server/src/api/runs.ts`
- [X] T033 [P] [US4] Build reusable `<ForkLineageBadge />` component displaying `"Forked from Run <parentId> at <Step Name>"` with an accessible org-scoped `<Link>` back to `/runs/<parentId>` in `apps/web/src/components/runs/ForkLineageBadge.tsx`
- [X] T034 [P] [US4] Build `<ForkFromCheckpointDialog />` in `apps/web/src/components/workflow/live/ForkFromCheckpointDialog.tsx` allowing operators to inspect the captured checkpoint input preview, choose between keeping captured state with latest saved settings or supplying a JSON entry payload override, surface structured contract errors, and render fail-closed recovery buttons (**Restart from start** and **Test this step**) when a checkpoint is missing, expired, or topology-incompatible
- [X] T035 [US4] Wire checkpoint discovery, **Fork from this step** action in `apps/web/src/components/workflow/live/NodeExecutionInspector.tsx`, `<ForkFromCheckpointDialog />`, and `<ForkLineageBadge />` into `apps/web/src/components/workflow/WorkflowEditor.tsx`, `apps/web/src/components/workflow/live/LiveRunTray.tsx`, `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`, and `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/page.tsx`

**Checkpoint**: User Story 4 ("Fork & Replay from Checkpoint") is complete and independently verifiable end-to-end.

---

## Phase 7: User Story 5 - Accessible, Theme-Consistent, Redacted, and Scale-Ready Operation (Priority: P3)

**Goal**: Guarantee 1,000+ event scrubbing responsiveness, Dataflow & State overlay (`027-canvas-dataflow-diagnostics`) coexistence, Light/Dark Studio theme contrast, keyboard/screen-reader accessibility, and strict server-side secret redaction and payload bounds across all new features.

**Independent Test**: Load a 1,000+ event run fixture with redacted secrets and large payloads in both Light and Dark themes with the Dataflow & State overlay toggled on. Confirm continuous scrubbing stays smooth (< 100 ms per tick, zero viewport resets), zero unredacted secrets appear in any replay/trial/checkpoint payload, and all controls (`Space`/`Left`/`Right` scrubber keys, Graph/List toggle, Attempt Selector, Step Playground, Fork dialog) pass keyboard-only and accessible-label checks.

- [X] T036 [P] [US5] Add Light and Dark Studio theme CSS tokens and focus-visible contrast rules for the Time-Travel Scrubber, historical banner, active replay node/edge highlights, Attempt Selector, Step Playground drawer, and Fork dialog in `apps/web/src/app/globals.css`
- [X] T037 [US5] Wire the **Dataflow & State** overlay (`027-canvas-dataflow-diagnostics`) toggle cleanly inside `<RunExecutionGraph />` (`apps/web/src/components/runs/RunExecutionGraph.tsx`) and verify overlay focus dimming and legend coexist with replay highlights in `apps/web/src/components/workflow/FlowCanvas.tsx`
- [X] T038 [P] [US5] Add keyboard navigation (`Space`, `ArrowLeft`, `ArrowRight`, `Home`, `End`), accessible label (`aria-label`, `aria-current`, `aria-pressed`, `role="alert"`/`role="status"`), Light/Dark theme, Dataflow Overlay coexistence, and 1,000+ event scrubbing responsiveness tests across `tests/timeTravelReplayUi.test.tsx`, `tests/stepPlaygroundUi.test.tsx`, and `tests/forkFromCheckpointUi.test.tsx`
- [X] T039 [P] [US5] Add security & redaction regression tests asserting 0% unredacted credentials/API keys/vault secrets and strict payload size bounding across `GET /runs/step-trial/recent-input`, `POST /runs/step-trial`, `GET /runs/:runId/checkpoints`, and `POST /runs/:runId/fork` in `tests/stepTrialService.test.ts` and `tests/checkpointFork.test.ts`

**Checkpoint**: All 5 user stories satisfy performance, security, theme, overlay compatibility, and accessibility gates.

---

## Phase 8: Polish, E2E & Cross-Cutting Verification

**Purpose**: End-to-end Playwright verification, full repository test suite, production builds, and knowledge graph refresh.

- [X] T040 [P] Add Playwright E2E test suite verifying Run Detail interactive graph + Graph/List toggle, Time-Travel scrubbing & `ExecutionTimeline` bi-directional sync, cyclic Attempt Selector, **Test This Step** preview/confirmation flow, and **Fork from this step** lineage navigation in `apps/web/e2e/time-travel-playground-fork.spec.ts`
- [X] T041 Run full repository Jest verification suite (`pnpm test --runInBand`) covering all new and existing suites under `tests/` and resolve any failures
- [X] T042 Run workspace production builds (`pnpm --filter @multi-agent/types build`, `pnpm --filter server build`, `pnpm --filter web build`) and resolve any TypeScript or Next.js build errors
- [X] T043 Validate all 6 end-to-end scenarios in `specs/028-time-travel-replay-fork/quickstart.md` and run `graphify update .` to keep the codebase knowledge graph current

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1, `T001`–`T003`)**: Starts immediately; establishes shared `@multi-agent/types` contracts.
- **Foundational (Phase 2, `T004`–`T007`)**: Depends on Phase 1; **blocks** all User Story phases.
- **User Story 1 (Phase 3, `T008`–`T017`)**: Depends on Phase 2 — **MVP**.
- **User Story 2 (Phase 4, `T018`–`T021`)**: Depends on Phase 2 (and integrates cleanly with `T010`/`T016` from US1 for Run Detail slide-over inspector).
- **User Story 3 (Phase 5, `T022`–`T027`)**: Depends on Phase 2 — completely independent of US1/US2/US4 (can run in parallel!).
- **User Story 4 (Phase 6, `T028`–`T035`)**: Depends on Phase 2 (UI mounts **Fork from this step** inside `NodeExecutionInspector` from US2 and reuses `<StepPlaygroundDrawer />` recovery link from US3 when available; server `T028`, `T030`–`T032` can run fully in parallel with US1–US3!).
- **User Story 5 (Phase 7, `T036`–`T039`)**: Depends on US1–US4 UI & server components being in place (CSS tokens `T036` can run earlier in parallel).
- **Polish & E2E (Phase 8, `T040`–`T043`)**: Depends on Phases 3–7 completion.

### Parallel Execution Examples

#### Parallel Batch A (After Phase 2 — Frontend Replay + Server Step Trial + Server Checkpoint Fork)
```text
Stream 1 (US1 Frontend): T008, T009 -> T010 -> T011 -> [T012, T013, T014] -> T015 -> T016, T017
Stream 2 (US3 Server+UI): T022, T023 -> T024 -> T025 -> T026 -> T027
Stream 3 (US4 Server):    T028 -> T030 -> T031 -> T032
```

#### Parallel Batch B (Within User Story 1 after `T010`/`T011`)
```text
Task T012: Build <TimeTravelScrubber /> in apps/web/src/components/workflow/live/TimeTravelScrubber.tsx
Task T013: Build <RunExecutionGraph /> in apps/web/src/components/runs/RunExecutionGraph.tsx
Task T014: Add replay highlight styles in WorkflowEdge.tsx and WorkflowNodes.tsx
```

#### Parallel Batch C (Within User Story 4 UI after `T032`)
```text
Task T033: Build <ForkLineageBadge /> in apps/web/src/components/runs/ForkLineageBadge.tsx
Task T034: Build <ForkFromCheckpointDialog /> in apps/web/src/components/workflow/live/ForkFromCheckpointDialog.tsx
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)
1. Complete Phase 1 (Setup: `T001`–`T003`) and Phase 2 (Foundational: `T004`–`T007`).
2. Complete Phase 3 (User Story 1: `T008`–`T017`).
3. **STOP & VALIDATE**: Run `tests/runReplayProjection.test.ts` and `tests/timeTravelReplayUi.test.tsx`; verify Run Detail interactive graph, Time-Travel Scrubber, Live auto-follow banner, and `ExecutionTimeline` bi-directional sync.

### Incremental Delivery
1. **Increment 1 (MVP)**: Phase 1 + Phase 2 + US1 (`T001`–`T017`) → Unified visual Run Detail graph & Time-Travel Replay.
2. **Increment 2**: US2 (`T018`–`T021`) → Multi-attempt / cyclic loop inspection in `NodeExecutionInspector`.
3. **Increment 3**: US3 (`T022`–`T027`) → Safe, authoritative **"Test This Step"** Single-Step Playground (subsumes `021-step-playground`).
4. **Increment 4**: US4 (`T028`–`T035`) → **"Fork & Replay from Checkpoint"** with fail-closed topology checks and parent-child lineage.
5. **Increment 5**: US5 + Phase 8 (`T036`–`T043`) → Scale/redaction/theme/overlay hardening, Playwright E2E, full builds, and `graphify update .`.


---

## Phase 9: Convergence

**Purpose**: Close remaining gaps identified by `/speckit-converge` between `spec.md`, `plan.md`, `data-model.md`, and the current codebase.

- [X] T044 Pass the full `events` list (not `replay.prefixEvents`) to `<ExecutionTimeline />` in `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`, highlight Trace Tree spans in `apps/web/src/components/runs/ExecutionTimeline.tsx` whenever `activeEventId` belongs to any event in the span, wire `onJumpToEvent` on nested LLM/tool/thinking/approval child buttons inside Trace Tree spans, and add bi-directional jump-forward tests in `tests/timeTravelReplayUi.test.tsx` per FR-004, US1/AC3, US1/AC4 (contradicts)
- [X] T045 Apply effective workflow agent step configuration (`resolveAgentToolsForRuntime`, `activeTools`, `modelSettingsOverride`, `executionMode`, `maxToolSteps`, `agent.enabled !== false`) and output `NodeContract` validation (`migrateNodeContract(node.contract)` for both input and output) in `apps/server/src/runtime/stepTrialService.ts`, fail closed on missing required long-term `memoryAccess` (including `agentId` namespace derivation) in `apps/server/src/api/runs/runApiService.ts`, and add server regression tests in `tests/stepTrialService.test.ts` per FR-011, US3/AC5 (partial)
- [X] T046 Make missing, expired, or topology-incompatible checkpoints open the fail-closed recovery flow (**Restart from start** and **Test this step**) instead of leaving the fork action dead-ended in `apps/web/src/components/workflow/live/NodeExecutionInspector.tsx`, ensure **Restart from start** works for `completed` runs (not only `failed`/`cancelled`) and attaches/navigates to the restarted run in both `apps/web/src/components/workflow/WorkflowEditor.tsx` and `apps/web/src/app/(authenticated)/o/[orgSlug]/runs/[runId]/page.tsx`, and add UI tests in `tests/forkFromCheckpointUi.test.tsx` per FR-024, US4/AC5 (partial)
- [X] T047 Replace the `O(N^2 / 64)` pre-build loop and discarded snapshot lookup (`void snapshots.get(...)`) in `apps/web/src/lib/runReplayProjection.ts` with true single-pass `O(N)` 64-event accumulator snapshots and `<= 63`-event incremental folding in `projectAt()` (preserving historical isolation when `run`/`approvals` are passed), and add 2,000+ event incremental performance assertions in `tests/runReplayProjection.test.ts` per FR-029, SC-002, plan: Decision 1 (partial)
- [X] T048 Render `result.toolCalls`, full `llmUsage` breakdown (`model`, `promptTokens`, `completionTokens`, `totalTokens`), and reused `sourceRunId` provenance in `apps/web/src/components/workflow/playground/StepPlaygroundDrawer.tsx`, recursively classify child workflow effects (`memory_write`, `external_tool`, `mcp_tool`, `approval_notification`) for `subgraph` nodes in `apps/server/src/runtime/stepTrialService.ts`, and verify in `tests/stepPlaygroundUi.test.tsx` and `tests/stepTrialService.test.ts` per FR-012, FR-015, US3/AC4, US3/AC5 (partial)
- [X] T049 Guard `TimeTravelScrubber` `onKeyDown` in `apps/web/src/components/workflow/live/TimeTravelScrubber.tsx` so `<select>` playback-speed navigation and focused button activation are not blocked by toolbar shortcuts while preserving `Space`/`ArrowLeft`/`ArrowRight`/`Home`/`End` on the scrubber, pass `(liveDefinition ?? definition).id` to `<StepPlaygroundDrawer />` in `apps/web/src/components/workflow/WorkflowEditor.tsx`, and add keyboard tests in `tests/timeTravelReplayUi.test.tsx` per FR-031, US5/AC3 (partial)
- [X] T050 Normalize legacy node contracts via `migrateNodeContract()` and run `enforceSchema()` in `assertCheckpointForkable()` (`apps/server/src/runtime/checkpointResume.ts`), reset `overrideText`/`mode`/`error` when switching checkpoints or nodes in `apps/web/src/components/workflow/live/ForkFromCheckpointDialog.tsx`, and cover both in `tests/checkpointFork.test.ts` and `tests/forkFromCheckpointUi.test.tsx` per FR-022, data-model.md 1.3 (partial)
