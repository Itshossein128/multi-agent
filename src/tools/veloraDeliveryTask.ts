import fs from "node:fs";
import path from "node:path";

export const DELIVERY_TASK_NODES = {
  select: "node-select-delivery-task",
  qa: "node-stage5-post-qa",
  disposition: "node-stage8-knowledge-sync",
} as const;

type Task = { id: string; title: string; note?: string; status: "remaining" | "implemented" };
type Phase = { id: string; title: string; tasks: Task[] };
type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  if (typeof value === "string") {
    const fenced = [...value.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].at(-1)?.[1];
    try { return record(JSON.parse(fenced ?? value)); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

function readPlan(root: string): Phase[] {
  const source = fs.readFileSync(path.join(root, "apps/web/src/app/data/delivery-plan.ts"), "utf8");
  const assignment = /export const deliveryPlan\b[\s\S]*?=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(source);
  const parsed = assignment ? JSON.parse(assignment[1]) as { phases?: Phase[] } : {};
  if (!Array.isArray(parsed.phases) || !parsed.phases.length) throw new Error("Cannot read the canonical delivery-plan phases.");
  const ids = new Set<string>();
  for (const phase of parsed.phases) {
    if (!phase.id || !phase.title || !Array.isArray(phase.tasks) || ids.has(phase.id)) throw new Error("Invalid delivery-plan phase.");
    ids.add(phase.id);
    for (const task of phase.tasks) {
      if (!task.id || !task.title || ids.has(task.id) || !["remaining", "implemented"].includes(task.status)) {
        throw new Error("Invalid or duplicate delivery-plan task.");
      }
      ids.add(task.id);
    }
  }
  return parsed.phases;
}

function findEvidence(root: string, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("The QA receipt must name a repository evidence file.");
  const actual = fs.realpathSync(path.resolve(root, value));
  const relative = path.relative(fs.realpathSync(root), actual);
  if (!relative || relative.startsWith("../") || path.isAbsolute(relative) || !fs.statSync(actual).isFile() || !fs.statSync(actual).size) {
    throw new Error("QA evidence must be a nonempty file within the Velora repository.");
  }
  return relative;
}

export function executeVeloraDeliveryTask(configuration: RecordValue, input: RecordValue): RecordValue {
  const root = String(configuration.projectRoot);
  const phases = readPlan(root);

  if (configuration.action === "select") {
    for (const key of ["phaseId", "taskId", "input"]) {
      if (input[key] !== undefined && typeof input[key] !== "string") throw new Error(`Delivery selector ${key} must be text.`);
    }
    const token = String(input.input ?? "").trim();
    const phaseId = String(input.phaseId ?? "").trim() || (phases.some(phase => phase.id === token) ? token : "");
    const taskId = String(input.taskId ?? "").trim() || (token && !phaseId ? token : "");
    const scope = phaseId ? phases.filter(phase => phase.id === phaseId) : phases;
    if (!scope.length) throw new Error(`Unknown delivery phase "${phaseId}".`);
    const phase = scope.find(item => item.tasks.some(task => taskId ? task.id === taskId : task.status === "remaining"));
    const task = phase?.tasks.find(item => taskId ? item.id === taskId : item.status === "remaining");
    if (taskId && !task) throw new Error(`Unknown delivery task "${taskId}" for the requested scope.`);
    if (!phase || !task) return { selectionStatus: "no_work", reason: "no_remaining_tasks", phaseId: phaseId || null };
    if (task.status === "implemented") return { selectionStatus: "no_work", reason: "already_implemented", phaseId: phase.id, taskId: task.id };
    return { selectionStatus: "selected", phaseId: phase.id, phaseTitle: phase.title, taskId: task.id, taskTitle: task.title, taskNote: task.note ?? "" };
  }

  const results = record(input.nodeResults);
  const selection = record(results[DELIVERY_TASK_NODES.select]);
  const phase = phases.find(item => item.id === selection.phaseId);
  const task = phase?.tasks.find(item => item.id === selection.taskId);
  if (!phase || !task || selection.selectionStatus !== "selected") throw new Error("Missing matching delivery-task selection.");
  const qa = record(results[DELIVERY_TASK_NODES.qa]);
  if (qa.qaStatus !== "qa_passed" || qa.taskId !== task.id) throw new Error(`QA has not passed for delivery task ${task.id}.`);
  const evidence = findEvidence(root, qa.evidencePath);
  if (configuration.action === "verify_qa") return { ...selection, qaStatus: "qa_passed", evidencePath: evidence };

  const disposition = record(results[DELIVERY_TASK_NODES.disposition]);
  if (configuration.action !== "verify_completion" || disposition.status !== "completed" ||
    disposition.taskId !== task.id || task.status !== "implemented" || !task.note?.trim()) {
    throw new Error(`Delivery task ${task.id} needs a matching completion receipt and an implemented row with an evidence note.`);
  }
  return {
    status: "completed", phaseId: phase.id, taskId: task.id, evidencePath: evidence,
    phaseComplete: phase.tasks.every(item => item.status === "implemented"),
    nextTaskInPhase: phase.tasks.find(item => item.status === "remaining")?.id ?? null,
    nextTask: phases.flatMap(item => item.tasks).find(item => item.status === "remaining")?.id ?? null,
  };
}
