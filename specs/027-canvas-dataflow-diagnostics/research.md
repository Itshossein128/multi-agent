# Research & Technical Decisions: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Feature**: `027-canvas-dataflow-diagnostics` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

## Research Summary

Codebase inspection of `packages/types`, `apps/server`, `apps/web`, and `src/agents/runtime` confirmed that all underlying workflow configuration fields (`nodeResultIds`, `sessionMode`, `sessionKey`, `resumePromptMode`, `inputMode`, `activeTools`, `taskInstruction`, `NodeContract`, `MemoryNodeConfig`, `ConditionNodeConfig`) and runtime validation/assembly engines already exist. Every technical question from the feature specification is resolved below with zero remaining unknowns.

---

## Decision 1: Shared Isomorphic Domain Modules in `@multi-agent/types`

- **Decision**: Implement the three pure analytical engines as zero-dependency TypeScript modules inside `packages/types/src/`:
  1. `packages/types/src/dataflowProjection.ts` — projects explicit upstream result dependencies, shared/per-node session groups, and directional `(memoryType, key)` couplings from any `WorkflowDefinition`.
  2. `packages/types/src/edgeContractDiagnostics.ts` — evaluates static edge-level contract compatibility (`outputSchema → inputSchema`, `outputSchema → Condition`, and `Input.inputSchema → Condition`) using the existing supported JSON Schema subset in `packages/types/src/schemaValidation.ts`.
  3. `packages/types/src/agentContextPreview.ts` — deterministically assembles the 8 priority-ordered Agent preview sections, resolves effective tool/MCP subsets via `packages/types/src/agentStepConfig.ts`, supports `first_visit` vs. `resume` (`delta` vs. `full`), and computes conservative UTF-8 token estimates.
- **Rationale**:
  - `packages/types` is already imported by `apps/web`, `apps/server`, and `src/` with Jest path mapping (`^@multi-agent/types$`).
  - Placing static edge contract validation in `@multi-agent/types` guarantees **exact parity** between client-side authoring diagnostics (`apps/web/src/lib/workflow/validation.ts`) and authoritative server-side validation (`apps/server/src/compiler/validation.ts`), preventing drift.
  - Pure, stateless functions are directly unit-testable under Jest without DOM or database setup.
- **Alternatives Considered**:
  - *Web-only implementation*: Rejected because FR-013 requires authoritative server validation to enforce the same static edge contract compatibility rules on run creation.
  - *Server HTTP preview endpoint*: Rejected for the offline context preview because the prompt and spec require deterministic, instant (< 1 s), zero-cost offline previewing of unsaved draft edits while operating strictly on already tenant-authorized workflow/agent/tool metadata loaded in the Studio store.

---

## Decision 2: Overlay Rendering via `@xyflow/react` `<ViewportPortal>`

- **Decision**: Render secondary overlay connectors (upstream result dependencies, shared session links, memory key coupling) inside a dedicated `<DataflowOverlayLayer />` mounted in `@xyflow/react` v12's `<ViewportPortal>` only when `showDataflowOverlay === true`. Render compact node-level session/memory/broken-ref indicators inside `WorkflowNodes.tsx` only when `showDataflowOverlay === true`, and render a compact `<DataflowLegend />` via React Flow `<Panel>`.
- **Rationale**:
  - `<ViewportPortal>` automatically tracks canvas pan and zoom transforms in lockstep with React Flow nodes while keeping overlay connectors **completely outside** React Flow's `edges` state array.
  - This guarantees by construction that overlay connectors can never be selected as workflow edges, accidentally deleted, serialized into `WorkflowDefinition`, interfere with `autoArrangeNodes()`, or push entries onto `WorkflowHistory` (Undo/Redo).
  - Conditional mounting (`{showDataflowOverlay && <DataflowOverlayLayer ... />}`) plus an early-exit memo when `!showDataflowOverlay` ensures **zero re-render or graph-traversal overhead** on 30+ node graphs when the overlay is disabled.
  - In Read-Only Live Mode (`live = true`), `FlowCanvas` already binds `definition = liveDefinition ?? EMPTY_LIVE_DEFINITION`, so `<DataflowOverlayLayer />` works seamlessly as a read-only projection of the observed run snapshot without touching live execution rings or traversed edge animations.
- **Alternatives Considered**:
  - *Injecting synthetic edges into `rfEdges`*: Rejected because synthetic edges complicate `onEdgesChange`, edge selection, keyboard deletion, parallel-edge spacing, and `MiniMap` rendering, and risk leaking synthetic IDs into store handlers.
  - *External HTML overlay outside React Flow*: Rejected because it would have to manually subscribe to viewport pan/zoom transforms, introducing frame lag during dragging and zooming.

---

## Decision 3: Overlay State Persistence & Keyboard Shortcut

