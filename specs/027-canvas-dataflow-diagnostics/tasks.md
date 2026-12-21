---

description: "Task list for Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview"
---

# Tasks: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Input**: Design documents from `/specs/027-canvas-dataflow-diagnostics/`

**Prerequisites**: `plan.md` (required), `spec.md` (required), `research.md`, `data-model.md`, `contracts/dataflow-diagnostics-contracts.md`, `quickstart.md`

**Tests**: Explicitly requested in the feature specification and prompt (unit tests for dataflow projection, static edge contract diagnostics, and effective context preview; UI component & accessibility tests; Playwright E2E verification). Write tests FIRST within each user story phase and confirm they fail before implementing.

**Organization**: Tasks are grouped by user story (`US1`–`US4`) to enable independent implementation, verification, and incremental delivery.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`, `[US2]`, `[US3]`, `[US4]`) — used only in user story phases
- Every task includes exact repository file paths and verbatim entity/validation constraints from `data-model.md` and `contracts/`

## Path Conventions

- Shared isomorphic engines: `packages/types/src/`
- Runtime context assembler: `src/agents/runtime/`
- Execution server compiler/validation: `apps/server/src/compiler/`
- Web Studio control plane: `apps/web/src/`
- Jest unit & UI test suites: `tests/`
- Playwright E2E tests: `apps/web/e2e/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Prepare overlay component directory and Light/Dark theme visual tokens shared across all stories.

- [X] T001 Create the overlay component directory `apps/web/src/components/workflow/overlay/` and verify the shared types workspace builds cleanly via `pnpm --filter @multi-agent/types build`
- [X] T002 [P] Add theme-safe Dark (`:root`) and Light (`html[data-appearance="light"]`) CSS custom properties and stroke/pill utility tokens for dataflow overlay connectors (valid result ref, broken result ref, shared session, memory coupling) and edge contract status pills (`compatible`, `warning`, `incompatible`) in `apps/web/src/app/globals.css`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared read-only overlay toggle state, toolbar control, and keyboard shortcut required across Design Mode (US1, US2) and Read-Only Live Mode (US4).

**⚠️ CRITICAL**: No user story UI wiring can begin until this phase is complete.

- [X] T003 Add `showDataflowOverlay: boolean` (default `false`, synchronized with `sessionStorage["studio:dataflow-overlay"]` on client hydration/toggle), `toggleDataflowOverlay()`, and `setDataflowOverlay(enabled: boolean)` to `apps/web/src/store/useWorkflowStore.ts` — guaranteeing zero mutation of `definition`, `isDirty`, or `WorkflowHistory`
- [X] T004 [P] Add the `"Dataflow & State"` toggle button (`aria-pressed={showDataflowOverlay}`, `title="Toggle Dataflow & State overlay (Shift+D)"`, active icon/border indicator, enabled in both Design Mode and Read-Only Live Mode) to `apps/web/src/components/workflow/EditorToolbar.tsx`
- [X] T005 [P] Bind the `Shift+D` keyboard shortcut (ignored when `ctrlKey`, `metaKey`, or `altKey` is pressed or when `isEditableTarget(event.target)` is true, placed before the `if (live)` guard so it works in both Design Mode and Live Mode) in `apps/web/src/components/workflow/WorkflowEditor.tsx`

**Checkpoint**: Foundation ready — user story phases (`US1`, `US2`, `US3`) can now proceed independently or in parallel.

---

## Phase 3: User Story 1 - Visualize Hidden Dataflow, Shared Sessions, and Memory Coupling on the Canvas (Priority: P1) 🎯 MVP

**Goal**: Surface explicit upstream result dependencies (`nodeResultIds`, including broken/unreachable refs), shared/per-node conversation session groups (`sessionMode`, `sessionKey`), and directional `(memoryType, key)` couplings directly on the canvas via a toggleable, zero-overhead read-only overlay with a compact non-color-only legend and focus/selection dimming.

