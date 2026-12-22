# Feature Specification: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map

**Feature Branch**: `029-inline-authoring-org-map`

**Created**: 2026-12-22

**Status**: Draft

**Input**: User description: "Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map: (1) Replace destructive full-page navigation from Agent steps on the workflow canvas with a slide-over Inline Agent Drawer (with Shared Impact Banner, one-click Clone as new agent for this step, inline agent creation from unlinked steps, the Node Palette, and the Workflow Creation dialog, and full permission/credential safeguards); (2) Add a Natural-Language Workflow Architect ('Describe a Workflow') inside workflow creation and the empty-canvas starter screen that inspects the organization's authorized agent and tool catalog, synthesizes a validated archetype-aware draft (using an authorized organization model when configured or graceful deterministic pattern scaffolding otherwise), presents a Review & Confirm Scaffold preview with per-role existing-agent binding or inline creation, and extends role-binding starters to all four workflow archetypes; (3) Upgrade the Goals & Organization page with an interactive Visual Topology View alongside a toggleable List/Form View offering two lenses—Org Chart & Goal Hierarchy (with in-place side inspector and reporting-cycle prevention) and System Capability Map (cross-workflow links across Agents, Workflows, Tools & MCP Server groups, and Memory namespaces with search/filters and visual governance health signals)."

---

## Overview & Scope Boundaries

### Problem Statement

Creating and managing a multi-agent system in Multi-Agent Studio currently requires frequent context switching, manual boilerplate, and mental reconstruction of system relationships:

1. **Disruptive context switching when authoring agents**: Selecting an Agent step on the workflow canvas and choosing to edit its shared base agent triggers a confirmation warning and navigates completely away from the canvas to the full Agent Registry page. Designers lose visual graph context just to refine a system prompt, change a model, or adjust tool and MCP server assignments. Meanwhile, creating a workflow in an empty organization tells users to leave the editor and create agents first, and advanced archetype scaffolds drop unlinked agent placeholders that immediately fail readiness checks.
2. **High boilerplate for turning an idea into a valid multi-agent graph**: Designers who already know the team structure they want in plain language must still manually place steps, choose an orchestration archetype, wire conditional and approval branches, configure recursion limits, and align step input/output contracts.
3. **Flat, disconnected organization and capability views**: The Goals & Organization area manages executive/manager/member reporting lines, nested goal trees, and strategy proposals through flat forms and lists rather than a visual hierarchy. Operators also lack a unified visual view showing how agents, workflows, tools, MCP servers, and memory namespaces connect across the organization—or where governance risks exist.

### In Scope

1. **Inline Slide-Over Agent Studio Drawer & Inline Creation**:
   - A slide-over **Inline Agent Drawer** inside the Workflow Studio so designers can inspect and edit a linked agent's core authoring properties (name, description, enabled state, system prompt, provider and model configuration, execution mode and tool-step limit, and assigned tools and MCP servers) without leaving the canvas or losing unsaved workflow edits, while retaining a secondary link to open the full Agent detail page for execution history, heartbeats, and standalone testing.
   - A prominent **Shared Impact Banner** at the top of the drawer reporting how many saved workflows and workflow steps currently use the agent (with a collapsible list of affected workflows), paired with a one-click **Clone as new agent for this step** action that creates a specialized copy and binds only the current step to it.
   - **Inline Agent Creation** directly from an unlinked Agent step's inspector, from the Node Palette, and from role selectors inside the Workflow Creation dialog.
   - Full enforcement of organization role permissions (read-only inspection for viewer roles), server-side validation, and credential-redaction/rejection rules, with immediate synchronization to the canvas and live validation status.
