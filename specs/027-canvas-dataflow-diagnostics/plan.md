# Implementation Plan: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Branch**: `027-canvas-dataflow-diagnostics` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/027-canvas-dataflow-diagnostics/spec.md`

## Summary

Expose hidden workflow dataflow, shared state, static edge contract compatibility, and offline effective agent context directly inside the Workflow Studio canvas and inspectors without mutating workflow topology or weakening authoritative server-side validation:

1. **Shared Isomorphic Engines (`packages/types/src/`)**: Implement three pure, zero-dependency modules shared across client and server:
   - `dataflowProjection.ts`: projects explicit upstream result dependencies (`nodeResultIds`, including broken/unreachable refs via existing `getUpstreamNodeIds`), shared/per-node session groups (`sessionMode`, `sessionKey`), and directional `(memoryType, key)` couplings.
   - `edgeContractDiagnostics.ts`: statically checks `outputSchema → inputSchema`, `outputSchema → Condition(last_value + valueField)`, and `Input.inputSchema → Condition(input + valueField)` over the existing supported JSON Schema subset (`schemaValidation.ts`), preserving fail-closed validation and legacy zero-error compatibility.
   - `agentContextPreview.ts`: deterministically assembles the 8 priority-ordered runtime context sections, resolves active tools/MCP servers (`agentStepConfig.ts`), supports First Visit vs. Loop Continuation (`delta` vs. `full`), and computes conservative UTF-8 byte-based token estimates identical to `src/agents/runtime/contextAssembler.ts`.
2. **Authoritative Server + Client Validation Parity**: Wire `evaluateWorkflowEdgeContracts` into both `apps/server/src/compiler/validation.ts` (draft-saveable, run-blocking on `error`) and `apps/web/src/lib/workflow/validation.ts` so Status Bar, Workflow Overview, Edge Inspector, and Run validation agree identically.
3. **Workflow Studio Canvas & Inspector UI (`apps/web/`)**: Add the session-persisted `Dataflow & State` toolbar toggle + `Shift+D` shortcut (Design Mode & Read-Only Live Mode), zero-overhead `<ViewportPortal>` `<DataflowOverlayLayer />` + `<DataflowLegend />` with focus/selection dimming, theme-safe non-color-only node/edge indicators, Edge Inspector contract diagnostics, and the offline `AgentContextPreviewDrawer` inside `AgentForm`.

## Technical Context

**Language/Version**: TypeScript 5.7+ (Node.js 20+, pnpm 10.17.0)

**Primary Dependencies**:
- Shared contracts & engines: `@multi-agent/types` (zero runtime dependencies)
- Web control plane: Next.js 16.3.8, React 19.2.8, `@xyflow/react` 12.11.6, Zustand 5.0.15, Tailwind CSS v4, Lucide icons
- Execution server: Hono 4.6+, `@langchain/langgraph` 1.4.13

**Storage**: N/A — all overlay projections, static edge diagnostics, and context previews are pure derived views over existing `WorkflowDefinition`, `AgentRecord`, and `ToolRecord` records; overlay toggle preference uses browser `sessionStorage` only (no database migrations).

**Testing**: Jest 29.7 (`ts-jest`, `node` & `jsdom` environments under `tests/`), React component tests (`*.test.tsx`), plus Playwright E2E (`apps/web/package.json` `test:e2e`) and TypeScript builds (`pnpm --filter @multi-agent/types build`, `pnpm --filter server build`, `pnpm --filter web build`).

**Target Platform**: Modern desktop/laptop web browsers (Studio UI in Light & Dark themes) + Linux/Windows Node.js execution server.

**Project Type**: Monorepo web application (`packages/types` + `apps/server` + `apps/web` + `src/`).

**Performance Goals**:
- Zero overlay graph traversal or DOM/SVG overhead when `showDataflowOverlay` is `false`.
- Smooth panning, dragging, and node selection (< 100 ms per interaction) on 30+ node graphs with multiple loops and memory keys.
- Offline Effective Context Preview computation and updates in < 50 ms (< 1 s end-to-end UI target).

