import type { RunEvent } from "@multi-agent/types";
import { runService } from "./runService";

export type RunStreamStatus = "connecting" | "live" | "error" | "closed";

export interface RunEventStreamHandlers {
  onEvent: (event: RunEvent) => void;
  /** Optional batched handler for high-throughput SSE bursts (reduces React re-renders). */
  onEvents?: (events: RunEvent[]) => void;
  onStatus?: (status: RunStreamStatus) => void;
}

const BATCH_WINDOW_MS = 48;
const TERMINAL_TYPES = new Set(["run.completed", "run.failed", "run.cancelled"]);

export function createRunEventStream(
  runId: string,
  handlers: RunEventStreamHandlers,
  initialSequence = 0,
) {
  let sequence = Math.max(0, initialSequence);
  let closed = false;
  let source: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let lastStatus: RunStreamStatus | null = null;
  let pendingBatch: RunEvent[] = [];

  const emitStatus = (next: RunStreamStatus) => {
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

  const enqueueEvent = (event: RunEvent) => {
    if (!handlers.onEvents) {
      handlers.onEvent(event);
      return;
    }
    pendingBatch.push(event);
    if (TERMINAL_TYPES.has(event.type) || event.type.startsWith("human_approval.")) {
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
    source = new EventSource(runService.eventsUrl(runId, sequence));
    source.onopen = () => {
      attempts = 0;
      emitStatus("live");
    };
    source.addEventListener("run-event", (message) => {
      let event: RunEvent;
      try {
        event = JSON.parse((message as MessageEvent).data) as RunEvent;
      } catch {
        return;
      }
      if (event.sequence <= sequence) return;
      sequence = event.sequence;
      emitStatus("live");
      enqueueEvent(event);
      if (TERMINAL_TYPES.has(event.type)) {
        flushBatch();
        closed = true;
        source?.close();
        emitStatus("closed");
      }
    });
    source.addEventListener("run-end", () => {
      flushBatch();
      closed = true;
      source?.close();
      emitStatus("closed");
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
  };
}