2. **Natural-Language Workflow Architect ("Describe → Scaffold") & Multi-Archetype Role Starters**:
   - A **Describe a Workflow** authoring mode in both the Workflow Creation dialog and the empty-canvas starter screen where designers enter a plain-language goal or team description and optionally select an orchestration archetype or let the architect recommend one.
   - Authoritative server-side draft synthesis that inspects only the current organization's authorized catalog of enabled agents, tools, and MCP servers (metadata only, never secrets), generates an auto-arranged archetype-aware workflow draft (steps, connections, step instructions, suggested contracts, routing branches, recursion guards, and approval gates as appropriate) plus a role-to-agent mapping plan prioritizing existing matching agents before proposing new ones, and validates the draft before returning it.
   - Reliable operation with or without a configured language model provider: uses an authorized organization model (disclosing model usage before generation) when available, and falls back gracefully to deterministic pattern-aware scaffolding when no generator model is configured.
   - An interactive **Review & Confirm Scaffold** step showing the proposed topology, recommended archetype, validation readiness, and per-role binding controls (bind to an existing agent or confirm creating a proposed new agent) before any registry agent or workflow is saved, ensuring confirmed workflows open ready to run without unlinked agent placeholders.
   - Role-binding starter support across all four workflow archetypes (Linear Pipeline, Hierarchical Supervisor, Evaluator-Optimizer, and Autonomous Swarm), including inline agent creation during setup.
3. **Interactive Visual Organization & System Capability Map**:
   - An interactive **Visual Topology View** on the Goals & Organization page alongside a toggleable **List / Form View** that preserves all existing management workflows and keyboard accessibility.
   - **Org Chart & Goal Hierarchy Lens**: Visualizes reporting lines (CEO → Manager → Member) as a tree with owned goals, nested parent-to-child goal hierarchies, strategy proposal badges, and delegated task progress counts. Selecting an agent or goal opens a focused side inspector to manage reporting lines (with reporting-cycle prevention), edit or create goals, delegate tasks, or review strategy proposals in place.
   - **System Capability Map Lens**: Visualizes cross-workflow connections across the organization linking Agents, Workflows, Tools and grouped MCP Servers, and Memory namespaces (organization, agent, workflow, and project scopes), complete with search/filter controls and direct click-through navigation to open a workflow in Studio, inspect an agent, or open the scoped Memory Explorer.
   - Visual **Governance & Health Signals** highlighting disabled agents referenced by workflows, unassigned goals, orphan agents without a reporting line, and shared MCP server dependencies.

### Out of Scope

- Storing, viewing, or injecting raw provider API keys, vault secrets, or live credentials in the Inline Agent Drawer, Workflow Architect prompts, or Visual Organization & Capability Map.
- Allowing the Natural-Language Workflow Architect to auto-execute workflows, auto-approve human approval gates, or silently create or overwrite registry agents and workflows without explicit user confirmation.
- Replacing the full Agent detail page (which remains the dedicated view for full execution history, heartbeat schedules, and standalone agent testing).
- Multi-user real-time collaborative canvas editing or cross-organization topology federation.
- Altering existing organization role matrices, organization isolation policies, or workflow execution semantics.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Edit, Clone, and Create Agents Inline on the Workflow Canvas (Priority: P1)

A workflow designer is refining a multi-agent workflow on the canvas and realizes one agent's system prompt needs clearer output instructions and an extra MCP server tool. Instead of leaving the canvas, they open the **Inline Agent Drawer** directly from the Agent step inspector. At the top of the drawer, a **Shared Impact Banner** warns them that this agent is shared across three workflows and five steps. If they want the update everywhere, they save it in place and immediately see the canvas and validation indicators refresh while their unsaved workflow edits remain intact. If they only want the change for this step, they click **Clone as new agent for this step**, customize the cloned agent inline, and the step switches to the new copy without affecting other workflows. Similarly, when placing a new Agent step or starting in an empty organization, they can create a new agent inline without ever leaving the editor.

**Why this priority**: Eliminating the constant round-trip between the canvas and the Agent Registry removes the single highest-frequency friction point in daily agentic workflow authoring and immediately unlocks zero-dead-end onboarding for new organizations.

**Independent Test**: Open a workflow with an Agent step shared across at least two saved workflows. Make an unsaved position or instruction edit on the canvas, open the Inline Agent Drawer, verify the Shared Impact Banner lists both workflows, and verify that saving updates the canvas immediately without discarding the unsaved workflow edit. Repeat using **Clone as new agent for this step** and verify only the current step switches to the new agent while other workflows remain linked to the original agent. Create a new agent inline from an unlinked Agent step and from the Node Palette and verify it appears immediately and clears missing-agent validation errors.

**Acceptance Scenarios**:

