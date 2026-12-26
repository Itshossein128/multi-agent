"use client";

import React, { useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  Plug,
  Wrench,
} from "lucide-react";
import {
  buildAgentContextPreview,
  type AgentNodeConfig,
  type ContextPreviewVisitMode,
  type ResolvedToolPreviewItem,
  type WorkflowNode,
} from "@/lib/workflow/types";
import { nodeLabel } from "@/lib/workflow/validation";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { useLazyWorkspaceInstructions } from "@/hooks/useWorkspaceInstructions";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { cn } from "@/lib/utils";

function formatTokenCount(tokens: number): string {
  return `~${tokens.toLocaleString()} tok`;
}

function toolChipStyle(status: ResolvedToolPreviewItem["status"]): string {
  switch (status) {
    case "inherited":
      return "border-indigo-500/40 bg-indigo-950/50 text-indigo-200";
    case "active":
      return "border-emerald-500/45 bg-emerald-950/50 text-emerald-200";
    case "restricted":
      return "border-zinc-700/80 bg-zinc-900/80 text-zinc-400 line-through";
    case "disabled":
      return "border-rose-500/45 bg-rose-950/50 text-rose-300";
  }
}

function toolStatusLabel(status: ResolvedToolPreviewItem["status"]): string {
  switch (status) {
    case "inherited":
      return "Inherited";
    case "active":
      return "Active";
    case "restricted":
      return "Restricted";
    case "disabled":
      return "Disabled";
  }
}

