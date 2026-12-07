import {
  extractDeliveryOutcome,
  type DeliveryOutcome,
  type DeliveryOutcomeItem,
  type Run,
} from "@multi-agent/types";
import { toast } from "@/store/useToastStore";

const notifiedDeliveryKeys = new Set<string>();
const MAX_NOTIFIED_KEYS = 500;

export function getRunDeliveryOutcome(
  run: Pick<Run, "result" | "output"> | null | undefined,
): DeliveryOutcome | undefined {
  return run?.result?.delivery ?? extractDeliveryOutcome(run?.output);
}

/** True when delivery requires user attention (needs review, blocked, or failed). */
export function isAttentionDeliveryOutcome(
  outcome: DeliveryOutcome | null | undefined,
): outcome is DeliveryOutcome {
  return Boolean(
    outcome &&
      (outcome.status === "needs_review" ||
        outcome.status === "blocked" ||
        outcome.status === "failed"),
  );
}

export interface DescribedDeliveryOutcome {
  tone: "warning" | "error" | "success";
  badgeLabel: string;
  summary: string;
  reason?: string;
  issues: string[];
  nextAction?: string;
  items: DeliveryOutcomeItem[];
}

export function describeDeliveryOutcome(outcome: DeliveryOutcome): DescribedDeliveryOutcome {
  const tone: DescribedDeliveryOutcome["tone"] =
    outcome.status === "failed"
      ? "error"
      : outcome.status === "delivered"
        ? "success"
        : "warning";

  const summary = outcome.summary;
  const issues = (outcome.issues ?? []).filter((issue) => Boolean(issue.trim()));
  const reason = outcome.reason?.trim() || issues[0];

  return {
    tone,
    badgeLabel: summary,
    summary,
    reason,
    issues,
    nextAction: outcome.nextAction?.trim() || undefined,
    items: outcome.items ?? [],
  };
}

/**
 * Emit a real-time toast notification once per observed run & delivery status
 * when a live run finishes with an attention-requiring delivery outcome.
 * Deduplicated across SSE replays and reconnects.
 */
export function notifyLiveDeliveryOutcome(
  runId: string,
  outcome: DeliveryOutcome | null | undefined,
): boolean {
  if (!runId || !isAttentionDeliveryOutcome(outcome)) return false;
  const key = `${runId}:${outcome.status}`;
  if (notifiedDeliveryKeys.has(key)) return false;
  if (notifiedDeliveryKeys.size >= MAX_NOTIFIED_KEYS) {
    const oldest = notifiedDeliveryKeys.values().next().value;
    if (oldest) notifiedDeliveryKeys.delete(oldest);
  }
  notifiedDeliveryKeys.add(key);

  const described = describeDeliveryOutcome(outcome);
  const message = described.reason
    ? `${described.summary} — ${described.reason}`
    : described.summary;
  toast(message, described.tone === "error" ? "error" : "warning");
  return true;
}

/** Reset deduplication state (for unit tests). */
export function resetDeliveryNotificationsForTests(): void {
  notifiedDeliveryKeys.clear();
}
