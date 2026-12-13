---
description: "Implementation tasks for Studio Tools for Agents via MCP"
---

# Tasks: Studio Tools for Agents via MCP

**Input** [Specification](spec.md), [plan](plan.md), [research](research.md), [data model](data-model.md), [tool contracts](contracts/studio-tools.md), [input schemas](contracts/input-schemas.json), and [verification quickstart](quickstart.md).

**Tests** Write the story contract, integration, and persistence cases before the implementation they exercise. Use the existing Jest and Playwright infrastructure for the scenarios required by the specification.

**Organization** US1 is P1 board operations. US2 is P2 persistent agent creation. Both stories depend on the shared foundation and have separate acceptance gates.

## Format

`- [ ] TNNN [P] [US1] Description with a repository-relative file path`

`[P]` identifies work that can run concurrently once its listed prerequisites are complete. Story labels appear on story tasks. Paths identify existing files to update or new files to add.

## Phase 1 — Setup

- [X] T001 Confirm the Node, pnpm, and Studio PostgreSQL prerequisites in `package.json`, `infrastructure/studio/migrate.cjs`, and `specs/025-studio-tools-mcp/quickstart.md`. Run the listed existing regressions, prepare two isolated organization fixtures, and record the baseline and the local Codex prerequisites in `specs/025-studio-tools-mcp/verification.md`.
- [X] T002 [P] Create fixture utilities in `tests/fixtures/studioMcpTools.ts` for two organizations, read-only and mutating agent configurations, a saved legacy tool and step selection, a data-only read tool, an isolated PostgreSQL schema, and an after-commit response-loss hook. Reuse the repository’s existing fixture and migration conventions from `tests/organizationStrategyAtomicity.test.ts` and `tests/cliMcpBridge.test.ts`.

## Phase 2 — Shared foundation

