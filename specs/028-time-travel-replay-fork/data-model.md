# Data Model: Interactive Time-Travel Canvas Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Feature**: `028-time-travel-replay-fork` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

## 1. Shared Domain Types (`packages/types/src/`)

### 1.1 `RunForkLineage` & `Run` Extension

Immutable parent-child lineage persisted in `run.metadata` (JSONB in `studio_runs.metadata` and in-memory `RunStore`) and surfaced as optional typed fields on `Run`:

| Field | Type | Required | Description / Validation |
|---|---|---|---|
| `forkedFromRunId` | `string` | Yes (on forked runs) | Parent run ID from which the checkpoint was cloned; must belong to the same `tenantId` |
| `forkedFromCheckpointId` | `string` | Yes (on forked runs) | Exact persisted LangGraph checkpoint ID cloned for the fork |
| `forkedAtNodeId` | `string` | Yes (on forked runs) | Workflow node ID where forward execution resumed |
| `forkedAtNodeLabel` | `string` | Optional | Human-readable node label captured at fork time for Run Header & Runs History display |
| `forkedAtAttempt` | `number` | Optional | 1-indexed attempt number of `forkedAtNodeId` in the parent run |
| `hasEntryOverride` | `boolean` | Optional | `true` when the operator supplied a validated entry payload override |

**Immutability Rule**: Once a forked child run is created, its `RunForkLineage` fields and its parent run's `Run` record and `RunEvent[]` history are strictly immutable.

---

### 1.2 `RunCheckpointSummary` & `RunCheckpointsResponse`

Server-derived inventory of forkable checkpoints for a specific run (`GET /runs/:runId/checkpoints`):

| Field | Type | Description |
|---|---|---|
| `runId` | `string` | Inspected run ID |
| `forkEligible` | `boolean` | `true` only when `run.status` is `"completed"`, `"failed"`, or `"cancelled"` |
| `ineligibleReason` | `"run_active" \| "workflow_missing" \| "checkpointer_unavailable" \| undefined` | Explains why forking is unavailable at run level |
| `checkpoints` | `RunCheckpointEntry[]` | Ordered list of discovered checkpoints (chronological) |

#### `RunCheckpointEntry`

| Field | Type | Description |
|---|---|---|
| `checkpointId` | `string` | Persisted LangGraph checkpoint identifier |
| `nodeId` | `string` | Scheduled target node ID (`next[0]`) at this checkpoint |
| `nodeLabel` | `string` | Display label from workflow snapshot / live workflow |
| `nodeType` | `WorkflowNodeType` | Node type at the fork boundary |
| `attempt` | `number` | 1-indexed execution attempt of `nodeId` corresponding to this checkpoint |
| `step` | `number` | LangGraph superstep number (`>= 0`) |
| `createdAt` | `string \| undefined` | ISO timestamp of checkpoint capture when available |
| `completedNodeIds` | `string[]` | Upstream nodes already completed and preserved in this checkpoint |
| `compatible` | `boolean` | `true` if checkpoint is compatible with the current saved workflow |
| `incompatibilityReason` | `"workflow_topology_changed" \| "checkpoint_expired" \| "node_removed" \| "node_type_changed" \| "upstream_boundary_changed" \| undefined` | Machine-readable fail-closed reason |
| `incompatibilityMessage` | `string \| undefined` | Plain-language explanation for the operator |
| `entryInputPreview` | `unknown` | Server-redacted, size-bounded preview of `lastValue` / entry input at this checkpoint |

---

### 1.3 `ForkRunRequest` & `ForkRunResponse`

#### `ForkRunRequest` (`POST /runs/:runId/fork`)

| Field | Type | Required | Validation Rules |
|---|---|---|---|
| `nodeId` | `string` | Yes | Non-empty node ID present in current authoritative workflow |
| `checkpointId` | `string` | Optional | Specific checkpoint ID to fork from (required when disambiguating multiple attempts; defaults to latest valid checkpoint for `nodeId` if omitted and unambiguous) |
| `attempt` | `number` | Optional | 1-indexed attempt selector (positive integer) used to resolve checkpoint when `checkpointId` is omitted |
| `entryPayloadOverride` | `unknown` | Optional | When provided, validated against `targetNode.config.contract?.inputSchema` and payload size bounds before checkpoint cloning; must not contain raw credentials (`assertNoCredentials`) |

