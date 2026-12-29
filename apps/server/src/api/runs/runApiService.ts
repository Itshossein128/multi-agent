import { assertNoCredentials, createResultEnvelope, extractDeliveryOutcome, migrateAgentRecord, nowIso, validateAgent, type ApprovalDecision, type AgentRecord, type AgentTestRequest, type ForkRunRequest, type RunCreateRequest, type RunStatus, type StepTrialRequest, type WorkflowDefinition } from "@multi-agent/types";
import type { StudioStore } from "../../../../../src/studio/contracts";
import { type MemoryAccessResolver, deriveMemoryAccessFromPrincipal } from "../../memory/access";
import type { RequestPrincipal } from "../../auth/principal";
import type { PrincipalResolver } from "../../auth/authorization";
import type { RunExecutor } from "../../runtime/runExecutor";
import { replayRunEvents } from "../../runtime/replay";
import { redact } from "../../adapters/langGraphEventAdapter";
import { ApiError, CodedApiError } from "../shared/http";
import { executeStepTrial, getRecentStepInput } from "../../runtime/stepTrialService";
import { ForkCheckpointError } from "../../runtime/checkpointResume";
import { boundJsonValue, boundedBytesFromEnvironment } from "../../../../../src/runtime/boundedValue";
import { buildClarificationPackage, fingerprintAnswers, recoverPendingApprovalClarification, validateClarificationAnswers } from "../clarification";
import { assertApprovalDecisionAuthorized, extractGateAuthorization } from "./approvalAuthorization";

export interface RunListQuery {
  agentId?: string;
  workflowId?: string;
  taskId?: string;
  status?: RunStatus;
  from?: string;
  to?: string;
}

export class RunApiService {
  constructor(
    private readonly executor: RunExecutor,
    private readonly resolveMemoryAccess: MemoryAccessResolver,
    private readonly studioStore: StudioStore | undefined,
    private readonly resolvePrincipal: PrincipalResolver,
  ) {}

  get store() { return this.executor.getStore(); }

  async principalFor(request: Request): Promise<RequestPrincipal | null> {
    const principal = await this.resolvePrincipal(request);
    if (principal) return principal;
    const access = await this.resolveMemoryAccess(request);
    return access?.principalId && access.tenantId ? { userId: access.principalId, tenantId: access.tenantId } : null;
  }

  canAccess(principal: RequestPrincipal | undefined, runId: string, readOnly = false): boolean {
    if (!principal) return false;
    const entry = this.store.get(runId);
    if (!entry) return false;
    const ownerId = entry.run.ownerId ?? entry.memoryOwner?.principalId;
    const tenantId = entry.run.tenantId ?? entry.memoryOwner?.tenantId;
    return Boolean(ownerId && tenantId && (ownerId === principal.userId || (readOnly && principal.permissions?.includes("runs.read_all"))) && tenantId === principal.tenantId);
  }

  list(query: RunListQuery, principal?: RequestPrincipal) {
    if (!principal) return [];
    return this.store.list(query, principal).map((run) => {
      const delivery = run.result?.delivery ?? (run.status === "completed" ? extractDeliveryOutcome(run.output) : undefined);
      const result = run.result ?? (delivery ? createResultEnvelope("success") : undefined);
      const slimResult = result ? { ...result, value: undefined, ...(delivery ? { delivery } : {}) } : undefined;
      return {
        ...run,
        input: undefined,
        output: undefined,
        ...(slimResult ? { result: redact(slimResult) } : {}),
        error: redact(run.error),
        metadata: redact(run.metadata),
      };
    });
  }

