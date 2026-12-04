"use client";

import React from "react";
import { StatCards } from "@/components/dashboard/StatCards";
import { RunningAgentsSection } from "@/components/dashboard/RunningAgentsSection";
import { QueueAndFailedSection } from "@/components/dashboard/QueueAndFailedSection";
import { CompletedAndCostSection } from "@/components/dashboard/CompletedAndCostSection";
import { GraphFlowPreview } from "@/components/dashboard/GraphFlowPreview";
import { useStudioStore, type TimeFilter } from "@/store/useStudioStore";
import { PAGE_CONTAINER_CLASS, PageContainer } from "@/components/layout/PageContainer";
import { ShieldCheck } from "lucide-react";
import { formatTime } from "@/lib/formatDateTime";

const TIME_FILTER_OPTIONS: { value: TimeFilter; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
];

export default function DashboardPage() {
  const { lastUpdated, timeFilter, setTimeFilter } = useStudioStore();

  return (
    <>
      {/* Main Content Dashboard */}
      <PageContainer className="flex-1">
        {/* Dashboard Toolbar with unified TimeFilter */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
              Dashboard
            </h1>
            <p className="text-xs text-zinc-400">
              Agent activity, execution queue, and usage overview.
            </p>
          </div>

          <div
            role="group"
            aria-label="Filter dashboard metrics by time period"
            className="inline-flex w-fit items-center rounded-lg border border-zinc-800 bg-zinc-900/80 p-0.5 text-xs"
          >
            {TIME_FILTER_OPTIONS.map((option) => {
              const active = timeFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTimeFilter(option.value)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    active
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 1. Header Metrics Row */}
        <section>
          <StatCards />
        </section>

        {/* 2. Interactive React Flow Canvas (hidden when no saved workflows) */}
        <GraphFlowPreview />

        {/* 3. Active Running Agents */}
        <section>
          <RunningAgentsSection />
        </section>

        {/* 4. Queue and Failed Incidents */}
        <section>
          <QueueAndFailedSection />
        </section>

        {/* 5. Completed Tasks & Token / Cost Analytics */}
        <section>
          <CompletedAndCostSection />
        </section>
      </PageContainer>

      {/* Footer */}
      <footer className="border-t border-zinc-900 bg-zinc-950/50 py-4 mt-12">
        <div className={`${PAGE_CONTAINER_CLASS} py-0 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-zinc-500`}>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-500" aria-hidden="true" />
            <span>Multi-Agent Platform • Self-Hosted Studio</span>
            {lastUpdated && <span>(Synced: {formatTime(lastUpdated)})</span>}
          </div>
          <div className="text-zinc-500">
            Workflow Orchestration &amp; Telemetry
          </div>
        </div>
      </footer>
    </>
  );
}
