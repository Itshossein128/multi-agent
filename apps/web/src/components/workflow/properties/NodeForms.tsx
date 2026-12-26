"use client";

/**
 * Per-node-type configuration forms for the properties panel.
 * Each form owns exactly one node type's config editing.
 */

import { SchemaEditor } from "./SchemaEditor";
import { AgentContextPreviewDrawer } from "./AgentContextPreviewDrawer";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Braces, ChevronDown, ChevronRight, FileText, Layers, Plug, Sparkles, Trash2, Wrench } from "lucide-react";
import {
  AgentNodeConfig,
  AgentNodeInputMode,
  AgentResumePromptMode,
  AgentSessionMode,
  ApprovalNodeConfig,
  ConditionNodeConfig,
  InputNodeConfig,
  MemoryNodeConfig,
  NODE_CONTRACT_VERSION,
  NodeContract,
  OutputNodeConfig,
  ToolNodeConfig,
  ToolRecord,
  TOOL_CATEGORIES,
  WorkflowNode,
  agentBackendLabel,
  getMcpServerAlias,
  modelSettingsSchema,
} from "@/lib/workflow/types";
import { getUpstreamNodeIds, supportsActiveTools as supportsActiveToolSelection, type AgentModelSettings, type WorkflowDefaultInputFormat, type WorkflowInputFormat } from "@multi-agent/types";
import { validateJsonObjectSample, type ExtendedInputNodeConfig } from "@/lib/workflowRunInput";
import { nodeLabel } from "@/lib/workflow/validation";
import { useOptionalOrg, useOrgPath } from "@/components/organization/OrgProvider";
import { useOrgWorkspaces } from "@/hooks/useWorkspaceInstructions";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { cn } from "@/lib/utils";
import {
  Field,
  JsonField,
  PanelSection,
  checkboxClass,
  inputClass,
  labelClass,
  selectChevronStyle,
  selectClass,
} from "./fields";

function clampToolStepsInput(raw: string): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n)) return 5;
  return Math.min(10, Math.max(1, n || 5));
}

type ActiveToolsMode = "inherit" | "empty" | "subset";

function activeToolsMode(config: AgentNodeConfig): ActiveToolsMode {
  if (config.activeTools === undefined) return "inherit";
  if (config.activeTools.length === 0) return "empty";
  return "subset";
}

function summarizeBaseAgentTools(toolIds: string[], registry: ToolRecord[]) {
  const byId = new Map(registry.map((t) => [t.id, t]));
  const mcpCounts = new Map<string, number>();
  const regular: { id: string; name: string }[] = [];
  for (const id of toolIds) {
    const tool = byId.get(id);
    if (tool?.category === "mcp") {
      const alias = getMcpServerAlias(tool) ?? "mcp";
      mcpCounts.set(alias, (mcpCounts.get(alias) ?? 0) + 1);
    } else {
      regular.push({ id, name: tool?.name ?? id });
    }
  }
  const mcpGroups = Array.from(mcpCounts.entries()).map(([alias, count]) => ({ alias, count }));
  return { mcpGroups, regular };
}

function UpstreamResultsField({ node }: { node: WorkflowNode }) {
  const definition = useWorkflowStore((s) => s.definition);
  const agents = useWorkflowStore((s) => s.agents);
  const tools = useWorkflowStore((s) => s.tools);
  const skills = useWorkflowStore((s) => s.skills);
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const upstreamIds = getUpstreamNodeIds(definition, node.id);
  const configuredIds = (node.config as AgentNodeConfig | ToolNodeConfig).nodeResultIds;
  const selectedIds = Array.isArray(configuredIds) ? configuredIds.filter((id) => typeof id === "string") : [];
  const sources = new Set([
    ...definition.nodes.filter((source) => upstreamIds.has(source.id)).map((source) => source.id),
    ...selectedIds,
  ]);
  if (sources.size === 0) return null;

  return (
    <details className="space-y-2 rounded-lg border border-zinc-800 px-2.5 py-2 text-xs">
      <summary className="cursor-pointer">Upstream node results ({selectedIds.length} selected)</summary>
      <p className="mt-2 text-zinc-400">
        {node.type === "tool"
          ? "When selected, the tool receives only these available results under nodeResults."
          : "Available results from the selected nodes are added to the agent's prompt."}
      </p>
      {[...sources].map((id) => {
        const source = definition.nodes.find((candidate) => candidate.id === id);
        return (
          <label key={id} className="mt-1 flex items-center gap-2 break-all">
            <input
              type="checkbox"
              className={checkboxClass}
              checked={selectedIds.includes(id)}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...selectedIds, id]
                  : selectedIds.filter((selected) => selected !== id);
                updateNodeConfig(node.id, { nodeResultIds: next.length ? next : undefined });
              }}
            />
            <span>
              {source ? nodeLabel(source, agents, tools) : "Missing node"}
              <span className="block text-zinc-400">{id}{upstreamIds.has(id) ? "" : " (unavailable)"}</span>
            </span>
          </label>
        );
      })}
    </details>
  );
}

