import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AgentTestRequest, ForkRunRequest, RunCreateRequest, RunStatus, StepTrialRequest } from "@multi-agent/types";
import type { StudioStore } from "../../../../src/studio/contracts";
import { RunExecutor } from "../runtime/runExecutor";
import type { MemoryAccessResolver } from "../memory/access";
import { resolveRequestPrincipal } from "../auth/principal";
import type { RequestPrincipal } from "../auth/principal";
import type { PrincipalResolver } from "../auth/authorization";
import { requireOrganizationContext, respondWithApiError, type PrincipalVariables } from "./shared/http";
import { streamRunEvents } from "./runs/eventStream";
import { RunApiService } from "./runs/runApiService";
import { ConversationApiService } from "./runs/conversationApiService";
import { streamConversationEvents } from "./runs/conversationEventStream";
import { toExchangeView } from "../runtime/conversation/contracts";
import type { TopicQueueCommand } from "@multi-agent/types";
import type { PgPool } from "../../../../src/memory/infrastructure";
import { TopicQueueWorker } from "../triggers/topicQueueWorker";

type RunVariables = PrincipalVariables;

export function createRunsRouter(
  executor = new RunExecutor(),
  resolveMemoryAccess: MemoryAccessResolver = async () => null,
  studioStore?: StudioStore,
  resolvePrincipal: PrincipalResolver = resolveRequestPrincipal,
  conversationService?: ConversationApiService,
  queuePools?: { pool: PgPool; discovery: PgPool },
) {
  const app = new Hono<{ Variables: RunVariables }>();
  const service = new RunApiService(executor, resolveMemoryAccess, studioStore, resolvePrincipal);
  app.use("*", bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: "Run request is too large." }, 413) }));
  app.use("*", async (c, next) => { const principal = await service.principalFor(c.req.raw); if (principal) c.set("principal", principal); await next(); });
  if (studioStore) app.use("*", requireOrganizationContext(studioStore, "/runs"));
  app.onError(respondWithApiError);

  const topicQueues = studioStore && queuePools
    ? new TopicQueueWorker(queuePools.pool, queuePools.discovery, studioStore, service)
    : undefined;
  if (topicQueues) app.get("/topic-queues/:workflowId", async c => {
    c.header("Cache-Control", "no-store");
    return c.json(await topicQueues.access(c.get("principal"), c.req.param("workflowId")));
  });
  if (topicQueues) app.post("/topic-queues/:workflowId", async c => {
    const command = await c.req.json<TopicQueueCommand>().catch(() => null);
    if (!command || !["preview", "start", "pause", "resume"].includes(command.action)) {
      return c.json({ error: "Invalid topic queue command." }, 400);
    }
    return c.json(await topicQueues.access(c.get("principal"), c.req.param("workflowId"), command), 202);
  });

  app.post("/agent-test", async (c) => c.json({ runId: await service.startAgentTest(await c.req.json<AgentTestRequest>(), c.req.raw, c.get("principal")) }, 202));
  app.get("/step-trial/recent-input", async (c) => c.json(await service.getStepTrialRecentInput(c.req.query("workflowId") || "", c.req.query("nodeId") || "", c.get("principal"))));
  app.post("/step-trial", async (c) => c.json(await service.executeStepTrial(await c.req.json<StepTrialRequest>(), c.req.raw, c.get("principal"))));
  const authorizeRun: MiddlewareHandler<{ Variables: RunVariables }> = async (c, next) => {
    const runId = c.req.param("runId")!;
    if (runId === "agent-test" || runId === "step-trial") return next();
    const path = c.req.path;
    const conversationRoute = /\/conversations(?:\/|$)/.test(path);
    const readOnly =
      c.req.method === "GET"
      || c.req.method === "HEAD"
      || conversationRoute;
    if (!service.canAccess(c.get("principal"), runId, readOnly)) return c.json({ error: "Not found" }, 404);
    await next();
  };
  app.use("/:runId", authorizeRun);
  app.use("/:runId/*", authorizeRun);

  app.get("/", (c) => c.json(service.list({ agentId: c.req.query("agentId") || undefined, workflowId: c.req.query("workflowId") || undefined,
    taskId: c.req.query("taskId") || undefined, status: c.req.query("status") as RunStatus | undefined, from: c.req.query("from") || undefined, to: c.req.query("to") || undefined }, c.get("principal"))));
  app.post("/", async (c) => c.json({ runId: await service.startRun(await c.req.json<Partial<RunCreateRequest>>(), c.req.raw, c.get("principal")) }, 202));
  app.get("/:runId/checkpoints", async (c) => c.json(await service.listCheckpoints(c.req.param("runId"), c.get("principal"))));
  app.post("/:runId/fork", async (c) => c.json(await service.fork(c.req.param("runId"), await c.req.json<ForkRunRequest>().catch(() => ({ nodeId: "" })), c.req.raw, c.get("principal")), 202));
  app.get("/:runId/definition", (c) => c.json(service.definition(c.req.param("runId"))));
  app.get("/:runId/approvals", async (c) => c.json(await service.approvals(c.req.param("runId"), c.get("principal"))));
  app.post("/:runId/approvals/:approvalId/resolve", async (c) => {
    await service.resolveApproval(
      c.req.param("runId"),
      c.req.param("approvalId"),
      await c.req.json().catch(() => ({})),
      c.get("principal"),
    );
    return c.json({ ok: true }, 202);
  });
  app.post("/:runId/approve", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    await service.approve(c.req.param("runId"), body, c.get("principal"));
    return c.json({ ok: true }, 202);
  });
  app.post("/:runId/reject", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    await service.reject(c.req.param("runId"), body, c.get("principal"));
    return c.json({ ok: true }, 202);
  });
  app.get("/:runId/clarification", (c) => c.json(service.getClarification(c.req.param("runId"))));
  app.post("/:runId/clarification", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = service.submitClarification(c.req.param("runId"), body, {
      principal: c.get("principal"),
      idempotencyKey: c.req.header("Idempotency-Key") ?? undefined,
    });
    return c.json(result, result.ok ? (result.idempotentReplay ? 200 : 202) : 409);
  });
  app.get("/:runId/history", (c) => c.json(service.history(c.req.param("runId"), c.req.query("agentId"))));
  app.get("/:runId/replay", (c) => c.json(service.replay(c.req.param("runId"))));
  app.get("/:runId", (c) => c.json(service.get(c.req.param("runId"))));
  app.post("/:runId/cancel", (c) => c.json(service.cancel(c.req.param("runId")), 202));
  app.post("/:runId/branches/:branchKey/cancel", (c) => c.json(service.cancelBranch(c.req.param("runId"), c.req.param("branchKey")), 202));
  app.post("/:runId/retry", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { mode?: unknown };
    const queryMode = c.req.query("mode");
    const rawMode = body?.mode ?? queryMode;
    const mode = rawMode === "restart" ? "restart" : "resume";
    return c.json(await service.retry(c.req.param("runId"), c.req.raw, c.get("principal"), { mode }), 202);
  });
  app.get("/:runId/events", (c) => streamRunEvents(c, service.store, c.req.param("runId"), Number(c.req.query("sequence") ?? c.req.header("Last-Event-ID") ?? 0) || 0));

  if (conversationService) {
    const conv = conversationService;
    app.get("/:runId/conversations", async (c) => c.json(await conv.listConversations(c.req.param("runId"), c.get("principal"))));
    app.get("/:runId/conversations/:conversationId", async (c) => c.json(await conv.getConversation(c.req.param("runId"), c.req.param("conversationId"), c.get("principal"))));
    app.post("/:runId/conversations/:conversationId/messages", async (c) => {
      const body = await c.req.json<import("@multi-agent/types").SubmitConversationMessageRequest>().catch(() => ({} as import("@multi-agent/types").SubmitConversationMessageRequest));
      const result = await conv.submitMessage(
        c.req.param("runId"),
        c.req.param("conversationId"),
        body,
        c.get("principal"),
        c.req.header("Idempotency-Key") ?? undefined,
      );
      return c.json(result, result.idempotentReplay ? 200 : 202);
    });
    app.get("/:runId/conversations/:conversationId/events", async (c) => {
      await conv.assertConversationStreamAccess(
        c.req.param("runId"),
        c.req.param("conversationId"),
        c.get("principal"),
      );
      const after = Number(c.req.query("sequence") ?? c.req.header("Last-Event-ID") ?? 0) || 0;
      return streamConversationEvents(c, conv.getEventStore(), c.req.param("conversationId"), after);
    });
    app.post("/:runId/conversations/:conversationId/exchanges/:exchangeId/cancel", async (c) => {
      const exchangeId = c.req.param("exchangeId");
      const result = await conv.cancelExchange(
        c.req.param("runId"),
        c.req.param("conversationId"),
        exchangeId,
        c.get("principal"),
      );
      const exchange = await conv.getEventStore().getExchange(exchangeId);
      return c.json({ exchange: exchange ? toExchangeView(exchange) : null }, result.httpStatus);
    });
    app.post("/:runId/conversations/:conversationId/exchanges/:exchangeId/approvals/:approvalId/resolve", async (c) => {
      const body = await c.req.json<import("@multi-agent/types").ResolveConversationApprovalRequest>().catch(() => ({} as import("@multi-agent/types").ResolveConversationApprovalRequest));
      const result = await conv.resolveApproval(
        c.req.param("runId"),
        c.req.param("conversationId"),
        c.req.param("exchangeId"),
        c.req.param("approvalId"),
        body,
        c.get("principal"),
      );
      return c.json(result, 202);
    });
    app.post("/:runId/conversations/fresh", async (c) => {
      const body = await c.req.json<import("@multi-agent/types").StartFreshConversationRequest>();
      const result = await conv.startFresh(
        c.req.param("runId"),
        body,
        c.get("principal"),
        c.req.header("Idempotency-Key") ?? undefined,
      );
      return c.json(result, 201);
    });
  }

  return { app, executor, topicQueues };
}
