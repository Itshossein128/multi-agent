# Interface Contracts: Time-Travel Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Feature**: `028-time-travel-replay-fork` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

## 1. Execution Server HTTP API Contracts (`apps/server/src/api/runs.ts`)

All endpoints below are mounted on the authenticated `/runs` router and protected by `requirePrincipal` + `requireOrganizationContext` (`organizationRoutePermissions.ts` already maps `GET /runs*` → `resources.read` and `POST /runs*` → `runs.execute`). All responses pass through `redact()` and `boundJsonValue()`.

### 1.1 `GET /runs/step-trial/recent-input`

Fetch the most recent redacted input payload recorded for `(workflowId, nodeId)` across runs accessible to the authenticated principal in their organization.

- **Auth / Permission**: Authenticated principal + `resources.read` + tenant isolation.
- **Query Params**:
  - `workflowId` (required, string)
  - `nodeId` (required, string)
- **Response `200 OK`**:
  ```json
  {
    "available": true,
    "sourceRunId": "run_abc123",
    "recordedAt": "2026-12-21T12:00:00.000Z",
    "input": { "topic": "Release checklist" }
  }
  ```
  or when none exists:
  ```json
  { "available": false }
  ```
- **Errors**: `400` missing `workflowId` or `nodeId`; `401` unauthenticated; `403` missing permission; `404` workflow not found in caller's organization.

### 1.2 `POST /runs/step-trial`

Execute a single-step trial (or deterministic preview / confirmation check) authoritatively against the saved `StudioStore` workflow, agent, tool, and contract configuration. Never mutates saved workflows, historical runs, or `RunStore` production history.

- **Auth / Permission**: Authenticated principal + `runs.execute` + organization isolation + credential broker leases + budget/quota enforcement.
- **Request Body**:
  ```json
  {
    "workflowId": "wf_123",
    "nodeId": "node_writer",
    "input": { "brief": "Draft summary" },
    "confirmLiveSideEffects": false,
    "sourceRunId": "run_abc123"
  }
  ```
  - Server ignores any client-supplied workflow, agent, tool, or credential fields (rejects embedded credentials via `assertNoCredentials`).
- **Response `200 OK`** (completed, deterministic preview, or confirmation required):
  ```json
  {
    "status": "confirmation_required",
    "workflowId": "wf_123",
    "nodeId": "node_writer",
    "nodeType": "agent",
    "durationMs": 0,
    "confirmed": false,
    "requiredEffects": ["model_quota", "external_tool"],
    "disclosure": "Running this Agent step will spend model quota and may invoke external tools (search_docs). Confirm to execute a live trial."
  }
  ```
  Example Condition trial (`confirmLiveSideEffects: false` — executes immediately with zero side effects):
  ```json
  {
    "status": "completed",
    "workflowId": "wf_123",
    "nodeId": "node_router",
    "nodeType": "condition",
    "durationMs": 3,
    "confirmed": false,
    "requiredEffects": [],
    "conditionDecision": {
      "branch": "revise",
      "matchedRule": "decision == revise",
      "usedFallback": false,
      "targetNodeIds": ["node_writer"]
    },
    "output": { "branch": "revise", "targetNodeIds": ["node_writer"] }
  }
  ```
  Example Confirmed Agent trial (`confirmLiveSideEffects: true`):
  ```json
  {
    "status": "completed",
    "workflowId": "wf_123",
    "nodeId": "node_writer",
    "nodeType": "agent",
    "durationMs": 1420,
    "confirmed": true,
    "requiredEffects": ["model_quota"],
    "output": { "summary": "Drafted output..." },
    "llmUsage": {
      "model": "gpt-4o-mini",
      "promptTokens": 310,
      "completionTokens": 120,
      "totalTokens": 430,
      "durationMs": 1380
    },
    "toolCalls": []
  }
  ```
- **Errors**:
  - `400` (`UNSUPPORTED_STEP_TRIAL_TYPE`): `parallel_split` or `parallel_join` selected, or malformed request body.
  - `400` (`CONTRACT_VIOLATION`): sample input fails node's declared `NodeContract` (`details: { diagnostics }`).
  - `401` / `403`: unauthenticated, missing `runs.execute`, or memory/credential access denied.
  - `404`: workflow or node not found in caller's organization.
  - `429` / `402` / `403`: budget or quota exceeded (surfaced clearly in response with `errorCode`).
  - Request abort (`AbortSignal`): cancels in-flight trial immediately without side effects to downstream nodes.

### 1.3 `GET /runs/:runId/checkpoints`

Discover persisted checkpoints for a run, mapped to `(nodeId, attempt)` and pre-checked for compatibility against the current authoritative saved workflow.

