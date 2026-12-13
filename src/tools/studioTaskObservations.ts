import type { StudioCallContext } from "./studioToolContracts";

const OBSERVATION_TTL = 60 * 60 * 1000;
const MAX_OBSERVATIONS = 4096;

interface SeenTask {
  revision?: string;
  ambiguous: boolean;
  seenAt: number;
}

/**
 * Execution-step memory of task revisions actually returned to the caller.
 * One distinct revision can fill in a legacy transition. Two distinct revisions
 * are ambiguous. The binding is removed when that step ends.
 */
export class StudioTaskObservations {
  private readonly steps = new Map<string, Map<string, SeenTask>>();

  private stepKey(context: StudioCallContext): string {
    return JSON.stringify([context.credentialPrincipal?.tenantId, context.agentId, context.runId, context.nodeId]);
  }

  private tasksFor(context: StudioCallContext): Map<string, SeenTask> {
    const key = this.stepKey(context);
    const existing = this.steps.get(key);
    if (existing) return existing;
    const created = new Map<string, SeenTask>();
    this.steps.set(key, created);
    return created;
  }

  get(context: StudioCallContext, taskId: string): string | undefined {
    const tasks = this.steps.get(this.stepKey(context));
    const value = tasks?.get(taskId);
    if (!tasks || !value) return undefined;
    if (Date.now() - value.seenAt >= OBSERVATION_TTL) {
      tasks.delete(taskId);
      if (tasks.size === 0) this.steps.delete(this.stepKey(context));
      return undefined;
    }
    return value.ambiguous ? undefined : value.revision;
  }

  observe(context: StudioCallContext, taskId: string, revision: string): void {
    const tasks = this.tasksFor(context);
    const current = tasks.get(taskId);
    const now = Date.now();
    if (!current || now - current.seenAt >= OBSERVATION_TTL) {
      tasks.set(taskId, { revision, ambiguous: false, seenAt: now });
    } else if (current.ambiguous || current.revision !== revision) {
      tasks.set(taskId, { ambiguous: true, seenAt: now });
    } else {
      current.seenAt = now;
    }
    this.trim();
  }

  /** Drop every observation delivered during this execution step. */
  endStep(context: StudioCallContext): void {
    this.steps.delete(this.stepKey(context));
  }

  private trim(): void {
    let count = 0;
    for (const tasks of this.steps.values()) count += tasks.size;
    while (count > MAX_OBSERVATIONS && this.steps.size > 0) {
      const oldest = this.steps.keys().next().value;
      if (oldest === undefined) return;
      count -= this.steps.get(oldest)?.size ?? 0;
      this.steps.delete(oldest);
    }
  }
}
