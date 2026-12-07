"use client";

import { AlertTriangle, CheckCircle2, FileWarning, XCircle } from "lucide-react";
import type { DeliveryOutcome, RunStatus } from "@multi-agent/types";
import { describeDeliveryOutcome } from "@/lib/runDeliveryOutcome";

export function RunDeliveryBadge({
  outcome,
  className = "",
}: {
  outcome: DeliveryOutcome;
  className?: string;
}) {
  const described = describeDeliveryOutcome(outcome);
  const toneClass =
    described.tone === "error"
      ? "border-red-500/40 bg-red-950/40 text-red-300"
      : described.tone === "warning"
        ? "border-amber-500/40 bg-amber-950/40 text-amber-300"
        : "border-emerald-500/30 bg-emerald-950/30 text-emerald-300";

  const Icon =
    described.tone === "error"
      ? XCircle
      : described.tone === "warning"
        ? AlertTriangle
        : CheckCircle2;

  return (
    <span
      dir="auto"
      data-delivery-status={outcome.status}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${toneClass} ${className}`}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{described.badgeLabel}</span>
    </span>
  );
}

export function RunDeliveryOutcomeBanner({
  outcome,
  executionStatus,
  compact = false,
}: {
  outcome: DeliveryOutcome;
  executionStatus?: RunStatus;
  compact?: boolean;
}) {
  const described = describeDeliveryOutcome(outcome);
  const isError = described.tone === "error";
  const isWarning = described.tone === "warning";

  const containerClass = isError
    ? "border-red-800/60 bg-red-950/25 text-red-100"
    : isWarning
      ? "border-amber-700/60 bg-amber-950/25 text-amber-100"
      : "border-emerald-800/50 bg-emerald-950/20 text-emerald-100";

  const headingClass = isError
    ? "text-red-200"
    : isWarning
      ? "text-amber-200"
      : "text-emerald-200";

  const Icon = isError ? XCircle : isWarning ? AlertTriangle : CheckCircle2;

  const extraIssues = described.issues.filter(
    (issue) => issue.trim() !== (described.reason ?? "").trim(),
  );

  return (
    <section
      role={isError || isWarning ? "status" : undefined}
      aria-label="Delivery outcome"
      data-delivery-outcome-banner={outcome.status}
      className={`rounded-xl border ${containerClass} ${compact ? "space-y-1.5 p-2.5 text-xs" : "space-y-2.5 p-4 text-sm"}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Icon
            className={`${compact ? "h-3.5 w-3.5" : "h-4 w-4"} shrink-0 ${
              isError ? "text-red-400" : isWarning ? "text-amber-400" : "text-emerald-400"
            }`}
            aria-hidden="true"
          />
          <h2 dir="auto" className={`font-semibold ${compact ? "text-xs" : "text-sm"} ${headingClass}`}>
            {described.summary}
          </h2>
          {outcome.code && (
            <span className="rounded border border-zinc-700/80 bg-zinc-950/60 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
              {outcome.code}
            </span>
          )}
        </div>

        {executionStatus && (
          <span className="rounded-full border border-zinc-700/80 bg-zinc-950/60 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
            Execution: {executionStatus}
          </span>
        )}
      </div>

      {described.reason && (
        <p dir="auto" className={`leading-relaxed ${compact ? "text-xs" : "text-xs sm:text-sm"} text-zinc-100`}>
          {described.reason}
        </p>
      )}

      {!compact && extraIssues.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-zinc-200">
          {extraIssues.map((issue, idx) => (
            <li key={idx} dir="auto" className="break-words">
              {issue}
            </li>
          ))}
        </ul>
      )}

      {described.items.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/55 px-3 py-2">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
            <FileWarning className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>

              Delivery items ({described.items.length})
            </span>
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {described.items.map((item) => (
              <li
                key={`${item.id}:${item.status}`}
                className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-950/30 px-2 py-0.5 font-mono text-[11px] text-amber-200"
                title={item.path ?? item.id}
              >
                <span>{item.label ?? item.id}</span>
                <span className="text-[10px] text-amber-400/90">({item.status})</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!compact && described.nextAction && (
        <p dir="auto" className="text-xs text-zinc-300">
          <span className="font-semibold text-zinc-200">Next action: </span>
          {described.nextAction}
        </p>
      )}
    </section>
  );
}