**Independent Test**: Open a workflow with (a) an Agent referencing a non-adjacent upstream node plus a broken/unreachable ref, (b) two Agents sharing a `sessionKey` plus one `sessionMode: "node"` Agent, and (c) Memory write/read nodes sharing `(short_term, "draft")` plus a separate `(long_term, "draft")` reader. Confirm overlay starts off, toggles via toolbar and `Shift+D`, renders all 3 relationship types + legend with non-color-only cues, dims unrelated connectors on node selection, and leaves control-flow edges, Auto-Arrange, and Undo/Redo history untouched.

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST and verify they FAIL before implementation.**

- [X] T006 [P] [US1] Write unit tests for `projectWorkflowDataflow()` covering deterministic IDs (`result:${source}:${target}`, `session:${key}`, `memory:${type}:${key}:${writer}:${reader}`), valid/missing/self/unreachable `nodeResultIds`, multi-node and singleton `sessionMode: "shared"` groups, `sessionMode: "node"` indicators, strict `(memoryType, key)` matching (no cross-scope coupling, no self-loop on standalone `read_write`), and `relatedNodeIdsByNodeId` adjacency in `tests/dataflowProjection.test.ts`
- [X] T007 [P] [US1] Write UI component tests (`@jest-environment jsdom`) verifying default-off overlay state, toolbar button `aria-pressed` + `sessionStorage` persistence, `Shift+D` toggle (and suppression inside text inputs), `<DataflowOverlayLayer />` connectors & broken-ref markers, `<DataflowLegend />` non-color-only cues, focus/selection dimming, and zero `isDirty` / `WorkflowHistory` / `autoArrangeNodes` mutation in `tests/canvasDataflowOverlayUi.test.tsx`

### Implementation for User Story 1

- [X] T008 [P] [US1] Implement `projectWorkflowDataflow(definition, options)` and derived types (`UpstreamResultDependency` with `status: "valid" | "missing" | "self" | "unreachable"`, `SessionGroup` with `isSingleton` & pairwise `links`, `NodeSessionIndicator` with `mode: "node" | "shared"` & `resumePromptMode: "delta" | "full"`, `MemoryCoupling`, `MemoryNodeIndicator`, `DataflowProjection`, `relatedNodeIdsByNodeId`) using `getUpstreamNodeIds` in `packages/types/src/dataflowProjection.ts`
- [X] T009 [US1] Re-export `dataflowProjection` types and `projectWorkflowDataflow` from `packages/types/src/index.ts` and `apps/web/src/lib/workflow/types.ts` (depends on T008)
- [X] T010 [P] [US1] Implement read-only `<DataflowOverlayLayer />` mounted inside `@xyflow/react` `<ViewportPortal>` rendering curved dotted SVG paths for valid `nodeResultIds` (`strokeDasharray="4 4"`), broken/unreachable refs (`strokeDasharray="6 3 2 3"`), shared-session links (`strokeDasharray="10 4"`), directional memory couplings (`strokeDasharray="2 4"` with arrow markers), and focus/selection opacity dimming (`1` vs `0.16`) in `apps/web/src/components/workflow/overlay/DataflowOverlayLayer.tsx`
- [X] T011 [P] [US1] Implement compact accessible `<DataflowLegend />` (`role="region" aria-label="Dataflow & State overlay legend"`) displaying stroke sample + icon + text label for Upstream Results, Broken References, Shared Sessions, Node Sessions, and Memory Key Coupling in `apps/web/src/components/workflow/overlay/DataflowLegend.tsx`
- [X] T012 [US1] Add opt-in overlay badges to Agent, Tool, and Memory node shells (shared session group badge with key, subtle per-node session indicator, `(memoryType, key)` scope+key pill, and broken upstream ref warning badge—rendered only when overlay badge props are supplied) in `apps/web/src/components/workflow/nodes/WorkflowNodes.tsx`
- [X] T013 [US1] Wire early-exit `useMemo` for `projectWorkflowDataflow` (returning `null` when `!showDataflowOverlay`), conditional `<DataflowOverlayLayer />`, `<DataflowLegend />` inside React Flow `<Panel>`, and opt-in node overlay badge props into `apps/web/src/components/workflow/FlowCanvas.tsx` (depends on T009, T010, T011, T012)