- [X] T003 Define the canonical operation IDs, scoped grant and trusted-invocation types, typed result/error union, and injected Studio handler interface in `src/tools/studioToolContracts.ts` and `packages/types/src/index.ts`. Use nonblank request IDs of at most 200 characters, the 1 MiB request and 256 KiB serialized result ceilings, strict named fields, safe recovery details, and the unchanged legacy envelope as a separate projection.
- [X] T004 Implement the trusted run actor in `apps/server/src/runtime/studioToolRunContext.ts`, `apps/server/src/runtime/runAccessCheckpoint.ts`, and `apps/server/src/compiler/workflowCompiler.ts`. Bind organization, live run, execution step, agent, and snapshot selection. Revalidate current membership. Require an explicit authorized agent for protected workflow tool nodes and fail closed for absent or invalid context, including tool-test calls without a real run.
- [X] T005 [P] Add `infrastructure/studio/migrations/031_studio_tool_authority.sql` after the current migration sequence. Create the scoped policy and receipt tables with RLS, explicit application/worker grants, and the deletion fence from `infrastructure/studio/migrations/027_deletion_fence.sql`. Enforce “One current policy per organization/agent” and the receipt key `tenantId + subjectKind + subjectId + operation + requestId`.
- [X] T006 Add transaction-scoped policy reads, versioned updates, and receipt reservation/finalization to `src/studio/contracts.ts`, `src/studio/infrastructure/postgres-studio-store.ts`, and `src/studio/infrastructure/in-memory-studio-store.ts`. Persist the versioned normalized-input fingerprint, safe result and reauthorization references, and commit time. Honor “No independently committed pending row” and “Store no raw model inputs.” Keep the staging adapter behaviorally equivalent in tests.
- [X] T007 Define built-in descriptors and stable reserved IDs in `src/tools/studioToolCatalog.ts`. Publish live handler-backed records through registry list/get in `src/studio/infrastructure/postgres-studio-store.ts` and `src/studio/infrastructure/in-memory-studio-store.ts`. Guard reserved IDs and normalized call names across creation, duplication, and imports in `apps/server/src/api/studio/toolService.ts` and `apps/server/src/api/studio/workspaceService.ts`. Preserve existing `studio_task_tool` records and keep one story’s unpublished descriptors out of the other story’s discovery.
- [X] T008 [P] Implement operation and resource policy in `apps/server/src/studio/studioToolPolicyService.ts`. Intersect current enabled assignment, snapshot selection, and scoped invocation grants. Treat “Explicit empty policy denies invocation and delegation” separately from an absent legacy policy. Keep invocation and delegation grants distinct, validate every supplied reference and same-organization scope, and give foreign and missing resources the same public outcome.
- [X] T009 [P] Implement `apps/server/src/studio/studioToolMutationService.ts` and its operation-owned transaction in `src/studio/infrastructure/organizationJobScope.ts` and `src/studio/infrastructure/withOrganization.ts`. Arbitrate concurrent receipts, re-read a winning claim after commit, and compare versioned normalized supplied inputs without inferred defaults. Recheck permission and safe references before replay. Commit domain writes, required outbox records, success audit, and receipt together, then deliver success after the outer commit. Audit committed, replayed, denied, conflicted, and failed attempts using safe agent, organization, run, operation, and outcome fields, with a sanitized operator log if scoped audit cannot be used.
- [X] T010 Register the administrator policy endpoint in `apps/server/src/api/studio/agentRoutes.ts`, `apps/server/src/api/studio.ts`, and `apps/server/src/auth/organizationRoutePermissions.ts`. Require `agent_org.manage` for GET/PUT, enforce the PUT version precondition, validate scoped tool references, and audit changes. Keep ordinary agent save, duplicate, import, and model inputs from setting policy.
- [X] T011 Wire the protected Studio dispatch and discovery callbacks in `src/tools/toolRuntime.ts`, `src/tools/toolExecutorFactory.ts`, `src/agents/runtime/toolBinding.ts`, `apps/server/src/studio/studioToolComposition.ts`, and `apps/server/src/index.ts`. Route before the generic idempotency cache, use current grants on known-name calls and replays, and apply server authorization plus any required workflow approval. Advertise only implemented and authorized operations. Return safe typed errors for unavailable durable agent writes and keep generic execution on its existing path.
- [X] T012 [P] Connect protected discovery, invocation and error rendering through `src/agents/runtime/cliAgentExecutor.ts`, `src/agents/runtime/cliMcpBridge.ts`, and `src/agents/runtime/cliMcpStdioBridge.cjs`. Carry the trusted actor, preserve the identity of a redelivered invocation, emit a complete JSON text item and matching `isError`, and keep raw arguments, payloads, and internal errors out of execution traces.
- [X] T013 [P] Connect protected discovery and local calls through `src/agents/runtime/apiAgentExecutor.ts`. Recheck current discovery at tool binding and grants per call, preserve trusted invocation identity through redelivery, and pass the same typed result into ReAct without raw telemetry payloads.
- [X] T014 Extend scoped cleanup in `apps/server/src/organization/organizationPurgeWorker.ts` and `src/studio/infrastructure/postgres-studio-store.ts` to remove policy and receipt records while applying the existing organization's audit lifecycle. Cover organization deletion and in-memory parity in `src/studio/infrastructure/in-memory-studio-store.ts`.
- [X] T015 Verify the shared authorization, run actor, admin write boundary, and receipt/audit behavior in `tests/studioMcpTools.foundation.test.ts`. Exercise forged input, known-name calls, mid-run revocation, attempts without a trusted actor, retry scope and authorization, and no secret-bearing logs. Run the existing CLI/ReAct tests before enabling either story.

**Checkpoint** The registry, trusted invocation, policy, transaction, audit, and transports can support a protected operation without a dependency on either user story.

## Phase 3 — User Story 1 (P1) — Manage tasks on the Studio board

**Goal** An authorized agent can manage Studio’s task board through seven explicit operations or its saved legacy tool.

**Independent test** In a real local Codex run and an in-process run, create a task, read the returned ID and revision, move it, and verify one card with that ID on the board. Exercise list, bulk creation, assignment, comments, and the legacy path without relying on `agent_create`.

### Tests for User Story 1