- **Auth / Permission**: Authenticated principal + `resources.read` + `canAccess(principal, runId, true)`.
- **Response `200 OK`**:
  ```json
  {
    "runId": "run_parent_1",
    "forkEligible": true,
    "checkpoints": [
      {
        "checkpointId": "1ef6a...",
        "nodeId": "node_review",
        "nodeLabel": "Reviewer",
        "nodeType": "agent",
        "attempt": 1,
        "step": 2,
        "createdAt": "2026-12-21T12:01:05.000Z",
        "completedNodeIds": ["node_input", "node_writer"],
        "compatible": true,
        "entryInputPreview": { "draft": "Initial draft..." }
      }
    ]
  }
  ```
- **Errors**: `401` unauthenticated; `404` run not found or inaccessible to tenant.

### 1.4 `POST /runs/:runId/fork`

Create and launch a new immutable child run forked from a specific persisted checkpoint of a completed, failed, or cancelled run.

- **Auth / Permission**: Authenticated principal + `runs.execute` + `canAccess(principal, runId, false)` + organization membership active check (`assertRunActive`) + credential/memory authorization.
- **Request Body**:
  ```json
  {
    "nodeId": "node_review",
    "checkpointId": "1ef6a...",
    "attempt": 1,
    "entryPayloadOverride": { "draft": "Revised draft..." }
  }
  ```
  (`entryPayloadOverride` is optional; omit to keep captured checkpoint state as-is.)
- **Response `202 Accepted`**:
  ```json
  {
    "runId": "run_child_2",
    "lineage": {
      "forkedFromRunId": "run_parent_1",
      "forkedFromCheckpointId": "1ef6a...",
      "forkedAtNodeId": "node_review",
      "forkedAtNodeLabel": "Reviewer",
      "forkedAtAttempt": 1,
      "hasEntryOverride": true
    },
    "preservedNodeIds": ["node_input", "node_writer"],
    "resumedAtNodes": ["node_review"]
  }
  ```
- **Fail-Closed Errors**:
  - `400` (`FORK_ENTRY_CONTRACT_VIOLATION`): `entryPayloadOverride` fails `targetNode` contract or contains credentials (`details: { diagnostics }`).
  - `409` (`RUN_NOT_FORKABLE_STATUS`): parent run is still `queued`, `running`, or `waiting_for_human`.
  - `409` (`CHECKPOINT_MISSING` | `CHECKPOINT_EXPIRED` | `WORKFLOW_TOPOLOGY_CHANGED`): includes `details: { reason, recoveryActions: ["restart_from_start", "test_this_step"] }`.
  - `401` / `403` / `404`: unauthenticated, missing `runs.execute`, cross-tenant access, or workflow deleted.

---

## 2. Shared TypeScript Module Contracts (`packages/types/src/`)

Add `packages/types/src/replayPlaygroundFork.ts` (re-exported from `packages/types/src/index.ts` and `apps/web/src/lib/workflow/types.ts`):

- `RunForkLineage`
- `extractRunForkLineage(run: Pick<Run, "metadata" | "forkedFromRunId" | "forkedFromCheckpointId" | "forkedAtNodeId">): RunForkLineage | null`
- `StepTrialEffectKind`, `StepTrialRequest`, `StepTrialResponse`, `StepTrialPreview`, `StepTrialConditionDecision`, `StepTrialRecentInputResponse`
- `RunCheckpointEntry`, `RunCheckpointsResponse`, `ForkRunRequest`, `ForkRunResponse`, `ForkRejectionCode`
- `STEP_TRIAL_RUNNABLE_NODE_TYPES` (`["agent", "tool", "condition", "memory", "input", "output", "approval", "subgraph"]`)
- `STEP_TRIAL_UNSUPPORTED_NODE_TYPES` (`["parallel_split", "parallel_join"]`)
- `isStepTrialRunnableNodeType(type: WorkflowNodeType): boolean`

---

## 3. Frontend Component, Hook & Service Contracts (`apps/web/src/`)

### 3.1 `runService` Extensions (`apps/web/src/services/runService.ts`)

```ts
getStepTrialRecentInput(workflowId: string, nodeId: string): Promise<StepTrialRecentInputResponse>;
runStepTrial(request: StepTrialRequest, signal?: AbortSignal): Promise<StepTrialResponse>;
getRunCheckpoints(runId: string): Promise<RunCheckpointsResponse>;
forkRun(runId: string, request: ForkRunRequest): Promise<ForkRunResponse>;
```

### 3.2 `runReplayProjection` (`apps/web/src/lib/runReplayProjection.ts`)

