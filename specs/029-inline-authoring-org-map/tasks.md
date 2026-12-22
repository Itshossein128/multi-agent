---

description: "Actionable, dependency-ordered task list for Feature 029: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map"
---

# Tasks: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map

**Input**: Design documents from `/specs/029-inline-authoring-org-map/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/inline-authoring-architect-org-map.md`, `quickstart.md`

**Tests**: Explicitly requested across unit, server integration, frontend component, and Playwright E2E layers. Write story tests first or alongside implementation and ensure all tests pass before marking each checkpoint complete.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) to enable independent implementation, testing, and incremental delivery.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Which user story this task belongs to (`[US1]`–`[US5]`)
- Exact repository-relative file paths are included in every task description.

---

## Phase 1: Setup (Shared Types & Contracts)

**Purpose**: Establish shared TypeScript contracts in `@multi-agent/types` used across backend and frontend stories.

- [X] T001 Create shared domain contracts (`AgentWorkflowImpactEntry`, `AgentImpactSummary`, `WorkflowArchitectMode`, `WorkflowArchitectSynthesizeRequest`, `ProposedAgentSpec`, `ScaffoldRoleBinding`, `WorkflowArchitectModelDisclosure`, `WorkflowScaffoldValidationSummary`, `WorkflowScaffoldProposal`, `CommittedRoleBinding`, `WorkflowArchitectCommitRequest`, `WorkflowArchitectCommitResponse`, `GovernanceHealthSeverity`, `GovernanceHealthKind`, `GovernanceHealthSignal`, `TopologyAgentNode`, `TopologyWorkflowNode`, `TopologyToolGroup`, `TopologyMemoryNamespace`, `OrganizationTopologyResponse`) in `packages/types/src/authoringTopology.ts`
- [X] T002 Export all new types from `packages/types/src/authoringTopology.ts` via `packages/types/src/index.ts` and verify `packages/types` compiles cleanly

---

## Phase 2: Foundational (Authoritative RBAC & Shared Store/Client Plumbings)

**Purpose**: Core server permission guards and shared frontend API helpers that block all user stories.

**⚠️ CRITICAL**: Complete Phase 2 before starting user story phases.

- [X] T003 Audit and enforce non-viewer organization write permission checks (`403 ORGANIZATION_PERMISSION_DENIED` for `viewer` roles using `requirePermission` / `principal.permissions`) on agent mutation routes in `apps/server/src/api/studio/agentRoutes.ts`, workflow mutation routes in `apps/server/src/api/studio/workflowRoutes.ts`, and organization mutation routes in `apps/server/src/organization/organizationRoutes.ts`
- [X] T004 [P] Add shared `getAgentImpact`, `duplicateAgent`, `getArchitectCapabilities`, `synthesizeWorkflowScaffold`, and `commitWorkflowScaffold` HTTP client methods (preserving `assertNoCredentials`, `Idempotency-Key` header support, and org-scoped BFF routing) in `apps/web/src/services/workflowService.ts`
- [X] T005 [P] Create typed client for `/studio/organization`, `/studio/organization/topology`, reporting-line updates, goal CRUD, strategy proposals, and delegation in `apps/web/src/services/organizationService.ts`

**Checkpoint**: Shared contracts, RBAC write guards, and typed service clients are ready; user stories US1–US5 can now proceed.

---

## Phase 3: User Story 1 - Edit, Clone, and Create Agents Inline on the Workflow Canvas (Priority: P1) 🎯 MVP

**Goal**: Allow designers to inspect, edit, clone-for-step, and create agents directly from a slide-over drawer in Workflow Studio without leaving the canvas or losing unsaved workflow edits/history, with an accurate Shared Impact Banner and read-only viewer enforcement.

**Independent Test**: Open a workflow with a shared agent, make an unsaved canvas edit, open `InlineAgentDrawer`, verify Shared Impact Banner workflow/step counts, save changes without discarding the unsaved workflow edit, clone the agent for only the selected step, create a new agent inline from an unlinked step and from `NodePalette`, and verify `viewer` role sees read-only controls while secret inputs fail validation.