- [X] T016 [P] [US1] Add contract cases for all seven board tools and the saved `studio_task_tool` envelope in `tests/studioMcpTools.contract.test.ts`, using `specs/025-studio-tools-mcp/contracts/input-schemas.json` and `specs/025-studio-tools-mcp/contracts/studio-tools.md`. Cover required and conditional fields, bounds, aliases, defaults, structured conflict and denial details, forbidden input, and input/output compatibility per action.
- [X] T017 [P] [US1] Add Studio UI-route, CLI bridge, in-process run, and legacy compatibility fixtures in `tests/studioMcpTools.runtime.test.ts`. Assert catalog filtering, denial by name, indistinguishable foreign and missing requests, valid board-only moves, status conflict recovery, listing, assignment and comment parity, and unchanged legacy selections.
- [X] T018 [P] [US1] Add PostgreSQL restart and two-writer cases in `tests/studioMcpTools.persistence.test.ts`. Assert one task and assignment event after lost-response replay, distinct intentional requests, changed inputs under the same ID, rollback before commit or after outbox failure, atomic bulk create, comment deduplication, and one winner when two agents or a UI writer and an agent race the same revision. Include a status that changes away and back, a racing run reconciler, scoped app/worker roles, alias and receipt isolation, and organization purge.

### Core board workflow

- [X] T019 [US1] Add `infrastructure/studio/migrations/032_studio_task_tool_board.sql` with a store-owned opaque task revision and an organization-scoped alias table. “Backfill existing rows and generate a fresh token on every actual task change.” Enforce “Unique `tenantId + alias`, task ID” and add role grants, tenant RLS, and the deletion fence.
- [X] T020 [US1] Expose read revisions, update-only compare-and-save, and deterministic task/dependency row locking in `src/studio/contracts.ts`, `src/studio/infrastructure/postgres-studio-store.ts`, `src/studio/infrastructure/in-memory-studio-store.ts`, and `packages/types/src/index.ts`. Return the persisted token in every task projection, keep revision generation store-owned, and preserve the current status on non-status patches.
- [X] T021 [US1] Reuse scoped task creation and detail reads in `apps/server/src/api/studio/taskService.ts`. Enforce a nonblank title of at most 200 characters, a 2,000-character description cap, Medium and Backlog defaults, no direct creation as Completed or Failed, and accessible assignees, workflow, parent, and dependency references with existing cycle and gating rules and at most 100 dependency IDs. “New tasks belong to an active project and, where required, an active workspace in it.” Return null for an implicit workspace and validate any explicitly supplied reference. Persist applicable one-time naming and qualifying assignment outbox effects with strict creation.
- [X] T022 [US1] Implement the shared revision-checked board move in `apps/server/src/api/studio/taskService.ts` using the canonical status and alias rules in `packages/types/src/index.ts`. Check the expected revision under the target and dependency locks, re-evaluate changed dependency membership, and gate Queued, Running, Waiting for Human, and Completed on dependency completion. Enforce the 500-character reason cap, keep runtime-owned fields, return unchanged on the current same-status request, and return visible current status, revision, and legal targets on conflict or validation failure.
- [X] T023 [US1] Apply revisions to status-bearing and snapshot-derived writers in `apps/server/src/api/studio/taskService.ts`, `apps/server/src/api/studio/projectService.ts`, and `apps/server/src/runtime/runExecutor.ts`. Re-read and re-evaluate on a compare-and-save conflict, preserve current state when updating other fields, and retain separate Start, Pause, Resume, Cancel, and Retry behavior.
- [X] T024 [US1] Route task GET, create, and status-bearing PATCH/PUT through the shared behavior in `apps/server/src/api/studio/taskRoutes.ts`. Carry the observed revision and forward the optional human `Idempotency-Key` into the common mutation receipt, retain the manual inline-project path, and return typed conflict recovery when an old REST caller attempts a move without a revision.
- [X] T025 [P] [US1] Carry revisions and per-action request keys from the board and task detail in `apps/web/src/lib/taskBoard.ts`, `apps/web/src/hooks/useTasksQuery.ts`, `apps/web/src/components/tasks/detail/useTaskDraft.ts`, and `apps/web/src/app/(authenticated)/o/[orgSlug]/tasks/page.tsx`. Reuse the key on transport retry and surface the latest state before refreshing after a conflict.
- [X] T026 [P] [US1] Register `task_get`, `task_create`, and `task_transition` against the common operation layer in `apps/server/src/studio/studioBoardToolHandlers.ts` and `apps/server/src/studio/studioToolComposition.ts`. Enforce scope for visible fields, require assignment authority on create with assignees, require `expectedRevision` on explicit transitions, and return stable IDs and committed revisions using the structured contract.
- [X] T027 [US1] Verify the live core workflow with local Codex, the in-process runtime, and Studio before publishing the other board handlers. Capture the discovered names, run IDs, matching task IDs, the final get result, visible column, and absence of an implicit execution command in `specs/025-studio-tools-mcp/verification.md` using `specs/025-studio-tools-mcp/quickstart.md`.