**Constraints**:
- Full backward compatibility for legacy workflows without `NodeContract` schemas (zero new blocking errors or spurious warnings).
- Strict secret and cross-tenant isolation: no API keys, vault secrets, webhook headers, or foreign-tenant records in previews or copied text.
- Authoritative server validation preserved; browser diagnostics and previews are authoring aids only.
- Non-color-only visual encoding (color + stroke pattern/icon/label), WCAG contrast in both Light and Dark themes, and full keyboard/screen-reader accessibility.

**Scale/Scope**: Workflows up to 30–100+ nodes, multiple cycles, parallel branches, shared session groups, and multiple memory scopes/keys.

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-checked after Phase 1 design.*

Note: `.specify/memory/constitution.md` currently contains the unpopulated template placeholders, so gates are evaluated against the active repository governance rules in `AGENTS.md` and `docs/architecture.md`:

| Governance Gate | Status | Compliance Plan |
|-----------------|--------|-----------------|
| **Secrets Server-Side & Tenant Isolation** | PASS | Context preview operates strictly on tenant-scoped metadata already loaded in Studio, strips sensitive backend/webhook fields, and runs a defensive credential redaction check before rendering or clipboard copy. |
| **Authoritative Server Validation & Fail-Closed Contracts** | PASS | Shared `@multi-agent/types` static edge contract checker runs in both web and server validators; unsupported/malformed schemas still fail closed via existing `INVALID_CONTRACT_SCHEMA` / `UNSUPPORTED_SCHEMA_KEYWORD` codes; server remains authoritative on run creation. |
| **Backward Compatibility (Legacy Workflows)** | PASS | No persisted workflow schema changes; edges without declared contracts evaluate to `status: "none"` with zero issues or pills; overlay starts `off` by default and never mutates `WorkflowDefinition` or undo history. |
| **No Fabricated Provider Costs** | PASS | Token breakdown uses the exact runtime `Utf8ByteEstimator` UTF-8 byte heuristic (`bytes * 0.25`), explicitly labeled as a conservative estimate, with zero monetary/cost figures. |
| **Verification Discipline** | PASS | Unit tests for all three `@multi-agent/types` modules, server + client validation parity tests, React UI/accessibility tests, E2E verification, and full workspace builds (`pnpm test --runInBand`, server & web builds). |

*Post-Phase 1 Re-Check*: All data-model entities, contracts, and `<ViewportPortal>` overlay isolation satisfy every gate above with zero violations or exceptions.

## Project Structure

### Documentation (this feature)

```text
specs/027-canvas-dataflow-diagnostics/
├── spec.md                                      # Feature specification
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 architectural decisions
├── data-model.md                                # Phase 1 derived entity & state model
├── quickstart.md                                # Phase 1 runnable validation scenarios
├── contracts/
│   └── dataflow-diagnostics-contracts.md        # Shared TS module, issue code & UI contracts
└── checklists/
    └── requirements.md                          # Spec quality validation checklist
```

### Source Code (repository root)