1. **Given** a designer selects an Agent step linked to a shared agent on the workflow canvas, **When** they choose to edit the agent inline, **Then** a slide-over drawer opens over the editor without navigating away from the canvas, preserving any unsaved workflow changes and displaying a secondary link to the full agent page.
2. **Given** the Inline Agent Drawer is open for an agent referenced in multiple saved workflows, **When** the drawer renders, **Then** a Shared Impact Banner states the exact count of affected workflows and steps and lets the designer expand the list of affected workflow names.
3. **Given** a designer edits the agent's name, system prompt, provider and model settings, execution mode, tool-step limit, or assigned tools and MCP servers in the Inline Agent Drawer and saves, **When** the save succeeds, **Then** the canvas step card, Node Palette, and live validation status immediately reflect the saved changes without reloading the page.
4. **Given** a designer wants to specialize a shared agent for only the selected workflow step, **When** they click **Clone as new agent for this step**, **Then** the system creates a new copy of the agent in the organization registry, links only the current step to that new copy, opens the new copy for inline editing, and leaves all other workflows and steps pointing to the original agent unchanged.
5. **Given** an unlinked Agent step on the canvas or an empty Agent Registry in the Node Palette, **When** the designer selects **Create Agent Inline**, fills out the core agent details, and submits, **Then** the new agent is saved to the organization registry, automatically linked to the step (when initiated from an unlinked step), and immediately selectable across the editor.
6. **Given** a designer pastes a credential-like secret into an inline agent field or lacks write permission (viewer role), **When** they attempt to edit or save, **Then** secret-bearing inputs are rejected with a clear validation message and viewer-role users see a read-only drawer with save, clone, and create actions disabled or hidden.

---

### User Story 2 - Describe a Workflow in Plain Language and Confirm the Scaffold (Priority: P1)

A designer wants to spin up a new multi-agent review pipeline quickly. From the Workflow Creation dialog or the empty-canvas starter screen, they switch to **Describe a Workflow**, enter a plain-language description of the team's roles and handoffs (optionally selecting an archetype or leaving it on auto-recommend), and generate a scaffold proposal. The system synthesizes a validated workflow draft tailored to the organization's existing agents and tools—using an authorized organization language model when available (after disclosing model usage) or falling back cleanly to deterministic pattern-aware scaffolding when no model is configured. The designer inspects the **Review & Confirm Scaffold** preview showing the proposed archetype, steps, connections, validation readiness, and each role's mapped agent. They can swap any role to a different existing agent or approve creating proposed new agents inline. Only after clicking **Create Workflow** are any new agents and the workflow saved and opened cleanly on the canvas.

**Why this priority**: Turning natural-language intent into a validated, wired multi-agent graph dramatically lowers the barrier to creating complex agentic systems while keeping humans firmly in control before anything is persisted or run.

**Independent Test**: Enter a plain-language multi-agent workflow description (e.g., planner, parallel reviewers, synthesizer, and human approval gate) in an environment with a configured model and in an environment without one. Verify that both produce a valid **Review & Confirm Scaffold** preview, that no agents or workflows are created before confirmation, that swapping a role to an existing agent or approving a proposed new agent works cleanly, and that confirming opens a saved workflow on the canvas with zero unlinked-agent validation errors.

**Acceptance Scenarios**:

1. **Given** a designer opens the Workflow Creation dialog or views an empty workflow canvas, **When** they choose **Describe a Workflow**, enter a plain-language team description, and request a scaffold, **Then** the system generates a validated draft proposal including a recommended archetype, auto-arranged steps and connections, step instructions, routing branches/gates where appropriate, and a role-to-agent mapping plan.
2. **Given** the organization has enabled agents and tools matching roles described in the prompt, **When** the architect generates the scaffold proposal, **Then** it prioritizes binding those roles to matching existing agents and tools (using metadata only, never credentials) and clearly distinguishes existing-agent bindings from proposed new agents.
3. **Given** the organization has an authorized model available for generation, **When** the designer initiates generation, **Then** the interface discloses that an organization model may be used before generating; **And given** no generator model is configured, **When** the designer requests a scaffold, **Then** the system transparently uses deterministic pattern-aware scaffolding and still returns a valid, reviewable proposal.
4. **Given** the **Review & Confirm Scaffold** preview is displayed, **When** the designer has not yet clicked confirm (or clicks cancel), **Then** zero new agents and zero new workflows are saved to the organization registry.
5. **Given** the designer reviews the scaffold, reassigns one role to a different existing agent, approves creating another proposed new agent, and clicks **Create Workflow**, **Then** the approved new agents and the workflow are persisted together and the new workflow opens on the canvas with all role steps linked and valid.
6. **Given** a viewer-role user inspects workflow creation, **When** they attempt to generate or save a scaffolded workflow, **Then** creation and persistence actions are prevented in accordance with organization permissions.