**Checkpoint**: User Story 1 (MVP) is complete and independently verifiable (`pnpm test --runInBand tests/dataflowProjection.test.ts tests/canvasDataflowOverlayUi.test.tsx`).

---

## Phase 4: User Story 2 - Diagnose Edge-Level Contract and Condition Routing Compatibility Before Running (Priority: P1)

**Goal**: Statically validate connected edges for schema compatibility (`outputSchema → inputSchema`, `outputSchema → Condition(last_value + valueField)`, and `Input.inputSchema → Condition(input + valueField)`), surfacing **Compatible**, **Warning / Partial**, and **Incompatible / Error** states on edges, Edge Inspector, Status Bar, and Workflow Overview with authoritative server/client parity and zero new blocking errors for legacy contract-free workflows.

**Independent Test**: Build a workflow with (1) compatible schemas, (2) partial/open `additionalProperties` schemas, (3) incompatible root type or missing required field on closed object, and (4) Condition `last_value` and `input` routing with missing field, unreachable branch, and unmapped enum without `unknownRoute`. Verify edge pills, Edge Inspector explanations, clickable Status Bar/Overview focus navigation, draft-saveable + run-blocking server enforcement, and zero errors/warnings on legacy uncontracted workflows.

### Tests for User Story 2 ⚠️

> **NOTE: Write these tests FIRST and verify they FAIL before implementation.**

- [X] T014 [P] [US2] Write unit tests for `evaluateWorkflowEdgeContracts()` covering all 15 `EDGE_CONTRACT_*` / `CONDITION_CONTRACT_*` codes, root type mismatch, missing required fields (closed vs open `additionalProperties`), shared property type mismatch, enum/const mismatch & superset, `number`→`integer` narrowing, local `$ref`, invalid/unsupported schema fail-closed deferral, Condition `last_value` & `input` routing (case-insensitive branch matching, unreachable branch, unmapped enum with/without `unknownRoute`, zero reachable branches), `MAX_CONTRACT_DIAGNOSTICS = 25` capping, legacy contract-free zero-issue guarantee, and server vs. web `validateWorkflow()` parity (confirming codes are excluded from `SAVE_BLOCKING_ISSUE_CODES` yet block Run compilation) in `tests/edgeContractDiagnostics.test.ts`
- [X] T015 [P] [US2] Add UI tests covering edge contract status pills (`Contract OK` visible only when overlay is on; `Partial`/`Warning` and `Mismatch` always visible), clicking an edge pill to open `EdgeProperties` + `<EdgeContractSection />`, and clicking/activating Status Bar and Workflow Overview contract issues to focus the offending edge in `tests/canvasDataflowOverlayUi.test.tsx`

### Implementation for User Story 2

