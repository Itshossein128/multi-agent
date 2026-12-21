# Implementation Plan: Interactive Time-Travel Canvas Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Branch**: `028-time-travel-replay-fork` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/028-time-travel-replay-fork/spec.md`

## Summary

Deliver unified visual debugging, safe single-step authoring trials, and checkpoint-forked forward iteration across Multi-Agent Studio while keeping the execution server strictly authoritative:

1. **Interactive Time-Travel Replay & Unified Run Graph (`apps/web/`)**:
   - Build a snapshot-indexed prefix projection engine (`runReplayProjection.ts`) and shared replay controller (`useRunReplayController.ts` + `TimeTravelScrubber.tsx`) providing `O(1)` amortized scrubbing on 1,000+ event runs, live auto-follow with a `"Viewing historical step N / M — Return to Live"` banner, and keyboard shortcuts (`Space`, `Left`/`Right`, `Home`/`End`).
   - Extract a reusable read-only `<RunExecutionGraph />` (`@xyflow/react`, sharing `workflowNodeTypes`, `workflowEdgeTypes`, and the `027-canvas-dataflow-diagnostics` Dataflow & State overlay) and embed it directly on `/runs/[runId]` with a toggleable compact **List** view and bi-directional synchronization with `ExecutionTimeline` (Trace Tree spans & Event Log rows).
   - Extend `buildNodeExecutionView` and `NodeExecutionInspector` with per-attempt partitioning (`attempts: NodeExecutionAttemptView[]`) and an **Attempt / Iteration Selector** (`Attempt 1`, `Attempt 2`, `Attempt 3`) preserving every cyclic iteration's input, thinking transcript, tool calls, routing decision, timing, and errors.
2. **"Test This Step" Single-Step Playground (`apps/server/` + `apps/web/`, subsuming draft `021-step-playground`)**:
   - Implement request-scoped, server-authoritative `StepTrialService` (`GET /runs/step-trial/recent-input`, `POST /runs/step-trial`) executing against saved `StudioStore` records and existing `AgentRuntime` (`BudgetedAgentRuntime`), `ToolRuntime`, `WorkflowMemoryStore`, and `createStudioSubgraphRunner` without ever inserting into `RunStore` production history.
   - Enforce a two-stage side-effect & quota safety gate: unconfirmed trials execute zero model calls, zero memory writes, zero external/MCP tool calls, and zero approval notifications (returning deterministic previews for Condition, Input, Output, Approval, Memory Write, and Subgraph); confirmed live trials pass full authentication, RBAC (`runs.execute`), tenant isolation, Credential Broker leases, budget/quota checks, and `redact()` + `boundJsonValue()`.
   - Mount `<StepPlaygroundDrawer />` from `NodeProperties` and the Fork fail-closed fallback, featuring unsaved-edit warnings, schema-prefilled sample inputs, one-click recent-run input reuse, explicit live-trial confirmation, and abort-on-close cancellation.
3. **"Fork & Replay from Checkpoint" (`apps/server/` + `apps/web/` + `packages/types/`)**:
   - Extend `apps/server/src/runtime/checkpointResume.ts` with `listForkableCheckpoints()` and `cloneCheckpointForFork()` exposed via `GET /runs/:runId/checkpoints` and `POST /runs/:runId/fork`.
   - Clone any valid persisted checkpoint from a completed, failed, or cancelled run into a new immutable child run with persisted `RunForkLineage` (`forkedFromRunId`, `forkedFromCheckpointId`, `forkedAtNodeId`), picking up latest saved non-structural workflow/agent/tool settings or a contract-validated `entryPayloadOverride`, resetting sticky `humanApproval` whenever an approval gate lies at or downstream of the fork point, and failing closed (`WORKFLOW_TOPOLOGY_CHANGED` / `CHECKPOINT_MISSING` / `CHECKPOINT_EXPIRED`) with **Restart from start** and **Test this step** recovery options.
   - Surface fork lineage in the Run Detail header, `LiveRunTray`, and Runs History (`/runs`) with clickable navigation back to the parent run.

## Technical Context

**Language/Version**: TypeScript 5.7+ (Node.js 20+, pnpm 10.17.0)

**Primary Dependencies**:
- Shared contracts: `@multi-agent/types` (zero runtime dependencies)
- Execution server: Hono 4.6+, `@langchain/langgraph` 1.4.13, `@langchain/langgraph-checkpoint-postgres`, `pg`
- Web control plane: Next.js 16.3.8, React 19.2.8, `@xyflow/react` 12.11.6, Zustand 5.0.15, TanStack Query, Tailwind CSS v4, Lucide icons

