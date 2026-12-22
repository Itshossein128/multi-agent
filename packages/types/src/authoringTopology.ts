/**
 * Shared contracts for Feature 029:
 * - Inline Agent Authoring Drawer (Shared Impact Summary)
 * - Natural-Language Workflow Architect ("Describe -> Scaffold")
 * - Visual Organization & System Capability Topology Map
 */

import type {
  AgentBackend,
  AgentExecutionMode,
  AgentRecord,
  WorkflowArchetypeCategory,
  WorkflowDefinition,
} from "./index";
import type { ToolRecord } from "./toolConfiguration";

// ─── 1. Agent Impact Summary ─────────────────────────────────────────────────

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

// ─── 2. Natural-Language Workflow Architect ──────────────────────────────────

export type WorkflowArchitectMode = "auto" | "deterministic";

export interface WorkflowArchitectSynthesizeRequest {
  prompt: string;
  name?: string;
  preferredArchetype?: WorkflowArchetypeCategory | "auto";
  mode?: WorkflowArchitectMode;
  generatorAgentId?: string;
}

export interface WorkflowArchitectGeneratorCandidate {
  agentId: string;
  name: string;
  provider: string;
  model: string;
}

export interface WorkflowArchitectCapabilities {
  modelSynthesisAvailable: boolean;
  defaultGenerator?: {
    agentId: string;
    provider: string;
    model: string;
  };
  availableGenerators: WorkflowArchitectGeneratorCandidate[];
}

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

export interface WorkflowArchitectModelDisclosure {
  usedModel: boolean;
  provider?: string;
  model?: string;
  generatorAgentId?: string;
  fallbackReason?: string;
}

export interface WorkflowScaffoldValidationIssue {
  code: string;
  level: "error" | "warning" | "info";
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface WorkflowScaffoldValidationSummary {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: WorkflowScaffoldValidationIssue[];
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

export type CommittedRoleBinding =
  | { roleKey: string; nodeIds?: string[]; mode: "existing"; agentId: string }
  | { roleKey: string; nodeIds?: string[]; mode: "create"; agent: Omit<ProposedAgentSpec, "roleKey"> };

export interface WorkflowArchitectCommitRequest {
  name: string;
  workflow: WorkflowDefinition;
  roleBindings: CommittedRoleBinding[];
}

export interface WorkflowArchitectCommitResponse {
  workflow: WorkflowDefinition;
  createdAgents: AgentRecord[];
}

// ─── 3. Organization & System Capability Topology ────────────────────────────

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

export type OrganizationReportingRole = "ceo" | "manager" | "member";
export type OrganizationGoalStatus = "proposed" | "active" | "completed" | "cancelled";

export interface OrganizationTopologyResponse {
  organizationId: string;
  agents: TopologyAgentNode[];
  reportingLines: Array<{
    agentId: string;
    managerAgentId: string | null;
    role: OrganizationReportingRole;
  }>;
  goals: Array<{
    id: string;
    title: string;
    description: string;
    status: OrganizationGoalStatus;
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
