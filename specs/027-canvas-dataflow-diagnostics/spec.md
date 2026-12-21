# Feature Specification: Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview

**Feature Branch**: `027-canvas-dataflow-diagnostics`

**Created**: 2026-12-21

**Status**: Draft

**Input**: User description: "Visual Dataflow Overlay, Edge Contract Diagnostics, and Effective Agent Context Preview in the Workflow Studio Canvas: (1) toggleable Dataflow & State overlay in Design Mode and Read-Only Live Mode showing explicit upstream result dependencies, shared session groups, and memory key coupling with accessible non-color-only cues, compact legend, and focus/selection highlighting; (2) static edge-level contract and Condition routing compatibility diagnostics surfacing Compatible, Warning/Partial, and Incompatible/Error states on edges, Edge Inspector, Status Bar, and Workflow Overview while keeping legacy contract-free workflows valid with zero new blocking errors; (3) deterministic offline Effective Context Preview in the Agent node inspector showing priority-ordered runtime assembly sections, resolved tool subset, session continuation behavior with First Visit vs Loop Continuation views, conservative per-section estimated token breakdown against context window, copyable output, and strict secret/tenant isolation."

## Overview & Scope Boundaries

### Problem Statement

In Multi-Agent Studio, the workflow canvas clearly illustrates execution control flow (normal and conditional connections), yet implicit data dependencies, shared state, contract compatibility, and runtime prompt assembly remain hidden inside individual node property forms. Designers and reviewers currently have to click through multiple nodes and collapsed panels to determine:

1. Which non-adjacent upstream step results an Agent or Tool step explicitly pulls into its context.
2. Which Agent steps share a persistent conversation thread via a common session key (or preserve state across visits on a single node).
3. Which Memory steps write to and read from the same memory scope and key.
4. Whether an upstream step's declared output contract actually satisfies a downstream step's input contract, or whether a Condition step's routing field and branches align with the upstream or workflow-input contract.
5. What exact effective instructions, incoming context, upstream results, memory inputs, active tools, session behavior, output constraints, and estimated token budget an Agent step will receive once shared registry defaults are merged with step-level overrides.

### In Scope

1. **Canvas Dataflow & Shared-State Overlay (Design Mode & Read-Only Live Mode)**: A toggleable visual projection layer surfacing explicit upstream result dependencies, shared conversation session groups, and memory key coupling without mutating workflow topology.
2. **Static Edge-Level Contract & Routing Compatibility Diagnostics**: Static compatibility validation across connected edges (upstream output contract to downstream input contract, upstream output contract to Condition routing field and branches, and workflow Input contract to Condition routing field and branches) with three clear diagnostic states surfaced on edges, in the Edge Inspector, in the Status Bar, and in the Workflow Overview.
3. **Effective Agent Context & Prompt Preview**: A deterministic, zero-cost, offline preview drawer/section inside the Agent node properties panel showing priority-ordered assembled context, resolved tools, session continuation behavior (First Visit vs. Loop Continuation), conservative per-section token estimates, and copyable preview text with strict secret and tenant isolation.

### Out of Scope

- Introducing a new variable templating syntax or named data ports on workflow nodes (covered separately by feature specification `016-explicit-data-mapping`).
- Changing runtime execution order, relaxing authoritative server-side fail-closed contract validation, or altering trust boundaries between the browser and the execution server (browser previews and client diagnostics are authoring aids; the execution server remains authoritative on save and run).
- Executing live model or tool calls from the preview panel (all context previews and token estimates are deterministic and offline).
- Replacing or redesigning the standalone Run Detail page or live execution event stream.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Visualize Hidden Dataflow, Shared Sessions, and Memory Coupling on the Canvas (Priority: P1)

A workflow designer opens a multi-step workflow containing non-adjacent upstream result references, Agent steps that share a persistent conversation session, and Memory steps reading and writing shared keys. By default, the canvas shows only control-flow edges so simple workflows stay uncluttered. The designer toggles the **Dataflow & State** overlay from the workflow editor toolbar (or via keyboard shortcut). Immediately, three distinct non-control-flow relationship layers appear on the canvas alongside a compact legend:

- Curved dotted connectors from each referenced upstream step to the consuming Agent or Tool step, with broken or unreachable references highlighted unmistakably.
- Shared session grouping badges and links connecting Agent steps that share the same session key, plus subtle indicators on Agent steps that keep a per-node persistent session across loop visits.
- Directional coupling connectors or linked key badges connecting Memory steps that write (or read and write) a given memory scope and key to Memory steps that read (or read and write) the same scope and key.

