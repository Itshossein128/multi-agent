# Data Model: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Feature**: `027-canvas-dataflow-diagnostics` | **Date**: 2026-12-21 | **Spec**: [spec.md](./spec.md)

All entities below are **pure derived/transient projections** computed deterministically from existing persisted `WorkflowDefinition`, `AgentRecord[]`, and `ToolRecord[]` models. **No database schema changes, migrations, or breaking changes to `WorkflowDefinition` persistence are required.**

---

## 1. Dataflow & Shared-State Projection (`packages/types/src/dataflowProjection.ts`)

### `UpstreamResultDependency`

Represents one entry from an Agent or Tool node's `config.nodeResultIds`.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Deterministic key: `result:${sourceNodeId}:${targetNodeId}` |
| `sourceNodeId` | `string` | Referenced node ID (may not exist in `definition.nodes` when broken) |
| `sourceLabel` | `string` | Resolved canvas label, or `"Missing node"` when absent |
| `targetNodeId` | `string` | Consuming Agent or Tool node ID |
| `targetLabel` | `string` | Resolved canvas label of consuming node |
| `status` | `"valid" \| "missing" \| "self" \| "unreachable"` | Validity computed against `getUpstreamNodeIds(definition, targetNodeId)` |
| `reason` | `string \| undefined` | Human-readable explanation when `status !== "valid"` |

**Validation / Derivation Rules**:
- Only `agent` and `tool` nodes with non-empty `config.nodeResultIds` emit dependencies.
- `status === "self"` when `sourceNodeId === targetNodeId`.
- `status === "missing"` when `sourceNodeId` is absent from `definition.nodes`.
- `status === "unreachable"` when `sourceNodeId` exists in `definition.nodes` but is not in `getUpstreamNodeIds(definition, targetNodeId)`.
- `status === "valid"` otherwise.
- Connectors on the canvas are drawn for `"valid"` and `"unreachable"` (two existing nodes); `"missing"` and `"self"` surface as node-level broken-reference badges on `targetNodeId` (and in tooltips/inspectors).

### `SessionGroup` & `NodeSessionIndicator`

Represents Agent nodes sharing a persistent conversation session (`sessionMode === "shared"`) or retaining a per-node session (`sessionMode === "node"`).

| Entity / Field | Type | Description |
|----------------|------|-------------|
| `SessionGroup.id` | `string` | Deterministic key: `session:${sessionKey}` |
| `SessionGroup.sessionKey` | `string` | Trimmed non-empty shared session key |
| `SessionGroup.groupIndex` | `number` | Deterministic 0-based index (sorted by `sessionKey`) for accessible pattern/color pairing |
| `SessionGroup.nodeIds` | `string[]` | Ordered Agent node IDs belonging to this shared key |
| `SessionGroup.isSingleton` | `boolean` | `true` when `nodeIds.length === 1` (renders badge without inter-node link) |
| `SessionGroup.links` | `Array<{ id: string; sourceNodeId: string; targetNodeId: string }>` | Pairwise chain links connecting consecutive members in canvas/graph order (`nodeIds.length >= 2`) |
| `NodeSessionIndicator.nodeId` | `string` | Agent node ID |
| `NodeSessionIndicator.mode` | `"node" \| "shared"` | Persistent session mode (`stateless` agents emit no indicator) |
| `NodeSessionIndicator.sessionKey` | `string \| undefined` | Present for `"shared"` mode |
| `NodeSessionIndicator.groupIndex` | `number \| undefined` | Matches `SessionGroup.groupIndex` for `"shared"` mode |
| `NodeSessionIndicator.resumePromptMode` | `"delta" \| "full"` | Effective resume prompt mode (defaults to `"delta"`) |

### `MemoryCoupling` & `MemoryNodeIndicator`

Represents directional data coupling between Memory nodes sharing the exact `(memoryType, key)` pair.

| Entity / Field | Type | Description |
|----------------|------|-------------|
| `MemoryCoupling.id` | `string` | Deterministic key: `memory:${memoryType}:${key}:${writerNodeId}:${readerNodeId}` |
| `MemoryCoupling.memoryType` | `"short_term" \| "long_term" \| "shared"` | Exact memory scope |
| `MemoryCoupling.key` | `string` | Trimmed non-empty memory key |
| `MemoryCoupling.writerNodeId` | `string` | Memory node with `mode: "write" \| "read_write"` |
| `MemoryCoupling.readerNodeId` | `string` | Distinct Memory node (`readerNodeId !== writerNodeId`) with `mode: "read" \| "read_write"` |
| `MemoryNodeIndicator.nodeId` | `string` | Memory node ID |
| `MemoryNodeIndicator.memoryType` | `"short_term" \| "long_term" \| "shared"` | Memory scope |
| `MemoryNodeIndicator.key` | `string` | Trimmed memory key |
| `MemoryNodeIndicator.mode` | `"read" \| "write" \| "read_write"` | Operation mode |
| `MemoryNodeIndicator.coupledCount` | `number` | Number of distinct peer nodes coupled on the same `(memoryType, key)` |

