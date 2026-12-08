/**
 * Startup crash recovery and retention pruning (Feature 024 / US6).
 */

import { nowIso } from "@multi-agent/types";
import type { ConversationCoordinator } from "./conversationCoordinator";
import type { ConversationStoreContract } from "./contracts";

export interface ConversationRecoveryDeps {
  store: ConversationStoreContract;
  coordinator: ConversationCoordinator;
  pump?: (conversationId: string) => void | Promise<void>;
  ownerId?: string;
  leaseDurationMs?: number;
}

/**
 * Claim conversations with expired leases:
 * - running user exchanges → interrupted (SERVER_RESTART), never auto-replayed
 * - remaining queued user exchanges → pumped
 */
export async function recoverInterruptedConversations(
  deps: ConversationRecoveryDeps,
): Promise<{ interrupted: string[]; resumed: string[] }> {
  const interrupted: string[] = [];
  const resumed: string[] = [];
  const ownerId = deps.ownerId ?? deps.coordinator.getOwnerId();
  const leaseDurationMs = deps.leaseDurationMs ?? 120_000;
  const expiredIds = deps.store.listExpiredLeaseConversationIds
    ? await deps.store.listExpiredLeaseConversationIds()
    : [];

  for (const conversationId of expiredIds) {
    const claim = await deps.store.claimLease(conversationId, ownerId, leaseDurationMs);
    if (!claim) continue;

    const exchanges = await deps.store.listExchanges(conversationId);
    for (const exchange of exchanges) {
      if (exchange.source === "user" && exchange.status === "running") {
        await deps.store.updateExchange(exchange.id, {
          status: "interrupted",
          errorCode: "SERVER_RESTART",
          errorMessage: "Server restarted while this exchange was running.",
          completedAt: nowIso(),
        });
        await deps.store.appendEvent({
          tenantId: exchange.tenantId,
          conversationId,
          exchangeId: exchange.id,
          type: "exchange.interrupted",
          payload: { errorCode: "SERVER_RESTART" },
        });
        interrupted.push(exchange.id);
      }
      if (exchange.source === "user" && exchange.status === "waiting_for_approval") {
        await deps.store.updateExchange(exchange.id, {
          status: "interrupted",
          errorCode: "SERVER_RESTART",
          errorMessage: "Server restarted while waiting for approval.",
          completedAt: nowIso(),
        });
        await deps.store.appendEvent({
          tenantId: exchange.tenantId,
          conversationId,
          exchangeId: exchange.id,
          type: "exchange.interrupted",
          payload: { errorCode: "SERVER_RESTART" },
        });
        const approvals = await deps.store.listApprovals(conversationId, exchange.id);
        for (const approval of approvals) {
          if (approval.status === "requested") {
            await deps.store.updateApproval(approval.id, {
              status: "cancelled",
              resolvedAt: nowIso(),
            });
          }
        }
        interrupted.push(exchange.id);
      }
    }

    await deps.store.releaseLease(conversationId, ownerId);
    const hasQueued = (await deps.store.listExchanges(conversationId))
      .some((e) => e.source === "user" && e.status === "queued");
    if (hasQueued) {
      resumed.push(conversationId);
      await deps.pump?.(conversationId);
    }
  }

  return { interrupted, resumed };
}

/**
 * Clear latest_session_id past retention_expires_at while retaining readable history.
 */
export async function pruneExpiredConversationSessions(
  store: ConversationStoreContract,
  now = new Date(),
): Promise<number> {
  const conversations = await store.listByRun
    ? [] // store has no global list; prune per known conversations via expired lease helper if present
    : [];
  void conversations;
  void now;
  // Best-effort: when store exposes listExpiredLeaseConversationIds style helpers for retention,
  // callers can pass run-scoped lists. Postgres adapter can extend this later.
  let pruned = 0;
  const retentionLister = store as ConversationStoreContract & {
    listByRetention?: (now: Date) => Promise<string[]>;
  };
  if (typeof retentionLister.listByRetention === "function") {
    const ids = await retentionLister.listByRetention(now);
    for (const id of ids) {
      const conversation = await store.getConversation(id);
      if (!conversation?.latestSessionId) continue;
      if (Date.parse(conversation.retentionExpiresAt) > now.getTime()) continue;
      await store.updateConversation(id, {
        latestSessionId: undefined,
        availabilityState: conversation.availabilityState === "active"
          ? "session_unavailable"
          : conversation.availabilityState,
        availabilityReason: "retention_expired",
      });
      pruned += 1;
    }
  }
  return pruned;
}

export function startConversationRetentionPruner(
  store: ConversationStoreContract,
  intervalMs = 60 * 60 * 1000,
): () => void {
  const timer = setInterval(() => {
    void pruneExpiredConversationSessions(store).catch(() => {});
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
