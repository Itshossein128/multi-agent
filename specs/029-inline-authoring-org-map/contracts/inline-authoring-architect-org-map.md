# API & UI Contracts: Feature `029-inline-authoring-org-map`

**Feature**: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map  
**Base Execution Server Path**: `/studio` (proxied from Next.js BFF at `/api/o/[orgSlug]/execution/studio/...`)

All endpoints require an authenticated `RequestPrincipal` and valid organization membership (`requirePrincipal` + `requireOrganizationContext`). All write endpoints enforce non-viewer organization permissions (HTTP `403` for `viewer` roles) and `assertNoCredentials`.

---

## 1. Agent Impact Endpoint (Inline Agent Drawer)

### `GET /studio/agents/:id/impact`

Returns the exact count and list of saved workflows and steps referencing agent `:id` in the active organization.

- **Auth**: Any authenticated organization member (`owner`, `admin`, `member`, `viewer`) with read access to agent `:id`.
- **Errors**: `404` if agent does not exist in the active organization.
- **Response (`200 OK`)**: `AgentImpactSummary`
```json
{
  "agentId": "agent-123",
  "workflowCount": 2,
  "stepCount": 3,
  "workflows": [
    {
      "workflowId": "wf-1",
      "workflowName": "PR Review Pipeline",
      "stepCount": 2,
      "stepIds": ["node-planner", "node-synth"]
    },
    {
      "workflowId": "wf-2",
      "workflowName": "Release Gate",
      "stepCount": 1,
      "stepIds": ["node-reviewer"]
    }
  ]
}
```

### Reused Existing Agent Endpoints
- `PATCH /studio/agents/:id` — Save edits from `InlineAgentDrawer`.
- `POST /studio/agents/:id/duplicate` — Powers **"Clone as new agent for this step"**.
- `POST /studio/agents` (with `Idempotency-Key`) — Powers **"Create Agent Inline"** from unlinked nodes, Node Palette, and `CreateWorkflowDialog`.

---

## 2. Natural-Language Workflow Architect Endpoints

### `GET /studio/workflows/architect/capabilities`

Returns whether a configured organization language model is available for AI-assisted workflow synthesis, plus any selectable generator candidates (metadata only, no secrets), so the UI can show pre-generation model disclosure (`FR-012`) before calling `synthesize`.

- **Auth**: Authenticated org member.
- **Response (`200 OK`)**:
```json
{
  "modelSynthesisAvailable": true,
  "defaultGenerator": {
    "agentId": "agent-planner",
    "provider": "openai",
    "model": "gpt-4.1"
  },
  "availableGenerators": [
    { "agentId": "agent-planner", "name": "Planner", "provider": "openai", "model": "gpt-4.1" }
  ]
}
```

### `POST /studio/workflows/architect/synthesize`

Read-only synthesis of a validated `WorkflowScaffoldProposal`. **Never writes to `StudioStore`.**

- **Auth**: Organization write permission (`owner`, `admin`, `member`); `403` for `viewer`.
- **Request Body**: `WorkflowArchitectSynthesizeRequest`
```json
{
  "prompt": "Planner breaks down tasks, two parallel security and performance reviewers inspect code, a synthesizer merges findings, and a human approval gate runs before final output.",
  "name": "Code Review Team",
  "preferredArchetype": "auto",
  "mode": "auto"
}
```
- **Response (`200 OK`)**: `WorkflowScaffoldProposal`
  - Guaranteed to have passed `deserializeWorkflowDefinition`, `assertNoCredentials`, and `validateWorkflow` (with structural/topology issues repaired or explicitly listed in `validation.issues`).
  - Includes `generationMode: "model" | "deterministic"` and `modelDisclosure` (including `fallbackReason` when deterministic fallback was used).
- **Errors**:
  - `400`: Empty/too-short prompt (`< 10` chars), prompt exceeds `4000` chars, invalid archetype, or credential string detected.
  - `403`: Viewer role or unauthorized generator agent.

