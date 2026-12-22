# Phase 0 Research: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map

**Feature**: `029-inline-authoring-org-map` | **Date**: 2026-12-22

This document resolves all technical unknowns, integration seams, and design trade-offs identified during planning.

---

## R1. Inline Agent Editing, Shared Impact, and Cloning Without Losing Canvas State

- **Decision**: Render an `InlineAgentDrawer` slide-over inside `WorkflowEditor.tsx` (design mode only) that reuses `AgentBackendPanel` (`apps/web/src/components/agents/AgentBackendPanel.tsx`) and `AgentToolsPanel` (`apps/web/src/components/agents/AgentResources.tsx`), backed by existing `PATCH /studio/agents/:id`, `POST /studio/agents`, and `POST /studio/agents/:id/duplicate` endpoints plus a new lightweight `GET /studio/agents/:id/impact` endpoint.
- **Rationale**:
  - `WorkflowEditor` holds unsaved graph state and undo/redo history in `useWorkflowStore`. Navigating to `/org/agents/[agentId]` unmounts the editor and forces a disruptive `window.confirm`. Mounting a slide-over drawer inside `WorkflowEditor` preserves all unsaved positions, edges, node configs, and `WorkflowHistory`.
  - `POST /studio/agents/:id/duplicate` and `POST /studio/agents` (with `Idempotency-Key` support via `studioRestMutation`) already exist in `apps/server/src/api/studio/agentRoutes.ts` and enforce `assertNoCredentials` and `AgentService` validation.
  - Computing shared workflow impact server-side (`GET /studio/agents/:id/impact`) guarantees an accurate org-wide count across all saved workflows, while merging the active unsaved canvas draft on the client ensures the banner reflects local additions/removals immediately.
  - Rebinding the current canvas step to a cloned agent goes through `useWorkflowStore.updateNodeConfig(nodeId, { agentId: cloned.id })`, keeping undo/redo and live validation (`validateWorkflow`) synchronized automatically.
- **Alternatives considered**:
  - *Opening `/org/agents/[agentId]` in a new browser tab*: Rejected because it splits state across tabs, requires manual refresh on the canvas, and causes multi-tab registry staleness.
  - *Embedding a brand-new pared-down agent form*: Rejected because duplicating backend/provider/model/MCP form logic would diverge from `AgentBackendPanel` and `AgentToolsPanel` and break parity for CLI/local/process/webhook agents.

---

## R2. Natural-Language Workflow Architect ("Describe → Scaffold") Synthesis & Fallback

- **Decision**: Implement a two-step, server-authoritative architect flow:
  1. `POST /studio/workflows/architect/synthesize` — **read-only** draft synthesis that inspects only the tenant's authorized enabled agents and tools/MCP metadata (never secrets), generates a validated `WorkflowScaffoldProposal` (using an authorized org API/local generator backend via the server credential gateway when configured, or falling back gracefully to a deterministic pattern-aware architect when unconfigured or on model failure), validates the resulting `WorkflowDefinition` via `deserializeWorkflowDefinition` + `assertNoCredentials` + `validateWorkflow`, and returns the proposal without mutating storage.
  2. `POST /studio/workflows/architect/commit` — **idempotent** transactional commit (gated by `Idempotency-Key` via `studioRestMutation`) that validates and creates any user-approved new agents inside `StudioStore.transaction`, binds all role step `agentId`s, runs authoritative `WorkflowService` save validation, and persists the new workflow.
- **Rationale**:
  - Keeping synthesis strictly read-only guarantees FR-014 (cancelling or abandoning review creates zero agents or workflows) and FR-015 (never auto-executes or auto-approves).
  - Supporting both model-assisted synthesis (with explicit pre-generation disclosure when a model is available) and a deterministic pattern-aware fallback (`apps/server/src/api/studio/workflowArchitectService.ts`) satisfies FR-012 in offline, local-dev, CI, and zero-key environments.
  - Transactional + idempotent commit guarantees retries never create duplicate agents and every confirmed workflow opens with zero `MISSING_AGENT_CONFIG` errors.
  - Reusing `computeAutoArrangePositions` (shared layout utility) ensures synthesized graphs are cleanly laid out before preview and first open.
- **Alternatives considered**:
  - *Client-side prompt-to-graph generation*: Rejected because the browser is strictly a control plane, cannot hold provider credentials, and cannot run authoritative server validation.
  - *Direct workflow creation without a Review & Confirm step*: Rejected because it violates FR-013/FR-014 and risks polluting the org Agent Registry with unreviewed agents.

---

