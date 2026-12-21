# Feature Specification: Interactive Time-Travel Canvas Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration

**Feature Branch**: `028-time-travel-replay-fork`

**Created**: 2026-12-21

**Status**: Draft

**Input**: User description: "Interactive Time-Travel Canvas Replay, Single-Step Playground, and Checkpoint-Forked Run Iteration: (1) Time-Travel Replay Scrubber bar and read-only interactive visual execution graph on both the Live Run canvas and Run Detail view (preserving a toggleable compact list view), bi-directional synchronization with the Execution Timeline (Trace Tree and Event Log), an Attempt/Iteration Selector inside the Step Execution Inspector for cyclic runs, and Live auto-follow with a clear historical-view banner for in-progress runs; (2) 'Test This Step' single-node trial drawer/panel from the canvas (subsuming draft 021-step-playground) with hand-entered or recent-run reused inputs, authoritative saved-setting execution with unsaved-edit warnings, structured results/routing/diagnostics, and strict side-effect and quota confirmation gates; (3) 'Fork & Replay from Checkpoint' creating immutable child runs from valid persisted checkpoints with latest saved settings or contract-validated entry payload overrides, fail-closed topology/checkpoint validation, full approval and authorization enforcement, and visible fork lineage in the Run header and Runs History."

---

## Overview & Scope Boundaries

### Problem Statement

Multi-Agent Studio already records ordered run event histories, execution checkpoints, and workflow, agent, and tool snapshots, yet diagnosing failures and iterating on multi-agent workflows remains slow and fragmented:

1. **No interactive visual graph on the Run Detail view**: Operators inspecting a completed or failed run currently see a flat card grid and text list of connections instead of the interactive workflow topology with traversed paths and loop back-edges.
2. **Collapsed final state hides loop history**: On the live workflow canvas, all recorded events are collapsed into a single final state. In cyclic patterns (such as evaluator-optimizer loops, hierarchical supervisors, and autonomous swarms), later iterations overwrite earlier ones in the Step Execution Inspector, making it difficult to trace why an earlier attempt failed, how a condition routed, or what changed on the next iteration.
3. **Slow, costly single-step iteration**: Testing a single step in a multi-stage workflow requires re-running the entire workflow from the beginning—spending model quota, worker execution time, and re-triggering earlier human approval gates—while testing a base agent in the Agent Registry evaluates it in isolation without workflow-level step instructions, active tool filters, model overrides, step contracts, or real upstream payloads.

### In Scope

1. **Interactive Time-Travel Canvas Replay & Unified Run Graph**:
   - A Time-Travel Replay Scrubber bar (Play/Pause, Previous/Next step, Jump to Start, Jump to End/Live, playback speed selector, and draggable step/sequence slider) available on both the Live Run canvas and the Run Detail view.
   - An embedded, read-only interactive visual execution graph on the Run Detail view (preserving a toggleable compact list view for quick filtering and accessibility) showing topology, traversed paths, loop back-edges, and live or replayed telemetry alongside the Execution Timeline.
   - Event-prefix graph projection so scrubbing replays step statuses, traversed edges, active tool indicators, loop iteration counters, token totals, and elapsed step timing exactly as they occurred at that moment.
   - Bi-directional synchronization between the Execution Timeline (Trace Tree spans and Event Log rows) and the visual graph.
   - An **Attempt / Iteration Selector** inside the Step Execution Inspector for steps that ran multiple times in a run, preserving every attempt's input, thinking transcript, tool calls, routing output, timing, and errors.
   - Live auto-follow by default on in-progress runs, pausing auto-follow when scrubbing backward and displaying a clear **"Viewing historical step N / M — Return to Live"** indicator.
