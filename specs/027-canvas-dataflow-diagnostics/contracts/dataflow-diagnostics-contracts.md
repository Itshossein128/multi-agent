# Contracts: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Feature**: `027-canvas-dataflow-diagnostics` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

This feature introduces **zero new HTTP API endpoints** and **zero breaking changes to persisted workflow schemas**. Its formal contracts are the shared isomorphic library APIs in `@multi-agent/types`, the server/client validation issue codes, and the UI interaction & accessibility contracts in `apps/web`.

---

## 1. Shared TypeScript Module Contracts (`@multi-agent/types`)

### 1.1 Dataflow & Shared-State Projection (`packages/types/src/dataflowProjection.ts`)

```ts
export interface DataflowProjectionOptions {
  /** Optional canvas label resolver (e.g., agent/tool name lookup). */
  getNodeLabel?: (node: WorkflowNode) => string;
}

export function projectWorkflowDataflow(
  definition: WorkflowDefinition,
  options?: DataflowProjectionOptions,
): DataflowProjection;
```

**Guarantees**:
- Pure and deterministic: never mutates `definition`.
- Uses `getUpstreamNodeIds(definition, nodeId)` so reachability matches `validateNodeResultSources()` exactly.
- Groups shared sessions strictly by `sessionMode === "shared"` and trimmed non-empty `sessionKey`.
- Couples Memory nodes strictly by exact `(memoryType, key.trim())` equality between distinct writer (`write` | `read_write`) and reader (`read` | `read_write`) nodes.

---

### 1.2 Static Edge Contract Diagnostics (`packages/types/src/edgeContractDiagnostics.ts`)

```ts
export const EDGE_CONTRACT_ISSUE_CODES = {
  // Blocking errors on Run compile (draft-saveable: NOT in SAVE_BLOCKING_ISSUE_CODES)
  ROOT_TYPE_MISMATCH: "EDGE_CONTRACT_ROOT_TYPE_MISMATCH",
  MISSING_REQUIRED_FIELD: "EDGE_CONTRACT_MISSING_REQUIRED_FIELD",
  PROPERTY_TYPE_MISMATCH: "EDGE_CONTRACT_PROPERTY_TYPE_MISMATCH",
  ENUM_MISMATCH: "EDGE_CONTRACT_ENUM_MISMATCH",
  CONDITION_NON_OBJECT_SOURCE: "CONDITION_CONTRACT_NON_OBJECT_SOURCE",
  CONDITION_MISSING_FIELD: "CONDITION_CONTRACT_MISSING_FIELD",
  CONDITION_UNMAPPED_ENUM_VALUE: "CONDITION_CONTRACT_UNMAPPED_ENUM_VALUE",
  CONDITION_NO_REACHABLE_BRANCH: "CONDITION_CONTRACT_NO_REACHABLE_BRANCH",

  // Non-blocking warnings
  PARTIAL_COVERAGE: "EDGE_CONTRACT_PARTIAL_COVERAGE",
  OPEN_OBJECT_UNVERIFIED: "EDGE_CONTRACT_OPEN_OBJECT_UNVERIFIED",
  ENUM_SUPERSET: "EDGE_CONTRACT_ENUM_SUPERSET",
  TYPE_NARROWING: "EDGE_CONTRACT_TYPE_NARROWING",
  CONDITION_OPEN_FIELD_UNVERIFIED: "CONDITION_CONTRACT_OPEN_FIELD_UNVERIFIED",
  CONDITION_UNREACHABLE_BRANCH: "CONDITION_CONTRACT_UNREACHABLE_BRANCH",
  CONDITION_ENUM_FALLBACK_USED: "CONDITION_CONTRACT_ENUM_FALLBACK_USED",
} as const;

export function evaluateWorkflowEdgeContracts(
  definition: WorkflowDefinition,
): WorkflowEdgeContractReport;
```

**Guarantees**:
- **Legacy compatibility**: Workflows with zero declared `NodeContract` schemas return `status: "none"` for every edge and `issues: []`.
- **Fail-closed preservation**: If either schema on an edge fails `isUsableSchema()` (malformed or unsupported keyword), `evaluateWorkflowEdgeContracts()` never returns `"compatible"`; existing `INVALID_CONTRACT_SCHEMA` / `UNSUPPORTED_SCHEMA_KEYWORD` errors remain authoritative.
- **Server & Client Parity**:
  - `apps/server/src/compiler/validation.ts` maps `evaluateWorkflowEdgeContracts(definition).issues` onto `ctx.add(finding.severity, finding.code, finding.message, finding.targetNodeId, finding.edgeId)`.
  - None of the new `EDGE_CONTRACT_*` or `CONDITION_CONTRACT_*` codes are added to `SAVE_BLOCKING_ISSUE_CODES`, so drafts remain saveable while Run compilation blocks authoritatively on any `level === "error"` issue.
  - `apps/web/src/lib/workflow/validation.ts` emits the identical codes, severities, and `edgeId`/`nodeId` targets so `StatusBar`, `Overview`, `WorkflowEdge`, and `EdgeProperties` stay in exact sync with the server.

---

### 1.3 Effective Agent Context Preview (`packages/types/src/agentContextPreview.ts`)

