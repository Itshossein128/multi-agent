import type {
  AgentConversationSummary,
  ConversationEvent,
  ConversationExchangeView,
  ExchangePolicyDenial,
  ExchangeToolActivity,
} from "@multi-agent/types";

function readString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

function readExchange(payload: Record<string, unknown>): ConversationExchangeView | undefined {
  const raw = payload.exchange;
  if (!raw || typeof raw !== "object") return undefined;
  return raw as ConversationExchangeView;
}

function readTool(payload: Record<string, unknown>): ExchangeToolActivity | undefined {
  const raw = payload.tool ?? payload.toolActivity;
  if (!raw || typeof raw !== "object") return undefined;
  return raw as ExchangeToolActivity;
}

function readDenial(payload: Record<string, unknown>): ExchangePolicyDenial | undefined {
  const raw = payload.denial ?? payload.policyDenial;
  if (!raw || typeof raw !== "object") return undefined;
  return raw as ExchangePolicyDenial;
}

function patchExchange(
  exchanges: ConversationExchangeView[],
  exchangeId: string,
  patch: Partial<ConversationExchangeView>,
): ConversationExchangeView[] {
  return exchanges.map((exchange) =>
    exchange.id === exchangeId ? { ...exchange, ...patch } : exchange,
  );
}

function upsertExchange(exchanges: ConversationExchangeView[], next: ConversationExchangeView): ConversationExchangeView[] {
  const idx = exchanges.findIndex((e) => e.id === next.id);
  if (idx < 0) return [...exchanges, next].sort((a, b) => a.sequence - b.sequence);
  const copy = [...exchanges];
  copy[idx] = { ...copy[idx], ...next };
  return copy;
}

export function applyConversationEvent(
  event: ConversationEvent,
  state: {
    conversation: AgentConversationSummary | null;
    exchanges: ConversationExchangeView[];
    liveThinkingByExchangeId: Record<string, string>;
  },
): {
  conversation: AgentConversationSummary | null;
  exchanges: ConversationExchangeView[];
  liveThinkingByExchangeId: Record<string, string>;
  shouldRefreshDetail: boolean;
  shouldRefreshList: boolean;
} {
  let { conversation, exchanges, liveThinkingByExchangeId } = state;
  let shouldRefreshDetail = false;
  let shouldRefreshList = false;
  const exchangeId = event.exchangeId ?? readString(event.payload, "exchangeId");
  const payload = event.payload;

  const embedded = readExchange(payload);
  if (embedded) {
    exchanges = upsertExchange(exchanges, embedded);
  }

  switch (event.type) {
    case "conversation.updated":
      shouldRefreshList = true;
      if (conversation && event.conversationId === conversation.id) {
        conversation = {
          ...conversation,
          ...(typeof payload.availability === "string"
            ? { availability: payload.availability as AgentConversationSummary["availability"] }
            : {}),
          ...(typeof payload.availabilityMessage === "string"
            ? { availabilityMessage: payload.availabilityMessage }
            : {}),
          inProgress: payload.inProgress === true || conversation.inProgress,
        };
      }
      break;
    case "exchange.queued":
      if (exchangeId) {
        exchanges = patchExchange(exchanges, exchangeId, { status: "queued" });
      }
      shouldRefreshList = true;
      break;
    case "exchange.started":
      if (exchangeId) {
        exchanges = patchExchange(exchanges, exchangeId, { status: "running", startedAt: event.timestamp });
      }
      shouldRefreshList = true;
      break;
    case "exchange.thinking": {
      if (!exchangeId) break;
      const chunk =
        readString(payload, "text") ??
        readString(payload, "thoughts") ??
        readString(payload, "chunk") ??
        readString(payload, "delta") ??
        "";
      if (chunk) {
        liveThinkingByExchangeId = {
          ...liveThinkingByExchangeId,
          [exchangeId]: (liveThinkingByExchangeId[exchangeId] ?? "") + chunk,
        };
      }
      break;
    }
    case "exchange.tool_started":
    case "exchange.tool_completed":
    case "exchange.tool_failed": {
      const tool = readTool(payload);
      if (exchangeId && tool) {
        exchanges = exchanges.map((exchange) => {
          if (exchange.id !== exchangeId) return exchange;
          const existing = exchange.toolActivity.filter((t) => t.toolCallId !== tool.toolCallId);
          return { ...exchange, toolActivity: [...existing, tool] };
        });
      }
      break;
    }
    case "exchange.policy_denied": {
      const denial = readDenial(payload);
      if (exchangeId && denial) {
        exchanges = exchanges.map((exchange) => {
          if (exchange.id !== exchangeId) return exchange;
          return { ...exchange, policyDenials: [...exchange.policyDenials, denial] };
        });
      }
      break;
    }
    case "exchange.approval_requested":
    case "exchange.approval_resolved":
      shouldRefreshDetail = true;
      shouldRefreshList = true;
      break;
    case "exchange.completed":
    case "exchange.failed":
    case "exchange.cancelled":
    case "exchange.interrupted":
      if (exchangeId) {
        liveThinkingByExchangeId = { ...liveThinkingByExchangeId };
        delete liveThinkingByExchangeId[exchangeId];
      }
      shouldRefreshDetail = true;
      shouldRefreshList = true;
      break;
    default:
      break;
  }

  return { conversation, exchanges, liveThinkingByExchangeId, shouldRefreshDetail, shouldRefreshList };
}