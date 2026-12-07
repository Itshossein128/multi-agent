import type { ApprovalRequest, DeliveryOutcome, NodeResultEnvelope, Run, RunEvent } from "@multi-agent/types";
import { MAX_CONTRACT_DIAGNOSTICS, normalizeDeliveryOutcome, payloadByteSize } from "@multi-agent/types";
import { redact } from "../../adapters/langGraphEventAdapter";
import { boundJsonValue, boundedBytesFromEnvironment } from "../../../../../src/runtime/boundedValue";
import type { RunEntry, RunListFilters } from "./contracts";

export function redactApproval(approval: ApprovalRequest): ApprovalRequest {
  const redactedContext = redact(approval.context) as Record<string, unknown> | undefined;
  const rawEnvelope =
    approval.context &&
    typeof approval.context === "object" &&
    !Array.isArray(approval.context) &&
    approval.context.envelope &&
    typeof approval.context.envelope === "object" &&
    !Array.isArray(approval.context.envelope)
      ? (approval.context.envelope as NodeResultEnvelope)
      : undefined;
  if (redactedContext && rawEnvelope && typeof rawEnvelope.status === "string") {
    redactedContext.envelope = boundRunResult(
      rawEnvelope,
      boundedBytesFromEnvironment("RUN_MAX_PAYLOAD_BYTES", 256 * 1024),
    );
  }
  return {
    ...approval,
    message: redact(approval.message) as string,
    context: redactedContext,
    response: approval.response !== undefined ? (redact(approval.response) as string) : undefined,
  };
}

export function matchesFilters(entry: RunEntry, filters?: RunListFilters): boolean {
  if (!filters) return true;
  if (filters.agentId && !entry.events.some((event) => event.agentId === filters.agentId)) return false;
  if (filters.workflowId && entry.run.workflowId !== filters.workflowId) return false;
  if (filters.taskId && entry.run.taskId !== filters.taskId) return false;
  if (filters.status && entry.run.status !== filters.status) return false;
  if (filters.from && entry.run.startedAt < filters.from) return false;
  if (filters.to && entry.run.startedAt > filters.to) return false;
  return true;
}

export function asIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function boundedEventCount(value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed >= 100 && parsed <= 1_000_000 ? parsed : fallback;
}

export function createBoundedRun(run: import("@multi-agent/types").Run, maxEventPayloadBytes: number, maxRunPayloadBytes: number): import("@multi-agent/types").Run {
  const input = boundJsonValue(redact(run.input), maxRunPayloadBytes);
  const output = boundJsonValue(redact(run.output), maxRunPayloadBytes);
  const metadata = boundJsonValue(redact(run.metadata), maxRunPayloadBytes);
  const asRecord = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  return {
    ...run,
    ...(run.input !== undefined ? { input: asRecord(input) ?? { value: input } } : {}),
    ...(run.output !== undefined ? { output: asRecord(output) ?? { value: output } } : {}),
    ...(run.result !== undefined ? { result: boundRunResult(run.result, maxRunPayloadBytes) } : {}),
    metadata: asRecord(metadata) ?? {},
    ...(run.error !== undefined ? { error: String(redact(run.error)).slice(0, 12_000) } : {}),
  };
}

export function boundDeliveryOutcome(value: unknown, maxBytes: number): DeliveryOutcome | undefined {
  const delivery = normalizeDeliveryOutcome(redact(value));
  if (!delivery || payloadByteSize(delivery) <= maxBytes) return delivery;
  const { status, summary, code } = delivery;
  for (const length of [300, 160, 80, 40]) {
    const compact = { status, summary: summary.slice(0, length), code };
    if (payloadByteSize(compact) <= maxBytes) return compact;
  }
  return { status, summary: summary.slice(0, 40) };
}

/** Keep the result's bounded metadata when its value is too large to persist. */
export function boundRunResult(result: NodeResultEnvelope, maxBytes: number): NodeResultEnvelope {
  const redactedDelivery = result.delivery ? boundDeliveryOutcome(result.delivery, maxBytes / 2) : undefined;
  const bounded: NodeResultEnvelope = {
    ...result,
    ...(result.delivery ? { delivery: redactedDelivery } : {}),
    ...(result.error ? { error: { ...result.error, message: String(redact(result.error.message)).slice(0, 300) } } : {}),
    ...(result.needsHuman ? {
      needsHuman: {
        reason: String(redact(result.needsHuman.reason)).slice(0, 500),
        ...(result.needsHuman.purpose ? { purpose: result.needsHuman.purpose } : {}),
        ...(result.needsHuman.questions?.length
          ? {
              questions: result.needsHuman.questions.slice(0, 20).map((q) => ({
                id: String(redact(q.id)).slice(0, 64),
                prompt: String(redact(q.prompt)).slice(0, 2000),
                ...(typeof q.required === "boolean" ? { required: q.required } : {}),
                ...(q.missingField ? { missingField: String(redact(q.missingField)).slice(0, 128) } : {}),
              })),
            }
          : {}),
        ...(result.needsHuman.missingFields?.length
          ? { missingFields: result.needsHuman.missingFields.slice(0, 32).map((f) => String(redact(f)).slice(0, 128)) }
          : {}),
      },
    } : {}),
    ...(result.diagnostics ? { diagnostics: result.diagnostics.slice(0, MAX_CONTRACT_DIAGNOSTICS).map((item) => ({ ...item, message: String(redact(item.message)).slice(0, 300) })) } : {}),
  };
  if (bounded.value !== undefined) bounded.value = redact(bounded.value);
  if (payloadByteSize(bounded) > maxBytes) {
    return {
      ...bounded,
      value: { truncated: true, reason: "result value exceeded the run payload bound" },
      diagnostics: [
        ...(bounded.diagnostics ?? []),
        { code: "RESULT_VALUE_TRUNCATED", message: "Result value exceeded the run payload bound." },
      ].slice(0, MAX_CONTRACT_DIAGNOSTICS),
    };
  }
  return bounded;
}
