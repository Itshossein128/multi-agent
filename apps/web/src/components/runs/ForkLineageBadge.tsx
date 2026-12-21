"use client";

import Link from "next/link";
import { extractRunForkLineage, type Run } from "@multi-agent/types";
import { useOrgPath } from "@/components/organization/OrgProvider";

export function ForkLineageBadge({ run }: { run: Pick<Run, "metadata" | "forkedFromRunId" | "forkedFromCheckpointId" | "forkedAtNodeId"> }) {
  const orgUrl = useOrgPath();
  const lineage = extractRunForkLineage(run);
  if (!lineage) return null;
  const stepName = lineage.forkedAtNodeLabel || lineage.forkedAtNodeId;
  return (
    <Link
      href={orgUrl(`/runs/${encodeURIComponent(lineage.forkedFromRunId)}`)}
      className="inline-flex items-center rounded-full border border-sky-500/40 bg-sky-950/40 px-2.5 py-0.5 text-[11px] font-medium text-sky-100 hover:bg-sky-900/50 focus-visible:outline-2 focus-visible:outline-sky-300"
    >
      Forked from Run {lineage.forkedFromRunId} at {stepName}
    </Link>
  );
}
