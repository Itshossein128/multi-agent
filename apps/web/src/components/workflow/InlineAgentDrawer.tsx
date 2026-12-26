"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  Save,
  X,
} from "lucide-react";
import {
  assertNoCredentials,
  createApiBackend,
  type AgentExecutionMode,
  type AgentImpactSummary,
  type AgentRecord,
  type SkillRecord,
  type ToolRecord,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { AgentBackendPanel } from "@/components/agents/AgentBackendPanel";
import { AgentToolsPanel } from "@/components/agents/AgentResources";
import { AgentSkillsPanel } from "@/components/skills/AgentSkillsPanel";
import { Field, fieldClass, Section } from "@/components/agents/AgentFields";
import { Button } from "@/components/ui/button";
import { workflowService } from "@/services/workflowService";
import { mergeAgentImpactWithDraft } from "@/lib/workflow/agentImpact";
import { validateAgentConfiguration } from "@/lib/agentConfiguration";
import { cn } from "@/lib/utils";

export interface InlineAgentDrawerProps {
  open: boolean;
  mode: "edit" | "create";
  agentId: string | null;
  /** Optional canvas node that launched the drawer (used for Clone & Rebind or Auto-Link on Create). */
  nodeId?: string;
  /** Available agents in current editor state. */
  agents: AgentRecord[];
  /** Available tools in current editor state. */
  tools: ToolRecord[];
  /** Available organization skills in current editor state. */
  skills?: SkillRecord[];
  /** Open canvas draft used to merge unsaved references into the Shared Impact Banner. */
  currentWorkflow?: WorkflowDefinition | null;
  /** True for viewer role or live/replay mode. */
  readOnly?: boolean;
  /** Suggested name when opening in create mode (e.g., from a starter role selector). */
  defaultName?: string;
  /** Suggested description/prompt when opening in create mode. */
  defaultDescription?: string;
  defaultSystemPrompt?: string;
  onClose: () => void;
  onSaved: (agent: AgentRecord, context: { mode: "edit" | "create"; nodeId?: string }) => void;
  onClonedForStep?: (cloned: AgentRecord, nodeId: string) => void;
  /** Optional override for cloning to allow parent store integration. */
  cloneAgentAction?: (agentId: string, nodeId: string) => Promise<AgentRecord>;
  /** Higher z-index when opened stacked over CreateWorkflowDialog. */
  stacked?: boolean;
}

interface InlineAgentDraft {
  name: string;
  description: string;
  enabled: boolean;
  systemPrompt: string;
  backend: AgentRecord["backend"];
  executionMode?: AgentExecutionMode;
  maxToolSteps?: number;
  tools: string[];
  skills: string[];
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => !element.hasAttribute("disabled") && element.offsetParent !== null);
}

function draftFromAgent(agent: AgentRecord): InlineAgentDraft {
  return {
    name: agent.name,
    description: agent.description ?? "",
    enabled: agent.enabled !== false,
    systemPrompt: agent.systemPrompt ?? "",
    backend: JSON.parse(JSON.stringify(agent.backend)) as AgentRecord["backend"],
    executionMode: agent.executionMode,
    maxToolSteps: agent.maxToolSteps,
    tools: [...agent.tools],
    skills: [...(agent.skills ?? [])],
  };
}

function emptyDraft(defaults?: {
  name?: string;
  description?: string;
  systemPrompt?: string;
}): InlineAgentDraft {
  return {
    name: defaults?.name ?? "",
    description: defaults?.description ?? "",
    enabled: true,
    systemPrompt: defaults?.systemPrompt ?? "",
    backend: createApiBackend("openai", "gpt-4o"),
    executionMode: undefined,
    maxToolSteps: undefined,
    tools: [],
    skills: [],
  };
}

export function InlineAgentDrawer(props: InlineAgentDrawerProps) {
  if (!props.open) return null;
  const key = `${props.mode}:${props.agentId ?? "new"}:${props.nodeId ?? ""}:${props.defaultName ?? ""}`;
  return <OpenInlineAgentDrawer key={key} {...props} />;
}

