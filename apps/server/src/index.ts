import { createPostgresPool } from "./infrastructure/postgresPool";
import "dotenv/config";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { createRunsRouter } from "./api/runs";
import { createToolsRouter } from "./api/tools";
import { createMemoriesRouter } from "./api/memories";
import { createStudioRouter } from "./api/studio";
import { createWorkflowArchitectServiceOptions } from "./api/studio/workflowArchitectModelSynthesizer";
import { createDashboardRouter } from "./api/dashboard";
import { createMemoryComposition } from "./memory/composition";
import { memoryAccessResolverFromEnvironment } from "./memory/access";
import { createStudioComposition } from "./studio/composition";
import { ToolExecutorFactory, ToolRuntime } from "../../../src/tools";
import { AgentRuntime } from "../../../src/agents/runtime";
import { createCredentialComposition } from "./composition";
import { WorkflowMemoryStore } from "./runtime/workflowMemory";
import { RunExecutor } from "./runtime/runExecutor";
import { InMemoryRunStore, PostgresRunStore } from "./runtime/runStore";
import { recoverInterruptedRuns } from "./runtime/recovery";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import { createObservabilityRuntime } from "./observability/bootstrap";
import { requireOrganizationContext, respondWithApiError, type PrincipalVariables } from "./api/shared/http";
import { resolveRequestPrincipal } from "./auth/principal";
import { createInboundWebhookRouter } from "./api/studio/webhookTriggerRoutes";
import { TriggerOutboxProcessor } from "./triggers/triggerOutboxProcessor";
import { HeartbeatScheduler } from "./triggers/heartbeatScheduler";
import { RoutineScheduler } from "./triggers/routineScheduler";
import { InMemoryOrganizationStore, PostgresOrganizationStore } from "./organization/organizationStore";
import { RunOrganizationAccess } from "./runtime/runOrganizationAccess";
import { RunAccessCheckpoint, checkpointedApiCredentials } from "./runtime/runAccessCheckpoint";
import { studioRunActor } from "./runtime/studioToolRunContext";
import { createStudioToolComposition } from "./studio/studioToolComposition";
import { TaskService } from "./api/studio/taskService";
import { createPgOrganizationScopeRunner } from "../../../src/studio/infrastructure/organizationJobScope";
import { PostgresOrganizationUnitOfWork } from "./organization/organizationUnitOfWork";
import { InMemoryBudgetStore, PostgresBudgetStore } from "./budgets/budgetStore";
import { RunBudgetController } from "./budgets/runBudgetController";
import { BudgetedAgentRuntime } from "./budgets/budgetedAgentRuntime";
import { createOrganizationPurgeWorker } from "./organization/purgeComposition";
import type { OrganizationPurgeWorker } from "./organization/organizationPurgeWorker";
import { log } from "./logging";
import { prepareOrganizationCheckpoints } from "./organization/checkpointCleanup";
import { migrateAgentRecord } from "@multi-agent/types";
import { resolveAgentToolsForRuntime } from "./compiler/workflowCompiler";
import { ConversationApiService } from "./api/runs/conversationApiService";
import {
  ConversationCoordinator,
  ConversationPolicyService,
  ConversationRunner,
  InMemoryConversationStore,
  PostgresConversationStore,
  conversationPolicyDepsFromRunStore,
  recoverInterruptedConversations,
  startConversationRetentionPruner,
  conversationRuntimeConfigFromEnvironment,
  setConversationRuntimeConfig,
} from "./runtime/conversation";

async function createDurableCheckpointer(connectionString: string): Promise<(BaseCheckpointSaver & { end?: () => Promise<void> }) | undefined> {
  let saver: (BaseCheckpointSaver & { setup(): Promise<void>; end(): Promise<void> }) | undefined;
  try {
    const { PostgresSaver } = await import("@langchain/langgraph-checkpoint-postgres");
    saver = PostgresSaver.fromConnString(connectionString);
    await saver.setup();
    const setupPool = createPostgresPool(connectionString, {skipRole:true});
    try { await prepareOrganizationCheckpoints(setupPool); }
    finally { await setupPool.end(); }
    return saver;
  } catch (error) {
    await saver?.end().catch(() => undefined);
    console.warn("Postgres checkpointer unavailable; approval recovery will be limited.", error instanceof Error ? error.message : error);
    return undefined;
  }
}