### Complete the board story

- [X] T028 [US1] Implement scoped `task_list` and atomic `task_bulk_create` in `apps/server/src/api/studio/taskService.ts` and `apps/server/src/studio/studioBoardToolHandlers.ts`. List by status, project, workspace, and assignee with a nonnegative offset and limit 1–100, default 20. Return a byte-aware continuation and visible total. Validate 1–100 ordered create items with the single-create rules before committing every record and effect, and return the safe zero-based failing index on rejection.
- [X] T029 [US1] Add `task_assign` in `apps/server/src/api/studio/taskService.ts`, `apps/server/src/api/studio/taskRoutes.ts`, and `apps/server/src/studio/studioBoardToolHandlers.ts`. Require an existing visible primary, accept up to 31 additional assignees, deduplicate with the primary first, and use the same domain path for UI assignment. Derive one event key from task identity and committed revision for a newly set or changed primary in canonical Backlog or Ready. An unchanged primary, a status-only move, and other statuses produce zero assignment events.
- [X] T030 [P] [US1] Extract shared comment creation, scoped reads and wake behavior into `apps/server/src/api/studio/taskCommentService.ts`, then wire `apps/server/src/api/studio/taskCommentRoutes.ts` and forward its optional human `Idempotency-Key` into the common mutation receipt. Carry a per-action key through the existing client in `apps/web/src/components/tasks/detail/TaskCommentsSection.tsx`. Enforce nonblank content and the 10,000-character limit after trimming. Use trusted author identity, authorized mentioned agents, current-assignee fallback and self-wake suppression. Commit the comment and events together with existing comment/recipient keys. Page requested comments at 1–50, default 20, from a nonnegative offset.
- [X] T031 [US1] Persist and purge tenant-scoped legacy creation aliases in `src/studio/contracts.ts`, `src/studio/infrastructure/postgres-studio-store.ts`, and `src/studio/infrastructure/in-memory-studio-store.ts`. Insert the alias with its new task, reject reusing it for an independent create in the same organization, and resolve it only within scope. Track the observed revision actually delivered for `organization + agent + run + execution step + taskId` in `src/tools/studioTaskObservations.ts`; expire it with the step and require a fresh read when absent or ambiguous.
- [X] T032 [US1] Register `task_comment_add`, connect the scoped comment query to `task_get`, and translate all seven saved legacy actions in `apps/server/src/studio/studioBoardToolHandlers.ts`, `src/tools/studioTaskToolExecutor.ts`, and `src/tools/leadOrchestratorBoardBridge.ts`. Preserve registry IDs, step selections, flat/params inputs, response fields, and safe historical error mappings. Translate aliases and unambiguous in-scope defaults, preserve comments by default on legacy get with continuation only as required by the byte ceiling or requested page, ignore author overrides, and use scoped grants and a stable logical request identity through the same receipt path. Close the direct-store legacy execution path.
- [X] T033 [US1] Complete P1 end-to-end verification in `apps/web/e2e/studio-tools-mcp.spec.ts` and `specs/025-studio-tools-mcp/verification.md`. Run the P1 CLI, local, PostgreSQL and UI cases, including exact assignment and wake event counts. Update historical assertions for intentional parity changes in `tests/studioTaskTool.test.ts`, `tests/studioTaskToolContract.test.ts`, and `tests/leadOrchestratorBoardE2E.test.ts`.

**Checkpoint** US1 is ready when the live task journey, all seven operations, the saved path, and the UI/CLI/local parity gates pass with agent creation absent.

## Phase 4 — User Story 2 (P2) — Create a persistent agent

**Goal** An agent with independent creation and delegation authority can register a persistent Studio agent that an authorized user can later assign work to.