export function AgentContextPreviewDrawer({ node }: { node: WorkflowNode }) {
  const definition = useWorkflowStore((s) => s.definition);
  const agents = useWorkflowStore((s) => s.agents);
  const tools = useWorkflowStore((s) => s.tools);
  const skills = useWorkflowStore((s) => s.skills);
  const orgId = useOptionalOrg()?.org.id;

  const [expanded, setExpanded] = useState(false);
  const [visitMode, setVisitMode] = useState<ContextPreviewVisitMode>("first_visit");
  const [copied, setCopied] = useState(false);
  const drawerId = useId();
  const firstVisitTabRef = useRef<HTMLButtonElement>(null);
  const resumeTabRef = useRef<HTMLButtonElement>(null);

  const nodeConfig = node.config as AgentNodeConfig;
  const linkedAgent = useMemo(
    () => (nodeConfig.agentId ? agents.find((a) => a.id === nodeConfig.agentId) : undefined),
    [agents, nodeConfig.agentId],
  );
  const hasStaticWorkspaceBinding = Boolean(
    nodeConfig.workspaceId?.trim() || linkedAgent?.executionPolicy?.workspaceRoot?.trim(),
  );
  const layer3 = useLazyWorkspaceInstructions({
    enabled: expanded && hasStaticWorkspaceBinding,
    workspaceId: nodeConfig.workspaceId,
    agentId: linkedAgent?.id ?? null,
    hasAgentRoot: Boolean(linkedAgent?.executionPolicy?.workspaceRoot?.trim()),
  });

  const preview = useMemo(() => {
    if (!expanded) return null;
    const isTenantVisible = (record: { tenantId?: string; isSystem?: boolean }) =>
      !orgId || !record.tenantId || record.tenantId === orgId || record.isSystem === true;
    const scopedAgents = agents.filter(isTenantVisible);
    const scopedTools = tools.filter(isTenantVisible);
    const scopedSkills = skills.filter(isTenantVisible);
    const workspaceBindingStatus = layer3.data
      ? layer3.data.source === "unbound"
        ? "unbound"
        : "bound"
      : layer3.status === "error"
        ? "offline"
        : hasStaticWorkspaceBinding
          ? layer3.status === "loading"
            ? "loading"
            : "offline"
          : "runtime_bound";
    return buildAgentContextPreview({
      definition,
      nodeId: node.id,
      agents: scopedAgents,
      tools: scopedTools,
      skills: scopedSkills,
      workspaceInstructions: layer3.data,
      workspaceBindingStatus,
      tenantId: orgId,
      visitMode,
      getNodeLabel: (candidate) => nodeLabel(candidate, scopedAgents, scopedTools),
    });
  }, [
    expanded,
    definition,
    node.id,
    agents,
    tools,
    skills,
    orgId,
    visitMode,
    layer3.data,
    layer3.status,
    hasStaticWorkspaceBinding,
  ]);

  const handleVisitTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next: ContextPreviewVisitMode = visitMode === "first_visit" ? "resume" : "first_visit";
      setVisitMode(next);
      (next === "first_visit" ? firstVisitTabRef : resumeTabRef).current?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      setVisitMode("first_visit");
      firstVisitTabRef.current?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      setVisitMode("resume");
      resumeTabRef.current?.focus();
    }
  };

  const handleCopy = async () => {
    if (!preview) return;
    try {
      await navigator.clipboard?.writeText(preview.copyableText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const pct = preview
    ? Math.min(100, Math.round(preview.budget.utilizationRatio * 100))
    : 0;

  return (
    <section
      aria-label="Effective Context Preview"
      className="rounded-xl border border-zinc-800/80 bg-zinc-900/35 p-3"
    >
      <button
        type="button"
        data-testid="toggle-context-preview"
        aria-expanded={expanded}
        aria-controls={drawerId}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
          <Eye className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
          <span>Effective Context Preview</span>
        </span>
        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-zinc-400">
          <span>Offline</span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </span>
      </button>

      {expanded && preview && (
        <div
          id={drawerId}
          data-testid="agent-context-preview-drawer"
          className="mt-3 space-y-3 border-t border-zinc-800/80 pt-3 text-[11px]"
        >
          {/* Header actions & visit-mode toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {preview.supportsResumeView ? (
              <div
                role="tablist"
                aria-label="Context preview visit mode"
                className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-950/70 p-0.5"
              >
                <button
                  ref={firstVisitTabRef}
                  type="button"
                  role="tab"
                  tabIndex={preview.visitMode === "first_visit" ? 0 : -1}
                  data-testid="context-preview-visit-first"
                  aria-selected={preview.visitMode === "first_visit"}
                  onClick={() => setVisitMode("first_visit")}
                  onKeyDown={handleVisitTabKeyDown}
                  className={cn(
                    "rounded-md px-2 py-1 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer",
                    preview.visitMode === "first_visit"
                      ? "bg-indigo-600 text-white"
                      : "text-zinc-400 hover:text-zinc-200",
                  )}
                >
                  First Visit
                </button>
                <button
                  ref={resumeTabRef}
                  type="button"
                  role="tab"
                  tabIndex={preview.visitMode === "resume" ? 0 : -1}
                  data-testid="context-preview-visit-resume"
                  aria-selected={preview.visitMode === "resume"}
                  onClick={() => setVisitMode("resume")}
                  onKeyDown={handleVisitTabKeyDown}
                  className={cn(
                    "rounded-md px-2 py-1 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer",
                    preview.visitMode === "resume"
                      ? "bg-indigo-600 text-white"
                      : "text-zinc-400 hover:text-zinc-200",
                  )}
                >
                  Loop Continuation (Resume)
                </button>
              </div>
            ) : (
              <span className="rounded border border-zinc-800 bg-zinc-950/60 px-2 py-0.5 text-[10px] text-zinc-400">
                Stateless turn
              </span>
            )}

            <button
              type="button"
              data-testid="copy-context-preview"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900 px-2 py-1 text-[10px] font-medium text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{copied ? "Copied" : "Copy Preview"}</span>
            </button>
          </div>

          <span className="sr-only" aria-live="polite">
            {copied ? "Copied effective context preview to clipboard." : ""}
          </span>

          {/* Token budget bar */}
          <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-zinc-200">
                {formatTokenCount(preview.budget.estimatedInputTokens)} /{" "}
                {preview.budget.availableInputTokens.toLocaleString()} available
              </span>
              <span className="font-mono text-[10px] text-zinc-400">
                {preview.budget.contextWindowTokens.toLocaleString()} window
                {preview.budget.contextWindowSource === "default_fallback" ? " (default)" : ""}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className={cn(
                  "h-full transition-all",
                  preview.budget.overBudget
                    ? "bg-rose-500"
                    : pct > 80
                      ? "bg-amber-400"
                      : "bg-indigo-500",
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-[10px] text-zinc-400">{preview.budget.estimateDisclaimer}</p>
          </div>

          {/* Actionable warnings */}
          {preview.warnings.length > 0 && (
            <div
              role="alert"
              className="space-y-1 rounded-lg border border-amber-900/60 bg-amber-950/25 p-2 text-[10px] text-amber-200"
            >
              {preview.warnings.map((warning, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" aria-hidden="true" />
                  <span>{warning}</span>
                </div>
              ))}
            </div>
          )}

          {/* Priority-ordered sections */}
          <ol className="space-y-2" aria-label="Priority-ordered context sections">
            {preview.sections.map((section) => (
              <li
                key={section.id}
                data-preview-section={section.id}
                className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-semibold text-zinc-100">
                    <span className="mr-1 font-mono text-[10px] text-zinc-500">
                      P{section.priority}
                    </span>
                    {section.title}
                  </span>
                  <div className="flex items-center gap-1">
                    {section.provenanceLabel && (
                      <span
                        data-testid={`preview-provenance-${section.id}`}
                        className="rounded border border-sky-500/35 bg-sky-950/50 px-1.5 py-0.5 text-[9px] font-medium text-sky-200"
                      >
                        {section.provenanceLabel}
                      </span>
                    )}
                    {section.atRiskOfTrimming && (
                      <span className="rounded border border-rose-500/50 bg-rose-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-rose-200">
                        Trim risk
                      </span>
                    )}
                    {section.status === "omitted_on_resume" && (
                      <span className="rounded border border-sky-500/40 bg-sky-950/50 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200">
                        Retained in session
                      </span>
                    )}
                    <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300">
                      {formatTokenCount(section.estimatedTokens)}
                    </span>
                    {section.informationalTokens && section.informationalTokens > 0 ? (
                      <span
                        title="Auto-loaded natively by CLI (excluded from Studio prompt budget)"
                        className="rounded border border-zinc-700/70 bg-zinc-900/70 px-1.5 py-0.5 font-mono text-[9px] text-zinc-400"
                      >
                        +{section.informationalTokens.toLocaleString()} native
                      </span>
                    ) : null}
                  </div>
                </div>

                {section.id === "available_skills" && preview.skills.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5" data-testid="context-preview-skills-chips">
                    {preview.skills.map((skill) => (
                      <span
                        key={skill.id}
                        data-skill-slug={skill.slug}
                        data-skill-provenance={skill.provenance}
                        className={cn(
                          "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-medium",
                          toolChipStyle(skill.status),
                        )}
                      >
                        <span>{skill.name}</span>
                        <span className="opacity-80">
                          · {skill.provenance === "available_on_demand"
                            ? "On-demand"
                            : skill.provenance === "not_loaded_by_backend"
                              ? "Not loaded"
                              : toolStatusLabel(skill.status)}
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {section.id === "active_tools" && preview.tools.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {preview.tools.map((tool) => (
                      <span
                        key={tool.id}
                        className={cn(
                          "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-medium",
                          toolChipStyle(tool.status),
                        )}
                      >
                        {tool.mcpServerAlias ? (
                          <Plug className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <Wrench className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {tool.mcpServerAlias ? `${tool.mcpServerAlias}/${tool.name}` : tool.name}
                        </span>
                        <span className="opacity-80">· {toolStatusLabel(tool.status)}</span>
                      </span>
                    ))}
                  </div>
                )}

                <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-zinc-300">
                  {section.content}
                </pre>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