When the designer selects or focuses a node while the overlay is active, that node's incoming and outgoing data and state relationships are emphasized while unrelated overlay elements dim, keeping dense graphs readable. Turning the overlay on or off, or interacting with it, never alters the workflow's control-flow connections, auto-arrange layout semantics, or undo/redo history.

**Why this priority**: Hidden state and non-adjacent data dependencies are the primary source of mental overhead when reading or auditing multi-agent graphs. Making existing configuration visible directly on the canvas delivers immediate comprehension value on its own without changing any workflow data.

**Independent Test**: Open a workflow containing (a) an Agent referencing a non-adjacent upstream node plus a broken/unreachable reference, (b) two Agents sharing one session key and one Agent using per-node session persistence, and (c) a Memory write node and Memory read node sharing the same memory scope and key. Confirm the overlay is off initially; toggle it on via toolbar and via keyboard shortcut; verify all three relationship types and the compact legend render with distinct non-color-only visual cues; select one node and confirm unrelated overlay elements dim; run Auto-Arrange and Undo/Redo and confirm workflow topology and history are unaffected.

**Acceptance Scenarios**:

1. **Given** a designer opens any workflow in the Workflow Studio, **When** the canvas finishes loading for a new session, **Then** the Dataflow & State overlay is off by default and only standard control-flow edges are displayed.
2. **Given** a workflow contains an Agent or Tool step that explicitly references an upstream step's result, **When** the designer enables the Dataflow & State overlay, **Then** a secondary curved dotted connector with a distinct visual marker connects the referenced upstream step to the consuming step, and a compact legend explains each overlay relationship type using both color and stroke/icon cues.
3. **Given** an Agent or Tool step references a missing, deleted, or unreachable step result, **When** the overlay is enabled, **Then** the broken or unreachable dependency is visually distinguished from valid dependencies with an explicit error style and non-color warning cue.
4. **Given** two or more Agent steps are configured with shared session mode and the same session key, **When** the overlay is enabled, **Then** those steps display matching shared-session group indicators and visual links identifying the shared key, while Agent steps using per-node session persistence display a distinct subtle per-node indicator.
5. **Given** a Memory step writes (or reads and writes) to a memory scope (short-term, long-term, or shared) and key, and another Memory step reads (or reads and writes) the same scope and key, **When** the overlay is enabled, **Then** a directional coupling indicator links the writer to the reader and distinguishes matching `(memory scope, key)` pairs from identical key names in different scopes.
6. **Given** the overlay is active on a graph with multiple data and state relationships, **When** the designer selects or focuses a node, **Then** all incoming and outgoing overlay relationships connected to that node are emphasized and unrelated overlay connectors are dimmed.
7. **Given** the overlay is active, **When** the designer toggles the overlay off, runs Auto-Arrange, or uses Undo/Redo, **Then** the overlay behaves strictly as a read-only visual projection: no control-flow edges are added or modified, layout arrangement preserves workflow meaning, and toggling the overlay does not pollute the workflow edit undo stack.
8. **Given** a designer enables the Dataflow & State overlay during their working session, **When** they switch between workflows or toggle panels within the same session, **Then** their overlay toggle preference persists for that session (and can be toggled at any time from the toolbar or keyboard).

---

### User Story 2 - Diagnose Edge-Level Contract and Condition Routing Compatibility Before Running (Priority: P1)

A workflow designer declares structured output and input contracts on steps, or wires a Condition step that routes based on a named field from either the previous step's result or the workflow's initial input. Without running the workflow, Studio statically analyzes each connected edge for contract and routing compatibility:

- Between an upstream step's output contract and a downstream step's input contract, Studio detects incompatible root types, missing required fields, type mismatches on shared field names, and incompatible allowed-value (enumeration) constraints.
- Between an upstream step's output contract and a Condition step evaluating the previous step's result on a specific field, Studio verifies whether that field exists in the upstream object contract and whether declared allowed values align with the Condition step's configured branch keys—flagging unreachable branches (branch keys that can never match any allowed value) as well as unmapped allowed values when no fallback route for unknown values is configured.
- Between the workflow's Input step contract and a Condition step evaluating the workflow input on a specific field, Studio applies the same field existence and branch alignment checks.

Affected edges display one of three clear states—**Compatible**, **Warning / Partial**, or **Incompatible / Error**—using status pills on the edge (visible whenever an edge has a warning or error, and also for compatible contracted edges when the Dataflow & State overlay is enabled), detailed diagnostic explanations in the Edge Inspector panel, and clickable issue entries in the Status Bar and Workflow Overview that pan and focus directly to the offending edge or node. Workflows created without contracts remain completely valid with zero new blocking errors.