**Independent test** Enable only `agent_create` and an already registered eligible data-only tool. In a CLI or in-process run, create an agent with that delegated grant, find its stable ID in Studio, verify creation produced zero assignments and runs, and then assign an existing task through the normal UI.

### Tests for User Story 2

- [X] T034 [P] [US2] Add `agent_create` contract and delegation cases in `tests/studioMcpTools.agentCreate.contract.test.ts` using `specs/025-studio-tools-mcp/contracts/input-schemas.json`. Cover nonblank name, request ID, optional approved profile, supported read/write access and organization/project/workspace scopes, empty grants, unknown and inaccessible grants, an overbroad scope, mixed grants, and forged ownership, organization, flags, and credentials.
- [X] T035 [P] [US2] Add P2 CLI, in-process, REST parity, and PostgreSQL restart cases in `tests/studioMcpTools.agentCreate.integration.test.ts`. Assert list/assignment eligibility, zero writes for a board-only caller or prohibited delegation, no inheritance or creation side effects, one ID and grant set on response-loss replay, distinct identical-name requests, changed-input conflict, and safe denial and audit of replay after revocation.

### Implementation for User Story 2

- [X] T036 [US2] Implement protected creation and delegation decisions in `apps/server/src/studio/studioAgentCreationPolicy.ts`. Require a grant independent of board permissions and verify each tool, access level and narrower or equal scope. Permit the existing approved data-only fixture when P1 is absent and recheck its approved definition at discovery and invocation. Forbid administrative, credential, onward-delegation, and creation grants to the child. Resolve a permitted provider/model profile and an active trusted human owner under the stored run provenance.
- [X] T037 [P] [US2] Split shared normalization and agent defaults from persistence in `apps/server/src/api/studio/agentService.ts`. Add server-generated insert-only persistence in `src/studio/contracts.ts`, `src/studio/infrastructure/postgres-studio-store.ts`, and `src/studio/infrastructure/in-memory-studio-store.ts`. Enforce “Stable ID and organization with the trusted human owner, ordinary agent classification.” Enforce “No caller-supplied ID, tenant, owner, system designation, backend credentials, raw backend settings, or execution policy escalation” at the protected boundary and preserve the normal list and assignability behavior.
- [X] T038 [US2] Implement `agent_create` in `apps/server/src/studio/studioAgentToolHandlers.ts`, register it in `apps/server/src/studio/studioToolComposition.ts`, and reuse supported creation logic and the shared receipt for an optional human `Idempotency-Key` in `apps/server/src/api/studio/agentRoutes.ts`. Carry a per-action key from `apps/web/src/app/(authenticated)/o/[orgSlug]/org/agents/page.tsx` through `apps/web/src/services/workflowService.ts`. Validate all grants before saving anything and enforce “Child policy and agent record commit together.” Persist the scoped child policy, record, original safe result, and audit in one mutation transaction. Omitted grants create an empty set. Return the stable ID and approved grants without assigning a task or starting a run.
- [X] T039 [US2] Complete the P2 UI journey in `apps/web/e2e/studio-tools-mcp.spec.ts` and record the independent CLI, local, PostgreSQL, and normal UI assignment verification in `specs/025-studio-tools-mcp/verification.md`. Use an existing eligible tool and board task, with all new board tools absent from the creator’s effective configuration.

**Checkpoint** US2 is ready when the stable ID is visible and assignable, a lost response replays the original agent, and each denied creation leaves zero agent and grant records.

## Phase 5 — Cross-cutting verification

- [X] T040 [P] Exercise additive migrations, scoped application and worker roles, receipt and alias isolation, and organization purge on an isolated PostgreSQL database using `tests/studioMcpTools.persistence.test.ts` and `infrastructure/studio/migrate.cjs`. Record executed database cases and scope checks in `specs/025-studio-tools-mcp/verification.md`.
- [X] T041 [P] Run all Studio MCP feature tests and the existing full Jest suite, root TypeScript check, server/web builds, and Playwright command using `tsconfig.json`, `package.json`, `apps/server/package.json`, and `apps/web/package.json`. Run the full feature suite with `pnpm test --runInBand --testPathPattern studioMcpTools` so it includes tests specific to agent creation. Reconcile command examples in `specs/025-studio-tools-mcp/quickstart.md`.
- [X] T042 Verify equivalent UI, live CLI, and in-process results, response loss and restart, mid-run revocation, and the audit redaction matrix across both stories. Record the observed results and any environment blockers in `specs/025-studio-tools-mcp/verification.md` against `specs/025-studio-tools-mcp/spec.md`.