function OpenInlineAgentDrawer({
  mode,
  agentId,
  nodeId,
  agents,
  tools,
  skills = [],
  currentWorkflow,
  readOnly = false,
  defaultName,
  defaultDescription,
  defaultSystemPrompt,
  onClose,
  onSaved,
  onClonedForStep,
  cloneAgentAction,
  stacked = false,
}: InlineAgentDrawerProps) {
  const orgUrl = useOrgPath();
  const titleId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);
  const existingAgent = useMemo(
    () => (mode === "edit" && agentId ? agents.find((item) => item.id === agentId) ?? null : null),
    [mode, agentId, agents],
  );

  const initialDraft = useMemo(
    () =>
      existingAgent
        ? draftFromAgent(existingAgent)
        : emptyDraft({
            name: defaultName,
            description: defaultDescription,
            systemPrompt: defaultSystemPrompt,
          }),
    [existingAgent, defaultName, defaultDescription, defaultSystemPrompt],
  );

  const [draft, setDraft] = useState<InlineAgentDraft>(initialDraft);
  const [baselineJson, setBaselineJson] = useState(() => JSON.stringify(initialDraft));
  const [saving, setSaving] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverImpact, setServerImpact] = useState<AgentImpactSummary | null>(null);
  const [impactLoading, setImpactLoading] = useState(mode === "edit" && Boolean(agentId));
  const [impactExpanded, setImpactExpanded] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(agentId);

  const dirty = useMemo(() => JSON.stringify(draft) !== baselineJson, [draft, baselineJson]);

  const mergedImpact = useMemo(
    () =>
      mode === "edit" && activeAgentId
        ? mergeAgentImpactWithDraft(serverImpact, activeAgentId, currentWorkflow)
        : null,
    [mode, activeAgentId, serverImpact, currentWorkflow],
  );

  const requestClose = useCallback(() => {
    if (saving || cloning) return;
    if (!readOnly && dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [saving, cloning, readOnly, dirty, onClose]);

  useEffect(() => {
    if (mode !== "edit" || !activeAgentId) return;
    let active = true;
    setImpactLoading(true);
    void workflowService
      .getAgentImpact(activeAgentId)
      .then((summary) => {
        if (active) setServerImpact(summary);
      })
      .catch(() => {
        if (active) setServerImpact(null);
      })
      .finally(() => {
        if (active) setImpactLoading(false);
      });
    return () => {
      active = false;
    };
  }, [mode, activeAgentId]);

  useEffect(() => {
    const previous = document.activeElement;
    const frame = window.requestAnimationFrame(() => {
      const firstInput = drawerRef.current?.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), button:not([disabled])',
      );
      firstInput?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const items = focusableElements(drawerRef.current);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [requestClose]);

  const draftAsRecord: AgentRecord = useMemo(
    () => ({
      id: activeAgentId ?? "draft-agent",
      name: draft.name,
      description: draft.description,
      enabled: draft.enabled,
      systemPrompt: draft.systemPrompt,
      backend: draft.backend,
      executionMode: draft.executionMode,
      maxToolSteps: draft.maxToolSteps,
      tools: draft.tools,
      skills: draft.skills,
      metadata: existingAgent?.metadata ?? {},
      createdAt: existingAgent?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ownerId: existingAgent?.ownerId,
      tenantId: existingAgent?.tenantId,
      isSystem: existingAgent?.isSystem,
    }),
    [activeAgentId, draft, existingAgent],
  );

  const handleSave = async () => {
    if (readOnly || saving) return;
    setError(null);
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setError("Agent name is required.");
      return;
    }
    const candidate = { ...draftAsRecord, name: trimmedName };
    try {
      assertNoCredentials(candidate);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Credentials are not allowed in agent fields.");
      return;
    }
    const validationErrors = validateAgentConfiguration(candidate);
    if (validationErrors.length > 0) {
      setError(validationErrors[0]);
      return;
    }

    setSaving(true);
    try {
      let saved: AgentRecord;
      if (mode === "create" || !activeAgentId) {
        saved = await workflowService.createAgent({
          name: trimmedName,
          description: draft.description.trim(),
          enabled: draft.enabled,
          systemPrompt: draft.systemPrompt,
          backend: draft.backend,
          executionMode: draft.executionMode,
          maxToolSteps: draft.maxToolSteps,
          tools: draft.tools,
          skills: draft.skills,
        });
      } else {
        saved = await workflowService.updateAgent(activeAgentId, {
          name: trimmedName,
          description: draft.description.trim(),
          enabled: draft.enabled,
          systemPrompt: draft.systemPrompt,
          backend: draft.backend,
          executionMode: draft.executionMode,
          maxToolSteps: draft.maxToolSteps,
          tools: draft.tools,
          skills: draft.skills,
        });
      }
      const nextDraft = draftFromAgent(saved);
      setDraft(nextDraft);
      setBaselineJson(JSON.stringify(nextDraft));
      setActiveAgentId(saved.id);
      setConfirmDiscard(false);
      onSaved(saved, { mode, nodeId });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save agent.");
    } finally {
      setSaving(false);
    }
  };

  const handleCloneForStep = async () => {
    if (readOnly || !activeAgentId || !nodeId || cloning || saving) return;
    setError(null);
    setCloning(true);
    try {
      const cloned = cloneAgentAction
        ? await cloneAgentAction(activeAgentId, nodeId)
        : await workflowService.duplicateAgent(activeAgentId);
      const nextDraft = draftFromAgent(cloned);
      setDraft(nextDraft);
      setBaselineJson(JSON.stringify(nextDraft));
      setActiveAgentId(cloned.id);
      setServerImpact({
        agentId: cloned.id,
        workflowCount: currentWorkflow?.id ? 1 : 0,
        stepCount: 1,
        workflows: currentWorkflow?.id
          ? [{ workflowId: currentWorkflow.id, workflowName: currentWorkflow.name || currentWorkflow.id, stepCount: 1, stepIds: [nodeId] }]
          : [],
      });
      setConfirmDiscard(false);
      onClonedForStep?.(cloned, nodeId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not clone agent for this step.");
    } finally {
      setCloning(false);
    }
  };

  const isShared = Boolean(mergedImpact && mergedImpact.workflowCount > 1);
  const disabledWarning =
    mode === "edit" &&
    !draft.enabled &&
    mergedImpact &&
    mergedImpact.workflowCount > 0;

  return (
    <div
      className={cn(
        "fixed inset-0 flex justify-end bg-black/50 backdrop-blur-[1px]",
        stacked ? "z-[70]" : "z-50",
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="inline-agent-drawer"
        className="studio-editor flex h-full w-full max-w-xl flex-col border-l border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-zinc-800 bg-zinc-950/95 px-5 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-300">
                <Bot className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2 id={titleId} className="truncate text-base font-semibold text-zinc-100">
                {mode === "create"
                  ? "Create Agent Inline"
                  : readOnly
                    ? `Inspect Agent: ${draft.name || activeAgentId}`
                    : `Edit Agent: ${draft.name || activeAgentId}`}
              </h2>
              {readOnly && (
                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                  <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                  Read-only
                </span>
              )}
              {dirty && !readOnly && (
                <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  Unsaved
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              {mode === "create"
                ? "Create a reusable agent without leaving your current workflow."
                : "Changes stay in sync with the canvas without discarding unsaved workflow edits."}
            </p>
            {mode === "edit" && activeAgentId && (
              <Link
                href={orgUrl(`/org/agents/${encodeURIComponent(activeAgentId)}`)}
                data-testid="open-full-agent-page"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <span>Open full agent page</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </Link>
            )}
          </div>
          <button
            type="button"
            aria-label="Close agent drawer"
            onClick={requestClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Shared Impact Banner */}
          {mode === "edit" && activeAgentId && (
            <div
              data-testid="shared-impact-banner"
              className={cn(
                "rounded-xl border p-3.5 text-xs",
                disabledWarning
                  ? "border-red-500/40 bg-red-950/25 text-red-100"
                  : isShared
                    ? "border-amber-500/35 bg-amber-950/20 text-amber-100"
                    : "border-zinc-800 bg-zinc-900/50 text-zinc-300",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 font-semibold">
                    {isShared || disabledWarning ? (
                      <AlertTriangle className={cn("h-4 w-4 shrink-0", disabledWarning ? "text-red-400" : "text-amber-400")} aria-hidden="true" />
                    ) : (
                      <Bot className="h-4 w-4 shrink-0 text-indigo-400" aria-hidden="true" />
                    )}
                    <span>
                      {impactLoading
                        ? "Checking workflow references…"
                        : mergedImpact
                          ? `Shared across ${mergedImpact.workflowCount} workflow${mergedImpact.workflowCount === 1 ? "" : "s"} · ${mergedImpact.stepCount} step${mergedImpact.stepCount === 1 ? "" : "s"}`
                          : "Impact unavailable"}
                    </span>
                  </div>
                  {disabledWarning ? (
                    <p className="text-[11px] text-red-200/90">
                      Disabling this agent will cause validation errors in every workflow that references it.
                    </p>
                  ) : isShared ? (
                    <p className="text-[11px] text-amber-200/90">
                      Saving edits updates every referencing workflow. Clone it if you only want to customize this step.
                    </p>
                  ) : (
                    <p className="text-[11px] text-zinc-400">
                      Edits here apply directly to the organization agent record.
                    </p>
                  )}
                </div>

                {!readOnly && nodeId && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="clone-agent-for-step"
                    disabled={cloning || saving}
                    onClick={() => void handleCloneForStep()}
                    className="h-8 shrink-0 gap-1.5 text-xs"
                  >
                    {cloning ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Clone as new agent for this step</span>
                  </Button>
                )}
              </div>

              {mergedImpact && mergedImpact.workflows.length > 0 && (
                <div className="mt-2.5 border-t border-zinc-800/70 pt-2">
                  <button
                    type="button"
                    aria-expanded={impactExpanded}
                    onClick={() => setImpactExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
                  >
                    {impactExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{impactExpanded ? "Hide affected workflows" : "Show affected workflows"}</span>
                  </button>
                  {impactExpanded && (
                    <ul className="mt-2 space-y-1 text-[11px]" data-testid="affected-workflows-list">
                      {mergedImpact.workflows.map((wf) => (
                        <li
                          key={wf.workflowId}
                          className="flex items-center justify-between gap-2 rounded-md border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5"
                        >
                          <span className="truncate font-medium text-zinc-100">{wf.workflowName}</span>
                          <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                            {wf.stepCount} step{wf.stepCount === 1 ? "" : "s"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          {confirmDiscard && (
            <div
              role="alertdialog"
              aria-label="Discard unsaved agent edits"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-100"
            >
              <span>Discard unsaved edits inside this agent drawer?</span>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)}>
                  Keep editing
                </Button>
                <Button type="button" size="sm" variant="destructive" onClick={onClose}>
                  Discard edits
                </Button>
              </div>
            </div>
          )}

          <Section title="Identity & Instructions" description="Core metadata and system prompt shared by every step using this agent.">
            <fieldset disabled={readOnly} className="space-y-3">
              <Field label="Agent name *">
                <input
                  type="text"
                  aria-label="Agent name"
                  data-testid="inline-agent-name"
                  className={fieldClass}
                  value={draft.name}
                  placeholder="e.g. Security Reviewer"
                  onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
                />
              </Field>
              <Field label="Description">
                <input
                  type="text"
                  aria-label="Agent description"
                  data-testid="inline-agent-description"
                  className={fieldClass}
                  value={draft.description}
                  placeholder="Concise summary of this agent's role"
                  onChange={(event) => setDraft((prev) => ({ ...prev, description: event.target.value }))}
                />
              </Field>
              <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="inline-agent-enabled"
                  checked={draft.enabled}
                  disabled={readOnly}
                  onChange={(event) => setDraft((prev) => ({ ...prev, enabled: event.target.checked }))}
                  className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-indigo-500 focus:ring-indigo-500"
                />
                <span>Agent enabled (eligible to execute in workflows)</span>
              </label>
              <Field
                label="Base Role Prompt"
                hint="Layer 1: role identity & boundaries. Put playbooks in Skills (Layer 2) and repo rules in AGENTS.md (Layer 3)."
              >
                <textarea
                  rows={5}
                  aria-label="Base Role Prompt"
                  data-testid="inline-agent-system-prompt"
                  className={cn(fieldClass, "font-mono text-xs leading-relaxed")}
                  value={draft.systemPrompt}
                  placeholder="Define role boundaries, output format, and quality bar…"
                  onChange={(event) => setDraft((prev) => ({ ...prev, systemPrompt: event.target.value }))}
                />
              </Field>
            </fieldset>
          </Section>

          <fieldset disabled={readOnly} className="space-y-4">
            <AgentBackendPanel
              backend={draft.backend}
              executionMode={draft.executionMode}
              maxToolSteps={draft.maxToolSteps}
              onChange={(backend) => setDraft((prev) => ({ ...prev, backend }))}
              onExecutionModeChange={(executionMode) => setDraft((prev) => ({ ...prev, executionMode }))}
              onMaxToolStepsChange={(maxToolSteps) => setDraft((prev) => ({ ...prev, maxToolSteps }))}
            />
            <AgentToolsPanel
              agent={draftAsRecord}
              tools={tools}
              editing={!readOnly}
              onChange={(nextTools) => setDraft((prev) => ({ ...prev, tools: nextTools }))}
            />
            <div className="border-t border-zinc-800/80 pt-4">
              <AgentSkillsPanel
                skills={skills}
                selectedSkillIds={draft.skills}
                disabled={readOnly}
                onChange={(nextSkills) => setDraft((prev) => ({ ...prev, skills: nextSkills }))}
              />
            </div>
          </fieldset>
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-950/95 px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={requestClose}>
            {readOnly ? "Close" : "Cancel"}
          </Button>
          {!readOnly && (
            <Button
              type="button"
              size="sm"
              data-testid="inline-agent-save"
              disabled={saving || cloning}
              onClick={() => void handleSave()}
              className="gap-1.5"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{mode === "create" ? "Create agent" : "Save agent"}</span>
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}
