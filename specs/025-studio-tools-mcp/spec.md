# Feature Specification: Studio Tools for Agents via MCP

**Feature Branch** `develop`

**Created** 2026-12-13

**Status** Ready for planning

**Input** Let authorized agents operate on Studio's task board and, with separate permission, create persistent agents during a run.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Manage tasks on the Studio board (Priority: P1)

As an authorized agent running in Studio, I can select board operations by their names and input descriptions so that people and agents can work on the same tasks.

**Why this priority** — Creating, retrieving, and moving a task proves the core workflow on the real board. Listing, bulk creation, assignment, comments, and the saved-tool compatibility path complete P1.

**Independent Test** — Run a CLI agent with board permissions in an organization with an existing project. Have it create, retrieve, and move a task, then verify the task in Studio. Repeat the operation tests through the in-process agent runtime. Agent creation is unnecessary for this story.

**Acceptance Scenarios**

1. **Given** a scheduled or manually started Studio run with a CLI agent granted task creation, reading, and transition, **when** its model discovers tools and selects `task_create`, `task_get`, and `task_transition` using their published descriptions and schemas, **then** the calls return the same task ID, a subsequent get returns the new status, and a user sees exactly one card with that ID in the corresponding board column.
2. **Given** equivalent permissions and equivalent fresh fixtures, **when** a person through Studio, a CLI agent, and an in-process agent create or assign a task and make the same permitted board move, **then** the paths produce equivalent task fields, validate the same relationships, and record exactly one assignment event per qualifying operation. Repeating an unchanged primary assignment records zero new events.
3. **Given** a read-only agent, a visible task, a foreign task, and an unused task ID, **when** the agent lists tools, reads the visible task, invokes `task_transition` by name, and attempts to read foreign and missing IDs, **then** it discovers only its authorized tools, reads the visible task, receives a permission error for transition, and receives indistinguishable inaccessible-resource results for the foreign and missing IDs. Repeat through both agent paths, including a foreign project or assignee reference and forged identity arguments. No unauthorized write occurs.
4. **Given** a task create whose persistent write and required assignment event committed but whose response was lost, **when** the caller retries with the same request ID and inputs, including after a server restart, **then** it receives the original ID and one task and one assignment event exist. A fresh request ID with identical inputs creates a second task. Reusing the first request ID with changed inputs yields a conflict.
5. **Given** a visible Backlog task, **when** the agent requests Completed from the current revision, **then** it receives an invalid-transition error with current status, revision, and allowed targets, without changing the task. **Given** separate callers observe the same revision and request valid moves to Ready and Cancelled, **when** the requests compete, **then** exactly one commits and the other receives a conflict with the winner's current state and allowed targets. Repeat with a UI writer and an agent, and with an intervening change that returns to the original status.
6. **Given** an unfinished dependency and a valid board transition whose target requires completed dependencies, **when** the agent requests that move, **then** it receives a dependency error and currently allowed targets. **Given** an unblocked task, **when** an authorized agent moves its card to Running or Cancelled, **then** the board state changes without creating a run or cancelling an existing run as part of the move.
7. **Given** an existing saved `studio_task_tool` configuration, including a saved step selection, **when** the agent uses it for a board action covered by its effective permissions, **then** its original tool name, action arguments, and response envelope still work. **When** the same agent attempts a legacy action outside those permissions, **then** the action is denied without a change. A legacy transition based on a stale read also leaves the newer state intact.
8. **Given** an authorized project with tasks, visible assignees, and a saved legacy tool configuration, **when** the agent filters and pages tasks, submits a bulk create, assigns a task, and adds a comment, **then** results contain only visible matches, the batch yields one stable ID per item, and Studio displays the same assignment and comment. A mixed valid/invalid batch creates zero tasks or events. A comment records the calling agent as author and applies Studio's mention, wake, and self-wake suppression rules. A retry creates no duplicate batch items, comments, or events.
9. **Given** an allowed operation with a missing required field, a denied invocation, a write failure before commit, and a committed retry, **when** the operations run through each agent path, **then** the model receives the corresponding actionable outcome and an authorized operator can correlate each mutation attempt to its agent, organization, run, operation, and outcome. Test credentials and internal error details are absent from returned results and execution logs.

### User Story 2 - Create a persistent agent (Priority: P2)

As an agent with explicit creation and delegation authority, I can create a persistent agent in my organization so that an authorized Studio user can find it and assign it work through the normal workflow.

