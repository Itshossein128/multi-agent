# Phase 0 Research & Architectural Decisions: Time-Travel Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Feature**: `028-time-travel-replay-fork` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

## Decision 1: Indexed Snapshot-Based Event-Prefix Projection for 1,000+ Event Scrubbing

- **Decision**: Introduce a memoized `RunReplayIndex` (`apps/web/src/lib/runReplayProjection.ts`) that sorts/validates monotonic `RunEvent` ordering once per `(runId, events.length)` and caches periodic `RunCanvasProjection` checkpoints every `SNAPSHOT_STRIDE = 64` events. Projecting to any cursor `k` (`0..events.length`) restores the nearest snapshot at `floor(k / 64) * 64` and folds at most 63 events forward.
- **Rationale**:
  - Calling the existing `projectRunCanvas()` from scratch on every slider drag tick performs `O(N log N)` sorting plus `O(N)` scanning on every frame, which degrades noticeably at 1,000–5,000+ events.
  - Periodic snapshots reduce every scrub tick to `O(64)` constant time (`< 2 ms` on 5,000 events) while keeping memory bounded (`N / 64` small maps).
  - Crucially, when `isHistorical === true` (cursor `< events.length`), the projection MUST NOT apply the live run's terminal/current `run.status === "waiting_for_human"` or live `approvals` snapshot unconditionally—instead, `waiting_human` and `runActive` are derived strictly from events within `events.slice(0, k)` (including `human_approval.requested` / `human_approval.resolved` / `run.paused` / terminal run events).
- **Alternatives Considered**:
  - *Re-running `projectRunCanvas(events.slice(0, k))` on every tick*: Simple but `O(N log N)` per frame; risks dropping below 100 ms target on 1,000+ event traces.
  - *Storing a full projection snapshot for every single event*: `O(1)` lookup, but `O(N * V)` memory overhead on large runs with many nodes.

## Decision 2: Unified Read-Only Visual Execution Graph Shared by Live Canvas & Run Detail

- **Decision**: Extract a focused, reusable read-only `<RunExecutionGraph />` component (`apps/web/src/components/runs/RunExecutionGraph.tsx`) built on `@xyflow/react`, reusing the exact `workflowNodeTypes`, `workflowEdgeTypes`, `DataflowOverlayLayer`, `DataflowLegend`, and `edgeLiveStyle` already used by `FlowCanvas.tsx`. Mount `<RunExecutionGraph />` inside `/runs/[runId]` (`page.tsx`) as the default **Graph** view alongside a segmented toggle to the preserved **List** view (`RuntimeGraphList`).
- **Rationale**:
  - Operators see identical visual semantics (node chrome, active tool indicators, loop iteration pills, traversed/loop back-edges, contract pills, and Dataflow & State overlay) whether inspecting `/org?runId=...` or `/runs/[runId]`.
  - Keeping the React Flow instance mounted across scrubber updates (updating only `rfNodes` / `rfEdges` `data` via memoized selectors, calling `fitView` only on initial definition mount) guarantees zero remounts and zero viewport pan/zoom resets while scrubbing.
  - Preserving the existing filterable card grid + edge list behind a **Graph | List** toggle satisfies quick filtering and screen-reader accessibility requirements (FR-002).
- **Alternatives Considered**:
  - *Rendering the full `FlowCanvas` directly inside `/runs/[runId]`*: `FlowCanvas` is tightly coupled to `useWorkflowStore` Design-mode mutations, drag-and-drop handlers, and starter templates. A dedicated read-only `<RunExecutionGraph />` avoids side effects on Design-mode store state while sharing 100% of visual node/edge/overlay components.
  - *Custom SVG graph on Run Detail*: Would diverge visually from the Studio Canvas, lack pan/zoom/minimap controls, and break Dataflow Overlay compatibility.

## Decision 3: Bi-Directional Timeline & Scrubber Controller (`useRunReplayController`)

