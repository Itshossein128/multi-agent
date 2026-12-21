# Quickstart & Validation Guide: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Feature**: `027-canvas-dataflow-diagnostics` | **Date**: 2026-12-21  
**References**: [spec.md](./spec.md) · [data-model.md](./data-model.md) · [contracts/dataflow-diagnostics-contracts.md](./contracts/dataflow-diagnostics-contracts.md)

## Prerequisites

- Node.js 20+, pnpm `10.17.0`
- Dependencies installed (`pnpm install --frozen-lockfile`)
- For full live Studio verification: PostgreSQL running (`pnpm db:dev:up && pnpm db:migrate`) and dev servers started (`pnpm dev`)

## Automated Verification Commands

Run these commands from the repository root after implementation:

```powershell
# 1. Build shared types first
pnpm --filter @multi-agent/types build

# 2. Run targeted unit & UI test suites for feature 027
pnpm test --runInBand tests/dataflowProjection.test.ts tests/edgeContractDiagnostics.test.ts tests/agentContextPreview.test.ts tests/canvasDataflowOverlayUi.test.tsx tests/agentContextPreviewUi.test.tsx

# 3. Run full test suite & typecheck
pnpm test --runInBand
pnpm run typecheck:tests

# 4. Verify production builds for server and web
pnpm --filter server build
pnpm --filter web build
```

---

## End-to-End Manual Validation Scenarios

### Scenario 1: Canvas Dataflow & Shared-State Overlay (Design Mode)
1. Open Workflow Studio in a fresh browser session and load a multi-step workflow containing:
   - An Agent step referencing a non-adjacent upstream step via `nodeResultIds`, plus a second broken/unreachable reference.
   - Two Agent steps configured with `sessionMode: "shared"` and `sessionKey: "review-loop"`, plus one Agent step configured with `sessionMode: "node"`.
   - A Memory `write` step and a Memory `read` step sharing `(short_term, "draft")`, plus a separate Memory `read` step using `(long_term, "draft")`.
2. **Verify default off**: Confirm only control-flow edges appear initially and the toolbar **Dataflow & State** button shows `aria-pressed="false"`.
3. **Toggle overlay**: Click **Dataflow & State** in the toolbar (then test toggling with `Shift+D`).
4. **Verify all 3 layers + legend**:
   - Curved dotted connector from the referenced upstream node to the consuming Agent; broken/unreachable reference highlighted in error style.
   - Shared session badges and links connect only the two `"review-loop"` Agents; the per-node Agent shows its subtle per-node indicator.
   - Directional coupling connects `(short_term, "draft")` writer → reader and does **not** couple `(long_term, "draft")`.
   - Compact legend explains every stroke/icon cue without relying on color alone.
5. **Verify focus dimming & read-only guarantees**:
   - Select one Agent node → its incoming/outgoing overlay connectors stay bright while unrelated connectors dim.
   - Click **Auto-Arrange**, then **Undo** / **Redo** → verify workflow topology and undo history remain unaffected by overlay toggling.

### Scenario 2: Static Edge-Level Contract & Condition Routing Diagnostics
1. Open a workflow and configure:
   - Edge A: Compatible upstream `outputSchema` → downstream `inputSchema`.
   - Edge B: Only upstream `outputSchema` declared (downstream uncontracted), or open `additionalProperties`.
   - Edge C: Incompatible root type or missing required field on closed object schema.
   - Edge D: Upstream `outputSchema` with `decision: { type: "string", enum: ["pass", "fail", "escalate"] }` → Condition node (`valueSource: "last_value"`, `valueField: "decision"`) with branches `pass` and `fail` and no `unknownRoute`.
   - Edge E: Input node `inputSchema` → Condition node (`valueSource: "input"`, `valueField: "missing_field"`).
2. **Verify edge pills**:
   - With overlay **off**: Edges B, C, D, and E display warning/mismatch pills; Edge A stays uncluttered.
   - With overlay **on**: Edge A also displays its **Contract OK** pill.
3. **Verify Edge Inspector & Issue Navigation**:
   - Click Edge C's pill → Edge Inspector opens showing the exact missing required field or type mismatch.
   - Open Status Bar issues popover and Workflow Overview validation list → click Edge D's unmapped enum error (`escalate`) → canvas centers on Edge D and selects it.
4. **Verify Save vs. Run & Legacy Compatibility**:
   - Save the workflow while Edge C has an incompatibility → draft saves cleanly.
   - Attempt to start a Run → Run creation is blocked authoritatively until incompatibilities are resolved.
   - Open an existing legacy workflow with **no** `NodeContract` schemas → confirm zero new contract errors, zero warnings, and zero pills.

### Scenario 3: Effective Agent Context & Prompt Preview
1. Select an Agent node linked to a base registry agent (with system prompt and 3 tools, including an MCP server tool).
2. Set step instructions (`taskInstruction`), restrict `activeTools` to 1 tool, select 1 upstream node in `nodeResultIds`, connect a Memory node, enable `sessionMode: "shared"` with `sessionKey: "review-loop"` and `resumePromptMode: "delta"`, and add an `outputSchema` with `maxPayloadBytes` and `captureEvidence: true`.
3. Open **Effective Context Preview** inside the Agent properties panel:
   - Verify all 8 priority-ordered sections render instantly with zero network/LLM calls.
   - Verify canvas node names appear for upstream results and tools clearly distinguish `Active` vs. `Restricted` vs. `Disabled` (and `Inherited` when unrestricted).
   - Verify per-section estimated tokens and cumulative bar against the model context window are labeled as a conservative estimate with **zero** fabricated monetary costs.
4. Switch between **First Visit** and **Loop Continuation (Resume)**:
   - Under `delta` resume mode, confirm Base System Prompt shows `"Retained in session — not resent"` (0 resent tokens) while Step Instructions and Continuation Input remain included.
   - Change `resumePromptMode` to `full` and verify Base System Prompt reappears in the Resume view.
5. Click **Copy Preview** and inspect clipboard text: verify readable structured output with **zero** API keys, tokens, webhook headers, or cross-organization records.

### Scenario 4: Live Mode, Themes, Accessibility & 30+ Node Performance
1. Start or open a run in **Read-Only Live Mode** and toggle **Dataflow & State** (`Shift+D` or toolbar button) → confirm overlay projects the run snapshot cleanly alongside live node/path status without enabling edits.
2. Switch Studio appearance between **Dark** and **Light** themes → verify contrast and non-color-only cues across overlay, legend, edge pills, Edge Inspector, and Context Preview.
3. Navigate toolbar toggle, Status Bar issues, Edge Inspector, and Context Preview tabs using keyboard only (`Tab`, `Enter`, `Space`, `Escape`, `Shift+D`).
4. Load a 30+ node workflow with loops and multiple memory keys → verify smooth panning/dragging both with overlay off (baseline responsiveness) and on.