**Why this priority** — Persistent agent creation is a separate capability that can ship and be verified independently of the board tools.

**Independent Test** — In a run with only agent creation enabled, call `agent_create` with an eligible delegated grant. Verify the returned ID in the organization's Agents list and use Studio to assign a pre-existing task. Inspect the state immediately after creation and before that later assignment.

**Acceptance Scenarios**

1. **Given** an agent with creation permission and explicit authority to delegate the requested tool and access level, **when** it calls `agent_create` during a CLI or in-process run, **then** it receives a stable agent ID with the approved grants. An authorized user can find the ID in the organization's Agents list and select it for an existing task. Immediately after creation there is one new persistent agent, zero task assignments from creation, and zero runs started for that agent. Equivalent supported inputs through Studio yield the same persisted fields and assignability.
2. **Given** a board-only agent and a creator that may use a tool but cannot delegate its requested access level, **when** each calls `agent_create`, including by name when it is hidden, **then** the first receives a permission error and the second a delegation error. A request containing both permitted and prohibited grants creates zero agents and zero grants. The same applies to a forbidden inherited or administrative grant and to requests attempting to supply a foreign organization, owner, or credential.
3. **Given** a successful agent create whose response was lost, **when** the caller retries that logical request after a server restart, **then** it receives the same agent ID and the original grant outcome with exactly one record and no repeated effects. A distinct request ID with identical inputs creates a second record even though the name matches. Reusing the first request ID with changed inputs yields a conflict.
4. **Given** a caller originally authorized to create and delegate, **when** it retries a committed request after losing either authority, **then** it receives the corresponding permission or delegation error and the original record is unchanged. The denied replay and preceding successful create are individually traceable. An independently authorized creator that omits tool grants creates an agent with an empty grant set.

### Edge Cases

- A project can have an implicit workspace or multiple active workspaces. Required associations are determined by Studio's current project rules. An inaccessible or missing reference gets the same error.
- An allowed move can become blocked by a dependency or stale after a UI write, another agent write, or run-state synchronization. Transition decisions use the latest committed task and its current dependency state.
- A same-status move on the current revision returns an unchanged result. A stale revision yields a conflict even when the requested status already matches the latest status.
- A retry can arrive while the first attempt is in flight or after it committed. An unresolved attempt may return a retryable result. A committed result has a single set of IDs and side effects.
- A legacy comment may contain former author fields, and a legacy creation may supply a task ID. Compatibility rules below define safe handling of both.

## Requirements *(mandatory)*

### Functional Requirements

#### P1 — Board operations

- **FR-001** Studio MUST make `task_get`, `task_create`, and `task_transition` work in sequence during a real run. It MUST also provide `task_list`, `task_bulk_create`, `task_assign`, and `task_comment_add` with the contracts below. Each result references the same tasks and comments users see in Studio.
- **FR-002** Creation MUST use Studio rules for titles, priorities and initial statuses, active project and workspace relationships, assignees, workflow, parent, and dependency references, cycles, and dependency gating. Default priority is Medium and default status is Backlog. Creation cannot directly set Completed or Failed. Creation with assignees requires both task creation and assignment permissions. Bulk creation applies the rules to every item, commits all items and required events together, and preserves input order in the result.
- **FR-003** A board transition MUST compare the caller's observed task revision with the current persisted revision at the point of mutation and validate against Studio's server-side transition rules and dependency gating. UI board moves MUST use the same stale-write protection. A revision distinguishes successive task changes even when the status changes back. Concurrent moves against the same revision cannot both commit even when both targets are valid. On valid mutation, return the persisted state and new revision. For an authorized caller, a stale, disallowed, or dependency-blocked move MUST return the latest visible status and revision and the targets currently permitted by transition and dependency rules.
- **FR-004** A board transition MUST change board state only. For example, a move to Running or Cancelled does not itself issue Start or Cancel, and a move to Blocked does not issue Pause. Start, Pause, Resume, Cancel, and Retry remain separate execution commands. Updates from an existing run continue to follow Studio's run-to-board synchronization rules.
- **FR-005** Assignment MUST target existing, accessible agents and persist the primary and additional assignees using Studio's assignment rules. A qualifying assignment records one event with the task and assignees when a new primary is set on creation or changed on an existing task whose canonical status is Backlog or Ready. An unchanged primary, a status-only move, or a status outside the event rule records zero assignment events. Any downstream handling of a legitimate assignment event follows existing Studio behavior.
- **FR-006** Comments MUST use Studio's validation, authorized mention resolution, fallback to current assignees, and suppression of waking the commenting agent. Comment attribution comes from trusted caller context. A comment and its qualifying events MUST be durably recorded together and be visible on the same task.
- **FR-007** Existing `studio_task_tool` registry references, agent grants and step selections MUST resolve without requiring users to recreate their configurations. The legacy action MUST enforce the same operation and resource permissions as its explicit counterpart and use the same domain rules, persistence, and event behavior. The compatibility mapping and exceptions below are part of the contract.