**Why this priority**: Contract mismatches and misnamed condition routing fields currently fail only at runtime, wasting model calls and operator time. Catching deterministic structural mismatches statically during design directly prevents broken runs while preserving full backward compatibility for uncontracted workflows.

**Independent Test**: Construct a workflow with four edges: (1) compatible upstream output contract to downstream input contract, (2) partially contracted edge (one side uncontracted or open additional fields), (3) incompatible edge (missing required field or mismatched field type), and (4) a Condition step referencing a missing field or unmapped allowed value without a fallback route. Verify the three distinct edge states appear with accessible pills, Edge Inspector explains each mismatch in plain language, clicking an issue in the Status Bar or Workflow Overview focuses the offending edge, and opening a legacy workflow with no contracts reports zero new contract errors or warnings.

**Acceptance Scenarios**:

1. **Given** an edge connects an upstream step with a declared output contract to a downstream step with a compatible declared input contract, **When** workflow validation runs, **Then** the edge is classified as **Compatible**, shows no warning or error issues, and displays a compatible status indicator when the Dataflow & State overlay is enabled (and in the Edge Inspector).
2. **Given** an edge connects an upstream output contract to a downstream input contract where only one side declares a contract, or where additional unspecified fields remain open so compatibility cannot be strictly guaranteed, **When** workflow validation runs, **Then** the edge is classified as **Warning / Partial** with a non-blocking explanation in the Edge Inspector, Status Bar, and Workflow Overview.
3. **Given** an edge connects an upstream output contract to a downstream input contract with an incompatible root type, a missing required field, a type mismatch on a shared field, or disjoint allowed-value sets, **When** workflow validation runs, **Then** the edge is classified as **Incompatible / Error**, displays an error status pill directly on the edge (even when the Dataflow & State overlay is off), lists the specific field-level incompatibility in the Edge Inspector, and surfaces a clickable error issue in the Status Bar and Workflow Overview.
4. **Given** a Condition step evaluates a named field from the previous step's result (or from the workflow Input step) and the corresponding upstream contract declares an object structure, **When** the referenced field is absent from a closed object contract, **Then** validation classifies the routing edge as **Incompatible / Error** naming the missing field.
5. **Given** a Condition step routes on a field whose upstream contract restricts values to a declared set of allowed values, **When** a configured branch key is not among those allowed values (unreachable branch) or an allowed value has no matching branch and no fallback route for unknown values is set, **Then** validation flags the exact branch or unmapped value as a diagnostic issue (Warning / Partial for non-fatal gaps or unmapped branches when a fallback route exists; Incompatible / Error when a declared allowed value has no matching branch and no fallback route, or when zero branches can match).
6. **Given** a contract or routing diagnostic issue appears in the Status Bar or Workflow Overview, **When** the designer clicks or activates that issue via keyboard, **Then** the canvas pans/zooms to focus the offending edge or node and opens its inspector details.
7. **Given** a previously saved legacy workflow has no input or output contracts declared on any node, **When** the workflow is opened, validated, saved, and run, **Then** zero new contract errors or warnings are introduced and the workflow remains fully valid and runnable.
8. **Given** a workflow has an **Incompatible / Error** edge contract mismatch, **When** the designer saves their in-progress work, **Then** the draft can still be saved so multi-node contract edits are not lost, while attempting to start a Run is blocked authoritatively by validation until the incompatibility is resolved.

---

### User Story 3 - Preview an Agent Step's Effective Context, Resolved Tools, and Token Budget (Priority: P2)

A workflow designer configures an Agent step that inherits a base agent from the registry while overriding step instructions, restricting active tools, selecting upstream results, connecting to memory nodes, enabling session persistence, and enforcing an output contract. Inside the Agent node properties panel, the designer opens the **Effective Context Preview** section/drawer to verify what the agent will actually receive before running—at zero model cost.

The preview displays priority-ordered context sections matching the runtime's context-assembly order:
1. Base System Prompt (from the linked registry agent)
2. Step Instructions (step-level task instructions)
3. Incoming Input Summary (configured input mode plus expected upstream payload shape derived from upstream contract, or a clear placeholder when uncontracted)
4. Selected Upstream Results (explicitly referenced upstream steps shown by their canvas node names)
5. Shared / Long-Term Memory Inputs (connected memory steps and their memory scope and key)
6. Active Tool Subset (resolved list of active tools and MCP servers after step-level filtering, clearly distinguishing inherited, restricted, and disabled tools)
7. Session Continuation Behavior (stateless vs. per-node vs. shared with session key, plus delta vs. full resume prompt mode)
8. Output Contract Requirements (output contract summary, payload size limit, and evidence capture setting)