---

### User Story 3 - Bind or Create Role Agents Across All Workflow Archetype Starters (Priority: P2)

A designer creates a new workflow and selects one of the advanced orchestration archetypes—Hierarchical Supervisor, Evaluator-Optimizer, or Autonomous Swarm—in addition to Linear Pipeline. Instead of landing on a canvas full of unlinked agent placeholders with immediate validation errors, the Workflow Creation dialog lets them assign an existing enabled agent (or create a new agent inline) for each archetype role (such as Supervisor and Worker, Generator and Evaluator, or Peer Agents) right during creation.

**Why this priority**: Aligning all four archetypes with the same zero-error onboarding experience ensures advanced multi-agent patterns are just as approachable as linear pipelines.

**Independent Test**: Create one workflow of each archetype (Linear Pipeline, Hierarchical Supervisor, Evaluator-Optimizer, Autonomous Swarm) through the Workflow Creation dialog. Bind each role using either an existing enabled agent or inline agent creation, submit, and confirm every resulting workflow opens on the canvas with all role steps linked and ready to edit or run.

**Acceptance Scenarios**:

1. **Given** a designer opens the Workflow Creation dialog and selects Hierarchical Supervisor, Evaluator-Optimizer, or Autonomous Swarm, **When** the archetype is chosen, **Then** the dialog presents role-binding selectors matching that archetype's starter roles alongside the option to start from a blank canvas or scaffold.
2. **Given** a role selector in the Workflow Creation dialog (including in an organization with zero existing agents), **When** the designer clicks **Create new agent** inline, **Then** they can create an agent without leaving the dialog and it is immediately selected for that role.
3. **Given** all starter roles are bound and the designer creates the workflow, **When** the canvas opens, **Then** the corresponding steps are already linked to the chosen agents and show zero unlinked-agent validation errors.

---

### User Story 4 - Visualize and Manage the Organization Hierarchy and Goal Tree (Priority: P2)

An operator managing an organization of specialized agents opens the Goals & Organization page. Instead of parsing separate dropdown cards, they see an interactive **Visual Topology View** defaulted to the **Org Chart & Goal Hierarchy** lens, showing the CEO, Manager, and Member reporting tree along with owned goals, nested parent-to-child goals, strategy proposal badges, and delegated task counts. They click an agent node to open a focused side inspector where they update the agent's role or manager—and if they attempt to assign a reporting line that would create a cycle, the system blocks it with a clear explanation. They can click any goal node to edit details, review a strategy proposal, or delegate tasks, and they can switch to the **List / Form View** at any time without losing any existing functionality.

**Why this priority**: Visualizing the agent org chart and goal decomposition makes multi-agent governance and delegation intuitive at a glance while keeping full parity with existing management controls.

**Independent Test**: Open the Goals & Organization page with at least three agents across CEO, Manager, and Member roles and nested parent/child goals. Verify the Org Chart & Goal Hierarchy lens renders the full tree accurately, update an agent's manager via the side inspector and confirm the tree updates, attempt to form a reporting-line cycle and confirm it is rejected, delegate a goal from the inspector, and toggle to the List / Form View to verify full parity.

**Acceptance Scenarios**:

