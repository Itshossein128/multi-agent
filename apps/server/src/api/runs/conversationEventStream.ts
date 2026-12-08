import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { ConversationStoreContract } from "../../runtime/conversation";

const KEEPALIVE_MS = 15_000;

export function streamConversationEvents(
  context: Context,
  store: ConversationStoreContract,
  conversationId: string,
  after: number,
) {
  return streamSSE(context, async (stream) => {
    let sequence = after;
    let resolve: (() => void) | undefined;
    let wakeVersion = 0;
    const wake = () => {
      wakeVersion += 1;
      resolve?.();
    };
    const unsubscribe = store.subscribe(conversationId, wake);
    const keepalive = setInterval(() => {
      if (!stream.aborted) {
        void stream.writeSSE({ event: "keepalive", data: "" }).catch(() => wake());
      } else {
        wake();
      }
    }, KEEPALIVE_MS);
    keepalive.unref?.();
    stream.onAbort(wake);
    try {
      while (!stream.aborted) {
        const pending = await store.listEventsAfter(conversationId, sequence);
        for (const event of pending) {
          await stream.writeSSE({
            id: String(event.sequence),
            event: "conversation-event",
            data: JSON.stringify(event),
          });
          sequence = event.sequence;
        }
        if ((await store.listEventsAfter(conversationId, sequence)).length) continue;

        const observedVersion = wakeVersion;
        await new Promise<void>((done) => {
          resolve = done;
          if (wakeVersion !== observedVersion) done();
        });
        resolve = undefined;
      }
    } finally {
      clearInterval(keepalive);
      unsubscribe();
    }
  });
}
