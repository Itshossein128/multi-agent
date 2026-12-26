import type { AgentRecord, ApprovalRequest, NodeResultEnvelope, Run, RunEvent, RunStatus, SkillRecord, WorkflowDefinition } from "@multi-agent/types";
import type { MemoryAccessContext } from "../../../../../src/memory/contracts";
import type { RequestPrincipal } from "../../auth/principal";

type Listener = (event: RunEvent) => void;

export interface MemoryOwner { principalId: string; tenantId: string }

export interface RunEntry {
  run: Run;
  events: RunEvent[];
  listeners: Set<Listener>;
  abort: AbortController;
  memoryOwner?: MemoryOwner;
  /** Trusted, server-resolved namespaces captured at run creation. */
  memoryAccess?: MemoryAccessContext;
  episodicMemoryStatus?: "pending" | "processed" | "failed";
  proceduralMemoryStatus?: "pending" | "processed" | "failed";
  approvals: ApprovalRequest[];
  approvalTimers: Map<string, NodeJS.Timeout>;
  workflowSnapshot?: WorkflowDefinition;
  agentsSnapshot?: AgentRecord[];
  toolsSnapshot?: import("@multi-agent/types").ToolRecord[];
  skillsSnapshot?: SkillRecord[];
  pausedContext?: { workflow: WorkflowDefinition; agents: AgentRecord[]; tools?: import("@multi-agent/types").ToolRecord[]; skills?: SkillRecord[]; memoryAccess?: MemoryAccessContext; stepBudget?: { count: number }; pendingHuman?: { nodeId: string; envelope: NodeResultEnvelope } };
}

export interface RunListFilters {
  agentId?: string;
  workflowId?: string;
  taskId?: string;
  status?: RunStatus;
  from?: string;
  to?: string;
}

export interface RunStoreContract {
  purgeTenantRuns?(tenantId: string): void | Promise<void>;
  create(
    run: Run,
    memoryOwner?: MemoryOwner,
    snapshots?: { workflow?: WorkflowDefinition; agents?: AgentRecord[]; tools?: import("@multi-agent/types").ToolRecord[]; skills?: SkillRecord[] },
    principal?: RequestPrincipal,
    memoryAccess?: MemoryAccessContext,
  ): Run;
  getMemoryOwner(runId: string): MemoryOwner | undefined;
  get(runId: string): RunEntry | undefined;
  list(filters?: string | RunListFilters, principal?: RequestPrincipal): Run[];
  append(runId: string, event: RunEvent): RunEvent | undefined;
  update(runId: string, patch: Partial<Run>): Run | undefined;
  events(runId: string, after?: number): RunEvent[];
  subscribe(runId: string, listener: Listener): () => void;
  cancel(runId: string): boolean;
  signal(runId: string): AbortSignal | undefined;
  addApproval(runId: string, approval: ApprovalRequest, timeoutSeconds?: number): void;
  getApproval(runId: string, approvalId: string): ApprovalRequest | undefined;
  listApprovals(runId: string): ApprovalRequest[];
  updateApproval(runId: string, approvalId: string, patch: Partial<ApprovalRequest>): ApprovalRequest | undefined;
  setApprovalTimer(runId: string, approvalId: string, timer: NodeJS.Timeout): void;
  clearApprovalTimer(runId: string, approvalId: string): void;
  setPausedContext?(runId: string, context: RunEntry["pausedContext"] | null): void;
  getPausedContext?(runId: string): RunEntry["pausedContext"] | undefined;
  getWorkflowSnapshot?(runId: string): WorkflowDefinition | undefined;
  getAgentSnapshot?(runId: string): AgentRecord[] | undefined;
  getToolSnapshot?(runId: string): import("@multi-agent/types").ToolRecord[] | undefined;
  getSkillSnapshot?(runId: string): SkillRecord[] | undefined;
  markEpisodicMemoryPending?(runId: string): void;
  setEpisodicMemoryStatus?(runId: string, status: "processed" | "failed"): void;
  markProceduralMemoryPending?(runId: string): void;
  setProceduralMemoryStatus?(runId: string, status: "processed" | "failed"): void;
  /** Throws when a durable adapter has entered a persistence-failure state. */
  assertHealthy?(): void;
  hasExecutionLease?(runId: string): Promise<boolean>;
  hydrate?(): Promise<void>;
  flush?(): Promise<void>;
  findByTriggerDispatchKey?(key: string, tenantId?: string): RunEntry | undefined;
  findDurableRunIdByTriggerDispatchKey?(key: string, tenantId?: string): Promise<string | null>;
  waitForPersistence?(runId: string): Promise<{ success: boolean; duplicate?: boolean }>;
  claimOrphanedRuns?(options?: {
    ownerId?: string;
    leaseDurationMs?: number;
    statuses?: RunStatus[];
  }): Promise<Array<{ id: string; status: RunStatus }>>;
  renewActiveLeases?(): Promise<string[]>;
  close?(): void;
}