**Storage**:
- Existing PostgreSQL (`studio_runs`, `studio_run_events`, `checkpoints`, `checkpoint_blobs`, `checkpoint_writes`) and in-memory test stores (`InMemoryRunStore`, `MemorySaver`).
- Zero breaking database migrations: `RunForkLineage` persists in the existing `studio_runs.metadata` JSONB column (and is projected onto typed `Run` properties on read/hydrate); single-step trials are request-scoped and intentionally excluded from `studio_runs`.

**Testing**: Jest 29.7 (`ts-jest`, `node` & `jsdom` environments under `tests/`), React component/accessibility tests (`*.test.tsx`), Playwright E2E (`apps/web/package.json` `test:e2e`), and full workspace builds (`pnpm --filter @multi-agent/types build`, `pnpm --filter server build`, `pnpm --filter web build`).

**Target Platform**: Modern desktop/laptop web browsers (Light & Dark Studio themes) + Linux/Windows Node.js execution server.

**Project Type**: Monorepo web application (`packages/types` + `apps/server` + `apps/web` + `src/`).

**Performance Goals**:
- Time-travel scrubbing and playback across 1,000+ recorded events: `< 100 ms` cursor-to-graph update (`< 5 ms` projection computation via 64-event snapshot indexing), zero React Flow remounts, zero pan/zoom resets.
- Pure single-step trials (`condition`, `input`, `output`, deterministic previews): `< 100 ms` server latency.

**Constraints**:
- Server remains sole authority for checkpoint lookup, tenant/org authorization (`runs.execute` / `resources.read`), `StudioStore` loading, `NodeContract` validation, Credential Broker leasing, and budget/quota enforcement.
- All replayed payloads, reused inputs, trial outputs, and checkpoint previews pass through server-side `redact()` and `boundJsonValue()`.
- Zero mutation of historical runs, parent event logs, or saved workflow definitions during replay, trials, or forking.
- Never bypass human approval gates at or downstream of a fork point.
- Full compatibility with `027-canvas-dataflow-diagnostics` Dataflow & State overlay, Light/Dark themes, keyboard controls (`Space`, `Left`/`Right`), and accessible labels.

**Scale/Scope**: Runs with 1,000–5,000+ events, cyclic workflows with 3–20+ loop iterations, workflows with 30–100+ nodes, and multi-tenant organizations with strict RLS isolation.

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-checked after Phase 1 design.*

Note: `.specify/memory/constitution.md` currently contains unpopulated template placeholders, so gates are evaluated against the active repository governance rules in `AGENTS.md` and `docs/architecture.md`:

| Governance Gate | Status | Compliance Plan |
|---|---|---|
| **Secrets Server-Side & Credential Broker Authority** | PASS | `StepTrialService` and `POST /runs/:runId/fork` never accept credentials or workflow/agent/tool definitions from browser payloads; confirmed trials and forked runs execute through `AgentRuntime`/`ToolRuntime` with trusted `credentialPrincipal` and server-side `redact()` + `boundJsonValue()` on every response. |
| **Tenant Isolation & RBAC Enforcement** | PASS | All new endpoints mount on the `/runs` router under `requirePrincipal` + `requireOrganizationContext` (`GET` → `resources.read`, `POST` → `runs.execute`), enforce `canAccess()` / `StudioStore` tenant scoping, and re-verify `organizationAccess.assertRunActive()`. |
| **Fail-Closed Validation & Approval Gate Integrity** | PASS | Invalid trial inputs and fork overrides fail closed via `NodeContract` (`validateAgainstSchema` + `enforcePayloadBound`). Missing, expired, or topology-incompatible checkpoints fail closed (`409`) with safe alternatives. Forking resets sticky `humanApproval` whenever an approval gate is not strictly completed upstream, so downstream approval gates are never bypassed. |
| **Immutable History & Production Run Separation** | PASS | Parent runs and their `RunEvent[]` logs are never modified; forks create new child runs with `RunForkLineage`; single-step trials are request-scoped and never inserted into `RunStore` / `studio_runs`. |
| **Compatibility & Verification Discipline** | PASS | Zero breaking DB migrations, preserves `cloneCheckpointForRetry` and Dataflow Overlay (`027-canvas-dataflow-diagnostics`), preserves compact list view on `/runs/[runId]`, and includes server unit/integration, frontend component/accessibility, and Playwright E2E tests plus full `pnpm test --runInBand` and server/web builds. |

*Post-Phase 1 Re-Check*: All entities in [data-model.md](./data-model.md), HTTP/UI contracts in [contracts/replay-playground-fork-contracts.md](./contracts/replay-playground-fork-contracts.md), and validation scenarios in [quickstart.md](./quickstart.md) satisfy every governance gate with zero exceptions.

