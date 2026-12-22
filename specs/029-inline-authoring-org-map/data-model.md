# Data Model: Inline Agent Authoring Drawer, Natural-Language Workflow Architect, and Visual Organization & Capability Topology Map

**Feature**: `029-inline-authoring-org-map` | **Date**: 2026-12-22

All new types live in `packages/types/src/` (exported via `packages/types/src/index.ts`) and are shared between `apps/server` and `apps/web`. No PostgreSQL schema migrations are required; all persistent writes use existing RLS-protected Studio and Organization tables.

---

## 1. Agent Impact Summary

Computed projection describing where a shared registry agent is referenced across the active organization.

```ts
export interface AgentWorkflowImpactEntry {
  workflowId: string;
  workflowName: string;
  stepCount: number;
  stepIds: string[];
}

export interface AgentImpactSummary {
  agentId: string;
  workflowCount: number;
  stepCount: number;
  workflows: AgentWorkflowImpactEntry[];
}
```

**Validation & Rules**:
- Scoped strictly to `principal.tenantId` and workflows readable by `principal`.
- Counts both `agent` nodes (`config.agentId === agentId`) and `dynamic_fanout` nodes (`config.targetAgentId === agentId`).
- Client-side helper merges the server `AgentImpactSummary` with the currently open unsaved canvas draft so local step additions/removals reflect immediately in the Shared Impact Banner.

---

## 2. Natural-Language Workflow Architect Models

### 2.1 Synthesis Request

```ts
export type WorkflowArchitectMode = "auto" | "deterministic";

export interface WorkflowArchitectSynthesizeRequest {
  prompt: string;
  name?: string;
  preferredArchetype?: WorkflowArchetypeCategory | "auto";
  mode?: WorkflowArchitectMode;
  generatorAgentId?: string;
}
```

**Validation Rules**:
- `prompt`: trimmed string, 10–4000 characters. Empty or overly vague prompts (< 10 chars) fail with HTTP `400`.
- `name`: optional, 1–200 characters when provided.
- `preferredArchetype`: `"auto"` or a valid `WorkflowArchetypeCategory`.
- Rejects credential-like strings in `prompt` or `name` via `assertNoCredentials`.

### 2.2 Role Binding & Proposed Agent

```ts
export interface ProposedAgentSpec {
  roleKey: string;
  name: string;
  description: string;
  systemPrompt: string;
  backend: AgentBackend;
  executionMode?: AgentExecutionMode;
  maxToolSteps?: number;
  tools: string[];
}

export interface ScaffoldRoleBinding {
  roleKey: string;
  roleLabel: string;
  nodeIds: string[];
  recommendedMode: "existing" | "create";
  matchedAgentId?: string;
  matchReason?: string;
  proposedAgent?: ProposedAgentSpec;
}
```

### 2.3 Workflow Scaffold Proposal (Read-Only Response)

```ts
export interface WorkflowArchitectModelDisclosure {
  usedModel: boolean;
  provider?: string;
  model?: string;
  generatorAgentId?: string;
  fallbackReason?: string;
}

export interface WorkflowScaffoldValidationSummary {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: Array<{
    code: string;
    level: "error" | "warning" | "info";
    message: string;
    nodeId?: string;
    edgeId?: string;
  }>;
}

export interface WorkflowScaffoldProposal {
  proposalId: string;
  suggestedName: string;
  archetype: WorkflowArchetypeCategory;
  rationale: string;
  generationMode: "model" | "deterministic";
  modelDisclosure: WorkflowArchitectModelDisclosure;
  workflow: WorkflowDefinition;
  roleBindings: ScaffoldRoleBinding[];
  validation: WorkflowScaffoldValidationSummary;
}
```

### 2.4 Commit Request & Response