- [X] T016 [P] [US2] Implement `evaluateWorkflowEdgeContracts(definition)`, `EDGE_CONTRACT_ISSUE_CODES`, and types (`EdgeContractStatus: "none" | "compatible" | "warning" | "incompatible"`, `EdgeContractFinding`, `EdgeContractDiagnostic`, `WorkflowEdgeContractReport`, bounded to `MAX_CONTRACT_DIAGNOSTICS = 25`) reusing `isUsableSchema` and `findUnsupportedSchemaKeywords` from `packages/types/src/schemaValidation.ts` in `packages/types/src/edgeContractDiagnostics.ts`
- [X] T017 [US2] Re-export `edgeContractDiagnostics` types, `EDGE_CONTRACT_ISSUE_CODES`, and `evaluateWorkflowEdgeContracts` from `packages/types/src/index.ts` and `apps/web/src/lib/workflow/types.ts` (depends on T016)
- [X] T018 [P] [US2] Integrate `evaluateWorkflowEdgeContracts(definition)` into authoritative server validation in `apps/server/src/compiler/validation.ts` — mapping findings to `ctx.add(finding.severity, finding.code, finding.message, finding.targetNodeId, finding.edgeId)` and keeping all new `EDGE_CONTRACT_*` and `CONDITION_CONTRACT_*` codes outside `SAVE_BLOCKING_ISSUE_CODES` (depends on T017)
- [X] T019 [P] [US2] Integrate `evaluateWorkflowEdgeContracts(definition)` into client validation in `apps/web/src/lib/workflow/validation.ts` — emitting identical codes, severities, `edgeId`, and `nodeId` targets so `StatusBar`, `Overview`, and `useWorkflowStore.focusIssue()` display and focus edge diagnostics automatically (depends on T017)
- [X] T020 [P] [US2] Implement `<EdgeContractSection />` rendering the edge's compatibility status badge, producer/consumer contract summary (explicitly naming the workflow Input node when `sourceKind === "condition_input"`), and field/branch diagnostic list in `apps/web/src/components/workflow/properties/EdgeContractSection.tsx` (depends on T017)
- [X] T021 [US2] Mount `<EdgeContractSection />` inside `EdgeProperties` in `apps/web/src/components/workflow/properties/panels.tsx` (depends on T020)
- [X] T022 [US2] Memoize `evaluateWorkflowEdgeContracts(definition)` in `apps/web/src/components/workflow/FlowCanvas.tsx` to attach per-edge `contractDiagnostic` and `showCompatibleContractPill: showDataflowOverlay` to `rfEdges`, and render accessible non-color-only contract status pills (`CheckCircle2` + `"Contract OK"`, `AlertTriangle` + `"Partial"`/`"Warning"`, `CircleAlert` + `"Mismatch"`) clickable to select the edge in `apps/web/src/components/workflow/edges/WorkflowEdge.tsx` (depends on T017, T021)

**Checkpoint**: User Stories 1 and 2 are both complete and independently verifiable (`pnpm test --runInBand tests/edgeContractDiagnostics.test.ts tests/canvasDataflowOverlayUi.test.tsx`).

---

## Phase 5: User Story 3 - Preview an Agent Step's Effective Context, Resolved Tools, and Token Budget (Priority: P2)

**Goal**: Provide a deterministic, offline, zero-cost **Effective Context Preview** drawer inside the Agent node properties panel showing all 8 priority-ordered runtime assembly sections, resolved tool & MCP server visibility (`inherited`, `active`, `restricted`, `disabled`), conservative UTF-8 per-section token estimates vs. model context window (with zero fabricated costs), **First Visit** vs. **Loop Continuation (Resume)** views (`delta` vs. `full`), copy-to-clipboard, and strict secret/cross-tenant isolation.

**Independent Test**: Select a configured Agent node linked to a base registry agent with 3 tools (including an MCP server), step instructions, restricted `activeTools`, `nodeResultIds`, connected Memory node, `sessionMode: "shared"` (`delta` resume), and `outputSchema` with `maxPayloadBytes` and `captureEvidence`. Open Effective Context Preview; verify all 8 sections in runtime priority order with canvas node names, tool status chips, conservative token estimates with disclaimer and zero fabricated cost, First Visit vs. Resume (`delta` & `full`) differences, live updates on draft edits, and zero secrets/foreign-tenant records in copied text.

### Tests for User Story 3 ⚠️

> **NOTE: Write these tests FIRST and verify they FAIL before implementation.**