#### P2 — Persistent agents

- **FR-008** `agent_create` MUST create exactly one ordinary, persistent Studio agent in the caller's organization using the same creation rules as manual Studio creation for supported fields. The result MUST give its stable ID and effective tool grants. Authorized users MUST be able to find it by that ID and assign an existing task to it through Studio. Creation itself MUST add no task assignment and start no run.
- **FR-009** `agent_create` MUST require an explicit creation permission independent of every board grant. Before committing, the server MUST verify the caller can delegate every requested tool and access level at the requested scope. Tool invocation permission alone grants no delegation rights. A disallowed grant, including one implied by a selected access level, MUST reject the entire request before any agent, grant, or creation side effect is committed.
- **FR-010** The agent created by the tool MUST start with only the explicitly approved grants and no inherited creator authority. Model inputs cannot set organization, owner, record ID, system status, execution policy overrides, or credentials. Any model-selectable execution profile MUST be available to the organization and permitted for the new agent.

#### Shared across P1 and P2

- **FR-011** Studio MUST derive agent identity, organization, and current run from trusted execution context and deny calls without valid context. Discovery and model binding MUST show only operations permitted to the caller, including enabled assigned tools and any narrower run selection. Every invocation, including a known-name call, workflow tool node, legacy call, or replay, MUST check current operation permissions and access to every target and referenced resource. A workflow node must have an authorized caller context. Requests for unavailable and nonexistent resources MUST have indistinguishable externally visible errors. Listings, transition details, and validation details MUST expose only authorized data. Even when Studio can infer an association, a supplied reference must be safe to access.
- **FR-012** A mutation MUST report success only after the change and all required domain events are durably recorded. The same logical write by the same organization, agent, and operation MUST return the original result after response loss, including across restarts or agent runs with valid context. Reusing a logical request with different effective inputs yields `REQUEST_CONFLICT`. Distinct logical requests remain distinct even with identical inputs. Simultaneous retries must commit at most one result. Authorization is checked before returning any stored result. A pre-commit failure creates no visible partial records or qualifying events.
- **FR-013** Tool results MUST use the same structured contract in MCP and local execution. Return task, comment, and agent summaries with named safe fields. Each tool's discoverable name, description, required and optional fields, and acceptable values MUST be enough to select it and form a call without knowing internal URLs, database records, or administrative credentials. An error must provide a stable code and a safe next action when there is one.
- **FR-014** Every mutating attempt MUST have an operator-visible outcome associated with agent ID, organization, run, and operation. The trace distinguishes committed, replayed, rejected, conflicted, and failed attempts using safe identifiers and error codes. Results and logs MUST exclude credentials, secrets, and raw internal failures. Model-supplied identity and permission claims MUST have no authority.

#### Tool contracts

All explicit writes require a caller-generated logical `requestId`. The model uses the same value and inputs for retries of that action and a fresh value for a new action. A request ID conveys no authority. The corresponding permission labels below describe capabilities, with internal names left to planning.

