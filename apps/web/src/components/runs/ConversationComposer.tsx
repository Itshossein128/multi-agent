"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, MessageSquarePlus, Send } from "lucide-react";
import type { AgentConversationSummary } from "@multi-agent/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

export interface ConversationComposerProps {
  conversation: AgentConversationSummary | null;
  maxMessageChars: number;
  maxPendingPerConversation: number;
  pendingUserCount: number;
  sourceConversationForFresh?: AgentConversationSummary | null;
  onSubmit: (message: string, submissionId: string) => Promise<void>;
  onStartFresh?: (input: {
    agentId: string;
    sourceConversationId?: string;
    initialMessage?: string;
    submissionId: string;
  }) => Promise<void>;
}

function newSubmissionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

export function ConversationComposer({
  conversation,
  maxMessageChars,
  maxPendingPerConversation,
  pendingUserCount,
  sourceConversationForFresh,
  onSubmit,
  onStartFresh,
}: ConversationComposerProps) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submissionIdRef = useRef<string>(newSubmissionId());
  const lastAttemptMessageRef = useRef("");

  const [freshOpen, setFreshOpen] = useState(false);
  const [freshMessage, setFreshMessage] = useState("");
  const [freshBusy, setFreshBusy] = useState(false);
  const [freshError, setFreshError] = useState("");
  const freshSubmissionIdRef = useRef<string>(newSubmissionId());

  const charsLeft = maxMessageChars - message.length;
  const freshCharsLeft = maxMessageChars - freshMessage.length;

  const canSend = Boolean(
    conversation?.canSendMessage &&
      message.trim().length > 0 &&
      message.length <= maxMessageChars &&
      pendingUserCount < maxPendingPerConversation,
  );

  const sendDisabledReason = useMemo(() => {
    if (!conversation) return "Select a conversation to message an agent.";
    if (!conversation.canSendMessage) return conversation.availabilityMessage;
    if (pendingUserCount >= maxPendingPerConversation) {
      return `This conversation already has ${maxPendingPerConversation} queued messages. Wait for one to finish before sending more.`;
    }
    return "";
  }, [conversation, maxPendingPerConversation, pendingUserCount]);

  const showFreshAction = Boolean(
    conversation &&
      !conversation.canSendMessage &&
      conversation.canStartFresh &&
      onStartFresh &&
      sourceConversationForFresh,
  );

  const resetSubmissionForNewSend = useCallback(() => {
    submissionIdRef.current = newSubmissionId();
    lastAttemptMessageRef.current = "";
  }, []);

  useEffect(() => {
    resetSubmissionForNewSend();
    setMessage("");
    setError("");
  }, [conversation?.id, resetSubmissionForNewSend]);

  const submit = async () => {
    if (!canSend || busy) return;
    const trimmed = message.trim();
    if (!trimmed) return;
    if (trimmed !== lastAttemptMessageRef.current) {
      submissionIdRef.current = newSubmissionId();
    }
    lastAttemptMessageRef.current = trimmed;
    setBusy(true);
    setError("");
    try {
      await onSubmit(trimmed, submissionIdRef.current);
      setMessage("");
      resetSubmissionForNewSend();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmFresh = async () => {
    if (!onStartFresh || !sourceConversationForFresh || freshBusy) return;
    const trimmed = freshMessage.trim();
    if (trimmed.length > maxMessageChars) {
      setFreshError(`Message must be at most ${maxMessageChars} characters.`);
      return;
    }
    setFreshBusy(true);
    setFreshError("");
    try {
      await onStartFresh({
        agentId: sourceConversationForFresh.agentId,
        sourceConversationId: sourceConversationForFresh.id,
        initialMessage: trimmed || undefined,
        submissionId: freshSubmissionIdRef.current,
      });
      setFreshOpen(false);
      setFreshMessage("");
      freshSubmissionIdRef.current = newSubmissionId();
    } catch (cause) {
      setFreshError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setFreshBusy(false);
    }
  };

  return (
    <div className="space-y-2 border-t border-zinc-800 pt-3">
      {sendDisabledReason && !conversation?.canSendMessage && (
        <p className="text-xs text-zinc-400">{sendDisabledReason}</p>
      )}

      {showFreshAction && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5 text-xs"
          onClick={() => {
            freshSubmissionIdRef.current = newSubmissionId();
            setFreshError("");
            setFreshOpen(true);
          }}
        >
          <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
          Start new conversation with Run context
        </Button>
      )}

      <label className="block text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
        Message agent
      </label>
      <textarea
        rows={4}
        aria-label="Message to agent"
        disabled={!conversation?.canSendMessage || busy}
        placeholder={
          conversation?.canSendMessage
            ? "Type a direct instruction for this agent…"
            : "Messaging is unavailable for this conversation"
        }
        className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-2 focus:outline-indigo-400 disabled:cursor-not-allowed disabled:opacity-60"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        maxLength={maxMessageChars}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={
            charsLeft < 500 ? "text-xs text-amber-400" : "text-xs text-zinc-600"
          }
        >
          {message.length.toLocaleString()} / {maxMessageChars.toLocaleString()}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={!canSend || busy}
          className="gap-1.5"
          onClick={() => void submit()}
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {busy ? "Sending…" : "Send"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={freshOpen}
        title="Start a new conversation?"
        description="This creates a separate conversation seeded with bounded Run context (input, source call output, and final result). It does not resume the provider session for the original call."
        confirmLabel={freshBusy ? "Creating…" : "Start new conversation"}
        cancelLabel="Cancel"
        busy={freshBusy}
        onCancel={() => {
          if (!freshBusy) setFreshOpen(false);
        }}
        onConfirm={() => void confirmFresh()}
      />

      {freshOpen && (
        <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Optional first message
          </label>
          <textarea
            rows={3}
            aria-label="Initial message for new conversation"
            disabled={freshBusy}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-2 focus:outline-indigo-400"
            placeholder="Optional message to enqueue immediately"
            value={freshMessage}
            onChange={(e) => setFreshMessage(e.target.value)}
            maxLength={maxMessageChars}
          />
          <p className="text-[10px] text-zinc-600">
            {freshMessage.length.toLocaleString()} / {maxMessageChars.toLocaleString()}
            {freshCharsLeft < 500 && <span className="text-amber-400"> · near limit</span>}
          </p>
          {freshError && (
            <p role="alert" className="text-xs text-red-300">
              {freshError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}