**Derivation Rules**:
- Nodes with empty/whitespace-only `key` or invalid `memoryType` are omitted from coupling edges (existing validation handles invalid memory config).
- Two Memory nodes are coupled **if and only if** `a.memoryType === b.memoryType && a.key.trim() === b.key.trim() && a.id !== b.id` and one can write (`write` | `read_write`) while the other can read (`read` | `read_write`).

### `DataflowProjection`

Top-level aggregate returned by `projectWorkflowDataflow(definition, options)`:

| Field | Type | Description |
|-------|------|-------------|
| `resultDependencies` | `UpstreamResultDependency[]` | All explicit upstream result dependencies (valid + broken) |
| `brokenResultRefsByNodeId` | `Record<string, UpstreamResultDependency[]>` | Broken/missing/self/unreachable refs indexed by consumer node ID |
| `sessionGroups` | `SessionGroup[]` | All shared session groups sorted deterministically |
| `sessionByNodeId` | `Record<string, NodeSessionIndicator>` | Session indicator per Agent node (`node` or `shared`) |
| `memoryCouplings` | `MemoryCoupling[]` | All directional `(memoryType, key)` writer → reader links |
| `memoryByNodeId` | `Record<string, MemoryNodeIndicator>` | Memory badge metadata per Memory node |
| `relatedNodeIdsByNodeId` | `Record<string, string[]>` | Precomputed adjacency map of overlay-related nodes for O(1) focus/selection dimming |

---

## 2. Static Edge Contract Diagnostics (`packages/types/src/edgeContractDiagnostics.ts`)

### `EdgeContractStatus`

`"none" | "compatible" | "warning" | "incompatible"`

- `"none"`: Neither side has a relevant contract (legacy workflow / uncontracted edge) — renders no pill and produces zero issues.
- `"compatible"`: Both sides have valid contracts (or Condition routing aligns with a valid declared contract) with zero findings.
- `"warning"`: Partial coverage, open `additionalProperties` uncertainty, type narrowing (`number` → `integer`), unreachable Condition branch while other branches remain valid, or unmapped enum value handled by `unknownRoute`.
- `"incompatible"`: Guaranteed schema mismatch, missing required field on closed object, conflicting shared property type, disjoint enum/const constraints, non-object source for Condition `valueField`, missing `valueField` on closed object, unmapped Condition enum value with no `unknownRoute`, or zero reachable Condition branches.

### `EdgeContractFinding`

| Field | Type | Description |
|-------|------|-------------|
| `code` | `EdgeContractIssueCode` | Stable machine-readable code (`EDGE_CONTRACT_*` or `CONDITION_CONTRACT_*`) |
| `severity` | `"error" \| "warning"` | Diagnostic severity |
| `message` | `string` | Plain-language, sanitized explanation (never includes raw runtime secret/payload values) |
| `path` | `string \| undefined` | JSON path within schema, e.g. `$.decision` or `$.customer.email` |
| `sourceKind` | `"edge_schema" \| "condition_last_value" \| "condition_input"` | Which check produced this finding |
| `sourceNodeId` | `string` | Contract producer node ID (edge source, or workflow Input node for `condition_input`) |
| `targetNodeId` | `string` | Contract consumer node ID (edge target) |
| `edgeId` | `string` | Workflow edge ID |

### `EdgeContractDiagnostic`

| Field | Type | Description |
|-------|------|-------------|
| `edgeId` | `string` | Workflow edge ID |
| `sourceNodeId` | `string` | Edge source node ID |
| `targetNodeId` | `string` | Edge target node ID |
| `contractSourceNodeId` | `string` | Actual schema producer node ID (same as `sourceNodeId`, or Input node ID for `valueSource: "input"`) |
| `status` | `EdgeContractStatus` | Aggregate status (`incompatible` > `warning` > `compatible` > `none`) |
| `summary` | `string` | Short summary suitable for pill tooltip and Edge Inspector header |
| `upstreamHasSchema` | `boolean` | Whether the relevant producer schema is declared and usable |
| `downstreamHasSchema` | `boolean` | Whether the consumer declares `inputSchema` or Condition routing (`valueField` + `branches`) |
| `findings` | `EdgeContractFinding[]` | Ordered list of field-level / routing findings (capped at `MAX_CONTRACT_DIAGNOSTICS = 25`) |

### `WorkflowEdgeContractReport`

| Field | Type | Description |
|-------|------|-------------|
| `byEdgeId` | `Record<string, EdgeContractDiagnostic>` | Lookup for `FlowCanvas`, `WorkflowEdge`, and `EdgeProperties` |
| `issues` | `EdgeContractFinding[]` | Flat list mapped into `WorkflowIssue[]` by both server and client `validateWorkflow()` |