```ts
export type CommittedRoleBinding =
  | { roleKey: string; mode: "existing"; agentId: string }
  | { roleKey: string; mode: "create"; agent: Omit<ProposedAgentSpec, "roleKey"> };

export interface WorkflowArchitectCommitRequest {
  name: string;
  workflow: WorkflowDefinition;
  roleBindings: CommittedRoleBinding[];
}

export interface WorkflowArchitectCommitResponse {
  workflow: WorkflowDefinition;
  createdAgents: AgentRecord[];
}
```

**State Transitions & Atomicity**:
1. `synthesize` is pure/read-only: zero DB writes.
2. `commit` runs inside `studioRestMutation` (keyed by `Idempotency-Key`) and `StudioStore.transaction`:
   - Validates all `existing` `agentId`s exist, belong to `principal.tenantId`, and are enabled.
   - Validates all `create` specs (`assertNoCredentials`, `AgentService` validation, valid tool IDs in tenant).
   - Creates approved new agents, binds each `roleBinding`'s `nodeIds` in `workflow` to the resolved `agentId`, removes any placeholder role markers, validates the final `WorkflowDefinition` via `WorkflowService` rules, and saves the workflow.
   - If any step fails, the transaction rolls back—leaving zero orphaned agents or broken workflows.

---

## 3. Organization & System Capability Topology Models

```ts
export type GovernanceHealthSeverity = "error" | "warning" | "info";

export type GovernanceHealthKind =
  | "disabled_agent_in_workflow"
  | "unassigned_goal"
  | "orphan_agent_no_reporting_line"
  | "shared_mcp_server";

export interface GovernanceHealthSignal {
  id: string;
  kind: GovernanceHealthKind;
  severity: GovernanceHealthSeverity;
  title: string;
  description: string;
  entityType: "agent" | "goal" | "workflow" | "mcp_server";
  entityId: string;
  relatedEntityIds: string[];
}

export interface TopologyAgentNode {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  backendType: AgentBackend["type"];
  backendLabel: string;
  toolIds: string[];
  mcpServerAliases: string[];
  workflowIds: string[];
}

export interface TopologyWorkflowNode {
  id: string;
  name: string;
  archetype: WorkflowArchetypeCategory;
  agentIds: string[];
  toolIds: string[];
  memoryKeys: Array<{ memoryType: "short_term" | "long_term" | "shared"; key: string }>;
}

export interface TopologyToolGroup {
  id: string;
  kind: "mcp_server" | "tool";
  label: string;
  category: ToolRecord["category"];
  enabled: boolean;
  toolIds: string[];
  agentIds: string[];
  workflowIds: string[];
}

export interface TopologyMemoryNamespace {
  id: string;
  scope: "organization" | "agent" | "workflow" | "project";
  targetId: string;
  label: string;
  linkedAgentIds: string[];
  linkedWorkflowIds: string[];
  entryCount?: number;
}

export interface OrganizationTopologyResponse {
  organizationId: string;
  agents: TopologyAgentNode[];
  reportingLines: Array<{
    agentId: string;
    managerAgentId: string | null;
    role: "ceo" | "manager" | "member";
  }>;
  goals: Array<{
    id: string;
    title: string;
    description: string;
    status: "proposed" | "active" | "completed" | "cancelled";
    parentGoalId: string | null;
    ownerAgentId: string | null;
    projectId: string | null;
    proposedByAgentId: string | null;
  }>;
  goalTasks: Array<{
    id: string;
    title: string;
    status: string;
    output: string | null;
    goalId: string;
    parentTaskId: string | null;
    strategyProposal: boolean;
  }>;
  workflows: TopologyWorkflowNode[];
  toolGroups: TopologyToolGroup[];
  memoryNamespaces: TopologyMemoryNamespace[];
  healthSignals: GovernanceHealthSignal[];
}
```

**Security & Privacy Invariants**:
- `TopologyMemoryNamespace` carries metadata and optional aggregate counts only—never raw memory content or embeddings.
- `TopologyAgentNode` and `TopologyToolGroup` never include API keys, auth headers, vault paths, or credential aliases.
- All records are filtered strictly to `principal.tenantId` and non-system organization resources.