### Tests for User Story 1

- [X] T006 [P] [US1] Write server integration tests for `GET /studio/agents/:id/impact` (counting both `agent` nodes with `config.agentId` and `dynamic_fanout` nodes with `config.targetAgentId`, strict tenant scoping, `404` on missing/foreign agent), `POST /studio/agents/:id/duplicate`, `assertNoCredentials` rejection, and `403` for `viewer` writes in `tests/agentImpactAndInlineAuthoring.test.ts`
- [X] T007 [P] [US1] Write frontend component tests for `InlineAgentDrawer` (preserves unsaved `useWorkflowStore` draft & undo history, displays accurate merged Shared Impact Banner, warns on unsaved inline edits when closing, executes "Clone as new agent for this step" without mutating other workflows, supports inline creation from unlinked nodes and NodePalette, and enforces read-only UI for `viewer` role) in `tests/inlineAgentDrawer.test.tsx`

### Implementation for User Story 1

- [X] T008 [P] [US1] Implement `AgentService.impact(id, principal): Promise<AgentImpactSummary>` scanning tenant-readable saved workflows for `agent` (`config.agentId`) and `dynamic_fanout` (`config.targetAgentId`) references in `apps/server/src/api/studio/agentService.ts`
- [X] T009 [US1] Register `GET /agents/:id/impact` route delegating to `agents.impact(c.req.param("id"), c.get("principal"))` in `apps/server/src/api/studio/agentRoutes.ts` (depends on T008)
- [X] T010 [P] [US1] Create pure `mergeAgentImpactWithDraft(serverImpact, currentDraft)` helper that reconciles saved org-wide impact with unsaved additions/removals on the active canvas in `apps/web/src/lib/workflow/agentImpact.ts`
- [X] T011 [US1] Add `upsertAgentRecord`, `cloneAgentForNode` (calls `duplicateAgent`, inserts cloned agent into `agents`, updates only `nodeId`'s `config.agentId` via `WorkflowHistory`, recomputes `issues`), and `bindNewAgentToNode` actions (preserving `isDirty` and undo/redo history) in `apps/web/src/store/useWorkflowStore.ts`
- [X] T012 [US1] Build accessible, focus-trapped slide-over `InlineAgentDrawer` (`mode: "edit" | "create"`, `readOnly` support, Shared Impact Banner with collapsible affected workflows list, "Clone as new agent for this step" button, secondary "Open full agent page" link, unsaved-drawer-edit confirmation on Escape/close, reusing `AgentBackendPanel` and `AgentToolsPanel`, enforcing `assertNoCredentials`) in `apps/web/src/components/workflow/InlineAgentDrawer.tsx` (depends on T010, T011)
- [X] T013 [US1] Mount `InlineAgentDrawer` in design mode only (disabled during Live / Time-Travel Replay mode, preserving `showDataflowOverlay`) and manage open/close state in `apps/web/src/components/workflow/WorkflowEditor.tsx` (depends on T012)
- [X] T014 [P] [US1] Replace `window.confirm` + `router.push` in `AgentForm` with an **Edit Agent Inline** button (plus a **Create Agent Inline** button when `config.agentId` is unlinked) that triggers `InlineAgentDrawer` in `apps/web/src/components/workflow/properties/NodeForms.tsx`
- [X] T015 [P] [US1] Add a **+ New Agent** inline creation button in the Agents section of `apps/web/src/components/workflow/NodePalette.tsx` wired to open `InlineAgentDrawer` in `create` mode

**Checkpoint**: User Story 1 is independently functional, verified by `tests/agentImpactAndInlineAuthoring.test.ts` and `tests/inlineAgentDrawer.test.tsx`, and deliverable as MVP.

---

## Phase 4: User Story 2 - Describe a Workflow in Plain Language and Confirm the Scaffold (Priority: P1)

**Goal**: Enable designers to describe a multi-agent workflow in plain language from `CreateWorkflowDialog` or the empty canvas, synthesize a server-validated draft (using an authorized org model with pre-generation disclosure or graceful deterministic fallback), review and adjust role-to-agent mappings before saving, and commit approved agents + workflow atomically.

**Independent Test**: Submit plain-language prompts with and without a configured generator model; confirm read-only synthesis writes zero agents/workflows; verify cancel leaves registry untouched; verify confirming creates approved agents and opens a valid workflow on the canvas with zero `MISSING_AGENT_CONFIG` errors.

### Tests for User Story 2

- [X] T016 [P] [US2] Write server unit and integration tests for `GET /studio/workflows/architect/capabilities`, `POST /studio/workflows/architect/synthesize` (prompt constraints: trimmed 10–4000 chars, optional name 1–200 chars, `assertNoCredentials`, metadata-only catalog matching, model-assisted + deterministic fallback when unconfigured or on model failure, server `validateWorkflow` check, zero DB writes), and `POST /studio/workflows/architect/commit` (transactional atomicity, `Idempotency-Key` deduplication, rollback on invalid agent/workflow, `403` for `viewer` role) in `tests/workflowArchitect.test.ts`
- [X] T017 [P] [US2] Write frontend component tests for `WorkflowArchitectPanel` and `CreateWorkflowDialog` Describe mode (model-usage disclosure, deterministic fallback banner, Review & Confirm preview with per-role existing-agent swap or inline new-agent approval, zero mutations on cancel, commit opens new workflow cleanly) in `tests/workflowArchitectUi.test.tsx`

### Implementation for User Story 2

- [X] T018 [P] [US2] Implement pure deterministic pattern-aware workflow synthesizer (`synthesizeDeterministicScaffold`) detecting archetype signals (`linear-pipeline`, `hierarchical-supervisor`, `evaluator-optimizer`, `autonomous-swarm`), parallel split/join reviewers, human approval gates, memory nodes, routing contracts/branches, and metadata-only role matching against existing enabled org agents and tools in `apps/server/src/api/studio/workflowArchitectDeterministic.ts`
- [X] T019 [US2] Implement `WorkflowArchitectService` (`capabilities(principal)`, read-only `synthesize(request, principal)` validating prompt 10–4000 chars / name 1–200 chars / `assertNoCredentials`, calling an authorized org model via server credential gateway when configured or falling back gracefully to `synthesizeDeterministicScaffold`, running `deserializeWorkflowDefinition` + `assertNoCredentials` + `validateWorkflow`, and transactional idempotent `commit(request, principal, idempotencyKey)` via `studioRestMutation` + `StudioStore.transaction`) in `apps/server/src/api/studio/workflowArchitectService.ts` (depends on T018)
- [X] T020 [US2] Register `GET /workflows/architect/capabilities`, `POST /workflows/architect/synthesize`, and `POST /workflows/architect/commit` (enforcing non-viewer write permission on POST routes) in `apps/server/src/api/studio/workflowArchitectRoutes.ts` and mount them inside `createStudioRouter` in `apps/server/src/api/studio.ts` (depends on T019)
- [X] T021 [US2] Build `WorkflowArchitectPanel` component featuring plain-language prompt input, optional archetype selector (`auto` or any of the 4 archetypes), pre-generation model disclosure & deterministic mode toggle, **Review & Confirm Scaffold** preview (archetype rationale, step/edge topology summary, validation issues summary, per-role existing-agent dropdown or editable proposed new-agent card), and idempotent **Create Workflow** commit action in `apps/web/src/components/workflow/WorkflowArchitectPanel.tsx` (depends on T004, T020)
- [X] T022 [US2] Integrate **Describe a Workflow** mode into `apps/web/src/components/workflow/CreateWorkflowDialog.tsx` and add a **Describe a Workflow** quick-entry card on the empty-canvas starter panel in `apps/web/src/components/workflow/FlowCanvas.tsx` (depends on T021)

**Checkpoint**: User Stories 1 and 2 both work independently; plain-language scaffolding is validated end-to-end with zero unintended registry writes.

---

## Phase 5: User Story 3 - Bind or Create Role Agents Across All Workflow Archetype Starters (Priority: P2)

**Goal**: Extend starter role binding and inline agent creation in `CreateWorkflowDialog` to all four workflow archetypes (`linear-pipeline`, `hierarchical-supervisor`, `evaluator-optimizer`, `autonomous-swarm`) so no starter lands with unlinked `MISSING_AGENT_CONFIG` placeholders.

**Independent Test**: Create a workflow of each of the 4 archetypes via `CreateWorkflowDialog`, binding roles with existing agents or inline-created agents (including from an empty org), and verify every created workflow opens valid on the canvas with zero unlinked-agent errors.

### Tests for User Story 3

- [X] T023 [P] [US3] Add unit tests covering starter graph generation for all 4 archetypes (`linear-pipeline`, `hierarchical-supervisor`, `evaluator-optimizer`, `autonomous-swarm`) with role bindings and inline agent creation inside `CreateWorkflowDialog` in `tests/workflowArchitectUi.test.tsx`

### Implementation for User Story 3

- [X] T024 [P] [US3] Extend `starters` and `starterWorkflow()` to support role-bound starter templates for `hierarchical-supervisor` (Supervisor, Worker), `evaluator-optimizer` (Generator, Evaluator), and `autonomous-swarm` (Lead Peer, Specialist Peer) with auto-arranged positions and valid archetype configs in `apps/web/src/lib/workflow/starters.ts`
- [X] T025 [P] [US3] Support optional `roleAgentIds` parameter in `scaffoldHierarchicalSupervisor`, `scaffoldEvaluatorOptimizer`, and `scaffoldAutonomousSwarm` in `apps/server/src/api/studio/topologyScaffolds.ts`
- [X] T026 [US3] Update `apps/web/src/components/workflow/CreateWorkflowDialog.tsx` to display archetype-specific starters for all 4 archetypes and embed an inline **+ Create new agent** trigger beside each role selector (reusing `InlineAgentDrawer` / inline agent creation form so empty orgs never hit a dead end) (depends on T012, T024)

**Checkpoint**: All four workflow archetypes support role-binding starters with inline agent creation and open cleanly with zero unlinked-agent errors.

---

## Phase 6: User Story 4 - Visualize and Manage the Organization Hierarchy and Goal Tree (Priority: P2)

**Goal**: Upgrade `/organization` ("Goals & Org") with an interactive React Flow **Visual Topology View** defaulting to the **Org Chart & Goal Hierarchy** lens, complete with a focused side inspector for reporting lines (with server cycle prevention), goals, strategy proposals, and delegation, plus a toggleable **List / Form View** preserving full parity.

**Independent Test**: Open `/organization` with multi-level reporting lines and nested goals, inspect the Org Chart & Goal Hierarchy lens, update a manager in place, verify direct and multi-hop reporting cycles are rejected with `"Reporting cycle detected"`, delegate a goal, toggle to List / Form View for parity, and confirm `viewer` role is read-only.

### Tests for User Story 4

- [X] T027 [P] [US4] Write server tests for `GET /studio/organization/topology`, multi-hop reporting-line cycle rejection (`A → B → C → A` and self-management returning `400 "Reporting cycle detected"`), strict tenant isolation, and `403` for `viewer` writes on `/studio/organization/*` in `tests/organizationTopology.test.ts`
- [X] T028 [P] [US4] Write frontend component tests for Org Chart & Goal Hierarchy rendering, side inspector reporting-line/goal/strategy/delegation actions, cycle error display, Visual ↔ List/Form View toggle parity, empty org guided state, and `viewer` read-only enforcement in `tests/organizationTopologyUi.test.tsx`

### Implementation for User Story 4

- [X] T029 [P] [US4] Implement pure `buildOrganizationTopology()` helper computing `TopologyAgentNode[]`, `TopologyWorkflowNode[]`, `TopologyToolGroup[]`, `TopologyMemoryNamespace[]` (metadata/counts only, never raw memory contents or secrets), and `GovernanceHealthSignal[]` (`disabled_agent_in_workflow`, `unassigned_goal`, `orphan_agent_no_reporting_line`, `shared_mcp_server`) in `apps/server/src/organization/organizationTopology.ts`
- [X] T030 [US4] Add `OrganizationService.topology(principal): Promise<OrganizationTopologyResponse>` in `apps/server/src/organization/organizationService.ts` and register `GET /organization/topology` in `apps/server/src/organization/organizationRoutes.ts` (keeping `GET /organization` backward compatible) (depends on T029)
- [X] T031 [P] [US4] Create pure `buildOrgChartLayout()` hierarchical tree layout helper (positioning CEO → Manager → Member reporting lines, orphan agents, owned goals, parent → child goal trees, and task/strategy badges) in `apps/web/src/components/organization/organizationTopologyLayout.ts`
- [X] T032 [P] [US4] Create accessible custom React Flow node components (`OrgAgentNode`, `OrgGoalNode`, and shared `HealthBadge` combining icons + text labels with color) supporting dark and light themes in `apps/web/src/components/organization/OrganizationTopologyNodes.tsx`
- [X] T033 [US4] Build `OrganizationTopologyInspector` side panel allowing authorized users to edit reporting lines (role + manager with server cycle error display), create/update goals, request CEO strategy proposals, and delegate goals in place, while rendering read-only for `viewer` roles in `apps/web/src/components/organization/OrganizationTopologyInspector.tsx` (depends on T005)
- [X] T034 [US4] Build `OrganizationTopologyCanvas` shell hosting the Org Chart & Goal Hierarchy lens (with zoom/fit/minimap, empty-org guided CTA, and node selection synced to `OrganizationTopologyInspector`) in `apps/web/src/components/organization/OrganizationTopologyCanvas.tsx` (depends on T031, T032, T033)
- [X] T035 [US4] Upgrade `apps/web/src/app/(authenticated)/o/[orgSlug]/organization/page.tsx` to load `/studio/organization/topology`, default to **Visual Topology View**, provide a prominent **Visual Topology** ↔ **List / Form View** toggle preserving all existing forms, and wire mutations to refresh both views cleanly (depends on T034)

**Checkpoint**: User Story 4 is independently functional and tested; operators can manage reporting lines and goal hierarchies visually or via List / Form View with full server-side cycle and RBAC protection.

---

## Phase 7: User Story 5 - Explore the Organization System Capability Map & Governance Health Signals (Priority: P3)

**Goal**: Add the **System Capability Map** lens to `/organization` Visual Topology View connecting Agents ↔ Workflows ↔ Tools / grouped MCP Servers ↔ Memory namespaces, with search/filter controls, visual Governance Health Signal badges, and 1-click navigation to Workflow Studio, Agent Detail, and scoped Memory Explorer.

**Independent Test**: Switch `/organization` Visual Topology View to **System Capability Map**, verify cross-workflow links across Agents, Workflows, MCP server groups, and Memory namespaces, filter by an MCP server or health signal, verify disabled-agent-in-workflow highlights clearly, and click through to Studio, Agent Detail, and Memory Explorer.

### Tests for User Story 5

- [X] T036 [P] [US5] Add unit tests for System Capability Map governance health signals (`disabled_agent_in_workflow`, `unassigned_goal`, `orphan_agent_no_reporting_line`, `shared_mcp_server`) and metadata-only memory namespace projections in `tests/organizationTopology.test.ts`
- [X] T037 [P] [US5] Add frontend component tests for the **System Capability Map** lens (search and entity/health-signal filter isolation, accessible health badges, and click-through links to `/org?workflowId=...`, `/org/agents/...`, and `/org/memory?scope=...&scopeId=...`) in `tests/organizationTopologyUi.test.tsx`

### Implementation for User Story 5

- [X] T038 [P] [US5] Add `buildCapabilityMapLayout()` and `filterCapabilityMap()` (search by agent/workflow/MCP server/memory scope + filter by entity type or `GovernanceHealthKind`, dimming or isolating matching subgraphs) in `apps/web/src/components/organization/organizationTopologyLayout.ts`
- [X] T039 [P] [US5] Add accessible custom React Flow nodes (`CapabilityWorkflowNode`, `CapabilityToolGroupNode`, `CapabilityMemoryNode`) with icon + text health signal badges in `apps/web/src/components/organization/OrganizationTopologyNodes.tsx`
- [X] T040 [US5] Extend `OrganizationTopologyInspector` with Workflow, Tool/MCP Group, and Memory Namespace detail panes including 1-click links to open in Workflow Studio (`/org?workflowId=<id>`), open Agent Detail (`/org/agents/<id>`), or open scoped Memory Explorer (`/org/memory?scope=<scope>&scopeId=<targetId>`) in `apps/web/src/components/organization/OrganizationTopologyInspector.tsx`
- [X] T041 [US5] Wire the **Org Chart & Goal Hierarchy** ↔ **System Capability Map** lens switcher, search input, entity-type filter chips, and Governance Health Signal summary filter bar into `apps/web/src/components/organization/OrganizationTopologyCanvas.tsx` (depends on T038, T039, T040)

**Checkpoint**: All 5 user stories (US1–US5) are complete and independently verified.

---

## Phase 8: Polish, E2E Verification & Cross-Cutting Concerns

**Purpose**: End-to-end Playwright coverage, theme/accessibility verification, documentation sync, graphify refresh, and full repo verification gates.

- [X] T042 [P] Write Playwright end-to-end journeys covering US1 (Inline Agent Drawer + Shared Impact + Clone for Step + Inline Create), US2/US3 (Describe → Scaffold Review/Cancel/Commit + multi-archetype starters), and US4/US5 (Visual Org Chart + Cycle Rejection + System Capability Map filtering & click-through + dark/light theme checks) in `apps/web/e2e/inline-authoring-architect-org-map.spec.ts`
- [X] T043 [P] Verify keyboard accessibility, focus trapping (`InlineAgentDrawer`, `CreateWorkflowDialog` Review preview), ARIA labels, responsive layouts, and compatibility with Dataflow Overlay (`027`) and Time-Travel Replay (`028`) across modified components in `apps/web/src/components/workflow/` and `apps/web/src/components/organization/`
- [X] T044 Run full repository verification gates (`pnpm test --runInBand`, `pnpm --filter server build`, `pnpm --filter web build`) and `graphify update .` to keep the codebase knowledge graph current, then validate all scenarios in `specs/029-inline-authoring-org-map/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately (`T001` → `T002`).
- **Phase 2 (Foundational)**: Depends on Phase 1; BLOCKS all user story phases (`T003`, `T004`, `T005`).
- **Phase 3 (US1 - P1 MVP)**: Depends on Phase 2. Fully independent of US2–US5.
- **Phase 4 (US2 - P1)**: Depends on Phase 2. Independent of US1 (can run in parallel with US1).
- **Phase 5 (US3 - P2)**: Depends on Phase 2 and reuses `InlineAgentDrawer` / inline agent creation from US1 (`T012`) and `CreateWorkflowDialog` updates from US2 (`T022`).
- **Phase 6 (US4 - P2)**: Depends on Phase 2. Fully independent of US1–US3 (can run in parallel with US1 and US2).
- **Phase 7 (US5 - P3)**: Builds directly on the Visual Topology canvas and `/organization/topology` endpoint delivered in Phase 6 (`T029`–`T035`).
- **Phase 8 (Polish & E2E)**: Runs after all desired user stories are complete.

### Parallel Opportunities

- **Phase 2**: `T004` (`workflowService.ts`) and `T005` (`organizationService.ts`) run in parallel with `T003` (server RBAC guards).
- **Cross-Story Parallelism after Phase 2**: US1 (`InlineAgentDrawer`), US2 (`WorkflowArchitectService`), and US4 (`OrganizationTopology`) touch disjoint backend/frontend files and can be executed in parallel by separate contributors or subagents.
- **Within US1**: `T006` + `T007` (tests), `T008` (server impact) + `T010` (client impact merge), and `T014` (`NodeForms.tsx`) + `T015` (`NodePalette.tsx`) can run in parallel.
- **Within US2**: `T016` + `T017` (tests) and `T018` (deterministic synthesizer) can start immediately in parallel.
- **Within US4**: `T027` + `T028` (tests) and `T029` (server topology builder) + `T031` (layout) + `T032` (React Flow nodes) can run in parallel.
- **Within US5**: `T036` + `T037` (tests) and `T038` (capability layout/filter) + `T039` (capability nodes) can run in parallel.

---

## Parallel Example: User Story 1 (MVP)

```text
# Parallel Batch A — Tests & Pure Logic:
- T006 [P] [US1] Server impact/duplicate/RBAC tests in tests/agentImpactAndInlineAuthoring.test.ts
- T007 [P] [US1] InlineAgentDrawer UI tests in tests/inlineAgentDrawer.test.tsx
- T008 [P] [US1] AgentService.impact() in apps/server/src/api/studio/agentService.ts
- T010 [P] [US1] mergeAgentImpactWithDraft() in apps/web/src/lib/workflow/agentImpact.ts

# Parallel Batch B — Canvas Entry Points (after T012 InlineAgentDrawer exists):
- T014 [P] [US1] AgentForm inline edit/create trigger in apps/web/src/components/workflow/properties/NodeForms.tsx
- T015 [P] [US1] NodePalette "+ New Agent" trigger in apps/web/src/components/workflow/NodePalette.tsx
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)
1. Complete **Phase 1 (Setup)** + **Phase 2 (Foundational)** (`T001`–`T005`).
2. Complete **Phase 3 (US1)** (`T006`–`T015`).
3. **STOP & VALIDATE**: Run `tests/agentImpactAndInlineAuthoring.test.ts`, `tests/inlineAgentDrawer.test.tsx`, and builds — designers can now edit, clone, and create agents inline on the canvas without ever leaving Studio.