## Project Structure

### Documentation (this feature)

```text
specs/028-time-travel-replay-fork/
├── spec.md                                        # Feature specification
├── plan.md                                        # This file (/speckit-plan output)
├── research.md                                    # Phase 0 architectural decisions
├── data-model.md                                  # Phase 1 entity, type & state model
├── quickstart.md                                  # Phase 1 runnable validation guide
├── contracts/
│   └── replay-playground-fork-contracts.md        # REST API, TS module & UI contracts
└── checklists/
    └── requirements.md                            # Spec quality validation checklist
```

### Source Code (repository root)

```text
packages/types/src/
├── index.ts                                       # Re-export replayPlaygroundFork & add optional fork lineage fields on Run
└── replayPlaygroundFork.ts                        # NEW: RunForkLineage, StepTrial*, RunCheckpoint*, ForkRun* contracts & helpers

apps/server/src/
├── runtime/
│   ├── checkpointResume.ts                        # Extend with listForkableCheckpoints() & cloneCheckpointForFork() (fail-closed topology + approval gate reset)
│   ├── stepTrialService.ts                        # NEW: authoritative single-step classification, preview & isolated execution service
│   ├── runExecutor.ts                             # Add listCheckpoints(), fork(), executeWorkflow() fork-mode resume + getStepTrialDeps()
│   └── store/
│       └── postgresRunStore.ts                    # Project forkedFromRunId/CheckpointId/AtNodeId from metadata on hydrate (zero schema migration)
└── api/
    ├── runs.ts                                    # Mount GET /step-trial/recent-input, POST /step-trial, GET /:runId/checkpoints, POST /:runId/fork
    └── runs/
        └── runApiService.ts                       # Add getStepTrialRecentInput(), executeStepTrial(), listCheckpoints(), fork()

apps/web/src/
├── lib/
│   ├── workflow/
│   │   └── types.ts                               # Re-export new types/helpers from @multi-agent/types
│   ├── runCanvasProjection.ts                     # Extend buildNodeExecutionView() with NodeExecutionAttemptView[] & historical projection support
│   └── runReplayProjection.ts                     # NEW: snapshot-indexed O(1)-amortized RunReplayIndex for 1,000+ event scrubbing
├── services/
│   └── runService.ts                              # Add getStepTrialRecentInput, runStepTrial, getRunCheckpoints, forkRun
├── components/
│   ├── runs/
│   │   ├── ExecutionTimeline.tsx                  # Add activeEventId highlight & onJumpToEvent bi-directional sync
│   │   ├── RunExecutionGraph.tsx                  # NEW: read-only React Flow execution graph (with Dataflow Overlay & replay highlight)
│   │   └── ForkLineageBadge.tsx                   # NEW: reusable "Forked from Run X at <Step Name>" link badge
│   └── workflow/
│       ├── WorkflowEditor.tsx                     # Mount TimeTravelScrubber, wire replay controller, StepPlaygroundDrawer & ForkFromCheckpointDialog
│       ├── FlowCanvas.tsx                         # Accept replay projection & activeReplayNodeId/EdgeId in Live Mode (preserve viewport)
│       ├── edges/
│       │   └── WorkflowEdge.tsx                   # Highlight activeReplayEdgeId cleanly in Light/Dark themes
│       ├── properties/
│       │   └── panels.tsx                         # Add "Test This Step" launch button in NodeProperties (with unsupported hint for parallel split/join)
│       ├── playground/
│       │   └── StepPlaygroundDrawer.tsx           # NEW: input editor, recent-input reuse, unsaved-edit warning, side-effect confirm gate, results & abort-on-close
│       └── live/
│           ├── liveCanvas.types.ts                # Add NodeExecutionAttemptView, activeReplayNodeId/EdgeId, replay controller types
│           ├── useRunReplayController.ts          # NEW: shared scrubber/playback/live auto-follow hook
│           ├── TimeTravelScrubber.tsx             # NEW: scrubber bar, speed selector, keyboard shortcuts & "Viewing historical step N / M — Return to Live" banner
│           ├── NodeExecutionInspector.tsx         # Add Attempt/Iteration Selector, routing output display, "Jump to Attempt", and "Fork from this step" trigger
│           ├── LiveRunTray.tsx                    # Surface fork lineage badge & sync clicked event rows to replay scrubber
│           └── ForkFromCheckpointDialog.tsx       # NEW: fork launch modal (captured state vs contract-validated override, fail-closed recovery actions)
└── app/(authenticated)/o/[orgSlug]/runs/
    ├── page.tsx                                   # Render ForkLineageBadge in Runs History rows
    └── [runId]/page.tsx                           # Embed RunExecutionGraph + Graph/List toggle, TimeTravelScrubber, NodeExecutionInspector, Fork dialog & ForkLineageBadge

tests/
├── runReplayProjection.test.ts                    # NEW: 1,000+ event snapshot index perf, historical isolation, per-attempt partitioning
├── checkpointFork.test.ts                         # NEW: arbitrary checkpoint discovery, fork execution, topology fail-closed, approval gate preservation, RBAC/tenant isolation
├── stepTrialService.test.ts                       # NEW: all runnable node types, parallel_split/join rejection, side-effect gating, recent input reuse, contract checks, quota/credential denials, redaction
├── timeTravelReplayUi.test.tsx                    # NEW: scrubber keyboard shortcuts, live auto-follow pause/resume banner, Run Detail Graph/List toggle, ExecutionTimeline bi-directional sync, Attempt Selector
├── stepPlaygroundUi.test.tsx                      # NEW: Test This Step drawer, unsaved edit warning, recent input reuse, confirmation gate, abort-on-close
└── forkFromCheckpointUi.test.tsx                  # NEW: Fork dialog, override validation, fail-closed recovery actions, lineage display in Run Header & Runs History
```

