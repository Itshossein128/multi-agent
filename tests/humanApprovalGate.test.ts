import {
  createEdge,
  createEmptyDefinition,
  createNode,
  type ConsolidatedGapReport,
  type HumanApprovalInterruptContext,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { MemorySaver } from "@langchain/langgraph";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { recoverInterruptedRuns } from "../apps/server/src/runtime/recovery";
import { RunStore } from "../apps/server/src/runtime/runStore";
import { createRunsRouter } from "../apps/server/src/api/runs";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";

async function waitFor(predicate: () => boolean, timeoutMs = 4000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function sampleGapReport(): ConsolidatedGapReport {
  return {
    totalUserStories: 42,
    auditedCount: 42,
    averageCompletenessScore: 78.5,
    criticalGapsCount: 2,
    allGaps: [
      {
        specCode: "SPEC-01",
        title: "Missing Daily Report Aggregation Endpoint",
        severity: "critical",
        description: "Aggregation logic not found in field_reports",
        missingFiles: ["apps/api/core/field_reports/services/daily_report_aggregation.py"],
        suggestedFix: "Implement daily report aggregation service",
      },
      {
        specCode: "SPEC-02",
        title: "Missing Weather Log Drawer",
        severity: "major",
        description: "UI drawer component not found",
        missingFiles: ["apps/web/src/components/weather/weather-log-drawer.tsx"],
      },
    ],
    remediationPlanSummary: "Remediate 2 critical gaps and 3 minor gaps in sandbox workspace",
    estimatedEffortHours: 12,
    preparedAt: new Date().toISOString(),
  };
}

function createSupervisorApprovalWorkflow(options: {
  timeoutSeconds?: number;
  approvalType?: "manual" | "timeout" | "required";
  reviewInput?: boolean;
} = {}): {
  workflow: WorkflowDefinition;
  intakeNode: any;
  approvalNode: any;
  remediationNode: any;
  cleanHaltNode: any;
  outputNode: any;
} {
  const intakeNode = createNode("input", { x: 0, y: 0 });

  const approvalNode = createNode("approval", { x: 1, y: 0 });
  approvalNode.config = {
    gateId: "gate-remediation-auth",
    message: "Mandatory review of consolidated gap audit report before sandbox remediation",
    approvalType: options.approvalType ?? "required",
    timeoutSeconds: options.timeoutSeconds ?? 86400,
    ...(options.reviewInput !== undefined ? { reviewInput: options.reviewInput } : {}),
    requiredRoles: ["admin", "project_manager", "lead_architect"],
    onTimeout: "fail_closed",
    allowedDecisions: ["approved", "rejected", "needs_clarification"],
  };

  const remediationNode = createNode("memory", { x: 2, y: -1 });
  remediationNode.config = { memoryType: "short_term", mode: "write", key: "remediation_executed" };

  const cleanHaltNode = createNode("memory", { x: 2, y: 1 });
  cleanHaltNode.config = { memoryType: "short_term", mode: "write", key: "clean_halt_executed" };

  const outputNode = createNode("output", { x: 3, y: 0 });

  const workflow: WorkflowDefinition = {
    ...createEmptyDefinition(),
    nodes: [intakeNode, approvalNode, remediationNode, cleanHaltNode, outputNode],
    edges: [
      createEdge({ source: intakeNode.id, target: approvalNode.id }),
      createEdge({
        source: approvalNode.id,
        target: remediationNode.id,
        kind: "conditional",
        branchKey: "approved",
      }),
      createEdge({
        source: approvalNode.id,
        target: cleanHaltNode.id,
        kind: "conditional",
        branchKey: "rejected",
      }),
      createEdge({ source: remediationNode.id, target: outputNode.id }),
      createEdge({ source: cleanHaltNode.id, target: outputNode.id }),
    ],
  };

  return { workflow, intakeNode, approvalNode, remediationNode, cleanHaltNode, outputNode };
}

describe("Human Approval Gate Lifecycle & Safety Tests (T025 - T028)", () => {
  test("LangGraph interrupt() pauses run with status waiting_for_human and persists HumanApprovalInterruptContext", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow, approvalNode } = createSupervisorApprovalWorkflow();
    const gapReport = sampleGapReport();

    const runId = executor.start({
      workflow,
      agents: [],
      input: { consolidatedGapReport: gapReport },
    });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");
    const run = store.get(runId)!.run;

    expect(run.status).toBe("waiting_for_human");
    expect(run.currentNodeId).toBe(approvalNode.id);

    const approvals = store.listApprovals(runId);
    expect(approvals).toHaveLength(1);
    const [approval] = approvals;
    expect(approval.status).toBe("requested");

    const interruptContext = approval.context as unknown as HumanApprovalInterruptContext;
    expect(interruptContext).toBeDefined();
    expect(interruptContext.gateId).toBe("gate-remediation-auth");
    expect(interruptContext.runId).toBe(runId);
    expect(interruptContext.nodeId).toBe(approvalNode.id);
    expect(interruptContext.consolidatedGapReport.criticalGapsCount).toBe(2);
    expect(interruptContext.consolidatedGapReport.totalUserStories).toBe(42);

    const eventTypes = store.events(runId).map((e) => e.type);
    expect(eventTypes).toContain("run.paused");
    expect(eventTypes).toContain("human_approval.requested");
  });

  test("downstream remediation node is blocked from execution while approval is pending", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow, remediationNode, cleanHaltNode } = createSupervisorApprovalWorkflow();

    const runId = executor.start({
      workflow,
      agents: [],
      input: { consolidatedGapReport: sampleGapReport() },
    });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    // Give time to ensure no downstream nodes run
    await new Promise((resolve) => setTimeout(resolve, 50));

    const events = store.events(runId);
    const executedNodeIds = events.map((e) => e.nodeId).filter(Boolean);

    expect(executedNodeIds).not.toContain(remediationNode.id);
    expect(executedNodeIds).not.toContain(cleanHaltNode.id);
    expect(store.get(runId)?.run.status).toBe("waiting_for_human");
  });

  test("approving decision resumes workflow and executes downstream remediation node", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow, remediationNode, cleanHaltNode } = createSupervisorApprovalWorkflow();

    const runId = executor.start({
      workflow,
      agents: [],
      input: { consolidatedGapReport: sampleGapReport() },
    });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    // Approve the pending request
    executor.approveRun(runId, {
      reviewerId: "lead-architect-1",
      reviewerRole: "lead_architect",
      notes: "Audit looks accurate; authorize remediation in sandbox.",
    });

    await waitFor(() => store.get(runId)?.run.status === "completed");

    const run = store.get(runId)!.run;
    expect(run.status).toBe("completed");

    const events = store.events(runId);
    const eventTypes = events.map((e) => e.type);
    const executedNodeIds = events.map((e) => e.nodeId).filter(Boolean);

    expect(eventTypes).toContain("human_approval.approved");
    expect(eventTypes).toContain("run.resumed");
    expect(eventTypes).toContain("run.completed");

    // Remediation node executed, clean halt node did NOT execute
    expect(executedNodeIds).toContain(remediationNode.id);
    expect(executedNodeIds).not.toContain(cleanHaltNode.id);
  });

  test("an approved branch from one gate cannot resolve a second gate", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow, approvalNode, remediationNode, cleanHaltNode } = createSupervisorApprovalWorkflow();
    const secondGate = createNode("approval", { x: 2, y: 0 }, {
      ...approvalNode.config,
      gateId: "gate-second-review",
    });
    workflow.nodes.push(secondGate);
    const firstApprovedEdge = workflow.edges.find((edge) => edge.source === approvalNode.id && edge.branchKey === "approved")!;
    firstApprovedEdge.target = secondGate.id;
    workflow.edges.push(
      createEdge({ source: secondGate.id, target: remediationNode.id, kind: "conditional", branchKey: "approved" }),
      createEdge({ source: secondGate.id, target: cleanHaltNode.id, kind: "conditional", branchKey: "rejected" }),
    );

    const runId = executor.start({ workflow, agents: [], input: {} });
    await waitFor(() => store.listApprovals(runId).some((item) => item.nodeId === approvalNode.id));
    const first = store.listApprovals(runId).find((item) => item.nodeId === approvalNode.id)!;
    executor.resolveApproval(runId, first.id, { decision: "approved" });

    await waitFor(() => store.listApprovals(runId).some((item) => item.nodeId === secondGate.id));
    expect(store.listApprovals(runId).find((item) => item.nodeId === secondGate.id)?.status).toBe("requested");
    expect(store.events(runId).some((event) => event.nodeId === remediationNode.id)).toBe(false);
    const second = store.listApprovals(runId).find((item) => item.nodeId === secondGate.id)!;
    executor.resolveApproval(runId, second.id, { decision: "approved" });
    await waitFor(() => store.get(runId)?.run.status === "completed");
  });

  test("rejecting decision halts cleanly, pauses Studio task, and does not execute remediation", async () => {
    const store = new RunStore();
    const studioStore = new InMemoryStudioStore();

    // Create a Studio task to associate with the run
    const task = await studioStore.saveTask({
      id: "task-building-gap-01",
      tenantId: "tenant-building-gap",
      projectId: "project-1",
      title: "Fix Daily Report Aggregation",
      description: "Implement missing gap",
      status: "in_progress",
      priority: "high",
      assignedAgent: "agent-implementer",
      assignedAgents: ["agent-implementer"],
      dependencies: [],
      retryCount: 0,
      paused: false,
      output: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const executor = new RunExecutor(
      store,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      studioStore,
    );

    const { workflow, remediationNode, cleanHaltNode } = createSupervisorApprovalWorkflow();

    const runId = executor.start({
      workflow,
      agents: [],
      input: { taskId: task.id, consolidatedGapReport: sampleGapReport() },
    }, undefined, { tenantId: "tenant-building-gap", userId: "operator" });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    const [pending] = store.listApprovals(runId);
    executor.resolveApproval(runId, pending.id, {
      decision: "rejected",
      reviewerId: "pm-reviewer-2",
      response: "Requirements must be re-scoped before any sandbox code modification.",
    });

    await waitFor(() => store.get(runId)?.run.status === "completed");

    const events = store.events(runId);
    const eventTypes = events.map((e) => e.type);
    const executedNodeIds = events.map((e) => e.nodeId).filter(Boolean);

    expect(eventTypes).toContain("human_approval.rejected");
    expect(eventTypes).toContain("human_approval.rejection_halt");

    // Remediation node was NEVER executed!
    expect(executedNodeIds).not.toContain(remediationNode.id);
    expect(executedNodeIds).toContain(cleanHaltNode.id);

    // Associated Studio task must be paused with audit comment
    const updatedTask = await studioStore.getTask(task.id);
    expect(updatedTask?.status).toBe("paused");

    const comments = await studioStore.listComments(task.id);
    expect(comments.length).toBeGreaterThan(0);
    const rejectionComment = comments.find((c) => c.metadata?.event === "human_approval.rejected");
    expect(rejectionComment).toBeDefined();
    expect(rejectionComment?.content).toContain("pm-reviewer-2");
    expect(rejectionComment?.content).toContain("Requirements must be re-scoped");
  });

  test("HTTP endpoints /api/runs/:runId/approve and /api/runs/:runId/reject operate correctly", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { app } = createRunsRouter(
      executor,
      undefined,
      undefined,
      async () => ({ userId: "admin-user", tenantId: "tenant-building-gap" }),
    );
    const { workflow } = createSupervisorApprovalWorkflow();

    // Start run
    const startRes = await app.request("http://localhost/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workflow, agents: [], input: { consolidatedGapReport: sampleGapReport() } }),
    });
    expect(startRes.status).toBe(202);
    const { runId } = (await startRes.json()) as { runId: string };

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    // Test approve endpoint
    const approveRes = await app.request(`http://localhost/${runId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reviewerId: "admin-user", notes: "Approved via HTTP" }),
    });
    expect(approveRes.status).toBe(202);

    await waitFor(() => store.get(runId)?.run.status === "completed");
    expect(store.get(runId)?.run.status).toBe("completed");
  });

  test("timeout on required gate fails closed by rejecting rather than auto-approving", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow, remediationNode } = createSupervisorApprovalWorkflow({
      approvalType: "required",
      timeoutSeconds: 1, // 1s timeout
    });

    const runId = executor.start({
      workflow,
      agents: [],
      input: { consolidatedGapReport: sampleGapReport() },
    });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    // Wait for 1s timeout to trigger
    await waitFor(() => store.get(runId)?.run.status === "completed", 3000);

    const run = store.get(runId)!.run;
    expect(run.status).toBe("completed");

    const events = store.events(runId);
    const eventTypes = events.map((e) => e.type);
    const executedNodeIds = events.map((e) => e.nodeId).filter(Boolean);

    // Verified: fail-closed means rejected, NOT approved
    expect(eventTypes).toContain("human_approval.rejected");
    expect(eventTypes).not.toContain("human_approval.approved");
    expect(executedNodeIds).not.toContain(remediationNode.id);
  });

  test("needs_clarification stays paused and does not execute remediation", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow, remediationNode } = createSupervisorApprovalWorkflow();
    const runId = executor.start({
      workflow,
      agents: [],
      input: { consolidatedGapReport: sampleGapReport() },
    });
    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");
    const [approval] = store.listApprovals(runId);
    executor.resolveApproval(runId, approval.id, { decision: "needs_clarification", response: "Which files change?" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(store.get(runId)?.run.status).toBe("waiting_for_human");
    expect(store.listApprovals(runId)[0].status).toBe("requested");
    expect(store.listApprovals(runId)[0].metadata).toMatchObject({ decision: "needs_clarification" });
    expect(store.events(runId).map((event) => event.type)).toContain("human_approval.needs_clarification");
    expect(store.events(runId).map((event) => event.nodeId)).not.toContain(remediationNode.id);
  });

  test("surfaces clarification questions, summary, and reviewPreview in HumanApprovalInterruptContext", async () => {
    const store = new RunStore();
    const executor = new RunExecutor(store);
    const { workflow } = createSupervisorApprovalWorkflow({
      reviewInput: true,
    });
    const runId = executor.start({
      workflow,
      agents: [],
      input: {
        branch: "needs-clarification",
        summary: "Two auth requirements need product sign-off.",
        questions: [
          "Should SSO be required for all tenants or opt-in?",
          "What session timeout should apply to inactive users?",
        ],
      },
    });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");
    const [approval] = store.listApprovals(runId);
    const interruptContext = approval.context as unknown as HumanApprovalInterruptContext;
    expect(interruptContext.summary).toBe("Two auth requirements need product sign-off.");
    expect(interruptContext.questions).toEqual([
      "Should SSO be required for all tenants or opt-in?",
      "What session timeout should apply to inactive users?",
    ]);
    expect(interruptContext.reviewPreview).toMatchObject({
      branch: "needs-clarification",
      summary: "Two auth requirements need product sign-off.",
    });
  });

  test("re-armed required gate after restart still fails closed by rejecting on timeout", async () => {
    const store = new RunStore();
    const checkpointer = new MemorySaver();
    const executor = new RunExecutor(store, undefined, checkpointer);
    const { workflow, remediationNode } = createSupervisorApprovalWorkflow({
      approvalType: "required",
      timeoutSeconds: 0.15,
    });

    const runId = executor.start({
      workflow,
      agents: [],
      input: { consolidatedGapReport: sampleGapReport() },
    });

    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");
    const [approval] = store.listApprovals(runId);
    expect(approval).toBeDefined();

    // Simulate process restart: original in-memory timers are lost and a fresh executor recovers the paused run.
    store.clearApprovalTimer(runId, approval.id);
    const recoveredExecutor = new RunExecutor(store, undefined, checkpointer);
    const recovery = recoverInterruptedRuns(recoveredExecutor, store, checkpointer);
    expect(recovery.restored).toContain(runId);

    await waitFor(() => store.get(runId)?.run.status === "completed", 3000);

    const events = store.events(runId);
    const eventTypes = events.map((e) => e.type);
    const executedNodeIds = events.map((e) => e.nodeId).filter(Boolean);

    expect(store.listApprovals(runId)[0]?.status).toBe("rejected");
    expect(eventTypes).toContain("human_approval.rejected");
    expect(eventTypes).not.toContain("human_approval.approved");
    expect(executedNodeIds).not.toContain(remediationNode.id);
  });

  test("recovered manual approval stays paused after restart even when default timeoutSeconds elapses", async () => {
    const store = new RunStore();
    const checkpointer = new MemorySaver();
    const executor = new RunExecutor(store, undefined, checkpointer);

    const intake = createNode("input", { x: 0, y: 0 });
    const approvalNode = createNode("approval", { x: 1, y: 0 });
    approvalNode.config = {
      message: "Manual sign-off required",
      approvalType: "manual",
      timeoutSeconds: 0.05,
    };
    const protectedStep = createNode("memory", { x: 2, y: -1 });
    protectedStep.config = { key: "protected_write", mode: "write", memoryType: "short_term" };
    const output = createNode("output", { x: 3, y: 0 });
    const workflow: WorkflowDefinition = {
      ...createEmptyDefinition("Manual approval recovery"),
      nodes: [intake, approvalNode, protectedStep, output],
      edges: [
        createEdge({ source: intake.id, target: approvalNode.id }),
        createEdge({ source: approvalNode.id, target: protectedStep.id, kind: "conditional", branchKey: "approved" }),
        createEdge({ source: approvalNode.id, target: output.id, kind: "conditional", branchKey: "rejected" }),
        createEdge({ source: protectedStep.id, target: output.id }),
      ],
    };

    const runId = executor.start({ workflow, agents: [], input: { change: "deploy" } });
    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    const recoveredExecutor = new RunExecutor(store, undefined, checkpointer);
    const recovery = recoverInterruptedRuns(recoveredExecutor, store, checkpointer);
    expect(recovery.restored).toContain(runId);

    // Wait well past timeoutSeconds (50ms) and verify manual approval is never auto-approved.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(store.get(runId)?.run.status).toBe("waiting_for_human");
    expect(store.listApprovals(runId)[0]?.status).toBe("requested");
    expect(store.events(runId).map((e) => e.nodeId)).not.toContain(protectedStep.id);
  });
});