| Tool and discoverable purpose | Required input | Optional input and validation | Success data | Operation permission and additional errors |
| --- | --- | --- | --- | --- |
| `task_get` — Read one task by ID, including current board state | `taskId` | `includeComments` (default false) | Task ID, title, persisted status, revision, visible task fields, and comments if requested | Read tasks. `INVALID_INPUT`, `RESOURCE_UNAVAILABLE` |
| `task_create` — Add one task to an existing project | `requestId`, nonblank `title`, `projectId`, and `workspaceId` when the project has explicit active workspaces | `description`, `priority`, `status`, `parentTaskId`, `dependencyTaskIds`, `workflowId`, `primaryAgentId`, and `additionalAgentIds`. Use Studio's existing 200-character title and 2,000-character description limits | Stable task ID, persisted status and revision, and resulting project/workspace | Create tasks, plus assign tasks when assignees are requested. `INVALID_INPUT`, `RESOURCE_UNAVAILABLE`, `DEPENDENCY_BLOCKED` |
| `task_transition` — Move a task on the board | `requestId`, `taskId`, `targetStatus`, `expectedRevision` from a task result | Optional `reason` up to 500 characters. The reason is recorded with the change when provided. The schema describes Studio's board statuses and links the revision to the observed task state | Task ID, persisted status and revision, and whether state changed | Transition tasks. `RESOURCE_UNAVAILABLE`, `INVALID_INPUT`, `INVALID_TRANSITION`, `DEPENDENCY_BLOCKED`, `BOARD_CONFLICT` |
| `task_list` — Page through visible board tasks | None | `status`, `projectId`, `workspaceId`, `assigneeId`, `limit` (1–100, default 20), and nonnegative `offset` (default 0) | Visible matched task summaries including IDs, statuses and revisions, matching total, and next offset when there are more results | Read tasks. `INVALID_INPUT`, `RESOURCE_UNAVAILABLE` for inaccessible filter references |
| `task_bulk_create` — Add several tasks as a batch | `requestId`, `tasks` (1–100 entries using the task creation fields) | Same validation as task creation. Each entry belongs to an accessible existing project and workspace where required | Ordered task creation results with one stable ID per entry and the created count | Create tasks, plus assign tasks for any entry requesting assignees. Same domain errors as `task_create`, with safe failing item positions |
| `task_assign` — Set a task's assignees to existing agents | `requestId`, `taskId`, `primaryAgentId` | `additionalAgentIds` under Studio's assignment rules. The primary appears once and first | Task ID, resulting primary and ordered assignees, current status and revision | Assign tasks. `INVALID_INPUT`, `RESOURCE_UNAVAILABLE` |
| `task_comment_add` — Post a comment on a task | `requestId`, `taskId`, nonblank `content` | Existing comment rules, including a 10,000-character limit after trimming | Stable comment ID, task ID, safe comment fields including persisted agent attribution and authorized mentions | Comment on tasks. `INVALID_INPUT`, `RESOURCE_UNAVAILABLE` |
| `agent_create` — Register an agent so people can assign it work later | `requestId`, nonblank `name` | `description`, `instructions`, a permitted `executionProfile` for Studio's provider/model selection, and `toolGrants` (entries with `toolName`, `accessLevel`, and optional `resourceScope` where supported) | Stable agent ID, saved name, and effective approved grants | Create agents and delegate each requested grant. `INVALID_INPUT`, `GRANT_NOT_DELEGABLE`, `RESOURCE_UNAVAILABLE` for an unavailable profile |

An explicit-tool success contains `ok: true` and `data`. An error contains `ok: false` and an `error` with `code`, a safe `message`, and `retryable`, with safe recovery fields where applicable:

| Error | Meaning and model action |
| --- | --- |
| `INVALID_INPUT` | Fix the named field or missing required association. Bulk errors identify the failing item's position when known. |
| `PERMISSION_DENIED` | Stop or obtain authority through Studio. Applies to an unavailable tool or operation even when invoked by name. |
| `RESOURCE_UNAVAILABLE` | Supply an accessible target or reference. Missing and inaccessible values have the same externally visible result. |
| `INVALID_TRANSITION` / `DEPENDENCY_BLOCKED` | Use `currentStatus`, `currentRevision`, and `allowedTransitions` to choose another target or wait for the blocker. Include only dependency details the caller may see. |
| `BOARD_CONFLICT` | Re-evaluate the move against `currentStatus`, `currentRevision`, and `allowedTransitions`. A changed intent requires a fresh request ID. |
| `GRANT_NOT_DELEGABLE` | Remove or narrow the rejected grant identified by its input position or safe field. Unknown and inaccessible tool grants get the same response. |
| `REQUEST_CONFLICT` | Keep the original inputs for the original request ID, or use a fresh request ID for a new action. |
| `TEMPORARILY_UNAVAILABLE` | For an unresolved or retryable write, repeat the same request ID and inputs. Show a safe message and no storage or transport diagnostics. |

#### Legacy action mapping

| Existing action | Equivalent operation |
| --- | --- |
| `get_task` | `task_get`, retaining comments by default |
| `query_tasks` | `task_list`, retaining existing filters and pagination |
| `create_task` | `task_create` |
| `bulk_create_tasks` | `task_bulk_create` |
| `update_task_status` | `task_transition`, retaining `newStatus` and optional reason |
| `assign_task` | `task_assign`, retaining supported legacy assignee fields |
| `add_task_comment` | `task_comment_add`, with author established from trusted context |