```text
packages/types/src/
├── index.ts                                     # Re-export new modules
├── dataflowProjection.ts                        # NEW: upstream result refs, shared sessions, memory coupling
├── edgeContractDiagnostics.ts                   # NEW: static edge & Condition contract compatibility engine
└── agentContextPreview.ts                       # NEW: offline priority-ordered preview & UTF-8 token estimator

src/agents/runtime/
└── contextAssembler.ts                          # Reuse shared UTF-8 token estimate helper from @multi-agent/types

apps/server/src/compiler/
└── validation.ts                                # Integrate evaluateWorkflowEdgeContracts() (run-blocking, draft-saveable)

apps/web/src/
├── app/
│   └── globals.css                              # Theme-safe Light/Dark tokens for overlay strokes & contract pills
├── lib/workflow/
│   ├── types.ts                                 # Re-export new types/helpers from @multi-agent/types
│   └── validation.ts                            # Integrate evaluateWorkflowEdgeContracts() (parity with server)
├── store/
│   └── useWorkflowStore.ts                      # showDataflowOverlay (sessionStorage), toggle/set actions (no history/dirty)
└── components/workflow/
    ├── WorkflowEditor.tsx                       # Shift+D keyboard shortcut (Design + Live modes)
    ├── EditorToolbar.tsx                        # "Dataflow & State" toggle button (Design + Live modes)
    ├── FlowCanvas.tsx                           # Conditional <DataflowOverlayLayer />, <DataflowLegend />, edge diagnostics & node overlay props
    ├── overlay/
    │   ├── DataflowOverlayLayer.tsx             # NEW: <ViewportPortal> SVG curved/dotted connectors + focus dimming
    │   └── DataflowLegend.tsx                   # NEW: compact accessible legend with non-color-only cues
    ├── edges/
    │   └── WorkflowEdge.tsx                     # Contract status pills (compatible when overlay on; warning/error always)
    ├── nodes/
    │   └── WorkflowNodes.tsx                    # Subtle session badges, memory key pills, broken-ref badges (when overlay on)
    └── properties/
        ├── panels.tsx                           # EdgeProperties: mount <EdgeContractSection />
        ├── NodeForms.tsx                        # AgentForm: mount <AgentContextPreviewDrawer />
        ├── EdgeContractSection.tsx              # NEW: detailed edge contract & Condition routing diagnostics panel
        └── AgentContextPreviewDrawer.tsx        # NEW: 8-section preview, First Visit/Resume toggle, token meter, Copy button

tests/
├── dataflowProjection.test.ts                   # NEW: unit tests for result refs, broken/unreachable, sessions, memory coupling
├── edgeContractDiagnostics.test.ts              # NEW: unit tests for schema compat, Condition last_value/input, legacy compat, server/web parity
├── agentContextPreview.test.ts                  # NEW: unit tests for 8 sections, delta vs full resume, token estimator parity, secret/tenant redaction
├── canvasDataflowOverlayUi.test.tsx             # NEW: UI component & accessibility tests for toolbar toggle, overlay, dimming, Live mode, edge pills
└── agentContextPreviewUi.test.tsx               # NEW: UI component & accessibility tests for preview drawer, visit toggle, copy, Edge Inspector
```

**Structure Decision**: Extend the existing monorepo layout (`packages/types`, `apps/server`, `apps/web`, `tests`) with zero new workspace packages. All shared domain logic resides in `packages/types/src/` so client and server share a single source of truth; all canvas overlay and inspector UI lives cleanly under `apps/web/src/components/workflow/`.

## Architecture & Implementation Phases

### Phase A: Shared Analytical Engines (`packages/types/src/`)
1. Implement `packages/types/src/dataflowProjection.ts` (`projectWorkflowDataflow`), leveraging `getUpstreamNodeIds` for reachability and computing `relatedNodeIdsByNodeId` for O(1) focus/selection dimming.
2. Implement `packages/types/src/edgeContractDiagnostics.ts` (`evaluateWorkflowEdgeContracts`), reusing `isUsableSchema` / `findUnsupportedSchemaKeywords` / local `$ref` resolution from `schemaValidation.ts` and matching Studio's case-insensitive Condition branch matching.
3. Implement `packages/types/src/agentContextPreview.ts` (`estimateTokensUtf8`, `resolveModelContextWindow`, `buildAgentContextPreview`), reusing `resolveEffectiveAgentStepConfig` and `getMcpServerAlias`, enforcing tenant scoping and credential scrubbing, and aligning `Utf8ByteEstimator` in `src/agents/runtime/contextAssembler.ts` to call `estimateTokensUtf8`.
4. Re-export all three modules from `packages/types/src/index.ts` and `apps/web/src/lib/workflow/types.ts`.

