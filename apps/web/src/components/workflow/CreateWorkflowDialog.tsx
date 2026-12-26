"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Plus, Sparkles } from "lucide-react";
import {
  archetypeStarters,
  starters,
  type ArchetypeStarterId,
  type StarterId,
  type StarterSelection,
} from "@/lib/workflow/starters";
import {
  ARCHETYPE_DESCRIPTORS,
  type AgentRecord,
  type SkillRecord,
  type ToolRecord,
  type WorkflowArchetypeCategory,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { WorkflowArchitectPanel } from "./WorkflowArchitectPanel";
import { InlineAgentDrawer } from "./InlineAgentDrawer";

export interface CreateWorkflowDialogSubmitPayload {
  name: string;
  starter?: StarterSelection;
  archetype: WorkflowArchetypeCategory;
}

export type CreateWorkflowDialogMode = "starter" | "describe";

export interface CreateWorkflowDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateWorkflowDialogSubmitPayload) => Promise<void>;
  onArchitectCommitted?: (result: { workflow: WorkflowDefinition; createdAgents: AgentRecord[] }) => void;
  onAgentCreated?: (agent: AgentRecord) => void;
  initialMode?: CreateWorkflowDialogMode;
  isSubmitting?: boolean;
  agents?: AgentRecord[];
  tools?: ToolRecord[];
  skills?: SkillRecord[];
  readOnly?: boolean;
  submitError?: string;
}

const ARCHETYPE_ORDER: WorkflowArchetypeCategory[] = [
  "linear-pipeline",
  "hierarchical-supervisor",
  "evaluator-optimizer",
  "autonomous-swarm",
];

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((element) => !element.hasAttribute("disabled"));
}

export function validateWorkflowName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 200) {
    return "Workflow name must be 1–200 characters.";
  }
  return null;
}

export function CreateWorkflowDialog(props: CreateWorkflowDialogProps) {
  return props.isOpen ? <OpenWorkflowDialog key={props.initialMode ?? "starter"} {...props} /> : null;
}

