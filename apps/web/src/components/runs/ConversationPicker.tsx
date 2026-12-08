"use client";

import { CheckCircle2, Loader2, MessageSquare, Sparkles } from "lucide-react";
import type { AgentConversationSummary } from "@multi-agent/types";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/formatRelativeTime";

function availabilityTone(availability: AgentConversationSummary["availability"]): string {
  switch (availability) {
    case "continuable":
      return "border-emerald-700/50 bg-emerald-950/30 text-emerald-300";
    case "call_in_progress":
      return "border-amber-700/50 bg-amber-950/30 text-amber-300";
    case "not_permitted":
      return "border-zinc-700 bg-zinc-900/50 text-zinc-400";
    default:
      return "border-zinc-700 bg-zinc-900/40 text-zinc-400";
  }
}

export interface ConversationPickerProps {
  conversations: AgentConversationSummary[];
  selectedId: string | null;
  defaultConversationId: string | null;
  onSelect: (conversationId: string) => void;
}

export function ConversationPicker({
  conversations,
  selectedId,
  defaultConversationId,
  onSelect,
}: ConversationPickerProps) {
  if (conversations.length === 0) {
    return (
      <p className="text-xs text-zinc-500">No agent conversations recorded for this run yet.</p>
    );
  }

  const sorted = [...conversations].sort((a, b) => {
    if (a.isFinalOutputProducer !== b.isFinalOutputProducer) {
      return a.isFinalOutputProducer ? -1 : 1;
    }
    return a.lastActivityAt < b.lastActivityAt ? 1 : -1;
  });

  return (
    <ul className="space-y-1.5" aria-label="Agent conversations">
      {sorted.map((conversation) => {
        const selected = conversation.id === selectedId;
        const isDefault = conversation.id === defaultConversationId;
        const isFresh = conversation.origin === "fresh_with_run_context";
        const studioHistory = conversation.continuationKind === "studio_history";

        return (
          <li key={conversation.id}>
            <button
              type="button"
              onClick={() => onSelect(conversation.id)}
              className={cn(
                "w-full rounded-lg border px-3 py-2.5 text-left transition-colors",
                selected
                  ? "border-indigo-500/60 bg-indigo-950/25 ring-1 ring-indigo-500/30"
                  : "border-zinc-800 bg-zinc-950/50 hover:border-zinc-700 hover:bg-zinc-900/60",
              )}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
                <span className="text-sm font-medium text-zinc-100">{conversation.agentName}</span>
                <span className="text-xs text-zinc-500">· {conversation.nodeName}</span>
                {conversation.inProgress && (
                  <Loader2 className="h-3 w-3 animate-spin text-indigo-400" aria-label="In progress" />
                )}
                {conversation.isFinalOutputProducer && (
                  <span className="rounded border border-emerald-800/60 bg-emerald-950/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">
                    Final output
                  </span>
                )}
                {isDefault && (
                  <span className="rounded border border-indigo-800/50 bg-indigo-950/40 px-1.5 py-0.5 text-[10px] text-indigo-300">
                    Suggested
                  </span>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap gap-1">
                <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                  {conversation.provider}
                </span>
                {conversation.turnNumber > 0 && (
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    Turn {conversation.turnNumber}
                  </span>
                )}
                {conversation.branchKey && (
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    Branch {conversation.branchKey}
                  </span>
                )}
                {conversation.fanoutItemLabel && (
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    {conversation.fanoutItemLabel}
                  </span>
                )}
                {conversation.fanoutItemIndex != null && !conversation.fanoutItemLabel && (
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    Item {conversation.fanoutItemIndex + 1}
                  </span>
                )}
                {conversation.subgraphPath && conversation.subgraphPath.length > 0 && (
                  <span
                    className="max-w-[12rem] truncate rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400"
                    title={conversation.subgraphPath.join(" → ")}
                  >
                    Subgraph: {conversation.subgraphPath.join(" → ")}
                  </span>
                )}
                {studioHistory && (
                  <span className="rounded border border-sky-800/40 bg-sky-950/30 px-1.5 py-0.5 text-[10px] text-sky-300">
                    Studio-managed history
                  </span>
                )}
                {isFresh && (
                  <span className="inline-flex items-center gap-0.5 rounded border border-violet-800/40 bg-violet-950/30 px-1.5 py-0.5 text-[10px] text-violet-300">
                    <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                    New conversation
                  </span>
                )}
                {conversation.legacyPlaceholder && (
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">Legacy call</span>
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    "inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]",
                    availabilityTone(conversation.availability),
                  )}
                >
                  {conversation.availability === "continuable" && (
                    <CheckCircle2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate" title={conversation.availabilityMessage}>
                    {conversation.availabilityMessage}
                  </span>
                </span>
                {conversation.pendingUserCount > 0 && (
                  <span className="text-[10px] text-zinc-500">
                    {conversation.pendingUserCount} queued
                  </span>
                )}
                <span className="text-[10px] text-zinc-500" title={conversation.lastActivityAt}>
                  Active {formatRelativeTime(conversation.lastActivityAt)}
                </span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}