- **Decision**:
  - Store `showDataflowOverlay: boolean` in `useWorkflowStore` initialized to `false`, synchronized with `window.sessionStorage` (`studio:dataflow-overlay`) on toggle and hydrated on client mount without mutating `definition`, `isDirty`, or `WorkflowHistory`.
  - Bind keyboard shortcut **`Shift+D`** (when no Ctrl/Meta/Alt modifier is pressed and `!isEditableTarget(event.target)`) in `WorkflowEditor.tsx` **before** the `if (live)` early return so toggling works in both Design Mode and Read-Only Live Mode.
- **Rationale**:
  - Starts off by default on every new browser session (FR-001) while persisting across workflow switches and panel toggles within the same session.
  - `Alt+D` conflicts with Windows browser address-bar focus shortcuts and `Ctrl+D` conflicts with browser bookmarking; `Shift+D` outside text inputs is safe across Windows, macOS, and Linux.
- **Alternatives Considered**:
  - *`localStorage` persistence*: Rejected because FR-001 specifies off by default for new sessions and persisted per-session.
  - *Saving overlay flag inside `WorkflowDefinition`*: Rejected because FR-006 forbids mutating workflow data or dirty/undo state when toggling the overlay.

---

## Decision 4: Static Edge Contract Compatibility & Save vs. Run Enforcement

- **Decision**:
  - Extend static compatibility analysis over the supported JSON Schema subset already enforced by `packages/types/src/schemaValidation.ts` (`type`, `properties`, `required`, `additionalProperties`, `enum`, `const`, `items`, `allOf`, `anyOf`, `oneOf`, local `$ref`).
  - Defer cleanly when either side fails `isUsableSchema` / `findUnsupportedSchemaKeywords` so existing fail-closed contract errors (`INVALID_CONTRACT_SCHEMA`, `UNSUPPORTED_SCHEMA_KEYWORD`) remain authoritative and an invalid schema is never reported as `"compatible"`.
  - Assign stable issue codes:
    - Errors (blocking on Run compile, **not** in `SAVE_BLOCKING_ISSUE_CODES` so drafts remain saveable during multi-node contract editing):
      - `EDGE_CONTRACT_ROOT_TYPE_MISMATCH`
      - `EDGE_CONTRACT_MISSING_REQUIRED_FIELD`
      - `EDGE_CONTRACT_PROPERTY_TYPE_MISMATCH`
      - `EDGE_CONTRACT_ENUM_MISMATCH`
      - `CONDITION_CONTRACT_NON_OBJECT_SOURCE`
      - `CONDITION_CONTRACT_MISSING_FIELD`
      - `CONDITION_CONTRACT_UNMAPPED_ENUM_VALUE`
      - `CONDITION_CONTRACT_NO_REACHABLE_BRANCH`
    - Warnings (non-blocking):
      - `EDGE_CONTRACT_PARTIAL_COVERAGE`
      - `EDGE_CONTRACT_OPEN_OBJECT_UNVERIFIED`
      - `EDGE_CONTRACT_ENUM_SUPERSET`
      - `EDGE_CONTRACT_TYPE_NARROWING` (e.g., upstream `number` → downstream `integer`)
      - `CONDITION_CONTRACT_OPEN_FIELD_UNVERIFIED`
      - `CONDITION_CONTRACT_UNREACHABLE_BRANCH`
      - `CONDITION_CONTRACT_ENUM_FALLBACK_USED`
  - **Legacy Compatibility**: When an edge has neither upstream `outputSchema` nor downstream `inputSchema` (and is not a contracted Condition routing edge), `status` is `"none"` and **zero** issues or pills are emitted.
  - **Status Bar, Workflow Overview, and Edge Focus**: `useWorkflowStore.focusIssue(issue)` already supports `issue.edgeId` (centering between source and target nodes and calling `set({ selectedEdgeIds: [issue.edgeId], selectedNodeIds: [] })`), so attaching `edgeId` to every edge contract issue immediately enables clickable/keyboard focus navigation from `StatusBar`, `Overview`, and edge pills!
- **Rationale**:
  - Matches `apps/server/src/compiler/validation.ts`'s documented rule: structurally malformed definitions block save (`SAVE_BLOCKING_ISSUE_CODES`), while cross-node consistency issues stay saveable drafts and block run creation authoritatively.
  - Matches `apps/server/src/compiler/nodeValidators.ts`'s case-insensitive branch comparison when checking Condition enum values against branch keys.
- **Alternatives Considered**:
  - *Adding edge contract errors to `SAVE_BLOCKING_ISSUE_CODES`*: Rejected because editing two connected nodes' schemas one at a time temporarily creates a mismatch; blocking save would prevent saving intermediate work.
  - *Making all incompatibilities warnings only*: Rejected because the spec calls for three distinct states (`Compatible`, `Warning / Partial`, `Incompatible / Error`) and states legacy workflows must remain valid with "zero new blocking errors", confirming that contracted incompatibilities are blocking errors at Run validation.

---

## Decision 5: Runtime-Aligned Conservative Token Estimator & Effective Context Preview