- [X] T023 [P] [US3] Write unit tests for `estimateTokensUtf8()` (asserting byte-exact equality with `Utf8ByteEstimator` in `src/agents/runtime/contextAssembler.ts`), `resolveModelContextWindow()`, and `buildAgentContextPreview()` covering all 8 priority-ordered sections, canvas node names & broken `nodeResultIds`, connected Memory nodes, `inherited`/`active`/`restricted`/`disabled` tool & MCP server resolution, `first_visit` vs. `resume` (`delta` omitting `base_system_prompt` with `0` resent tokens vs. `full` retaining it), budget overflow `atRiskOfTrimming` flags, unlinked base agent notice, and strict exclusion/redaction of API keys, bearer tokens, webhook headers, `credentialAlias`, and foreign-`tenantId` records in `tests/agentContextPreview.test.ts`
- [X] T024 [P] [US3] Write UI component & accessibility tests (`@jest-environment jsdom`) for `<AgentContextPreviewDrawer />` verifying collapsible drawer (`aria-expanded`, `aria-controls`), 8 priority-ordered sections & per-section token badges, explicit estimate disclaimer with no monetary cost, conditional First Visit / Loop Continuation `role="tablist"` switcher (hidden when `stateless`), live updates when editing step fields, and Copy Preview clipboard action with `aria-live="polite"` feedback in `tests/agentContextPreviewUi.test.tsx`

### Implementation for User Story 3

- [X] T025 [P] [US3] Implement `estimateTokensUtf8(value)` (`TextEncoder`, `Math.ceil(bytes * 0.25)`), `resolveModelContextWindow(backend)` (`DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000`, `DEFAULT_RESERVED_OUTPUT_TOKENS = 8_000`, `availableInputTokens = Math.max(1024, contextWindowTokens - reservedOutputTokens)`), `sanitizePreviewText()`, and `buildAgentContextPreview(input)` reusing `resolveEffectiveAgentStepConfig()` and `getMcpServerAlias()` with strict `tenantId` filtering and 8 priority-ordered `ContextPreviewSection` entries in `packages/types/src/agentContextPreview.ts`
- [X] T026 [US3] Re-export `agentContextPreview` symbols from `packages/types/src/index.ts` and `apps/web/src/lib/workflow/types.ts`, and update `Utf8ByteEstimator.estimate()` in `src/agents/runtime/contextAssembler.ts` to delegate to `estimateTokensUtf8` so runtime and preview estimation remain byte-identical (depends on T025)
- [X] T027 [P] [US3] Implement `<AgentContextPreviewDrawer />` displaying estimated token budget meter + `"Conservative UTF-8 estimate (not a provider billing quote)"` disclaimer, conditional First Visit / Loop Continuation (`role="tablist"`) switcher when `supportsResumeView` is true, 8 priority-ordered sections with status/trim-risk badges, resolved tool & MCP server chips (`Inherited`, `Active`, `Restricted`, `Disabled`), unlinked-agent/broken-ref warnings, and Copy Preview button with `aria-live="polite"` confirmation in `apps/web/src/components/workflow/properties/AgentContextPreviewDrawer.tsx` (depends on T026)
- [X] T028 [US3] Mount `<AgentContextPreviewDrawer />` inside `AgentForm` (passing live draft `definition`, tenant-filtered `agents` and `tools`, active `orgId` from `useOptionalOrg()`, and `nodeLabel` resolver) in `apps/web/src/components/workflow/properties/NodeForms.tsx` (depends on T027)

**Checkpoint**: User Story 3 is complete and independently verifiable (`pnpm test --runInBand tests/agentContextPreview.test.ts tests/agentContextPreviewUi.test.tsx`).

---

## Phase 6: User Story 4 - Inspect Dataflow Overlay in Live Mode and Use All Controls Accessibly at Scale (Priority: P3)

**Goal**: Ensure Read-Only Live Mode projects the observed `liveDefinition` snapshot with focus dimming tied to `selectedInspectNodeId` without disrupting live run indicators, maintain full WCAG contrast and keyboard/screen-reader accessibility across both Light and Dark themes, and verify responsive performance on 30+ node workflows.

**Independent Test**: Load a 30+ node workflow with loops and multiple memory keys in Design Mode and Read-Only Live Mode; verify overlay toggles via toolbar and `Shift+D` in Live Mode without enabling edits, dims unrelated connectors when inspecting a node in Live Mode, renders clearly in Light and Dark themes with keyboard navigation and ARIA labels, and performs zero overlay projection when disabled and fast projection (< 50 ms) when enabled.