## R3. Multi-Archetype Role-Binding Starters in `CreateWorkflowDialog`

- **Decision**: Extend `apps/web/src/lib/workflow/starters.ts` and `CreateWorkflowDialog.tsx` so all four archetypes (`linear-pipeline`, `hierarchical-supervisor`, `evaluator-optimizer`, `autonomous-swarm`) offer role-binding starters alongside "Blank canvas" and "Describe a Workflow", with an inline **+ Create agent** trigger inside every role selector.
- **Rationale**:
  - Today `CreateWorkflowDialog` only renders starter templates when `archetype === "linear-pipeline"`, while `topologyScaffolds.ts` creates unlinked `agentId: null` nodes for the other three archetypes.
  - Extending `starters.ts` to construct pre-wired graphs for `hierarchical-supervisor` (`Supervisor`, `Worker`), `evaluator-optimizer` (`Generator`, `Evaluator`), and `autonomous-swarm` (`Lead Peer`, `Specialist Peer`) with chosen or inline-created `agentId`s removes immediate `MISSING_AGENT_CONFIG` errors on creation.
- **Alternatives considered**:
  - *Auto-assigning the first available org agent silently*: Rejected because it can inadvertently bind an unsuitable agent (e.g., a CLI worker with broad permissions) without designer intent.

---

## R4. Visual Organization & System Capability Map (`/organization`)

- **Decision**: Add `GET /studio/organization/topology` on `OrganizationService` (leaving `GET /studio/organization` untouched for full backward compatibility) returning the active organization's agents, reporting lines, goals, goal tasks, workflow-agent participation links, tools & grouped MCP servers, metadata-only memory namespace bindings, and server-computed `GovernanceHealthSignal[]`. Render a dual-lens React Flow canvas (**Org Chart & Goal Hierarchy** + **System Capability Map**) on `apps/web/src/app/(authenticated)/o/[orgSlug]/organization/page.tsx` with a toggleable **List / Form View** and a focused right-hand inspector.
- **Rationale**:
  - `@xyflow/react` is already a core dependency in `apps/web` with established dark/light theme styling, accessible controls, and `MiniMap` conventions (`FlowCanvas.tsx`, `GraphFlowPreview.tsx`).
  - `OrganizationService.setReportingLine` (`apps/server/src/organization/organizationService.ts`) already implements authoritative direct and transitive cycle detection (`Reporting cycle detected`), single-CEO enforcement, and manager-role validation. Exposing those errors directly in the Org Chart inspector guarantees consistent cycle prevention across both Visual and List views.
  - Computing `GovernanceHealthSignal[]` deterministically from tenant-scoped `StudioStore` + `OrganizationStore` data avoids stale client heuristics and guarantees zero cross-tenant leakage or secret exposure (memory namespaces expose only scope/target metadata and counts, never raw memory content).
- **Alternatives considered**:
  - *Adding a separate `/topology` top-level sidebar route*: Rejected because the spec explicitly anchors the Visual Topology View on `/organization` ("Goals & Org") alongside the List / Form toggle, keeping navigation compact.
  - *Rendering raw memory entries inside the Capability Map*: Rejected for security and clutter reasons; clicking a memory namespace node navigates directly to `/org/memory?scope=<scope>&scopeId=<id>` instead.

---

## R5. Permissions, Security, and Compatibility Boundaries

- **Decision**:
  - Enforce organization role permissions on both server routes (via existing `requireOrganizationContext` + `requirePermission` in `apps/server/src/auth/authorization.ts`) and UI (`org.role === "viewer"` renders read-only controls across `InlineAgentDrawer`, `CreateWorkflowDialog`, and `/organization`).
  - Verify `POST /studio/workflows/architect/*`, `POST/PATCH/DELETE /studio/agents/*`, and `PUT/POST/PATCH /studio/organization/*` reject `viewer` principals with HTTP `403`.
  - Guarantee no new database migrations are required; all persisted data uses existing PostgreSQL RLS-enforced tables (`studio_agents`, `studio_workflows`, `studio_tools`, `studio_agent_reporting`, `studio_organization_goals`, `studio_tasks`, `studio_rest_mutations`).
  - Keep `InlineAgentDrawer` strictly unavailable when `WorkflowEditor` is in Live / Time-Travel Replay mode (`028-time-travel-replay-fork`) and preserve `showDataflowOverlay` (`027-canvas-dataflow-diagnostics`) state untouched.
- **Alternatives considered**:
  - *UI-only role checks*: Rejected per `docs/architecture.md` ("browser is never authoritative for execution, ownership, credential, or permission").