The adapter preserves supported argument shapes, including safe legacy task and comment metadata, and the `success`, `action`, `data` or `error`, and `timestamp` envelope. It preserves compatible error codes where safe, including `UNAUTHORIZED_ACTION` for operation denial and `BOARD_CONFLICT` for a stale move. A missing and a foreign task both return the same `TASK_NOT_FOUND` shape. A legacy action receives its logical request identity through the same retry contract or a trusted invocation identity that survives redelivery. A new invocation with identical arguments is a separate logical request.

### Key Entities *(include if feature involves data)*

- **Task** — A Studio board record with a stable ID, status, revision, project/workspace, and optional relationships to agents and other tasks.
- **Task comment and assignment event** — The user-visible comment and the recorded event associated with a qualifying task assignment.
- **Persistent agent** — An ordinary organization-scoped Studio agent with a stable ID and an explicit set of approved tool grants.
- **Tool grant and delegation authority** — Distinct permissions to invoke an operation and to grant tools or access levels to a new agent within an authorized scope.
- **Logical write request** — An operation identity within a caller and organization, associated with its committed outcome for retries.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (P1)** A live CLI run completes the create–get–transition sequence using the three discovered tools. The task ID is the same at every step and Studio shows one card in the expected final column on the next successful refresh.
- **SC-002 (P1)** In the UI, CLI, and in-process acceptance fixtures, equivalent operations produce matching domain outcomes. Each qualifying assignment produces one event and each rejected, unchanged, or replayed assignment produces zero additional events.
- **SC-003 (P1)** Every denied operation and cross-organization test leaves zero unauthorized changes. Each two-writer transition test has one winning write and one actionable conflict. Each supported legacy action succeeds for its authorized fixture and obeys the corresponding action boundary.
- **SC-004 (P2)** One permitted creation appears once in the organization's Agents list under the returned ID and is selectable for a later assignment. Creation produces zero assignments and zero new agent runs. Each denied or partially delegable request produces zero agent records and zero grants.
- **SC-005 (P1 and P2)** For each creation response-loss test, including restart, retries leave one record and return its original ID. A distinct request with identical inputs creates a second record with a different ID. Each mutation fixture can be traced to its caller, organization, run, operation, and outcome without exposing test secrets.

## Assumptions

- **Release runtime coverage.** The real CLI acceptance target is local Codex, the CLI mode currently connected to Studio's MCP bridge. Agent runs using the in-process tool-capable mode are also in scope. Additional CLI adapters or worker modes that lack bridge support are outside this release.
- **Studio rules and permissions.** Shared server-side Studio behavior is authoritative for equivalent product operations. Board status vocabulary follows Studio's canonical states Backlog, Ready, Queued, Running, Blocked, Waiting for Human, Completed, Failed, and Cancelled. Established aliases resolve under Studio's current mapping. This release adds no tool for execution lifecycle commands, task deletion, inline project creation, or agent administration. Inline project creation remains a separate UI capability. The create tools can use existing organization-approved defaults for optional fields.
- **Saved grants.** Treat a pre-existing broad board-tool grant as authorization to keep using its existing board operations within its previously authorized scope, subject to current restrictions. Explicit narrower grants or denies take precedence, and a read-only configuration never derives mutation rights from the legacy name. The legacy grant confers no agent creation or delegation authority.
- **Legacy inputs.** If the caller omits project or workspace, use an authorized value from trusted task/run context or an unambiguous active choice within its scope. If neither exists, request the missing field. Treat a supplied legacy creation ID as an organization-scoped reference. Legacy calls can use it to identify the new task, and the create result returns the stable Studio task ID. A new create request cannot overwrite an existing task, and a collision elsewhere must have no observable effect. Legacy comments with caller-supplied authorship are attributed to the actual agent. Legacy transitions without an explicit revision use the trusted revision associated with the caller's task observation in the same execution step. If the matching observation is absent or ambiguous, return `BOARD_CONFLICT` with authorized recovery fields and require a fresh read before retrying. Interpret legacy `paused` and `in_review` as board aliases for Blocked and Waiting for Human.
- **Delegation.** Grants may be delegated only under explicit organization-defined delegation authority for the tool, access level, and applicable resource scope. Granting a broader scope is a separate authority check. The new agent receives an empty grant set when grants are omitted. Agent callers cannot delegate agent-creation authority, delegation authority, organization administration, or credentials in this release. An omitted execution profile uses Studio's ordinary default when permitted, otherwise the caller must select a permitted profile.