Alongside the preview, a deterministic token breakdown shows estimated tokens per section and total estimated usage against the model's context window (explicitly labeled as a conservative estimate, never fabricating provider costs). When the Agent step uses per-node or shared session mode, a quick view toggle lets the designer switch between **First Visit** and **Loop Continuation (Resume)** to see how the assembled prompt changes on resumed turns. The designer can copy the assembled preview for debugging, and no credentials, API keys, vault secrets, or cross-organization data ever appear anywhere in the preview.

**Why this priority**: Designers frequently misjudge how base agent instructions, step overrides, tool filters, and loop-resume modes combine at runtime. An offline, deterministic preview prevents prompt bloat, missing instructions, and unintended tool exposure without spending tokens or triggering side effects.

**Independent Test**: Configure an Agent node linked to a base agent with a system prompt and 3 tools; add step instructions, restrict active tools to 1 of the 3, reference an upstream node by name, connect a Memory read node, enable shared session mode with delta resume, and set an output contract with a payload bound and evidence capture. Open Effective Context Preview; verify all 8 sections appear in runtime priority order with canvas node names and inherited/restricted/disabled tool states; verify per-section estimated tokens and context-window comparison are clearly labeled as estimates with no fabricated cost; toggle between First Visit and Loop Continuation (Resume) and verify the prompt composition updates; copy the preview and verify zero secrets or cross-organization values are present.

**Acceptance Scenarios**:

1. **Given** an Agent node is selected in the properties panel, **When** the designer opens the Effective Context Preview section/drawer, **Then** the preview renders deterministically without making any live model or tool calls and displays sections in the exact priority order used by runtime context assembly.
2. **Given** the Agent node has step-level overrides combined with a linked registry agent, **When** viewing the Effective Context Preview, **Then** the designer sees Base System Prompt, Step Instructions, Incoming Input Summary (showing input mode and upstream contract shape or placeholder), Selected Upstream Results (labeled with current canvas node names), connected Memory inputs (scope and key), resolved Active Tool & MCP Server subset, Session Continuation settings, and Output Contract constraints (schema, payload size limit, evidence capture).
3. **Given** the base registry agent has assigned tools and the Agent node applies step-level tool filtering (inherited, restricted subset, or explicitly empty/disabled), **When** viewing the Active Tool Subset in the preview, **Then** each tool and MCP server is clearly labeled as inherited, active (within restricted subset), restricted out by step override, or disabled.
4. **Given** the Agent node's model has a known context window (or falls back to the runtime's default window), **When** viewing the Effective Context Preview, **Then** each section displays a conservative estimated token count alongside the cumulative estimate vs. context window capacity, clearly labeled as an estimate with no fabricated monetary cost.
5. **Given** the Agent node uses per-node or shared session mode, **When** the designer switches the preview between **First Visit** and **Loop Continuation (Resume)**, **Then** the preview accurately reflects the difference between initial full context assembly and resumed turn assembly (distinguishing delta vs. full resume prompt behavior).
6. **Given** the Agent node uses stateless session mode, **When** viewing the Effective Context Preview, **Then** the preview reflects stateless execution and does not mislead the user with an inapplicable resumed-session state.
7. **Given** the designer edits step instructions, upstream result selections, active tools, or session mode on the Agent node, **When** the preview is open, **Then** the preview and per-section token estimates update promptly to reflect the unsaved draft changes.
8. **Given** the designer clicks Copy Preview, **When** the assembled preview text is copied, **Then** it includes the structured human-readable context preview and strictly excludes all credentials, API keys, vault secrets, and any data belonging to another organization.

---

### User Story 4 - Inspect Dataflow Overlay in Live Mode and Use All Controls Accessibly at Scale (Priority: P3)

An operator reviewing a live or historical workflow run in Read-Only Live Mode toggles the **Dataflow & State** overlay to see how upstream results, shared sessions, and memory keys connect across the executing graph—without interrupting live status indicators or allowing unintended edits. Across both Design Mode and Live Mode, whether using Light or Dark Studio themes, keyboard-only users and screen-reader users can toggle the overlay, navigate edge diagnostic pills and issues, and inspect the Effective Context Preview. On large workflows with 30 or more nodes, multiple loops, and numerous memory keys, the canvas remains responsive—and when the overlay is disabled, no unnecessary overlay computation or visual clutter slows down authoring.