### Tests for User Story 4 ⚠️

> **NOTE: Write these tests FIRST and verify they FAIL before implementation.**

- [X] T029 [P] [US4] Add tests for Read-Only Live Mode overlay projection (using `liveDefinition` snapshot, dimming via `selectedInspectNodeId`, preserving read-only safety and live status badges), keyboard-only navigation & accessible labels across overlay/pills/preview, Light/Dark theme class parity, and a 35-node multi-loop/multi-memory performance check verifying zero overlay computation when disabled and < 50 ms projection when enabled in `tests/canvasDataflowOverlayUi.test.tsx`

### Implementation for User Story 4

- [X] T030 [US4] Pass `selectedInspectNodeId` from `apps/web/src/components/workflow/WorkflowEditor.tsx` into `FlowCanvas` (`apps/web/src/components/workflow/FlowCanvas.tsx`) so Live Mode node inspection drives `<DataflowOverlayLayer />` focus dimming while keeping all overlay and edge-pill interactions strictly read-only when `live === true`
- [X] T031 [P] [US4] Audit and refine Light/Dark theme contrast, non-color-only affordances (stroke + icon + text), keyboard focus indicators, and screen-reader labels across `apps/web/src/app/globals.css`, `apps/web/src/components/workflow/overlay/DataflowOverlayLayer.tsx`, `apps/web/src/components/workflow/overlay/DataflowLegend.tsx`, `apps/web/src/components/workflow/edges/WorkflowEdge.tsx`, `apps/web/src/components/workflow/properties/EdgeContractSection.tsx`, and `apps/web/src/components/workflow/properties/AgentContextPreviewDrawer.tsx`

**Checkpoint**: All 4 user stories are complete, accessible across both themes, and verified at 30+ node scale.

---

## Phase 7: Polish & Cross-Cutting Verification

**Purpose**: End-to-end browser verification, full monorepo builds, test suite regression checks, knowledge graph sync, and quickstart walkthrough.

- [X] T032 [P] Add Playwright E2E test covering the Dataflow & State overlay toggle (`Shift+D` and toolbar), focus dimming, edge contract status pill → Edge Inspector diagnostic view, Status Bar issue jump, and Effective Agent Context Preview drawer (First Visit vs. Resume toggle + Copy) in `apps/web/e2e/canvas-dataflow-diagnostics.spec.ts`
- [ ] T033 Run full verification commands from repo root: `pnpm --filter @multi-agent/types build`, `pnpm test --runInBand`, `pnpm run typecheck:tests`, `pnpm --filter server build`, and `pnpm --filter web build`, resolving any failures before proceeding *(Partial: `@multi-agent/types`, `server`, and `web` builds passed; 5/5 new feature suites [19/19 tests] and 11/11 targeted workflow/editor suites [78 passed, 1 skipped] passed; full `pnpm test --runInBand` had 247 passed / 17 skipped / 3 unrelated failures [`taskBoardPhase2`, `phase4Phase5Completion`, `leadOrchestratorBoardE2E`]; `typecheck:tests` had 0 errors in feature files and 8 pre-existing `NODE_ENV` `ProcessEnv` errors)*
- [ ] T034 Run `graphify update .` to refresh the repository knowledge graph after code changes and verify all manual scenarios documented in `specs/027-canvas-dataflow-diagnostics/quickstart.md` *(Note: `graphify update .` stalled on Windows post-AST extraction at 100% and was cancelled; Playwright E2E spec `apps/web/e2e/canvas-dataflow-diagnostics.spec.ts` is authored and type-checked, pending live DB/server run)*

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — start immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1 — BLOCKS user story UI wiring (`US1`, `US2`, `US4`). Note: pure `@multi-agent/types` engines (`T008`, `T016`, `T025`) have zero UI dependencies and can be developed in parallel once T001 completes.
- **Phase 3 (`US1`, P1)**: Depends on Phase 2 — MVP deliverable.
- **Phase 4 (`US2`, P1)**: Depends on Phase 2 (`showDataflowOverlay` controls Compatible pill visibility) — otherwise completely independent of `US1`.
- **Phase 5 (`US3`, P2)**: Depends on Phase 1 (`@multi-agent/types` build) — completely independent of `US1` and `US2`.
- **Phase 6 (`US4`, P3)**: Depends on `US1`, `US2`, and `US3` completion to polish Live Mode inspection dimming, themes, accessibility, and 30+ node performance across all components.
- **Phase 7 (Polish)**: Depends on Phases 3–6 completion.

