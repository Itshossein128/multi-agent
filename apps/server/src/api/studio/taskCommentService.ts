import { nowIso, uid, type TaskComment } from "@multi-agent/types";
import type { StudioStore } from "../../../../../src/studio/contracts";
import type { RequestPrincipal } from "../../auth/principal";
import { ApiError } from "../shared/http";

export function extractMentions(text: string): string[] {
  const matches = text.matchAll(/(?:^|\s)@([a-zA-Z0-9_-]+)/g);
  return [...new Set([...matches].map((match) => match[1].toLowerCase()))];
}

export class TaskCommentService {
  constructor(private readonly store: StudioStore) {}

  async list(taskId: string, principal: RequestPrincipal): Promise<TaskComment[]> {
    if (!await this.store.getTask(taskId, principal)) throw new ApiError(404, "Task not found");
    return this.store.listComments(taskId, principal);
  }

  async postInTransaction(
    taskId: string,
    body: Record<string, unknown>,
    principal: RequestPrincipal,
    author: { id: string; type: TaskComment["authorType"] },
  ): Promise<TaskComment> {
    await this.store.lockTaskRows([taskId], principal);
    const task = await this.store.getTask(taskId, principal);
    if (!task) throw new ApiError(404, "Task not found");
    const content = typeof body.content === "string" ? body.content.trim() : "";
    if (!content) throw new ApiError(400, "Comment content is required");
    if (content.length > 10_000) throw new ApiError(400, "Comment exceeds 10,000 character limit");

    const agents = (await this.store.listAgents(principal)).filter((agent) => agent.enabled !== false);
    const matches = (id: string, agent: typeof agents[number]) => id.toLowerCase() === agent.id.toLowerCase() || id.toLowerCase() === agent.name.toLowerCase();
    const mentions = [...new Set(extractMentions(content).flatMap((name) => {
      const match = agents.find((agent) => matches(name, agent));
      return match ? [match.id] : [];
    }))];
    const stamp = nowIso();
    const saved = await this.store.saveComment({
      id: uid("comment"),
      tenantId: principal.tenantId,
      taskId,
      authorId: author.id,
      authorType: author.type,
      content,
      mentions,
      metadata: body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata) ? body.metadata as Record<string, unknown> : {},
      createdAt: stamp,
      updatedAt: stamp,
    }, principal);
    const assigned = task.assignedAgents ?? (task.assignedAgent ? [task.assignedAgent] : []);
    const targets = agents.filter((agent) => (mentions.length ? mentions.includes(agent.id) : assigned.some((id) => matches(id, agent)))
      && (author.type !== "agent" || !matches(author.id, agent)));
    for (const agent of targets) {
      await this.store.enqueueTriggerEvent({
        tenantId: principal.tenantId,
        eventType: mentions.length ? "task_mention" : "task_comment",
        targetType: "task",
        targetId: taskId,
        idempotencyKey: `comment:${saved.id}:${agent.id}`,
        maxRetries: 3,
        payload: { commentId: saved.id, authorId: author.id, authorType: author.type, targetAgentId: agent.id, content, taskId },
      });
    }
    return saved;
  }
}
