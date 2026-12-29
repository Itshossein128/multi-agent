import type { TopicQueueCommand, TopicQueueState, WorkflowDefinition } from "@multi-agent/types";
import type { PgPool } from "../../../../src/memory/infrastructure";
import type { StudioStore } from "../../../../src/studio/contracts";
import { withOrganization, type OrganizationDbClient } from "../../../../src/studio/infrastructure/withOrganization";
import { OrganizationContextResolver } from "../auth/organizationContext";
import type { RequestPrincipal } from "../auth/principal";
import { ApiError } from "../api/shared/http";
import type { RunApiService } from "../api/runs/runApiService";
import { runDispatchContext } from "../runtime/runDispatchContext";
import { log } from "../logging";
import { commandQueue, dispatchKey, observeRun, stopQueue } from "./topicQueueState";

const active = "state->>'status' IN ('previewing','running','pausing')";
const identity = "tenant_id=$1 AND workflow_id=$2 AND owner_id=$3";

export class TopicQueueWorker {
  private timer?: NodeJS.Timeout;
  private polling = false;

  constructor(
    private readonly pool: PgPool,
    private readonly discovery: PgPool,
    private readonly studio: StudioStore,
    private readonly runs: RunApiService,
  ) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 3000);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); this.timer = undefined; }

  private async workflow(id: string, principal: RequestPrincipal) {
    const workflow = await this.studio.getWorkflow(id, principal);
    if (!workflow || workflow.nodes.find(n => n.type === "input")?.contract?.inputSchema?.title !== "Studio topic queue v1") {
      throw new ApiError(404, "Topic workflow not found.");
    }
    return workflow;
  }

  async access(principal: RequestPrincipal, workflowId: string, command?: TopicQueueCommand) {
    if (!principal || principal.principalKind === "service") throw new ApiError(403, "User account required.");
    const { tenantId, userId } = principal;
    return withOrganization(this.pool, tenantId, "user", async db => {
      const key = [tenantId, workflowId, userId];
      if (command) {
        // Serialize first creation too, when there is no queue row to lock yet.
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(key)]);
      }
      const result = await db.query(`SELECT state FROM studio_topic_queues WHERE ${identity}${command ? " FOR UPDATE" : ""}`, key);
      const queue: TopicQueueState | null = result.rows[0]?.state ?? null;
      if (!command) return queue;
      const next = commandQueue(queue, command);
      if (command.action !== "pause") await this.workflow(workflowId, principal);
      await db.query(`INSERT INTO studio_topic_queues (tenant_id,workflow_id,owner_id,state)
        VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (tenant_id,workflow_id,owner_id)
        DO UPDATE SET state=excluded.state,updated_at=now()`, [...key, JSON.stringify(next)]);
      return next;
    });
  }

  async tick() {
    if (this.polling) return;
    this.polling = true;
    try {
      const tenants = await this.discovery.query("SELECT tenant_id FROM studio_topic_queue_organizations()");
      for (const { tenant_id: tenantId } of tenants.rows) {
        const jobs = await withOrganization(this.pool, tenantId, "service", db =>
          db.query(`SELECT workflow_id,owner_id FROM studio_topic_queues WHERE tenant_id=$1 AND ${active}`, [tenantId]));
        for (const job of jobs.rows) {
          const key = [tenantId, job.workflow_id, job.owner_id];
          try {
            await withOrganization(this.pool, tenantId, "user", async db => {
              const rows = await db.query(`SELECT state FROM studio_topic_queues
                WHERE ${identity} AND ${active} FOR UPDATE SKIP LOCKED`, key);
              const queue: TopicQueueState | undefined = rows.rows[0]?.state;
              if (!queue) return;
              const next = await this.advance(db, key, queue);
              if (next !== queue) await db.query(`UPDATE studio_topic_queues SET state=$4::jsonb,updated_at=now()
                WHERE ${identity}`, [...key, JSON.stringify(next)]);
            });
          } catch (error) {
            log.error("topic_queue.tick_failed", { workflowId: job.workflow_id, code: (error as NodeJS.ErrnoException)?.code });
          }
        }
      }
    } catch (error) {
      log.error("topic_queue.discovery_failed", { code: (error as NodeJS.ErrnoException)?.code });
    } finally { this.polling = false; }
  }

  private async advance(db: OrganizationDbClient, key: string[], queue: TopicQueueState): Promise<TopicQueueState> {
    const [tenantId, workflowId, userId] = key;
    const token = dispatchKey(queue);
    // Always reconcile against durable runs, even if a different replica admitted it.
    const run = (await db.query(`SELECT id,status,output FROM studio_runs WHERE ${identity}
      AND metadata->>'triggerDispatchKey'=$4`, [...key, token])).rows[0];
    if (run) return observeRun(queue, run);
    if (queue.runId) return stopQueue(queue, "Run record unavailable. Check the run before resuming.");
    if (queue.status === "pausing") return { ...queue, status: "paused" };
    const busy = await db.query(`SELECT 1 FROM studio_runs WHERE tenant_id=$1 AND workflow_id=$2
      AND status IN ('queued','running','waiting_for_human') LIMIT 1`, [tenantId, workflowId]);
    if (busy.rows.length) return stopQueue(queue, "Another run is active. Wait for it to finish.");
    try {
      const context = await new OrganizationContextResolver(this.studio).resolve(tenantId, userId);
      if (!context.permissions.includes("runs.execute")) return stopQueue(queue, "Execution permission required.");
      const principal: RequestPrincipal = { tenantId, userId, principalKind: "user", permissions: context.permissions };
      const workflow = await this.workflow(workflowId, principal);
      const agents = await this.participants(workflow, principal);
      const preview = queue.status === "previewing";
      const scope = preview ? queue.scope : queue.topics[queue.receipts.length];
      const runId = await runDispatchContext.run({ organizationId: tenantId, kind: "user" }, () =>
        this.runs.startRun({ workflow, agents, input: { scope, preview, limit: 1 }, metadata: { triggerDispatchKey: token } },
          undefined, principal));
      return { ...queue, runId };
    } catch (error) {
      log.warn("topic_queue.admission_failed", { workflowId, error: (error as Error)?.name });
      return stopQueue(queue, "Could not start the run. Check access and the saved workflow before retrying.");
    }
  }

  // Include agents used by saved fan-out children without granting the run
  // unrelated agents from the user's registry.
  private async participants(root: WorkflowDefinition, principal: RequestPrincipal) {
    const workflows = new Map([[root.id, root]]);
    const ids = new Set<string>();
    for (const workflow of workflows.values()) {
      for (const node of workflow.nodes) {
        const config = node.config as { agentId?: string; targetAgentId?: string; workflowId?: string };
        if (config.agentId) ids.add(config.agentId);
        if (config.targetAgentId) ids.add(config.targetAgentId);
        if (node.type !== "dynamic_fanout" || !config.workflowId || workflows.has(config.workflowId)) continue;
        const child = await this.studio.getWorkflow(config.workflowId, principal);
        if (!child) throw new ApiError(404, "Child workflow not found.");
        workflows.set(child.id, child);
      }
    }
    return (await this.studio.listAgents(principal)).filter(agent => ids.has(agent.id));
  }
}