**Why this priority**: Operators rely on Live Mode to diagnose real runs and teams work across accessibility tools, both visual themes, and large production graphs; ensuring read-only safety, theme parity, accessibility, and scale ensures the feature holds up in real operations.

**Independent Test**: Open a 30+ node workflow with loops and multiple memory keys in both Light and Dark themes; toggle the overlay off and confirm smooth pan/drag/edit responsiveness; toggle the overlay on in Design Mode and in Read-Only Live Mode and verify read-only projection without altering live run visuals; navigate overlay toggle, edge diagnostics, and context preview solely via keyboard and verify accessible labels.

**Acceptance Scenarios**:

1. **Given** an operator is viewing a workflow run in Read-Only Live Mode, **When** they enable the Dataflow & State overlay, **Then** the same upstream dependency, shared session, and memory coupling indicators render as read-only projections alongside live node and path status without allowing graph edits or obscuring live execution status.
2. **Given** a designer switches between Light and Dark Studio themes, **When** viewing the overlay connectors, legend, edge contract pills, Edge Inspector diagnostics, and Effective Context Preview, **Then** all visual indicators maintain readable contrast and preserve non-color-only distinctions (icons, line styles, text badges).
3. **Given** a user operates Studio via keyboard and assistive technology, **When** they toggle the Dataflow & State overlay, jump from Status Bar/Workflow Overview diagnostics to an edge, or inspect and switch tabs inside the Effective Context Preview, **Then** every interactive control is keyboard-reachable, has a descriptive accessible label, and announces state changes clearly.
4. **Given** a workflow contains 30 or more nodes with multiple loops, shared sessions, and memory keys, **When** the Dataflow & State overlay is off, **Then** canvas interactions (panning, dragging nodes, selecting nodes, editing fields) remain smooth without degraded responsiveness from inactive overlay calculations.

---

### Edge Cases

- **Deleted or renamed referenced node**: If an Agent or Tool step references an upstream node whose canvas name changes, the overlay and Effective Context Preview automatically display the updated canvas name. If that referenced node is deleted from the canvas, the consuming step highlights a broken reference indicator (in the overlay, node badge, and preview) rather than failing silently or crashing the canvas.
- **Unreachable upstream reference**: If an Agent or Tool step references a node that exists on the canvas but has no directed control-flow path leading to the consumer (or references itself, or lies in an unreachable disconnected island), the overlay renders the connector in a distinct broken/unreachable error state.
- **Same memory key in different memory scopes**: A Memory step writing key `"summary"` in short-term memory and another reading `"summary"` in long-term memory MUST NOT be coupled together; coupling requires both the memory scope and the key name to match.
- **Read/Write memory steps**: A Memory step configured for both reading and writing participates as a writer to other reading or read/write steps and as a reader from other writing or read/write steps on the same `(memory scope, key)` pair, without creating a confusing self-loop connector when it is the sole step using that key (a single read/write step shows an isolated key badge without a dangling error).
- **Orphan memory readers or writers**: A Memory read step with no matching writer in the workflow (for short-term or shared scopes) or a write step with no reader still shows its scope and key badge in the overlay without errors; long-term memory reads without an in-graph writer remain valid because long-term memory can be populated by prior runs.
- **Singleton shared session key**: An Agent step configured for a shared conversation session whose session key is not used by any other Agent step on the canvas displays its shared-session badge clearly (indicating it is currently the sole participant for that key) rather than breaking group rendering.
- **Condition step with multiple incoming edges**: When a Condition step has multiple incoming edges and evaluates a named field from the previous step's result, static contract compatibility evaluates each incoming edge independently against that incoming source's output contract, reporting per-edge status accurately.
- **Condition step evaluating workflow input**: When a Condition step evaluates a named field from the workflow's initial input rather than the immediate upstream step, the diagnostic checks against the workflow Input step's declared input contract and clearly identifies the Input step contract as the source of any mismatch.
- **Condition step with a fallback route for unknown values**: If an upstream contract declares allowed values `["a", "b", "c"]` and the Condition step defines branches for `"a"` and `"b"` plus an explicit fallback route for unknown values, `"c"` is handled by the fallback (at most a non-blocking warning note rather than an incompatible error). If no fallback route is configured, unmapped allowed value `"c"` is flagged as incompatible because execution would fail closed on `"c"`. Conversely, a configured branch `"d"` not in `["a", "b", "c"]` is flagged as an unreachable branch.
- **Unsupported or malformed contract definitions**: Existing fail-closed contract validation continues to reject malformed schemas or unsupported schema keywords authoritatively; static edge compatibility diagnostics do not silently coerce or weaken unsupported keywords—when either side contains an invalid/unsupported schema, existing contract validation errors take precedence and edge compatibility avoids misleading "Compatible" claims.
- **Open vs. closed object contracts**: When an upstream object contract leaves additional properties open (or omits a property list) while a downstream contract requires a specific field not explicitly listed, the edge is classified as **Warning / Partial** rather than falsely claiming **Compatible** or falsely claiming a guaranteed **Incompatible / Error**—unless a declared property explicitly contradicts the downstream type or allowed values.
- **Unlinked or inaccessible base agent in Context Preview**: When an Agent node has no base agent selected yet, or references a base agent that is missing, disabled, or unavailable in the current organization, the Effective Context Preview shows an actionable notice explaining what is missing while still previewing step-local settings (such as step instructions, upstream references, session mode, and output contract) without exposing any data from another organization.
- **Context budget overflow in Preview**: When estimated tokens across sections exceed the model's context window (accounting for reserved output capacity), the preview clearly highlights the budget overrun and indicates which lower-priority context sections are at risk of truncation or trimming during runtime assembly.
- **Empty / minimal workflow**: Opening an empty canvas or single-node workflow with the overlay toggled on displays the compact legend cleanly with zero phantom connectors and zero console/UI errors.