  async startAgentTest(body: AgentTestRequest, request: Request, principal?: RequestPrincipal) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    if (!body.agent || !body.input || typeof body.input !== "object" || Array.isArray(body.input)) throw new ApiError(400, "agent and sample input object are required");
    assertNoCredentials(body.agent);
    const errors = validateAgent(body.agent);
    if (errors.length) throw new ApiError(400, errors.join(" "));
    const authoritativeAgent = await this.authoritativeAgent(body.agent.id, principal) ?? migrateAgentRecord(body.agent);
    const needsMemory = this.hasLongTermMemory([authoritativeAgent]);
    let access = needsMemory ? await this.resolveMemoryAccess(request) : null;
    const isBearerMemoryToken = Boolean(request.headers.get("Authorization")?.startsWith("Bearer "));
    if (needsMemory && principal && !isBearerMemoryToken) {
      const derived = deriveMemoryAccessFromPrincipal(principal, { agentId: authoritativeAgent.id });
      access = access ? this.mergeDerivedNamespaces(access, derived, { keepAgentId: true }) : derived;
    }
    if (needsMemory && !access) throw new ApiError(401, "Authenticated memory access is required for this agent.");
    const runId = this.executor.startAgentTest({ agent: authoritativeAgent, input: body.input }, access ?? undefined, principal);
    await this.store.waitForPersistence?.(runId);
    return runId;
  }

  async startRun(body: Partial<RunCreateRequest>, request: Request | undefined, principal?: RequestPrincipal) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    if (!body.workflow || !Array.isArray(body.workflow.nodes) || !Array.isArray(body.workflow.edges) || !Array.isArray(body.agents)) {
      throw new ApiError(400, "workflow, agents, nodes, and edges are required");
    }
    const workflow = await this.authoritativeWorkflow(body.workflow.id, principal) ?? body.workflow;
    const requestedAgents = this.studioStore
      ? [...new Set([
          ...workflow.nodes
            .filter((node) => node.type === "agent" || node.type === "dynamic_fanout" || node.type === "tool")
            .map((node) => {
              const cfg = node.config as { agentId?: string | null; targetAgentId?: string | null };
              return cfg.agentId ?? cfg.targetAgentId;
            })
            .filter((id): id is string => Boolean(id)),
          ...body.agents.map((agent) => agent.id),
        ])]
      : body.agents.map((agent) => agent.id);
    const agents = this.studioStore
      ? await Promise.all(requestedAgents.map(async (id) => (await this.authoritativeAgent(id, principal))!))
      : body.agents.map(migrateAgentRecord);
    assertNoCredentials({ workflow: body.workflow, agents: body.agents, tools: body.tools ?? [] });
    if (body.metadata && typeof body.metadata === "object") {
      const metadata = { ...body.metadata };
      for (const key of ["forkedFromRunId", "forkedFromCheckpointId", "forkedAtNodeId", "forkedAtNodeLabel", "forkedAtAttempt", "hasEntryOverride", "forkCheckpointId", "forkNodeId", "forkAttempt", "forkEntryPayloadOverride"]) {
        delete metadata[key];
      }
      body = { ...body, metadata };
    }
    const needsMemory = this.hasLongTermMemory(agents);
    // Background dispatch derives grants from the freshly authorized user.
    let access = needsMemory && request ? await this.resolveMemoryAccess(request) : null;
    const isBearerMemoryToken = Boolean(request?.headers.get("Authorization")?.startsWith("Bearer "));
    if (needsMemory && principal && !isBearerMemoryToken) {
      let merged = access
        ? this.mergeDerivedNamespaces(access, deriveMemoryAccessFromPrincipal(principal, { workflowId: workflow.id }))
        : deriveMemoryAccessFromPrincipal(principal, { workflowId: workflow.id });
      for (const agent of agents) {
        if (agent?.id) {
          merged = this.mergeDerivedNamespaces(merged, deriveMemoryAccessFromPrincipal(principal, { agentId: agent.id }));
        }
      }
      access = merged;
    }
    if (needsMemory && !access) throw new ApiError(401, "Authenticated memory access is required for this workflow.");
    const tools = this.studioStore ? await this.studioStore.listTools(principal) : (body.tools ?? []);
    const skills = this.studioStore ? await this.studioStore.listSkills(principal) : (body.skills ?? []);
    const knownWorkspaceIds = this.studioStore
      ? new Set((await this.studioStore.listWorkspaces(principal)).map((ws) => ws.id))
      : undefined;
    const runId = this.executor.start(
      { ...(body as RunCreateRequest), workflow, agents, tools, skills },
      access ?? undefined,
      principal,
      knownWorkspaceIds ? { knownWorkspaceIds } : undefined,
    );
    await this.store.waitForPersistence?.(runId);
    return runId;
  }

  definition(runId: string) {
    const entry = this.requireRun(runId);
    const workflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    if (!workflow) throw new ApiError(404, "Run definition snapshot not available");
    return { workflow, agents: entry.agentsSnapshot ?? [], tools: entry.toolsSnapshot ?? [] };
  }

  async approvals(runId: string, principal?: RequestPrincipal | null) {
    const entry = this.requireRun(runId);
    // These hints must respect the outer run-write gate as well as approval
    // roles. Undefined permission claims retain legacy router behavior.
    const canWriteRun = Boolean(principal && this.canAccess(principal, runId, false)
      && (principal.permissions === undefined || principal.permissions.includes("runs.execute")));
    return Promise.all(this.store.listApprovals(runId).map(async approval => {
      if (approval.status === "requested" && ["completed", "failed", "cancelled"].includes(entry.run.status)) {
        return { ...approval, status: "cancelled" as const, metadata: { ...approval.metadata, canDecide: false, viewerAllowedDecisions: [] } };
      }
      const viewerAllowedDecisions: ApprovalDecision[] = [];
      if (canWriteRun && approval.status === "requested") {
        for (const decision of extractGateAuthorization(approval).allowedDecisions) {
          try {
            await assertApprovalDecisionAuthorized({ studioStore: this.studioStore, principal, tenantId: entry.run.tenantId, approval, decision });
            viewerAllowedDecisions.push(decision);
          } catch (error) {
            if (!(error instanceof ApiError) || ![400, 401, 403].includes(error.status)) throw error;
          }
        }
      }
      // Per-viewer display capabilities are response-only. Always overwrite
      // stored/untrusted hints; write authorization never consumes these fields.
      const recoveredClarification = recoverPendingApprovalClarification(approval);
      const context = recoveredClarification?.questions.length
        ? { ...approval.context, purpose: "clarification" }
        : approval.context;
      return { ...approval, context, metadata: { ...approval.metadata, canDecide: viewerAllowedDecisions.length > 0, viewerAllowedDecisions } };
    }));
  }

  async resolveApproval(
    runId: string,
    approvalId: string,
    body: { decision?: string; response?: string; reviewerId?: string; reviewerRole?: string },
    principal?: RequestPrincipal | null,
  ) {
    this.requireRun(runId);
    if (body.decision !== "approved" && body.decision !== "rejected" && body.decision !== "needs_clarification") {
      throw new ApiError(400, "decision must be 'approved', 'rejected', or 'needs_clarification'");
    }
    const authorized = await this.authorizeApprovalDecision(runId, approvalId, body.decision, principal, body.reviewerRole);
    this.executor.resolveApproval(runId, approvalId, {
      decision: body.decision,
      response: body.response,
      reviewerId: authorized.reviewerId,
      reviewerRole: authorized.reviewerRole,
    } as Parameters<RunExecutor["resolveApproval"]>[2]);
  }

  async approve(
    runId: string,
    body: { reviewerId?: string; reviewerRole?: string; notes?: string } = {},
    principal?: RequestPrincipal | null,
  ) {
    this.requireRun(runId);
    const pending = this.store.listApprovals(runId).find((approval) => approval.status === "requested");
    if (!pending) throw new ApiError(409, `No pending approval request found for run "${runId}".`);
    const authorized = await this.authorizeApprovalDecision(runId, pending.id, "approved", principal, body.reviewerRole);
    return this.executor.approveRun(runId, {
      ...body,
      reviewerId: authorized.reviewerId,
      reviewerRole: String(authorized.reviewerRole),
    });
  }

  async reject(
    runId: string,
    body: { reviewerId?: string; reviewerRole?: string; notes?: string } = {},
    principal?: RequestPrincipal | null,
  ) {
    this.requireRun(runId);
    const pending = this.store.listApprovals(runId).find((approval) => approval.status === "requested");
    if (!pending) throw new ApiError(409, `No pending approval request found for run "${runId}".`);
    const authorized = await this.authorizeApprovalDecision(runId, pending.id, "rejected", principal, body.reviewerRole);
    return this.executor.rejectRun(runId, {
      ...body,
      reviewerId: authorized.reviewerId,
      reviewerRole: String(authorized.reviewerRole),
    });
  }

  history(runId: string, agentId?: string) {
    this.requireRun(runId);
    const events = this.store.events(runId);
    const nodes = new Set(events.filter((event) => event.agentId === agentId).map((event) => event.nodeId).filter(Boolean));
    return events.filter((event) => !agentId || event.agentId === agentId || (!event.agentId && event.nodeId && nodes.has(event.nodeId)));
  }

  replay(runId: string) {
    this.requireRun(runId);
    return replayRunEvents(runId, this.store.events(runId));
  }

  get(runId: string) { return redact(this.requireRun(runId).run); }

  cancel(runId: string) {
    this.requireRun(runId);
    this.executor.cancel(runId);
    return { runId, status: "cancelling" };
  }

  cancelBranch(runId: string, branchKey: string) {
    this.requireRun(runId);
    if (!branchKey.trim() || branchKey.length > 128 || /[\r\n\0]/.test(branchKey)) {
      throw new ApiError(400, "Invalid branch key.");
    }
    if (!this.executor.cancelBranch(runId, branchKey)) {
      throw new ApiError(409, "Branch is not active or was already cancelled.");
    }
    return { runId, branchKey, status: "cancelling" };
  }

  async retry(
    runId: string,
    request: Request,
    principal?: RequestPrincipal,
    options?: { mode?: "resume" | "restart" },
  ) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    const entry = this.requireRun(runId);
    const restartableCompleted = options?.mode === "restart" && entry.run.status === "completed";
    if (entry.run.status !== "failed" && entry.run.status !== "cancelled" && !restartableCompleted) {
      throw new ApiError(409, "Only failed or cancelled runs can be retried.");
    }
    const snapshotWorkflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const snapshotAgents = this.store.getAgentSnapshot?.(runId) ?? entry.agentsSnapshot ?? [];
    const snapshotTools = this.store.getToolSnapshot?.(runId) ?? entry.toolsSnapshot;
    const snapshotSkills = this.store.getSkillSnapshot?.(runId) ?? entry.skillsSnapshot;

    // Refresh workflow, agents, tools, and skills from the authoritative Studio store when present
    // so retries pick up saved prompt, sandbox, model, skill, and memory fixes rather than replaying stale broken snapshots.
    let workflow = snapshotWorkflow;
    let agents = snapshotAgents;
    let tools = snapshotTools;
    let skills = snapshotSkills;
    let knownWorkspaceIds: Set<string> | undefined;
    if (this.studioStore && entry.run.workflowId) {
      const liveWorkflow = await this.studioStore.getWorkflow(entry.run.workflowId, principal);
      if (liveWorkflow) {
        workflow = liveWorkflow;
        const referencedIds = [
          ...new Set(
            liveWorkflow.nodes
              .filter((node) => node.type === "agent" || node.type === "dynamic_fanout")
              .map((node) => {
                const cfg = node.config as { agentId?: string | null; targetAgentId?: string | null };
                return cfg.agentId ?? cfg.targetAgentId;
              })
              .filter((id): id is string => Boolean(id)),
          ),
        ];
        const snapshotById = new Map(snapshotAgents.map((a) => [a.id, a]));
        const refreshedAgents: AgentRecord[] = [];
        for (const id of referencedIds) {
          const liveAgent = await this.studioStore.getAgent(id, principal);
          if (liveAgent) refreshedAgents.push(liveAgent);
          else if (snapshotById.has(id)) refreshedAgents.push(snapshotById.get(id)!);
        }
        if (refreshedAgents.length > 0 || referencedIds.length === 0) {
          agents = refreshedAgents;
        }
        const [liveTools, liveSkills, liveWorkspaces] = await Promise.all([
          this.studioStore.listTools(principal),
          this.studioStore.listSkills(principal),
          this.studioStore.listWorkspaces(principal),
        ]);
        tools = liveTools;
        skills = liveSkills;
        knownWorkspaceIds = new Set(liveWorkspaces.map((ws) => ws.id));
      }
    }

    const needsMemory = this.hasLongTermMemory(agents);
    let access = needsMemory ? await this.resolveMemoryAccess(request) : null;
    const isBearerMemoryToken = Boolean(request.headers.get("Authorization")?.startsWith("Bearer "));
    if (needsMemory && principal && !isBearerMemoryToken) {
      const targetWorkflowId = workflow?.id ?? entry.run.workflowId;
      let merged = access
        ? this.mergeDerivedNamespaces(access, deriveMemoryAccessFromPrincipal(principal, { workflowId: targetWorkflowId }))
        : deriveMemoryAccessFromPrincipal(principal, { workflowId: targetWorkflowId });
      for (const agent of agents) {
        if (agent?.id) {
          merged = this.mergeDerivedNamespaces(merged, deriveMemoryAccessFromPrincipal(principal, { agentId: agent.id }));
        }
      }
      access = merged;
    }
    if (needsMemory && !access) throw new ApiError(401, "Authenticated memory access is required to retry this run.");
    try {
      const retriedRunId = await this.executor.retry(
        runId,
        access ?? undefined,
        {
          ...(workflow ? { workflow, agents, tools, skills } : {}),
          ...(knownWorkspaceIds ? { knownWorkspaceIds } : {}),
          ...(options?.mode ? { mode: options.mode } : {}),
        },
      );
      try {
        if (this.studioStore && entry.run.taskId) {
          const task = await this.studioStore.getTask(entry.run.taskId, principal);
          if (task && task.runId === runId) {
            await this.studioStore.saveTask({
              ...task,
              runId: retriedRunId,
              status: "running",
              retryCount: (task.retryCount ?? 0) + 1,
              output: null,
              lastError: null,
              completedAt: null,
              startedAt: nowIso(),
              paused: false,
              updatedAt: nowIso(),
            }, principal);
          }
        }
      } catch (error) {
        this.executor.cancel(retriedRunId);
        throw error;
      }
      return { runId: retriedRunId };
    } catch (error) {
      throw new ApiError(409, error instanceof Error ? error.message : "Unable to retry run");
    }
  }

  getClarification(runId: string) {
    const entry = this.requireRun(runId);
    return buildClarificationPackage({
      run: entry.run,
      approvals: this.store.listApprovals(runId),
      taskId: entry.run.taskId,
    });
  }

  submitClarification(
    runId: string,
    body: { answers?: unknown },
    options: { principal?: RequestPrincipal; idempotencyKey?: string } = {},
  ) {
    const entry = this.requireRun(runId);
    const pkg = buildClarificationPackage({
      run: entry.run,
      approvals: this.store.listApprovals(runId),
      taskId: entry.run.taskId,
    });

    if (!pkg.canSubmit) {
      // Idempotent replay when already answered with same fingerprint.
      if (pkg.answers?.length && Array.isArray(body.answers)) {
        try {
          const normalized = validateClarificationAnswers(pkg.questions.length ? pkg.questions : pkg.answers.map((a) => ({
            id: a.questionId,
            prompt: a.questionId,
            required: true,
          })), body.answers);
          const fp = fingerprintAnswers(normalized);
          const prior = this.store.listApprovals(runId)
            .map((a) => (a.metadata as { answerFingerprint?: string } | undefined)?.answerFingerprint)
            .find(Boolean);
          if (prior && prior === fp) {
            return {
              ok: true,
              package: buildClarificationPackage({
                run: this.requireRun(runId).run,
                approvals: this.store.listApprovals(runId),
                taskId: entry.run.taskId,
              }),
              idempotentReplay: true,
              followUpRunId: null,
            };
          }
        } catch {
          // fall through to conflict
        }
      }
      throw new ApiError(409, "Clarification is not currently submittable for this run");
    }

    if (pkg.continuation === "follow_up") {
      throw new ApiError(
        409,
        "This completed clarification run requires a task-scoped follow-up submit. Use POST /studio/tasks/:taskId/clarification.",
      );
    }

    if (!pkg.approvalId) throw new ApiError(409, "No pending clarification approval found");
    const answers = validateClarificationAnswers(pkg.questions, body.answers);
    const actorId = options.principal?.userId;
    const stamped = answers.map((a) => ({
      ...a,
      answeredAt: nowIso(),
      ...(actorId ? { actorId } : {}),
    }));

    if (!this.executor.isRunResumable(runId)) {
      const approval = this.store.getApproval(runId, pkg.approvalId);
      if (approval) {
        this.store.updateApproval(runId, pkg.approvalId, {
          metadata: {
            ...(approval.metadata ?? {}),
            clarificationAnswers: stamped,
            answerFingerprint: fingerprintAnswers(stamped),
            resumeError: "Run is not resumable; answers were stored without continuing execution.",
          },
          response: `Clarification answers submitted (${stamped.length}) — resume unavailable`,
        });
      }
      return {
        ok: false,
        package: buildClarificationPackage({
          run: this.requireRun(runId).run,
          approvals: this.store.listApprovals(runId),
          taskId: entry.run.taskId,
        }),
        idempotentReplay: false,
        followUpRunId: null,
        errorVisible: true,
      };
    }

    let idempotentReplay = false;
    try {
      const result = this.executor.resolveApproval(runId, pkg.approvalId, {
        decision: "approved",
        clarificationAnswers: stamped,
        response: options.idempotencyKey ? `idempotency:${options.idempotencyKey}` : undefined,
      });
      idempotentReplay = Boolean(result?.idempotentReplay);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to resume after clarification";
      if (/already been resolved/i.test(message)) {
        throw new ApiError(409, message);
      }
      // Answers may have been partially stored; surface failure without marking Done.
      return {
        ok: false,
        package: buildClarificationPackage({
          run: this.requireRun(runId).run,
          approvals: this.store.listApprovals(runId),
          taskId: entry.run.taskId,
        }),
        idempotentReplay: false,
        followUpRunId: null,
        errorVisible: true,
      };
    }

    return {
      ok: true,
      package: buildClarificationPackage({
        run: this.requireRun(runId).run,
        approvals: this.store.listApprovals(runId),
        taskId: entry.run.taskId,
      }),
      idempotentReplay,
      followUpRunId: null,
    };
  }

  private async authorizeApprovalDecision(
    runId: string,
    approvalId: string,
    decision: string,
    principal?: RequestPrincipal | null,
    claimedReviewerRole?: string,
  ) {
    const entry = this.requireRun(runId);
    const approval = this.store.getApproval(runId, approvalId);
    if (["completed", "failed", "cancelled"].includes(entry.run.status)) {
      throw new ApiError(409, "Cannot resolve an approval on a finished run.");
    }
    return assertApprovalDecisionAuthorized({
      studioStore: this.studioStore,
      principal,
      tenantId: entry.run.tenantId,
      approval,
      decision,
      claimedReviewerRole,
    });
  }

  async getStepTrialRecentInput(workflowId: string, nodeId: string, principal?: RequestPrincipal) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    const result = await getRecentStepInput(this.executor.getStepTrialDeps(), workflowId, nodeId, principal);
    const maxBytes = boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);
    return boundJsonValue(redact(result), maxBytes);
  }

  async executeStepTrial(body: StepTrialRequest, request: Request, principal?: RequestPrincipal) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    if (principal.permissions && !principal.permissions.includes("runs.execute")) {
      throw new ApiError(403, "Permission denied");
    }
    let access = null as Awaited<ReturnType<MemoryAccessResolver>> | null;
    if (this.studioStore && body?.workflowId) {
      const workflow = await this.studioStore.getWorkflow(body.workflowId, principal);
      const agentIds = workflow
        ? [...new Set(workflow.nodes.flatMap((node) => {
            const cfg = node.config as { agentId?: string | null; targetAgentId?: string | null };
            return [cfg.agentId ?? cfg.targetAgentId].filter((id): id is string => Boolean(id));
          }))]
        : [];
      const agents = [];
      for (const id of agentIds) {
        const agent = await this.studioStore.getAgent(id, principal);
        if (agent) agents.push(agent);
      }
      if (this.hasLongTermMemory(agents)) {
        access = await this.resolveMemoryAccess(request);
        const isBearerMemoryToken = Boolean(request.headers.get("Authorization")?.startsWith("Bearer "));
        if (principal && !isBearerMemoryToken) {
          let merged = access
            ? this.mergeDerivedNamespaces(access, deriveMemoryAccessFromPrincipal(principal, { workflowId: body.workflowId }))
            : deriveMemoryAccessFromPrincipal(principal, { workflowId: body.workflowId });
          for (const agent of agents) {
            if (agent?.id) {
              merged = this.mergeDerivedNamespaces(merged, deriveMemoryAccessFromPrincipal(principal, { agentId: agent.id }));
            }
          }
          access = merged;
        }
        if (!access) throw new ApiError(401, "Authenticated memory access is required for this workflow.");
      }
    }
    const result = await executeStepTrial(this.executor.getStepTrialDeps() as never, body, principal, {
      memoryAccess: access ?? undefined,
      signal: request.signal,
    });
    const maxBytes = boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);
    return boundJsonValue(redact(result), maxBytes);
  }

  async listCheckpoints(runId: string, principal?: RequestPrincipal) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    const entry = this.requireRun(runId);
    if (!this.canAccess(principal, runId, true)) throw new ApiError(404, "Run not found");
    let liveWorkflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    if (this.studioStore && entry.run.workflowId) {
      liveWorkflow = await this.studioStore.getWorkflow(entry.run.workflowId, principal) ?? liveWorkflow;
    }
    if (!liveWorkflow) {
      return { runId, forkEligible: false, ineligibleReason: "workflow_missing" as const, checkpoints: [] };
    }
    try {
      const result = await this.executor.listCheckpoints(runId, liveWorkflow);
      const maxBytes = boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);
      return boundJsonValue(redact(result), maxBytes);
    } catch {
      return { runId, forkEligible: ["completed", "failed", "cancelled"].includes(entry.run.status), checkpoints: [] };
    }
  }

  async fork(runId: string, body: ForkRunRequest, request: Request, principal?: RequestPrincipal) {
    if (!principal) throw new ApiError(401, "Authentication required.");
    if (principal.permissions && !principal.permissions.includes("runs.execute")) {
      throw new ApiError(403, "Permission denied");
    }
    const entry = this.requireRun(runId);
    if (!this.canAccess(principal, runId, false)) throw new ApiError(404, "Run not found");
    if (!["completed", "failed", "cancelled"].includes(entry.run.status)) {
      throw new CodedApiError(409, "Only completed, failed, or cancelled runs can be forked.", "RUN_NOT_FORKABLE_STATUS", {
        reason: "RUN_NOT_FORKABLE_STATUS",
      });
    }
    if (this.studioStore) {
      try {
        await this.executor.assertRunAccess(runId, principal.tenantId);
      } catch (error) {
        throw new ApiError(403, error instanceof Error ? error.message : "Organization access denied.");
      }
    }
    const snapshotWorkflow = this.store.getWorkflowSnapshot?.(runId) ?? entry.workflowSnapshot;
    const snapshotAgents = this.store.getAgentSnapshot?.(runId) ?? entry.agentsSnapshot ?? [];
    const snapshotTools = this.store.getToolSnapshot?.(runId) ?? entry.toolsSnapshot;
    const snapshotSkills = this.store.getSkillSnapshot?.(runId) ?? entry.skillsSnapshot;
    let workflow = snapshotWorkflow;
    let agents = snapshotAgents;
    let tools = snapshotTools;
    let skills = snapshotSkills;
    let knownWorkspaceIds: Set<string> | undefined;
    if (this.studioStore && entry.run.workflowId) {
      const liveWorkflow = await this.studioStore.getWorkflow(entry.run.workflowId, principal);
      if (!liveWorkflow) throw new ApiError(404, "Workflow not found.");
      workflow = liveWorkflow;
      const referencedIds = [
        ...new Set(
          liveWorkflow.nodes
            .filter((node) => node.type === "agent" || node.type === "dynamic_fanout")
            .map((node) => {
              const cfg = node.config as { agentId?: string | null; targetAgentId?: string | null };
              return cfg.agentId ?? cfg.targetAgentId;
            })
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const snapshotById = new Map(snapshotAgents.map((agent) => [agent.id, agent]));
      const refreshedAgents: AgentRecord[] = [];
      for (const id of referencedIds) {
        const liveAgent = await this.studioStore.getAgent(id, principal);
        if (liveAgent) refreshedAgents.push(liveAgent);
        else if (snapshotById.has(id)) refreshedAgents.push(snapshotById.get(id)!);
      }
      if (refreshedAgents.length > 0 || referencedIds.length === 0) agents = refreshedAgents;
      const [liveTools, liveSkills, liveWorkspaces] = await Promise.all([
        this.studioStore.listTools(principal),
        this.studioStore.listSkills(principal),
        this.studioStore.listWorkspaces(principal),
      ]);
      tools = liveTools;
      skills = liveSkills;
      knownWorkspaceIds = new Set(liveWorkspaces.map((ws) => ws.id));
    }
    if (!workflow || !agents) throw new ApiError(404, "Run definition snapshot is not available for fork");
    if (body?.entryPayloadOverride !== undefined) {
      try {
        assertNoCredentials(body.entryPayloadOverride);
      } catch (error) {
        throw new CodedApiError(400, error instanceof Error ? error.message : "Entry payload override contains credentials.", "FORK_ENTRY_CONTRACT_VIOLATION");
      }
    }
    const needsMemory = this.hasLongTermMemory(agents);
    let access = needsMemory ? await this.resolveMemoryAccess(request) : null;
    const isBearerMemoryToken = Boolean(request.headers.get("Authorization")?.startsWith("Bearer "));
    if (needsMemory && principal && !isBearerMemoryToken) {
      access = access
        ? this.mergeDerivedNamespaces(access, deriveMemoryAccessFromPrincipal(principal, { workflowId: workflow.id }))
        : deriveMemoryAccessFromPrincipal(principal, { workflowId: workflow.id });
    }
    if (needsMemory && !access) throw new ApiError(401, "Authenticated memory access is required to fork this run.");
    try {
      const response = await this.executor.fork(
        runId,
        body,
        { workflow, agents, tools, skills, ...(knownWorkspaceIds ? { knownWorkspaceIds } : {}) },
        access ?? undefined,
        principal,
      );
      await this.store.waitForPersistence?.(response.runId);
      const maxBytes = boundedBytesFromEnvironment(process.env.RUN_MAX_PAYLOAD_BYTES, 256 * 1024);
      return boundJsonValue(redact(response), maxBytes);
    } catch (error) {
      if (error instanceof ForkCheckpointError) {
        const status = error.code === "FORK_ENTRY_CONTRACT_VIOLATION" ? 400 : 409;
        throw new CodedApiError(status, error.message, error.code, {
          ...(error.details ?? {}),
          recoveryActions: error.details?.recoveryActions ?? (error.code === "FORK_ENTRY_CONTRACT_VIOLATION" ? undefined : ["restart_from_start", "test_this_step"]),
        });
      }
      throw error;
    }
  }

  private requireRun(runId: string) {
    const entry = this.store.get(runId);
    if (!entry) throw new ApiError(404, "Run not found");
    return entry;
  }

  private hasLongTermMemory(agents: RunCreateRequest["agents"]) {
    return agents.some((agent) => agent.memory?.enabled && agent.memory.longTerm?.enabled);
  }

  private mergeDerivedNamespaces(
    base: import("../../../../../src/memory/contracts").MemoryAccessContext,
    extra: import("../../../../../src/memory/contracts").MemoryAccessContext,
    options?: { keepAgentId?: boolean },
  ): import("../../../../../src/memory/contracts").MemoryAccessContext {
    const dedupe = (list: typeof base.readableNamespaces) => {
      const seen = new Set<string>();
      const out: typeof base.readableNamespaces = [];
      for (const ns of list) {
        const key = `${ns.scope}:${ns.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(ns);
      }
      return out;
    };
    return {
      ...base,
      workflowId: base.workflowId ?? extra.workflowId,
      agentId: options?.keepAgentId ? (base.agentId ?? extra.agentId) : undefined,
      readableNamespaces: dedupe([...base.readableNamespaces, ...extra.readableNamespaces]),
      writableNamespaces: dedupe([...base.writableNamespaces, ...extra.writableNamespaces]),
    };
  }

  private async authoritativeAgent(id: string | undefined, principal: RequestPrincipal): Promise<AgentRecord | undefined> {
    if (!id || !this.studioStore) return undefined;
    const stored = await this.studioStore.getAgent(id, principal);
    if (!stored) throw new ApiError(404, "Agent not found.");
    return stored;
  }

  private async authoritativeWorkflow(id: string | undefined, principal: RequestPrincipal): Promise<WorkflowDefinition | undefined> {
    if (!id || !this.studioStore) return undefined;
    const stored = await this.studioStore.getWorkflow(id, principal);
    if (!stored) throw new ApiError(404, "Workflow not found.");
    return stored;
  }
}
