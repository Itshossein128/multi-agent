"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Cpu,
  Loader2,
  Plus,
  Sparkles,
} from "lucide-react";
import {
  ARCHETYPE_DESCRIPTORS,
  assertNoCredentials,
  type AgentRecord,
  type CommittedRoleBinding,
  type ProposedAgentSpec,
  type WorkflowArchetypeCategory,
  type WorkflowArchitectCapabilities,
  type WorkflowDefinition,
  type WorkflowScaffoldProposal,
} from "@multi-agent/types";
import { workflowService } from "@/services/workflowService";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface WorkflowArchitectPanelProps {
  workflowName: string;
  agents: AgentRecord[];
  onWorkflowNameChange?: (name: string) => void;
  onCommitted: (result: { workflow: WorkflowDefinition; createdAgents: AgentRecord[] }) => void;
  onCancel: () => void;
  disabled?: boolean;
}

type RoleDraftState =
  | { mode: "existing"; agentId: string }
  | { mode: "create"; agent: Omit<ProposedAgentSpec, "roleKey"> };

export function WorkflowArchitectPanel({
  workflowName,
  agents,
  onWorkflowNameChange,
  onCommitted,
  onCancel,
  disabled = false,
}: WorkflowArchitectPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [preferredArchetype, setPreferredArchetype] = useState<WorkflowArchetypeCategory | "auto">("auto");
  const [capabilities, setCapabilities] = useState<WorkflowArchitectCapabilities | null>(null);
  const [useDeterministicOnly, setUseDeterministicOnly] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<WorkflowScaffoldProposal | null>(null);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, RoleDraftState>>({});
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  const enabledAgents = useMemo(
    () => agents.filter((agent) => agent.enabled !== false && !agent.isSystem),
    [agents],
  );

  useEffect(() => {
    let active = true;
    void workflowService
      .getArchitectCapabilities()
      .then((result) => {
        if (active) setCapabilities(result);
      })
      .catch(() => {
        if (active) setCapabilities({ modelSynthesisAvailable: false, availableGenerators: [] });
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSynthesize = async () => {
    if (disabled || synthesizing) return;
    setError(null);
    const trimmed = prompt.trim();
    if (trimmed.length < 10) {
      setError("Describe your workflow in at least 10 characters.");
      return;
    }
    try {
      assertNoCredentials({ prompt: trimmed, name: workflowName });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Credentials are not allowed in workflow descriptions.");
      return;
    }

    setSynthesizing(true);
    try {
      const result = await workflowService.synthesizeWorkflowScaffold({
        prompt: trimmed,
        ...(workflowName.trim() && workflowName.trim() !== "Untitled Workflow"
          ? { name: workflowName.trim() }
          : {}),
        preferredArchetype,
        mode: useDeterministicOnly ? "deterministic" : "auto",
      });
      setProposal(result);
      setIdempotencyKey(crypto.randomUUID());
      if ((!workflowName.trim() || workflowName === "Untitled Workflow") && onWorkflowNameChange) {
        onWorkflowNameChange(result.suggestedName);
      }
      const nextDrafts: Record<string, RoleDraftState> = {};
      for (const binding of result.roleBindings) {
        if (binding.recommendedMode === "existing" && binding.matchedAgentId) {
          nextDrafts[binding.roleKey] = { mode: "existing", agentId: binding.matchedAgentId };
        } else if (binding.proposedAgent) {
          const { roleKey: _omit, ...spec } = binding.proposedAgent;
          void _omit;
          nextDrafts[binding.roleKey] = { mode: "create", agent: spec };
        } else if (enabledAgents[0]) {
          nextDrafts[binding.roleKey] = { mode: "existing", agentId: enabledAgents[0].id };
        }
      }
      setRoleDrafts(nextDrafts);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not synthesize workflow scaffold.");
    } finally {
      setSynthesizing(false);
    }
  };

  const handleCommit = async () => {
    if (!proposal || disabled || committing) return;
    setError(null);
    const finalName = (workflowName.trim() || proposal.suggestedName).slice(0, 200);
    const bindings: CommittedRoleBinding[] = [];

    for (const role of proposal.roleBindings) {
      const draft = roleDrafts[role.roleKey];
      if (!draft) {
        setError(`Choose an agent or approve creating one for role "${role.roleLabel}".`);
        return;
      }
      if (draft.mode === "existing") {
        if (!draft.agentId) {
          setError(`Select an enabled agent for role "${role.roleLabel}".`);
          return;
        }
        bindings.push({
          roleKey: role.roleKey,
          nodeIds: role.nodeIds,
          mode: "existing",
          agentId: draft.agentId,
        });
      } else {
        if (!draft.agent.name.trim()) {
          setError(`Enter a name for the proposed "${role.roleLabel}" agent.`);
          return;
        }
        bindings.push({
          roleKey: role.roleKey,
          nodeIds: role.nodeIds,
          mode: "create",
          agent: { ...draft.agent, name: draft.agent.name.trim() },
        });
      }
    }

    setCommitting(true);
    try {
      const result = await workflowService.commitWorkflowScaffold(
        {
          name: finalName,
          workflow: { ...proposal.workflow, name: finalName },
          roleBindings: bindings,
        },
        { idempotencyKey: idempotencyKey ?? undefined },
      );
      onCommitted(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create scaffolded workflow.");
    } finally {
      setCommitting(false);
    }
  };

  if (proposal) {
    const descriptor = ARCHETYPE_DESCRIPTORS[proposal.archetype];
    const newAgentCount = proposal.roleBindings.filter((b) => roleDrafts[b.roleKey]?.mode === "create").length;

    return (
      <div className="space-y-4" data-testid="architect-review-panel">
        <div className="rounded-xl border border-indigo-500/35 bg-indigo-950/20 p-3.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-indigo-200">
              <Sparkles className="h-4 w-4 text-indigo-300" aria-hidden="true" />
              <span>Review &amp; Confirm Scaffold</span>
            </div>
            <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-medium", descriptor.badgeClass)}>
              {descriptor.label}
            </span>
          </div>
          <p className="text-zinc-300">{proposal.rationale}</p>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
            <span>{proposal.workflow.nodes.length} steps</span>
            <span>·</span>
            <span>{proposal.workflow.edges.length} connections</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              {proposal.generationMode === "model"
                ? `Model: ${proposal.modelDisclosure.provider}/${proposal.modelDisclosure.model}`
                : "Deterministic pattern scaffold"}
            </span>
          </div>
          {proposal.modelDisclosure.fallbackReason && (
            <p
              data-testid="architect-fallback-banner"
              className="rounded-lg border border-amber-500/30 bg-amber-950/25 px-2.5 py-1.5 text-[11px] text-amber-200"
            >
              {proposal.modelDisclosure.fallbackReason}
            </p>
          )}
        </div>

        {/* Visual Step Summary (groups parallel layers by node X/Y columns) */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 space-y-2">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
            Proposed Topology
          </p>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(() => {
              const layers = new Map<number, typeof proposal.workflow.nodes>();
              for (const node of proposal.workflow.nodes) {
                const rowKey = Math.round((node.position?.y ?? 0) / 80);
                const list = layers.get(rowKey) ?? [];
                list.push(node);
                layers.set(rowKey, list);
              }
              const orderedLayers = [...layers.entries()].sort(([a], [b]) => a - b);
              const renderLabel = (node: (typeof proposal.workflow.nodes)[number]) =>
                node.type === "agent"
                  ? proposal.roleBindings.find((b) => b.nodeIds.includes(node.id))?.roleLabel ?? "Agent"
                  : node.type.replace(/_/g, " ");

              return orderedLayers.map(([rowKey, group], layerIdx) => (
                <React.Fragment key={rowKey}>
                  {group.length > 1 ? (
                    <div className="inline-flex flex-col gap-1 rounded-lg border border-indigo-500/30 bg-indigo-950/20 px-2 py-1">
                      <span className="text-[9px] font-semibold uppercase tracking-wider text-indigo-300">
                        Parallel ({group.length})
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {group.map((node) => (
                          <span
                            key={node.id}
                            className="rounded border border-zinc-700/80 bg-zinc-950 px-1.5 py-0.5 text-zinc-200"
                          >
                            {renderLabel(node)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <span className="rounded-md border border-zinc-700/80 bg-zinc-950 px-2 py-1 text-zinc-200">
                      {renderLabel(group[0]!)}
                    </span>
                  )}
                  {layerIdx < orderedLayers.length - 1 && (
                    <ArrowRight className="h-3 w-3 text-zinc-600" aria-hidden="true" />
                  )}
                </React.Fragment>
              ));
            })()}
          </div>
          {(() => {
            const actionableIssues = proposal.validation.issues.filter(
              (issue) => issue.code !== "MISSING_AGENT_CONFIG",
            );
            if (actionableIssues.length === 0) return null;
            return (
              <div className="space-y-1 pt-1">
                {actionableIssues.slice(0, 4).map((issue, idx) => (
                  <p
                    key={`${issue.code}-${idx}`}
                    className={cn(
                      "flex items-center gap-1.5 text-[11px]",
                      issue.level === "error" ? "text-amber-300" : "text-zinc-400",
                    )}
                  >
                    <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{issue.message}</span>
                  </p>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Per-role binding controls */}
        <div className="space-y-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
            Role-to-Agent Bindings ({proposal.roleBindings.length})
          </p>
          {proposal.roleBindings.map((role) => {
            const state = roleDrafts[role.roleKey];
            const proposed = role.proposedAgent;
            return (
              <div
                key={role.roleKey}
                data-testid={`architect-role-${role.roleKey}`}
                className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bot className="h-4 w-4 text-indigo-300" aria-hidden="true" />
                    <span className="text-xs font-semibold text-zinc-100">{role.roleLabel}</span>
                    {role.matchReason && state?.mode === "existing" && (
                      <span className="rounded bg-emerald-950/50 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        Matched existing
                      </span>
                    )}
                  </div>
                  <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
                    <button
                      type="button"
                      disabled={enabledAgents.length === 0}
                      onClick={() =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [role.roleKey]: {
                            mode: "existing",
                            agentId: role.matchedAgentId ?? enabledAgents[0]?.id ?? "",
                          },
                        }))
                      }
                      className={cn(
                        "rounded px-2 py-0.5 transition-colors cursor-pointer disabled:opacity-40",
                        state?.mode === "existing" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100",
                      )}
                    >
                      Use existing
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const fallbackSpec: Omit<ProposedAgentSpec, "roleKey"> = proposed
                          ? {
                              name: proposed.name,
                              description: proposed.description,
                              systemPrompt: proposed.systemPrompt,
                              backend: proposed.backend,
                              executionMode: proposed.executionMode,
                              maxToolSteps: proposed.maxToolSteps,
                              tools: proposed.tools,
                            }
                          : {
                              name: role.roleLabel,
                              description: "",
                              systemPrompt: `You are the ${role.roleLabel}.`,
                              backend: { type: "api", provider: "openai", model: "gpt-4o-mini" },
                              tools: [],
                            };
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [role.roleKey]: { mode: "create", agent: fallbackSpec },
                        }));
                      }}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors cursor-pointer",
                        state?.mode === "create" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100",
                      )}
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      Create new
                    </button>
                  </div>
                </div>

                {state?.mode === "existing" ? (
                  <select
                    aria-label={`Agent for ${role.roleLabel}`}
                    value={state.agentId}
                    onChange={(event) =>
                      setRoleDrafts((prev) => ({
                        ...prev,
                        [role.roleKey]: { mode: "existing", agentId: event.target.value },
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                  >
                    <option value="">Choose an enabled agent…</option>
                    {enabledAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                ) : state?.mode === "create" ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      aria-label={`New agent name for ${role.roleLabel}`}
                      value={state.agent.name}
                      onChange={(event) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [role.roleKey]: {
                            mode: "create",
                            agent: { ...state.agent, name: event.target.value },
                          },
                        }))
                      }
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                      placeholder="Agent name"
                    />
                    <textarea
                      rows={2}
                      aria-label={`New agent prompt for ${role.roleLabel}`}
                      value={state.agent.systemPrompt}
                      onChange={(event) =>
                        setRoleDrafts((prev) => ({
                          ...prev,
                          [role.roleKey]: {
                            mode: "create",
                            agent: { ...state.agent, systemPrompt: event.target.value },
                          },
                        }))
                      }
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-200"
                      placeholder="System prompt"
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        <p className="text-[11px] text-zinc-400">
          Nothing is saved until you click Create Workflow.
          {newAgentCount > 0 ? ` ${newAgentCount} new agent${newAgentCount === 1 ? "" : "s"} will be created atomically.` : ""}
        </p>

        {error && (
          <p role="alert" className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-200">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={committing}
            onClick={() => {
              setProposal(null);
              setError(null);
            }}
          >
            Back to description
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={committing} onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="architect-confirm-create"
              disabled={committing || disabled}
              onClick={() => void handleCommit()}
              className="gap-1.5"
            >
              {committing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{committing ? "Creating…" : "Create Workflow"}</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3.5" data-testid="architect-describe-panel">
      <div className="space-y-1.5">
        <label className="block text-xs font-semibold uppercase tracking-widest text-zinc-500">
          Describe your multi-agent team
          <textarea
            rows={4}
            data-testid="architect-prompt-input"
            aria-label="Workflow description"
            disabled={disabled || synthesizing}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder="e.g. Planner breaks down tasks, two parallel security and performance reviewers inspect the code, a synthesizer merges findings, and a human approval gate runs before final output."
            className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-sm font-normal normal-case tracking-normal text-zinc-100 placeholder-zinc-500 focus:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400"
          />
        </label>
      </div>

      <label className="block space-y-1 text-xs font-semibold uppercase tracking-widest text-zinc-500">
        Preferred archetype
        <select
          aria-label="Preferred archetype"
          value={preferredArchetype}
          disabled={disabled || synthesizing}
          onChange={(event) => setPreferredArchetype(event.target.value as WorkflowArchetypeCategory | "auto")}
          className="studio-select mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-xs font-normal normal-case tracking-normal text-zinc-100"
        >
          <option value="auto">Auto-recommend from description</option>
          <option value="linear-pipeline">Linear Pipeline</option>
          <option value="hierarchical-supervisor">Hierarchical Supervisor</option>
          <option value="evaluator-optimizer">Evaluator-Optimizer</option>
          <option value="autonomous-swarm">Autonomous Swarm</option>
        </select>
      </label>

      {capabilities?.modelSynthesisAvailable && capabilities.defaultGenerator ? (
        <div
          data-testid="architect-model-disclosure"
          className="rounded-lg border border-indigo-500/30 bg-indigo-950/20 p-2.5 text-[11px] text-indigo-200 space-y-1.5"
        >
          <div className="flex items-center gap-1.5 font-medium">
            <Cpu className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Generation may use authorized model {capabilities.defaultGenerator.provider}/{capabilities.defaultGenerator.model}
            </span>
          </div>
          <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={useDeterministicOnly}
              onChange={(event) => setUseDeterministicOnly(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-indigo-500"
            />
            <span>Use deterministic pattern scaffolding only (zero model calls)</span>
          </label>
        </div>
      ) : (
        <p
          data-testid="architect-deterministic-notice"
          className="rounded-lg border border-zinc-800 bg-zinc-900/50 px-2.5 py-2 text-[11px] text-zinc-400"
        >
          No generator model is configured. Deterministic pattern-aware scaffolding will propose a validated graph using your org&apos;s agent &amp; tool metadata.
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-200">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={synthesizing}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          data-testid="architect-generate-btn"
          disabled={disabled || synthesizing}
          onClick={() => void handleSynthesize()}
          className="gap-1.5"
        >
          {synthesizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{synthesizing ? "Designing…" : "Generate Scaffold"}</span>
        </Button>
      </div>
    </div>
  );
}
