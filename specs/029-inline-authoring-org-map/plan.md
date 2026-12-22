# Implementation Plan: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map

**Branch**: `029-inline-authoring-org-map` | **Date**: 2026-12-22 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/029-inline-authoring-org-map/spec.md`

---

## Summary

Eliminate authoring context switches and make both individual multi-agent workflows and organization-wide agent topologies visual, guided, and safe to manage:

1. **Inline Slide-Over Agent Drawer & Inline Creation**: Add `GET /studio/agents/:id/impact` and mount an accessible slide-over `InlineAgentDrawer` inside `WorkflowEditor` (reusing `AgentBackendPanel` and `AgentToolsPanel`) with a Shared Impact Banner, one-click **"Clone as new agent for this step"** (backed by existing `POST /studio/agents/:id/duplicate`), and inline agent creation from unlinked nodes, `NodePalette`, and `CreateWorkflowDialog`.
2. **Natural-Language Workflow Architect ("Describe → Scaffold") & Multi-Archetype Starters**: Add a two-step server-authoritative architect (`GET /studio/workflows/architect/capabilities`, read-only `POST /studio/workflows/architect/synthesize` with authorized org model + deterministic pattern-aware fallback, and transactional idempotent `POST /studio/workflows/architect/commit`) paired with a **Review & Confirm Scaffold** UI and role-binding starters for all four workflow archetypes.
3. **Interactive Visual Organization & System Capability Map**: Add `GET /studio/organization/topology` (returning reporting lines, goals, tasks, cross-workflow agent/tool/MCP/memory metadata links, and deterministic `GovernanceHealthSignal[]`) and upgrade `/organization` with a dual-lens React Flow **Visual Topology View** (**Org Chart & Goal Hierarchy** + **System Capability Map**) alongside the existing **List / Form View**, with in-place inspection, cycle-safe reporting-line edits, filters, and click-through navigation.

---

## Technical Context

**Language/Version**: TypeScript 5.x on Node.js 20+ (pnpm `10.17.0` monorepo)

**Primary Dependencies**:
- Frontend (`apps/web`): Next.js 16 (App Router), React 19, `@xyflow/react`, Zustand (`useWorkflowStore`), `@tanstack/react-query`, Tailwind CSS, `lucide-react`
- Backend (`apps/server`): Hono HTTP router, existing `StudioStore`, `OrganizationService`, `WorkflowService`, `AgentService`, `validateWorkflow`, `studioRestMutation`, and credential broker / provider gateway
- Shared Contracts (`packages/types`): `@multi-agent/types` (`WorkflowDefinition`, `AgentRecord`, `ToolRecord`, `assertNoCredentials`)

**Storage**: Existing PostgreSQL tables with Row Level Security (`studio_agents`, `studio_workflows`, `studio_tools`, `studio_agent_reporting`, `studio_organization_goals`, `studio_tasks`, `studio_memories`, `studio_rest_mutations`) and `InMemoryStudioStore` / `InMemoryOrganizationStore` for hermetic tests. **Zero new migrations required.**

**Testing**: Jest (`pnpm test --runInBand`) for server unit/integration tests and frontend component/unit tests; Playwright (`apps/web/e2e/`) for end-to-end browser journeys; `pnpm --filter server build` and `pnpm --filter web build` for typecheck and bundle verification.

**Target Platform**: Self-hosted web control plane (`apps/web`) + TypeScript execution server (`apps/server`) on Linux/macOS/Windows with Docker PostgreSQL.

**Performance Goals**:
- `InlineAgentDrawer` open + impact load < 200ms p95 without canvas re-layout or state loss.
- Deterministic Workflow Architect synthesis < 150ms; model-assisted synthesis bounded by server timeout with automatic fallback option.
- Visual Organization & Capability Topology interactive at 60fps for organizations with 50+ agents/workflows/tools via memoized layout and filter isolation.

**Constraints**:
- Browser is strictly a control plane; server is authoritative for validation, RBAC (`viewer` read-only), tenant/org isolation, and credential handling.
- Zero credentials, API keys, vault secrets, or raw memory contents exposed in drawer payloads, architect prompts/proposals, or topology responses.
- Full compatibility with Canvas Dataflow Overlay (`027-canvas-dataflow-diagnostics`), Time-Travel Replay (`028-time-travel-replay-fork`), dark/light Studio themes, and WCAG keyboard/focus-trap accessibility.

**Scale/Scope**: Organization-scoped multi-agent Studio supporting 1–100+ agents, workflows, tools/MCP servers, goals, and memory namespaces per organization.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

Note: `.specify/memory/constitution.md` contains the default template placeholders; therefore, project governance gates are enforced from root `AGENTS.md`, `docs/architecture.md`, and `docs/implementation-gaps.md`:

| Gate | Requirement | Pre-Design Status | Post-Design Status |
|------|-------------|-------------------|--------------------|
| **Server-Authoritative Control Plane** | Browser never authoritative for validation, ownership, permissions, or execution. | PASS — all mutations, synthesis, validation, and cycle checks run server-side. | PASS — verified in `contracts/inline-authoring-architect-org-map.md`. |
| **No Secrets / Fail-Closed Credentials** | Zero secrets in records, prompts, logs, or UI payloads; production uses credential broker. | PASS — `assertNoCredentials` enforced on inline agent saves, architect prompts, and commits; model calls use server gateway only. | PASS — memory namespaces expose metadata/counts only; architect reads sanitized metadata only. |
| **Multi-Tenant & Role Isolation** | All queries/writes scoped to `principal.tenantId` and organization role permissions. | PASS — all new routes sit behind `requirePrincipal` + `requireOrganizationContext`; `viewer` role blocked on writes. | PASS — explicit `403` write gates on architect, agent, and org write routes. |
| **Idempotency & Safe Side Effects** | Retries never duplicate entities; architect never auto-executes or auto-approves. | PASS — `commit` uses `studioRestMutation` (`Idempotency-Key`) inside a transaction; `synthesize` is strictly read-only. | PASS — verified in `data-model.md` §2.4. |
| **Backward Compatibility** | Existing saved workflows, `/organization` list view, and `/org/agents/[id]` stay intact. | PASS — additive routes (`GET /agents/:id/impact`, `GET /organization/topology`, `/workflows/architect/*`), existing endpoints unchanged. | PASS — List/Form view and full Agent detail page preserved. |
| **Verification Discipline** | Unit, integration, build, and E2E verification covered. | PASS — Jest + server/web builds + Playwright plan included in `quickstart.md`. | PASS — all 5 user stories have independent test plans. |

No constitution violations; Complexity Tracking table is not needed.

---

## Project Structure

### Documentation (this feature)

```text
specs/029-inline-authoring-org-map/
├── plan.md                                             # This file
├── research.md                                         # Phase 0 architectural decisions
├── data-model.md                                       # Phase 1 shared entities & invariants
├── quickstart.md                                       # Phase 1 end-to-end validation guide
├── contracts/
│   └── inline-authoring-architect-org-map.md           # Phase 1 HTTP & UI contracts
└── checklists/
    └── requirements.md                                 # Spec quality checklist
```

### Source Code (repository root)

```text
packages/types/src/
├── authoringTopology.ts                  # Shared types: AgentImpactSummary, WorkflowScaffoldProposal, OrganizationTopologyResponse, GovernanceHealthSignal
└── index.ts                              # Re-export authoringTopology types

apps/server/src/
├── api/studio/
│   ├── agentService.ts                   # Add impact(id, principal)
│   ├── agentRoutes.ts                    # Add GET /agents/:id/impact + viewer write guard
│   ├── workflowArchitectDeterministic.ts # Deterministic pattern-aware workflow synthesizer
│   ├── workflowArchitectService.ts       # capabilities(), synthesize() (model + fallback), transactional commit()
│   ├── workflowArchitectRoutes.ts        # Register /workflows/architect/{capabilities,synthesize,commit}
│   ├── workflowRoutes.ts                 # Wire architect routes + viewer write guard
│   └── topologyScaffolds.ts              # Shared archetype scaffold builders with optional role agent bindings
├── organization/
│   ├── organizationTopology.ts           # Pure builder for OrganizationTopologyResponse + GovernanceHealthSignal[]
│   ├── organizationService.ts            # Add topology(principal) + enforce non-viewer write permissions
│   └── organizationRoutes.ts             # Add GET /organization/topology + viewer write guard
└── api/studio.ts                         # Wire WorkflowArchitectService & routes into createStudioRouter

apps/web/src/
├── lib/workflow/
│   ├── starters.ts                       # Extend starters to all 4 archetypes with role bindings
│   └── agentImpact.ts                    # Merge server AgentImpactSummary with active unsaved canvas draft
├── services/
│   ├── workflowService.ts                # Add getAgentImpact, duplicateAgent, architect capabilities/synthesize/commit
│   └── organizationService.ts            # Typed client for /organization & /organization/topology + mutations
├── store/
│   └── useWorkflowStore.ts               # Add upsertAgentRecord, cloneAgentForNode, bindNewAgentToNode (preserving draft & history)
├── components/workflow/
│   ├── InlineAgentDrawer.tsx             # Slide-over edit/create/clone drawer reusing AgentBackendPanel & AgentToolsPanel
│   ├── WorkflowArchitectPanel.tsx        # "Describe a Workflow" prompt input + Review & Confirm Scaffold UI
│   ├── CreateWorkflowDialog.tsx          # Tabs/modes: Starters (all 4 archetypes + inline create) & Describe a Workflow
│   ├── WorkflowEditor.tsx                # Mount InlineAgentDrawer (design mode only) + state wiring
│   ├── NodePalette.tsx                   # Add "+ New Agent" inline creation trigger
│   ├── FlowCanvas.tsx                    # Add "Describe a Workflow" entry on empty-canvas starter card
│   └── properties/NodeForms.tsx          # Replace window.confirm redirect with InlineAgentDrawer trigger + inline create for unlinked steps
├── components/organization/
│   ├── OrganizationTopologyCanvas.tsx    # Dual-lens React Flow canvas (Org Chart & Goal Hierarchy + System Capability Map)
│   ├── OrganizationTopologyNodes.tsx     # Accessible custom React Flow nodes + health signal badges
│   ├── OrganizationTopologyInspector.tsx # Side inspector for reporting lines, goals, strategy, delegation & click-through links
│   └── organizationTopologyLayout.ts     # Pure hierarchical tree & layered capability map layout + search/filter helpers
└── app/(authenticated)/o/[orgSlug]/
    └── organization/page.tsx             # Toggle between Visual Topology View (default) and existing List / Form View

tests/
├── agentImpactAndInlineAuthoring.test.ts        # Server impact calculation, duplicate, RBAC viewer denial, credential rejection
├── workflowArchitect.test.ts                    # Synthesize (model + deterministic fallback), validation, atomic idempotent commit, zero-write on cancel
├── organizationTopology.test.ts                 # Topology projection, governance health signals, multi-hop reporting cycle rejection, tenant isolation
├── inlineAgentDrawer.test.tsx                   # Drawer preserves unsaved canvas state, Shared Impact Banner, Clone for step, read-only viewer mode
├── workflowArchitectUi.test.tsx                 # Describe -> Review -> Cancel/Commit flow, all 4 archetype starters + inline create
└── organizationTopologyUi.test.tsx              # Dual-lens toggle, List/Form parity, filtering, inspector actions, health badges

apps/web/e2e/
└── inline-authoring-architect-org-map.spec.ts   # End-to-end Playwright journeys for US1–US5
```

**Structure Decision**: Reuse the existing monorepo boundaries (`packages/types` for shared DTO contracts, `apps/server/src/api/studio` and `apps/server/src/organization` for authoritative services/routes, and `apps/web/src/components/{workflow,organization}` for UI) with pure helper modules (`workflowArchitectDeterministic.ts`, `organizationTopology.ts`, `organizationTopologyLayout.ts`, `agentImpact.ts`) so core logic is fast and independently unit-testable.
