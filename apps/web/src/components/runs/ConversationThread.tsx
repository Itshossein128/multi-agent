"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  AgentConversationSummary,
  ConversationApprovalView,
  ConversationExchangeView,
  ExchangePolicyDenial,
  ExchangeToolActivity,
} from "@multi-agent/types";
import { ReadableContent } from "@/components/runs/ReadableContent";
import { formatAgentTextForReading } from "@/lib/readableAgentText";
import { Button } from "@/components/ui/button";
import { conversationService } from "@/services/conversationService";
import { formatDateTime } from "@/lib/formatDateTime";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<ConversationExchangeView["status"], string> = {
  queued: "Queued",
  running: "Running",
  waiting_for_approval: "Waiting for approval",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

function statusTone(status: ConversationExchangeView["status"]): string {
  switch (status) {
    case "completed":
      return "text-emerald-400";
    case "failed":
    case "cancelled":
      return "text-red-400";
    case "interrupted":
      return "text-amber-400";
    case "running":
    case "waiting_for_approval":
      return "text-indigo-400";
    default:
      return "text-zinc-400";
  }
}

function policyCategoryTone(category: ExchangePolicyDenial["category"]): string {
  switch (category) {
    case "workspace":
      return "border-rose-800/50 bg-rose-950/20 text-rose-200";
    case "budget":
      return "border-amber-800/50 bg-amber-950/20 text-amber-200";
    default:
      return "border-zinc-700 bg-zinc-900/50 text-zinc-300";
  }
}

function ToolChip({ tool }: { tool: ExchangeToolActivity }) {
  const tone =
    tool.status === "completed"
      ? "border-emerald-800/50 text-emerald-300"
      : tool.status === "failed" || tool.status === "denied"
        ? "border-red-800/50 text-red-300"
        : "border-zinc-700 text-zinc-300";
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]", tone)}
      title={tool.deniedReason ?? tool.summary}
    >
      <Wrench className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
      {tool.name}
      <span className="opacity-70">· {tool.status}</span>
    </span>
  );
}