- **Decision**: Create a shared hook `useRunReplayController` (`apps/web/src/components/workflow/live/useRunReplayController.ts`) and shared `<TimeTravelScrubber />` bar (`apps/web/src/components/workflow/live/TimeTravelScrubber.tsx`) mounted on both `WorkflowEditor` (Live Mode) and `/runs/[runId]` (`RunPage`). Extend `ExecutionTimeline` with optional `activeEventId?: string | null` and `onJumpToEvent?: (event: RunEvent) => void` props.
- **Rationale**:
  - Centralizing live auto-follow (`isFollowingLive`), historical cursor (`cursor: 0..events.length`), playback timer (`0.5x | 1x | 2x | 4x`), keyboard shortcuts (`Space`, `ArrowLeft`, `ArrowRight`, `Home`, `End`), and the `"Viewing historical step N / M — Return to Live"` banner prevents subtle state divergence between `/org?runId=...` and `/runs/[runId]`.
  - Clicking a Trace Tree span calls `onJumpToEvent(span.representativeEvent)` (jumping cursor to that span's index and selecting `span.nodeId`); clicking an Event Log row jumps cursor to that exact event and highlights its `nodeId` or `payload.edgeId`; scrubbing updates `activeEventId` so `ExecutionTimeline` highlights the matching span and event row.
  - For active runs (`queued`, `running`, `waiting_for_human`), `isFollowingLive` starts `true` so incoming SSE batches advance automatically; scrubbing backward sets `isFollowingLive = false` and pins `cursor = N` while `M` continues growing live.
- **Alternatives Considered**:
  - *Storing scrubber state inside `useRunStore`*: Would work, but keeping replay controller state scoped per view instance (keyed by `runId`) avoids polluting `useRunStore` selectors used by non-replay consumers and resets cleanly when switching runs.

## Decision 4: Per-Attempt Partitioning in `buildNodeExecutionView` & `NodeExecutionInspector`

- **Decision**: Extend `NodeExecutionView` (`liveCanvas.types.ts`) and `buildNodeExecutionView` (`runCanvasProjection.ts`) to partition a node's recorded events into an ordered `attempts: NodeExecutionAttemptView[]` array (1-indexed) whenever `node.started` or `node.retrying` starts a new invocation (or when a `node.loop_iteration` starts a new pass without an explicit preceding `node.started`). Keep top-level `NodeExecutionView` fields populated from the active/selected attempt for full backward compatibility.
- **Rationale**:
  - Currently `buildNodeExecutionView` overwrites `completedAt`, `error`, `contractViolation`, and `result` on every `node.started`/`node.retrying` while concatenating `streamText` and `toolCalls` across iterations.
  - Partitioning per attempt preserves each attempt's exact `input`, `thinkingAttempt` (aligned with `projectThinkingAttempts`), `toolCalls`, `routingBranch` (extracted from `edge.traversed` / `node.completed` routing payloads), `result`, `llmUsage`, `durationMs`, `error`, and `contractViolation`.
  - In `NodeExecutionInspector`, when `attempts.length > 1`, render an accessible **Attempt / Iteration Selector** (`Attempt 1`, `Attempt 2`, ...). By default it tracks the latest attempt present in the current replay prefix; operators can freely switch attempts to compare Attempt 1 vs. Attempt 2 and jump the timeline cursor to any attempt's boundary.
- **Alternatives Considered**:
  - *Adding a separate API endpoint for per-attempt data*: Unnecessary because all ordered `RunEvent` records are already loaded in the browser; pure client projection also ensures scrubbing mid-run stays strictly synchronized with the active event prefix.

## Decision 5: Authoritative, Request-Scoped Single-Step Playground (`StepTrialService`)

- **Decision**: Implement `StepTrialService` (`apps/server/src/runtime/stepTrialService.ts`) exposed via two endpoints on the authenticated `/runs` router:
  - `GET /runs/step-trial/recent-input?workflowId=...&nodeId=...` (`resources.read`)
  - `POST /runs/step-trial` (`runs.execute`)
  Single-step trials execute strictly against authoritative saved `StudioStore` records (`workflow`, `agents`, `tools`) using existing `RunExecutor` dependencies (`agentRuntime` wrapped by `BudgetedAgentRuntime`, `toolRuntime`, `workflowMemory`, `createStudioSubgraphRunner`), tied to the HTTP request's `AbortSignal`, and **never** insert records into `RunStore` / `studio_runs`.
- **Rationale**:
  - Because `/runs/*` routes already pass through `requireOrganizationContext` (`runs.execute` for `POST`, `resources.read` for `GET`), placing step trials under `/runs/step-trial` automatically enforces organization context, RBAC (`runs.execute`), and RLS with zero auth-gap risk.
  - Request-scoped execution with `AbortSignal` ensures closing the trial drawer cancels in-flight execution immediately and guarantees trials NEVER appear in Runs History as normal completed production workflow runs (FR-018, FR-019).
  - Never accepting workflow/agent/tool definitions or credentials in the request body preserves server authority (FR-027); when the editor has unsaved edits (`isDirty`), the UI explicitly warns the designer and offers **Save Workflow First** or **Run with Last Saved Settings** (FR-011).
  - **Two-stage safety gate**: Every `POST /runs/step-trial` first runs `classifyStepTrialEffects(node, workflow, agents, tools)`:
    - Pure/read-only steps (`condition`, `input`, `output`, `memory[read]`) require zero confirmation and return immediate authoritative results (Condition runs `resolveBranchRoute` without executing any downstream branch).
    - Effectful steps (`agent` → `model_quota` + optional `memory_write`/`external_tool`; `tool` → `external_tool`/`mcp_tool`; `memory[write|read_write]` → `memory_write`; `approval` → `approval_notification`; `subgraph` → recursively aggregated child effects):
      - When `confirmLiveSideEffects !== true`, perform **zero** model calls, **zero** memory writes, **zero** tool/MCP calls, and **zero** approval notifications, returning `{ status: "confirmation_required", requiredEffects, disclosure, preview }` (where `preview` shows deterministic approval request details, target memory write `(memoryType, key)`, or mapped subgraph input).
      - When `confirmLiveSideEffects === true`, execute authoritatively under full credential leasing (`credentialPrincipal`), `memoryAccess`, budget/quota enforcement (`BudgetedAgentRuntime`), `NodeContract` validation, and `redact()` + `boundJsonValue()` output sanitization.
  - Structural fan-out/join nodes (`parallel_split`, `parallel_join`) return HTTP 400 with code `UNSUPPORTED_STEP_TRIAL_TYPE` directing designers to test steps inside a branch.
- **Alternatives Considered**:
  - *Reusing `startAgentTest()` / creating a `Run` row with `metadata.kind = "step-trial"`*: Rejected because `RunStore.list()` returns all runs in `studio_runs`, risking trials leaking into Runs History, and `startAgentTest()` does not cover `tool`, `condition`, `memory`, `input`, `output`, `approval`, or `subgraph` nodes.
  - *Evaluating Condition / Input / Output trials only in the browser*: Rejected because FR-011 and FR-027 require authoritative server execution against saved configuration and consistent server-side contract enforcement.

## Decision 6: Arbitrary-Checkpoint Discovery & Fail-Closed Forking (`cloneCheckpointForFork`)

- **Decision**: Extend `apps/server/src/runtime/checkpointResume.ts` with `listForkableCheckpoints()` and `cloneCheckpointForFork()`, exposed via:
  - `GET /runs/:runId/checkpoints` (`resources.read`, owner or `runs.read_all` in org)
  - `POST /runs/:runId/fork` (`runs.execute`, owner/authorized in org, only on `completed | failed | cancelled` runs)
  Persist fork lineage in both typed `Run` properties (`forkedFromRunId`, `forkedFromCheckpointId`, `forkedAtNodeId`) and `run.metadata` (`forkedFromRunId`, `forkedFromCheckpointId`, `forkedAtNodeId`, `forkedAtNodeLabel`, `forkedAtAttempt`, `hasEntryOverride`).
- **Rationale**:
  - LangGraph's `BaseCheckpointSaver` (`MemorySaver` and `PostgresSaver`) already persists every superstep checkpoint and supports `checkpointer.list({ configurable: { thread_id: sourceRunId } })`. Inspecting each checkpoint against the parent run's compiled workflow snapshot maps every persisted checkpoint directly to `(nodeId, attempt, step, completedNodeIds, entryInputPreview)`.
  - **Fail-closed topology validation**: Before cloning, compare the parent `workflowSnapshot` against the latest authoritative `StudioStore` workflow:
    1. Reject with `CHECKPOINT_MISSING` / `CHECKPOINT_EXPIRED` (HTTP 409) if the checkpoint ID is missing, pruned, or does not schedule `nodeId`.
    2. Reject with `WORKFLOW_TOPOLOGY_CHANGED` (HTTP 409) if `nodeId` was deleted or changed `type`, if any scheduled `nextNodes` no longer exist, if `nodeId`'s required upstream `nodeResultIds` were removed/made unreachable, or if incoming edge topology to `nodeId` changed in a way that invalidates the captured checkpoint boundary.
    3. Allow non-structural edits (updated `taskInstruction`, `activeTools`, `modelSettingsOverride`, `agent` systemPrompt/model, `condition` rules, tool settings) so operators can fix bugs and fork forward immediately.
  - **Strict approval gate & isolation safety on fork**:
    - Always drop `__error__` and `__interrupt__` pending writes.
    - If `clonedChannelValues.approvedGateNodeId` is NOT strictly inside `completedNodeOutcomes` (i.e. an approval gate lies at or downstream of the fork point), reset `humanApproval = undefined` and `approvedGateNodeId = undefined` so downstream/at-fork approval gates are **never** bypassed (FR-023, FR-025).
    - Remap `shortTermHistories` keys from `sourceRunId` to `targetRunId` via `remapShortTermHistoriesRunId` and prune `agentSessions` for `nodeId` and non-completed downstream nodes so forked turns start cleanly without stale post-fork CLI session IDs.
    - If `entryPayloadOverride` is supplied, validate it authoritatively against `targetNode`'s declared `NodeContract` (`inputSchema`, payload size bound) before cloning; reject with HTTP 400 + structured diagnostics if invalid; when valid, inject into `clonedChannelValues.lastValue` (and `clonedChannelValues.input` when forking at an input/root boundary).
  - **Zero-migration durable lineage**: `studio_runs.metadata` JSONB is already persisted by `PostgresRunStore` and returned (redacted) by `GET /runs` and `GET /runs/:runId`. Mirroring `forkedFromRunId`, `forkedFromCheckpointId`, and `forkedAtNodeId` onto top-level `Run` properties when hydrating/serving provides strongly-typed access with zero breaking database migrations.
- **Alternatives Considered**:
  - *Creating a separate `run_forks` SQL table*: Adds migration and RLS overhead for 3 immutable foreign-reference fields that naturally belong on the run record and are already queried on every `GET /runs` list render.
  - *Mutating or re-opening the parent run in place*: Explicitly prohibited (Out of Scope & FR-021: parent runs and their event logs must remain completely immutable).

## Decision 7: Secret Redaction, Payload Bounds, Theme Parity & Dataflow Overlay Compatibility

- **Decision**: Route every new server response (`GET /runs/step-trial/recent-input`, `POST /runs/step-trial`, `GET /runs/:runId/checkpoints`, and forked run metadata/events) through the existing `redact()` (`apps/server/src/adapters/langGraphEventAdapter.ts`) and `boundJsonValue()` (`src/runtime/boundedValue.ts`). Style all new UI components using theme-aware Tailwind classes + `globals.css` tokens supporting both Light and Dark Studio themes, and mount `<DataflowOverlayLayer />` + `<DataflowLegend />` seamlessly inside `<RunExecutionGraph />` as well as `FlowCanvas`.
- **Rationale**: Reusing the exact server-side redaction and payload-bounding pipeline guarantees zero secret leakage and prevents oversized checkpoint states or trial results from bloating HTTP responses or freezing browser rendering.
- **Alternatives Considered**: Client-side-only redaction (rejected — violates FR-028 because secrets must never cross the network to the browser).