**Structure Decision**: Extend the existing monorepo layout (`packages/types`, `apps/server`, `apps/web`, `tests`) with zero new workspace packages and zero breaking database migrations. Shared contracts live in `packages/types/src/replayPlaygroundFork.ts`; server logic extends `checkpointResume.ts`, `runExecutor.ts`, `runApiService.ts`, and adds `stepTrialService.ts`; frontend replay, playground, and fork UI live cleanly under `apps/web/src/components/runs/` and `apps/web/src/components/workflow/`.

## Architecture & Implementation Phases

### Phase A: Shared Contracts & Types (`packages/types/src/`)
1. Create `packages/types/src/replayPlaygroundFork.ts` defining `RunForkLineage`, `extractRunForkLineage`, `StepTrial*`, `RunCheckpoint*`, `ForkRun*`, `ForkRejectionCode`, and runnable/unsupported step type guards.
2. Add optional typed lineage fields (`forkedFromRunId`, `forkedFromCheckpointId`, `forkedAtNodeId`) to `Run` in `packages/types/src/index.ts`, re-export from `packages/types/src/index.ts` and `apps/web/src/lib/workflow/types.ts`.

### Phase B: Server Checkpoint Discovery & Fail-Closed Forking (`apps/server/`)
1. Extend `apps/server/src/runtime/checkpointResume.ts` with:
   - `listForkableCheckpoints()`: iterates `checkpointer.list({ configurable: { thread_id: sourceRunId } })`, inspects each checkpoint against the parent workflow snapshot, maps `(nodeId, attempt, step, completedNodeIds, entryInputPreview)` (redacted & bounded), and evaluates live workflow topology compatibility.
   - `cloneCheckpointForFork()`: validates checkpoint existence & topology compatibility (`WORKFLOW_TOPOLOGY_CHANGED` / `CHECKPOINT_MISSING` / `CHECKPOINT_EXPIRED`), validates optional `entryPayloadOverride` against `NodeContract`, drops `__error__`/`__interrupt__`, clears sticky `humanApproval`/`approvedGateNodeId` if gate is not strictly completed upstream, remaps `shortTermHistories`, prunes non-completed `agentSessions`, and writes cloned checkpoint to `targetRunId`.
2. Extend `RunExecutor` (`listCheckpoints()`, `fork()`, and fork branch inside `executeWorkflow()`) and `PostgresRunStore` hydration to project `RunForkLineage` fields cleanly without mutating parent runs.
3. Add `RunApiService.listCheckpoints()` and `RunApiService.fork()` and wire `GET /:runId/checkpoints` and `POST /:runId/fork` into `apps/server/src/api/runs.ts` (enforcing `runs.execute`, `canAccess`, completed/failed/cancelled status check, and `assertRunActive`).