#### `ForkRunResponse`

| Field | Type | Description |
|---|---|---|
| `runId` | `string` | Newly created immutable child run ID |
| `lineage` | `RunForkLineage` | Persisted fork lineage linking back to parent run, checkpoint, and step |
| `preservedNodeIds` | `string[]` | Upstream completed nodes skipped in the child run |
| `resumedAtNodes` | `string[]` | Entry node(s) where forward execution begins |

#### Fail-Closed Fork Rejection (`409` / `400` `CodedApiError`)

| Code | HTTP Status | Trigger | Recovery Actions Offered |
|---|---|---|---|
| `RUN_NOT_FORKABLE_STATUS` | 409 | Parent run is `queued`, `running`, or `waiting_for_human` | Wait or cancel run |
| `CHECKPOINT_MISSING` | 409 | No persisted checkpoint found for `nodeId` / `checkpointId` | `restart_from_start`, `test_this_step` |
| `CHECKPOINT_EXPIRED` | 409 | Checkpoint pruned or unreadable from checkpointer | `restart_from_start`, `test_this_step` |
| `WORKFLOW_TOPOLOGY_CHANGED` | 409 | Target node removed/changed type, required upstream boundary altered, or scheduled next nodes missing in current saved workflow | `restart_from_start`, `test_this_step` |
| `FORK_ENTRY_CONTRACT_VIOLATION` | 400 | `entryPayloadOverride` fails `NodeContract` schema or payload size bound | Edit override payload and retry |

---

### 1.4 Single-Step Playground Entities (`StepTrialRequest` / `StepTrialResponse`)

#### `StepTrialEffectKind`

```ts
type StepTrialEffectKind =
  | "model_quota"
  | "memory_write"
  | "external_tool"
  | "mcp_tool"
  | "approval_notification"
  | "subgraph_execution";
```

#### `StepTrialRequest` (`POST /runs/step-trial`)

| Field | Type | Required | Validation Rules |
|---|---|---|---|
| `workflowId` | `string` | Yes | Authoritative workflow ID loaded from `StudioStore` for the principal's organization |
| `nodeId` | `string` | Yes | Node ID in the saved workflow; `parallel_split` and `parallel_join` rejected with `UNSUPPORTED_STEP_TRIAL_TYPE` (400) |
| `input` | `unknown` | Yes | Sample text or JSON; validated against node's `inputSchema` / payload size bound before running; must not contain raw credentials |
| `confirmLiveSideEffects` | `boolean` | Optional (`false`) | Must be explicitly `true` to execute any trial with non-empty `requiredEffects` |
| `sourceRunId` | `string` | Optional | Informational reference when input was reused from a recent run (never mutates `sourceRunId`) |

#### `StepTrialResponse`