- **Decision**:
  - Extract a browser-and-Node-safe UTF-8 byte token estimator helper `estimateTokensUtf8(value: unknown): number` in `packages/types/src/agentContextPreview.ts` using `TextEncoder` (`Math.ceil(new TextEncoder().encode(text).byteLength * 0.25)`), matching `Utf8ByteEstimator` in `src/agents/runtime/contextAssembler.ts` byte-for-byte.
  - Reuse the exact default budget constants from `contextAssembler.ts`: `DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000` and `DEFAULT_RESERVED_OUTPUT_TOKENS = 8_000`, supplemented by a deterministic static lookup table of known provider/model context windows (with fallback explicitly labeled `"Default estimate (128k)"`). Never compute or display monetary cost.
  - Align the 8 preview sections with `PRIORITY` in `contextAssembler.ts` and `continuationPrompt()` in `src/agents/runtime/cliAgentExecutor.ts`:
    1. Base System Prompt (`priority: 100`, omitted/retained-in-session with 0 resent tokens on `resume` + `delta`)
    2. Step Instructions (`priority: 95`, always included on both `first_visit` and `resume`)
    3. Incoming Input Summary (`priority: 90`, `inputMode` + expected upstream shape from upstream `outputSchema` or explicit placeholder; labeled `CONTINUATION INPUT` on `resume` + `delta`)
    4. Selected Upstream Results (`priority: 70`, `nodeResultIds` resolved to live canvas node names via shared `nodeLabel` logic, flagging broken/unreachable refs)
    5. Shared / Long-Term Memory Inputs (`priority: 65` / `50`, upstream/connected `memory` nodes with `(memoryType, key, mode)` plus agent-level memory settings if enabled)
    6. Active Tool Subset (`priority: 45`, resolved via `resolveEffectiveAgentStepConfig()` showing inherited, active subset, restricted-out, and disabled tools & MCP server aliases)
    7. Session Continuation Behavior (`priority: 35`, `stateless` vs. `node` vs. `shared` + `sessionKey` + `delta` vs. `full` resume prompt mode)
    8. Output Contract Requirements (`priority: 25`, `outputSchema` summary, `maxPayloadBytes` default 256 KiB or explicit override, `captureEvidence`)
  - **Strict Secret & Cross-Tenant Hygiene**:
    - Accept only already tenant-scoped `agents` and `tools` collections; verify `agent.tenantId` matches active `orgId` when provided.
    - Exclude `webhook.headers`, `webhook.credentialAlias`, `backend.env`, and any sensitive metadata keys from preview assembly.
    - Pass the formatted copyable string through a defensive secret-pattern scrub check (`sanitizePreviewText`) before returning or copying to clipboard.
- **Rationale**:
  - Byte-exact parity with `Utf8ByteEstimator` ensures the preview estimate never drifts from runtime budget trimming in `DefaultContextAssembler`.
  - Using `TextEncoder` avoids Node `Buffer` polyfill requirements in Next.js client bundles.
- **Alternatives Considered**:
  - *Bundling a BPE tokenizer (e.g., `tiktoken`)*: Rejected because it adds heavy WASM bundle size, varies by provider, and diverges from Studio's runtime `Utf8ByteEstimator` (which is intentionally dependency-free and conservative).

---

## Decision 6: Theme-Safe Non-Color-Only Visual Semantics

- **Decision**:
  - Define distinct visual encodings combining color, line/stroke style, icon, and text label for every indicator, using CSS variables / theme-aware Tailwind classes tested against both dark (`:root`) and light (`html[data-appearance="light"]` in `apps/web/src/app/globals.css`) appearances:
    - **Upstream Result Dependency (Valid)**: Cyan/sky curved dotted stroke (`strokeDasharray="4 4"`) + arrow/link icon + `"Ref"` badge on legend.
    - **Upstream Result Dependency (Broken/Unreachable)**: Red/rose dashed-dot stroke (`strokeDasharray="6 3 2 3"`) + alert triangle icon + `"Broken ref"` badge.
    - **Shared Session Group**: Violet/purple curved long-dash link (`strokeDasharray="10 4"`) + link/message-square icon + shared `sessionKey` group badge (distinct group marker per key); per-node session gets a subtle slate/indigo repeat icon badge (`"Node session"`).
    - **Memory Key Coupling**: Amber/teal directional dotted-arrow stroke (`strokeDasharray="2 4"`) + database icon + `memoryType:key` pill (`short_term` / `long_term` / `shared` scope icon + key text).
    - **Edge Contract Pills**:
      - Compatible: Emerald pill + `CheckCircle2` icon + `"Contract OK"`
      - Warning / Partial: Amber pill + `AlertTriangle` icon + `"Partial"` / `"Warning"`
      - Incompatible / Error: Rose/Red pill + `CircleAlert` icon + `"Mismatch"`
- **Rationale**: Satisfies FR-003, FR-009, and FR-020 (never color alone; readable in both Light and Dark Studio themes; full keyboard focus rings and accessible `aria-label` / `aria-pressed` / `role` attributes).