---

## 3. Effective Agent Context Preview (`packages/types/src/agentContextPreview.ts`)

### `ContextPreviewVisitMode`

`"first_visit" | "resume"`

### `ContextPreviewSectionId`

`"base_system_prompt" | "step_instructions" | "incoming_input" | "upstream_results" | "memory_inputs" | "active_tools" | "session_continuation" | "output_contract"`

### `ContextPreviewSection`

| Field | Type | Description |
|-------|------|-------------|
| `id` | `ContextPreviewSectionId` | Stable section identifier |
| `title` | `string` | Human-readable section heading |
| `priority` | `number` | Runtime priority rank matching `DefaultContextAssembler.PRIORITY` |
| `status` | `"included" \| "omitted_on_resume" \| "empty" \| "warning"` | Inclusion status for current visit mode |
| `content` | `string` | Rendered sanitized preview text (or placeholder / omission explanation) |
| `estimatedTokens` | `number` | Conservative UTF-8 byte-based token estimate (`0` when `omitted_on_resume` or `empty`) |
| `atRiskOfTrimming` | `boolean` | `true` when cumulative required + higher-priority tokens exceed `availableInputTokens` |
| `notes` | `string[]` | Contextual annotations (e.g., `"Retained in active session (delta resume)"`, `"Uncontracted upstream — placeholder shown"`) |

### `ResolvedToolPreviewItem`

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Tool ID |
| `name` | `string` | Display name |
| `category` | `string` | Tool category (`function`, `http`, `mcp`, etc.) |
| `mcpServerAlias` | `string \| undefined` | MCP server alias when `category === "mcp"` |
| `status` | `"inherited" \| "active" \| "restricted" \| "disabled"` | Effective visibility after `activeTools` & `tool.enabled` resolution |

### `ContextPreviewTokenBudget`

| Field | Type | Description |
|-------|------|-------------|
| `contextWindowTokens` | `number` | Known model context window or `128_000` default |
| `contextWindowSource` | `"known_model" \| "default_fallback"` | Whether window came from model catalog or runtime default |
| `reservedOutputTokens` | `number` | Effective reserved output tokens (model `maxTokens` override if smaller, else `8_000`) |
| `availableInputTokens` | `number` | `Math.max(1024, contextWindowTokens - reservedOutputTokens)` |
| `estimatedInputTokens` | `number` | Sum of `estimatedTokens` across active preview sections |
| `utilizationRatio` | `number` | `estimatedInputTokens / availableInputTokens` |
| `overBudget` | `boolean` | `estimatedInputTokens > availableInputTokens` |
| `estimateDisclaimer` | `string` | Explicit label: `"Conservative UTF-8 estimate (not a provider billing quote)"` |

### `AgentContextPreview`

| Field | Type | Description |
|-------|------|-------------|
| `nodeId` | `string` | Target Agent node ID |
| `nodeLabel` | `string` | Current canvas label |
| `linkedAgent` | `{ id: string; name: string; backendLabel: string; enabled: boolean } \| null` | Safe summary of linked base agent (never credentials or headers) |
| `visitMode` | `ContextPreviewVisitMode` | Active view mode (`first_visit` or `resume`) |
| `supportsResumeView` | `boolean` | `true` iff `sessionMode === "node" \|\| sessionMode === "shared"` |
| `sessionSummary` | `{ sessionMode: AgentSessionMode; sessionKey?: string; resumePromptMode: AgentResumePromptMode; sharedPeerLabels: string[] }` | Session continuation summary |
| `tools` | `ResolvedToolPreviewItem[]` | Resolved tool & MCP server items with inherited/active/restricted/disabled states |
| `sections` | `ContextPreviewSection[]` | All 8 sections ordered by descending runtime priority |
| `budget` | `ContextPreviewTokenBudget` | Conservative token breakdown and budget status |
| `copyableText` | `string` | Sanitized, credential-scrubbed plain-text representation for clipboard copy |
| `warnings` | `string[]` | Actionable notices (e.g., missing linked agent, broken upstream refs, budget overflow) |

---

## 4. Client Store State Extension (`apps/web/src/store/useWorkflowStore.ts`)

| Field / Action | Type | Persistence | History / Dirty Impact |
|----------------|------|-------------|------------------------|
| `showDataflowOverlay` | `boolean` | `sessionStorage["studio:dataflow-overlay"]` (default `false`) | Never marks `isDirty`; never pushes to `WorkflowHistory` |
| `toggleDataflowOverlay()` | `() => void` | Updates `sessionStorage` | Read-only UI preference |
| `setDataflowOverlay(enabled: boolean)` | `(enabled: boolean) => void` | Updates `sessionStorage` | Read-only UI preference |