| Field | Type | Description |
|---|---|---|
| `status` | `"completed" \| "preview" \| "confirmation_required" \| "failed"` | Outcome status of the single-step trial |
| `workflowId` | `string` | Authoritative saved workflow ID |
| `nodeId` | `string` | Tested node ID |
| `nodeType` | `WorkflowNodeType` | Tested node type |
| `durationMs` | `number` | Elapsed execution time in milliseconds (`0` when awaiting confirmation) |
| `requiredEffects` | `StepTrialEffectKind[]` | All side effects / quota impacts detected for this step |
| `disclosure` | `string \| undefined` | Human-readable explanation of what a confirmed live trial will do |
| `confirmed` | `boolean` | Whether live side effects were confirmed for this invocation |
| `output` | `unknown` | Server-redacted, size-bounded single-step output (when `completed`) |
| `preview` | `StepTrialPreview \| undefined` | Deterministic zero-side-effect preview (e.g., Approval request preview, Memory write target preview, Condition decision, Subgraph mapped input preview) |
| `conditionDecision` | `{ branch: string; matchedRule?: string; usedFallback: boolean; targetNodeIds: string[] } \| undefined` | Resolved Condition branch decision without executing downstream branches |
| `llmUsage` | `{ model?: string; promptTokens?: number; completionTokens?: number; totalTokens?: number; durationMs?: number } \| undefined` | Model usage summary for confirmed Agent/Subgraph trials |
| `toolCalls` | `Array<{ toolId?: string; name: string; status: "completed" | "failed"; durationMs?: number; error?: string }> \| undefined` | Tool/MCP call summary for confirmed trials |
| `error` | `string \| undefined` | Human-readable failure or denial reason |
| `errorCode` | `string \| undefined` | Machine-readable error code (e.g., `CONTRACT_VIOLATION`, `QUOTA_EXCEEDED`, `CREDENTIAL_DENIED`, `SUBGRAPH_DEPTH_EXCEEDED`) |
| `contractViolation` | `unknown` | Structured contract diagnostics when input or output violates `NodeContract` |

#### `StepTrialRecentInputResponse` (`GET /runs/step-trial/recent-input`)

| Field | Type | Description |
|---|---|---|
| `available` | `boolean` | Whether a recent recorded input exists for `(workflowId, nodeId)` |
| `sourceRunId` | `string \| undefined` | Most recent accessible run ID where `nodeId` received an input |
| `recordedAt` | `string \| undefined` | ISO timestamp of that recorded input event |
| `input` | `unknown` | Server-redacted, size-bounded input payload ready to edit |

---

## 2. Client Replay & Inspector View Models (`apps/web/src/components/workflow/live/liveCanvas.types.ts`)

### 2.1 `RunReplayState` & `RunReplayIndex`

| Entity / Field | Type | Description |
|---|---|---|
| `cursor` | `number` | Active event prefix length (`0..totalEvents`) |
| `totalEvents` | `number` | Total recorded events currently loaded (`M`) |
| `isFollowingLive` | `boolean` | `true` when tracking real-time updates on an active run; `false` when viewing a historical cursor |
| `isHistorical` | `boolean` | Derived: `totalEvents > 0 && cursor < totalEvents` |
| `isPlaying` | `boolean` | Whether automated time-travel playback is running |
| `playbackSpeed` | `0.5 \| 1 \| 2 \| 4` | Playback speed multiplier (default `1`) |
| `activeEvent` | `RunEvent \| null` | `orderedEvents[cursor - 1] ?? null` |
| `activeNodeId` | `string \| null` | Node associated with `activeEvent` (for graph highlight) |
| `activeEdgeId` | `string \| null` | Edge associated with `activeEvent` when `activeEvent.type === "edge.traversed"` |
| `snapshots` | `Map<number, ProjectionCheckpoint>` | Cached internal projection snapshots every 64 events for `O(1)` amortized scrubbing |

### 2.2 `NodeExecutionAttemptView`

Added as `attempts: NodeExecutionAttemptView[]` on `NodeExecutionView`:

| Field | Type | Description |
|---|---|---|
| `attempt` | `number` | 1-indexed execution iteration (`1, 2, 3, ...`) |
| `status` | `CanvasNodeLiveStatus` | Status of this specific attempt at the active cursor |
| `startEventIndex` | `number` | Index in ordered run events where this attempt started |
| `endEventIndex` | `number` | Index in ordered run events of the latest event in this attempt |
| `startSequence` | `number` | Sequence number of the attempt's opening event |
| `endSequence` | `number` | Sequence number of the attempt's latest event |
| `stepIndex` | `number \| undefined` | Global step counter when this attempt began |
| `startedAt` | `string \| undefined` | ISO start timestamp |
| `completedAt` | `string \| undefined` | ISO completion/failure timestamp |
| `durationMs` | `number \| undefined` | Elapsed duration for this attempt only |
| `input` | `unknown` | Recorded input payload for this specific attempt |
| `streamText` | `string` | Streamed/final output text for this attempt |
| `thinkingAttempt` | `ThinkingAttemptView \| undefined` | Thinking transcript segment(s) scoped to this attempt |
| `toolCalls` | `NodeToolCallView[]` | Tool calls invoked during this attempt only |
| `routingBranch` | `string \| undefined` | Resolved outgoing conditional branch key / decision from this attempt |
| `llmUsage` | `NodeLlmUsageSummary \| undefined` | Token usage & model latency for this attempt only |
| `result` | `NodeResultEnvelope \| undefined` | Structured outcome envelope for this attempt |
| `error` | `string \| undefined` | Failure message for this attempt |
| `contractViolation` | `unknown` | Contract violation details for this attempt |
| `approval` | `ApprovalRequest \| undefined` | Approval request associated with this attempt |
| `events` | `RunEvent[]` | Events belonging exclusively to this attempt |