## Dependencies and execution order

| Work | Prerequisite and sequencing |
| --- | --- |
| Setup | T001 and T002 can start together. |
| Shared foundation | After setup, T003 and T005 can start independently. T004 uses T003. T006 uses T003 and T005, then T007, T008 and T009 build on that foundation. T010 needs T007 and T008. T011 needs T004 and T007–T010. T012 and T013 use T011 in different runtime files. Complete T014 after persistence wiring and T015 after the foundation is integrated. |
| US1 tests and core | T016–T018 start after T015. Write and run the new failing cases before T019–T026. T020 uses T019. T021–T024 form the server sequence. T025 and T026 can run together after T024. T027 is the live core checkpoint. |
| US1 remaining board | After T027, T028–T029 extend the common task service. T030 builds the comment service in separate files. T031 uses the board migration and common stores. T032 depends on T028–T031. T033 verifies the full story. |
| US2 | T034 and T035 can start after T015 without US1. Complete test fixtures before T036 and T037, which can run together. T038 combines policy and persistence. T039 verifies the story without the new board tools. |
| Shared file coordination | Sequence edits to shared store contracts, composition, and the common Playwright file when US1 and US2 are staffed concurrently. Either story can register its own handlers and run its own acceptance gate first. |
| Final verification | T040 and T041 can run after both story checkpoints using isolated fixtures and separate primary outputs. Finish T042 after the verification runs. |

## Parallel examples

| Story | Independent work after prerequisites |
| --- | --- |
| US1 board | Write T016 contract, T017 runtime, and T018 database tests in separate files before starting T019. After the core routes are stable, T025 handles web revisions while T026 wires server dispatch. After T027, T030 can proceed alongside the list/assignment server work. |
| US2 agent creation | Write T034 and T035 in separate files. Once the tests exist, T036 handles delegated authority and profile selection while T037 prepares and persists the agent record. |

## Acceptance traceability

| Spec coverage | Tasks and gate |
| --- | --- |
| P1.1–P1.2, FR-001, FR-002, FR-005, SC-001–SC-002 | T016–T018, T021, T024–T029, T033 |
| P1.3, P1.7, FR-007, FR-011, SC-003 | T004, T008, T011–T013, T015–T017, T031–T033 |
| P1.4–P1.6, FR-003, FR-004, FR-012, SC-003, SC-005 | T009, T018–T024, T027, T033 |
| P1.8–P1.9, FR-006, FR-013, FR-014 | T009, T012–T018, T028–T033, T042 |
| P2.1–P2.4, FR-008–FR-010, FR-011–FR-014, SC-004–SC-005 | T008–T015, T034–T039, T042 |

## Implementation strategy

1. Complete the shared setup and foundation. Keep protected discovery limited to operations whose handlers are ready.
2. Build the P1 core journey and pass T027 before adding listing, bulk creation, assignment, comments and the saved-tool adapter. Complete the full P1 checkpoint at T033 for the board MVP.
3. Deliver P2 on the same foundation with its own acceptance gate at T039. It can be implemented independently of the seven new board tools.
4. Close with the database, test/build, live runtime and operator audit evidence in T040–T042.


## Phase 6: Convergence