---

## Requirements *(mandatory)*

### Functional Requirements

#### Canvas Dataflow & Shared-State Overlay

- **FR-001**: The workflow editor toolbar MUST provide a toggleable **Dataflow & State** overlay control that is **off** by default when a new session starts, persists its toggled state within the user's current session, and is also toggleable via a documented keyboard shortcut.
- **FR-002**: The **Dataflow & State** overlay MUST be available in both **Design Mode** and **Read-Only Live Mode** without enabling edits or disrupting live execution status indicators in Live Mode.
- **FR-003**: When enabled, the overlay MUST render a compact legend and visually surface three distinct non-control-flow relationship categories using combined color and non-color cues (stroke patterns, badges, icons, and labels; never color alone):
  1. **Explicit Upstream Result Dependencies**: secondary curved dotted connectors from each referenced upstream step to the consuming Agent or Tool step.
  2. **Shared Session Groups**: visual group badges and links connecting Agent steps that share the same shared session key, plus subtle indicators for Agent steps using per-node persistent sessions.
  3. **Memory Key Coupling**: directional connectors or linked key indicators from Memory steps configured as write or read/write to Memory steps configured as read or read/write that share the exact same `(memory scope, key)` pair.
- **FR-004**: When an Agent or Tool step references an upstream step that is deleted, missing, self-referential, or unreachable via control flow, the overlay MUST highlight that dependency distinctly as a broken or unreachable reference with an explicit error/warning visual cue.
- **FR-005**: When the overlay is enabled and the user selects or focuses a node, the canvas MUST emphasize that node's incoming and outgoing dataflow, session, and memory relationships and visually dim unrelated overlay connectors and indicators.
- **FR-006**: Overlay connectors and badges MUST operate strictly as read-only visual projections derived from existing node configuration; enabling, interacting with, or disabling the overlay MUST NOT modify workflow edges, alter execution topology, interfere with control-flow edge routing or Auto-Arrange, or create entries in the workflow Undo/Redo history.

#### Static Edge-Level Contract & Routing Compatibility Diagnostics

- **FR-007**: Workflow validation MUST statically analyze connected edges for contract compatibility across the existing supported contract schema subset without weakening existing fail-closed runtime or schema validation rules:
  1. **Upstream Output Contract → Downstream Input Contract**: detect incompatible root types, missing required fields, field type mismatches on shared property names, and incompatible allowed-value (enumeration) constraints.
  2. **Upstream Output Contract → Downstream Condition Step (evaluating previous step result on a named field)**: verify whether the configured routing field exists in a declared upstream object contract and whether declared allowed values align with the Condition step's configured branch keys (identifying unreachable branches and unmapped allowed values when no fallback route for unknown values is set).
  3. **Workflow Input Contract → Downstream Condition Step (evaluating workflow input on a named field)**: apply the same field-existence and branch-alignment checks against the Input node's declared input contract.