## Architectural Constraints

- Maintain these tools in Multi-Agent Studio. CLI agents use the existing private MCP bridge. The in-process runtime calls the same contract locally.
- Studio's REST routes, MCP calls, and local calls share authoritative application logic for equivalent operations, including validation, status transitions, resource and organization scoping, persistence, and required assignment and comment events.
- Each new tool represents one product operation. The legacy multiplexed tool is a compatibility entry point subject to the same boundaries. A public MCP server and a separately deployed tool service are out of scope.
- Library choice, file layout, and implementation mechanics are reserved for planning.

## Current Repository Behavior

| Path | Observed behavior | Integration required |
| --- | --- | --- |
| Saved tool grants → live run | The workflow compiler resolves the agent's saved tool IDs against the enabled registry and the optional step selection. The server supplies a `ToolRuntime` backed by its Studio store. See [workflow compiler](../../apps/server/src/compiler/workflowCompiler.ts#L1952), [runtime composition](../../apps/server/src/index.ts#L167), and [run executor](../../apps/server/src/runtime/runExecutor.ts#L998). | Add discoverable operation-level grants and check current resource access per call, including after narrowing or revocation. |
| Local CLI → MCP → tool runtime | The local Codex executor enables the bridge when resolved tools and the runtime are present. The stdio shim forwards list and call to the authenticated loopback bridge. The bridge lists bound schemas, checks calls against resolved tools, and forwards run and agent context to `ToolRuntime`. See [CLI executor](../../src/agents/runtime/cliAgentExecutor.ts#L185), [stdio shim](../../src/agents/runtime/cliMcpStdioBridge.cjs#L130), and [bridge](../../src/agents/runtime/cliMcpBridge.ts#L233). | Surface the explicit tool schemas and preserve structured operation errors and a stable logical request identity across retries. The current CLI call ID is fresh per call. The [bridge tests](../../tests/cliMcpBridge.test.ts#L146) exercise stdio and simulate a Codex worker call. |
| In-process agent → local tool execution | A tool-capable ReAct agent binds resolved schemas and runs authorized model calls directly through `ToolRuntime`. The workflow compiler also supports explicit tool nodes, a separate workflow entry point. The runtime validates tool boundaries, governs writes, and defaults to an in-memory replay cache. See [API agent executor](../../src/agents/runtime/apiAgentExecutor.ts#L114), [tool node](../../apps/server/src/compiler/workflowCompiler.ts#L338), and [tool runtime](../../src/tools/toolRuntime.ts#L27). | Route explicit Studio operations to shared logic, require a trusted caller for every path, and provide durable replay with correct handling of duplicate side effects. |
| Legacy board executor and Lead Orchestrator helper | The factory can dispatch a resolved `studio_task_tool` in a real run when it is configured and authorized. The executor implements seven actions with direct store access and tool-wide authorization. Its status branch includes an update precondition. Creation upserts, assignment writes skip Studio's event logic, and some lookups distinguish foreign IDs from missing IDs. The Lead Orchestrator helper has test callers, including a separate workflow tool-node test. Live model discovery of the board tools still needs an end-to-end acceptance run. See [tool factory](../../src/tools/toolExecutorFactory.ts#L22), [executor](../../src/tools/studioTaskToolExecutor.ts#L102), [helper](../../src/tools/leadOrchestratorBoardBridge.ts#L29), and [tests](../../tests/leadOrchestratorBoardE2E.test.ts#L38). | Keep saved-tool compatibility while enforcing operation grants, shared validation and effects, safe disclosure, and stale observation protection. |
| Manual Studio operations | Board movement patches task status. Start, pause, and cancel use separate commands. Task routes use `TaskService` for project/workspace validation, transitions, and qualifying assignments. Comment routes currently own mention and wake behavior. Agent routes use `AgentService` for persistent agent creation. See [board client](../../apps/web/src/lib/taskBoard.ts#L162), [task service](../../apps/server/src/api/studio/taskService.ts#L181), [comment routes](../../apps/server/src/api/studio/taskCommentRoutes.ts#L33), and [agent service](../../apps/server/src/api/studio/agentService.ts#L519). | Share the applicable behavior across entry points, guarantee durable required events and conditional status updates, and add the agent creation tool with per-grant delegation checks. |