export function AgentForm({
  node,
  onEditAgentInline,
  onCreateAgentInline,
}: {
  node: WorkflowNode;
  onEditAgentInline?: (agentId: string, nodeId: string) => void;
  onCreateAgentInline?: (nodeId: string) => void;
}) {
  const config = node.config as AgentNodeConfig;
  const agents = useWorkflowStore((s) => s.agents);
  const tools = useWorkflowStore((s) => s.tools);
  const skills = useWorkflowStore((s) => s.skills);
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const orgUrl = useOrgPath();
  const orgId = useOptionalOrg()?.org.id;
  const orgWorkspaces = useOrgWorkspaces(orgId);
  const router = useRouter();

  const agent = agents.find((a) => a.id === config.agentId);
  const supportsModelOverride = agent?.backend.type === "api" || agent?.backend.type === "local";
  const supportsActiveTools = Boolean(agent && supportsActiveToolSelection(agent.backend));
  const schemaFields = agent && supportsModelOverride ? modelSettingsSchema(agent.backend) : [];
  const baseSettings =
    agent && (agent.backend.type === "api" || agent.backend.type === "local")
      ? agent.backend.settings ?? {}
      : {};
  const override = config.modelSettingsOverride ?? {};
  const toolsMode = activeToolsMode(config);
  const [sessionKeyBlurred, setSessionKeyBlurred] = useState(false);
  const sessionMode: AgentSessionMode = config.sessionMode ?? "stateless";
  const sessionKeyMissing =
    sessionMode === "shared" &&
    sessionKeyBlurred &&
    (!config.sessionKey || config.sessionKey.trim().length === 0);
  const fieldIdPrefix = `agent-node-${node.id}`;

  const setModelOverride = (key: keyof AgentModelSettings, value: number | undefined) => {
    const next: Partial<AgentModelSettings> = { ...override };
    if (value === undefined) delete next[key];
    else (next as Record<string, unknown>)[key] = value;
    updateNodeConfig(node.id, {
      modelSettingsOverride: Object.keys(next).length ? next : undefined,
    });
  };

  const openRegistryEditor = () => {
    if (!agent) return;
    if (onEditAgentInline) {
      onEditAgentInline(agent.id, node.id);
      return;
    }
    router.push(orgUrl(`/org/agents/${encodeURIComponent(agent.id)}`));
  };

  return (
    <div className="space-y-3.5">
      <PanelSection title="Base Agent">
        <Field label="Linked Agent">
          <select
            data-testid="base-agent-select"
            value={config.agentId ?? ""}
            style={selectChevronStyle()}
            onChange={(event) => {
              const nextId = event.target.value || null;
              // Preserve taskInstruction and overrides; incompatibilities surface in validation.
              updateNodeConfig(node.id, { agentId: nextId });
            }}
            className={selectClass}
          >
            <option value="">— not linked —</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <p className="text-[11px] leading-snug text-zinc-400">
            Step settings below apply only to this node. Shared defaults live in the registry.
          </p>
        </Field>

        {!agent && onCreateAgentInline && (
          <button
            type="button"
            data-testid="create-agent-inline"
            className="w-full rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-200 transition-colors hover:border-indigo-400/60 hover:bg-indigo-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
            onClick={() => onCreateAgentInline(node.id)}
          >
            + Create Agent Inline
          </button>
        )}

        {agent && (
          <>
            <div
              data-testid="base-agent-summary"
              className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 text-[11px] text-zinc-400"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-zinc-100">{agent.name}</span>
                <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                  {agentBackendLabel(agent.backend)}
                </span>
              </div>
              <div className="line-clamp-3 whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-zinc-400">
                {agent.systemPrompt.trim() || "(no system prompt)"}
              </div>
              <div className="space-y-1 text-[11px] text-zinc-400">
                <span className="text-zinc-500">Tools: </span>
                {agent.tools.length === 0 ? (
                  <span>none</span>
                ) : (
                  (() => {
                    const { mcpGroups, regular } = summarizeBaseAgentTools(agent.tools, tools);
                    return (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {mcpGroups.map((group) => (
                          <span
                            key={`mcp:${group.alias}`}
                            className="inline-flex items-center gap-1 rounded border border-violet-500/35 bg-violet-950/50 px-1.5 py-0.5 text-[10px] font-medium text-violet-200"
                          >
                            <Plug className="h-2.5 w-2.5 shrink-0 text-violet-300" aria-hidden="true" />
                            <span>
                              MCP: {group.alias}
                              {group.count > 1 ? ` (${group.count})` : ""}
                            </span>
                          </span>
                        ))}
                        {regular.map((item) => (
                          <span
                            key={item.id}
                            className="inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-900/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200"
                          >
                            <Wrench className="h-2.5 w-2.5 shrink-0 text-amber-300" aria-hidden="true" />
                            <span>{item.name}</span>
                          </span>
                        ))}
                      </div>
                    );
                  })()
                )}
              </div>
            </div>

            <button
              type="button"
              data-testid="edit-agent-inline"
              className="w-full rounded-lg border border-zinc-700/80 bg-zinc-900/80 px-3 py-1.5 text-xs font-medium text-indigo-300 transition-colors hover:border-indigo-500/40 hover:bg-zinc-800 hover:text-indigo-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
              onClick={openRegistryEditor}
            >
              Edit Agent Inline
            </button>
          </>
        )}
      </PanelSection>

      {agent && (
        <>
          <PanelSection title="Step Overrides">
            <Field label="Step Instructions">
              <textarea
                data-testid="step-task-instruction"
                value={config.taskInstruction ?? ""}
                onChange={(event) =>
                  updateNodeConfig(node.id, {
                    taskInstruction: event.target.value || undefined,
                  })
                }
                rows={4}
                placeholder="Task guidance for this step only (does not change the base system prompt)…"
                className={cn(inputClass, "font-mono text-[11px] leading-relaxed")}
              />
            </Field>

            {supportsModelOverride && schemaFields.length > 0 && (
              <div className="space-y-2.5 pt-1" data-testid="step-model-settings">
                <p className={labelClass}>Model settings (step overrides)</p>
                {schemaFields.map((field) => {
                  const overridden = Object.prototype.hasOwnProperty.call(override, field.key);
                  const inherited = baseSettings[field.key];
                  const effective = overridden ? override[field.key] : inherited;
                  return (
                    <Field key={field.key} label={field.label}>
                      <div className="flex items-center gap-2">
                        <input
                          data-testid={`model-override-${field.key}`}
                          type="number"
                          min={field.min}
                          max={field.max}
                          step={field.step}
                          value={overridden ? (override[field.key] as number) : ""}
                          placeholder={
                            inherited === undefined ? "inherit default" : `inherit ${inherited}`
                          }
                          onChange={(event) => {
                            const raw = event.target.value.trim();
                            if (raw === "") {
                              setModelOverride(field.key, undefined);
                              return;
                            }
                            const n = Number(raw);
                            if (!Number.isFinite(n)) return;
                            setModelOverride(field.key, field.step === 1 ? Math.trunc(n) : n);
                          }}
                          className={inputClass}
                        />
                        {overridden && (
                          <button
                            type="button"
                            data-testid={`clear-model-override-${field.key}`}
                            className="shrink-0 rounded px-1.5 py-1 text-[10px] font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
                            onClick={() => setModelOverride(field.key, undefined)}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <p className="text-[10px] text-zinc-400">
                        {overridden ? "Override" : "Inherited"} · effective{" "}
                        {effective === undefined ? "provider default" : String(effective)}
                      </p>
                    </Field>
                  );
                })}
              </div>
            )}

            {supportsActiveTools && (
              <Field label="Active tools">
                <select
                  data-testid="step-active-tools-mode"
                  value={toolsMode}
                  style={selectChevronStyle()}
                  onChange={(event) => {
                    const mode = event.target.value as ActiveToolsMode;
                    if (mode === "inherit") {
                      updateNodeConfig(node.id, { activeTools: undefined });
                    } else if (mode === "empty") {
                      updateNodeConfig(node.id, { activeTools: [] });
                    } else {
                      updateNodeConfig(node.id, {
                        activeTools: config.activeTools?.length
                          ? config.activeTools
                          : [...agent.tools],
                      });
                    }
                  }}
                  className={selectClass}
                >
                  <option value="inherit">Inherit agent tools</option>
                  <option value="empty">No tools for this step</option>
                  <option value="subset">Subset of agent tools</option>
                </select>
                {toolsMode === "subset" && (
                  <div
                    className="mt-2 space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2"
                    data-testid="step-active-tools-subset"
                  >
                    {agent.tools.map((toolId) => {
                      const label = tools.find((t) => t.id === toolId)?.name ?? toolId;
                      const checked = (config.activeTools ?? []).includes(toolId);
                      return (
                        <label
                          key={toolId}
                          className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            className={checkboxClass}
                            checked={checked}
                            onChange={(event) => {
                              const current = new Set(config.activeTools ?? []);
                              if (event.target.checked) current.add(toolId);
                              else current.delete(toolId);
                              updateNodeConfig(node.id, { activeTools: [...current] });
                            }}
                          />
                          {label}
                        </label>
                      );
                    })}
                  </div>
                )}
              </Field>
            )}

            {agent && ((agent.skills?.length ?? 0) > 0 || config.activeSkills !== undefined) && (
              <Field label="Active skills">
                <select
                  data-testid="step-active-skills-mode"
                  value={
                    config.activeSkills === undefined
                      ? "inherit"
                      : config.activeSkills.length === 0
                        ? "empty"
                        : "subset"
                  }
                  style={selectChevronStyle()}
                  onChange={(event) => {
                    const mode = event.target.value as ActiveToolsMode;
                    if (mode === "inherit") {
                      updateNodeConfig(node.id, { activeSkills: undefined });
                    } else if (mode === "empty") {
                      updateNodeConfig(node.id, { activeSkills: [] });
                    } else {
                      updateNodeConfig(node.id, {
                        activeSkills: config.activeSkills?.length
                          ? config.activeSkills
                          : [...(agent.skills ?? [])],
                      });
                    }
                  }}
                  className={selectClass}
                >
                  <option value="inherit">Inherit agent skills</option>
                  <option value="empty">No skills for this step</option>
                  <option value="subset">Subset of agent skills</option>
                </select>
                {Array.isArray(config.activeSkills) && config.activeSkills.length > 0 && (
                  <div
                    className="mt-2 space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2"
                    data-testid="step-active-skills-subset"
                  >
                    {Array.from(new Set([...(agent.skills ?? []), ...config.activeSkills])).map((skillId) => {
                      const resolved = skills.find((s) => s.id === skillId);
                      const onAgent = (agent.skills ?? []).includes(skillId);
                      const label = resolved ? `${resolved.name} (${resolved.slug})` : skillId;
                      const checked = (config.activeSkills ?? []).includes(skillId);
                      return (
                        <label
                          key={skillId}
                          className={cn(
                            "flex items-center gap-2 text-xs cursor-pointer",
                            onAgent ? "text-zinc-300" : "text-amber-300",
                          )}
                        >
                          <input
                            type="checkbox"
                            className={checkboxClass}
                            checked={checked}
                            onChange={(event) => {
                              const current = new Set(config.activeSkills ?? []);
                              if (event.target.checked) current.add(skillId);
                              else current.delete(skillId);
                              updateNodeConfig(node.id, { activeSkills: [...current] });
                            }}
                          />
                          <span>
                            {label}
                            {!onAgent ? " (not attached to linked agent)" : ""}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </Field>
            )}

            {agent && (agent.backend.type === "api" || agent.backend.type === "local") ? (
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="step-include-workspace-instructions"
                  className={checkboxClass}
                  checked={config.includeWorkspaceInstructions === true}
                  onChange={(event) =>
                    updateNodeConfig(node.id, {
                      includeWorkspaceInstructions: event.target.checked ? true : undefined,
                    })
                  }
                />
                <span>Include workspace AGENTS.md (bounded ≤ 32 KB, redacted)</span>
              </label>
            ) : agent?.backend.type === "cli" ? (
              <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/50 px-2.5 py-2 text-[11px] text-zinc-400">
                <p>
                  CLI agents ({agent.backend.provider}) auto-discover repository instruction files natively — Studio never double-injects them.
                </p>
                {config.includeWorkspaceInstructions === true && (
                  <button
                    type="button"
                    data-testid="clear-cli-workspace-instructions"
                    onClick={() => updateNodeConfig(node.id, { includeWorkspaceInstructions: undefined })}
                    className="rounded border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-900/50"
                  >
                    Clear incompatible workspace injection flag
                  </button>
                )}
              </div>
            ) : null}

            <Field label="Pinned workspace (optional)">
              <select
                data-testid="step-workspace-id"
                style={selectChevronStyle()}
                className={selectClass}
                value={config.workspaceId ?? ""}
                onChange={(event) => {
                  const trimmed = event.target.value.trim();
                  updateNodeConfig(node.id, { workspaceId: trimmed || null });
                }}
              >
                <option value="">Use run/task workspace or agent root</option>
                {config.workspaceId &&
                  !orgWorkspaces.some((ws) => ws.id === config.workspaceId) && (
                    <option value={config.workspaceId}>
                      {config.workspaceId} (unavailable)
                    </option>
                  )}
                {orgWorkspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[10px] text-zinc-500">
                Tier 2 precedence after run/task-bound workspace; leave unset to use run/task workspace or agent root.
              </p>
            </Field>

            <Field label="Node execution mode override">
              <select
                data-testid="node-execution-mode"
                value={config.executionMode ?? ""}
                style={selectChevronStyle()}
                onChange={(event) => {
                  const value = event.target.value;
                  updateNodeConfig(node.id, {
                    executionMode: value === "single_turn" || value === "react" ? value : undefined,
                  });
                }}
                className={selectClass}
              >
                <option value="">— use agent default —</option>
                <option value="single_turn">Single-turn</option>
                <option value="react">ReAct (autonomous)</option>
              </select>
            </Field>
            <Field label="Node max tool steps override">
              <input
                data-testid="node-max-tool-steps"
                type="number"
                min={1}
                max={10}
                value={config.maxToolSteps ?? ""}
                placeholder="—"
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  updateNodeConfig(node.id, {
                    maxToolSteps: raw === "" ? undefined : clampToolStepsInput(raw),
                  });
                }}
                className={inputClass}
              />
            </Field>
          </PanelSection>

          <fieldset
            data-testid="node-session-continuation-fieldset"
            className="space-y-3 rounded-xl border border-zinc-800/80 bg-zinc-900/35 p-3"
          >
            <legend className={cn(labelClass, "px-1")}>Session &amp; Loop Continuation</legend>

            <div className="space-y-1.5">
              <label htmlFor={`${fieldIdPrefix}-session-mode`} className={labelClass}>
                Session Continuation Mode
              </label>
              <select
                id={`${fieldIdPrefix}-session-mode`}
                name="sessionMode"
                data-testid="node-session-mode"
                aria-describedby={`${fieldIdPrefix}-session-mode-help`}
                value={sessionMode}
                style={selectChevronStyle()}
                onChange={(event) => {
                  const nextMode = event.target.value as AgentSessionMode;
                  setSessionKeyBlurred(false);
                  updateNodeConfig(node.id, {
                    sessionMode: nextMode === "stateless" ? undefined : nextMode,
                    ...(nextMode !== "shared" ? { sessionKey: undefined } : {}),
                    ...(nextMode === "stateless" ? { resumePromptMode: undefined } : {}),
                  });
                }}
                className={selectClass}
              >
                <option value="stateless">Stateless (fresh turn each visit)</option>
                <option value="node">Node-persistent (resume same session on loop)</option>
                <option value="shared">Shared session key (resume across steps/loops)</option>
              </select>
              <p
                id={`${fieldIdPrefix}-session-mode-help`}
                className="text-[11px] leading-snug text-zinc-400"
              >
                Resumes native CLI threads (Codex, Claude Code, Antigravity, Cursor) or API history
                across Converge/QA loops.
              </p>
            </div>

            {sessionMode === "shared" && (
              <div className="space-y-1.5">
                <label htmlFor={`${fieldIdPrefix}-session-key`} className={labelClass}>
                  Shared Session Key <span className="text-amber-400">*</span>
                </label>
                <input
                  id={`${fieldIdPrefix}-session-key`}
                  name="sessionKey"
                  type="text"
                  required
                  data-testid="node-session-key"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={sessionKeyMissing ? "true" : undefined}
                  aria-describedby={
                    sessionKeyMissing
                      ? `${fieldIdPrefix}-session-key-help ${fieldIdPrefix}-session-key-error`
                      : `${fieldIdPrefix}-session-key-help`
                  }
                  value={config.sessionKey ?? ""}
                  placeholder="subphase-implementer-session"
                  onBlur={() => setSessionKeyBlurred(true)}
                  onChange={(event) => {
                    if (sessionKeyBlurred && event.target.value.trim().length > 0) {
                      setSessionKeyBlurred(false);
                    }
                    updateNodeConfig(node.id, {
                      sessionKey: event.target.value || undefined,
                    });
                  }}
                  className={cn(
                    inputClass,
                    "font-mono text-[11px]",
                    sessionKeyMissing && "border-red-500/70 focus-visible:ring-red-500",
                  )}
                />
                <p id={`${fieldIdPrefix}-session-key-help`} className="text-[11px] text-zinc-400">
                  Steps with the same key continue the exact same CLI session ID.
                </p>
                <p
                  id={`${fieldIdPrefix}-session-key-error`}
                  aria-live="polite"
                  className="text-[11px] text-red-400"
                >
                  {sessionKeyMissing ? "Shared Session Key is required when mode is Shared." : ""}
                </p>
              </div>
            )}

            {sessionMode !== "stateless" && (
              <div className="space-y-1.5">
                <label htmlFor={`${fieldIdPrefix}-resume-prompt-mode`} className={labelClass}>
                  Resume Prompt Mode
                </label>
                <select
                  id={`${fieldIdPrefix}-resume-prompt-mode`}
                  name="resumePromptMode"
                  data-testid="node-resume-prompt-mode"
                  value={config.resumePromptMode ?? "delta"}
                  style={selectChevronStyle()}
                  onChange={(event) => {
                    const next = event.target.value as AgentResumePromptMode;
                    updateNodeConfig(node.id, {
                      resumePromptMode: next === "delta" ? undefined : next,
                    });
                  }}
                  className={selectClass}
                >
                  <option value="delta">Delta (only new step guidance &amp; loop feedback)</option>
                  <option value="full">Full (re-send base system prompt + feedback)</option>
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor={`${fieldIdPrefix}-input-mode`} className={labelClass}>
                Incoming Input Mode
              </label>
              <select
                id={`${fieldIdPrefix}-input-mode`}
                name="inputMode"
                data-testid="node-input-mode"
                value={config.inputMode ?? "auto"}
                style={selectChevronStyle()}
                onChange={(event) => {
                  const next = event.target.value as AgentNodeInputMode;
                  updateNodeConfig(node.id, {
                    inputMode: next === "auto" ? undefined : next,
                  });
                }}
                className={selectClass}
              >
                <option value="auto">Auto (fan-in branches or session last value)</option>
                <option value="last_value">Latest upstream value only (recommended for loops)</option>
              </select>
            </div>

            <UpstreamResultsField node={node} />

            <label
              htmlFor={`${fieldIdPrefix}-reinvoke-on-clarification`}
              className="flex items-center gap-2 rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2.5 py-2 text-xs text-zinc-200 cursor-pointer"
            >
              <input
                id={`${fieldIdPrefix}-reinvoke-on-clarification`}
                type="checkbox"
                data-testid="node-reinvoke-on-clarification"
                className={checkboxClass}
                checked={config.reinvokeOnClarification === true}
                onChange={(event) =>
                  updateNodeConfig(node.id, {
                    reinvokeOnClarification: event.target.checked ? true : undefined,
                  })
                }
              />
              <span>Re-invoke agent in same session after clarification</span>
            </label>
          </fieldset>
        </>
      )}

      <AgentContextPreviewDrawer node={node} />
    </div>
  );
}

export function ToolForm({ node }: { node: WorkflowNode }) {
  const config = node.config as ToolNodeConfig;
  const tools = useWorkflowStore((s) => s.tools);
  const agents = useWorkflowStore((s) => s.agents);
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const updateToolRecord = useWorkflowStore((s) => s.updateToolRecord);
  const [configSyncVersion, setConfigSyncVersion] = useState(0);

  const tool = tools.find((t) => t.id === config.toolId);
  const protectedTool = tool?.id.startsWith("studio:") || tool?.name === "studio_task_tool";

  const patchTool = (patch: Partial<ToolRecord>) => {
    if (!tool) return;
    updateToolRecord(tool.id, patch);
  };

  const patchMcpConfigField = (key: "server" | "tool", rawValue: string) => {
    if (!tool) return;
    const nextConfig: Record<string, string | number | boolean> = { ...tool.configuration };
    if (rawValue === "") {
      delete nextConfig[key];
    } else {
      nextConfig[key] = rawValue;
    }
    patchTool({ configuration: nextConfig });
    setConfigSyncVersion((v) => v + 1);
  };

  const mcpServerValue =
    tool && typeof tool.configuration.server === "string"
      ? tool.configuration.server
      : tool && typeof tool.configuration.provider === "string"
        ? tool.configuration.provider
        : "";
  const mcpToolValue =
    tool && typeof tool.configuration.tool === "string"
      ? tool.configuration.tool
      : tool && typeof tool.configuration.toolName === "string"
        ? tool.configuration.toolName
        : "";

  return (
    <PanelSection title="Tool Configuration">
      <p
        data-testid="tool-form-deterministic-callout"
        className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-2 text-[11px] leading-snug text-amber-200/90"
      >
        Deterministic step — runs this tool directly without an LLM. To let an Agent decide when to
        call a tool or MCP, drag it onto an Agent node.
      </p>

      <Field label="Linked Tool">
        <select
          value={config.toolId ?? ""}
          style={selectChevronStyle()}
          onChange={(event) => updateNodeConfig(node.id, { toolId: event.target.value || null })}
          className={selectClass}
        >
          <option value="">— not linked —</option>
          {tools.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <p className="text-[11px] leading-snug text-zinc-400">
          Tool configuration lives in the registry and is shared between nodes.
        </p>
      </Field>
      {protectedTool && tool && (
        <Field label="Executing agent">
          <select className={selectClass} value={config.agentId ?? ""}
            onChange={(event) => updateNodeConfig(node.id, { agentId: event.target.value || null })}>
            <option value="">Select an assigned agent</option>
            {agents.filter((agent) => agent.enabled !== false && agent.tools?.includes(tool.id)).map((agent) => (
              <option key={agent.id} value={agent.id}>{agent.name}</option>
            ))}
          </select>
        </Field>
      )}
      <UpstreamResultsField node={node} />

      {tool && !tool.isSystem && (
        <>
          <label className="flex items-center gap-2 rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2.5 py-2 text-xs text-zinc-200 cursor-pointer">
            <input
              type="checkbox"
              className={checkboxClass}
              checked={tool.enabled}
              onChange={(event) => patchTool({ enabled: event.target.checked })}
            />
            Enabled
          </label>
          <Field label="Name">
            <input
              type="text"
              value={tool.name}
              onChange={(event) => patchTool({ name: event.target.value })}
              className={inputClass}
            />
          </Field>
          <Field label="Category">
            <select
              value={tool.category}
              style={selectChevronStyle()}
              onChange={(event) =>
                patchTool({ category: event.target.value as ToolRecord["category"] })
              }
              className={selectClass}
            >
              {TOOL_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Description">
            <textarea
              value={tool.description}
              onChange={(event) => patchTool({ description: event.target.value })}
              rows={3}
              className={inputClass}
            />
          </Field>
          {tool.category === "mcp" && (
            <div className="space-y-2.5 rounded-lg border border-violet-500/25 bg-violet-950/20 p-2.5">
              <Field label="MCP Server Alias">
                <input
                  type="text"
                  data-testid="tool-mcp-server-alias"
                  value={mcpServerValue}
                  placeholder="e.g. github"
                  onChange={(event) => patchMcpConfigField("server", event.target.value)}
                  className={cn(inputClass, "font-mono text-[11px]")}
                />
              </Field>
              <Field label="MCP Tool Name">
                <input
                  type="text"
                  data-testid="tool-mcp-tool-name"
                  value={mcpToolValue}
                  placeholder="e.g. create_issue"
                  onChange={(event) => patchMcpConfigField("tool", event.target.value)}
                  className={cn(inputClass, "font-mono text-[11px]")}
                />
              </Field>
            </div>
          )}
          <JsonField
            key={`${tool.id}:${configSyncVersion}`}
            label="Configuration"
            value={tool.configuration}
            onChange={(configuration) => patchTool({ configuration })}
          />
        </>
      )}
    </PanelSection>
  );
}

export function ApprovalForm({ node }: { node: WorkflowNode }) {
  const config = node.config as ApprovalNodeConfig;
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  return (
    <PanelSection title="Approval Gate">
      <Field label="Approval Message">
        <textarea
          value={config.message}
          onChange={(event) => updateNodeConfig(node.id, { message: event.target.value })}
          rows={3}
          placeholder="Review the generated plan and approve to continue…"
          className={inputClass}
        />
      </Field>
      <Field label="Approval Type">
        <select
          value={config.approvalType}
          style={selectChevronStyle()}
          onChange={(event) =>
            updateNodeConfig(node.id, { approvalType: event.target.value })
          }
          className={selectClass}
        >
          <option value="manual">Manual — wait for human</option>
          <option value="timeout">Timeout — auto-approve after</option>
        </select>
      </Field>
      {config.approvalType === "manual" && (
        <label className="flex items-start gap-2 text-xs text-zinc-300">
          <input type="checkbox" className={checkboxClass} checked={config.reviewInput === true}
            onChange={event => updateNodeConfig(node.id, { reviewInput: event.target.checked })} />
          Show a preview to the reviewer and include the input in the result if approved.
        </label>
      )}
      {config.approvalType === "timeout" && (
        <Field label="Timeout (seconds)">
          <input
            type="number"
            min={1}
            value={config.timeoutSeconds}
            onChange={(event) =>
              updateNodeConfig(node.id, { timeoutSeconds: Number(event.target.value) || 0 })
            }
            className={inputClass}
          />
        </Field>
      )}
    </PanelSection>
  );
}

export function MemoryForm({ node }: { node: WorkflowNode }) {
  const config = node.config as MemoryNodeConfig;
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  return (
    <PanelSection title="Memory Settings">
      <Field label="Memory Type">
        <select
          value={config.memoryType}
          style={selectChevronStyle()}
          onChange={(event) => updateNodeConfig(node.id, { memoryType: event.target.value })}
          className={selectClass}
        >
          <option value="short_term">Short term (per run)</option>
          <option value="long_term">Long term (persistent)</option>
          <option value="shared">Shared (cross-agent)</option>
        </select>
      </Field>
      <p className="text-xs text-zinc-400">
        {config.memoryType === "long_term"
          ? "Saved in PostgreSQL per organization, workflow and run owner until replaced or the workflow is deleted. Avoid sensitive data. Limit 64 KiB."
          : config.memoryType === "shared"
            ? "Available to agents under sharedMemory in this run. Separate from short-term keys."
            : "Stored in workflow state for this run only."}
      </p>
      <Field label="Access Mode">
        <select
          value={config.mode}
          style={selectChevronStyle()}
          onChange={(event) => updateNodeConfig(node.id, { mode: event.target.value })}
          className={selectClass}
        >
          <option value="read">Read</option>
          <option value="write">Write</option>
          <option value="read_write">Read / Write</option>
        </select>
      </Field>
      {config.mode !== "write" && (
        <p className="text-xs text-zinc-400">
          {config.mode === "read_write"
            ? "Returns previous and current values. The previous value is null on the first write."
            : "Returns the saved value or a found flag set to false for a missing key."}
        </p>
      )}
      {config.mode !== "read" && (
        <Field label="Write Source">
          <select
            value={config.writeSource ?? "last_value"}
            style={selectChevronStyle()}
            onChange={(event) => updateNodeConfig(node.id, { writeSource: event.target.value })}
            className={selectClass}
          >
            <option value="last_value">Immediately preceding value</option>
            <option value="node_results">All completed node results</option>
            <option value="handoffs">Structured agent handoffs</option>
            <option value="run_report">Complete run report</option>
          </select>
          <p className="mt-1 text-[11px] leading-snug text-zinc-400">
            Use a complete run report for final evidence aggregation.
          </p>
        </Field>
      )}
      <Field label="Memory Key">
        <input
          type="text"
          value={config.key}
          onChange={(event) => updateNodeConfig(node.id, { key: event.target.value })}
          maxLength={256}
          placeholder="e.g. project_context"
          className={cn(inputClass, "font-mono text-[11px]")}
        />
      </Field>
    </PanelSection>
  );
}

export function ConditionForm({ node }: { node: WorkflowNode }) {
  const config = node.config as ConditionNodeConfig;
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const updateEdge = useWorkflowStore((s) => s.updateEdge);
  const removeEdges = useWorkflowStore((s) => s.removeEdges);
  const edges = useWorkflowStore((s) => s.definition.edges);

  const declaredKeys = new Set(
    config.branches.map((branch) => branch.key.trim()).filter(Boolean)
  );
  const orphanedEdges = edges.filter(
    (edge) =>
      edge.source === node.id &&
      edge.kind === "conditional" &&
      Boolean(edge.branchKey) &&
      !declaredKeys.has(edge.branchKey)
  );

  const updateBranch = (index: number, patch: Partial<{ key: string; label: string }>) => {
    const previous = config.branches[index];
    const branches = config.branches.map((branch, i) =>
      i === index ? { ...branch, ...patch } : branch
    );
    const configPatch: Partial<ConditionNodeConfig> = { branches };

    if (patch.key !== undefined && previous && previous.key !== patch.key) {
      const oldKey = previous.key;
      const newKey = patch.key;
      if (oldKey) {
        if (config.unknownRoute === oldKey) configPatch.unknownRoute = newKey || undefined;
        if (config.errorRoute === oldKey) configPatch.errorRoute = newKey || undefined;
        // Keep outgoing conditional edges in sync when a branch key is renamed.
        for (const edge of edges) {
          if (edge.source === node.id && edge.kind === "conditional" && edge.branchKey === oldKey) {
            updateEdge(edge.id, {
              branchKey: newKey,
              ...(edge.label === oldKey ? { label: newKey } : {}),
            });
          }
        }
      }
    }

    updateNodeConfig(node.id, configPatch);
  };

  const removeBranch = (index: number) => {
    const removed = config.branches[index];
    const branches = config.branches.filter((_, i) => i !== index);
    const configPatch: Partial<ConditionNodeConfig> = { branches };
    if (removed?.key) {
      if (config.unknownRoute === removed.key) configPatch.unknownRoute = undefined;
      if (config.errorRoute === removed.key) configPatch.errorRoute = undefined;
      const staleIds = edges
        .filter(
          (edge) =>
            edge.source === node.id &&
            edge.kind === "conditional" &&
            edge.branchKey === removed.key
        )
        .map((edge) => edge.id);
      if (staleIds.length > 0) removeEdges(staleIds);
    }
    updateNodeConfig(node.id, configPatch);
  };

  return (
    <PanelSection title="Condition Routing">
      {orphanedEdges.length > 0 ? (
        <div
          data-testid="orphaned-condition-edges"
          className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-amber-200">
              Unmatched outgoing edges ({orphanedEdges.length})
            </span>
            {orphanedEdges.length > 1 ? (
              <button
                type="button"
                onClick={() => removeEdges(orphanedEdges.map((edge) => edge.id))}
                className="rounded border border-amber-400/40 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/20 cursor-pointer"
              >
                Remove all
              </button>
            ) : null}
          </div>
          <div className="space-y-1">
            {orphanedEdges.map((edge) => (
              <div
                key={edge.id}
                className="flex items-center justify-between gap-2 text-[11px] text-amber-100/90"
              >
                <span className="truncate font-mono">{edge.branchKey}</span>
                <button
                  type="button"
                  aria-label={`Remove unmatched edge ${edge.branchKey}`}
                  onClick={() => removeEdges([edge.id])}
                  className="shrink-0 rounded border border-red-400/40 px-1.5 py-0.5 text-[10px] text-red-300 hover:bg-red-500/15 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className="space-y-2">
        <span className={labelClass}>Branches (outgoing paths)</span>
        {config.branches.map((branch, index) => (
          <div key={index} className="flex items-center gap-1.5">
            <input
              type="text"
              value={branch.key}
              aria-label={`Branch ${index + 1} key`}
              onChange={(event) => updateBranch(index, { key: event.target.value })}
              placeholder="key"
              className={cn(inputClass, "w-20 shrink-0 font-mono text-[11px]")}
            />
            <input
              type="text"
              value={branch.label}
              aria-label={`Branch ${index + 1} label`}
              onChange={(event) => updateBranch(index, { label: event.target.value })}
              placeholder="Label"
              className={cn(inputClass, "min-w-0 flex-1")}
            />
            <button
              type="button"
              aria-label={`Remove branch ${index + 1}`}
              title="Remove branch"
              onClick={() => removeBranch(index)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800/80 text-zinc-400 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            updateNodeConfig(node.id, {
              branches: [...config.branches, { key: "", label: "" }],
            })
          }
          className="w-full rounded-lg border border-dashed border-zinc-700 py-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-500 hover:bg-zinc-900/60 hover:text-zinc-100 cursor-pointer"
        >
          + Add branch
        </button>
      </div>
      <Field label="Branch Source">
        <select
          value={config.valueSource ?? "input"}
          style={selectChevronStyle()}
          onChange={(event) =>
            updateNodeConfig(node.id, {
              valueSource: event.target.value === "last_value" ? "last_value" : "input",
            })
          }
          className={selectClass}
        >
          <option value="input">Run input (legacy-compatible input routing)</option>
          <option value="last_value">Previous node result</option>
        </select>
      </Field>
      <Field label="Result Field (optional)">
        <input
          type="text"
          value={config.valueField ?? ""}
          onChange={(event) =>
            updateNodeConfig(node.id, { valueField: event.target.value.trim() || undefined })
          }
          placeholder="e.g. status"
          className={cn(inputClass, "font-mono text-[11px]")}
        />
        <p className="text-[11px] leading-snug text-zinc-400">
          Field of the selected carrier that holds the structured result / branch value.
        </p>
      </Field>
      <Field label="Unknown / Error Route">
        <select
          value={config.unknownRoute ?? ""}
          style={selectChevronStyle()}
          onChange={(event) =>
            updateNodeConfig(node.id, { unknownRoute: event.target.value || undefined })
          }
          className={selectClass}
        >
          <option value="">— fail closed with BRANCH_ROUTING_UNKNOWN —</option>
          {config.branches
            .filter((branch) => branch.key.trim())
            .map((branch) => (
              <option key={branch.key} value={branch.key}>
                {branch.key}
              </option>
            ))}
        </select>
        <p className="text-[11px] leading-snug text-zinc-400">
          Route taken when the branch value is missing, malformed, undeclared, mistyped, or
          ambiguous. Without an explicit route the run fails instead of falling back to the
          first branch.
        </p>
      </Field>
      <Field label="Malformed / Type Error Route">
        <select
          value={config.errorRoute ?? ""}
          style={selectChevronStyle()}
          onChange={(event) => updateNodeConfig(node.id, { errorRoute: event.target.value || undefined })}
          className={selectClass}
        >
          <option value="">— use unknown route or fail closed —</option>
          {config.branches.filter((branch) => branch.key.trim()).map((branch) => (
            <option key={branch.key} value={branch.key}>{branch.key}</option>
          ))}
        </select>
        <p className="text-[11px] leading-snug text-zinc-400">
          Handles missing, malformed, or mistyped branch carriers separately from valid-but-undeclared values.
        </p>
      </Field>
      <p className="rounded-lg border border-zinc-800/70 bg-zinc-950/50 p-2.5 text-[11px] leading-relaxed text-zinc-400">
        Connect each branch handle (bottom of the node) to a target. The edge inherits the branch
        key — edit it on the edge itself.
      </p>
    </PanelSection>
  );
}

/**
 * Generic versioned input/output contract editor. Domain-agnostic: it edits
 * only the schema/version/bounds declared on the node itself.
 */
export function ContractForm({ node }: { node: WorkflowNode }) {
  const updateNodeContract = useWorkflowStore((s) => s.updateNodeContract);
  const contract: NodeContract = node.contract ?? { version: NODE_CONTRACT_VERSION };
  const hasConfiguredContract = Boolean(
    node.contract &&
      (Object.keys(node.contract.inputSchema ?? {}).length > 0 ||
        Object.keys(node.contract.outputSchema ?? {}).length > 0 ||
        node.contract.maxPayloadBytes !== undefined ||
        node.contract.captureEvidence === true),
  );
  const [open, setOpen] = useState(hasConfiguredContract);

  return (
    <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/35">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 p-3 text-left transition-colors hover:bg-zinc-800/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-xl cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          )}
          <span className={labelClass}>I/O Contract</span>
        </span>
        <span
          className={cn(
            "rounded px-1.5 py-0.5 text-[10px] font-medium",
            hasConfiguredContract
              ? "bg-indigo-950/70 text-indigo-300 border border-indigo-500/30"
              : "bg-zinc-900 text-zinc-400",
          )}
        >
          {node.contract ? `v${contract.version}` : "Optional"}
        </span>
      </button>

      {open && (
        <div className="space-y-3 border-t border-zinc-800/70 p-3">
          {node.type === "input" && (
            <p className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-2 text-[11px] leading-relaxed text-zinc-400">
              Add fields below, then choose Fill fields in the toolbar when JSON input is allowed. The schema checks the run input — whether entered as JSON
              or wrapped from plain text as{" "}
              <code className="font-mono text-zinc-200">
                {`{"${((node.config as InputNodeConfig).inputKey || "input").trim() || "input"}": "..."}`}
              </code>
              . Leave empty to accept any text or JSON shape.
            </p>
          )}
          <SchemaEditor key={node.id + "-Input"}
            label="Input schema"
            value={(contract.inputSchema ?? {}) as Record<string, unknown>}
            onChange={(inputSchema) =>
              updateNodeContract(node.id, {
                ...contract,
                version: contract.version || NODE_CONTRACT_VERSION,
                inputSchema,
              })
            }
          />
          <SchemaEditor key={node.id + "-Output"}
            label="Output schema"
            value={(contract.outputSchema ?? {}) as Record<string, unknown>}
            onChange={(outputSchema) =>
              updateNodeContract(node.id, {
                ...contract,
                version: contract.version || NODE_CONTRACT_VERSION,
                outputSchema,
              })
            }
          />
          <Field label="Max payload bytes (optional)">
            <input
              type="number"
              min={1024}
              max={10 * 1024 * 1024}
              value={contract.maxPayloadBytes ?? ""}
              onChange={(event) =>
                updateNodeContract(node.id, {
                  ...contract,
                  version: contract.version || NODE_CONTRACT_VERSION,
                  maxPayloadBytes: event.target.value ? Number(event.target.value) : undefined,
                })
              }
              placeholder="default: no node-level bound"
              className={cn(inputClass, "font-mono text-[11px]")}
            />
          </Field>
          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              className={checkboxClass}
              checked={contract.captureEvidence === true}
              onChange={(event) =>
                updateNodeContract(node.id, {
                  ...contract,
                  version: contract.version || NODE_CONTRACT_VERSION,
                  captureEvidence: event.target.checked || undefined,
                })
              }
            />
            Capture evidence / provenance on results
          </label>
        </div>
      )}
    </section>
  );
}

const INPUT_FORMAT_OPTIONS: Array<{
  value: WorkflowInputFormat;
  label: string;
  hint: string;
  icon: typeof FileText;
}> = [
  { value: "text", label: "Text", hint: "Plain text prompt", icon: FileText },
  { value: "json", label: "JSON", hint: "Structured JSON object", icon: Braces },
  { value: "both", label: "Text & JSON", hint: "Accepts either format", icon: Layers },
];

export function IOPortalForm({
  node,
}: {
  node: WorkflowNode & { type: "input" | "output" };
}) {
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const isInput = node.type === "input";
  const inputConfig = node.config as ExtendedInputNodeConfig;
  const outputConfig = node.config as OutputNodeConfig;

  const key = isInput ? inputConfig.inputKey : outputConfig.outputKey;
  const description = isInput ? inputConfig.description : outputConfig.description;

  const acceptedFormats: WorkflowInputFormat =
    inputConfig.acceptedFormats === "text" ||
    inputConfig.acceptedFormats === "json" ||
    inputConfig.acceptedFormats === "both"
      ? inputConfig.acceptedFormats
      : "both";
  const defaultFormat: WorkflowDefaultInputFormat =
    acceptedFormats === "text"
      ? "text"
      : acceptedFormats === "json"
        ? "json"
        : inputConfig.defaultFormat === "json"
          ? "json"
          : "text";

  const [sampleDraft, setSampleDraft] = useState<string>(inputConfig.jsonSample ?? "");
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [prevNodeId, setPrevNodeId] = useState<string>(node.id);
  if (prevNodeId !== node.id) {
    setPrevNodeId(node.id);
    setSampleDraft(inputConfig.jsonSample ?? "");
    setSampleError(null);
  }

  if (!isInput) {
    return (
      <PanelSection title="Output Portal">
        <Field label="Output Key">
          <input
            type="text"
            value={key}
            onChange={(event) => updateNodeConfig(node.id, { outputKey: event.target.value })}
            className={cn(inputClass, "font-mono text-[11px]")}
          />
        </Field>
        <Field label="Description">
          <textarea
            dir="auto"
            value={description}
            onChange={(event) => updateNodeConfig(node.id, { description: event.target.value })}
            rows={3}
            className={inputClass}
          />
        </Field>
      </PanelSection>
    );
  }

  const acceptsText = acceptedFormats === "text" || acceptedFormats === "both";
  const acceptsJson = acceptedFormats === "json" || acceptedFormats === "both";
  const effectiveKey = key.trim() || "input";

  const handleFormatChange = (next: WorkflowInputFormat) => {
    const nextDefault: WorkflowDefaultInputFormat =
      next === "text"
        ? "text"
        : next === "json"
          ? "json"
          : inputConfig.defaultFormat === "json"
            ? "json"
            : "text";
    updateNodeConfig(node.id, {
      acceptedFormats: next,
      defaultFormat: nextDefault,
    } as Partial<InputNodeConfig>);
  };

  const handleSampleChange = (raw: string) => {
    setSampleDraft(raw);
    const err = validateJsonObjectSample(raw);
    setSampleError(err);
    if (!err) {
      updateNodeConfig(node.id, {
        jsonSample: raw.trim() ? raw : undefined,
      } as Partial<InputNodeConfig>);
    }
  };

  const handleFormatSample = () => {
    const err = validateJsonObjectSample(sampleDraft);
    if (err || !sampleDraft.trim()) {
      setSampleError(err);
      return;
    }
    const pretty = JSON.stringify(JSON.parse(sampleDraft), null, 2);
    setSampleDraft(pretty);
    setSampleError(null);
    updateNodeConfig(node.id, { jsonSample: pretty } as Partial<InputNodeConfig>);
  };

  return (
    <PanelSection
      title="Input Portal"
      badge={
        <span className="rounded border border-indigo-500/30 bg-indigo-950/60 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
          {acceptedFormats === "both" ? "Text & JSON" : acceptedFormats === "json" ? "JSON" : "Text"}
        </span>
      }
    >
      <div className="space-y-1.5">
        <span className={labelClass}>Accepted Input Format</span>
        <div
          role="radiogroup"
          aria-label="Accepted input format"
          className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800/90 bg-zinc-950/70 p-1"
        >
          {INPUT_FORMAT_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = acceptedFormats === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => handleFormatChange(opt.value)}
                title={opt.hint}
                className={cn(
                  "flex flex-col items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
                  selected
                    ? "bg-indigo-600/25 text-indigo-200 ring-1 ring-inset ring-indigo-500/50"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200",
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{opt.label}</span>
              </button>
            );
          })}
        </div>
        <p className="text-[11px] leading-snug text-zinc-400">
          {acceptedFormats === "both"
            ? "Operators can enter either plain text or a JSON object in the Run bar."
            : acceptedFormats === "text"
              ? "Operators enter plain text; it is automatically wrapped into the input key below."
              : "Operators must provide a structured JSON object with named fields."}
        </p>
      </div>

      {acceptedFormats === "both" && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2.5 py-2">
          <span className="text-[11px] font-medium text-zinc-300">Default Run Mode</span>
          <div
            role="radiogroup"
            aria-label="Default run input mode"
            className="inline-flex rounded-md border border-zinc-800 bg-zinc-900/80 p-0.5"
          >
            {(["text", "json"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={defaultFormat === mode}
                onClick={() =>
                  updateNodeConfig(node.id, { defaultFormat: mode } as Partial<InputNodeConfig>)
                }
                className={cn(
                  "rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500",
                  defaultFormat === mode
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                {mode === "text" ? "Text" : "JSON"}
              </button>
            ))}
          </div>
        </div>
      )}

      <Field label={acceptsText ? "Text Input Key" : "Input Key"}>
        <input
          type="text"
          value={key}
          onChange={(event) => updateNodeConfig(node.id, { inputKey: event.target.value })}
          placeholder="input"
          className={cn(inputClass, "font-mono text-[11px]")}
        />
        {acceptsText && (
          <p className="text-[11px] leading-snug text-zinc-400">
            Plain text is passed as{" "}
            <code className="rounded bg-zinc-950 px-1 py-0.5 font-mono text-[10px] text-zinc-200">
              {`{"${effectiveKey}": "…"}`}
            </code>
          </p>
        )}
      </Field>

      {acceptsText && (
        <Field label="Text Placeholder (optional)">
          <input
            type="text"
            dir="auto"
            value={inputConfig.textPlaceholder ?? ""}
            onChange={(event) =>
              updateNodeConfig(node.id, {
                textPlaceholder: event.target.value || undefined,
              } as Partial<InputNodeConfig>)
            }
            placeholder="e.g. Describe the scenario page or paste a URL…"
            className={inputClass}
          />
        </Field>
      )}

      {acceptsJson && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`input-json-sample-${node.id}`} className={labelClass}>
              JSON Sample / Template (optional)
            </label>
            <button
              type="button"
              onClick={handleFormatSample}
              disabled={!sampleDraft.trim() || Boolean(sampleError)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-indigo-300 transition-colors hover:bg-indigo-950/60 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Format JSON
            </button>
          </div>
          <textarea
            id={`input-json-sample-${node.id}`}
            dir="ltr"
            value={sampleDraft}
            onChange={(event) => handleSampleChange(event.target.value)}
            rows={4}
            placeholder={'{\n  "topic": "scenario-geofences"\n}'}
            className={cn(
              inputClass,
              "font-mono text-[11px]",
              sampleError && "border-red-500/70 focus-visible:ring-red-500",
            )}
          />
          {sampleError ? (
            <p role="alert" className="text-[11px] text-red-400">
              {sampleError}
            </p>
          ) : (
            <p className="text-[11px] leading-snug text-zinc-400">
              Operators can insert this template in JSON mode with one click.
            </p>
          )}
        </div>
      )}

      <Field label="Description">
        <textarea
          dir="auto"
          value={description}
          onChange={(event) => updateNodeConfig(node.id, { description: event.target.value })}
          rows={3}
          placeholder="Explain what inputs this workflow expects…"
          className={inputClass}
        />
      </Field>
    </PanelSection>
  );
}

export function ParallelJoinForm({ node }: { node: WorkflowNode }) {
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const config = node.config as { joinPolicy?: string; branchTimeoutMs?: number; requiredBranchKeys?: string[] };
  return (
    <PanelSection title="Parallel Join">
      <Field label="Join policy">
        <select
          value={config.joinPolicy ?? "all_success"}
          style={selectChevronStyle()}
          onChange={(event) => updateNodeConfig(node.id, { joinPolicy: event.target.value })}
          className={selectClass}
        >
          <option value="all_success">All success (fail-closed)</option>
          <option value="partial_allowed">Partial allowed</option>
        </select>
      </Field>
      <Field label="Branch timeout (ms, optional)">
        <input
          type="number"
          min={1}
          value={config.branchTimeoutMs ?? ""}
          placeholder="inherit"
          onChange={(event) =>
            updateNodeConfig(node.id, {
              branchTimeoutMs: event.target.value ? Number(event.target.value) : undefined,
            })
          }
          className={inputClass}
        />
      </Field>
      <Field label="Required branch keys (comma-separated node ids)">
        <input
          type="text"
          value={(config.requiredBranchKeys ?? []).join(", ")}
          onChange={(event) =>
            updateNodeConfig(node.id, {
              requiredBranchKeys: event.target.value
                .split(",")
                .map((part) => part.trim())
                .filter(Boolean),
            })
          }
          className={cn(inputClass, "font-mono text-[11px]")}
        />
      </Field>
    </PanelSection>
  );
}

type SubgraphMappingRow = { source: string; target: string; required?: boolean };

function MappingRowsEditor({
  label,
  rows,
  onChange,
}: {
  label: string;
  rows: SubgraphMappingRow[];
  onChange: (next: SubgraphMappingRow[]) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className={labelClass}>{label}</span>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300 transition-colors hover:bg-indigo-500/10 hover:text-indigo-200 cursor-pointer"
          onClick={() => onChange([...rows, { source: "", target: "", required: true }])}
        >
          + Add row
        </button>
      </div>
      {rows.length === 0 && (
        <p className="rounded-lg border border-dashed border-zinc-800 px-2.5 py-1.5 text-[11px] text-zinc-400">
          No mappings yet.
        </p>
      )}
      {rows.map((row, index) => (
        <div
          key={`${label}-${index}`}
          className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/50 p-2"
        >
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[10px] text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                className={checkboxClass}
                checked={row.required !== false}
                onChange={(event) => {
                  const next = [...rows];
                  next[index] = { ...row, required: event.target.checked };
                  onChange(next);
                }}
              />
              Required
            </label>
            <button
              type="button"
              aria-label={`Remove ${label} row ${index + 1}`}
              className="text-[10px] font-medium text-red-300 hover:text-red-200 cursor-pointer"
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
            >
              Remove
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              placeholder="source"
              aria-label={`${label} row ${index + 1} source`}
              value={row.source}
              onChange={(event) => {
                const next = [...rows];
                next[index] = { ...row, source: event.target.value };
                onChange(next);
              }}
              className={cn(inputClass, "font-mono text-[11px]")}
            />
            <input
              type="text"
              placeholder="target"
              aria-label={`${label} row ${index + 1} target`}
              value={row.target}
              onChange={(event) => {
                const next = [...rows];
                next[index] = { ...row, target: event.target.value };
                onChange(next);
              }}
              className={cn(inputClass, "font-mono text-[11px]")}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SubgraphForm({ node }: { node: WorkflowNode }) {
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const definition = useWorkflowStore((s) => s.definition);
  const config = node.config as {
    workflowId?: string;
    label?: string;
    inputMappings?: SubgraphMappingRow[];
    outputMappings?: SubgraphMappingRow[];
  };
  return (
    <PanelSection title="Subgraph Reference">
      <Field label="Referenced workflow id">
        <input
          type="text"
          list={`subgraph-workflow-options-${node.id}`}
          value={config.workflowId ?? ""}
          onChange={(event) => updateNodeConfig(node.id, { workflowId: event.target.value })}
          className={cn(inputClass, "font-mono text-[11px]")}
          placeholder="wf-…"
        />
        <datalist id={`subgraph-workflow-options-${node.id}`}>
          {/* Current definition id is excluded; operators paste another saved workflow id. */}
          {definition.id ? <option value="" label="(paste another saved workflow id)" /> : null}
        </datalist>
      </Field>
      <Field label="Label">
        <input
          type="text"
          value={config.label ?? ""}
          onChange={(event) => updateNodeConfig(node.id, { label: event.target.value })}
          className={inputClass}
        />
      </Field>
      <MappingRowsEditor
        label="Input mappings (parent → child)"
        rows={config.inputMappings ?? []}
        onChange={(inputMappings) => updateNodeConfig(node.id, { inputMappings })}
      />
      <MappingRowsEditor
        label="Output mappings (child → parent)"
        rows={config.outputMappings ?? []}
        onChange={(outputMappings) => updateNodeConfig(node.id, { outputMappings })}
      />
    </PanelSection>
  );
}

export function DynamicFanoutForm({ node }: { node: WorkflowNode }) {
  const updateNodeConfig = useWorkflowStore((s) => s.updateNodeConfig);
  const agents = useWorkflowStore((s) => s.agents);
  const config = node.config as {
    label?: string;
    targetAgentId?: string;
    workflowId?: string;
    itemsField?: string;
    itemPromptTemplate?: string;
    maxConcurrency?: number;
    maxItems?: number;
    aggregateField?: string;
    failFast?: boolean;
    taskInstruction?: string;
    sessionMode?: "stateless" | "node";
  };
  const prefix = `dynamic-fanout-${node.id}`;

  return (
    <PanelSection title="Dynamic Fan-Out">
      <div className="space-y-1.5">
        <label htmlFor={`${prefix}-target-agent`} className={labelClass}>
          Target Agent
        </label>
        <select
          id={`${prefix}-target-agent`}
          value={config.targetAgentId ?? ""}
          style={selectChevronStyle()}
          onChange={(event) =>
            updateNodeConfig(node.id, {
              targetAgentId: event.target.value || undefined,
              ...(event.target.value ? { workflowId: undefined } : {}),
            })
          }
          className={selectClass}
        >
          <option value="">— select target agent (or specify workflow below) —</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${prefix}-workflow-id`} className={labelClass}>
          Target Workflow ID (alternative)
        </label>
        <input
          id={`${prefix}-workflow-id`}
          type="text"
          value={config.workflowId ?? ""}
          onChange={(event) =>
            updateNodeConfig(node.id, {
              workflowId: event.target.value.trim() || undefined,
              ...(event.target.value.trim() ? { targetAgentId: undefined } : {}),
            })
          }
          placeholder="wf-…"
          className={cn(inputClass, "font-mono text-[11px]")}
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${prefix}-items-field`} className={labelClass}>
          Items Field
        </label>
        <input
          id={`${prefix}-items-field`}
          type="text"
          value={config.itemsField ?? ""}
          onChange={(event) =>
            updateNodeConfig(node.id, { itemsField: event.target.value || undefined })
          }
          placeholder="e.g. requirements"
          className={cn(inputClass, "font-mono text-[11px]")}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <label htmlFor={`${prefix}-max-concurrency`} className={labelClass}>
            Max Concurrency
          </label>
          <input
            id={`${prefix}-max-concurrency`}
            type="number"
            min={1}
            max={16}
            value={config.maxConcurrency ?? 4}
            onChange={(event) =>
              updateNodeConfig(node.id, {
                maxConcurrency: event.target.value ? Number(event.target.value) : undefined,
              })
            }
            className={inputClass}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${prefix}-max-items`} className={labelClass}>
            Max Items
          </label>
          <input
            id={`${prefix}-max-items`}
            type="number"
            min={1}
            max={200}
            value={config.maxItems ?? 50}
            onChange={(event) =>
              updateNodeConfig(node.id, {
                maxItems: event.target.value ? Number(event.target.value) : undefined,
              })
            }
            className={inputClass}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={`${prefix}-prompt-template`} className={labelClass}>
          Item Prompt Template
        </label>
        <textarea
          id={`${prefix}-prompt-template`}
          rows={2}
          value={config.itemPromptTemplate ?? ""}
          onChange={(event) =>
            updateNodeConfig(node.id, { itemPromptTemplate: event.target.value || undefined })
          }
          placeholder="Verify item {{index}}: {{item}}"
          className={inputClass}
        />
      </div>

      <label
        htmlFor={`${prefix}-fail-fast`}
        className="flex items-center gap-2 rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-2.5 py-2 text-xs text-zinc-200 cursor-pointer"
      >
        <input
          id={`${prefix}-fail-fast`}
          type="checkbox"
          className={checkboxClass}
          checked={config.failFast === true}
          onChange={(event) =>
            updateNodeConfig(node.id, { failFast: event.target.checked })
          }
        />
        <span>Fail fast on first item error</span>
      </label>
    </PanelSection>
  );
}