- **FR-008**: Every contract-evaluated edge MUST be categorized into one of three distinct diagnostic states when contracts are present or relevant:
  1. **Compatible**: both sides declare contracts (or Condition routing aligns with a declared contract) with no detected static incompatibilities.
  2. **Warning / Partial**: partial contract coverage (only one side contracted), open/extensible object contracts where compatibility or routing field presence cannot be strictly proven, or non-fatal routing warnings (such as an unreachable branch when other branches remain valid, or an unmapped allowed value covered by a configured fallback route).
  3. **Incompatible / Error**: guaranteed schema mismatch (incompatible root type, missing required field, conflicting field type, disjoint allowed-value sets), a Condition routing field guaranteed absent from a closed upstream contract, or Condition routing where declared allowed values have no matching branch and no fallback route (or zero reachable branches).
- **FR-009**: The canvas MUST display compact, accessible contract status pills directly on affected edges whenever an edge is in **Warning / Partial** or **Incompatible / Error** state, and also for **Compatible** edges when the Dataflow & State overlay is enabled.
- **FR-010**: The **Edge Inspector** panel MUST display the edge's contract compatibility state along with a human-readable list of detected compatibility checks, field-level mismatches, and routing alignment details.
- **FR-011**: Edge contract and routing warnings and errors MUST appear as clickable, keyboard-activatable issues in both the **Status Bar** and the **Workflow Overview**, and activating an issue MUST focus the offending edge or node on the canvas and surface its diagnostic details.
- **FR-012**: Legacy workflows with no declared node contracts MUST remain valid with zero new blocking errors and zero spurious contract warnings.
- **FR-013**: Edge contract **Incompatible / Error** issues MUST remain saveable as draft edits during authoring so designers can update paired node contracts incrementally, while authoritative server-side workflow validation MUST enforce the same static compatibility checks consistently and block starting a run when an incompatible error exists.

#### Effective Agent Context & Prompt Preview

- **FR-014**: The Agent node properties panel MUST include a dedicated **Effective Context Preview** section or drawer that deterministically computes and displays the step's assembled runtime context offline without executing any live model or tool calls.
- **FR-015**: The Effective Context Preview MUST display assembled context sections in the same priority order as runtime context assembly, covering:
  1. **Base System Prompt** (inherited from the linked registry agent).
  2. **Step Instructions** (step-level task instructions).
  3. **Incoming Input Summary** (configured input mode plus expected upstream data shape derived from upstream output contract, or an explicit placeholder when uncontracted).
  4. **Selected Upstream Results** (all explicitly referenced upstream steps displayed using their current canvas node names, flagging any broken/unreachable references).
  5. **Shared / Long-Term Memory Inputs** (connected memory nodes with their memory scope and key).
  6. **Active Tool Subset** (resolved active tools and MCP servers after step-level filtering, explicitly distinguishing inherited, restricted-in, restricted-out, and disabled states).
  7. **Session Continuation Behavior** (stateless vs. per-node vs. shared with session key, and delta vs. full resume prompt mode).
  8. **Output Contract Requirements** (declared output schema summary, payload size limit, and evidence capture flag).
- **FR-016**: The Effective Context Preview MUST display a deterministic estimated token breakdown per section and cumulative total compared against the model's context window, using the same conservative estimation method as runtime context assembly; every token figure MUST be explicitly labeled as an estimate, and the preview MUST NEVER fabricate or display estimated provider monetary costs.
- **FR-017**: When an Agent step uses per-node or shared session mode, the Effective Context Preview MUST provide a toggle between **First Visit** and **Loop Continuation (Resume)** views showing how assembled sections and token estimates differ on initial vs. resumed execution (including delta vs. full resume prompt behavior).
- **FR-018**: The Effective Context Preview MUST provide a one-action **Copy** control that copies the assembled human-readable preview for debugging.
- **FR-019**: Preview assembly MUST operate strictly on tenant-authorized workflow, agent, and tool metadata and MUST strictly guarantee that no credentials, API keys, vault secrets, or cross-organization records ever appear in the rendered preview or copied text.

#### Accessibility, Theme Parity, and Compatibility

- **FR-020**: All new UI controls and visual indicators—including the Dataflow & State overlay toggle, legend, edge contract status pills, Edge Inspector diagnostics, Status Bar/Workflow Overview issue navigation, and Effective Context Preview—MUST support both Light and Dark Studio themes with non-color-only visual differentiation and full keyboard accessibility with descriptive screen-reader labels.
- **FR-021**: Existing saved workflows—including workflows without contracts, without explicit upstream result references, without shared sessions, or without memory nodes—MUST load, validate, save, and run with full backward compatibility.

### Key Entities *(include if feature involves data)*