---

## 3. State Transitions

### 3.1 Replay Auto-Follow State Machine (In-Progress Runs)

```text
[Live Auto-Follow (cursor === M)]
   ├── SSE batch arrives ───────────────► cursor advances to new M (stays Live)
   ├── User scrubs backward / Prev /
   │   Start / clicks earlier span ─────► [Historical View (cursor = N < M, isFollowingLive = false)]
   │                                         ├── SSE batch arrives ──► M increments; cursor stays N; banner shows "Viewing historical step N / M — Return to Live"
   │                                         ├── Play / Next / Drag ─► cursor updates within [0..M]
   │                                         └── Click "Return to Live" or "Jump to End/Live" ──► [Live Auto-Follow (cursor === M)]
   └── Run reaches terminal event ──────► Live stream closes; scrubber remains interactive across [0..M]
```

### 3.2 Single-Step Trial Safety State Machine

```text
[Draft Input Ready]
   ├── Unsaved canvas edits? ──► Warn user: [Save Workflow First] | [Run with Last Saved Settings]
   └── Submit Trial (confirmLiveSideEffects = false)
         ├── Invalid input / NodeContract violation ──► [Failed (contractViolation)] (0 side effects)
         ├── Unsupported node (parallel_split/join) ──► [Rejected (400)] (0 side effects)
         ├── Pure step (condition/input/output/memory:read) ──► [Completed / Preview] (0 side effects)
         └── Effectful step (agent/tool/memory:write/approval/subgraph)
               └──► [Confirmation Required (disclosure + requiredEffects + safe preview)] (0 side effects, 0 model calls)
                      ├── Cancel / Close drawer ──► [Idle] (0 side effects)
                      └── Confirm & Run Live Trial (confirmLiveSideEffects = true)
                            ├── Auth/RBAC/Quota/Credential denied ──► [Failed (visible denial)]
                            ├── Drawer closed mid-flight ──► [Aborted via AbortSignal]
                            └── Execution succeeds/fails ──► [Completed / Failed] (isolated from Runs History)
```

### 3.3 Checkpoint Fork State Machine

```text
[Inspecting Completed / Failed / Cancelled Run]
   └── Select Step / Attempt with Checkpoint → Open "Fork from this step"
         ├── Server validates checkpoint + live workflow topology:
         │     ├── Missing / Expired / Topology Changed ──► [Fail-Closed Error + "Restart from start" / "Test this step"]
         │     └── Valid & Compatible ──► Operator chooses:
         │           (a) Keep checkpoint state + latest saved settings, OR
         │           (b) Override entry payload (validated against NodeContract)
         └── Submit POST /runs/:runId/fork
               ├── Override invalid ──► [400 FORK_ENTRY_CONTRACT_VIOLATION]
               ├── Topology/checkpoint race ──► [409 Fail-Closed]
               └── Valid ──► Clone checkpoint into new child runId
                             • Clear __error__ / __interrupt__
                             • Reset sticky humanApproval if gate is at/downstream of fork
                             • Remap shortTermHistories & prune downstream agentSessions
                             • Inject validated override (if provided)
                             • Emit run.resumed + preserved upstream completion markers
                             • Start forward execution from forkedAtNodeId
                             • Parent run & parent events remain 100% unchanged
```