function ConversationApprovalCard({
  runId,
  conversationId,
  exchangeId,
  approval,
  onResolved,
}: {
  runId: string;
  conversationId: string;
  exchangeId: string;
  approval: ConversationApprovalView;
  onResolved?: () => void;
}) {
  const inFlight = useRef(false);
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState<"approved" | "rejected" | null>(null);
  const [error, setError] = useState("");
  const allowed = approval.viewerAllowedDecisions ?? (approval.canDecide ? ["approved", "rejected"] : []);
  const canDecide = approval.status === "requested" && approval.canDecide !== false && allowed.length > 0;

  const decide = async (decision: "approved" | "rejected") => {
    if (!canDecide || inFlight.current || !allowed.includes(decision)) return;
    inFlight.current = true;
    setBusy(decision);
    setError("");
    try {
      await conversationService.resolveConversationApproval(runId, conversationId, exchangeId, approval.id, {
        decision,
        response: response.trim() || undefined,
      });
      onResolved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-amber-700/50 bg-amber-950/15 p-3 text-sm">
      <p className="text-xs font-semibold uppercase tracking-wider text-amber-300">Approval required</p>
      <p className="text-zinc-100">{approval.message}</p>
      {approval.toolId && <p className="text-xs text-zinc-500">Tool: {approval.toolId}</p>}
      {approval.status !== "requested" && (
        <p className="text-xs text-zinc-400">
          {approval.status === "approved" ? "Approved" : approval.status === "rejected" ? "Rejected" : approval.status}
          {approval.resolvedAt ? ` · ${formatDateTime(approval.resolvedAt)}` : ""}
        </p>
      )}
      {canDecide && (
        <>
          <textarea
            rows={2}
            aria-label="Approval response"
            placeholder="Optional response"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-2 focus:outline-indigo-400"
            value={response}
            onChange={(e) => setResponse(e.target.value)}
          />
          <div className="flex gap-2">
            {allowed.includes("approved") && (
              <Button size="sm" disabled={busy !== null} onClick={() => void decide("approved")}>
                {busy === "approved" ? "Approving…" : "Approve"}
              </Button>
            )}
            {allowed.includes("rejected") && (
              <Button size="sm" variant="destructive" disabled={busy !== null} onClick={() => void decide("rejected")}>
                {busy === "rejected" ? "Rejecting…" : "Reject"}
              </Button>
            )}
          </div>
        </>
      )}
      {!canDecide && approval.status === "requested" && (
        <p className="text-xs text-zinc-400">An authorized reviewer must resolve this approval.</p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function ExchangeCard({
  exchange,
  conversation,
  liveThinking,
  runId,
  onCancel,
  onRefresh,
}: {
  exchange: ConversationExchangeView;
  conversation: AgentConversationSummary;
  liveThinking?: string;
  runId: string;
  onCancel?: (exchangeId: string) => void;
  onRefresh?: () => void;
}) {
  const isWorkflow = exchange.source === "workflow";
  const isUser = exchange.source === "user";
  const [showRawPrompt, setShowRawPrompt] = useState(false);
  const promptInfo = useMemo(
    () => (isWorkflow && exchange.message ? formatAgentTextForReading(exchange.message) : null),
    [isWorkflow, exchange.message],
  );
  const isPromptTruncated = exchange.messageTruncated || Boolean(promptInfo?.truncatedJson);
  const cancellable =
    isUser && ["queued", "running", "waiting_for_approval"].includes(exchange.status);
  const thinkingText = liveThinking?.trim();
  const showThinking =
    Boolean(thinkingText) &&
    ["running", "waiting_for_approval"].includes(exchange.status);

  return (
    <article
      className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/50 p-3"
      aria-label={`Exchange ${exchange.sequence}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-zinc-400">#{exchange.sequence}</span>
          {isWorkflow ? (
            <span className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-zinc-300">
              Workflow prompt
            </span>
          ) : (
            <span className="text-zinc-300">
              {exchange.senderDisplayName ?? "You"}
            </span>
          )}
          {isPromptTruncated && (
            <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-amber-300">Message truncated</span>
          )}
          {isWorkflow && promptInfo?.formattedFromJson && (
            <button
              type="button"
              onClick={() => setShowRawPrompt((prev) => !prev)}
              className="rounded border border-zinc-800 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
            >
              {showRawPrompt ? "Formatted" : "Raw JSON"}
            </button>
          )}
        </div>
        <ExchangeStatusRow exchange={exchange} cancellable={cancellable} onCancel={onCancel} />
      </header>

      {exchange.message && (
        <div>
          {isWorkflow && conversation.continuationKind === "studio_history" && exchange.sequence === 1 && (
            <p className="mb-1 text-[10px] uppercase tracking-wider text-sky-400">Studio-managed history</p>
          )}
          {showRawPrompt ? (
            <pre
              dir="ltr"
              className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-zinc-950/80 p-3 font-mono text-xs leading-relaxed text-zinc-300"
            >
              {exchange.message}
            </pre>
          ) : (
            <ReadableContent text={exchange.message} variant="box" />
          )}
        </div>
      )}

      {showThinking && (
        <div className="rounded-md border border-indigo-900/40 bg-indigo-950/15 p-2">
          <p className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            Thinking
          </p>
          <ReadableContent text={thinkingText!} variant="inline" />
        </div>
      )}

      {exchange.toolActivity.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {exchange.toolActivity.map((tool) => (
            <ToolChip key={tool.toolCallId} tool={tool} />
          ))}
        </div>
      )}

      {exchange.policyDenials.map((denial, idx) => (
        <div
          key={`${denial.code}-${idx}`}
          className={cn(
            "flex gap-2 rounded-lg border px-3 py-2 text-xs",
            policyCategoryTone(denial.category),
          )}
        >
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-medium">{denial.message}</p>
            <p className="mt-0.5 font-mono text-[10px] opacity-80">{denial.code}</p>
          </div>
        </div>
      ))}

      {exchange.approvals.map((approval) => (
        <ConversationApprovalCard
          key={approval.id}
          runId={runId}
          conversationId={exchange.conversationId}
          exchangeId={exchange.id}
          approval={approval}
          onResolved={onRefresh}
        />
      ))}

      {(exchange.reply || exchange.status === "failed" || exchange.status === "interrupted") && (
        <div className="border-t border-zinc-800 pt-3">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Agent reply</p>
          {exchange.reply ? (
            <>
              {exchange.replyTruncated && (
                <span className="mb-1 inline-block rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-amber-300">
                  Reply truncated
                </span>
              )}
              <ReadableContent text={exchange.reply} variant="box" />
            </>
          ) : exchange.status === "interrupted" ? (
            <p className="flex items-center gap-1.5 text-xs text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              This turn was interrupted
              {exchange.errorCode === "SERVER_RESTART" ? " (server restarted)" : ""}.
            </p>
          ) : null}
          {exchange.errorMessage && (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-red-300">
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {exchange.errorMessage}
              {exchange.errorCode && (
                <span className="font-mono text-[10px] text-red-400/80"> ({exchange.errorCode})</span>
              )}
            </p>
          )}
          {exchange.output?.reportedPaths && exchange.output.reportedPaths.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-xs text-zinc-400">
              {exchange.output.reportedPaths.map((path) => (
                <li key={path} className="font-mono">
                  {path}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <footer className="text-[10px] text-zinc-600">
        Submitted {formatDateTime(exchange.submittedAt)}
        {exchange.completedAt ? ` · Completed ${formatDateTime(exchange.completedAt)}` : ""}
      </footer>
    </article>
  );
}

function ExchangeStatusRow({
  exchange,
  cancellable,
  onCancel,
}: {
  exchange: ConversationExchangeView;
  cancellable: boolean;
  onCancel?: (exchangeId: string) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className={cn("font-medium", statusTone(exchange.status))}>{STATUS_LABEL[exchange.status]}</span>
      {exchange.status === "running" && <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />}
      {cancellable && onCancel && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-2 text-[10px] text-zinc-400 hover:text-red-300"
          onClick={() => onCancel(exchange.id)}
        >
          <Ban className="h-3 w-3" aria-hidden="true" />
          Cancel
        </Button>
      )}
    </div>
  );
}

export interface ConversationThreadProps {
  runId: string;
  conversation: AgentConversationSummary;
  exchanges: ConversationExchangeView[];
  liveThinkingByExchangeId?: Record<string, string>;
  loading?: boolean;
  onCancelExchange?: (exchangeId: string) => void;
  onRefresh?: () => void;
}

export function ConversationThread({
  runId,
  conversation,
  exchanges,
  liveThinkingByExchangeId = {},
  loading = false,
  onCancelExchange,
  onRefresh,
}: ConversationThreadProps) {
  const ordered = [...exchanges].sort((a, b) => a.sequence - b.sequence);

  return (
    <div className="space-y-3" aria-label="Conversation thread">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 pb-2">
        <h3 className="text-sm font-semibold text-zinc-100">{conversation.agentName}</h3>
        <span className="text-xs text-zinc-500">{conversation.nodeName}</span>
        {conversation.continuationKind === "studio_history" && (
          <span className="rounded border border-sky-800/40 bg-sky-950/30 px-1.5 py-0.5 text-[10px] text-sky-300">
            Studio-managed history
          </span>
        )}
        {conversation.origin === "fresh_with_run_context" && (
          <span className="rounded border border-violet-800/40 bg-violet-950/30 px-1.5 py-0.5 text-[10px] text-violet-300">
            New conversation
          </span>
        )}
        {conversation.availability !== "continuable" && (
          <span className="text-[10px] text-zinc-500" title={conversation.availabilityMessage}>
            {conversation.availabilityMessage}
          </span>
        )}
      </div>

      {loading && ordered.length === 0 && (
        <p className="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Loading exchanges…
        </p>
      )}

      {!loading && ordered.length === 0 && (
        <p className="text-xs text-zinc-500">No exchanges yet for this conversation.</p>
      )}

      {ordered.map((exchange) => (
        <ExchangeCard
          key={exchange.id}
          exchange={exchange}
          conversation={conversation}
          liveThinking={liveThinkingByExchangeId[exchange.id]}
          runId={runId}
          onCancel={onCancelExchange}
          onRefresh={onRefresh}
        />
      ))}

      {conversation.canSendMessage && (
        <p className="flex items-center gap-1.5 text-[10px] text-emerald-400/90">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          Ready to continue this conversation.
        </p>
      )}
    </div>
  );
}