- **Dataflow & State Projection**: A read-only, derived visual view of a workflow graph representing three non-control-flow relationship sets: explicit upstream result dependencies (valid or broken/unreachable), shared and per-node session groups, and directional memory key couplings matched by `(memory scope, key)`.
- **Edge Contract Diagnostic**: A static validation result attached to a specific workflow edge (or Condition routing relationship) containing its compatibility status (`Compatible`, `Warning / Partial`, or `Incompatible / Error`), structured diagnostic reasons (root type mismatch, missing required field, property type mismatch, allowed-value conflict, missing routing field, unreachable branch, or unmapped allowed value), and referenced source/target identifiers.
- **Effective Agent Context Preview**: A deterministic, tenant-scoped snapshot of what an Agent step will assemble at runtime, consisting of priority-ordered context sections, resolved tool and MCP server visibility states (inherited, restricted, disabled), session visit mode (`First Visit` vs. `Loop Continuation`), output contract summary, and conservative per-section token estimates against the model's context window.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Designers can identify all non-adjacent upstream result dependencies, shared session groups, and coupled memory keys on a 10+ node workflow in under 15 seconds after toggling the Dataflow & State overlay, without opening individual node property forms.
- **SC-002**: 100% of statically detectable contract incompatibilities in the supported schema subset (incompatible root types, missing required fields, conflicting shared property types, disjoint allowed-value sets, missing Condition routing fields on closed object contracts, and unmapped Condition allowed values without a fallback route) are detected and surfaced before a run starts, with clickable navigation focusing the exact offending edge or node in a single interaction.
- **SC-003**: 100% of existing legacy workflows without declared node contracts remain valid with zero newly introduced blocking errors or spurious warnings upon open, save, and run.
- **SC-004**: Designers can inspect an Agent step's complete effective context—including priority-ordered instructions, resolved tool subset, session continuation behavior (First Visit vs. Loop Continuation), output constraints, and per-section estimated token breakdown—in under 1 second of UI interaction with zero live model or tool calls executed.
- **SC-005**: 0% of credentials, API keys, vault secrets, or cross-organization records appear in any Effective Context Preview view or copied output across all security verification scenarios.
- **SC-006**: On workflows with 30 or more nodes, multiple loops, and multiple memory keys, canvas interactions (panning, dragging, and selecting nodes) remain smooth and visually responsive (completing within 100 milliseconds per interaction without perceptible lag) both when the overlay is disabled and when enabled with single-node focus dimming.
- **SC-007**: 100% of new interactive controls and diagnostic indicators pass keyboard-only navigation, accessible label checks, and visual distinction checks (color plus stroke/icon/text semantics) in both Light and Dark Studio themes.

---

## Assumptions

- **Draft-saveable vs. run-blocking contract errors**: Consistent with Multi-Agent Studio's existing validation separation (where malformed declarations block save while graph-completeness/consistency errors allow saving drafts and block Run creation), **Incompatible / Error** edge contract diagnostics allow saving an in-progress draft workflow so designers can update connected nodes incrementally, while blocking Run start authoritatively on the server until resolved. **Warning / Partial** diagnostics are non-blocking on both save and run.
- **Session persistence of overlay toggle**: The Dataflow & State overlay starts **off** on a fresh browser session and remembers its on/off state across interactions within that session (such as switching panels or workflows) without modifying the saved workflow definition.
- **Authoritative server alignment**: Client-side edge contract diagnostics and the Effective Context Preview provide instant authoring feedback using the same static compatibility rules and conservative token-estimation logic as the server, while the execution server remains the sole authoritative gate on save, compile, and run.
- **Supported contract schema subset**: Static edge compatibility checks apply to the schema constructs already supported by Multi-Agent Studio's fail-closed node contract validator; schemas containing unsupported keywords continue to be rejected by existing contract validation rather than evaluated optimistically.
- **Fallback context window for estimation**: When a linked agent's configured model does not advertise an explicit context window size, the Effective Context Preview reuses the same default context window budget as the runtime context assembler and explicitly labels it as a default estimate.
- **Memory coupling semantics**: Memory coupling is matched strictly on the pair `(memory scope, key)` so identical key names in different scopes (short-term, long-term, and shared) are never falsely linked; long-term memory reads without an in-graph writer are treated as valid cross-run reads rather than errors.
- **Scope separation from explicit data mapping**: This specification surfaces and diagnoses existing Studio step configurations (explicit upstream result references, shared and per-node session settings, memory keys, node contracts, Condition routing fields and branches, and Agent step overrides) and does not introduce variable templating syntax or named data ports (reserved for feature specification `016-explicit-data-mapping`).
