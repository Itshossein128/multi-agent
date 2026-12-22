# Quickstart & Validation Guide: Feature `029-inline-authoring-org-map`

**Feature**: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map

## Prerequisites

- Node.js 20+, pnpm `10.17.0`, Docker (PostgreSQL)
- Local setup per [`docs/development.md`](../../docs/development.md):
  ```bash
  pnpm install --frozen-lockfile
  pnpm db:dev:up
  pnpm db:migrate
  pnpm dev
  ```
- No new database migrations or environment variables are required.

---

## Verification Commands

```bash
# Unit & integration tests (backend + frontend)
pnpm test --runInBand

# Typecheck & production builds
pnpm --filter server build
pnpm --filter web build

# End-to-end Playwright journeys (when local web + server are running)
pnpm --filter web exec playwright test
```

---

## End-to-End Validation Scenarios

### Scenario 1: Inline Agent Drawer, Shared Impact, and Safe Clone (US1)
1. Open Workflow Studio (`/o/<orgSlug>/org`) with a workflow containing an Agent step linked to an agent used in at least 2 saved workflows.
2. Move a node or edit Step Instructions so the workflow shows **Unsaved**.
3. Click **Edit Agent Inline** in the Agent step inspector.
4. **Expected**:
   - Slide-over drawer opens over the canvas without navigating away; unsaved workflow badge stays intact.
   - **Shared Impact Banner** displays the exact workflow & step counts and expands to list affected workflows.
   - Edit the system prompt or assign an MCP server and click **Save** -> canvas node chips and validation update immediately.
   - Click **Clone as new agent for this step** -> a new copy is created, only the current step rebinds to the copy, and other workflows stay linked to the original agent.
   - Paste an API-key-like string (`sk-...`) -> rejected cleanly with a validation error.

### Scenario 2: Inline Agent Creation with Zero Dead Ends (US1 & US3)
1. Drop an unlinked Agent step onto the canvas (or open **New workflow** in an org with zero agents).
2. Click **Create agent inline** from the step inspector, Node Palette, or a role selector in `CreateWorkflowDialog`.
3. Create an agent and confirm.
4. **Expected**: The agent saves to the registry, automatically binds to the step/role, and clears `MISSING_AGENT_CONFIG` without leaving the editor.
5. Repeat **New workflow** for Hierarchical Supervisor, Evaluator-Optimizer, and Autonomous Swarm -> verify role selectors allow binding existing or inline-created agents and the resulting graph opens valid.

### Scenario 3: Natural-Language Workflow Architect ("Describe → Scaffold") (US2)
1. Open **New workflow** (or an empty canvas) and choose **Describe a Workflow**.
2. Enter: *"Planner breaks down tasks, two parallel security and performance reviewers inspect the code, a synthesizer merges findings, and a human approval gate runs before final output."*
3. Click **Generate Scaffold**.
4. **Expected**:
   - When a model is configured, model usage is disclosed before generation; when none is configured, deterministic fallback runs cleanly and displays a clear notice.
   - **Review & Confirm Scaffold** shows recommended archetype, steps/connections preview, validation status, and per-role agent bindings (matching existing agents first).
   - Click **Cancel** -> verify zero new agents and zero new workflows were created.
   - Generate again, swap one role to an existing agent, approve one proposed new agent, and click **Create Workflow** -> verify the new agent and workflow are saved together and open cleanly on the canvas with zero unlinked-agent errors.

### Scenario 4: Visual Organization & System Capability Map (US4 & US5)
1. Navigate to **Goals & Org** (`/o/<orgSlug>/organization`).
2. Verify **Visual Topology View** opens on the **Org Chart & Goal Hierarchy** lens showing CEO → Manager → Member reporting lines, owned goals, parent-child goal links, strategy badges, and task counts.
3. Click an agent node -> edit manager in the side inspector -> try creating a reporting cycle (`A → B → A`) -> verify the server rejects it with `"Reporting cycle detected"`.
4. Toggle to **List / Form View** -> verify all existing forms remain intact.
5. Switch back to **Visual Topology View** and select the **System Capability Map** lens:
   - Verify Agents ↔ Workflows ↔ Tools / MCP Server groups ↔ Memory namespaces render accurately.
   - Search/filter by an MCP server name -> verify matching agents/workflows isolate cleanly.
   - Disable an agent referenced by a workflow -> verify the governance health badge highlights the disabled-agent risk.
   - Click quick-open actions on a Workflow, Agent, and Memory namespace -> verify navigation to Studio, Agent Detail, and scoped Memory Explorer.

### Scenario 5: Viewer-Role Read-Only Enforcement (US1–US5)
1. Sign in as a `viewer` member of the organization.
2. Verify:
   - Inline Agent Drawer opens read-only (no Save / Clone / Create actions).
   - Workflow Architect commit/synthesize and inline creation are blocked (`403` on direct API call).
   - Visual Topology View allows full inspection and navigation on both lenses while editing/re-parenting/delegation controls are hidden or disabled (`403` on direct API call).