### Phase B: Authoritative Validation Integration (`apps/server` + `apps/web`)
1. Integrate `evaluateWorkflowEdgeContracts(definition)` into `apps/server/src/compiler/validation.ts` without adding new `EDGE_CONTRACT_*` / `CONDITION_CONTRACT_*` codes to `SAVE_BLOCKING_ISSUE_CODES` (draft-saveable, run-blocking on `error`).
2. Integrate `evaluateWorkflowEdgeContracts(definition)` into `apps/web/src/lib/workflow/validation.ts` emitting matching `WorkflowIssue` items with `edgeId` and `nodeId` so existing `StatusBar`, `Overview`, and `useWorkflowStore.focusIssue()` automatically display and focus offending edges.

### Phase C: Canvas Dataflow & Shared-State Overlay (`apps/web`)
1. Add `showDataflowOverlay` (`false` default, `sessionStorage` sync) and toggle/set actions to `useWorkflowStore.ts` without mutating `definition`, `isDirty`, or `WorkflowHistory`.
2. Add the **Dataflow & State** toggle button (`aria-pressed`, accessible tooltip/label) in `EditorToolbar.tsx` (active in both Design Mode and Live Mode) and bind `Shift+D` in `WorkflowEditor.tsx` (before the `live` guard, respecting `isEditableTarget`).
3. Build `DataflowOverlayLayer.tsx` (mounted inside `<ViewportPortal>` only when `showDataflowOverlay` is true) and `DataflowLegend.tsx` (mounted inside `<Panel>`), supporting curved/dotted result dependency connectors, broken/unreachable error connectors, shared-session links, directional memory coupling connectors, and focus/selection dimming (supporting both `selectedNodeIds` in Design Mode and `selectedInspectNodeId` in Live Mode).
4. Add opt-in overlay badges to `WorkflowNodes.tsx` (shared session group badge, per-node session dot, memory `(type, key)` pill, broken upstream ref badge) passed only when `showDataflowOverlay` is enabled so 30+ node graphs incur zero overhead when off.
5. Add Light and Dark theme CSS variables/styles in `apps/web/src/app/globals.css`.

### Phase D: Edge Contract Pills, Edge Inspector & Effective Agent Context Preview (`apps/web`)
1. Compute `edgeContractReport` via `useMemo` in `FlowCanvas.tsx` and attach per-edge `contractDiagnostic` + `showCompatibleContractPill: showDataflowOverlay` onto `rfEdges` data.
2. Render accessible, non-color-only contract status pills inside `WorkflowEdge.tsx` (`EdgeLabelRenderer`), clickable to select the edge and open `EdgeProperties`.
3. Build `EdgeContractSection.tsx` and mount it inside `EdgeProperties` in `panels.tsx`.
4. Build `AgentContextPreviewDrawer.tsx` and mount it inside `AgentForm` in `NodeForms.tsx`, providing the 8 priority-ordered sections, resolved tool/MCP status chips, conservative token budget bar with disclaimer, First Visit / Loop Continuation switcher (for `node` / `shared` session modes), and safe Copy Preview action.

### Phase E: Verification & Quality Gates
1. Unit test suites in `tests/` for all three shared engines, server/client validation parity, legacy backward compatibility, and security/secret redaction.
2. UI component & accessibility test suites (`@jest-environment jsdom`) covering overlay toggle, `Shift+D` shortcut, Live Mode read-only projection, focus dimming, edge pills, Status Bar/Overview focus navigation, Edge Inspector, Context Preview First Visit vs. Resume toggle, and Copy Preview.
3. End-to-end verification and full workspace checks: `pnpm test --runInBand`, `pnpm --filter @multi-agent/types build`, `pnpm --filter server build`, `pnpm --filter web build`, plus `graphify update .`.

## Complexity Tracking

No Constitution Check violations require justification. All three capabilities reuse existing Studio persistence models and shared `@multi-agent/types` packaging without introducing new infrastructure or services.
