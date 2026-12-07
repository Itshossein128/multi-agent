import {
  createResultEnvelope,
  extractDeliveryOutcome,
  normalizeDeliveryOutcome,
  parseResultEnvelope,
  type DeliveryOutcome,
  type Run,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { GraphRunner } from "../apps/server/src/runtime/graphRunner";
import { InMemoryRunStore } from "../apps/server/src/runtime/store/inMemoryRunStore";
import { replayRunEvents } from "../apps/server/src/runtime/replay";
import { createRunsRouter } from "../apps/server/src/api/runs";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { TaskService } from "../apps/server/src/api/studio/taskService";
import { InMemoryStudioStore } from "../src/studio/infrastructure/in-memory-studio-store";
import type { ApprovalManager } from "../apps/server/src/runtime/approvalManager";
import type { RequestPrincipal } from "../apps/server/src/auth/principal";

const REVIEW_SUMMARY = "Review required before delivery";

const PRINCIPAL: RequestPrincipal = { userId: "user-1", tenantId: "org-1", permissions: ["runs.execute", "runs.read_all"] };

function makeWorkflow(): WorkflowDefinition {
  return {
    id: "wf-doc-pipeline",
    name: "Documentation Pipeline",
    nodes: [
      { id: "in", type: "input", position: { x: 0, y: 0 }, config: {} },
      { id: "out", type: "output", position: { x: 200, y: 0 }, config: {} },
    ],
    edges: [{ id: "e1", source: "in", target: "out", kind: "normal", label: "", branchKey: "" }],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeApprovalManager(): ApprovalManager {
  return {
    handleApprovalRequested: jest.fn(),
    rearmApprovalTimers: jest.fn(),
  } as unknown as ApprovalManager;
}

describe("DeliveryOutcome shared contract", () => {
  it("validates, normalizes, and round-trips delivery inside NodeResultEnvelope", () => {
    const delivery: DeliveryOutcome = {
      status: "needs_review",
      code: "DOCS_SKIPPED_REVIEW",
      summary: "نیاز به بازبینی · صفحات منتشر نشدند",
      reason: "Isolated Fumadocs build failed.",
      issues: ["Isolated Fumadocs build failed.", "Reviewer requested fixes."],
      nextAction: "Fix build issues and re-run.",
      items: [{ id: "scenario-geofences", label: "scenario-geofences", status: "skipped_review", path: "content/docs/scenario-geofences/index.mdx" }],
      counts: { delivered: 0, notDelivered: 1, total: 1 },
    };
    const envelope = createResultEnvelope("success", { value: { status: "needs_review" }, delivery });
    const parsed = parseResultEnvelope(envelope);
    expect(parsed.kind).toBe("valid");
    if (parsed.kind === "valid") {
      expect(parsed.envelope.delivery).toEqual(delivery);
    }
    expect(extractDeliveryOutcome(envelope)).toEqual(delivery);
  });

  it("rejects malformed delivery objects in parseResultEnvelope", () => {
    const parsed = parseResultEnvelope({
      contractVersion: 1,
      status: "success",
      delivery: { status: "invalid_status", summary: "" },
    });
    expect(parsed.kind).toBe("malformed");
  });

  it("returns undefined for legacy payloads without explicit deliveryOutcome", () => {
    expect(extractDeliveryOutcome({ status: "needs_review", message: "raw text" })).toBeUndefined();
    expect(normalizeDeliveryOutcome({ status: "review_passed" })).toBeUndefined();
  });
});

describe("GraphRunner, Runs API, Replay, and TaskService end-to-end deliveryOutcome", () => {
  it("preserves the delivery status and summary when a terminal event's payload is truncated", () => {
    const store = new InMemoryRunStore({ maxEventPayloadBytes: 1024 });
    const runId = "large-output";
    store.create({ id: runId, workflowId: "wf", status: "running", startedAt: "2026-01-01T00:00:00.000Z", metadata: {} });
    store.append(runId, {
      id: "completion", runId, sequence: 0, type: "run.completed", timestamp: "2026-01-01T00:01:00.000Z",
      payload: {
        output: { body: "details ".repeat(1_000) },
        deliveryOutcome: { status: "needs_review", summary: REVIEW_SUMMARY, issues: ["details ".repeat(200)] },
        resultStatus: "success",
      },
    });

    const events = store.events(runId);
    expect(events[0].payload).toMatchObject({ truncated: true, resultStatus: "success" });
    expect(replayRunEvents(runId, events).deliveryOutcome).toMatchObject({ status: "needs_review", summary: REVIEW_SUMMARY });
    expect(Buffer.byteLength(JSON.stringify(events[0].payload))).toBeLessThanOrEqual(1024);
  });

  it("persists needs_review deliveryOutcome alongside completed execution status and returns it via API, event, and replay", async () => {
    const store = new InMemoryRunStore();
    const executor = new RunExecutor(store);
    const { app } = createRunsRouter(executor, async () => null, undefined, async () => PRINCIPAL);
    const runner = new GraphRunner(store, new Map(), new Map());

    const runId = "run-mxcsm2dg-9ljx1z";
    store.create(
      {
        id: runId,
        workflowId: "wf-doc-pipeline",
        status: "running",
        startedAt: "2026-01-01T00:00:00.000Z",
        metadata: {},
      },
      { principalId: PRINCIPAL.userId, tenantId: PRINCIPAL.tenantId },
      undefined,
      PRINCIPAL,
    );

    const deliveryOutcome: DeliveryOutcome = {
      status: "needs_review",
      summary: REVIEW_SUMMARY,
      reason: "Independent validation failed.",
      items: [{ id: "release-bundle", status: "pending" }],
      counts: { delivered: 0, notDelivered: 1, total: 1 },
    };

    const output = {
      status: "needs_review",
      deliveryOutcome,
      pages: [
        {
          slug: "scenario-definitions",
          publication: { status: "skipped_review", path: "content/docs/scenario-definitions/index.mdx" },
        },
      ],
      verificationIssues: ["Isolated Fumadocs build failed (ENOENT)."],
    };

    const compiled = {
      graph: {
        streamEvents: async () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              method: "values",
              params: {
                data: {
                  output,
                  nodeOutcomes: {
                    out: createResultEnvelope("success", { value: output, delivery: deliveryOutcome }),
                  },
                },
              },
            };
          },
        }),
        getState: async () => ({ next: [], tasks: [] }),
      },
      agentByNode: new Map(),
      issues: [],
    };

    await runner.runGraph(runId, compiled, {}, makeWorkflow(), [], makeApprovalManager());

    // 1. Store preserves technical completed status + structured delivery outcome
    const stored = store.get(runId)!;
    expect(stored.run.status).toBe("completed");
    expect(stored.run.result?.status).toBe("success");
    expect(stored.run.result?.delivery?.status).toBe("needs_review");
    expect(stored.run.result?.delivery?.summary).toBe(REVIEW_SUMMARY);

    // 2. Completion event carries deliveryOutcome
    const completedEvent = stored.events.find((e) => e.type === "run.completed");
    expect(completedEvent?.payload.deliveryOutcome).toEqual(deliveryOutcome);

    // 3. Replay carries deliveryOutcome
    const replay = replayRunEvents(runId, stored.events);
    expect(replay.status).toBe("completed");
    expect(replay.deliveryOutcome).toEqual(deliveryOutcome);

    // 4. GET /runs (list) includes result.delivery while stripping raw output/result.value
    const listRes = await app.request("/");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as Run[];
    expect(listBody).toHaveLength(1);
    expect(listBody[0]!.status).toBe("completed");
    expect(listBody[0]!.output).toBeUndefined();
    expect(listBody[0]!.result?.value).toBeUndefined();
    expect(listBody[0]!.result?.delivery?.status).toBe("needs_review");
    expect(listBody[0]!.result?.delivery?.summary).toBe(REVIEW_SUMMARY);

    // 5. GET /runs/:runId (details) returns full run including result.delivery
    const detailRes = await app.request(`/${runId}`);
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as Run;
    expect(detailBody.status).toBe("completed");
    expect(detailBody.result?.delivery).toEqual(deliveryOutcome);
  });

  it("keeps legacy completed runs without deliveryOutcome fully compatible", async () => {
    const store = new InMemoryRunStore();
    const runner = new GraphRunner(store, new Map(), new Map());
    const runId = "run-legacy-1";
    store.create(
      { id: runId, workflowId: "wf-legacy", status: "running", startedAt: "2026-01-01T00:00:00.000Z", metadata: {} },
      { principalId: PRINCIPAL.userId, tenantId: PRINCIPAL.tenantId },
      undefined,
      PRINCIPAL,
    );

    const compiled = {
      graph: {
        streamEvents: async () => ({
          async *[Symbol.asyncIterator]() {
            yield { method: "values", params: { data: { output: { text: "plain legacy output" } } } };
          },
        }),
        getState: async () => ({ next: [], tasks: [] }),
      },
      agentByNode: new Map(),
      issues: [],
    };

    await runner.runGraph(runId, compiled, {}, makeWorkflow(), [], makeApprovalManager());
    const stored = store.get(runId)!;
    expect(stored.run.status).toBe("completed");
    expect(stored.run.result?.status).toBe("success");
    expect(stored.run.result?.delivery).toBeUndefined();
    const completedEvent = stored.events.find((e) => e.type === "run.completed");
    expect(completedEvent?.payload.deliveryOutcome).toBeUndefined();
  });

  it("maps completed runs with deliveryOutcome to accurate Task statuses without turning needs_review into waiting_for_human", async () => {
    const runStore = new InMemoryRunStore();
    const executor = new RunExecutor(runStore);
    const studioStore = new InMemoryStudioStore();
    const taskService = new TaskService(studioStore, executor);

    const createTaskWithRun = async (runId: string, run: Partial<Run>) => {
      runStore.create(
        {
          id: runId,
          workflowId: "wf-1",
          status: "completed",
          startedAt: "2026-01-01T00:00:00.000Z",
          completedAt: "2026-01-01T00:01:00.000Z",
          metadata: {},
          ...run,
        },
        { principalId: PRINCIPAL.userId, tenantId: PRINCIPAL.tenantId },
        undefined,
        PRINCIPAL,
      );
      const task = await studioStore.saveTask(
        {
          id: `task-${runId}`,
          projectId: "proj-1",
          workspaceId: "ws-1",
          title: `Task ${runId}`,
          description: "",
          priority: "medium",
          status: "running",
          assignedAgent: null,
          assignedAgents: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          dependencies: [],
          runId,
          output: null,
          retryCount: 0,
          paused: false,
          metadata: {},
          ownerId: PRINCIPAL.userId,
          tenantId: PRINCIPAL.tenantId,
        },
        PRINCIPAL,
      );
      return taskService.get(task.id, PRINCIPAL);
    };

    // 1. needs_review -> blocked (NOT completed, NOT waiting_for_human)
    const needsReviewTask = await createTaskWithRun("run-nr", {
      result: createResultEnvelope("success", {
        delivery: {
          status: "needs_review",
          summary: "نیاز به بازبینی · صفحات منتشر نشدند",
          reason: "Build failed",
        },
      }),
    });
    expect(needsReviewTask.status).toBe("blocked");
    expect(needsReviewTask.completedAt).toBeNull();
    expect(needsReviewTask.lastError).toBe("Build failed");

    // 2. delivered -> completed
    const deliveredTask = await createTaskWithRun("run-ok", {
      result: createResultEnvelope("success", {
        delivery: { status: "delivered", summary: "مستندات با موفقیت منتشر شد" },
      }),
    });
    expect(deliveredTask.status).toBe("completed");
    expect(deliveredTask.completedAt).toBeTruthy();

    // 3. failed delivery -> failed
    const failedDeliveryTask = await createTaskWithRun("run-df", {
      result: createResultEnvelope("success", {
        delivery: { status: "failed", summary: "انتشار ناموفق", reason: "Disk full" },
      }),
    });
    expect(failedDeliveryTask.status).toBe("failed");
    expect(failedDeliveryTask.lastError).toBe("Disk full");

    // 4. real execution failure -> failed
    const execFailedTask = await createTaskWithRun("run-ef", {
      status: "failed",
      error: "Unhandled exception",
    });
    expect(execFailedTask.status).toBe("failed");
    expect(execFailedTask.lastError).toBe("Unhandled exception");

    // 5. cancelled -> cancelled
    const cancelledTask = await createTaskWithRun("run-can", {
      status: "cancelled",
    });
    expect(cancelledTask.status).toBe("cancelled");

    // 6. waiting_for_human -> waiting_for_human
    const waitingTask = await createTaskWithRun("run-wfh", {
      status: "waiting_for_human",
      completedAt: undefined,
    });
    expect(waitingTask.status).toBe("waiting_for_human");

    // 7. legacy completed run without deliveryOutcome -> completed
    const legacyTask = await createTaskWithRun("run-leg", {
      output: { ok: true },
      result: createResultEnvelope("success", { value: { ok: true } }),
    });
    expect(legacyTask.status).toBe("completed");
  });
});