- [X] T043 Map `ConfigurationValidationError` from `assertNoCredentials` in `apps/server/src/studio/studioAgentCreationPolicy.ts`, `apps/server/src/studio/studioToolMutationService.ts`, and `apps/server/src/api/studio/studioRestMutation.ts` to non-retryable `INVALID_INPUT` (HTTP 400) instead of `TEMPORARILY_UNAVAILABLE` (HTTP 503) per FR-010 (contradicts)
- [X] T044 Close the remaining direct-store fallback path for `studio_task_tool` in `src/tools/toolExecutorFactory.ts`, `src/tools/studioTaskToolExecutor.ts`, and `src/tools/leadOrchestratorBoardBridge.ts` so legacy board execution cannot bypass the protected Studio adapter per FR-007 (partial)
- [X] T045 Add `BOARD_CONFLICT` re-read and re-evaluation handling for revisioned task writes in `apps/server/src/runtime/runExecutor.ts`, `apps/server/src/api/studio/projectService.ts`, and `apps/server/src/api/studio/taskService.ts` run-completion subscribers per FR-003 (partial)
- [X] T046 Record sanitized operator audit or fallback operator logs for mutating attempts denied without complete trusted context in `apps/server/src/studio/studioToolComposition.ts`, and route unassigned `studio_task_tool` known-name denials in `src/agents/runtime/cliMcpBridge.ts` and `src/agents/runtime/apiAgentExecutor.ts` through audited legacy `UNAUTHORIZED_ACTION` responses per FR-014 (partial)
- [X] T047 Populate safe `details.field` and zero-based `details.itemIndex` on schema-level `INVALID_INPUT` errors in `apps/server/src/studio/studioToolComposition.ts` and include safe `field` and visible blocker details on `task_create` `DEPENDENCY_BLOCKED` errors in `apps/server/src/studio/studioBoardToolHandlers.ts` per FR-013 (partial)
- [X] T048 Sanitize the error code emitted in `tool.failed` execution traces for protected tool exceptions in `src/agents/runtime/cliMcpBridge.ts` so raw internal error codes are never leaked per FR-014 (partial)
- [X] T049 Enforce reserved Studio catalog ID and normalized call name guards in `apps/server/src/api/studio/toolService.ts` and `apps/server/src/api/studio/workspaceService.ts` so rejected create, update, duplicate, and import requests return a 4xx `ApiError` instead of HTTP 500 per plan: Tool catalog and service guards (partial)
- [X] T050 Accept legacy board status aliases `paused` and `in_review` in `TASK_STATUSES` in `apps/server/src/api/studio/taskService.ts` for REST parity with Studio's canonical status mapping per FR-002 (partial)
- [X] T051 Enforce the organization deletion fence on `putStudioToolPolicy`, `claimStudioToolReceipt`, and `insertStudioTaskAlias` and verify agent existence on `putStudioToolPolicy` in `src/studio/infrastructure/in-memory-studio-store.ts` for PostgreSQL store parity per plan: In-memory store parity (partial)
- [X] T052 Expand Jest coverage across `tests/studioMcpTools.foundation.test.ts`, `tests/studioMcpTools.contract.test.ts`, `tests/studioMcpTools.runtime.test.ts`, `tests/studioMcpTools.persistence.test.ts`, `tests/studioMcpTools.agentCreate.contract.test.ts`, and `tests/studioMcpTools.agentCreate.integration.test.ts` to cover `INVALID_TRANSITION`, `DEPENDENCY_BLOCKED`, unchanged-primary and status-only zero-event checks, CLI foreign-reference checks, missing-actor and no-secret-log foundation checks, full field-bound and legacy envelope contracts, `studio_tool_policies` RLS/purge, and `agent_create` CLI/ReAct/REST parity and overbroad-scope rejection per SC-002 (partial)
- [X] T053 Originate a per-action `Idempotency-Key` in `apps/web/src/app/(authenticated)/o/[orgSlug]/org/agents/page.tsx` and pass it through `apps/web/src/services/workflowService.ts` for agent creation retries per T038 (partial)
- [X] T054 Extend `apps/web/e2e/studio-tools-mcp.spec.ts` to verify agent/MCP-driven board and persistent agent creation flows and event counts alongside the Studio UI checks per SC-001 (partial)

## Phase 7: Convergence

- [X] T055 Preserve a safe `details.field` (and an existing batch `itemIndex`) when board domain validation rejects an input in `apps/server/src/studio/studioBoardToolHandlers.ts`, including a comment over 10,000 characters after trimming, a missing workspace on a project with explicit active workspaces, and a dependency cycle, per FR-013 (partial)
- [X] T056 Treat multiple distinct revisions delivered for the same organization, agent, run, execution step, and task as ambiguous, and drop that binding when the step ends, in `src/tools/studioTaskObservations.ts` so a legacy transition without one trusted observation returns `BOARD_CONFLICT` with authorized recovery fields per spec: Legacy inputs assumption (partial)
