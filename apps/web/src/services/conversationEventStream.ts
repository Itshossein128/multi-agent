import type { ConversationEvent } from "@multi-agent/types";
import { conversationService } from "./conversationService";

export type ConversationStreamStatus = "connecting" | "live" | "error" | "closed";

export interface ConversationEventStreamHandlers {
  onEvent: (event: ConversationEvent) => void;
  onEvents?: (events: ConversationEvent[]) => void;
  onStatus?: (status: ConversationStreamStatus) => void;
}

const BATCH_WINDOW_MS = 48;
const TERMINAL_EXCHANGE_TYPES = new Set<ConversationEvent["type"]>([
  "exchange.completed",
  "exchange.failed",
  "exchange.cancelled",
  "exchange.interrupted",
]);

/**
 * SSE client for conversation live events. Resumes after disconnect using the
 * last seen `sequence` (query param on reconnect; browsers also send
 * `Last-Event-ID` when the server sets SSE `id:` fields).
 */
export function createConversationEventStream(
  runId: string,
  conversationId: string,
  handlers: ConversationEventStreamHandlers,
  initialSequence = 0,
) {
  let sequence = Math.max(0, initialSequence);
  let closed = false;
  let source: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let lastStatus: ConversationStreamStatus | null = null;
  let pendingBatch: ConversationEvent[] = [];

  const emitStatus = (next: ConversationStreamStatus) => {
    if (lastStatus === next) return;
    lastStatus = next;
    handlers.onStatus?.(next);
  };

  const flushBatch = () => {
    if (batchTimer) {
      clearTimeout(batchTimer);
      batchTimer = undefined;
    }
    if (pendingBatch.length === 0) return;
    const batch = pendingBatch;
    pendingBatch = [];
    if (handlers.onEvents) {
      handlers.onEvents(batch);
    } else {
      for (const item of batch) handlers.onEvent(item);
    }
  };

  const enqueueEvent = (event: ConversationEvent) => {
    if (!handlers.onEvents) {
      handlers.onEvent(event);
      return;
    }
    pendingBatch.push(event);
    if (
      TERMINAL_EXCHANGE_TYPES.has(event.type) ||
      event.type.startsWith("exchange.approval_")
    ) {
      flushBatch();
      return;
    }
    if (!batchTimer) {
      batchTimer = setTimeout(flushBatch, BATCH_WINDOW_MS);
    }
  };

  const connect = () => {
    if (closed) return;
    emitStatus("connecting");
    source = new EventSource(conversationService.eventsUrl(runId, conversationId, sequence));
    source.onopen = () => {
      attempts = 0;
      emitStatus("live");
    };
    source.addEventListener("conversation-event", (message) => {
      let event: ConversationEvent;
      try {
        event = JSON.parse((message as MessageEvent).data) as ConversationEvent;
      } catch {
        return;
      }
      if (event.sequence <= sequence) return;
      sequence = event.sequence;
      emitStatus("live");
      enqueueEvent(event);
    });
    source.onerror = () => {
      flushBatch();
      source?.close();
      if (closed) return;
      emitStatus("error");
      const delay = Math.min(5000, 250 * 2 ** Math.min(attempts++, 4));
      reconnectTimer = setTimeout(connect, delay);
    };
  };

  connect();

  return {
    close: () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (batchTimer) clearTimeout(batchTimer);
      pendingBatch = [];
      source?.close();
      emitStatus("closed");
    },
    getSequence: () => sequence,
  };
};