```ts
export interface BuildAgentContextPreviewInput {
  definition: WorkflowDefinition;
  nodeId: string;
  agents: AgentRecord[];
  tools: ToolRecord[];
  /** Active tenant/org ID for defensive cross-tenant guard. */
  tenantId?: string;
  /** Preview visit mode; defaults to "first_visit". */
  visitMode?: "first_visit" | "resume";
  /** Optional canvas label resolver for upstream/memory/peer nodes. */
  getNodeLabel?: (node: WorkflowNode) => string;
}

export function estimateTokensUtf8(value: unknown): number;

export function resolveModelContextWindow(backend?: AgentBackend): {
  contextWindowTokens: number;
  source: "known_model" | "default_fallback";
};

export function buildAgentContextPreview(
  input: BuildAgentContextPreviewInput,
): AgentContextPreview;
```

**Guarantees**:
- `estimateTokensUtf8(value)` uses `TextEncoder` (`Math.ceil(bytes * 0.25)`), producing byte-identical counts to `Utf8ByteEstimator` in `src/agents/runtime/contextAssembler.ts`.
- Never performs network I/O, never calls LLM providers, and never computes or fabricates monetary cost figures.
- Strictly filters out agents/tools whose `tenantId` does not match `input.tenantId` (when `tenantId` is provided) and strips/redacts all credential-like fields (`headers`, `credentialAlias`, `env`, API key patterns, bearer tokens) from both structured sections and `copyableText`.
- When `visitMode === "resume"` and `sessionMode !== "stateless"`:
  - `resumePromptMode === "delta"` marks `base_system_prompt` as `"omitted_on_resume"` (0 resent tokens) and includes Session Continuation + Step Instructions + Continuation Input + Upstream Results/Memory.
  - `resumePromptMode === "full"` keeps all sections included alongside Session Continuation metadata.

---

## 2. UI & Accessibility Contracts (`apps/web`)

### 2.1 Toolbar Toggle & Keyboard Shortcut (`EditorToolbar.tsx`, `WorkflowEditor.tsx`)
- Control: Toggle button labeled `"Dataflow & State"` with `aria-pressed={showDataflowOverlay}`, descriptive `title="Toggle Dataflow & State overlay (Shift+D)"`, active icon + border/badge state.
- Available in both **Design Mode** and **Read-Only Live Mode**.
- Keyboard shortcut: `Shift+D` (ignored when focus is inside `INPUT`, `TEXTAREA`, `SELECT`, or `contentEditable`, or when Ctrl/Alt/Meta is held).

### 2.2 Canvas Overlay & Legend (`DataflowOverlayLayer.tsx`, `DataflowLegend.tsx`)
- Rendered via `<ViewportPortal>` only when `showDataflowOverlay === true`.
- SVG `<g aria-hidden="true">` connectors with distinct stroke dash patterns + SVG arrow markers per category (`result-valid`, `result-broken`, `session-shared`, `memory-coupling`).
- Focus/Selection Dimming: when `selectedNodeIds.length > 0` (Design Mode) or `selectedInspectNodeId` is set (Live Mode), connectors attached to a selected/focused node render at full opacity (`opacity: 1`) with emphasized stroke width, while unrelated connectors dim (`opacity: 0.16`).
- Compact `<DataflowLegend />` positioned in a non-overlapping canvas corner (`role="region" aria-label="Dataflow & State overlay legend"`) displaying stroke sample + icon + text label for all three relationship categories and broken references.

### 2.3 Edge Contract Status Pills & Edge Inspector (`WorkflowEdge.tsx`, `EdgeContractSection.tsx`)
- Edge pills render inside `EdgeLabelRenderer` whenever:
  - `diagnostic.status === "warning"` or `diagnostic.status === "incompatible"`, OR
  - `showDataflowOverlay && diagnostic.status === "compatible"`.
- Clicking or pressing Enter/Space on an edge pill calls `selectEdgeOnly(edge.id)` (in Design Mode) and opens `EdgeProperties` with the **Contract Compatibility** section showing status badge, producer/consumer contract summary, and every field/branch finding.
- In `StatusBar` and `Overview`, edge contract issues carry `edgeId` and use existing `focusIssue(issue)` to pan/center the canvas on the edge and select it.

### 2.4 Effective Agent Context Preview (`AgentContextPreviewDrawer.tsx`)
- Mounted inside `AgentForm` in `NodeForms.tsx` as a collapsible/expandable drawer (`aria-expanded`, `aria-controls`).
- Displays:
  - Header with estimated token progress meter (`estimatedInputTokens / availableInputTokens`, explicitly marked `"Estimated tokens · offline"`), context window badge, and **Copy Preview** button with confirmation feedback (`aria-live="polite"`).
  - Conditional **First Visit** / **Loop Continuation (Resume)** segmented control (`role="tablist"`) when `supportsResumeView === true`.
  - All 8 priority-ordered sections with per-section estimated token badges, status pills (`Included`, `Retained in session`, `Empty`, `Trim risk`), resolved tool & MCP chips (`Inherited`, `Active`, `Restricted`, `Disabled`), and broken-reference alerts.