2. **"Test This Step" Single-Step Playground from the Canvas** *(implements and subsumes draft feature `021-step-playground`)*:
   - Selecting any runnable step on the canvas (Agent, Tool, Condition, Memory, Input, Output, Approval, or Nested Workflow / Subgraph) to open a **Test This Step** trial panel without executing downstream steps or modifying the saved workflow.
   - Supporting both hand-entered sample text or JSON (prefilled from the step's input contract or sample when available) and one-click reuse of a recent run's recorded input for that step (editable without mutating the historical run).
   - Executing trials authoritatively against saved step, agent, tool, and contract settings, with a clear warning when unsaved canvas edits exist.
   - Showing the step result, resolved Condition branch decision (without executing target branches), structured error or contract violation diagnostics, elapsed time, and token/tool summary.
   - Strict side-effect and quota safety gates requiring explicit user confirmation before any trial that spends model quota, writes memory, calls a mutating/external tool or MCP server, or raises an approval notification, while unconfirmed trials cause zero side effects and show deterministic previews where applicable.
3. **"Fork & Replay from Checkpoint" (Forward Run Iteration)**:
   - Allowing authorized operators inspecting a completed, failed, or cancelled run to choose **Fork from this step** on any step or attempt with a valid persisted checkpoint (from the Time-Travel Canvas / Step Execution Inspector and the Run Detail view).
   - Creating a new, immutable child run linked to its parent run via lineage metadata while leaving the original run and its event log completely unchanged.
   - Allowing the operator before launch to either keep the captured upstream checkpoint state and apply the latest saved workflow, agent, and tool settings, or optionally supply an overridden input/state payload for the forked entry step (validated against any declared step contract).
   - Skipping already-completed upstream steps while resuming forward execution from the chosen step and enforcing all approval gates, contracts, recursion guards, and policies at or downstream of the fork point.
   - Failing closed with a clear explanation and actionable recovery choices (**Restart from start** or **Test this step**) whenever the checkpoint is missing, expired, or incompatible with workflow topology changes around the fork boundary.
   - Displaying fork lineage clearly in the Run header and Runs History with navigation back to the parent run.

### Out of Scope

- Mutating or deleting historical run events, or overwriting an existing run in place.
- Automated batch evaluation suites, dataset runners, or multi-run A/B comparison matrices (handled by a separate evaluation capability).
- Allowing browser-supplied workflow, agent, or tool definitions or credentials to bypass authoritative server-side configuration loading and credential broker controls.
- Executing single-step trials directly on structural fan-out/join control steps (parallel split and parallel join) independently of the steps inside their branches.
- Bypassing human approval gates located at or downstream of a fork point.
- Editing and saving workflow definitions from inside the step trial panel or Run Detail replay view (the normal workflow editor remains the single authoring and save path).

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Time-Travel Replay on the Unified Visual Run Graph (Priority: P1)

An operator opens a multi-step workflow run—either in the Run Detail view or on the Live Run canvas—to understand how execution unfolded over time. On the Run Detail view, instead of a flat card list alone, the operator immediately sees the interactive read-only visual execution graph alongside the Execution Timeline, showing the real workflow topology, traversed connections, loop back-edges, and step telemetry, with a one-click toggle to switch to the compact list view for fast filtering or screen-reader review.

Using the Time-Travel Replay Scrubber bar (Play/Pause, Previous/Next step, Jump to Start, Jump to End/Live, playback speed selector, and draggable step slider), the operator steps backward and forward through the run's history. At every scrubber position, the visual graph accurately reflects the state of the run at that exact moment—showing which steps were pending, running, succeeded, or failed, which edges had been traversed so far, which tools were active, current loop counts, cumulative token totals, and elapsed step durations. Clicking any span in the Trace Tree or any row in the Event Log immediately jumps the scrubber to that moment and highlights the corresponding step or edge on the graph; conversely, scrubbing or playing updates the active highlight in the Execution Timeline.

When watching an in-progress run, the view follows Live execution automatically. The moment the operator scrubs backward to inspect an earlier step, live auto-follow pauses and a prominent **"Viewing historical step N / M — Return to Live"** banner appears so historical state is never mistaken for current live execution. Clicking **Return to Live** (or **Jump to End/Live**) snaps back to real-time updates.

**Why this priority**: Unified visual graph inspection and chronological replay eliminate the core blind spot in debugging multi-agent workflows, especially when runs branch, loop, or fail partway through. This story delivers immediate standalone observability value even before single-step testing or forking.

**Independent Test**: Open a completed cyclic run in the Run Detail view and on the Live Run canvas. Verify the interactive visual graph renders alongside the Execution Timeline and can toggle to the compact list view. Scrub across start, middle, loop iteration, and end positions using slider drag, Previous/Next, Play/Pause, speed selector, and Jump to Start/End; confirm step statuses, traversed edges, active tools, loop counters, token totals, and timings match the event prefix at each cursor. Click Trace Tree spans and Event Log rows to confirm bi-directional jump and highlight sync. Repeat on an in-progress run to confirm live auto-follow pauses on backward scrub, displays the historical banner, and resumes live tracking upon clicking Return to Live.

**Acceptance Scenarios**:

1. **Given** an operator opens a run in the Run Detail view, **When** the page loads, **Then** an interactive read-only visual execution graph displays the workflow topology, traversed edges, loop back-edges, and telemetry alongside the Execution Timeline, and a toggle allows switching to and from the compact list view without losing the current timeline position.
2. **Given** a run with multiple recorded events is open in either the Live Run canvas or the Run Detail view, **When** the operator drags the Time-Travel Scrubber slider, clicks Previous/Next step, clicks Jump to Start or Jump to End, or plays at a selected playback speed, **Then** the visual graph updates strictly from events up to the active cursor—replaying step statuses, traversed edges, active tool indicators, loop iteration counters, token totals, and elapsed step timing as they stood at that moment.
3. **Given** the operator clicks a Trace Tree span or an Event Log row in the Execution Timeline, **When** the selection occurs, **Then** the Time-Travel Scrubber jumps to that exact sequence point and the corresponding step or traversed edge is highlighted on the visual graph.
4. **Given** the operator scrubs or plays through the run using the Time-Travel Scrubber, **When** the active cursor advances or rewinds, **Then** the corresponding span and event row in the Execution Timeline update their active highlight to stay synchronized.
5. **Given** an operator is viewing an in-progress run in Live mode, **When** new events arrive and the operator has not scrubbed backward, **Then** the canvas and scrubber automatically follow the latest Live state.
6. **Given** an operator is viewing an in-progress run and scrubs backward to an earlier step, **When** new live events continue arriving in the background, **Then** live auto-follow remains paused at the selected historical step, the total step count updates while the cursor stays pinned, a clear **"Viewing historical step N / M — Return to Live"** indicator is shown, and clicking **Return to Live** resumes real-time live following.

---

### User Story 2 - Inspect Individual Loop Attempts Without Losing History (Priority: P1)

An operator investigates a cyclic workflow (such as an evaluator-optimizer loop, hierarchical supervisor, or autonomous swarm) in which a Writer or Reviewer step ran three times before completing or hitting a recursion guard. When the operator selects that step in the Step Execution Inspector, an **Attempt / Iteration Selector** (for example, `Attempt 1`, `Attempt 2`, `Attempt 3`) appears because the step executed more than once during the run.

Selecting `Attempt 1` displays Attempt 1's exact input payload, thinking transcript, tool calls, routing output, elapsed timing, and any errors or contract violations—completely intact despite Attempts 2 and 3 having run later. Switching to `Attempt 2` shows how the input, reasoning, tool calls, and output changed on the retry. When the operator scrubs the Time-Travel Scrubber to an earlier point in the run, the Step Execution Inspector reflects the attempt active at that cursor position, while still letting the operator inspect any attempt that had occurred up to that point (or all attempts when reviewing the completed run).

**Why this priority**: Multi-agent workflows rely heavily on iterative critique, supervisor delegation, and retries. Losing earlier attempts when a later attempt overwrites the inspector makes root-cause analysis impossible; preserving per-attempt telemetry makes cyclic workflows debuggable on their own.

**Independent Test**: Open a completed run where at least one step executed 3 times (for instance, Attempt 1 failed or was rejected by a Condition step, Attempt 2 called a tool and revised output, Attempt 3 passed). Select the repeated step and verify the Attempt Selector lists all 3 attempts. Switch between Attempt 1, Attempt 2, and Attempt 3 and confirm each displays its own distinct input, thinking transcript, tool calls, routing output, timing, and errors. Scrub to Attempt 1's timestamp and confirm the inspector aligns to Attempt 1.

**Acceptance Scenarios**:

1. **Given** a run in which a step executed multiple times, **When** the operator selects that step in the Step Execution Inspector, **Then** an **Attempt / Iteration Selector** lists each recorded attempt in execution order (e.g., Attempt 1, Attempt 2, Attempt 3).
2. **Given** the Attempt Selector is visible for a multi-attempt step, **When** the operator selects any earlier attempt, **Then** the inspector displays that specific attempt's input payload, thinking transcript, tool calls, routing output, elapsed timing, and error details without overwriting or mixing data from later attempts.
3. **Given** a step executed only once during a run, **When** the operator selects that step in the Step Execution Inspector, **Then** the inspector displays that execution cleanly without unnecessary multi-attempt switching clutter.
4. **Given** the operator scrubs the Time-Travel Scrubber to a point during Attempt 2 of a 3-attempt step, **When** the step is inspected at that cursor, **Then** the inspector aligns to Attempt 2 as the active attempt at that point in time and reflects only telemetry recorded up to the active cursor.

---

### User Story 3 - Test a Single Workflow Step Safely from the Canvas ("Test This Step") (Priority: P1)

A workflow designer wants to verify or tune a single step on the canvas—such as an Agent step with custom instructions and restricted tools, a Condition step's routing logic, a Tool step, a Memory step, an Input/Output contract step, an Approval step, or a Nested Workflow (Subgraph) step—without running the whole workflow or modifying the saved graph.

The designer selects the step and clicks **Test This Step**, opening a focused single-step trial panel. They can either type or edit sample text/JSON (prefilled from the step's declared input contract or sample when available) or click once to load the recorded input payload that the step received in a recent run—editing that payload freely without touching the historical run. If the step has unsaved edits on the canvas, the panel warns clearly and prompts the designer either to save their workflow changes first or to run the trial against the last saved settings.

Before running any trial that would spend model quota, write memory, invoke a mutating/external tool or MCP server, or send an approval notification, the trial panel clearly discloses the exact side effects or quota usage and requires an explicit live-trial confirmation. Without confirmation, zero model calls, zero memory writes, zero external tool effects, and zero approval notifications happen—and deterministic steps (such as Condition routing evaluation or Approval request preview) immediately show a safe preview without side effects. Once confirmed, the live trial runs authoritatively using the saved step, agent, tool, and contract configuration under full authentication, tenant isolation, run-execution permission, credential broker leasing, and quota checks. The panel shows the single-step output, resolved Condition branch decision (without running target branches), structured error or contract violation diagnostics, elapsed time, and token/tool summary. No downstream steps run, the saved workflow remains untouched, and the trial never appears in production Runs History as a normal completed workflow run.

**Why this priority**: Single-step testing is the fastest way to tighten the authoring feedback loop while preventing wasted quota and accidental external mutations. It directly subsumes draft feature `021-step-playground` and integrates it with recorded run inputs.

**Independent Test**: On a saved workflow, open **Test This Step** on (a) a Condition step and confirm deterministic branch resolution with zero downstream execution; (b) a side-effecting Memory write, external Tool, or Approval step and confirm unconfirmed runs perform zero writes/calls/notifications (showing a safe preview where applicable); (c) an Agent step with workflow-level instructions and restricted tools, load a recent run's input, modify one field, explicitly confirm the live trial, and verify the result, elapsed time, and token/tool summary reflect the workflow step's authoritative saved configuration while the saved workflow, historical run, and production Runs History remain unchanged.

**Acceptance Scenarios**:

1. **Given** a designer selects a runnable step on the canvas (Agent, Tool, Condition, Memory, Input, Output, Approval, or Subgraph), **When** they choose **Test This Step**, **Then** a single-step trial panel opens allowing them to enter sample text or JSON (prefilled from the step's input contract or sample when available) without modifying the saved workflow.
2. **Given** the selected step has a recorded input from a recent run, **When** the designer clicks to reuse that recent input in the trial panel, **Then** the recorded input loads into the editor where it can be modified before running, and running the trial leaves the historical run completely unchanged.
3. **Given** the selected step has unsaved edits in the workflow editor, **When** the designer opens or runs **Test This Step**, **Then** the panel clearly warns that unsaved edits are not included automatically and prompts the designer either to save first or to proceed using the last saved settings.
4. **Given** a step whose live execution would spend model quota, write memory, invoke a mutating/external tool or MCP server, or raise an approval notification, **When** the designer runs a trial without confirming a live trial, **Then** zero model calls, zero memory writes, zero external tool effects, and zero approval notifications occur; where deterministic preview is applicable (such as Condition routing or Approval request preview), the preview is displayed safely.
5. **Given** the designer explicitly confirms a live trial for a side-effecting or model-backed step, **When** the trial executes, **Then** it runs authoritatively on the server under full authentication, organization isolation, run-execution authorization, credential broker leasing, and budget/quota checks, displaying the single-step output, structured errors or contract violation diagnostics, elapsed time, and token/tool summary—or surfacing any permission, credential, or quota denial clearly without bypassing controls.
6. **Given** a Condition step trial finishes, **When** the result is displayed, **Then** the panel shows the resolved branch decision (and matched rule/value or fallback) without executing any downstream branch steps.
7. **Given** any single-step trial completes (preview or confirmed live trial), **When** the designer inspects the workflow and Runs History afterward, **Then** zero downstream steps executed, the saved workflow graph and settings are unchanged, and the trial does not appear as a normal completed production workflow run.

---

### User Story 4 - Fork & Replay a Workflow Forward from a Persisted Checkpoint (Priority: P2)

An authorized operator inspects a completed, failed, or cancelled multi-stage run where Steps 1–3 succeeded (having already passed an expensive research stage and an early human approval gate), and Step 4 failed due to a prompt flaw or malformed input. After fixing Step 4's prompt, active tools, or model settings in the workflow editor (or wanting to try a corrected input payload at Step 4), the operator opens Step 4 in the Time-Travel Canvas / Step Execution Inspector or the Run Detail view and selects **Fork from this step**.

A fork confirmation dialog shows the parent run, selected step/attempt, and checkpoint availability, and lets the operator choose between:
- **Use captured checkpoint state with latest saved settings**: preserve all completed upstream outcomes from Steps 1–3 and execute from Step 4 forward using the latest saved workflow, agent, and tool settings.
- **Override entry input/state payload**: optionally edit the entry input/state payload for Step 4 before launching (validated authoritatively against any declared step contract before execution starts).

When launched, Studio creates a brand-new, immutable child run linked to the parent run via lineage metadata, leaving the original run and its event log completely unchanged. The child run skips re-executing Steps 1–3 (carrying forward their recorded outcomes from the checkpoint) and resumes execution from Step 4 onward—strictly enforcing any approval gates, contracts, recursion guards, and policies at or downstream of Step 4. If the selected step's checkpoint is missing, expired, or incompatible because the workflow topology around the fork boundary changed, Studio fails closed with a clear explanation and offers **Restart from start** or **Test this step** instead. Both the child run's header and Runs History display clear fork lineage (for example, `"Forked from Run X at <Step Name>"`) with a clickable link back to the parent run.

**Why this priority**: Checkpoint-forked forward iteration eliminates redundant upstream execution and re-approvals when debugging late-stage failures in long workflows. It builds naturally on top of Time-Travel inspection (US1/US2) and complements isolated Single-Step testing (US3).

**Independent Test**: Take a completed or failed 4-step workflow run with persisted checkpoints where Step 4 failed (or where a downstream approval gate exists at Step 5). Update Step 4's saved instructions without changing graph topology, click **Fork from this step** on Step 4, and launch the forked run. Verify a new child run is created with lineage pointing to the parent run and fork step, Steps 1–3 are not re-executed, Step 4 runs with the updated settings, Step 5's approval gate is still enforced, and the original run's event log is unchanged. Next, supply a contract-invalid entry override and confirm fail-closed rejection; modify the workflow topology around Step 4 and confirm fail-closed rejection with **Restart from start** and **Test this step** recovery options.

**Acceptance Scenarios**:

1. **Given** an authorized operator inspects a completed, failed, or cancelled run on either the Time-Travel Canvas (Step Execution Inspector) or the Run Detail view, **When** they select a step or attempt with a valid persisted checkpoint and choose **Fork from this step**, **Then** they are presented with a fork launch flow showing the source run, step/attempt, and the option to keep the captured checkpoint state as-is (with latest saved workflow/agent/tool settings) or supply an overridden entry input/state payload.
2. **Given** the operator launches a fork keeping the captured checkpoint state, **When** the child run executes, **Then** a brand-new immutable child run is created, the original run and its recorded events remain completely unchanged, already-completed upstream steps are skipped (with their checkpoint outcomes preserved), and forward execution runs from the forked step using the latest saved workflow, agent, and tool settings.
3. **Given** the operator supplies an overridden entry input/state payload when forking, **When** the fork is submitted, **Then** the override is validated authoritatively against any declared contract on the forked step—proceeding with the overridden payload if valid, or failing closed with structured contract diagnostics if invalid.
4. **Given** a human approval gate, step contract, recursion guard, or runtime policy exists at or downstream of the chosen fork point, **When** the forked child run reaches it, **Then** that gate, contract, guard, or policy is strictly enforced and never bypassed.
5. **Given** the selected step's checkpoint is missing, expired, or incompatible because the workflow topology changed around the fork boundary since the parent run executed, **When** the operator attempts to fork from that step, **Then** the system fails closed with a clear explanation of why forking is unavailable and offers **Restart from start** and **Test this step** as alternatives.
6. **Given** a forked child run has been created, **When** an operator views the child run's header or the Runs History list, **Then** fork lineage is clearly displayed (e.g., `"Forked from Run X at <Step Name>"`) with a clickable link navigating back to the parent run.

---

### User Story 5 - Accessible, Theme-Consistent, Redacted, and Scale-Ready Operation (Priority: P3)

Operators and designers work across Light and Dark Studio themes, keyboard-only and assistive-technology workflows, sensitive multi-tenant environments, and long cyclic runs containing 1,000 or more events. They also frequently enable the Dataflow & State overlay while inspecting live or replayed runs.

Across all three new capabilities—Time-Travel Replay, Test This Step, and Fork from Checkpoint—all payloads, trial outputs, and checkpoint previews pass through server-side secret redaction and payload size bounds so credentials never reach the browser. Scrubbing and playing runs with 1,000+ events stays smooth without resetting graph zoom/pan or stalling the screen. Keyboard users can press `Space` to play/pause and `Left`/`Right` arrow keys to step backward/forward when the scrubber is focused, and can operate the graph/list toggle, Attempt Selector, Step Playground, and Fork dialog with accessible labels and clear contrast in both Light and Dark themes. Enabling the Dataflow & State overlay works seamlessly alongside Time-Travel Replay without visual collision or broken controls.

**Why this priority**: Production adoption requires that debugging tools remain fast on real multi-agent traces, safe against secret leakage, compatible with existing canvas overlays and themes, and accessible to all operators.

**Independent Test**: Load a run with 1,000+ events containing redacted secrets and bounded large payloads in both Light and Dark themes with the Dataflow & State overlay enabled. Scrub continuously from start to end and play at multiple speeds; verify smooth responsiveness with no viewport resets and zero unredacted secrets in replay, trial, or checkpoint preview payloads. Operate the scrubber (`Space`, `Left`/`Right` arrows), graph/list toggle, Attempt Selector, Step Playground, and Fork dialog using keyboard navigation only and verify accessible labels.

**Acceptance Scenarios**:

1. **Given** a run contains 1,000 or more recorded events, **When** the operator drags the scrubber continuously, steps frame-by-frame, or plays back at any supported speed, **Then** the visual graph and Execution Timeline update smoothly without visual flicker, layout jumps, viewport pan/zoom resets, or interface freezes.
2. **Given** a run, single-step trial, or checkpoint preview involves credentials, tokens, or oversized payloads, **When** data is returned to the browser for replay, trial display, or fork preview, **Then** all secrets are redacted server-side and payloads obey configured size bounds with clear truncation indicators so secrets never leak to the browser.
3. **Given** the Time-Travel Scrubber has keyboard focus, **When** the operator presses `Space`, `Left Arrow`, or `Right Arrow`, **Then** playback toggles between play and pause (`Space`) or steps backward/forward by one event (`Left`/`Right` arrows), and all controls across replay, attempt selection, step testing, and forking are keyboard-operable with descriptive accessible labels.
4. **Given** the operator switches between Light and Dark Studio themes or enables the Dataflow & State overlay during Time-Travel Replay, **When** viewing the graph, scrubber, attempt selector, trial panel, and fork dialog, **Then** all states remain legible, contrast-compliant, and visually compatible with the overlay without blocking interactions.

---

### Edge Cases

- **Live run receives new events while viewing historical step**: While live auto-follow is paused on historical step `N`, arriving live events increment the total count `M` and update the banner (`"Viewing historical step N / M — Return to Live"`) without jumping the operator away from step `N`.
- **Run with zero or single event**: If a run failed immediately before any step emitted events (or has only 1 event), the Time-Travel Scrubber handles the boundary cleanly (disabling inapplicable navigation controls) and the Run Detail visual graph renders the workflow topology in its initial or failed state without errors.
- **Step executed multiple times while scrubbing mid-run**: Scrubbing to a cursor during Attempt 2 of a 3-attempt step shows Attempt 2 as the active attempt in the inspector and hides future telemetry that had not yet occurred at that cursor, while allowing operators at the end of the run to switch freely across Attempts 1, 2, and 3.
- **Unsupported structural steps in Test This Step**: Selecting a parallel split or parallel join control step shows a clear explanation that structural fan-out/join steps cannot be tested independently and directs the designer to test steps inside a branch instead.
- **Nested workflow (Subgraph) step in Test This Step**: Runs the nested workflow once as a bounded single-step trial using the provided sample input, enforces the product's existing nesting depth limit, surfaces the nested output or failure, and never executes steps that follow the subgraph step in the parent workflow.
- **Approval step in Test This Step**: Without explicit live-trial confirmation, displays a deterministic preview of the approval request that would be raised and sends zero notifications; only an explicitly confirmed live trial triggers a real approval notification (with clear disclosure prior to confirmation).
- **Closing Step Playground mid-trial or overlapping trials**: Closing the trial panel while a trial is in flight cancels the in-flight trial if not yet completed and guarantees zero downstream steps start; overlapping trials on the same step display isolated outcomes without mutating saved workflow state.
- **Step with no prior run input**: When a step has never executed in a prior run (or has no retained input payload), **Test This Step** informs the designer that no recent run input is available and still lets them type or edit a sample input (prefilled from the step's input contract if declared).
- **Invalid sample input or contract violation**: Supplying malformed JSON or a payload violating a step's input contract—either in **Test This Step** or as a Fork entry override—fails closed with a clear field-level diagnostic, does not overwrite saved step settings, and does not start step or workflow execution.
- **Attempting to fork an active or awaiting-approval run**: Forking from a checkpoint is only permitted on completed, failed, or cancelled runs; on in-progress or awaiting-approval runs, the fork action is unavailable with a clear explanation that the run must complete or be cancelled first.
- **Forking from a step whose checkpoint is missing, expired, or topology-incompatible**: If checkpoint storage has no valid checkpoint for that step/attempt, the checkpoint expired, or the workflow topology around the fork boundary changed (such as deleting, replacing, or re-wiring the fork boundary step or required upstream structure), the fork request fails closed with a clear reason and presents **Restart from start** and **Test this step** actions.
- **Forking when the workflow was deleted or archived, or operator lacks permission**: If the source workflow is unavailable, belongs to another organization, or the user lacks run-execution permission, both confirmed live trials and checkpoint forks are authoritatively denied with a clear message and zero side effects.
- **Chained forks (fork of a fork)**: Forking a child run creates a new immutable grandchild run whose lineage links directly to its immediate parent run and fork step, preserving clear lineage traversal without mutating either ancestor run.
- **Large payload or secret in historical input reuse**: When reusing a recent run's recorded input in **Test This Step** or inspecting checkpoint state before forking, the loaded payload is already server-redacted and size-bounded so no unredacted secret is ever exposed in the editor.

---

## Requirements *(mandatory)*

### Functional Requirements

#### Interactive Time-Travel Canvas Replay & Unified Run Graph

- **FR-001**: Both the Live Run canvas and the Run Detail view MUST provide a **Time-Travel Replay Scrubber** bar containing Play/Pause, Previous step, Next step, Jump to Start, Jump to End/Live, a playback speed selector, and a draggable step/sequence slider.
- **FR-002**: The Run Detail view MUST embed an interactive, read-only visual execution graph alongside the Execution Timeline displaying workflow topology, traversed edges, loop back-edges, and live or replayed telemetry, while preserving a toggleable compact list view for quick filtering and accessibility.
- **FR-003**: Visual execution graph state on both the Live Run canvas and Run Detail view MUST be computed from the recorded event prefix up to the active scrubber cursor so scrubbing accurately replays step statuses, traversed edges, active tool indicators, loop iteration counters, token totals, and elapsed step timing as they occurred at that moment.
- **FR-004**: The Execution Timeline (Trace Tree spans and Event Log rows) and the visual execution graph MUST synchronize bi-directionally: selecting a trace span or event row MUST jump the scrubber to that exact point in time and highlight the corresponding step or edge on the graph, and moving the scrubber MUST update the active highlight in the Execution Timeline.
- **FR-005**: Whenever a workflow step executed multiple times during a run, the Step Execution Inspector MUST display an **Attempt / Iteration Selector** (e.g., Attempt 1, Attempt 2, Attempt 3) that lets operators view each individual attempt's input, thinking transcript, tool calls, routing output, elapsed timing, and errors without losing earlier iterations.
- **FR-006**: For in-progress runs, the Live Run canvas and Run Detail view MUST default to following Live execution automatically; when the operator scrubs backward, live auto-follow MUST pause and display a prominent **"Viewing historical step N / M — Return to Live"** indicator (updating `M` as new events arrive) until the operator returns to Live.

#### "Test This Step" Single-Node Playground *(subsumes draft `021-step-playground`)*

- **FR-007**: From the Workflow Studio canvas, a designer MUST be able to select any runnable single-unit step—Agent, Tool, Condition, Memory, Input, Output, Approval, or Subgraph (Nested Workflow)—and open a **Test This Step** trial drawer/panel without running downstream steps or modifying the saved workflow.
- **FR-008**: Structural fan-out/join control steps (parallel split and parallel join) MUST NOT be executed independently as single-step trials; selecting them MUST clearly explain that designers should test steps inside a branch instead.
- **FR-009**: The **Test This Step** trial panel MUST support two input sources:
  1. Hand-entered sample text or JSON, prefilled from the step's declared input contract or sample when available.
  2. One-click loading of the recorded input payload that the step received in a recent run (when available), editable before running without mutating the historical run.
- **FR-010**: Steps with no prior run input MUST clearly indicate that no recent input is available while still permitting hand-entered sample input.
- **FR-011**: Single-step trials MUST execute authoritatively on the server using the saved step, agent, tool, and contract configuration; if the selected step has unsaved edits on the canvas, the trial panel MUST warn clearly and prompt the designer either to save first or to run with the last saved settings.
- **FR-012**: Each completed or failed single-step trial MUST display the step result, structured error or contract violation diagnostics, elapsed time, and token/tool usage summary when applicable.
- **FR-013**: A Condition step trial MUST display the resolved branch decision (and matched condition/fallback) without executing any downstream branch steps.
- **FR-014**: A Subgraph (Nested Workflow) step trial MUST run the nested workflow as a single bounded trial using the provided sample input, enforcing the product's existing nesting depth limit, surfacing the nested outcome or failure, and never executing downstream steps in the parent workflow.
- **FR-015**: Before executing any trial that would spend model quota, write memory, invoke a mutating/external tool or MCP server, or raise an approval notification, the trial panel MUST explicitly inform the user of the side effects or quota impact and require explicit confirmation for a live trial.
- **FR-016**: Unconfirmed trials MUST perform zero memory writes, zero external tool or MCP server effects, zero approval notifications, and zero model calls, displaying a deterministic preview where applicable (such as Condition routing or Approval request preview).
- **FR-017**: Confirmed live trials MUST pass all existing server-side authentication, organization/tenant isolation, run-execution authorization, credential broker leasing, and budget/quota enforcement checks, surfacing denials clearly in the trial panel without bypassing any control.
- **FR-018**: Single-step trials MUST NOT appear in Runs History as normal completed production workflow runs, MUST NOT run downstream workflow steps, and MUST NOT alter saved workflow definitions or historical runs.
- **FR-019**: Invalid sample inputs MUST fail closed with a readable diagnostic naming the problem and MUST NOT overwrite the step's saved configuration; closing the trial panel mid-trial MUST cancel an in-flight trial if not yet completed and start zero downstream steps.

#### "Fork & Replay from Checkpoint" (Forward Run Iteration)

- **FR-020**: Authorized operators inspecting a completed, failed, or cancelled run MUST be able to initiate **Fork from this step** on any step or attempt that has a valid persisted checkpoint, accessible from both the Time-Travel Canvas / Step Execution Inspector and the Run Detail view.
- **FR-021**: Forking MUST create a brand-new immutable child run linked to its parent run via persisted lineage metadata (parent run identifier, source checkpoint identifier, and forked step identifier) while leaving the original run and its event log completely unchanged.
- **FR-022**: Before launching a forked run, the operator MUST be able to choose between:
  1. Keeping the captured upstream checkpoint state as-is and applying the latest saved workflow, agent, and tool settings from the forked step onward.
  2. Optionally supplying an overridden input/state payload for the forked entry step, which MUST be validated authoritatively on the server against any declared step contract before execution starts.
- **FR-023**: A forked run MUST skip re-executing already-completed upstream steps (preserving their recorded outcomes from the checkpoint state) and resume forward execution from the chosen step, strictly enforcing all human approval gates, step contracts, recursion guards, and runtime policies at or downstream of the fork point.
- **FR-024**: If a requested fork's checkpoint is missing, expired, or incompatible because the workflow topology changed around the fork boundary, the server MUST fail closed, reject the fork with a clear explanation, and the interface MUST offer **Restart from start** and **Test this step** as recovery actions.
- **FR-025**: Fork creation and execution MUST enforce full authentication, organization/tenant isolation, run-execution authorization, credential broker leasing, and quota checks, and MUST NEVER permit forking in-progress/awaiting-approval runs or bypassing human approval gates.
- **FR-026**: Fork lineage MUST be surfaced clearly in both the Run header and the Runs History list (for example, `"Forked from Run X at <Step Name>"`) with a direct link back to the parent run.

#### Security, Redaction, Performance, Compatibility & Accessibility

- **FR-027**: The server MUST remain the sole authority for checkpoint lookup, tenant/organization authorization, workflow/agent/tool configuration loading, contract validation, credential leasing, and execution; browser-supplied workflow, agent, or tool definitions or credentials MUST NOT be trusted or executed.
- **FR-028**: All replayed event payloads, recent-run reused inputs, single-step trial outputs, and checkpoint previews returned to the browser MUST pass through server-side secret redaction and payload size bounds so credentials never leak to the browser.
- **FR-029**: Time-Travel scrubbing and playback on runs with 1,000 or more events MUST remain visually responsive without visual flicker, layout jumps, or unexpected viewport zoom/pan resets.
- **FR-030**: Time-Travel Replay, the unified Run Detail graph, **Test This Step**, and **Fork from this step** MUST preserve full compatibility with the Dataflow & State overlay (`027-canvas-dataflow-diagnostics`) and both Light and Dark Studio themes.
- **FR-031**: All new interactive controls MUST support keyboard-only operation and descriptive screen-reader labels, including `Space` to play/pause and `Left`/`Right` arrow keys to step backward/forward when the Time-Travel Scrubber is focused.

### Key Entities *(include if feature involves data)*

- **Replay Cursor & Timeline Projection**: A derived, read-only view of a run's execution state computed strictly from the ordered prefix of recorded run events up to a selected sequence position, capturing step statuses, traversed connections, active tool activity, loop counts, cumulative tokens, elapsed timings, and whether live auto-follow is active or paused.
- **Step Execution Attempt**: One distinct invocation of a workflow step within a run (numbered sequentially as Attempt 1, Attempt 2, etc.), retaining its own redacted input payload, thinking transcript, tool calls, routing output, elapsed timing, error/contract diagnostics, and optional reference to a persisted execution checkpoint.
- **Single-Step Trial**: An isolated, non-production execution (or deterministic preview) of one runnable workflow step against authoritative saved configuration using either a hand-entered or recent-run reused sample input, recording whether live side-effect/quota confirmation was granted, the resolved output or branch decision, diagnostics, elapsed time, and token/tool summary.
- **Execution Checkpoint**: A server-persisted snapshot of workflow execution state captured at a step/attempt boundary that can be verified for availability, retention validity, and topology compatibility before launching a forked child run.
- **Run Fork Lineage**: Immutable parent-child relationship metadata attached to a forked run identifying its parent run, the specific source checkpoint, and the entry step/attempt from which forward execution resumed, surfaced in the Run header and Runs History.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Operators debugging a cyclic workflow run with 3 or more loop iterations can locate the exact failing iteration, inspect its input, thinking transcript, tool calls, and routing output, and compare it to the subsequent attempt in under 60 seconds using the Time-Travel Scrubber and Attempt Selector.
- **SC-002**: Scrubbing frame-by-frame or dragging the Time-Travel Scrubber across a run with 1,000 or more recorded events maintains smooth visual feedback with cursor-to-graph updates completing in under 100 milliseconds per interaction and zero viewport pan/zoom resets.
- **SC-003**: 100% of bi-directional timeline synchronization actions (clicking a Trace Tree span, clicking an Event Log row, or scrubbing the Time-Travel bar) align the visual graph highlight, scrubber cursor, and Execution Timeline selection to the exact same recorded event position.
- **SC-004**: At least 4 out of 5 workflow designers can test a single step with either a hand-entered sample or a reused recent run input and interpret its result, branch decision, or structured error in under 2 minutes without running the full workflow.
- **SC-005**: 100% of unconfirmed single-step trials on steps with model quota usage, memory writes, mutating/external tool or MCP calls, or approval notifications perform zero side effects and zero model calls, while 100% of unauthorized, cross-tenant, over-quota, or credential-denied confirmed trials and fork requests fail closed with a visible reason.
- **SC-006**: 100% of single-step trials and checkpoint forks leave original saved workflows and parent historical runs completely unchanged, and 100% of single-step trials remain excluded from production completed workflow runs in Runs History.
- **SC-007**: Authorized operators iterating on a late-stage step in a multi-stage workflow via **Fork from this step** complete a forward re-run from the chosen checkpoint with 0 upstream steps re-executed, 100% of at-or-downstream approval gates and contracts still enforced, and visible parent-child lineage in both the Run header and Runs History.
- **SC-008**: 100% of fork attempts targeting missing, expired, or topology-incompatible checkpoints fail closed with a clear explanation and actionable **Restart from start** and **Test this step** recovery options.
- **SC-009**: 0% of unredacted credentials, API keys, vault secrets, or cross-organization records appear in any replayed payload, reused recent input, single-step trial output, or checkpoint preview across all security checks.
- **SC-010**: 100% of new controls—including Time-Travel Scrubber keyboard shortcuts (`Space`, `Left`/`Right` arrows), graph/list toggle, Attempt Selector, Step Playground, and Fork dialog—pass keyboard-only navigation, accessible label checks, Light/Dark theme contrast checks, and Dataflow & State overlay compatibility checks.

---

## Assumptions

- **Playback speed options**: The Time-Travel Replay Scrubber defaults to `1x` playback speed and offers standard speed multipliers (such as `0.5x`, `1x`, `2x`, and `4x`) with deterministic pacing across recorded events.
- **Subsumption of draft `021-step-playground`**: The **Test This Step** capability in this specification incorporates and supersedes the standalone draft `021-step-playground` specification so all single-step trial requirements are delivered consistently alongside run replay and checkpoint forking.
- **Supported runnable step types for Single-Step Playground**: Single-step testing covers all single-unit runnable step types listed in scope (Agent, Tool, Condition, Memory, Input, Output, Approval, and Subgraph) and any additional single-unit runnable step types already supported by the Studio runtime (such as prompt, transform, or retrieval steps if present), while explicitly excluding parallel split and parallel join control steps.
- **Confirmed live side effects vs. production runs**: Unconfirmed trials perform zero side effects. When a designer explicitly confirms a live trial on a step that writes memory, calls an external tool, or raises an approval, that specific confirmed side effect occurs under normal security and audit rules (and is disclosed before confirmation), while the single-step trial itself is never recorded as a completed production workflow run in Runs History.
- **Fork eligibility and non-structural edits**: Forking is available only on completed, failed, or cancelled runs at steps/attempts with a valid persisted checkpoint. Non-structural edits saved to the workflow after the parent run (such as updated agent instructions, active tool subsets, model overrides, or condition rules that preserve the fork boundary and compatible topology) are picked up automatically when forking; structural topology changes around the fork boundary cause a fail-closed incompatibility rejection.
- **Default checkpoint retention**: Checkpoints follow the platform's existing retention lifecycle; if a historical run's checkpoints have been pruned or predate checkpoint persistence, the fork action cleanly communicates unavailability rather than fabricating partial state.
- **Session-only trial inputs**: Hand-entered or edited sample inputs in **Test This Step** do not create a shared organization-wide fixture library; retaining the last entered sample within the designer's current editing session is sufficient.
- **Authoritative validation parity**: Any client-side preview or validation feedback (such as unsaved-edit notices or JSON syntax checks) serves as an immediate authoring aid, while the execution server remains the sole authoritative decision maker for authorization, contract checks, checkpoint compatibility, credential leasing, and execution.