async function main() {
  // Fail-closed credential composition: production startup aborts here unless
  // a valid external broker (with mTLS material when required) is configured.
  const credentials = createCredentialComposition();
  const observability = createObservabilityRuntime();
  const app = new Hono<{ Variables: PrincipalVariables }>();
  app.onError(respondWithApiError);
  const webOrigins = (process.env.WEB_ORIGIN ?? (process.env.NODE_ENV === "production" ? "http://localhost:3060" : "http://localhost:3060,http://localhost:3061")).split(",").map((origin) => origin.trim());
  app.use("/*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin && webOrigins.includes(origin)) c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
    c.header("Access-Control-Allow-Headers", "Content-Type, Last-Event-ID, Authorization, Idempotency-Key");
    c.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    await next();
  });
  app.options("/*", (c) => c.body(null, 204));
  app.get("/health", (c) => c.json({ ok: true }));
  app.use("/*", async (c, next) => {
    if (c.req.path.startsWith("/api/webhooks/") || c.req.path === "/health") {
      return next();
    }
    const principal = resolveRequestPrincipal(c.req.raw);
    if (!principal) return c.json({ error: "Authentication required." }, 401);
    c.set("principal", principal);
    await next();
  });

  const memory = createMemoryComposition();
  await memory.recover();
  const studio = createStudioComposition();
  if (!studio.store) throw new Error("Organization authority storage is required by the execution API.");
  if (studio.store) app.use("/*", requireOrganizationContext(studio.store));
  const resolveMemoryAccess = memoryAccessResolverFromEnvironment(resolveRequestPrincipal);

  const connectionString = process.env.MEMORY_DATABASE_URL ?? process.env.STUDIO_DATABASE_URL;
  const instanceId = process.env.RUN_EXECUTOR_INSTANCE_ID ?? randomUUID();
  const workerStatementTimeout = Number(process.env.RUN_WORKER_DB_STATEMENT_TIMEOUT_MS);
  const statementTimeoutMs = Number.isInteger(workerStatementTimeout) && workerStatementTimeout > 0 && workerStatementTimeout <= 2_147_483_647
    ? workerStatementTimeout
    : undefined;
  const recoveryPool = studio.pool && connectionString
    ? createPostgresPool(connectionString, { isWorker: true, statementTimeoutMs, connectionTimeoutMillis: 5_000 })
    : undefined;
  const conversationPool = studio.pool && connectionString
    ? createPostgresPool(connectionString, { isWorker: true, statementTimeoutMs, connectionTimeoutMillis: 5_000, max: 4 })
    : undefined;
  const runStore = studio.mode === "postgres" && studio.pool
    // Request authorization can occupy every application connection while awaiting
    // durable admission. Keep independent run writes on the worker pool.
    ? new PostgresRunStore(recoveryPool ?? studio.pool, { durableMemoryJobs: !!memory.durableJobs, instanceId, recoveryPool })
    : new InMemoryRunStore();
  if (runStore instanceof PostgresRunStore) {
    await runStore.assertLeaseSchema();
    await runStore.hydrate();
  }
  const budgetStore = studio.pool ? new PostgresBudgetStore(studio.pool, recoveryPool) : new InMemoryBudgetStore();
  const budgetController = new RunBudgetController(budgetStore);
  // D-5: one checkpoint instance guards every credential lease and resume path.
  const runAccessCheckpoint = new RunAccessCheckpoint();
  const runOrganizationAccess = new RunOrganizationAccess(studio.store);

  const checkpointer = studio.mode === "postgres" && connectionString
    ? await createDurableCheckpointer(connectionString)
    : undefined;

  const studioScope = studio.pool ? createPgOrganizationScopeRunner(studio.pool) : undefined;

  const conversationRuntimeConfig = conversationRuntimeConfigFromEnvironment();
  setConversationRuntimeConfig(conversationRuntimeConfig);

  const conversationStore = studio.mode === "postgres" && studio.pool
    ? new PostgresConversationStore(conversationPool ?? studio.pool, { instanceId, recoveryPool: conversationPool })
    : new InMemoryConversationStore({
      maxMessageChars: conversationRuntimeConfig.maxMessageChars,
      retentionDays: conversationRuntimeConfig.retentionDays,
    });
  if (conversationStore instanceof PostgresConversationStore) {
    await conversationStore.hydrate?.();
  }
  let conversationRunner: ConversationRunner | undefined;
  const conversationCoordinator = new ConversationCoordinator({
    store: conversationStore,
    ownerId: `conv-${instanceId}`,
    maxPendingPerConversation: conversationRuntimeConfig.maxPendingPerConversation,
    onPump: (conversationId) => {
      void conversationRunner?.pump(conversationId);
    },
  });
  const conversationPolicy = new ConversationPolicyService(
    conversationPolicyDepsFromRunStore(runStore, studio.store, studioScope),
  );

  const studioTools = createStudioToolComposition({
    store: studio.store,
    tasks: () => new TaskService(studio.store!, executor),
    resolveActor: studioRunActor(studio.store, runStore, (runId, tenantId) => runAccessCheckpoint.assert({ runId, tenantId })),
    durable: studio.mode === "postgres",
    scope: studio.pool ? createPgOrganizationScopeRunner(studio.pool, { independent: true }) : undefined,
  });
  const toolRuntime = new ToolRuntime(undefined, undefined, new ToolExecutorFactory(credentials.gateway, studio.store, studioScope),
    undefined, undefined, undefined, studioTools);
  const agentRuntime = new BudgetedAgentRuntime(new AgentRuntime(
    undefined,
    memory.runtime,
    observability.telemetry,
    undefined,
    undefined,
    undefined,
    credentials.workerCredentials,
    // D-5 credential-lease checkpoint: no broker lease is issued for a run
    // that no longer exists, changed organization, or lost its initiator.
    checkpointedApiCredentials(credentials.apiCredentials, runAccessCheckpoint),
  ), budgetController, runStore, studio.store, studioScope);

  const executor = new RunExecutor(
    runStore,
    agentRuntime,
    checkpointer,
    observability.telemetry,
    undefined,
    toolRuntime,
    memory.episodeService,
    memory.proceduralService,
    memory.jobs,
    memory.durableJobs,
    runOrganizationAccess,
    studio.store,
    studioScope,
    conversationCoordinator,
    studio.pool ? new WorkflowMemoryStore(recoveryPool ?? studio.pool) : undefined,
  );
  conversationRunner = new ConversationRunner({
    coordinator: conversationCoordinator,
    policy: conversationPolicy,
    runtime: agentRuntime,
    toolRuntime,
    scopeRunner: studioScope,
    getRun: (runId) => runStore.get(runId),
    getAgent: async (agentId, runId) => {
      if (!studio.store) return null;
      const entry = runStore.get(runId);
      const stored = await studio.store.getAgent(agentId, {
        userId: entry?.run.ownerId ?? "conversation-runner",
        tenantId: entry?.run.tenantId ?? "",
        principalKind: "service",
      });
      return stored ? migrateAgentRecord(stored) : null;
    },
    getTools: async (agent, runEntry) => {
      if (studio.store && runEntry?.run.tenantId) {
        const tools = await studio.store.listTools({
          userId: runEntry.run.ownerId ?? "conversation-runner",
          tenantId: runEntry.run.tenantId,
          principalKind: "service",
        });
        return resolveAgentToolsForRuntime(agent, tools);
      }
      return resolveAgentToolsForRuntime(agent, runEntry?.toolsSnapshot);
    },
  });
  const conversationApi = new ConversationApiService({
    runStore,
    conversationStore,
    coordinator: conversationCoordinator,
    policy: conversationPolicy,
    runner: conversationRunner,
    studioStore: studio.store,
    getAgent: async (agentId, runId) => {
      if (!studio.store) return null;
      const entry = runStore.get(runId);
      const tenantId = entry?.run.tenantId ?? "";
      if (!tenantId) return null;
      const stored = await studio.store.getAgent(agentId, {
        userId: entry?.run.ownerId ?? "conversation-api",
        tenantId,
        principalKind: "service",
      });
      return stored ? migrateAgentRecord(stored) : null;
    },
  });
  const conversationRecovery = await recoverInterruptedConversations({
    store: conversationStore,
    coordinator: conversationCoordinator,
    pump: (conversationId) => conversationRunner?.pump(conversationId),
  });
  if (conversationRecovery.interrupted.length || conversationRecovery.resumed.length) {
    console.log(`Conversation recovery: interrupted=${conversationRecovery.interrupted.length} resumed=${conversationRecovery.resumed.length}`);
  }
  const stopConversationRetentionPruner = startConversationRetentionPruner(conversationStore);
  runAccessCheckpoint.install(({ runId, tenantId }) => executor.assertRunAccess(runId, tenantId));
  memory.startDurableWorkers({
    episodic_extraction: async job => executor.processDurableEpisodicJob(job),
    procedural_learning: async job => executor.processDurableProceduralJob(job),
  });
  const recovery = await recoverInterruptedRuns(executor, runStore, checkpointer, { instanceId });
  await budgetController.recover(await budgetStore.openReservations(), async (runId, tenantId) => {
    const status = runStore instanceof PostgresRunStore
      ? await runStore.getDurableStatus(runId, tenantId)
      : runStore.get(runId)?.run.status;
    return !status || status === "completed" || status === "failed" || status === "cancelled";
  });
  if (recovery.restored.length || recovery.failed.length) {
    console.log(`Run recovery: restored=${recovery.restored.length} failed=${recovery.failed.length}`);
  }
  // Startup can race a still-valid lease from the previous process. Re-run once
  // after the lease window so orphans left by that race are claimed.
  let expiredRunSweep: NodeJS.Timeout | undefined;
  let sweepInProgress = false;
  if (runStore instanceof PostgresRunStore) {
    const retryMs = runStore.leaseDurationMs + 1_000;
    const timer = setTimeout(() => {
      void recoverInterruptedRuns(executor, runStore, checkpointer, { instanceId }).then(async (second) => {
        if (second.restored.length || second.failed.length) {
          console.log(`Run recovery (deferred): restored=${second.restored.length} failed=${second.failed.length}`);
        }
        await budgetController.recover(await budgetStore.openReservations(), async (runId, tenantId) => {
          const status = await runStore.getDurableStatus(runId, tenantId);
          return !status || status === "completed" || status === "failed" || status === "cancelled";
        });
      }).catch((error) => {
        console.error("Deferred run recovery failed:", error instanceof Error ? error.message : error);
      });
    }, retryMs);
    timer.unref?.();
    expiredRunSweep = setInterval(() => {
      if (sweepInProgress) return;
      sweepInProgress = true;
      void recoverInterruptedRuns(executor, runStore, checkpointer, { instanceId, expiredRunningOnly: true })
        .then(async ({ failed }) => {
          if (failed.length) {
            await runStore.flush();
            log.warn("run.expired_execution_recovered", { count: failed.length });
          }
        })
        .catch(error => log.error("run.expired_execution_recovery_failed", {
          error: error instanceof Error ? error.message : String(error),
        }))
        .finally(() => { sweepInProgress = false; });
    }, retryMs * 2);
    expiredRunSweep.unref?.();
  }

  let outboxProcessor: TriggerOutboxProcessor | undefined;
  let heartbeatScheduler: HeartbeatScheduler | undefined;
  let routineScheduler: RoutineScheduler | undefined;
  let organizationPurgeWorker: OrganizationPurgeWorker | undefined;

  if (studio.store) {
    const organizationStore = studio.pool ? new PostgresOrganizationStore(studio.pool) : new InMemoryOrganizationStore();
    const organizationAccess = runOrganizationAccess;
    // US3/T050: each background item claims across organizations but executes
    // inside its own organization scope (RLS GUCs on PostgreSQL).
    const scopeRunner = studioScope;
    organizationPurgeWorker = createOrganizationPurgeWorker({
      studioStore: studio.store, runStore, organizationStore, budgetStore, memory,
      credentialCleanup: credentials.tenantCleanup, discoveryPool: recoveryPool,
    });
    const memoryMetadataProvider = memory.service
      ? async (
          principal: { userId: string; tenantId: string },
          namespaces: ReadonlyArray<{ scope: "organization" | "agent" | "workflow" | "project"; targetId: string }>,
        ) => {
          const results: Array<{ scope: "organization" | "agent" | "workflow" | "project"; targetId: string; entryCount: number }> = [];
          await Promise.all(
            namespaces.map(async (ns) => {
              try {
                const memNs = { scope: ns.scope, id: ns.targetId };
                const items = await memory.service!.list(
                  { namespaces: [memNs], limit: 100, offset: 0 },
                  {
                    principalId: principal.userId,
                    tenantId: principal.tenantId,
                    readableNamespaces: [memNs],
                    writableNamespaces: [],
                  },
                );
                results.push({ scope: ns.scope, targetId: ns.targetId, entryCount: items.length });
              } catch {
                // Skip unauthorized or unavailable namespaces without failing topology load.
              }
            }),
          );
          return results;
        }
      : undefined;
    app.route("/studio", createStudioRouter(studio.store, undefined, executor, organizationStore, budgetStore,
      studio.pool ? new PostgresOrganizationUnitOfWork(studio.pool) : undefined, organizationPurgeWorker, undefined,
      createWorkflowArchitectServiceOptions(credentials.apiCredentials), memoryMetadataProvider));
    try { organizationPurgeWorker.assertReady(); organizationPurgeWorker.startRecovery(); }
    catch { log.warn("organization.purge.not_configured", {}); }
    app.route("/api/webhooks", createInboundWebhookRouter(studio.store));

    outboxProcessor = new TriggerOutboxProcessor(studio.store, executor, undefined, { scopeRunner }, organizationAccess);
    outboxProcessor.start();

    heartbeatScheduler = new HeartbeatScheduler(studio.store, executor, { scopeRunner }, organizationAccess);
    heartbeatScheduler.start();

    routineScheduler = new RoutineScheduler(studio.store, { scopeRunner }, organizationAccess);
    routineScheduler.start();
  }

  app.route("/dashboard", createDashboardRouter(runStore, studio.store, executor, undefined, budgetStore));
  app.route("/memories", createMemoriesRouter(memory.service, resolveMemoryAccess, studio.store));
  const runs = createRunsRouter(executor, resolveMemoryAccess, studio.store, resolveRequestPrincipal, conversationApi,
    studio.pool && recoveryPool ? { pool: studio.pool, discovery: recoveryPool } : undefined);
  app.route("/runs", runs.app);
  runs.topicQueues?.start();
  app.route("/tools", createToolsRouter(undefined, studio.store));

  const port = Number(process.env.PORT ?? 4000);
  const server = serve({ fetch: app.fetch, port }, (info) => console.log(`Execution server listening on http://localhost:${info.port}`));
  server.on("error", (err) => {
    log.error("server.http_error", { error: err instanceof Error ? err.message : String(err) });
  });
  server.on("clientError", (_err, socket) => {
    try { socket.destroy(); } catch { /* ignore */ }
  });
  process.on("unhandledRejection", (reason) => {
    const message = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
    log.error("process.unhandled_rejection", { error: message });
    console.error("Unhandled promise rejection (kept server alive):", message);
  });
  process.on("uncaughtException", (err) => {
    const code = (err as NodeJS.ErrnoException)?.code;
    const message = err instanceof Error ? err.stack ?? err.message : String(err);
    log.error("process.uncaught_exception", { code, error: message });
    console.error("Uncaught exception in execution server:", message);
    // Transient socket disconnect errors (EPIPE/ECONNRESET/ERR_STREAM_WRITE_AFTER_END)
    // must never take down the entire execution server and kill active runs.
    if (code === "EPIPE" || code === "ECONNRESET" || code === "ERR_STREAM_WRITE_AFTER_END" || code === "ERR_HTTP_HEADERS_SENT") {
      return;
    }
    process.exit(1);
  });
  const shutdown = () => {
    if (expiredRunSweep) clearInterval(expiredRunSweep);
    outboxProcessor?.stop();
    heartbeatScheduler?.stop();
    routineScheduler?.stop();
    runs.topicQueues?.stop();
    stopConversationRetentionPruner();
    if ("close" in conversationStore && typeof conversationStore.close === "function") {
      conversationStore.close();
    }
    runStore.close();
    server.close(() => {
      credentials.close();
      const conversationFlush = "flush" in conversationStore ? conversationStore.flush() : Promise.resolve();
      const persistenceFlush = "flush" in runStore ? runStore.flush() : Promise.resolve();
      void Promise.resolve(organizationPurgeWorker?.stopRecovery()).then(async () => {
        await Promise.all([conversationFlush, persistenceFlush]);
        await Promise.all([memory.close(), studio.close(), observability.shutdown(), recoveryPool?.end(), conversationPool?.end()]);
      }).then(
        () => process.exit(0),
        () => { console.error("Shutdown failed."); process.exit(1); },
      );
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

export { };
