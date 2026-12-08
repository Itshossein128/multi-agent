"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, MessageSquare } from "lucide-react";
import type {
  AgentConversationSummary,
  ConversationExchangeView,
  RunConversationsResponse,
} from "@multi-agent/types";
import { CONVERSATION_DEFAULTS } from "@multi-agent/types";
import { ConversationPicker } from "@/components/runs/ConversationPicker";
import { ConversationThread } from "@/components/runs/ConversationThread";
import { ConversationComposer } from "@/components/runs/ConversationComposer";
import { conversationService } from "@/services/conversationService";
import { createConversationEventStream } from "@/services/conversationEventStream";
import { applyConversationEvent } from "@/lib/conversationEventMerge";
import { ApiRequestError } from "@/services/requestJson";
import { cn } from "@/lib/utils";

const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting_for_human"]);

export interface AgentConversationsSectionProps {
  runId: string;
  runStatus?: string;
  onMetaChange?: (meta: { activeUserExchangesCount: number }) => void;
}

export function AgentConversationsSection({
  runId,
  runStatus,
  onMetaChange,
}: AgentConversationsSectionProps) {
  const [expanded, setExpanded] = useState(true);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [list, setList] = useState<RunConversationsResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<AgentConversationSummary | null>(null);
  const [exchanges, setExchanges] = useState<ConversationExchangeView[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [liveThinkingByExchangeId, setLiveThinkingByExchangeId] = useState<Record<string, string>>({});
  const [streamStatus, setStreamStatus] = useState<"connecting" | "live" | "error" | "closed">("closed");
  const refreshDetailRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const streamStateRef = useRef({
    conversation: null as AgentConversationSummary | null,
    exchanges: [] as ConversationExchangeView[],
    liveThinkingByExchangeId: {} as Record<string, string>,
  });

  const runActive = Boolean(runStatus && ACTIVE_RUN_STATUSES.has(runStatus));
  const maxMessageChars = list?.maxMessageChars ?? CONVERSATION_DEFAULTS.maxMessageChars;
  const maxPending = list?.maxPendingPerConversation ?? CONVERSATION_DEFAULTS.maxPendingPerConversation;

  const refreshList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const response = await conversationService.listRunConversations(runId);
      setList(response);
      onMetaChange?.({ activeUserExchangesCount: response.activeUserExchangesCount });
      setSelectedId((prev) => {
        if (prev && response.conversations.some((c) => c.id === prev)) return prev;
        if (response.defaultConversationId) return response.defaultConversationId;
        return null;
      });
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.status === 404) {
        setList(null);
        setListError(null);
      } else {
        setListError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      setListLoading(false);
    }
  }, [runId, onMetaChange]);

  const refreshDetail = useCallback(async () => {
    if (!selectedId) {
      setConversation(null);
      setExchanges([]);
      return;
    }
    setDetailLoading(true);
    try {
      const detail = await conversationService.getConversation(runId, selectedId);
      setConversation(detail.conversation);
      setExchanges(detail.exchanges);
      setList((prev) =>
        prev
          ? {
              ...prev,
              conversations: prev.conversations.map((c) =>
                c.id === detail.conversation.id ? detail.conversation : c,
              ),
            }
          : prev,
      );
    } catch (cause) {
      setListError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDetailLoading(false);
    }
  }, [runId, selectedId]);

  refreshDetailRef.current = refreshDetail;
  streamStateRef.current = { conversation, exchanges, liveThinkingByExchangeId };

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  useEffect(() => {
    if (!runActive) return undefined;
    const timer = window.setInterval(() => {
      void refreshList();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [runActive, refreshList]);

  useEffect(() => {
    void refreshDetail();
    setLiveThinkingByExchangeId({});
  }, [refreshDetail]);

  useEffect(() => {
    if (!selectedId) return;
    const stream = createConversationEventStream(
      runId,
      selectedId,
      {
        onEvent: (event) => {
          const merged = applyConversationEvent(event, streamStateRef.current);
          streamStateRef.current = {
            conversation: merged.conversation,
            exchanges: merged.exchanges,
            liveThinkingByExchangeId: merged.liveThinkingByExchangeId,
          };
          if (merged.conversation) setConversation(merged.conversation);
          setExchanges(merged.exchanges);
          setLiveThinkingByExchangeId(merged.liveThinkingByExchangeId);
          if (merged.shouldRefreshList) void refreshList();
          if (merged.shouldRefreshDetail) void refreshDetailRef.current?.();
        },
        onStatus: setStreamStatus,
      },
      0,
    );

    return () => {
      stream.close();
    };
  }, [runId, selectedId, refreshList]);

  const selectedConversation = useMemo(() => {
    if (conversation) return conversation;
    return list?.conversations.find((c) => c.id === selectedId) ?? null;
  }, [conversation, list?.conversations, selectedId]);

  const pendingUserCount = selectedConversation?.pendingUserCount ?? 0;

  const handleSubmit = async (message: string, submissionId: string) => {
    if (!selectedId) return;
    const result = await conversationService.submitConversationMessage(runId, selectedId, {
      message,
      submissionId,
    });
    setExchanges((prev) => {
      const idx = prev.findIndex((e) => e.id === result.exchange.id);
      if (idx < 0) return [...prev, result.exchange].sort((a, b) => a.sequence - b.sequence);
      const copy = [...prev];
      copy[idx] = result.exchange;
      return copy;
    });
    await refreshList();
    if (!result.idempotentReplay) {
      await refreshDetail();
    }
  };

  const handleStartFresh = async (input: {
    agentId: string;
    sourceConversationId?: string;
    initialMessage?: string;
    submissionId: string;
  }) => {
    const result = await conversationService.startFreshConversation(runId, {
      confirmed: true,
      agentId: input.agentId,
      sourceConversationId: input.sourceConversationId,
      initialMessage: input.initialMessage,
      submissionId: input.submissionId,
    });
    await refreshList();
    setSelectedId(result.conversation.id);
    setConversation(result.conversation);
    if (result.initialExchange) {
      setExchanges([result.initialExchange]);
    } else {
      await refreshDetail();
    }
  };

  const handleCancelExchange = async (exchangeId: string) => {
    if (!selectedId) return;
    await conversationService.cancelConversationExchange(runId, selectedId, exchangeId);
    await refreshDetail();
    await refreshList();
  };

  return (
    <section
      className="rounded-xl border border-zinc-800 bg-zinc-900/30"
      aria-label="Agent conversations"
    >
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-indigo-400" aria-hidden="true" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Agent conversations
          </h2>
          {listLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500" />}
          {streamStatus === "live" && selectedId && (
            <span className="rounded bg-emerald-950/50 px-1.5 py-0.5 text-[10px] text-emerald-400">Live</span>
          )}
        </div>
        {expanded ? (
          <ChevronUp className="h-4 w-4 text-zinc-500" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-4 w-4 text-zinc-500" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="space-y-4 border-t border-zinc-800 px-4 pb-4 pt-3">
          {runActive && <MidRunBanner />}

          {listError && (
            <p role="alert" className="rounded-lg border border-red-800/50 bg-red-950/20 px-3 py-2 text-xs text-red-300">
              {listError}
            </p>
          )}

          {listLoading && !list && (
            <p className="flex items-center gap-2 text-xs text-zinc-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Loading conversations…
            </p>
          )}

          {!listLoading && list && list.conversations.length === 0 && !listError && (
            <p className="text-xs text-zinc-500">No agent conversations recorded for this run yet.</p>
          )}

          {list && list.conversations.length > 0 && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
              <ConversationPicker
                conversations={list.conversations}
                selectedId={selectedId}
                defaultConversationId={list.defaultConversationId}
                onSelect={setSelectedId}
              />
              <div className="min-w-0 space-y-3">
                {selectedConversation && (
                  <ConversationThread
                    runId={runId}
                    conversation={selectedConversation}
                    exchanges={exchanges}
                    liveThinkingByExchangeId={liveThinkingByExchangeId}
                    loading={detailLoading}
                    onCancelExchange={(id) => void handleCancelExchange(id)}
                    onRefresh={() => void refreshDetail()}
                  />
                )}
                <ConversationComposer
                  conversation={selectedConversation}
                  maxMessageChars={maxMessageChars}
                  maxPendingPerConversation={maxPending}
                  pendingUserCount={pendingUserCount}
                  sourceConversationForFresh={selectedConversation}
                  onSubmit={handleSubmit}
                  onStartFresh={(input) => handleStartFresh(input)}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function MidRunBanner() {
  return (
    <div className="flex gap-2 rounded-lg border border-amber-800/50 bg-amber-950/20 px-3 py-2 text-xs text-amber-100">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
      <p>
        This run is still active. You can message agents whose calls have finished immediately; messages to an agent
        whose workflow call is in progress will queue and run in order. Cancelling the run does not cancel your direct
        conversation exchanges.
      </p>
    </div>
  );
}