### `POST /studio/workflows/architect/commit`

Atomically creates approved new agents and saves the confirmed workflow.

- **Auth**: Organization write permission (`owner`, `admin`, `member`); `403` for `viewer`.
- **Headers**: `Idempotency-Key` (recommended; prevents duplicate agent/workflow creation on retry).
- **Request Body**: `WorkflowArchitectCommitRequest`
```json
{
  "name": "Code Review Team",
  "workflow": { "...": "WorkflowDefinition from preview" },
  "roleBindings": [
    { "roleKey": "planner", "mode": "existing", "agentId": "agent-1" },
    {
      "roleKey": "security_reviewer",
      "mode": "create",
      "agent": {
        "name": "Security Reviewer",
        "description": "Audits code changes for vulnerabilities.",
        "systemPrompt": "Review code changes for security risks and emit structured findings.",
        "backend": { "type": "api", "provider": "openai", "model": "gpt-4.1-mini" },
        "tools": []
      }
    }
  ]
}
```
- **Response (`201 Created`)**: `WorkflowArchitectCommitResponse` (`{ workflow, createdAgents }`).
- **Errors**:
  - `400`: Invalid workflow, unresolved role binding, disabled/missing existing agent, credential string detected, or server validation failure (zero agents persisted on failure).
  - `403`: Viewer role or unauthorized tool/agent reference.

---

## 3. Organization & System Capability Topology Endpoint

### `GET /studio/organization/topology`

Returns the unified organization hierarchy, cross-workflow capability graph, and governance health signals for the active organization.

- **Auth**: Any authenticated organization member (`owner`, `admin`, `member`, `viewer`).
- **Response (`200 OK`)**: `OrganizationTopologyResponse` (see `data-model.md`).
- **Invariants**:
  - Strictly scoped to `principal.tenantId`.
  - Excludes system agents and never exposes credentials or raw memory entry bodies.
  - Existing `GET /studio/organization` remains unchanged for backward compatibility.

### Organization Write Endpoints (Permission & Cycle Enforcement)
- `PUT /studio/organization/agents/:id` — Enforces write permission (`403` for `viewer`) and authoritative direct/transitive cycle detection (`400 "Reporting cycle detected"`).
- `POST /studio/organization/goals`, `PATCH /studio/organization/goals/:id`, `POST /studio/organization/goals/:id/delegate`, `POST /studio/organization/strategy` — Enforce write permission (`403` for `viewer`).

---

## 4. Key UI Component Contracts

### `InlineAgentDrawer` (`apps/web/src/components/workflow/InlineAgentDrawer.tsx`)
- **Props**:
  - `agentId: string | null` (null = create mode when `mode === "create"`)
  - `mode: "edit" | "create"`
  - `nodeId?: string` (canvas step that opened the drawer; used for Clone & Rebind or Auto-Link on Create)
  - `readOnly: boolean` (`org.role === "viewer"` or live canvas mode)
  - `onClose: () => void`
  - `onSaved: (agent: AgentRecord) => void`
  - `onClonedForStep?: (cloned: AgentRecord, nodeId: string) => void`
- **Behavior**: Focus-trapped slide-over dialog (`role="dialog"`, `aria-modal="true"`), Escape closes (with unsaved-changes confirmation when dirty), never resets `useWorkflowStore.isDirty` or `WorkflowHistory`.

### `OrganizationTopologyCanvas` (`apps/web/src/components/organization/OrganizationTopologyCanvas.tsx`)
- **Props**:
  - `topology: OrganizationTopologyResponse`
  - `lens: "org-chart" | "capability-map"`
  - `readOnly: boolean`
  - `onSelectEntity: (selection: { type: "agent" | "goal" | "workflow" | "tool_group" | "memory"; id: string } | null) => void`
- **Behavior**: Accessible React Flow graph with search/filter bar, health signal filter chips, dark/light theme support, and toggle back to `List / Form View`.