1. **Given** an organization has registered agents, reporting lines, goals, and delegated tasks, **When** an operator opens the Goals & Organization page in Visual Topology View (Org Chart & Goal Hierarchy lens), **Then** they see an interactive hierarchical graph displaying agent roles, reporting lines, owned goals, parent-to-child goal relationships, strategy proposal indicators, and delegated task counts.
2. **Given** the operator selects an agent or goal in the visual graph, **When** the side inspector opens, **Then** they can edit reporting lines (role and manager), create or update goals, submit strategy proposals, and delegate goals as tasks without switching away from the visual view.
3. **Given** an operator attempts to assign a manager that creates a direct or transitive reporting loop (for example, assigning a subordinate as a manager's manager), **When** they submit the change, **Then** the system rejects the update with a clear cycle-prevention message and leaves the valid hierarchy unchanged.
4. **Given** an operator prefers tabular/form navigation or uses keyboard-only workflows, **When** they toggle to **List / Form View**, **Then** all existing reporting-line, goal creation, strategy proposal, and delegation capabilities remain fully accessible.
5. **Given** an operator has read-only viewer permissions, **When** they view the Org Chart & Goal Hierarchy lens, **Then** they can navigate and inspect all nodes and relationships while all editing, re-parenting, and delegation controls are read-only or unavailable.

---

### User Story 5 - Explore the Organization System Capability Map & Governance Health Signals (Priority: P3)

An engineering lead wants to understand blast radius and system architecture across the entire organization: which workflows depend on a specific agent, which agents share a sensitive MCP server, which memory namespaces are attached, and whether any disabled agents are still wired into active workflows. On the Goals & Organization page, they switch the Visual Topology View to the **System Capability Map** lens. They see a connected graph linking Agents, Workflows, Tools and grouped MCP Servers, and Memory namespaces. They filter by an MCP server name or agent to focus the view, spot highlighted governance health badges (such as a disabled agent still referenced by a workflow, an unassigned goal, or an orphan agent with no reporting line), and click straight through to open an affected workflow in Studio, inspect an agent, or open the scoped Memory Explorer.

**Why this priority**: Cross-workflow visibility turns Studio from a single-workflow editor into a genuine multi-agent system management console, enabling impact analysis and governance audits as organizations scale.

**Independent Test**: In an organization with multiple workflows, agents, regular tools, MCP server groups, and scoped memories, switch to the System Capability Map lens. Verify agents link accurately to their workflows, grouped MCP servers/tools, and memory namespaces; filter by an MCP server and confirm unrelated nodes dim or filter out; disable an agent referenced by a workflow and confirm the governance health signal highlights the risk; click through to Studio, Agent detail, and Memory Explorer and confirm each opens the exact target resource.

**Acceptance Scenarios**:

1. **Given** an organization has saved workflows, agents, tools/MCP servers, and memory scopes, **When** an operator selects the **System Capability Map** lens, **Then** the graph renders cross-system links connecting Agents ↔ Workflows, Agents ↔ Tools and grouped MCP Servers, and relevant Memory namespaces (organization, agent, workflow, and project scopes).
2. **Given** the System Capability Map is open, **When** the operator searches or filters by agent, workflow, MCP server, or memory scope, **Then** matching entities and their direct relationships are highlighted or isolated so large organizations remain easy to inspect.
3. **Given** governance issues exist in the organization (a disabled agent referenced by a workflow, an unassigned goal, an agent with no reporting line, or multiple agents sharing an MCP server), **When** the topology renders, **Then** clear, accessible health badges (combining icon/text labels with color) call out those signals and allow filtering or jumping to the affected items.
4. **Given** the operator selects a Workflow, Agent, or Memory namespace node in the System Capability Map, **When** they use the quick-open action in the side inspector, **Then** they navigate directly to that workflow in the Workflow Studio, that agent's detail/editor view, or the Memory Explorer pre-scoped to that exact namespace.

---

### Edge Cases

- **Unsaved canvas edits while editing an agent inline**: Opening, saving, cloning, or closing the Inline Agent Drawer must never discard unsaved node positions, connections, step instructions, or undo/redo history in the open workflow draft.
- **Unsaved edits inside the Inline Agent Drawer**: If a designer modifies fields inside the Inline Agent Drawer and tries to close it or switch to another canvas step, the drawer must warn before discarding unsaved inline agent edits.
- **Deleting or disabling an agent that is shared**: If a designer disables an agent inside the Inline Agent Drawer while it is referenced by the current workflow (or other workflows), the Shared Impact Banner warns them and live canvas validation immediately reflects the disabled-agent error.
- **Workflow Architect with vague, empty, or contradictory prompts**: Submitting an empty or overly vague prompt returns actionable guidance rather than an empty/broken canvas; prompts requesting unsupported or unsafe behavior (such as exposing secrets or auto-running external actions) are rejected or stripped safely.
- **Workflow Architect language model failure or malformed output**: If a configured language model times out, fails authorization/quota, or returns an invalid structure that cannot be repaired by authoritative validation, the system reports the failure clearly and offers deterministic pattern-aware fallback scaffolding instead of leaving the user stuck.
- **Partial failure during scaffold confirmation**: If creating one of the approved new agents or saving the new workflow fails after confirmation, the system reports the exact error cleanly without creating duplicate agents on retry or leaving half-wired broken references.
- **Concurrent edits to shared agents**: If a shared agent was modified elsewhere before saving from the Inline Agent Drawer, validation and canvas synchronization handle the update predictably without corrupting unrelated agent fields.
- **Empty or very large organizations in the Visual Topology View**: An organization with zero agents or goals shows a helpful guided empty state with direct actions to create the first agent or goal; an organization with 50+ agents, workflows, and tools remains navigable via search, lens filtering, zoom/fit controls, and the List / Form View toggle without visual overlap chaos.
- **Reporting-line cycles and self-management**: Assigning an agent as its own manager or creating any multi-hop cycle (`A → B → C → A`) is rejected authoritatively on the server with a clear error message in both Visual and List views.
- **Cross-tenant boundaries**: Inline agent editing, Workflow Architect catalog inspection, and the System Capability Map must strictly include only resources belonging to the active organization and never leak another organization's agents, tools, workflows, goals, or memory namespaces.
- **Compatibility with existing canvas overlays and modes**: The Inline Agent Drawer is available only in design mode (never allowing mutations in read-only Live Run / Time-Travel Replay mode), and opening/closing the drawer must coexist cleanly with the Dataflow & State Overlay and both dark and light Studio themes.

---

## Requirements *(mandatory)*

### Functional Requirements

#### Inline Agent Authoring Drawer & Inline Creation

- **FR-001**: In Workflow Studio design mode, selecting an Agent step MUST allow opening an **Inline Agent Drawer** directly over the editor without navigating away from the canvas or discarding unsaved workflow edits or undo/redo history.
- **FR-002**: The Inline Agent Drawer MUST allow authorized users to view and edit the agent's name, description, enabled status, system prompt, provider and model configuration, execution mode (single-turn or autonomous ReAct) and maximum tool steps, and assigned tools and MCP servers, while providing a secondary navigation link to the full Agent detail page.
- **FR-003**: The Inline Agent Drawer MUST display a **Shared Impact Banner** reporting the exact count of saved workflows and steps in the organization that reference the agent, along with an expandable list of those affected workflows.
- **FR-004**: The Inline Agent Drawer MUST provide a **Clone as new agent for this step** action that creates a new registry agent copied from the current agent, binds only the selected canvas step to the new copy, opens the new copy in the drawer, and leaves all other workflows and steps pointing to the original agent unchanged.
- **FR-005**: Authorized designers MUST be able to **Create Agent Inline** without leaving their current context from: (a) an unlinked Agent step's inspector on the canvas, (b) the Node Palette, and (c) role selectors inside the Workflow Creation dialog.
- **FR-006**: Saving, cloning, or creating an agent inline MUST pass authoritative server-side validation and secret/credential rejection checks, immediately synchronize the updated agent list and validation status on the canvas, and warn if the user attempts to dismiss unsaved changes inside the drawer.
- **FR-007**: Users with read-only organization roles (such as viewer) MUST be able to inspect agent details in the Inline Agent Drawer without access to save, clone, or inline-create mutations, and the drawer MUST NOT permit edits during read-only Live Run or Time-Travel Replay modes.

#### Natural-Language Workflow Architect & Multi-Archetype Role Starters

- **FR-008**: Both the Workflow Creation dialog and the empty-canvas starter screen MUST offer a **Describe a Workflow** mode accepting a plain-language workflow description and an optional archetype selection (defaulting to auto-recommend).
- **FR-009**: Workflow draft synthesis MUST execute server-side within the active organization's authorization boundary, reading only authorized metadata of the organization's enabled agents, tools, and MCP servers—never exposing credentials, secrets, or cross-organization records.
- **FR-010**: Every synthesized workflow draft MUST include a recommended archetype (Linear Pipeline, Hierarchical Supervisor, Evaluator-Optimizer, or Autonomous Swarm), auto-arranged steps and connections, role-specific step instructions, appropriate routing branches, contracts, recursion guards, or approval gates, and a role-to-agent mapping plan that prefers matching existing enabled agents before proposing new agent definitions.
- **FR-011**: Every synthesized workflow draft MUST be validated by the authoritative server-side workflow validator and credential checks before being returned for preview, with any remaining draft-completeness items explicitly reported to the designer.
- **FR-012**: When an authorized organization language model is configured, the Workflow Architect MUST disclose model usage prior to generation; when no generator model is configured (or if the user opts for deterministic mode / fallback after a model error), the system MUST fall back gracefully to deterministic pattern-aware scaffolding that still produces a valid, reviewable proposal.
- **FR-013**: Before saving anything, the system MUST present a **Review & Confirm Scaffold** preview displaying the proposed archetype, topology summary, validation status, and per-role mapping controls allowing the designer to bind each role to an existing enabled agent or approve creating a proposed new agent inline.
- **FR-014**: Cancelling or leaving the **Review & Confirm Scaffold** preview MUST leave the organization's agent registry and saved workflows completely untouched; confirming MUST persist approved new agents and the new workflow reliably (without creating duplicate agents on retry) and open the new workflow on the canvas with all bound role steps valid and zero unlinked-agent errors.
- **FR-015**: The Workflow Architect MUST NEVER auto-execute a synthesized workflow, auto-approve human approval gates, or silently overwrite existing saved agents or workflows.
- **FR-016**: Role-binding starters in the Workflow Creation dialog MUST support all four workflow archetypes (Linear Pipeline, Hierarchical Supervisor, Evaluator-Optimizer, and Autonomous Swarm) with inline agent creation available directly inside each role selector.

#### Interactive Visual Organization & System Capability Map

- **FR-017**: The Goals & Organization page MUST provide an interactive **Visual Topology View** alongside a toggleable **List / Form View** that preserves complete parity with existing reporting-line, goal, strategy proposal, and task delegation workflows.
- **FR-018**: The **Org Chart & Goal Hierarchy** lens MUST render agent reporting lines (CEO, Manager, Member) as an interactive hierarchy together with owned goals, parent-to-child goal trees, strategy proposal status indicators, and delegated task progress counts.
- **FR-019**: Selecting an agent or goal in the Org Chart & Goal Hierarchy lens MUST open a focused side inspector allowing authorized users to update reporting lines (role and manager), create or edit goals, request strategy proposals, and delegate goals as tasks in place.
- **FR-020**: Assigning or re-parenting an agent's manager MUST be validated authoritatively on the server to prevent self-reporting and multi-hop reporting-line cycles, returning a clear actionable error when a cycle would be formed.
- **FR-021**: The **System Capability Map** lens MUST render cross-workflow relationships within the active organization, connecting Agents to the Workflows they participate in, the Tools and grouped MCP Servers assigned to them, and the relevant Memory namespaces (organization, agent, workflow, and project scopes).
- **FR-022**: The System Capability Map MUST provide search and filter controls (by agent, workflow, MCP server/tool, or memory scope) that highlight or isolate matching nodes and their direct connections.
- **FR-023**: Both topology lenses MUST visually surface governance and health signals—using icons and text labels in addition to color—for disabled agents referenced by workflows, unassigned goals, agents with no reporting line, and shared MCP server usage.
- **FR-024**: Selecting a Workflow, Agent, or Memory namespace in the System Capability Map MUST provide direct click-through navigation to that workflow in Workflow Studio, that agent's detail view, or the Memory Explorer pre-scoped to that exact namespace.
- **FR-025**: All visual topology views, slide-over drawers, and scaffold review modals MUST enforce organization role permissions (read-only inspection for viewers), support dark and light Studio themes, and provide keyboard navigation, focus trapping, and accessible labels.

### Key Entities

- **Agent Impact Summary**: A computed view for a given registry agent listing the total number of saved workflows and individual workflow steps in the active organization that reference it, plus each affected workflow's name and identifier.
- **Workflow Scaffold Proposal**: A non-persisted, server-validated draft generated from a plain-language description, containing a recommended archetype, proposed workflow topology (steps, connections, instructions, contracts, and guardrails), generation mode (model-assisted or deterministic fallback), validation summary, and a list of role-binding plans.
- **Scaffold Role Binding**: An entry in a Workflow Scaffold Proposal mapping a proposed workflow role to either an existing enabled organization agent or a proposed new agent specification awaiting explicit user approval.
- **Organization Hierarchy Graph**: A visual projection of the organization's agent reporting lines (CEO, Manager, Member), owned goals, nested parent-child goals, strategy proposals, and delegated task status counts.
- **System Capability Graph**: A cross-workflow visual projection connecting the organization's Agents, Workflows, Tools / grouped MCP Servers, and scoped Memory namespaces, annotated with governance health signals.
- **Governance Health Signal**: A structured indicator attached to an entity in the Organization or Capability topology identifying a risk or configuration gap (such as a disabled agent used in an active workflow, an unassigned goal, an orphan agent without a reporting line, or a multi-agent shared MCP server dependency).

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Designers can edit a linked agent's system prompt, model, or tool assignments and verify the updated workflow validation on the canvas in under 30 seconds without leaving the Workflow Studio, with 100% preservation of unsaved canvas edits.
- **SC-002**: 100% of inline edits on agents shared across two or more workflows display an accurate Shared Impact Banner count, and 100% of **Clone as new agent for this step** actions leave all other workflows referencing the original agent unchanged.
- **SC-003**: A designer starting from a plain-language description can generate, review, bind roles, and confirm a valid multi-agent workflow ready on the canvas in under 2 minutes, with 100% of confirmed workflows opening with zero unlinked-agent validation errors.
- **SC-004**: 100% of Workflow Architect requests in environments with no configured generator model still return a valid, reviewable workflow scaffold via deterministic pattern-aware fallback without unhandled errors.
- **SC-005**: 100% of cancelled or unconfirmed Workflow Architect previews create zero new agents and zero new workflows in the organization registry.
- **SC-006**: 100% of direct or transitive reporting-line cycle attempts are blocked with a clear error message, while valid reporting-line updates reflect immediately in both the Visual Topology View and List / Form View.
- **SC-007**: In an organization containing at least 20 agents, 10 workflows, and 15 tools/MCP servers, operators can locate all workflows and agents sharing a specific MCP server or identify a disabled agent referenced by a workflow in under 20 seconds using the System Capability Map filters and health badges, and reach the target resource in a single click.
- **SC-008**: 100% of viewer-role test sessions prevent unauthorized agent edits, inline creations, workflow scaffolding saves, and reporting-line/goal mutations while preserving full read-only visual inspection.

---

## Assumptions

- **Generator model selection default**: When multiple language model backends exist in the organization, the Workflow Architect uses an authorized organization-level default model configuration (or allows the user to pick from authorized organization models if offered) through existing server-side credential leasing, and automatically falls back to deterministic pattern-aware scaffolding when no generator model is available.
- **Inline agent creation form scope**: Inline agent creation uses the same core authoring fields as the Inline Agent Drawer (name, description, provider and model, system prompt, execution mode, and tools) so agents created inline are immediately runnable without requiring a follow-up visit to the full Agent Registry page.
- **Org Chart re-parenting interaction**: Updating an agent's manager and role is supported directly through the Org Chart side inspector in all environments (with full keyboard accessibility), and optional direct drag-to-reparent interactions on the canvas may layer on top of the same cycle-validated server update.
- **Memory namespace representation in Capability Map**: The System Capability Map visualizes configured and active memory scopes (organization, agent, workflow, and project namespaces) derived from metadata and counts rather than rendering raw stored memory contents on the graph.
- **Compatibility with recent Studio features**: The Inline Agent Drawer, Workflow Architect, and Visual Topology views reuse existing Studio visual themes (dark and light), existing role-based access controls, and coexist cleanly with the Canvas Dataflow & State Overlay (`027-canvas-dataflow-diagnostics`) and Time-Travel Canvas Replay (`028-time-travel-replay-fork`).
- **Scope of existing Agent Detail page**: Advanced operational panels on the full Agent detail page (execution history table, heartbeat scheduling, and standalone agent test runs) remain on that page and are intentionally reachable via a secondary link from the Inline Agent Drawer rather than duplicated inside the drawer.
