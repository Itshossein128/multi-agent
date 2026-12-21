"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, FileCheck2 } from "lucide-react";
import type { EdgeContractDiagnostic } from "@multi-agent/types";
import { cn } from "@/lib/utils";
import { PanelSection } from "./fields";

export interface EdgeContractSectionProps {
  diagnostic?: EdgeContractDiagnostic;
  contractSourceLabel?: string;
}

export function EdgeContractSection({ diagnostic, contractSourceLabel }: EdgeContractSectionProps) {
  if (!diagnostic || diagnostic.status === "none") {
    return (
      <PanelSection title="Contract Compatibility">
        <div
          data-testid="edge-contract-section"
          data-contract-status="none"
          className="flex items-start gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5 text-[11px] text-zinc-400"
        >
          <FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
          <span>
            No input/output contracts are declared on this connection. Legacy contract-free workflows
            remain valid without schemas.
          </span>
        </div>
      </PanelSection>
    );
  }

  const badgeConfig =
    diagnostic.status === "compatible"
      ? {
          label: "Compatible",
          Icon: CheckCircle2,
          cls: "border-emerald-500/40 bg-emerald-950/50 text-emerald-200",
        }
      : diagnostic.status === "warning"
        ? {
            label: "Warning / Partial",
            Icon: AlertTriangle,
            cls: "border-amber-500/50 bg-amber-950/50 text-amber-200",
          }
        : {
            label: "Incompatible",
            Icon: CircleAlert,
            cls: "border-rose-500/60 bg-rose-950/60 text-rose-200",
          };

  const StatusIcon = badgeConfig.Icon;
  const usesInputSource =
    diagnostic.contractSourceNodeId !== diagnostic.sourceNodeId ||
    diagnostic.findings.some((f) => f.sourceKind === "condition_input");

  return (
    <PanelSection
      title="Contract Compatibility"
      badge={
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
            badgeConfig.cls,
          )}
        >
          <StatusIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{badgeConfig.label}</span>
        </span>
      }
    >
      <div
        data-testid="edge-contract-section"
        data-contract-status={diagnostic.status}
        className="space-y-2 text-[11px]"
      >
        <p className="leading-snug text-zinc-300">{diagnostic.summary}</p>

        <dl
          data-testid="edge-contract-declaration-summary"
          className="grid grid-cols-2 gap-1.5 rounded-md border border-zinc-800/80 bg-zinc-950/60 p-2 text-[10px]"
        >
          <div>
            <dt className="text-zinc-500">
              {usesInputSource ? (contractSourceLabel ?? "Workflow Input") : "Producer"}
            </dt>
            <dd className="font-medium text-zinc-200">
              {diagnostic.upstreamHasSchema ? "Contract declared" : "Uncontracted"}
            </dd>
          </div>
          <div>
            <dt className="text-zinc-500">Consumer</dt>
            <dd className="font-medium text-zinc-200">
              {diagnostic.downstreamHasSchema ? "Contract / routing declared" : "Uncontracted"}
            </dd>
          </div>
        </dl>

        {usesInputSource && (
          <p
            data-testid="edge-contract-input-source-note"
            className="rounded-md border border-zinc-800 bg-zinc-950/60 px-2 py-1 text-[10px] text-zinc-400"
          >
            Condition routing evaluates against{" "}
            <strong className="font-semibold text-zinc-200">
              {contractSourceLabel ?? "Workflow Input"}
            </strong>{" "}
            contract.
          </p>
        )}

        {diagnostic.findings.length > 0 && (
          <ul className="space-y-1.5" aria-label="Contract compatibility diagnostics">
            {diagnostic.findings.map((finding, index) => (
              <li
                key={`${finding.code}-${index}`}
                className={cn(
                  "flex items-start gap-2 rounded-lg border p-2 leading-snug",
                  finding.severity === "error"
                    ? "border-rose-900/60 bg-rose-950/30 text-rose-200"
                    : "border-amber-900/60 bg-amber-950/25 text-amber-200",
                )}
              >
                {finding.severity === "error" ? (
                  <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p>{finding.message}</p>
                  <p className="font-mono text-[9px] text-zinc-400">
                    {finding.code}
                    {finding.path ? ` · ${finding.path}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PanelSection>
  );
}