### User Story Independence

- **US1 (P1)**: Independently delivers the toggleable Dataflow & State overlay (upstream refs, shared sessions, memory coupling, legend, dimming).
- **US2 (P1)**: Independently delivers static edge & Condition contract validation on server & client, edge pills, Edge Inspector diagnostics, and Status Bar/Overview focus navigation.
- **US3 (P2)**: Independently delivers the offline Effective Agent Context Preview drawer, resolved tool subset, token budget meter, and First Visit/Resume toggle.
- **US4 (P3)**: Hardens Live Mode overlay inspection, Dark/Light theme parity, keyboard/screen-reader accessibility, and 30+ node scalability.

### Parallel Opportunities

- **Within Phase 2**: `T004` (`EditorToolbar.tsx`) and `T005` (`WorkflowEditor.tsx`) run in parallel after `T003` (`useWorkflowStore.ts`).
- **Across User Stories (post-Phase 2)**: `US1`, `US2`, and `US3` touch separate `@multi-agent/types` files (`dataflowProjection.ts`, `edgeContractDiagnostics.ts`, `agentContextPreview.ts`) and separate UI components (`overlay/`, `EdgeContractSection.tsx`, `AgentContextPreviewDrawer.tsx`), allowing 3 parallel tracks with small merge points in `packages/types/src/index.ts`, `apps/web/src/lib/workflow/types.ts`, and `FlowCanvas.tsx`.
- **Within Each User Story**: Unit/UI tests (`[P]`), pure `@multi-agent/types` modules (`[P]`), and standalone React components (`[P]`) can run in parallel before final wiring tasks.

---

## Parallel Examples

### Parallel Example: User Story 1
```text
# Tests in parallel:
T006 [P] [US1] Unit tests in tests/dataflowProjection.test.ts
T007 [P] [US1] UI tests in tests/canvasDataflowOverlayUi.test.tsx

# Engine + standalone UI components in parallel:
T008 [P] [US1] Implement packages/types/src/dataflowProjection.ts
T010 [P] [US1] Implement apps/web/src/components/workflow/overlay/DataflowOverlayLayer.tsx
T011 [P] [US1] Implement apps/web/src/components/workflow/overlay/DataflowLegend.tsx
```

### Parallel Example: User Story 2
```text
# Server + Web validation + Edge Inspector component in parallel (after T017 re-exports):
T018 [P] [US2] Wire server validation in apps/server/src/compiler/validation.ts
T019 [P] [US2] Wire client validation in apps/web/src/lib/workflow/validation.ts
T020 [P] [US2] Implement apps/web/src/components/workflow/properties/EdgeContractSection.tsx
```