function OpenWorkflowDialog({
  onClose,
  onSubmit,
  onArchitectCommitted,
  onAgentCreated,
  initialMode = "starter",
  isSubmitting = false,
  agents = [],
  tools = [],
  skills = [],
  readOnly = false,
  submitError,
}: CreateWorkflowDialogProps) {
  const [mode, setMode] = useState<CreateWorkflowDialogMode>(initialMode);
  const [starter, setStarter] = useState<ArchetypeStarterId | "">("");
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);
  const [localCreatedAgents, setLocalCreatedAgents] = useState<AgentRecord[]>([]);
  const [inlineCreateRole, setInlineCreateRole] = useState<{ index: number; roleLabel: string } | null>(null);

  const allAgents = useMemo(() => {
    const byId = new Map<string, AgentRecord>();
    for (const agent of agents) byId.set(agent.id, agent);
    for (const agent of localCreatedAgents) byId.set(agent.id, agent);
    return [...byId.values()];
  }, [agents, localCreatedAgents]);

  const titleId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [name, setName] = useState("Untitled Workflow");
  const [archetype, setArchetype] = useState<WorkflowArchetypeCategory>("linear-pipeline");
  const [error, setError] = useState<string | null>(null);

  const availableStarters: Array<{
    id: ArchetypeStarterId;
    name: string;
    path: string;
    roles: readonly string[];
  }> = useMemo(() => {
    if (archetype === "linear-pipeline") {
      return (Object.entries(starters) as Array<[StarterId, (typeof starters)[StarterId]]>).map(([id, item]) => ({
        id,
        name: item.name,
        path: item.path,
        roles: item.roles,
      }));
    }
    const item = archetypeStarters[archetype];
    return item ? [{ id: item.id, name: item.name, path: item.path, roles: item.roles }] : [];
  }, [archetype]);

  const template = starter ? availableStarters.find((item) => item.id === starter) ?? null : null;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>("input, textarea")?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (inlineCreateRole) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const items = focusableElements(dialogRef.current);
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
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, inlineCreateRole]);

  async function submit() {
    if (isSubmitting || readOnly) return;
    const nameError = validateWorkflowName(name);
    if (nameError) {
      setError(nameError);
      return;
    }
    setError(null);
    if (template?.roles.some((_, i) => !allAgents.some((a) => a.id === selectedAgents[i] && a.enabled !== false))) {
      setError("Choose an enabled agent for each role.");
      return;
    }
    await onSubmit({
      name: name.trim(),
      archetype,
      ...(template && starter ? { starter: { id: starter, agents: selectedAgents } } : {}),
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/80 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="studio-editor flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl"
      >
        <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-zinc-800/80 px-5 py-4">
          <div>
            <h2 id={titleId} className="text-base font-semibold text-zinc-100">New workflow</h2>
            <p id={descriptionId} className="mt-1 text-xs text-zinc-400">
              Choose an archetype starter or describe your team in plain language.
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Workflow creation mode"
            className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "starter"}
              data-testid="create-workflow-tab-starter"
              onClick={() => {
                setMode("starter");
                setError(null);
              }}
              className={cn(
                "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                mode === "starter" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100",
              )}
            >
              Blank / Starter
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "describe"}
              data-testid="create-workflow-tab-describe"
              onClick={() => {
                if (template && name === template.name) {
                  setName("Untitled Workflow");
                }
                setMode("describe");
                setError(null);
              }}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                mode === "describe" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100",
              )}
            >
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Describe a Workflow
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <label className="block space-y-1 text-xs font-semibold uppercase tracking-widest text-zinc-500">
            Workflow name
            <input
              aria-label="Workflow name"
              dir="auto"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              value={name}
              maxLength={200}
              disabled={isSubmitting || readOnly}
              onChange={(event) => setName(event.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-2 text-sm font-normal normal-case tracking-normal text-zinc-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400"
            />
          </label>

          {mode === "describe" ? (
            <WorkflowArchitectPanel
              workflowName={name}
              agents={allAgents}
              disabled={readOnly || isSubmitting}
              onWorkflowNameChange={(nextName) => setName(nextName)}
              onCancel={onClose}
              onCommitted={(result) => {
                if (onArchitectCommitted) {
                  onArchitectCommitted(result);
                } else {
                  onClose();
                }
              }}
            />
          ) : (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {error && (
                <p id={errorId} role="alert" className="text-xs text-red-300">{error}</p>
              )}

              {availableStarters.length > 0 && (
                <fieldset disabled={isSubmitting || readOnly} className="space-y-2 rounded-lg border border-zinc-800 p-3">
                  <label className="block text-xs text-zinc-300">
                    Start with
                    <select
                      aria-label="Start with"
                      data-testid="create-workflow-starter-select"
                      className="studio-select mt-1 w-full rounded-md bg-zinc-900 p-2 text-sm text-zinc-100"
                      value={starter}
                      onChange={(event) => {
                        const next = event.target.value as ArchetypeStarterId | "";
                        const nextItem = availableStarters.find((item) => item.id === next);
                        if (
                          name === "Untitled Workflow" ||
                          (template && name === template.name)
                        ) {
                          setName(nextItem ? nextItem.name : "Untitled Workflow");
                        }
                        setStarter(next);
                        setSelectedAgents([]);
                        setError(null);
                      }}
                    >
                      <option value="">Blank / Default archetype scaffold</option>
                      {availableStarters.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {template && <p className="text-xs text-indigo-300">{template.path}</p>}
                  {template?.roles.map((role, i) => (
                    <div key={role} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`starter-role-${i}`}
                          className="text-xs text-zinc-300"
                        >
                          {role}
                        </label>
                        {!readOnly && (
                          <button
                            type="button"
                            data-testid={`create-role-agent-${i}`}
                            onClick={() => setInlineCreateRole({ index: i, roleLabel: role })}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400 cursor-pointer"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                            <span>Create new agent</span>
                          </button>
                        )}
                      </div>
                      <select
                        id={`starter-role-${i}`}
                        aria-label={role}
                        className="studio-select w-full rounded-md bg-zinc-900 p-2 text-sm text-zinc-100"
                        value={selectedAgents[i] ?? ""}
                        onChange={(event) => {
                          const next = [...selectedAgents];
                          next[i] = event.target.value;
                          setSelectedAgents(next);
                          setError(null);
                        }}
                      >
                        <option value="">Choose an agent</option>
                        {allAgents.map((agent) => (
                          <option key={agent.id} value={agent.id} disabled={agent.enabled === false}>
                            {agent.name}{agent.enabled === false ? " (disabled)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                  {template && (
                    <p className="text-xs text-zinc-400">
                      {starter === "remember"
                        ? "Stores your latest request for this workflow in PostgreSQL. Run twice to compare. Avoid sensitive data."
                        : !template.roles.length
                          ? "No model or API key needed."
                          : "Select existing enabled agents or click Create new agent inline above."}
                    </p>
                  )}
                </fieldset>
              )}

              <fieldset className="space-y-2" disabled={isSubmitting || readOnly}>
                <legend className="text-xs font-semibold uppercase tracking-widest text-zinc-500">Archetype</legend>
                {ARCHETYPE_ORDER.map((id) => {
                  const descriptor = ARCHETYPE_DESCRIPTORS[id];
                  const selected = archetype === id;
                  return (
                    <label
                      key={id}
                      className={cn(
                        "flex cursor-pointer gap-3 rounded-lg border p-3 focus-within:ring-1 focus-within:ring-indigo-400",
                        selected ? descriptor.badgeClass : "border-zinc-800 bg-zinc-900/40 text-zinc-300",
                      )}
                    >
                      <input
                        type="radio"
                        name="workflow-archetype"
                        value={id}
                        checked={selected}
                        aria-label={descriptor.label}
                        className="mt-1"
                        onChange={() => {
                          setArchetype(id);
                          setStarter("");
                          setSelectedAgents([]);
                          setError(null);
                        }}
                      />
                      <span>
                        <span className="block text-sm font-semibold normal-case tracking-normal">{descriptor.label}</span>
                        <span className="mt-1 block text-xs font-normal normal-case tracking-normal text-zinc-300">{descriptor.description}</span>
                        <span className="mt-1 block text-[11px] font-normal normal-case tracking-normal text-zinc-400">{descriptor.topologyConstraint}</span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>

              {submitError && <p role="alert" className="text-xs text-red-300">{submitError}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>Cancel</Button>
                <Button type="submit" disabled={isSubmitting || readOnly}>{isSubmitting ? "Creating…" : "Create"}</Button>
              </div>
            </form>
          )}
        </div>
      </div>

      {inlineCreateRole && (
        <InlineAgentDrawer
          open
          stacked
          mode="create"
          agentId={null}
          agents={allAgents}
          tools={tools}
          skills={skills}
          defaultName={inlineCreateRole.roleLabel}
          defaultSystemPrompt={`You are the ${inlineCreateRole.roleLabel} agent.`}
          readOnly={readOnly}
          onClose={() => setInlineCreateRole(null)}
          onSaved={(created) => {
            setLocalCreatedAgents((prev) => [...prev, created]);
            setSelectedAgents((prev) => {
              const next = [...prev];
              next[inlineCreateRole.index] = created.id;
              return next;
            });
            setError(null);
            onAgentCreated?.(created);
            setInlineCreateRole(null);
          }}
        />
      )}
    </div>
  );
}