### Incremental Delivery
1. **Increment 1 (MVP)**: Phase 1 + Phase 2 + US1 (`InlineAgentDrawer`, Shared Impact, Clone for Step, Inline Create).
2. **Increment 2**: US2 + US3 (Natural-Language Workflow Architect + Review & Confirm + all 4 archetype starters).
3. **Increment 3**: US4 + US5 (Visual Org Chart & Goal Hierarchy + System Capability Map & Governance Health Signals).
4. **Increment 4**: Phase 8 (Playwright E2E, a11y/theme audit, full verification gates, `graphify update .`).

---

## Phase 9: Convergence

- [X] T045 Wire a production model-assisted synthesizer into `WorkflowArchitectService` from `apps/server/src/api/studio.ts` so `GET /workflows/architect/capabilities` reports authorized org generators when credentials exist, `POST /workflows/architect/synthesize` calls the generator through the server credential gateway, the UI discloses model usage before generation, and model failure still falls back to deterministic scaffolding per FR-012 (missing)
- [X] T046 Extend `OrganizationTopologyInspector` in `apps/web/src/components/organization/OrganizationTopologyInspector.tsx` so Visual Topology View can create goals, edit goal details, and request CEO strategy proposals in place without switching to List / Form View per FR-019 (partial)
- [X] T047 Populate System Capability Map memory namespaces from active tenant memory metadata for organization, agent, workflow, and project scopes, including optional entry counts and never raw memory contents, in `apps/server/src/organization/organizationTopology.ts` and `apps/server/src/organization/organizationService.ts` per FR-021 (partial)
- [X] T048 Complete Playwright coverage in `apps/web/e2e/inline-authoring-architect-org-map.spec.ts` for Shared Impact (`shared-impact-banner`), scaffold cancel, reporting-cycle rejection, capability-map click-through, all four archetype starters, and dark/light theme checks per T042 (partial)
- [X] T049 Add a Visual Topology empty-state action to create the first goal as well as the first agent in `apps/web/src/components/organization/OrganizationTopologyCanvas.tsx` per spec Edge Cases (partial)