### Parallel Example: User Story 3
```text
# Tests in parallel:
T023 [P] [US3] Unit tests in tests/agentContextPreview.test.ts
T024 [P] [US3] UI tests in tests/agentContextPreviewUi.test.tsx

# Engine implementation:
T025 [P] [US3] Implement packages/types/src/agentContextPreview.ts
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)
1. Complete **Phase 1 (Setup)** + **Phase 2 (Foundational)** (`T001`–`T005`).
2. Complete **Phase 3 (User Story 1)** (`T006`–`T013`).
3. **STOP and VALIDATE**: Run `pnpm test --runInBand tests/dataflowProjection.test.ts tests/canvasDataflowOverlayUi.test.tsx` and manually inspect the Dataflow & State overlay on a multi-agent workflow.

### Incremental Delivery
1. **Increment 1 (MVP)**: Setup + Foundational + **US1** (Canvas Dataflow & Shared-State Overlay).
2. **Increment 2**: Add **US2** (Static Edge Contract & Condition Routing Diagnostics on server, client, edges, Edge Inspector, Status Bar, and Overview).
3. **Increment 3**: Add **US3** (Effective Agent Context & Token Preview drawer in `AgentForm` + runtime `Utf8ByteEstimator` alignment).
4. **Increment 4**: Add **US4** (Live Mode inspection dimming, theme & accessibility audit, 30+ node performance verification) + **Phase 7 Polish** (Playwright E2E, full build/test gates, `graphify update .`).

---

## Notes

- `[P]` tasks operate on distinct files with no unmet dependencies.
- All new `EDGE_CONTRACT_*` and `CONDITION_CONTRACT_*` issue codes MUST remain outside `SAVE_BLOCKING_ISSUE_CODES` so multi-node contract edits remain draft-saveable while Run creation blocks authoritatively.
- Keep `showDataflowOverlay` completely outside `WorkflowDefinition`, `isDirty`, and `WorkflowHistory`.
- Verify every test fails before implementing its corresponding production module, and re-run `pnpm --filter @multi-agent/types build` whenever `packages/types/src/` changes.


---

## Phase 8: Convergence

- [X] T035 Filter agents and tools by active orgId before passing into getNodeLabel in apps/web/src/components/workflow/properties/AgentContextPreviewDrawer.tsx, sanitize linkedAgent.backendLabel and redact URL userinfo credentials in packages/types/src/agentContextPreview.ts, and add regression tests in tests/agentContextPreview.test.ts and tests/agentContextPreviewUi.test.tsx per FR-019 (contradicts)
- [X] T036 Emphasize all links of an active shared session group in apps/web/src/components/workflow/overlay/DataflowOverlayLayer.tsx, support multi-node selection dimming in apps/web/src/components/workflow/FlowCanvas.tsx, apply overlayDimmed styling to ConditionNodeComponent in apps/web/src/components/workflow/nodes/WorkflowNodes.tsx, and cover these cases in tests/canvasDataflowOverlayUi.test.tsx per FR-005 (partial)
- [X] T037 Display combined stroke-dash samples, icons, and text labels for every overlay relationship type and count mode === "node" sessions distinctly from shared session groups in apps/web/src/components/workflow/overlay/DataflowLegend.tsx per FR-003 (partial)
- [X] T038 Propagate isSingleton on NodeSessionIndicator in packages/types/src/dataflowProjection.ts and render an explicit sole-participant indicator on singleton shared-session badges in apps/web/src/components/workflow/nodes/WorkflowNodes.tsx (with unit and UI test assertions) per US1/AC4 (partial)
- [X] T039 Show the Workflow Input contract source indicator whenever diagnostic.contractSourceNodeId !== diagnostic.sourceNodeId (including compatible Condition edges) and display a concise producer/consumer contract declaration summary in apps/web/src/components/workflow/properties/EdgeContractSection.tsx per FR-010 (partial)
- [X] T040 Extend apps/web/e2e/canvas-dataflow-diagnostics.spec.ts to verify toolbar Dataflow & State button toggling, focus/selection dimming, and Status Bar issue jump navigation to the incompatible edge per plan: Phase E verification (partial)
- [X] T041 Add focus-visible ring styling and aria-hidden icons to StatusBar issue buttons in apps/web/src/components/workflow/StatusBar.tsx and add ArrowLeft/ArrowRight keyboard navigation to the First Visit / Loop Continuation tablist in apps/web/src/components/workflow/properties/AgentContextPreviewDrawer.tsx per FR-020 (partial)