### Phase C: Server Single-Step Playground Service (`apps/server/`)
1. Create `apps/server/src/runtime/stepTrialService.ts`:
   - `classifyStepTrialEffects()`: deterministically classifies `model_quota`, `memory_write`, `external_tool`, `mcp_tool`, `approval_notification`, and recursive `subgraph_execution` effects from authoritative `StudioStore` records.
   - `getRecentStepInput()`: searches accessible tenant runs for `(workflowId, nodeId)` and returns redacted, bounded recorded input without mutating runs.
   - `executeStepTrial()`: rejects `parallel_split`/`parallel_join`, enforces `NodeContract` on sample input, returns zero-side-effect `confirmation_required` / deterministic `preview` when `confirmLiveSideEffects !== true`, and executes confirmed live trials across all 8 runnable step types using `AgentRuntime` (`BudgetedAgentRuntime`), `ToolRuntime`, `WorkflowMemoryStore`, and `createStudioSubgraphRunner` with `AbortSignal` cancellation, Credential Broker principal, and `redact()` + `boundJsonValue()`.
2. Wire `GET /step-trial/recent-input` and `POST /step-trial` into `apps/server/src/api/runs.ts` (registered before `/:runId` middleware, guarded by `requireOrganizationContext` + `runs.execute`/`resources.read`).

### Phase D: Frontend Time-Travel Projection, Scrubber & Unified Run Graph (`apps/web/`)
1. Create `apps/web/src/lib/runReplayProjection.ts` (`buildRunReplayIndex` with 64-event periodic snapshots and strict historical-mode status projection).
2. Extend `apps/web/src/lib/runCanvasProjection.ts` and `liveCanvas.types.ts` with `NodeExecutionAttemptView[]` per-attempt partitioning (`input`, `thinkingAttempt`, `toolCalls`, `routingBranch`, `llmUsage`, `durationMs`, `result`, `error`, `contractViolation`).
3. Create `useRunReplayController.ts` and `TimeTravelScrubber.tsx` (Play/Pause, Prev/Next, Start/End, `0.5x`/`1x`/`2x`/`4x`, slider, `Space`/`Left`/`Right`/`Home`/`End` keyboard controls, and `"Viewing historical step N / M — Return to Live"` banner).
4. Create `<RunExecutionGraph />` (read-only `@xyflow/react` graph sharing node/edge chrome + Dataflow & State overlay) and update `ExecutionTimeline.tsx` with `activeEventId` highlight and `onJumpToEvent` callback.
5. Integrate into `/runs/[runId]/page.tsx` (**Graph | List** toggle, `TimeTravelScrubber`, bi-directional `ExecutionTimeline` sync, `NodeExecutionInspector` slide-over) and `WorkflowEditor.tsx` / `FlowCanvas.tsx` / `LiveRunTray.tsx` / `WorkflowEdge.tsx`.
6. Upgrade `NodeExecutionInspector.tsx` with the **Attempt / Iteration Selector**, routing output display, timeline jump, and **Fork from this step** action.

### Phase E: Frontend Step Playground, Fork Dialog & Run Lineage UI (`apps/web/`)
1. Add the 4 client methods to `apps/web/src/services/runService.ts`.
2. Build `<StepPlaygroundDrawer />` and wire **Test This Step** in `NodeProperties` (`panels.tsx`) and `WorkflowEditor.tsx` (unsaved-edits banner, schema-prefilled text/JSON editor, recent-input reuse, confirmation disclosure gate, abort-on-close, result/branch/diagnostics/usage view).
3. Build `<ForkFromCheckpointDialog />` (captured state vs. contract-validated override, fail-closed error panel with **Restart from start** and **Test this step** actions) and wire it into `NodeExecutionInspector` (both Live Canvas and Run Detail).
4. Build `<ForkLineageBadge />` and surface `"Forked from Run X at <Step Name>"` links in `/runs/[runId]/page.tsx`, `LiveRunTray.tsx`, and `/runs/page.tsx` (Runs History).

### Phase F: Verification & Quality Gates
1. Server unit & integration tests (`tests/checkpointFork.test.ts`, `tests/stepTrialService.test.ts`) covering arbitrary checkpoint lookup/forking, topology-change fail-closed checks, downstream approval gate enforcement, side-effect gating, redaction, and RBAC/tenant isolation.
2. Frontend unit, component & accessibility tests (`tests/runReplayProjection.test.ts`, `tests/timeTravelReplayUi.test.tsx`, `tests/stepPlaygroundUi.test.tsx`, `tests/forkFromCheckpointUi.test.tsx`) covering 1,000+ event scrubbing, per-attempt inspection, Run Detail graph/timeline sync, keyboard shortcuts, Light/Dark themes, Dataflow Overlay compatibility, Step Playground, and Fork UI.
3. Playwright E2E tests and full workspace checks: `pnpm test --runInBand`, `pnpm --filter @multi-agent/types build`, `pnpm --filter server build`, `pnpm --filter web build`, and `graphify update .`.

## Complexity Tracking

No Constitution / Governance Check violations; no exceptions required.