```ts
export interface RunReplayIndex {
  orderedEvents: readonly RunEvent[];
  eventIdToIndex: ReadonlyMap<string, number>;
  sequenceToIndex: ReadonlyMap<number, number>;
  projectAt(cursor: number, options?: {
    run?: Run | null;
    approvals?: readonly ApprovalRequest[];
    isHistorical?: boolean;
  }): RunCanvasProjection & {
    activeEvent: RunEvent | null;
    activeNodeId: string | null;
    activeEdgeId: string | null;
  };
}

export function buildRunReplayIndex(events: readonly RunEvent[]): RunReplayIndex;
```

### 3.3 `useRunReplayController` (`apps/web/src/components/workflow/live/useRunReplayController.ts`)

```ts
export type ReplaySpeed = 0.5 | 1 | 2 | 4;

export interface RunReplayController {
  cursor: number;               // 0..totalEvents
  totalEvents: number;
  isFollowingLive: boolean;
  isHistorical: boolean;
  isPlaying: boolean;
  playbackSpeed: ReplaySpeed;
  prefixEvents: readonly RunEvent[];
  projection: RunCanvasProjection;
  activeEvent: RunEvent | null;
  activeNodeId: string | null;
  activeEdgeId: string | null;
  setCursor: (next: number) => void;
  stepPrev: () => void;
  stepNext: () => void;
  jumpToStart: () => void;
  jumpToEndOrLive: () => void;
  togglePlay: () => void;
  setPlaybackSpeed: (speed: ReplaySpeed) => void;
  jumpToEvent: (event: RunEvent) => void;
  jumpToSequence: (sequence: number) => void;
}
```

### 3.4 UI Component Contracts

- **`<TimeTravelScrubber />`**:
  - Props: `controller: RunReplayController`, `runActive: boolean`, `compact?: boolean`, `className?: string`.
  - Controls: Jump to Start, Previous Step, Play/Pause, Next Step, Jump to End/Live, Speed Selector (`0.5x`, `1x`, `2x`, `4x`), Slider (`aria-label="Time-travel replay position"`, `aria-valuemin={0}`, `aria-valuemax={totalEvents}`, `aria-valuenow={cursor}`).
  - Historical Banner (rendered when `runActive && !controller.isFollowingLive`): `"Viewing historical step ${cursor} / ${totalEvents}"` + **Return to Live** button.
  - Keyboard handling on scrubber toolbar: `Space` (play/pause), `ArrowLeft` (prev), `ArrowRight` (next), `Home` (start), `End` (end/live).
- **`<RunExecutionGraph />`**:
  - Props: `definition: WorkflowDefinition`, `agents?: AgentRecord[]`, `tools?: ToolRecord[]`, `projection: RunCanvasProjection`, `selectedNodeId: string | null`, `activeReplayNodeId?: string | null`, `activeReplayEdgeId?: string | null`, `showDataflowOverlay?: boolean`, `onToggleDataflowOverlay?: () => void`, `onSelectNode: (nodeId: string | null) => void`, `className?: string`.
  - Strictly read-only (`nodesDraggable={false}`, `nodesConnectable={false}`, `elementsSelectable={true}`), preserves viewport pan/zoom across `projection` changes.
- **`<ExecutionTimeline />` Additions**:
  - New optional props: `activeEventId?: string | null`, `onJumpToEvent?: (event: RunEvent) => void`.
  - Clicking a Trace Tree span or Event Log row invokes `onJumpToEvent` while continuing to show its detail pane; `activeEventId` highlights the matching span/row visually with accessible `aria-current="step"`.
- **`<NodeExecutionInspector />` Additions**:
  - New optional props: `eventsOverride?: readonly RunEvent[]` (for replay prefix events), `checkpoints?: readonly RunCheckpointEntry[]`, `forkEligible?: boolean`, `onJumpToSequence?: (sequence: number) => void`, `onOpenFork?: (nodeId: string, attempt: number, checkpoint?: RunCheckpointEntry) => void`.
  - Renders **Attempt / Iteration Selector** when `view.attempts.length > 1`, routing output section when present, and **Fork from this step** button when `forkEligible` is `true` (showing disabled/fail-closed hint if checkpoint is missing/incompatible, or opening `<ForkFromCheckpointDialog />`).
- **`<StepPlaygroundDrawer />`**:
  - Props: `open: boolean`, `workflowId: string`, `node: WorkflowNode`, `isWorkflowDirty: boolean`, `onSaveWorkflow: () => Promise<void>`, `onClose: () => void`.
- **`<ForkFromCheckpointDialog />`**:
  - Props: `open: boolean`, `run: Run`, `node: WorkflowNode`, `attempt: number`, `checkpoint?: RunCheckpointEntry`, `onClose: () => void`, `onForked: (response: ForkRunResponse) => void`, `onRestartFromStart: () => void`, `onTestThisStep: (nodeId: string) => void`.
