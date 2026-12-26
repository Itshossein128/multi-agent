import type { EpisodeService, EpisodeExtractionInput, ProceduralService, EpisodeExtractionResult } from "../../../../src/memory/application";
import type { MemoryBackgroundJobs } from "../../../../src/memory/contracts";
import { MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph";
import {
  nowIso,
  uid,
  validateAgent,
  ContractViolationError,
  createResultEnvelope,
  diagnosticsFromValidation,
  extractDeliveryOutcome,
  migrateNodeContract,
  validateAgainstSchema,
  type AgentRecord,
  type AgentTestRequest,
  type ApprovalDecisionRequest,
  type NodeResultEnvelope,
  type Run,
  type RunCreateRequest,
  type RunEvent,
  type WorkflowDefinition,
  type ForkRunRequest,
  type ForkRunResponse,
  type RunCheckpointsResponse,
  extractRunForkLineage,
} from "@multi-agent/types";
import {
  BranchRoutingError,
  NodeOutcomeError,
  WorkflowStepLimitError,
  compileWorkflow,
  UnsupportedPhase4NodeError,
  type AgentExecutionEvent,
  type CompileOptions,
} from "../compiler/workflowCompiler";
import { InMemoryRunStore, type RunStoreContract } from "./runStore";
import type { MemoryAccessContext } from "../../../../src/memory/contracts";
import { canUseNamespace, runEpisodeNamespace, sameNamespace } from "../../../../src/memory/application/access";
import { AgentRuntime, AgentExecutionFailedError, mapAgentExecutionEvent, type TrustedCredentialPrincipal } from "../../../../src/agents/runtime";
import { ToolPolicyError, ToolRuntime } from "../../../../src/tools";
import { ExecutionTelemetry } from "../../../../src/observability/telemetry";
import { validateWorkflow } from "../compiler/validation";
import { runtimeGuardrailsFromEnvironment, type RuntimeGuardrails } from "./guardrails";
import { log } from "../logging";
import type { RequestPrincipal } from "../auth/principal";
import { ApprovalManager, type PausedContext } from "./approvalManager";
import { GraphRunner } from "./graphRunner";
import { extractStructuredResultEnvelope } from "./execUtils";
import { cloneCheckpointForRetry, cloneCheckpointForFork, assertCheckpointForkable, ForkCheckpointError, listForkableCheckpoints } from "./checkpointResume";
import { boundJsonValue, boundedBytesFromEnvironment } from "../../../../src/runtime/boundedValue";
import { redact } from "../adapters/langGraphEventAdapter";
import type { DurableMemoryJob, EnqueueMemoryJob } from "../../../../src/memory/infrastructure";
import { asyncLocalOrganizationScopeRunner, type OrganizationScopeRunner } from "../../../../src/studio/infrastructure/organizationJobScope";
import type { StudioPrincipal, StudioStore, StudioTask } from "../../../../src/studio/contracts";
import {
  OrganizationAccessRevokedError,
  ORGANIZATION_ACCESS_REVOKED,
  MEMORY_ACCESS_ORGANIZATION_MISMATCH,
  MemoryAccessOrganizationMismatchError,
  RunOrganizationAccess,
  assertMemoryAccessMatchesRun,
  deriveRunInitiatorKind,
} from "./runOrganizationAccess";
import { assertRunAccessTenant } from "./runAccessCheckpoint";
import { runDispatchContext } from "./runDispatchContext";
import { organizationStorage } from "../../../../src/studio/infrastructure/withOrganization";
import { runInOrganizationScope } from "../../../../src/studio/infrastructure/organizationJobScope";
import type { ConversationCoordinator } from "./conversation/conversationCoordinator";

interface DurableMemoryJobEnqueuer { enqueue(input: EnqueueMemoryJob): Promise<{ job: DurableMemoryJob; duplicate: boolean }>; }

function mapAgentEvents(event: AgentExecutionEvent, runId: string): RunEvent[] {
  return mapAgentExecutionEvent(event as Parameters<typeof mapAgentExecutionEvent>[0], runId);
}

function asCredentialPrincipal(principal?: RequestPrincipal): TrustedCredentialPrincipal | undefined {
  return principal ? { tenantId: principal.tenantId, principalId: principal.userId } : undefined;
}

import { randomUUID } from "node:crypto";

function configuredRunConcurrency(): number {
  const value = Number(process.env.WORKFLOW_MAX_CONCURRENT_RUNS ?? 4);
  return Number.isInteger(value) && value >= 1 && value <= 256 ? value : 4;
}

/**
 * Orchestrates run lifecycle: creation, execution, cancellation, retry,
 * and agent testing. Delegates approval handling to ApprovalManager and
 * graph streaming to GraphRunner.
 */
export class RunExecutor {
  public readonly instanceId: string;
  private readonly fallbackCheckpointer = new MemorySaver();
  private checkpointers = new Map<string, BaseCheckpointSaver>();
  private pausedContext = new Map<string, PausedContext>();
  private branchControllers = new Map<string, Map<string, AbortController>>();
  private pendingRequests = new Map<string, { request: RunCreateRequest; memoryAccess?: MemoryAccessContext; principal?: RequestPrincipal }>();
  private activeRuns = new Set<string>();
  private readonly maxConcurrentRuns = configuredRunConcurrency();
  private approvalManager: ApprovalManager;
  private graphRunner: GraphRunner;

  constructor(
    private readonly store: RunStoreContract = new InMemoryRunStore(),
    private readonly agentRuntime: Pick<AgentRuntime, "execute"> = new AgentRuntime(),
    private readonly checkpointer?: CompileOptions["checkpointer"],
    private readonly telemetry: ExecutionTelemetry = ExecutionTelemetry.disabled(),
    private readonly guardrails: RuntimeGuardrails = runtimeGuardrailsFromEnvironment(),
    private readonly toolRuntime?: Pick<ToolRuntime, "execute">,
    private readonly episodeService?: EpisodeService,
    private readonly proceduralService?: ProceduralService,
    private readonly memoryJobs?: MemoryBackgroundJobs,
    private readonly durableMemoryJobs?: DurableMemoryJobEnqueuer,
    private readonly organizationAccess?: RunOrganizationAccess,
    private readonly studioStore?: StudioStore,
    private readonly boardScope: OrganizationScopeRunner = asyncLocalOrganizationScopeRunner,
    private readonly conversationCoordinator?: ConversationCoordinator,
    private readonly workflowMemory?: CompileOptions["workflowMemory"],
  ) {
    this.instanceId = (this.store as any).instanceId ?? randomUUID();
    // Wire up the extracted managers with shared state.
    this.graphRunner = new GraphRunner(this.store, this.pausedContext, this.checkpointers, this.episodeService,
      (runId, input, access, result) => this.scheduleProceduralLearning(runId, input, access, result),
      (runId, input, access) => this.scheduleDurableEpisodicExtraction(runId, input, access));
    this.approvalManager = new ApprovalManager({
      store: this.store,
      workflowMemory: this.workflowMemory,
      checkpointers: this.checkpointers,
      pausedContext: this.pausedContext,
      branchControllers: this.branchControllers,
      agentRuntime: this.agentRuntime,
      toolRuntime: this.toolRuntime,
      guardrails: this.guardrails,
      credentialPrincipalForRun: (runId) => this.credentialPrincipalForRun(runId),
      appendAgentEvent: (runId, event) => this.appendAgentEvent(runId, event),
      runGraph: (runId, compiled, input, workflow, agents, memoryAccess, tools, stepBudget, skills) =>
        this.graphRunner.runGraph(runId, compiled, input, workflow, agents, this.approvalManager, memoryAccess, tools, stepBudget, this.store.signal(runId), this.branchControllers.get(runId), this.guardrails.recursionLimit, skills),
      signal: (runId) => this.store.signal(runId),
      fail: (runId, error) => this.fail(runId, error),
      assertRunAccess: (runId) => this.assertRunAccess(runId),
      studioStore: this.studioStore,
      studioPrincipalForRun: (runId) => this.boardPrincipalForRun(runId),
      conversationCoordinator: this.conversationCoordinator,
    });
  }

  getStore() { return this.store; }

  /**
   * Credential-lease / resume checkpoint (D-5): revalidates that the run still
   * exists, belongs to `tenantId` when one is requested, and that its
   * initiator still has organization access.
   */
  async assertRunAccess(runId: string, tenantId?: string): Promise<void> {
    const entry = this.store.get(runId);
    if (!entry) {
      throw new OrganizationAccessRevokedError("run_not_found", `run ${runId} is not known to this instance`);
    }
    assertRunAccessTenant(entry.run.tenantId, tenantId);
    if (this.organizationAccess) await this.organizationAccess.assertRunActive(entry.run);
  }

  private scheduleProceduralLearning(runId: string, input: EpisodeExtractionInput, access: import("../../../../src/memory/contracts").MemoryAccessContext, _episode: EpisodeExtractionResult): void {
    if (!this.proceduralService) return;
    this.store.markProceduralMemoryPending?.(runId);
    if (this.durableMemoryJobs) {
      void this.durableMemoryJobs.enqueue({
        kind: "procedural_learning", idempotencyKey: `procedural:${access.tenantId}:${input.namespace.scope}:${input.namespace.id}:${runId}:v1`,
        tenantId: access.tenantId, namespace: input.namespace, runId,
      }).then(({ job, duplicate }) => {
        log.info(duplicate ? "memory.job.idempotent_replay" : "memory.job.enqueued", { jobId: job.id, jobKind: job.kind, tenantId: access.tenantId, namespace: input.namespace.id, runId });
      }, () => {
        // The run has already produced its episode. Keep the failure visible;
        // a durable reconciliation deployment can safely resubmit by run id.
        this.store.setProceduralMemoryStatus?.(runId, "failed");
        log.warn("memory.job.failed", { jobKind: "procedural_learning", runId, reason: "durable_enqueue_failed" });
      });
      return;
    }
    const task = async () => {
      try {
        const result = await this.proceduralService!.learnFromAuthorizedEpisodes({ access, namespace: input.namespace, agentId: input.agentId });
        const failed = result.failed === true || result.reason === "persistence_failed";
        this.store.setProceduralMemoryStatus?.(runId, failed ? "failed" : "processed");
        log[failed ? "warn" : "info"]("memory.procedural.learned", { runId, namespace: input.namespace.id, created: result.created, reinforced: result.reinforced, skipped: result.skipped, reason: result.reason });
        if (failed) throw new Error(result.reason);
      } catch (error) {
        this.store.setProceduralMemoryStatus?.(runId, "failed");
        log.warn("memory.procedural.learning_failed", { runId, reason: "learning_operation_failed", error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    };
    if (!this.memoryJobs?.enqueue(task)) {
      this.store.setProceduralMemoryStatus?.(runId, "failed");
      log.warn("memory.procedural.learning_failed", { runId, reason: "queue_unavailable" });
    }
  }

  private async scheduleDurableEpisodicExtraction(runId: string, input: EpisodeExtractionInput, access: MemoryAccessContext): Promise<boolean> {
    if (!this.durableMemoryJobs) return false;
    this.store.markEpisodicMemoryPending?.(runId);
    try {
      const { job, duplicate } = await this.durableMemoryJobs.enqueue({
        kind: "episodic_extraction", idempotencyKey: `episodic:${runId}:v1`, tenantId: access.tenantId, namespace: input.namespace, runId,
      });
      log.info(duplicate ? "memory.job.idempotent_replay" : "memory.job.enqueued", { jobId: job.id, jobKind: job.kind, tenantId: access.tenantId, namespace: input.namespace.id, runId });
      return true;
    } catch (error) {
      this.store.setEpisodicMemoryStatus?.(runId, "failed");
      log.warn("memory.job.failed", { jobKind: "episodic_extraction", runId, reason: "durable_enqueue_failed", error: error instanceof Error ? error.message : String(error) });
      return true;
    }
  }

  private durableScope(job: DurableMemoryJob): MemoryAccessContext | undefined {
    const entry = job.runId ? this.store.get(job.runId) : undefined;
    const access = entry?.memoryAccess;
    const namespace = runEpisodeNamespace(access);
    if (!access || access.tenantId !== job.tenantId || !namespace || !sameNamespace(namespace, job.namespace)) return undefined;
    return { principalId: "memory-maintenance", tenantId: job.tenantId, readableNamespaces: [job.namespace], writableNamespaces: [job.namespace] };
  }

  /** Durable handler: re-load run state and validate its trusted captured scope. */
  async processDurableEpisodicJob(job: DurableMemoryJob): Promise<void> {
    return runInOrganizationScope({ organizationId: job.tenantId, source: "memory.job" }, async () => {
      const access = this.durableScope(job);
      if (!job.runId || !access) throw new Error("access validation failed for durable episodic job");
      const entry = this.store.get(job.runId)!;
      if (!this.episodeService || !["completed", "failed", "cancelled"].includes(entry.run.status)) throw new Error("unsupported episodic job state");
      await this.processTerminalEpisodicMemory(
        job.runId,
        { succeeded: entry.run.status === "completed", error: entry.run.error, cancelled: entry.run.status === "cancelled" },
        { skipDurableEnqueue: true },
      );
    });
  }

  /** Durable handler: procedures read authoritative episodes at execution time. */
  async processDurableProceduralJob(job: DurableMemoryJob): Promise<void> {
    return runInOrganizationScope({ organizationId: job.tenantId, source: "memory.job" }, async () => {
      const access = this.durableScope(job);
      if (!job.runId || !access || !this.proceduralService) throw new Error("access validation failed for durable procedural job");
      const entry = this.store.get(job.runId)!;
      const agentId = entry.agentsSnapshot?.[0]?.id ?? "unknown";
      const result = await this.proceduralService.learnFromAuthorizedEpisodes({ access, namespace: job.namespace, agentId });
      const failed = result.failed === true || result.reason === "persistence_failed";
      this.store.setProceduralMemoryStatus?.(job.runId, failed ? "failed" : "processed");
      if (failed) throw new Error(result.reason);
    });
  }

  private credentialPrincipalForRun(runId: string): TrustedCredentialPrincipal | undefined {
    const run = this.store.get(runId)?.run;
    return run?.tenantId && run.ownerId ? { tenantId: run.tenantId, principalId: run.ownerId } : undefined;
  }

  private boardPrincipalForRun(runId: string): StudioPrincipal | undefined {
    const principal = this.credentialPrincipalForRun(runId);
    return principal && { tenantId: principal.tenantId, userId: principal.principalId, principalKind: "service" };
  }

  private appendAgentEvent(runId: string, event: AgentExecutionEvent) {
    if (event.type === "node.loop_limit_reached") {
      const payload = (event.payload && typeof event.payload === "object" ? event.payload : {}) as Record<string, unknown>;
      void this.handleLoopLimitExceeded(runId, {
        taskId: payload.taskId as string | undefined,
        routeKey: payload.routeKey as string | undefined,
        iterations: payload.iteration as number | undefined,
        diagnostics: payload.diagnostics,
        reason: payload.reason as string | undefined,
      });
    }
    if ((event.type as string) === "audit.outcome_malformed") {
      const payload = (event.payload && typeof event.payload === "object" ? event.payload : {}) as Record<string, unknown>;
      void this.handleMalformedAuditOutcome(runId, {
        taskId: payload.taskId as string | undefined,
        reason: payload.reason as string | undefined,
      });
    }
    for (const runEvent of mapAgentEvents(event, runId)) {
      if (runEvent.nodeId && (runEvent.type === "node.started" || runEvent.type === "agent.started" || runEvent.type === "tool.started")) {
        this.store.update(runId, { currentNodeId: runEvent.nodeId });
      }
      this.store.append(runId, runEvent);
    }
  }

  /** Restore in-memory pause maps after a durable hydrate so waiting runs can resume. */
  restorePausedRun(runId: string, context: PausedContext, checkpointer: BaseCheckpointSaver) {
    this.pausedContext.set(runId, context);
    this.checkpointers.set(runId, checkpointer);
  }

  startAgentTest(request: AgentTestRequest, memoryAccess?: MemoryAccessContext, principal?: RequestPrincipal) {
    const errors = validateAgent(request.agent);
    if (request.agent.enabled === false) errors.push("Agent is disabled. Enable it before execution.");
    if (errors.length) throw new ContractViolationError("AGENT_CONFIGURATION_INVALID", errors.join(" "));
    const id = uid("run");
    const stamp = nowIso();
    const ownerId = principal?.userId;
    const tenantId = principal?.tenantId;
    assertMemoryAccessMatchesRun({ id, tenantId }, memoryAccess);
    const memoryOwnerId = ownerId ?? memoryAccess?.principalId;
    const memoryOwnerTenantId = tenantId ?? memoryAccess?.tenantId;
    this.store.create(
      { id, workflowId: `agent-test:${request.agent.id}`, status: "running", startedAt: stamp, input: request.input, metadata: { kind: "agent-test" }, ownerId, tenantId, initiatorKind: principal?.principalKind === "service" ? "service" : "user", serverInitiated: principal?.principalKind === "service" },
      memoryOwnerId && memoryOwnerTenantId ? { principalId: memoryOwnerId, tenantId: memoryOwnerTenantId } : undefined,
      undefined,
      principal,
      memoryAccess,
    );
    this.store.append(id, { id: uid("event"), runId: id, agentId: request.agent.id, type: "run.created", timestamp: stamp, sequence: 0, payload: {} });
    this.store.append(id, { id: uid("event"), runId: id, agentId: request.agent.id, type: "run.started", timestamp: stamp, sequence: 0, payload: {} });
    void this.inRunScope(id, () => this.executeAgentTest(id, request, memoryAccess, principal));
    return id;
  }

  private async executeAgentTest(runId: string, request: AgentTestRequest, memoryAccess?: MemoryAccessContext, principal?: RequestPrincipal) {
    try {
      await this.store.waitForPersistence?.(runId);
      if (this.store.hasExecutionLease && !await this.store.hasExecutionLease(runId)) return;
    } catch (error) {
      this.store.cancel(runId);
      log.error("run.persistence_unavailable_before_agent_test", { runId, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    try {
      await this.assertRunAccess(runId);
      let output: Record<string, unknown> = {};
      for await (const event of this.agentRuntime.execute({ agent: request.agent, input: request.input, runId, nodeId: `test:${request.agent.id}`, signal: this.store.signal(runId), memoryStore: new Map(), memoryAccess, credentialPrincipal: asCredentialPrincipal(principal), onBackgroundEvent: event => { this.appendAgentEvent(runId, event); } })) {
        this.appendAgentEvent(runId, event);
        if (event.type === "agent.completed") output = { content: (event.payload as { content?: unknown })?.content };
        if (event.type === "agent.failed") throw new Error((event.payload as { error?: string })?.error ?? "Agent failed");
      }
      this.store.signal(runId)?.throwIfAborted();
      const deliveryOutcome = extractDeliveryOutcome(extractStructuredResultEnvelope(output.content));
      const result = createResultEnvelope("success", { value: output, ...(deliveryOutcome ? { delivery: deliveryOutcome } : {}) });
      this.store.update(runId, { status: "completed", completedAt: nowIso(), output, result });
      this.store.append(runId, {
        id: uid("event"), runId, type: "run.completed", timestamp: nowIso(), sequence: 0,
        payload: { output, resultStatus: result.status, ...(deliveryOutcome ? { deliveryOutcome } : {}) },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cancelled = Boolean(this.store.signal(runId)?.aborted);
      const result = cancelled
        ? createResultEnvelope("blocked", { error: { code: "RUN_CANCELLED", message: "Agent test was cancelled.", retryable: false } })
        : classifyRunFailure(error);
      this.store.update(runId, { status: cancelled ? "cancelled" : "failed", completedAt: nowIso(), error: message, result });
      this.store.append(runId, { id: uid("event"), runId, type: cancelled ? "run.cancelled" : "run.failed", timestamp: nowIso(), sequence: 0, payload: { error: message, ...(cancelled ? { cancelled: true } : {}) } });
    }
  }

  getStepTrialDeps() {
    return {
      store: this.store,
      studioStore: this.studioStore,
      agentRuntime: this.agentRuntime,
      toolRuntime: this.toolRuntime,
      workflowMemory: this.workflowMemory,
    };
  }

  private resolveDurableCheckpointer(runId?: string): BaseCheckpointSaver | false {
    if (this.checkpointer === false) return false;
    if (runId && this.checkpointers.has(runId)) return this.checkpointers.get(runId)!;
    if (typeof this.checkpointer === "object" && this.checkpointer) return this.checkpointer;
    return this.fallbackCheckpointer;
  }

  start(
    request: RunCreateRequest,
    memoryAccess?: MemoryAccessContext,
    principal?: RequestPrincipal,
    options?: { deferExecution?: boolean; knownWorkspaceIds?: ReadonlySet<string> | string[] },
  ) {
    const issues = validateWorkflow(
      request.workflow,
      request.agents,
      options?.knownWorkspaceIds !== undefined
        ? { ...this.guardrails, knownWorkspaceIds: options.knownWorkspaceIds }
        : this.guardrails,
      request.tools,
      request.skills,
    );
    const errors = issues.filter(issue => issue.level === "error");
    if (errors.length) throw new ContractViolationError("WORKFLOW_CONFIGURATION_INVALID", errors.map(issue => `${issue.code}: ${issue.message}`).join(" "));
    this.assertRunInputContract(request);
    const ownerId = principal?.userId;
    const tenantId = principal?.tenantId;
    assertMemoryAccessMatchesRun({ tenantId }, memoryAccess);
    // A read-only workflow must not gain write access via terminal learning jobs.
    // Ignore unrelated registry entries when deciding which agents participate.
    if (memoryAccess) {
      const participants = new Set(request.workflow.nodes.flatMap(node => {
        if (node.type !== "agent" && node.type !== "dynamic_fanout") return [];
        const config = node.config as { agentId?: string; targetAgentId?: string };
        return [config.agentId ?? config.targetAgentId];
      }));
      const active = request.agents.filter(agent => participants.has(agent.id) &&
        agent.memory?.enabled && agent.memory.longTerm?.enabled);
      if (active.length && active.every(agent => agent.memory?.mode === "read")) {
        memoryAccess = { ...memoryAccess, writableNamespaces: [], episodicNamespace: undefined };
      }
    }
    if (memoryAccess && request.workflow.episodicMemoryScope === "organization") {
      const namespace = { scope: "organization" as const, id: memoryAccess.tenantId };
      if (canUseNamespace(namespace, memoryAccess) && canUseNamespace(namespace, memoryAccess, true)) {
        memoryAccess = { ...memoryAccess, episodicNamespace: namespace };
      }
    }
    const dispatch = runDispatchContext.getStore();
    const trustedDispatch = dispatch?.organizationId === tenantId ? dispatch : undefined;
    const metadata = { ...request.metadata };
    if (!trustedDispatch) {
      for (const key of ["initiatorKind", "triggerDispatchKey", "triggerEventId", "triggerEventType", "serverInitiated"]) delete metadata[key];
    }
    request = { ...request, metadata };
    const triggerDispatchKey = typeof request.metadata?.triggerDispatchKey === "string" ? request.metadata.triggerDispatchKey : undefined;
    if (triggerDispatchKey) {
      const existing = this.store.findByTriggerDispatchKey?.(triggerDispatchKey, tenantId);
      if (existing) {
        log.info("run.deduplicated_trigger_dispatch", { runId: existing.run.id, triggerDispatchKey });
        return existing.run.id;
      }
    }

    const id = uid("run"); const stamp = nowIso();
    const memoryOwnerId = ownerId ?? memoryAccess?.principalId;
    const memoryOwnerTenantId = tenantId ?? memoryAccess?.tenantId;
    // User-owned automation retains its owner's revocation boundary even though
    // dispatch itself is performed by a trusted background worker.
    const userOwnedDispatch = Boolean(trustedDispatch && principal?.principalKind === "user");
    const initiatorKind = userOwnedDispatch ? "user" : trustedDispatch?.kind ?? deriveRunInitiatorKind({ principalKind: principal?.principalKind });
    const lineage = extractRunForkLineage({ metadata: request.metadata ?? {} });
    const run: Run = {
      id,
      workflowId: request.workflow.id,
      taskId: request.taskId,
      status: "queued",
      startedAt: stamp,
      input: request.input ?? {},
      metadata: request.metadata ?? {},
      ownerId,
      tenantId,
      initiatorKind,
      serverInitiated: !userOwnedDispatch && Boolean(trustedDispatch || principal?.principalKind === "service"),
      ...(lineage ? {
        forkedFromRunId: lineage.forkedFromRunId,
        forkedFromCheckpointId: lineage.forkedFromCheckpointId,
        forkedAtNodeId: lineage.forkedAtNodeId,
      } : {}),
    };
    this.store.create(
      run,
      memoryOwnerId && memoryOwnerTenantId ? { principalId: memoryOwnerId, tenantId: memoryOwnerTenantId } : undefined,
      { workflow: request.workflow, agents: request.agents, tools: request.tools, skills: request.skills },
      principal,
      memoryAccess,
    );
    log.info("run.started", { runId: id, workflowId: request.workflow.id, taskId: request.taskId });
    this.store.append(id, { id: uid("event"), runId: id, type: "run.created", timestamp: stamp, sequence: 0, payload: { workflowId: request.workflow.id } });
    this.store.append(id, { id: uid("event"), runId: id, type: "run.started", timestamp: stamp, sequence: 0, payload: { workflowId: request.workflow.id } });
    this.branchControllers.set(id, new Map());
    this.pendingRequests.set(id, { request, memoryAccess, principal });
    if (!options?.deferExecution) this.pumpQueue();
    return id;
  }

  /** Requeue a durable `queued` run after a process restart. */
  resumeQueuedRun(runId: string, memoryAccess?: MemoryAccessContext) {
    const entry = this.store.get(runId);
    if (!entry || entry.run.status !== "queued") return false;
    const workflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const agents = this.store.getAgentSnapshot?.(runId) ?? entry.agentsSnapshot;
    const tools = this.store.getToolSnapshot?.(runId) ?? entry.toolsSnapshot;
    const skills = this.store.getSkillSnapshot?.(runId) ?? entry.skillsSnapshot;
    if (!workflow || !agents) return false;
    const access = memoryAccess ?? entry.memoryAccess;
    // A run may only be restored with a memory grant from its own organization.
    assertMemoryAccessMatchesRun(entry.run, access);
    this.pendingRequests.set(runId, {
      request: { workflow, agents, tools, skills, input: entry.run.input ?? {}, metadata: entry.run.metadata, taskId: entry.run.taskId },
      memoryAccess: access,
      principal: entry.run.ownerId && entry.run.tenantId ? { userId: entry.run.ownerId, tenantId: entry.run.tenantId } : undefined,
    });
    this.pumpQueue();
    return true;
  }

  /** Retry re-checks the initiator's organization access (D-5) before starting. */
  async retry(
    runId: string,
    memoryAccess?: MemoryAccessContext,
    overrides?: {
      workflow?: WorkflowDefinition;
      agents?: AgentRecord[];
      tools?: import("@multi-agent/types").ToolRecord[];
      skills?: import("@multi-agent/types").SkillRecord[];
      knownWorkspaceIds?: ReadonlySet<string> | string[];
      mode?: "resume" | "restart";
    },
  ) {
    const entry = this.store.get(runId);
    if (!entry) throw new Error("Run not found");
    const retryMode = overrides?.mode === "restart" ? "restart" : "resume";
    const restartableCompleted = retryMode === "restart" && entry.run.status === "completed";
    if (entry.run.status !== "failed" && entry.run.status !== "cancelled" && !restartableCompleted) {
      throw new Error("Only failed or cancelled runs can be retried");
    }
    assertMemoryAccessMatchesRun(entry.run, memoryAccess);
    if (this.organizationAccess) await this.organizationAccess.assertRunActive(entry.run);
    const workflow = overrides?.workflow ?? this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const agents = overrides?.agents ?? this.store.getAgentSnapshot?.(runId) ?? entry.agentsSnapshot;
    const tools = overrides?.tools ?? this.store.getToolSnapshot?.(runId) ?? entry.toolsSnapshot;
    const skills = overrides?.skills ?? this.store.getSkillSnapshot?.(runId) ?? entry.skillsSnapshot;
    // Empty agent snapshots are valid for tool/approval-only workflows.
    // Missing snapshots still fail closed; start() validates required agent links.
    if (!workflow || !agents) throw new Error("Run definition snapshot is not available for retry");
    const metadata: Record<string, unknown> = { ...entry.run.metadata, retriedFromRunId: runId };
    delete metadata.resumedFromCheckpointId;
    delete metadata.resumedAtNodes;
    delete metadata.resumedFromStep;
    if (retryMode === "restart") metadata.retryMode = "restart";
    else delete metadata.retryMode;
    return this.start(
      {
        workflow,
        agents,
        tools,
        skills,
        input: entry.run.input ?? {},
        metadata,
        taskId: entry.run.taskId,
      },
      memoryAccess,
      entry.run.ownerId && entry.run.tenantId ? { userId: entry.run.ownerId, tenantId: entry.run.tenantId } : undefined,
      overrides?.knownWorkspaceIds !== undefined ? { knownWorkspaceIds: overrides.knownWorkspaceIds } : undefined,
    );
  }

  async listCheckpoints(
    runId: string,
    liveWorkflow?: WorkflowDefinition,
  ): Promise<RunCheckpointsResponse> {
    const entry = this.store.get(runId);
    if (!entry) throw new Error("Run not found");
    const snapshotWorkflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const workflow = liveWorkflow ?? snapshotWorkflow;
    if (!workflow) {
      return { runId, forkEligible: false, ineligibleReason: "workflow_missing", checkpoints: [] };
    }
    const forkEligible = ["completed", "failed", "cancelled"].includes(entry.run.status);
    const checkpointer = this.resolveDurableCheckpointer(runId);
    if (!checkpointer) {
      return { runId, forkEligible: false, ineligibleReason: "checkpointer_unavailable", checkpoints: [] };
    }
    if (!forkEligible) {
      return { runId, forkEligible: false, ineligibleReason: "run_active", checkpoints: [] };
    }
    const agents = this.store.getAgentSnapshot?.(runId) ?? entry.agentsSnapshot ?? [];
    const tools = this.store.getToolSnapshot?.(runId) ?? entry.toolsSnapshot;
    const skills = this.store.getSkillSnapshot?.(runId) ?? entry.skillsSnapshot;
    let compiled;
    try {
      compiled = compileWorkflow(workflow, agents, {
        runId,
        runtime: this.agentRuntime,
        toolRuntime: this.toolRuntime,
        checkpointer,
        workflowId: workflow.id,
        tools,
        skills,
        workflowMemory: this.workflowMemory,
      });
    } catch {
      if (!snapshotWorkflow) {
        return { runId, forkEligible: true, checkpoints: [] };
      }
      compiled = compileWorkflow(snapshotWorkflow, agents, {
        runId,
        runtime: this.agentRuntime,
        toolRuntime: this.toolRuntime,
        checkpointer,
        workflowId: snapshotWorkflow.id,
        tools,
        skills,
        workflowMemory: this.workflowMemory,
      });
    }
    const maxBytes = boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);
    const checkpoints = await listForkableCheckpoints({
      checkpointer,
      sourceRunId: runId,
      liveWorkflow: workflow,
      snapshotWorkflow,
      compiledGraph: compiled.graph,
      redactPreview: (value) => boundJsonValue(redact(value), maxBytes),
    });
    return { runId, forkEligible: true, checkpoints };
  }

  async fork(
    runId: string,
    request: ForkRunRequest,
    overrides: {
      workflow: WorkflowDefinition;
      agents: AgentRecord[];
      tools?: import("@multi-agent/types").ToolRecord[];
      skills?: import("@multi-agent/types").SkillRecord[];
      knownWorkspaceIds?: ReadonlySet<string> | string[];
    },
    memoryAccess?: MemoryAccessContext,
    principal?: RequestPrincipal,
  ): Promise<ForkRunResponse> {
    const entry = this.store.get(runId);
    if (!entry) throw new Error("Run not found");
    if (!["completed", "failed", "cancelled"].includes(entry.run.status)) {
      throw new ForkCheckpointError("RUN_NOT_FORKABLE_STATUS", "Only completed, failed, or cancelled runs can be forked.", {
        reason: "RUN_NOT_FORKABLE_STATUS",
      });
    }
    assertMemoryAccessMatchesRun(entry.run, memoryAccess);
    if (this.organizationAccess) await this.organizationAccess.assertRunActive(entry.run);
    if (!request?.nodeId) throw new ForkCheckpointError("CHECKPOINT_MISSING", "nodeId is required.", {
      reason: "CHECKPOINT_MISSING",
      recoveryActions: ["restart_from_start", "test_this_step"],
    });
    const listed = await this.listCheckpoints(runId, overrides.workflow);
    if (!listed.forkEligible) {
      throw new ForkCheckpointError("CHECKPOINT_MISSING", "This run is not eligible for checkpoint forking.", {
        reason: listed.ineligibleReason ?? "CHECKPOINT_MISSING",
        recoveryActions: ["restart_from_start", "test_this_step"],
      });
    }
    const match = request.checkpointId
      ? listed.checkpoints.find((item) => item.checkpointId === request.checkpointId)
      : listed.checkpoints.filter((item) => item.nodeId === request.nodeId && (request.attempt ? item.attempt === request.attempt : true)).at(-1);
    if (!match) {
      throw new ForkCheckpointError("CHECKPOINT_MISSING", "No persisted checkpoint was found for this step.", {
        reason: "CHECKPOINT_MISSING",
        recoveryActions: ["restart_from_start", "test_this_step"],
      });
    }
    if (!match.compatible) {
      throw new ForkCheckpointError("WORKFLOW_TOPOLOGY_CHANGED", match.incompatibilityMessage ?? "The workflow topology changed around this fork boundary.", {
        reason: match.incompatibilityReason ?? "workflow_topology_changed",
        recoveryActions: ["restart_from_start", "test_this_step"],
      });
    }
    const snapshotWorkflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const checkpointer = this.resolveDurableCheckpointer(runId);
    if (!checkpointer) {
      throw new ForkCheckpointError("CHECKPOINT_EXPIRED", "Checkpoint storage is unavailable for this run.", {
        reason: "CHECKPOINT_EXPIRED",
        recoveryActions: ["restart_from_start", "test_this_step"],
      });
    }
    const resolvedSkills = overrides.skills ?? this.store.getSkillSnapshot?.(runId) ?? entry.skillsSnapshot;
    let inspect;
    try {
      inspect = compileWorkflow(overrides.workflow, overrides.agents, {
        runId,
        runtime: this.agentRuntime,
        toolRuntime: this.toolRuntime,
        checkpointer,
        workflowId: overrides.workflow.id,
        tools: overrides.tools,
        skills: resolvedSkills,
        workflowMemory: this.workflowMemory,
      });
    } catch (error) {
      throw new ForkCheckpointError("WORKFLOW_TOPOLOGY_CHANGED", error instanceof Error ? error.message : "The workflow topology changed around this fork boundary.", {
        reason: "workflow_topology_changed",
        recoveryActions: ["restart_from_start", "test_this_step"],
      });
    }
    await assertCheckpointForkable({
      checkpointer,
      sourceRunId: runId,
      checkpointId: match.checkpointId,
      nodeId: request.nodeId,
      attempt: request.attempt,
      liveWorkflow: overrides.workflow,
      snapshotWorkflow,
      compiledGraph: inspect.graph,
      entryPayloadOverride: request.entryPayloadOverride,
    });

    const lineage = {
      forkedFromRunId: runId,
      forkedFromCheckpointId: match.checkpointId,
      forkedAtNodeId: match.nodeId,
      forkedAtNodeLabel: match.nodeLabel,
      forkedAtAttempt: match.attempt,
      hasEntryOverride: request.entryPayloadOverride !== undefined,
    };
    const childRunId = this.start({
      workflow: overrides.workflow,
      agents: overrides.agents,
      tools: overrides.tools,
      skills: resolvedSkills,
      input: entry.run.input ?? {},
      taskId: entry.run.taskId,
      metadata: {
        ...lineage,
        forkCheckpointId: match.checkpointId,
        forkNodeId: match.nodeId,
        forkAttempt: match.attempt,
        ...(request.entryPayloadOverride !== undefined ? { forkEntryPayloadOverride: request.entryPayloadOverride } : {}),
      },
    }, memoryAccess, principal ?? (entry.run.ownerId && entry.run.tenantId ? { userId: entry.run.ownerId, tenantId: entry.run.tenantId } : undefined), {
      deferExecution: true,
      ...(overrides.knownWorkspaceIds !== undefined ? { knownWorkspaceIds: overrides.knownWorkspaceIds } : {}),
    });
    this.pumpQueue();
    return {
      runId: childRunId,
      lineage,
      preservedNodeIds: match.completedNodeIds,
      resumedAtNodes: [match.nodeId],
    };
  }

  /** Mark a run interrupted by restart as failed and run the optional episode hook. */
  recordRecoveredFailure(runId: string, message = "Run interrupted by server restart and cannot continue safely.") {
    const entry = this.store.get(runId);
    if (!entry || ["completed", "failed", "cancelled"].includes(entry.run.status)) {
      return false;
    }
    this.store.cancel(runId);
    const now = nowIso();
    const result = classifyRunFailure(new Error(message));
    this.store.update(runId, { status: "failed", completedAt: now, error: message, result });
    if (entry.memoryAccess) this.store.markEpisodicMemoryPending?.(runId);
    this.store.append(runId, { id: `recovery-${runId}`, runId, type: "run.failed", timestamp: now, sequence: 0, payload: { error: message } });
    void this.processTerminalEpisodicMemory(runId, { succeeded: false, error: message });
    return true;
  }

  /** Retry an episode whose durable status was pending/failed after restart. */
  retryPendingEpisodicMemory(runId: string) {
    const entry = this.store.get(runId);
    if (!entry || !entry.memoryAccess || !["completed", "failed", "cancelled"].includes(entry.run.status)) return false;
    void this.processTerminalEpisodicMemory(
      runId,
      {
        succeeded: entry.run.status === "completed",
        error: entry.run.error,
        cancelled: entry.run.status === "cancelled",
      },
      { skipDurableEnqueue: true },
    );
    return true;
  }

  /** Retry durable procedural learning after a restart or queue failure. */
  retryPendingProceduralMemory(runId: string) {
    const entry = this.store.get(runId);
    const access = entry?.memoryAccess;
    const namespace = runEpisodeNamespace(access);
    const agentId = (this.store.getAgentSnapshot?.(runId) ?? entry?.agentsSnapshot)?.[0]?.id;
    if (!entry || !access || !namespace || !agentId || !this.proceduralService || !["completed", "failed", "cancelled"].includes(entry.run.status)) return false;
    this.scheduleProceduralLearning(runId, {
      runId,
      workflowId: entry.run.workflowId,
      nodeId: "recovery",
      agentId,
      task: entry.run.input,
      output: entry.run.output,
      succeeded: entry.run.status === "completed",
      error: entry.run.error,
      startedAt: entry.run.startedAt,
      completedAt: entry.run.completedAt,
      namespace,
    }, access, { created: false, reason: "recovery" });
    return true;
  }

  cancel(runId: string) {
    const entry = this.store.get(runId);
    if (!entry) return false;
    if (["completed", "failed", "cancelled"].includes(entry.run.status)) return false;
    if (this.pendingRequests.has(runId)) {
      this.pendingRequests.delete(runId);
      this.branchControllers.delete(runId);
      const error = "Run was cancelled while queued.";
      this.store.update(runId, {
        status: "cancelled",
        completedAt: nowIso(),
        error,
        result: createResultEnvelope("blocked", { error: { code: "RUN_CANCELLED", message: error, retryable: false } }),
      });
      if (entry.memoryAccess) this.store.markEpisodicMemoryPending?.(runId);
      this.store.append(runId, { id: uid("event"), runId, type: "run.cancelled", timestamp: nowIso(), sequence: 0, payload: { cancelled: true, error } });
      this.store.cancel(runId);
      if (this.episodeService) {
        void this.processTerminalEpisodicMemory(runId, { succeeded: false, error, cancelled: true });
      }
      return true;
    }
    if (entry.run.status === "waiting_for_human") {
      this.cancelPendingApprovals(runId);
      this.pausedContext.delete(runId);
      this.checkpointers.delete(runId);
      this.branchControllers.delete(runId);
      this.store.setPausedContext?.(runId, null);
      const error = "Run was cancelled while waiting for a human.";
      this.store.update(runId, {
        status: "cancelled",
        completedAt: nowIso(),
        error,
        result: createResultEnvelope("blocked", { error: { code: "RUN_CANCELLED", message: error, retryable: false } }),
      });
      if (entry.memoryAccess) this.store.markEpisodicMemoryPending?.(runId);
      this.store.append(runId, { id: uid("event"), runId, type: "run.cancelled", timestamp: nowIso(), sequence: 0, payload: { cancelled: true, error } });
      if (this.episodeService) {
        void this.processTerminalEpisodicMemory(runId, { succeeded: false, error, cancelled: true });
      }
      return true;
    }
    // Abort any in-process listener first.
    this.store.cancel(runId);
    // Active local execution observes the abort and terminalizes via fail().
    if (this.activeRuns.has(runId)) return true;
    // Post-restart zombies have no listener. Only force-terminalize when this
    // instance owns the lease or the lease has already expired (orphan).
    if (!this.isLocallyOwnedOrOrphaned(entry.run)) return false;
    this.finalizeCancelledRun(runId, "Run was cancelled.");
    return true;
  }

  /** True when this instance may safely mutate a run that is not locally executing. */
  private isLocallyOwnedOrOrphaned(run: Run): boolean {
    const owner = run.executionOwnerId;
    if (!owner || owner === this.instanceId) return true;
    const lease = run.executionLeaseExpiresAt;
    if (!lease) return true;
    return Date.parse(lease) <= Date.now();
  }

  private finalizeCancelledRun(runId: string, message: string) {
    const entry = this.store.get(runId);
    if (!entry || ["completed", "failed", "cancelled"].includes(entry.run.status)) return;
    this.pausedContext.delete(runId);
    this.checkpointers.delete(runId);
    this.branchControllers.delete(runId);
    this.store.setPausedContext?.(runId, null);
    const result = createResultEnvelope("blocked", { error: { code: "RUN_CANCELLED", message, retryable: false } });
    this.store.update(runId, { status: "cancelled", completedAt: nowIso(), error: message, result });
    if (entry.memoryAccess) this.store.markEpisodicMemoryPending?.(runId);
    this.store.append(runId, {
      id: uid("event"), runId, type: "run.cancelled", timestamp: nowIso(), sequence: 0,
      payload: { cancelled: true, error: message },
    });
    log.info("run.cancelled", {
      runId,
      workflowId: entry.run.workflowId,
      taskId: entry.run.taskId,
      orphaned: true,
    });
    if (this.episodeService) {
      void this.processTerminalEpisodicMemory(runId, { succeeded: false, error: message, cancelled: true });
    }
  }

  /** Cancel one named conditional branch without aborting the whole run. */
  cancelBranch(runId: string, branchKey: string): boolean {
    const normalized = branchKey.trim();
    if (!normalized || normalized.length > 128 || /[\r\n\0]/.test(normalized)) return false;
    const entry = this.store.get(runId);
    if (!entry || ["completed", "failed", "cancelled"].includes(entry.run.status)) return false;
    const workflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const configuredBranches = (workflow?.nodes ?? [])
      .filter(node => node.type === "condition")
      .flatMap(node => {
        const branches = (node.config as { branches?: unknown }).branches;
        return Array.isArray(branches) ? branches : [];
      })
      .map(branch => branch && typeof branch === "object" ? (branch as { key?: unknown }).key : undefined)
      .filter((key): key is string => typeof key === "string" && Boolean(key.trim()));
    const edgeBranches = (workflow?.edges ?? [])
      .filter(edge => edge.kind === "conditional")
      .map(edge => edge.branchKey)
      .filter((key): key is string => typeof key === "string" && Boolean(key.trim()));
    const knownBranches = new Set([...configuredBranches, ...edgeBranches].map(key => key.trim()));
    if (!knownBranches.has(normalized)) return false;
    let controllers = this.branchControllers.get(runId);
    if (!controllers) {
      controllers = new Map();
      this.branchControllers.set(runId, controllers);
    }
    let controller = controllers.get(normalized);
    if (!controller) {
      controller = new AbortController();
      controllers.set(normalized, controller);
    }
    if (controller.signal.aborted) return false;
    controller.abort();
    this.store.append(runId, {
      id: uid("event"), runId, type: "branch.cancelled", timestamp: nowIso(), sequence: 0,
      payload: { branchKey: normalized },
    });
    return true;
  }

  /** Whether pause maps still allow a safe in-process resume for this run. */
  isRunResumable(runId: string): boolean {
    return this.pausedContext.has(runId) && this.checkpointers.has(runId);
  }

  /** Test/ops helper: drop in-memory pause maps so resume is no longer safe. */
  dropPausedState(runId: string): void {
    this.pausedContext.delete(runId);
    this.checkpointers.delete(runId);
  }

  /** Delegate approval resolution to ApprovalManager. */
  resolveApproval(
    runId: string,
    approvalId: string,
    decision: ApprovalDecisionRequest & { reviewerId?: string; reviewerRole?: string; decisionNotes?: string },
  ) {
    const tenantId = this.store.get(runId)?.run.tenantId;
    const approval = this.store.getApproval(runId, approvalId);
    // ApprovalManager starts an asynchronous continuation; detach it too.
    return organizationStorage.run(tenantId ? Object.freeze({ organizationId: tenantId, principalKind: "service" as const, source: "run.approval" }) : undefined,
      () => {
        const result = this.approvalManager.resolveApproval(runId, approvalId, decision);
        if (approval && typeof approval.context?.gateId === "string" && decision.decision === "rejected" && !result.idempotentReplay) {
          this.recordRejectedGate(runId, approval, {
            reviewerId: decision.reviewerId,
            reviewerRole: decision.reviewerRole,
            notes: decision.decisionNotes ?? decision.response,
          });
        }
        return result;
      });
  }

  /**
   * Approve a pending approval gate on a run and resume workflow execution.
   */
  approveRun(runId: string, options: { reviewerId?: string; reviewerRole?: string; notes?: string } = {}) {
    const approvals = this.store.listApprovals(runId);
    const pending = approvals.find((a) => a.status === "requested");
    if (!pending) throw new Error(`No pending approval request found for run "${runId}".`);
    return this.resolveApproval(runId, pending.id, {
      decision: "approved",
      response: options.notes ?? "Approved by human reviewer",
      ...(options.reviewerId ? { reviewerId: options.reviewerId } : {}),
      ...(options.reviewerRole ? { reviewerRole: options.reviewerRole } : {}),
      ...(options.notes ? { decisionNotes: options.notes } : {}),
    } as ApprovalDecisionRequest);
  }

  /**
   * Reject a pending approval gate on a run, halting downstream remediation,
   * transitioning any associated Studio task to paused, and recording audit notes.
   */
  rejectRun(runId: string, options: { reviewerId?: string; reviewerRole?: string; notes?: string } = {}) {
    const approvals = this.store.listApprovals(runId);
    const pending = approvals.find((a) => a.status === "requested");
    if (!pending) throw new Error(`No pending approval request found for run "${runId}".`);

    return this.resolveApproval(runId, pending.id, {
      decision: "rejected",
      response: options.notes ?? "Rejected by human reviewer",
      ...(options.reviewerId ? { reviewerId: options.reviewerId } : {}),
      ...(options.reviewerRole ? { reviewerRole: options.reviewerRole } : {}),
      ...(options.notes ? { decisionNotes: options.notes } : {}),
    } as ApprovalDecisionRequest);
  }

  private recordRejectedGate(
    runId: string,
    approval: { id: string; nodeId: string },
    options: { reviewerId?: string; reviewerRole?: string; notes?: string },
  ) {
    const runRecord = this.store.get(runId)?.run;
    const taskId = ((runRecord as unknown as Record<string, unknown>)?.taskId
      || ((runRecord?.input as unknown) as Record<string, unknown>)?.taskId
      || (this.pendingRequests.get(runId)?.request.input as Record<string, unknown>)?.taskId) as string | undefined;

    const boardPrincipal = this.boardPrincipalForRun(runId);
    if (this.studioStore && taskId && boardPrincipal) {
      void (async () => {
        try {
          await this.boardScope({ organizationId: boardPrincipal.tenantId, source: "run.approval_rejected" }, async () => {
            const exists = await this.saveTaskWithRetry(taskId, boardPrincipal, (task) =>
              task.status !== "paused" || !task.paused
                ? { ...task, status: "paused", paused: true, updatedAt: nowIso() }
                : null,
            );
            if (!exists) return;
            await this.studioStore!.saveComment({
              id: uid("comment"),
              taskId,
              tenantId: boardPrincipal.tenantId,
              authorId: options.reviewerId ?? "system",
              authorType: "system",
              content: `Human Approval Gate: Run was rejected${options.reviewerId ? ` by ${options.reviewerId}` : ""}${options.reviewerRole ? ` (${options.reviewerRole})` : ""}.${options.notes ? ` Reason: ${options.notes}` : ""}`,
              mentions: [],
              createdAt: nowIso(),
              updatedAt: nowIso(),
              metadata: {
                runId,
                event: "human_approval.rejected",
                decision: "rejected",
                reviewerId: options.reviewerId,
                reviewerRole: options.reviewerRole,
                notes: options.notes,
              },
            }, boardPrincipal);
          });
        } catch (err) {
          log.warn("Failed to update task on approval rejection clean-halt", {
            runId,
            taskId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
    }

    this.store.append(runId, {
      id: uid("event"),
      runId,
      type: "human_approval.rejection_halt",
      nodeId: approval.nodeId,
      timestamp: nowIso(),
      sequence: 0,
      payload: {
        approvalId: approval.id,
        decision: "rejected",
        reviewerId: options.reviewerId,
        reviewerRole: options.reviewerRole,
        notes: options.notes,
        taskId,
      },
    });
  }

  /**
   * Handle recursion loop limit exhaustion by pausing the associated Studio task
   * and logging diagnostic comments.
   */
  async handleLoopLimitExceeded(runId: string, options: {
    taskId?: string;
    routeKey?: string;
    iterations?: number;
    diagnostics?: unknown;
    reason?: string;
  } = {}): Promise<void> {
    const runRecord = this.store.get(runId)?.run;
    const effectiveTaskId = options.taskId
      || ((runRecord as unknown as Record<string, unknown>)?.taskId
      || ((runRecord?.input as unknown) as Record<string, unknown>)?.taskId
      || (this.pendingRequests.get(runId)?.request.input as Record<string, unknown>)?.taskId) as string | undefined;

    const iterations = options.iterations ?? 3;
    const routeKey = options.routeKey ?? "qa_verify->implement_spec";
    const commentContent = options.reason ??
      `Remediation recursion limit (${iterations}) exceeded for route "${routeKey}". Manual intervention required.`;

    const boardPrincipal = this.boardPrincipalForRun(runId);
    if (this.studioStore && effectiveTaskId && boardPrincipal) {
      try {
        await this.boardScope({ organizationId: boardPrincipal.tenantId, source: "run.loop_limit_exceeded" }, async () => {
          const exists = await this.saveTaskWithRetry(effectiveTaskId, boardPrincipal, (task) =>
            task.status !== "paused" || !task.paused
              ? { ...task, status: "paused", paused: true, updatedAt: nowIso() }
              : null,
          );
          if (!exists) return;
          await this.studioStore!.saveComment({
            id: uid("comment"),
            taskId: effectiveTaskId,
            tenantId: boardPrincipal.tenantId,
            authorId: "system",
            authorType: "system",
            content: commentContent,
            mentions: [],
            createdAt: nowIso(),
            updatedAt: nowIso(),
            metadata: {
              runId,
              event: "loop_limit_exceeded",
              routeKey,
              iterations,
              diagnostics: options.diagnostics,
            },
          }, boardPrincipal);
        });
      } catch (err) {
        log.warn("Failed to update task on loop limit exceeded", {
          runId,
          taskId: effectiveTaskId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Flag a Studio task for human review when an auditor outcome cannot be trusted.
   * Does not append a board comment, so a bad payload cannot overwrite human notes.
   */
  async handleMalformedAuditOutcome(runId: string, options: { taskId?: string; reason?: string } = {}): Promise<void> {
    const runRecord = this.store.get(runId)?.run;
    const effectiveTaskId = options.taskId
      || ((runRecord as unknown as Record<string, unknown>)?.taskId
      || ((runRecord?.input as unknown) as Record<string, unknown>)?.taskId
      || (this.pendingRequests.get(runId)?.request.input as Record<string, unknown>)?.taskId) as string | undefined;
    const boardPrincipal = this.boardPrincipalForRun(runId);
    if (!this.studioStore || !effectiveTaskId || !boardPrincipal) return;
    try {
      await this.boardScope({ organizationId: boardPrincipal.tenantId, source: "run.audit_outcome_malformed" }, async () => {
        await this.saveTaskWithRetry(effectiveTaskId, boardPrincipal, (task) => ({
          ...task,
          description: task.description,
          status: "in_review",
          paused: true,
          updatedAt: nowIso(),
          metadata: {
            ...(task.metadata ?? {}),
            humanReviewReason: options.reason ?? "malformed_audit_outcome",
          },
        }));
      });
    } catch (err) {
      log.warn("Failed to flag task for human review after a malformed audit outcome", {
        runId,
        taskId: effectiveTaskId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async saveTaskWithRetry(
    taskId: string,
    principal: StudioPrincipal,
    apply: (task: StudioTask) => StudioTask | null,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const task = await this.studioStore!.getTask(taskId, principal);
      if (!task) return false;
      const next = apply(task);
      if (!next) return true;
      try {
        await this.studioStore!.saveTask(next, principal, {
          ...(task.revision ? { expectedRevision: task.revision } : {}),
          expectedUpdatedAt: task.updatedAt,
        });
        return true;
      } catch (err) {
        if (err instanceof Error && err.message === "BOARD_CONFLICT" && attempt < 2) {
          continue;
        }
        throw err;
      }
    }
    return true;
  }

  /** Delegate approval timer rearming to ApprovalManager. */
  rearmApprovalTimers(runId: string) {
    this.approvalManager.rearmApprovalTimers(runId);
  }

  private async execute(runId: string, request: RunCreateRequest, memoryAccess?: MemoryAccessContext, principal?: RequestPrincipal) {
    if (this.telemetry.enabled) {
      const traceId = await this.telemetry.traceIdForRun(runId);
      this.store.update(runId, { metadata: { ...(this.store.get(runId)?.run.metadata ?? {}), observability: { provider: "langfuse", traceId } } });
    }
    return this.telemetry.withWorkflow({ runId, workflowId: request.workflow.id, taskId: request.taskId, input: request.input }, () => this.executeWorkflow(runId, request, memoryAccess, principal));
  }

  private inRunScope<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const tenantId = this.store.get(runId)?.run.tenantId;
    return tenantId ? runInOrganizationScope({ organizationId: tenantId, source: "run.execution" }, fn) : fn();
  }

  private pumpQueue() {
    while (this.activeRuns.size < this.maxConcurrentRuns) {
      const next = this.pendingRequests.keys().next().value as string | undefined;
      if (!next) return;
      const pending = this.pendingRequests.get(next);
      if (!pending) continue;
      this.pendingRequests.delete(next);
      this.activeRuns.add(next);
      void this.inRunScope(next, () => this.execute(next, pending.request, pending.memoryAccess, pending.principal))
        .finally(() => { this.activeRuns.delete(next); this.pumpQueue(); });
    }
  }

  private async executeWorkflow(runId: string, request: RunCreateRequest, memoryAccess?: MemoryAccessContext, principal?: RequestPrincipal) {
    const triggerDispatchKey = typeof request.metadata?.triggerDispatchKey === "string" ? request.metadata.triggerDispatchKey : undefined;
    if (triggerDispatchKey) {
      if (typeof this.store.findDurableRunIdByTriggerDispatchKey === "function") {
        const durableRunId = await this.store.findDurableRunIdByTriggerDispatchKey(triggerDispatchKey, principal?.tenantId);
        if (durableRunId && durableRunId !== runId) {
          log.info("run.suppressed_duplicate_execution_durable_found", { runId, durableRunId, triggerDispatchKey });
          this.store.cancel(runId);
          return;
        }
      }
    }

    try {
      const persistenceResult = await this.store.waitForPersistence?.(runId);
      if (this.store.hasExecutionLease && !await this.store.hasExecutionLease(runId)) return;
      if (persistenceResult?.duplicate) {
        log.info("run.suppressed_duplicate_execution", { runId, triggerDispatchKey });
        this.store.cancel(runId);
        return;
      }
    } catch (error) {
      this.store.cancel(runId);
      log.error("run.persistence_unavailable_before_execution", { runId, error: error instanceof Error ? error.message : String(error) });
      return;
    }

    const entry = this.store.get(runId);
    if (!entry || entry.run.status === "failed" || entry.run.status === "cancelled" || this.store.signal(runId)?.aborted) {
      log.info("run.execution_skipped", { runId, status: entry?.run?.status });
      return;
    }

    // Execution checkpoints (US3 / D-5 / INV-3 / INV-6):
    //  - the memory grant must belong to the run's organization, and
    //  - the initiator must still have organization access, or the run stops
    //    with ORGANIZATION_ACCESS_REVOKED before any credential/memory use.
    try {
      assertMemoryAccessMatchesRun(entry.run, memoryAccess ?? entry.memoryAccess);
      if (this.organizationAccess) {
        await this.organizationAccess.assertRunActive(entry.run);
        const context = await this.organizationAccess.resolveStartContext(entry.run);
        const patch: Partial<Run> = {};
        const initiatorKind = entry.run.initiatorKind ?? context.initiatorKind;
        if (entry.run.initiatorKind !== initiatorKind) patch.initiatorKind = initiatorKind;
        if (entry.run.membershipVersionAtStart === undefined && context.membershipVersionAtStart !== undefined) {
          patch.membershipVersionAtStart = context.membershipVersionAtStart;
        }
        if (Object.keys(patch).length > 0) this.store.update(runId, patch);
      }
    } catch (error) {
      this.fail(runId, error);
      return;
    }

    this.store.update(runId, { status: "running" });
    const timeout = setTimeout(() => this.store.cancel(runId), this.guardrails.maxRunDurationMs);
    const checkpointer: CompileOptions["checkpointer"] =
      this.checkpointer === false
        ? false
        : typeof this.checkpointer === "object"
          ? this.checkpointer
          : this.fallbackCheckpointer;
    const stepBudget = { count: 0 };
    if (checkpointer && typeof checkpointer === "object") {
      this.checkpointers.set(runId, checkpointer);
    }
    if (!this.branchControllers.has(runId)) this.branchControllers.set(runId, new Map());
    try {
      const compileOptionsBase = {
        workflowMemory: this.workflowMemory,
        runId,
        runtime: this.agentRuntime,
        toolRuntime: this.toolRuntime,
        checkpointer,
        memoryAccess,
        credentialPrincipal: asCredentialPrincipal(principal),
        signal: this.store.signal(runId),
        workflowId: request.workflow.id,
        tools: request.tools,
        skills: request.skills,
        ...(this.studioStore && principal ? { studioStore: this.studioStore } : {}),
        ...(request.taskId ? { taskId: request.taskId } : {}),
        stepBudget,
        guardrails: {
          maxWorkflowSteps: this.guardrails.maxWorkflowSteps,
          maxConcurrentBranches: this.guardrails.maxConcurrentBranches,
          maxNodeRetryAttempts: this.guardrails.maxNodeRetryAttempts,
          maxNodeRetryBackoffMs: this.guardrails.maxNodeRetryBackoffMs,
          maxNodes: this.guardrails.maxNodes,
          maxEdges: this.guardrails.maxEdges,
          maxBranches: this.guardrails.maxBranches,
          supportedToolCategories: this.guardrails.supportedToolCategories,
          allowToolSideEffects: this.guardrails.allowToolSideEffects,
          knownWorkflowIds: this.guardrails.knownWorkflowIds,
          resolveWorkflowDefinition: this.guardrails.resolveWorkflowDefinition,
        },
        branchSignals: this.branchControllers.get(runId),
        onAgentEvent: (event: Parameters<NonNullable<CompileOptions["onAgentEvent"]>>[0]) => {
          this.appendAgentEvent(runId, event);
        },
        conversationCoordinator: this.conversationCoordinator,
      } satisfies CompileOptions;
      const compiled = compileWorkflow(request.workflow, request.agents, {
        ...compileOptionsBase,
        ...(this.studioStore && principal
          ? {
              subgraphRunner: (await import("../compiler/subgraphRunner")).createStudioSubgraphRunner({
                studioStore: this.studioStore,
                principal: { userId: principal.userId, tenantId: principal.tenantId },
                agents: request.agents,
                tools: request.tools,
                skills: request.skills,
                baseOptions: compileOptionsBase,
              }),
            }
          : {}),
      });

      const retriedFromRunId =
        typeof request.metadata?.retriedFromRunId === "string"
          ? request.metadata.retriedFromRunId
          : undefined;
      const forkedFromRunId =
        typeof request.metadata?.forkedFromRunId === "string"
          ? request.metadata.forkedFromRunId
          : undefined;
      const retryMode = request.metadata?.retryMode === "restart" ? "restart" : "resume";
      let graphInput: unknown = { input: request.input ?? {}, output: {}, memory: {}, workingMemory: {} };

      if (forkedFromRunId && checkpointer && typeof checkpointer === "object") {
        const snapshotWorkflow = this.store.getWorkflowSnapshot?.(forkedFromRunId) ?? this.store.get(forkedFromRunId)?.workflowSnapshot;
        const resume = await cloneCheckpointForFork({
          checkpointer,
          sourceRunId: forkedFromRunId,
          targetRunId: runId,
          checkpointId: typeof request.metadata?.forkedFromCheckpointId === "string" ? request.metadata.forkedFromCheckpointId : undefined,
          nodeId: typeof request.metadata?.forkedAtNodeId === "string" ? request.metadata.forkedAtNodeId : "",
          attempt: typeof request.metadata?.forkedAtAttempt === "number" ? request.metadata.forkedAtAttempt : undefined,
          liveWorkflow: request.workflow,
          snapshotWorkflow,
          compiledGraph: compiled.graph,
          entryPayloadOverride: request.metadata?.forkEntryPayloadOverride,
        });
        stepBudget.count = resume.priorStepCount;
        graphInput = null;
        const stamp = nowIso();
        const currentMeta = this.store.get(runId)?.run.metadata ?? request.metadata ?? {};
        this.store.update(runId, {
          metadata: {
            ...currentMeta,
            resumedFromCheckpointId: resume.checkpointId,
            resumedAtNodes: resume.nextNodes,
            resumedFromStep: resume.priorStepCount,
          },
        });
        this.store.append(runId, {
          id: uid("event"),
          runId,
          type: "run.resumed",
          nodeId: resume.nextNodes[0],
          timestamp: stamp,
          sequence: 0,
          payload: {
            forkedFromRunId,
            checkpointId: resume.checkpointId,
            resumedAtNodes: resume.nextNodes,
            preservedNodeCount: Object.keys(resume.completedNodeOutcomes).length,
          },
        });
        const completedSet = new Set(Object.keys(resume.completedNodeOutcomes));
        const nextSet = new Set(resume.nextNodes);
        for (const [nodeId, outcome] of Object.entries(resume.completedNodeOutcomes)) {
          this.store.append(runId, {
            id: uid("event"),
            runId,
            type: "node.completed",
            nodeId,
            timestamp: stamp,
            sequence: 0,
            payload: {
              resumedFromCheckpoint: true,
              forkedFromRunId,
              outcome,
            },
          });
        }
        const seenEdges = new Set<string>();
        const sourceEvents = this.store.events(forkedFromRunId);
        for (const event of sourceEvents) {
          if (event.type !== "edge.traversed") continue;
          const edgeId = typeof event.payload.edgeId === "string" ? event.payload.edgeId : undefined;
          const source = typeof event.payload.source === "string" ? event.payload.source : event.nodeId;
          const target = typeof event.payload.target === "string" ? event.payload.target : undefined;
          if (!edgeId || !source || !target || seenEdges.has(edgeId)) continue;
          if (completedSet.has(source) && (completedSet.has(target) || nextSet.has(target))) {
            seenEdges.add(edgeId);
            this.store.append(runId, {
              id: uid("event"),
              runId,
              type: "edge.traversed",
              nodeId: source,
              timestamp: stamp,
              sequence: 0,
              payload: {
                ...event.payload,
                resumedFromCheckpoint: true,
              },
            });
          }
        }
      } else if (retriedFromRunId && retryMode !== "restart" && checkpointer && typeof checkpointer === "object") {
        const resume = await cloneCheckpointForRetry({
          checkpointer,
          sourceRunId: retriedFromRunId,
          targetRunId: runId,
          workflow: request.workflow,
          compiledGraph: compiled.graph,
          sourceErrorCode: this.store.get(retriedFromRunId)?.run.result?.error?.code,
        });
        if (resume.resumed) {
          stepBudget.count = resume.priorStepCount;
          graphInput = null;
          const stamp = nowIso();
          const currentMeta = this.store.get(runId)?.run.metadata ?? request.metadata ?? {};
          this.store.update(runId, {
            metadata: {
              ...currentMeta,
              resumedFromCheckpointId: resume.checkpointId,
              resumedAtNodes: resume.nextNodes,
              resumedFromStep: resume.priorStepCount,
            },
          });
          this.store.append(runId, {
            id: uid("event"),
            runId,
            type: "run.resumed",
            nodeId: resume.nextNodes[0],
            timestamp: stamp,
            sequence: 0,
            payload: {
              retriedFromRunId,
              checkpointId: resume.checkpointId,
              resumedAtNodes: resume.nextNodes,
              preservedNodeCount: Object.keys(resume.completedNodeOutcomes).length,
            },
          });
          // Replay lightweight completion markers & traversed edges from the checkpoint so the
          // live canvas immediately shows prior completed stages before resuming at the failed node.
          const completedSet = new Set(Object.keys(resume.completedNodeOutcomes));
          const nextSet = new Set(resume.nextNodes);
          for (const [nodeId, outcome] of Object.entries(resume.completedNodeOutcomes)) {
            this.store.append(runId, {
              id: uid("event"),
              runId,
              type: "node.completed",
              nodeId,
              timestamp: stamp,
              sequence: 0,
              payload: {
                resumedFromCheckpoint: true,
                retriedFromRunId,
                outcome,
              },
            });
          }
          const seenEdges = new Set<string>();
          const sourceEvents = this.store.events(retriedFromRunId);
          for (const event of sourceEvents) {
            if (event.type !== "edge.traversed") continue;
            const edgeId = typeof event.payload.edgeId === "string" ? event.payload.edgeId : undefined;
            const source = typeof event.payload.source === "string" ? event.payload.source : event.nodeId;
            const target = typeof event.payload.target === "string" ? event.payload.target : undefined;
            if (!edgeId || !source || !target || seenEdges.has(edgeId)) continue;
            if (completedSet.has(source) && (completedSet.has(target) || nextSet.has(target))) {
              seenEdges.add(edgeId);
              this.store.append(runId, {
                id: uid("event"),
                runId,
                type: "edge.traversed",
                nodeId: source,
                timestamp: stamp,
                sequence: 0,
                payload: {
                  ...event.payload,
                  resumedFromCheckpoint: true,
                },
              });
            }
          }
          log.info("run.resumed_from_checkpoint", {
            runId,
            retriedFromRunId,
            checkpointId: resume.checkpointId,
            nextNodes: resume.nextNodes.join(","),
            preservedNodes: completedSet.size,
          });
        } else {
          log.info("run.retry_checkpoint_fallback", {
            runId,
            retriedFromRunId,
            reason: resume.reason,
            ...(resume.error ? { error: resume.error } : {}),
          });
        }
      }

      // `memory` is workflow/shared execution state; `workingMemory` is the
      // separate run-scoped knowledge channel. Both start empty for a fresh run
      // or are hydrated from the cloned checkpoint when resuming a retry (`graphInput === null`).
      await this.graphRunner.runGraph(runId, compiled, graphInput, request.workflow, request.agents, this.approvalManager, memoryAccess, request.tools, stepBudget, this.store.signal(runId), this.branchControllers.get(runId), this.guardrails.recursionLimit, request.skills);
    } catch (error) { this.fail(runId, error); } finally { clearTimeout(timeout); }
  }

  private cancelPendingApprovals(runId: string) {
    for (const approval of this.store.listApprovals(runId)) {
      if (approval.status !== "requested") continue;
      this.store.clearApprovalTimer(runId, approval.id);
      this.store.updateApproval(runId, approval.id, { status: "cancelled", resolvedAt: nowIso() });
    }
  }

  private fail(runId: string, error: unknown) {
    this.cancelPendingApprovals(runId);
    const message = error instanceof Error ? error.message : String(error);
    const unsupported = error instanceof UnsupportedPhase4NodeError;
    if (unsupported) this.store.append(runId, { id: uid("event"), runId, type: "node.failed", timestamp: nowIso(), nodeId: error.nodeId, sequence: 0, payload: { error: message } });
    this.pausedContext.delete(runId);
    this.checkpointers.delete(runId);
    this.branchControllers.delete(runId);
    this.store.setPausedContext?.(runId, null);
    const cancelled = Boolean(this.store.signal(runId)?.aborted);
    const result = cancelled
      ? createResultEnvelope("blocked", { error: { code: "RUN_CANCELLED", message: "Run was cancelled.", retryable: false } })
      : classifyRunFailure(error);
    this.store.update(runId, { status: cancelled ? "cancelled" : "failed", completedAt: nowIso(), error: message, result });
    if (this.store.get(runId)?.memoryAccess) this.store.markEpisodicMemoryPending?.(runId);
    this.store.append(runId, {
      id: uid("event"), runId, type: cancelled ? "run.cancelled" : "run.failed", timestamp: nowIso(), sequence: 0,
      payload: {
        error: message,
        ...(cancelled ? { cancelled: true } : {}),
        resultStatus: result.status,
        ...(result.error ? { code: result.error.code } : {}),
      },
    });
    const logPayload = { runId, workflowId: this.store.get(runId)?.run.workflowId, taskId: this.store.get(runId)?.run.taskId, error: message, resultStatus: result.status, ...(result.error ? { code: result.error.code } : {}) };
    if (cancelled) log.info("run.cancelled", logPayload);
    else log.error("run.failed", logPayload);

    if (this.episodeService) {
      void this.processTerminalEpisodicMemory(runId, { succeeded: false, error: message, cancelled });
    }
  }

  /**
   * Server-authoritative run input contract: schema + payload bounds are
   * enforced before any execution happens, regardless of what the client
   * validated in the browser.
   */

  private async processTerminalEpisodicMemory(
    runId: string,
    opts: { succeeded: boolean; error?: string; cancelled?: boolean },
    executionOpts?: { skipDurableEnqueue?: boolean },
  ) {
    if (!this.episodeService) return;
    try {
      const entry = this.store.get(runId);
      if (!entry) return;
      const memoryAccess = entry.memoryAccess;
      const namespace = runEpisodeNamespace(memoryAccess);
      if (!memoryAccess || !namespace) return;
      const workflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
      const agents = this.store.getAgentSnapshot?.(runId) ?? entry.agentsSnapshot;
      const outputNodeId = workflow?.nodes.find((node) => node.type === "output")?.id ?? "unknown";
      const primaryAgentId = agents?.[0]?.id ?? "unknown";

      let handoffs: Record<string, unknown> | undefined;
      let workingMemory: Record<string, unknown> | undefined;
      if (this.checkpointer) {
        try {
          const state = await (this.checkpointer as any).get({ configurable: { thread_id: runId } });
          if (state?.values) {
            handoffs = state.values.handoffs;
            workingMemory = state.values.workingMemory;
          }
        } catch {
          /* ignore checkpointer read errors for optional memory */
        }
      }

      const input: EpisodeExtractionInput = {
        runId,
        workflowId: entry.run.workflowId,
        nodeId: outputNodeId,
        agentId: primaryAgentId,
        task: entry.run.input,
        output: entry.run.output,
        succeeded: opts.succeeded,
        error: opts.error,
        handoffs,
        workingMemory,
        startedAt: entry.run.startedAt,
        completedAt: entry.run.completedAt,
        approvals: entry.approvals?.map(a => ({ decision: a.status })),
        namespace,
      };

      if (this.durableMemoryJobs && !executionOpts?.skipDurableEnqueue) {
        await this.scheduleDurableEpisodicExtraction(runId, input, memoryAccess);
        return;
      }

      const result = await this.episodeService.processRun(input, memoryAccess);
      this.store.setEpisodicMemoryStatus?.(runId, result.reason === "persistence_failed" || result.reason === "extraction_failed" ? "failed" : "processed");
      log.info("memory.episodic.extracted", { runId, created: result.created, reason: result.reason, memoryId: result.memoryId });
      if (result.reason !== "persistence_failed" && result.reason !== "extraction_failed") this.scheduleProceduralLearning(runId, input, memoryAccess, result);
    } catch (err) {
      this.store.setEpisodicMemoryStatus?.(runId, "failed");
      log.warn("memory.episodic.extraction_failed", { runId, error: err instanceof Error ? err.message : String(err) });
    }
  }

  private assertRunInputContract(request: RunCreateRequest) {
    const inputNode = request.workflow.nodes.find((node) => node.type === "input");
    const contract = migrateNodeContract(inputNode?.contract);
    if (!contract) return;
    const input = request.input ?? {};
    if (contract.inputSchema) {
      const validation = validateAgainstSchema(contract.inputSchema, input);
      if (!validation.valid) {
        throw new ContractViolationError("INPUT_CONTRACT_VIOLATION", "Run input does not match the workflow input contract", {
          nodeId: inputNode?.id,
          diagnostics: diagnosticsFromValidation(validation),
        });
      }
    }
    if (contract.maxPayloadBytes !== undefined) {
      const bytes = Buffer.byteLength(JSON.stringify(input) ?? "", "utf8");
      if (bytes > contract.maxPayloadBytes) {
        throw new ContractViolationError("PAYLOAD_TOO_LARGE", `Run input of ${bytes} bytes exceeds the declared ${contract.maxPayloadBytes}-byte bound`, {
          nodeId: inputNode?.id,
          diagnostics: [{ code: "PAYLOAD_TOO_LARGE", message: "Run input exceeded declared byte bound", path: "$" }],
        });
      }
    }
  }
}

/**
 * Map an execution error to the deterministic result taxonomy so validation
 * failures, operational failures, policy rejections, blocked execution, and
 * unknown/ambiguous outcomes stay distinguishable in persisted run state.
 */
export function classifyRunFailure(error: unknown): NodeResultEnvelope {
  if (error instanceof NodeOutcomeError) return error.envelope;
  if (error instanceof ContractViolationError) return error.envelope;
  if (error instanceof BranchRoutingError) return error.envelope;
  if (error instanceof OrganizationAccessRevokedError || (error as { code?: string } | null)?.code === ORGANIZATION_ACCESS_REVOKED) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    return createResultEnvelope("blocked", {
      error: { code: ORGANIZATION_ACCESS_REVOKED, message: message || "Run stopped: organization access revoked", retryable: false },
    });
  }
  if (error instanceof MemoryAccessOrganizationMismatchError || (error as { code?: string } | null)?.code === MEMORY_ACCESS_ORGANIZATION_MISMATCH) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    return createResultEnvelope("blocked", {
      error: { code: MEMORY_ACCESS_ORGANIZATION_MISMATCH, message, retryable: false },
    });
  }
  if (error instanceof ToolPolicyError) {
    return createResultEnvelope("policy_rejected", {
      error: { code: "TOOL_POLICY_REJECTED", message: (error.message || "Tool execution was rejected by server policy").slice(0, 300), retryable: false },
    });
  }
  if (error instanceof WorkflowStepLimitError) {
    return createResultEnvelope("blocked", {
      error: { code: "WORKFLOW_STEP_LIMIT", message: `Workflow exceeded the server-owned ${error.limit}-step execution limit`, retryable: false },
    });
  }
  if (error instanceof AgentExecutionFailedError) {
    const limitExceeded =
      error.code === "AGENT_TOOL_LIMIT_EXCEEDED" ||
      /AGENT_TOOL_LIMIT_EXCEEDED/.test(error.message || "");
    if (limitExceeded) {
      return createResultEnvelope("failed", {
        error: {
          code: "AGENT_TOOL_LIMIT_EXCEEDED",
          message: (error.message || "Agent exceeded max tool steps").slice(0, 300),
          retryable: false,
        },
      });
    }
    return createResultEnvelope("failed", {
      error: { code: "AGENT_EXECUTION_FAILED", message: (error.message || "Agent execution failed").slice(0, 300), retryable: true },
    });
  }
  const name = error instanceof Error ? error.name : "";
  if (name === "AbortError") {
    return createResultEnvelope("blocked", { error: { code: "RUN_CANCELLED", message: "Execution was cancelled.", retryable: false } });
  }
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  return createResultEnvelope("failed", { error: { code: "RUN_EXECUTION_FAILED", message: message || "Run execution failed", retryable: true } });
}
