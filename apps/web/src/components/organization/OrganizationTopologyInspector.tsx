"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  Bot,
  Database,
  ExternalLink,
  Plug,
  Plus,
  Sparkles,
  Target,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import type {
  OrganizationReportingRole,
  OrganizationTopologyResponse,
} from "@multi-agent/types";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { organizationService } from "@/services/organizationService";
import { Button } from "@/components/ui/button";
import { HealthBadge } from "./OrganizationTopologyNodes";
import type { SelectedTopologyEntity } from "./organizationTopologyLayout";

export type TopologyInspectorMode = "entity" | "create-goal" | "request-strategy";

export interface OrganizationTopologyInspectorProps {
  topology: OrganizationTopologyResponse;
  selection: SelectedTopologyEntity | null;
  mode?: TopologyInspectorMode;
  defaultOwnerAgentId?: string;
  defaultParentGoalId?: string;
  projects: Array<{ id: string; name: string }>;
  readOnly: boolean;
  onRequestMode?: (
    mode: TopologyInspectorMode,
    defaults?: { ownerAgentId?: string; parentGoalId?: string },
  ) => void;
  onClose: () => void;
  onMutated: () => Promise<void> | void;
}

export function OrganizationTopologyInspector({
  topology,
  selection,
  mode = "entity",
  defaultOwnerAgentId,
  defaultParentGoalId,
  projects,
  readOnly,
  onRequestMode,
  onClose,
  onMutated,
}: OrganizationTopologyInspectorProps) {
  const orgUrl = useOrgPath();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const existingLine =
    mode === "entity" && selection?.type === "agent"
      ? topology.reportingLines.find((l) => l.agentId === selection.id)
      : undefined;
  const existingGoal =
    mode === "entity" && selection?.type === "goal"
      ? topology.goals.find((g) => g.id === selection.id)
      : undefined;
  const [role, setRole] = useState<OrganizationReportingRole | "">(existingLine?.role ?? "");
  const [managerId, setManagerId] = useState<string>(existingLine?.managerAgentId ?? "");
  const [delegateAgentId, setDelegateAgentId] = useState("");
  const [delegateProjectId, setDelegateProjectId] = useState("");

  // Edit goal fields
  const [editGoalTitle, setEditGoalTitle] = useState(existingGoal?.title ?? "");
  const [editGoalDescription, setEditGoalDescription] = useState(existingGoal?.description ?? "");
  const [editGoalOwnerId, setEditGoalOwnerId] = useState(existingGoal?.ownerAgentId ?? "");
  const [editGoalParentId, setEditGoalParentId] = useState(existingGoal?.parentGoalId ?? "");

  // Create goal fields
  const [newGoalTitle, setNewGoalTitle] = useState("");
  const [newGoalDescription, setNewGoalDescription] = useState("");
  const [newGoalOwnerId, setNewGoalOwnerId] = useState(defaultOwnerAgentId ?? "");
  const [newGoalParentId, setNewGoalParentId] = useState(defaultParentGoalId ?? "");
  const [newGoalProjectId, setNewGoalProjectId] = useState("");

  // Strategy proposal fields
  const [strategyTitle, setStrategyTitle] = useState("");
  const [strategyBrief, setStrategyBrief] = useState("");
  const [strategyProjectId, setStrategyProjectId] = useState(projects[0]?.id ?? "");

  useEffect(() => {
    setError(null);
    setNotice(null);
    setRole(existingLine?.role ?? "");
    setManagerId(existingLine?.managerAgentId ?? "");
    setDelegateAgentId("");
    setDelegateProjectId("");
    setEditGoalTitle(existingGoal?.title ?? "");
    setEditGoalDescription(existingGoal?.description ?? "");
    setEditGoalOwnerId(existingGoal?.ownerAgentId ?? "");
    setEditGoalParentId(existingGoal?.parentGoalId ?? "");
    setNewGoalOwnerId(defaultOwnerAgentId ?? "");
    setNewGoalParentId(defaultParentGoalId ?? "");
    if (!strategyProjectId && projects[0]?.id) {
      setStrategyProjectId(projects[0].id);
    }
  }, [
    mode,
    selection?.type,
    selection?.id,
    existingLine?.role,
    existingLine?.managerAgentId,
    existingGoal?.id,
    existingGoal?.title,
    existingGoal?.description,
    existingGoal?.ownerAgentId,
    existingGoal?.parentGoalId,
    defaultOwnerAgentId,
    defaultParentGoalId,
    projects,
    strategyProjectId,
  ]);

  const runAction = async (fn: () => Promise<unknown>, successMessage?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await onMutated();
      if (successMessage) setNotice(successMessage);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  };

  const ceoLine = topology.reportingLines.find((line) => line.role === "ceo");

  const renderContent = () => {
    if (mode === "create-goal") {
      return (
        <form
          className="space-y-3"
          data-testid="inspector-create-goal-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (readOnly || !newGoalTitle.trim()) return;
            void runAction(async () => {
              await organizationService.createGoal({
                title: newGoalTitle.trim(),
                description: newGoalDescription.trim(),
                ownerAgentId: newGoalOwnerId || null,
                parentGoalId: newGoalParentId || null,
                projectId: newGoalProjectId || null,
              });
              setNewGoalTitle("");
              setNewGoalDescription("");
            }, "Goal created.");
          }}
        >
          <div className="flex items-center gap-2">
            <Target className="h-5 w-5 shrink-0 text-emerald-300" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-zinc-100">Create Organization Goal</h3>
          </div>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Goal title</span>
            <input
              type="text"
              required
              dir="auto"
              aria-label="New goal title"
              disabled={readOnly || busy}
              value={newGoalTitle}
              onChange={(e) => setNewGoalTitle(e.target.value)}
              placeholder="e.g. Ship v2 onboarding flow"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Description</span>
            <textarea
              rows={3}
              dir="auto"
              aria-label="New goal description"
              disabled={readOnly || busy}
              value={newGoalDescription}
              onChange={(e) => setNewGoalDescription(e.target.value)}
              placeholder="Measurable outcome or success criteria…"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Owner agent</span>
            <select
              aria-label="New goal owner agent"
              disabled={readOnly || busy}
              value={newGoalOwnerId}
              onChange={(e) => setNewGoalOwnerId(e.target.value)}
              className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            >
              <option value="">Unassigned</option>
              {topology.agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Parent goal</span>
            <select
              aria-label="New goal parent goal"
              disabled={readOnly || busy}
              value={newGoalParentId}
              onChange={(e) => setNewGoalParentId(e.target.value)}
              className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            >
              <option value="">Top-level goal</option>
              {topology.goals.map((g) => (
                <option key={g.id} value={g.id}>{g.title}</option>
              ))}
            </select>
          </label>
          {projects.length > 0 && (
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Project (optional)</span>
              <select
                aria-label="New goal project"
                disabled={readOnly || busy}
                value={newGoalProjectId}
                onChange={(e) => setNewGoalProjectId(e.target.value)}
                className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
              >
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </label>
          )}
          <Button
            type="submit"
            size="sm"
            data-testid="inspector-submit-create-goal"
            disabled={readOnly || busy || !newGoalTitle.trim()}
            className="w-full"
          >
            {busy ? "Creating…" : "Create goal"}
          </Button>
        </form>
      );
    }

    if (mode === "request-strategy") {
      return (
        <form
          className="space-y-3"
          data-testid="inspector-strategy-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (readOnly || !strategyTitle.trim() || !strategyBrief.trim() || !strategyProjectId) return;
            void runAction(async () => {
              await organizationService.requestStrategyProposal({
                title: strategyTitle.trim(),
                brief: strategyBrief.trim(),
                projectId: strategyProjectId,
              });
              setStrategyTitle("");
              setStrategyBrief("");
            }, "Strategy proposal requested from CEO agent.");
          }}
        >
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 shrink-0 text-purple-300" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-zinc-100">Request CEO Strategy Proposal</h3>
          </div>
          {!ceoLine ? (
            <p className="rounded-lg border border-amber-500/35 bg-amber-950/25 px-2.5 py-2 text-xs text-amber-200">
              Assign a CEO role to an agent on the Org Chart before requesting a strategy proposal.
            </p>
          ) : (
            <p className="text-xs text-zinc-400">
              Submits a strategy task to your CEO agent and creates a proposed goal awaiting approval.
            </p>
          )}
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Strategy title</span>
            <input
              type="text"
              required
              dir="auto"
              aria-label="Strategy title"
              disabled={readOnly || busy || !ceoLine}
              value={strategyTitle}
              onChange={(e) => setStrategyTitle(e.target.value)}
              placeholder="e.g. Q1 Reliability Roadmap"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Brief</span>
            <textarea
              rows={4}
              required
              dir="auto"
              aria-label="Strategy brief"
              disabled={readOnly || busy || !ceoLine}
              value={strategyBrief}
              onChange={(e) => setStrategyBrief(e.target.value)}
              placeholder="Outline context, goals, and constraints for the CEO agent…"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            />
          </label>
          <label className="block space-y-1 text-xs text-zinc-300">
            <span>Project</span>
            <select
              aria-label="Strategy project"
              disabled={readOnly || busy || !ceoLine}
              value={strategyProjectId}
              onChange={(e) => setStrategyProjectId(e.target.value)}
              className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
            >
              <option value="">Select project…</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <Button
            type="submit"
            size="sm"
            data-testid="inspector-submit-strategy"
            disabled={readOnly || busy || !ceoLine || !strategyTitle.trim() || !strategyBrief.trim() || !strategyProjectId}
            className="w-full"
          >
            {busy ? "Requesting…" : "Request strategy proposal"}
          </Button>
        </form>
      );
    }

    if (!selection) {
      return <p className="text-xs text-zinc-400">Select a node on the canvas to inspect or edit it.</p>;
    }
    if (selection.type === "agent") {
      const agent = topology.agents.find((a) => a.id === selection.id);
      if (!agent) return <p className="text-xs text-zinc-400">Agent not found.</p>;
      const signals = topology.healthSignals.filter(
        (s) => s.entityId === agent.id || s.relatedEntityIds.includes(agent.id),
      );
      return (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="h-5 w-5 shrink-0 text-indigo-300" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-zinc-100">{agent.name}</h3>
                <p className="truncate text-xs text-zinc-400">{agent.backendLabel}</p>
              </div>
            </div>
          </div>

          {signals.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {signals.map((s) => (
                <HealthBadge key={s.id} signal={s} />
              ))}
            </div>
          )}

          {agent.description && <p className="text-xs text-zinc-300">{agent.description}</p>}

          <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
              Reporting Line
            </p>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Role</span>
              <select
                aria-label="Inspector agent role"
                disabled={readOnly || busy}
                value={role}
                onChange={(e) => setRole(e.target.value as OrganizationReportingRole | "")}
                className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 disabled:opacity-50"
              >
                <option value="">No role assigned</option>
                <option value="ceo">CEO</option>
                <option value="manager">Manager</option>
                <option value="member">Member</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs text-zinc-300">
              <span>Manager</span>
              <select
                aria-label="Inspector agent manager"
                disabled={readOnly || busy || role === "ceo"}
                value={role === "ceo" ? "" : managerId}
                onChange={(e) => setManagerId(e.target.value)}
                className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 disabled:opacity-50"
              >
                <option value="">No manager</option>
                {topology.agents
                  .filter((other) => other.id !== agent.id)
                  .map((other) => (
                    <option key={other.id} value={other.id}>
                      {other.name}
                    </option>
                  ))}
              </select>
            </label>
            {!readOnly && (
              <Button
                type="button"
                size="sm"
                data-testid="inspector-save-reporting-line"
                disabled={busy || !role}
                onClick={() =>
                  void runAction(() =>
                    organizationService.setReportingLine(agent.id, {
                      role: role as OrganizationReportingRole,
                      managerAgentId: role === "ceo" ? null : managerId || null,
                    }),
                  )
                }
                className="w-full"
              >
                {busy ? "Saving…" : "Save reporting line"}
              </Button>
            )}
          </div>

          {!readOnly && onRequestMode && (
            <div className="flex flex-col gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="inspector-create-goal-for-agent"
                onClick={() => onRequestMode("create-goal", { ownerAgentId: agent.id })}
                className="w-full gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create goal for agent</span>
              </Button>
              {existingLine?.role === "ceo" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="inspector-request-strategy-for-ceo"
                  onClick={() => onRequestMode("request-strategy")}
                  className="w-full gap-1.5 border-purple-500/40 text-purple-200 hover:bg-purple-950/30"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Request CEO strategy</span>
                </Button>
              )}
            </div>
          )}

          <Link
            href={orgUrl(`/org/agents/${encodeURIComponent(agent.id)}`)}
            data-testid="inspector-open-agent-link"
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-indigo-300 hover:bg-zinc-800"
          >
            <span>Open agent detail</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      );
    }

    if (selection.type === "goal") {
      const goal = topology.goals.find((g) => g.id === selection.id);
      if (!goal) return <p className="text-xs text-zinc-400">Goal not found.</p>;
      const tasks = topology.goalTasks.filter((t) => t.goalId === goal.id);
      const strategyReady =
        !tasks.some((t) => t.strategyProposal) ||
        tasks.some((t) => t.strategyProposal && ["completed", "done"].includes(t.status) && Boolean(t.output?.trim()));
      const signals = topology.healthSignals.filter((s) => s.entityId === goal.id);

      return (
        <div className="space-y-4">
          <div className="flex items-center gap-2 min-w-0">
            <Target className="h-5 w-5 shrink-0 text-emerald-300" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-zinc-100">{goal.title}</h3>
              <p className="text-xs capitalize text-zinc-400">{goal.status}</p>
            </div>
          </div>

          {signals.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {signals.map((s) => <HealthBadge key={s.id} signal={s} />)}
            </div>
          )}

          {goal.description && <p className="text-xs text-zinc-300">{goal.description}</p>}

          {!readOnly && (
            <form
              className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3"
              data-testid="inspector-edit-goal-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!editGoalTitle.trim()) return;
                void runAction(
                  () =>
                    organizationService.updateGoal(goal.id, {
                      title: editGoalTitle.trim(),
                      description: editGoalDescription.trim(),
                      ownerAgentId: editGoalOwnerId || null,
                      parentGoalId: editGoalParentId || null,
                    }),
                  "Goal updated.",
                );
              }}
            >
              <p className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
                Edit Goal
              </p>
              <label className="block space-y-1 text-xs text-zinc-300">
                <span>Title</span>
                <input
                  type="text"
                  required
                  dir="auto"
                  aria-label="Edit goal title"
                  disabled={busy}
                  value={editGoalTitle}
                  onChange={(e) => setEditGoalTitle(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </label>
              <label className="block space-y-1 text-xs text-zinc-300">
                <span>Description</span>
                <textarea
                  rows={2}
                  dir="auto"
                  aria-label="Edit goal description"
                  disabled={busy}
                  value={editGoalDescription}
                  onChange={(e) => setEditGoalDescription(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </label>
              <label className="block space-y-1 text-xs text-zinc-300">
                <span>Owner</span>
                <select
                  aria-label="Edit goal owner"
                  disabled={busy}
                  value={editGoalOwnerId}
                  onChange={(e) => setEditGoalOwnerId(e.target.value)}
                  className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="">Unassigned</option>
                  {topology.agents.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-xs text-zinc-300">
                <span>Parent goal</span>
                <select
                  aria-label="Edit goal parent"
                  disabled={busy}
                  value={editGoalParentId}
                  onChange={(e) => setEditGoalParentId(e.target.value)}
                  className="studio-select w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="">Top-level goal</option>
                  {topology.goals
                    .filter((g) => g.id !== goal.id)
                    .map((g) => (
                      <option key={g.id} value={g.id}>{g.title}</option>
                    ))}
                </select>
              </label>
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  data-testid="inspector-save-goal"
                  disabled={busy || !editGoalTitle.trim()}
                  className="flex-1"
                >
                  {busy ? "Saving…" : "Save goal"}
                </Button>
                {onRequestMode && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="inspector-add-child-goal"
                    disabled={busy}
                    onClick={() =>
                      onRequestMode("create-goal", {
                        ownerAgentId: goal.ownerAgentId ?? undefined,
                        parentGoalId: goal.id,
                      })
                    }
                  >
                    + Child
                  </Button>
                )}
              </div>
            </form>
          )}

          {!readOnly && goal.status === "proposed" && (
            <Button
              type="button"
              size="sm"
              disabled={busy || !strategyReady}
              onClick={() => void runAction(() => organizationService.updateGoal(goal.id, { status: "active" }))}
              className="w-full"
            >
              Approve goal
            </Button>
          )}

          {!readOnly && goal.status === "active" && (
            <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
              <p className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
                Delegate to task
              </p>
              <select
                aria-label="Delegate goal agent"
                value={delegateAgentId}
                onChange={(e) => setDelegateAgentId(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
              >
                <option value="">Select agent…</option>
                {topology.agents.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              {!goal.projectId && (
                <select
                  aria-label="Delegate goal project"
                  value={delegateProjectId}
                  onChange={(e) => setDelegateProjectId(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="">Select project…</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              )}
              <Button
                type="button"
                size="sm"
                data-testid="inspector-delegate-goal"
                disabled={busy || !delegateAgentId || (!goal.projectId && !delegateProjectId)}
                onClick={() =>
                  void runAction(() =>
                    organizationService.delegateGoal(goal.id, {
                      agentId: delegateAgentId,
                      ...(!goal.projectId ? { projectId: delegateProjectId } : {}),
                    }),
                  )
                }
                className="w-full"
              >
                Delegate to task
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void runAction(() => organizationService.updateGoal(goal.id, { status: "completed" }))}
                className="w-full"
              >
                Mark completed
              </Button>
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
              Tasks ({tasks.length})
            </p>
            {tasks.length === 0 ? (
              <p className="text-xs text-zinc-500">No tasks delegated yet.</p>
            ) : (
              tasks.map((task) => (
                <Link
                  key={task.id}
                  href={orgUrl(`/tasks?taskId=${encodeURIComponent(task.id)}`)}
                  className="block rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-indigo-300 hover:border-zinc-700"
                >
                  <span className="font-medium">{task.title}</span>
                  <span className="block text-[10px] text-zinc-400">{task.status}</span>
                </Link>
              ))
            )}
          </div>
        </div>
      );
    }

    if (selection.type === "workflow") {
      const wf = topology.workflows.find((w) => w.id === selection.id);
      if (!wf) return <p className="text-xs text-zinc-400">Workflow not found.</p>;
      return (
        <div className="space-y-4">
          <div className="flex items-center gap-2 min-w-0">
            <Workflow className="h-5 w-5 shrink-0 text-blue-300" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-zinc-100">{wf.name}</h3>
              <p className="text-xs text-zinc-400">{wf.archetype}</p>
            </div>
          </div>
          <p className="text-xs text-zinc-300">
            {wf.agentIds.length} agent{wf.agentIds.length === 1 ? "" : "s"} · {wf.toolIds.length} tool{wf.toolIds.length === 1 ? "" : "s"} · {wf.memoryKeys.length} memory key{wf.memoryKeys.length === 1 ? "" : "s"}
          </p>
          <Link
            href={orgUrl(`/org?workflowId=${encodeURIComponent(wf.id)}`)}
            data-testid="inspector-open-workflow-link"
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-600/20 px-3 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-600/30"
          >
            <span>Open in Workflow Studio</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      );
    }

    if (selection.type === "tool_group") {
      const group = topology.toolGroups.find((g) => g.id === selection.id);
      if (!group) return <p className="text-xs text-zinc-400">Tool group not found.</p>;
      const signals = topology.healthSignals.filter((s) => s.entityId === group.id);
      return (
        <div className="space-y-4">
          <div className="flex items-center gap-2 min-w-0">
            {group.kind === "mcp_server" ? (
              <Plug className="h-5 w-5 shrink-0 text-violet-300" aria-hidden="true" />
            ) : (
              <Wrench className="h-5 w-5 shrink-0 text-amber-300" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-zinc-100">{group.label}</h3>
              <p className="text-xs text-zinc-400">{group.category} · {group.toolIds.length} tool{group.toolIds.length === 1 ? "" : "s"}</p>
            </div>
          </div>
          {signals.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {signals.map((s) => <HealthBadge key={s.id} signal={s} />)}
            </div>
          )}
          <div className="space-y-1.5 text-xs text-zinc-300">
            <p>Used by {group.agentIds.length} agent{group.agentIds.length === 1 ? "" : "s"} across {group.workflowIds.length} workflow{group.workflowIds.length === 1 ? "" : "s"}.</p>
          </div>
          <Link
            href={orgUrl("/org/tools")}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-indigo-300 hover:bg-zinc-800"
          >
            <span>Open Tool Registry</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      );
    }

    const ns = topology.memoryNamespaces.find((m) => m.id === selection.id);
    if (!ns) return <p className="text-xs text-zinc-400">Memory namespace not found.</p>;
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 min-w-0">
          <Database className="h-5 w-5 shrink-0 text-cyan-300" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-zinc-100">{ns.label}</h3>
            <p className="text-xs capitalize text-zinc-400">{ns.scope} memory namespace</p>
          </div>
        </div>
        <p className="text-xs text-zinc-400">
          Metadata only
          {typeof ns.entryCount === "number"
            ? ` · ${ns.entryCount}${ns.entryCount >= 100 ? "+" : ""} stored entr${ns.entryCount === 1 ? "y" : "ies"}`
            : ""}
          . Open Memory Explorer to inspect entries scoped to this namespace.
        </p>
        <Link
          href={orgUrl(`/org/memory?scope=${encodeURIComponent(ns.scope)}&scopeId=${encodeURIComponent(ns.targetId)}`)}
          data-testid="inspector-open-memory-link"
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/35 px-3 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-950/55"
        >
          <span>Open in Memory Explorer</span>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
    );
  };

  return (
    <aside
      aria-label="Topology entity inspector"
      data-testid="topology-inspector"
      className="flex w-full lg:w-80 shrink-0 flex-col border-t lg:border-t-0 lg:border-l border-zinc-800 bg-zinc-950/95"
    >
      <div className="flex items-center justify-between border-b border-zinc-800 px-3.5 py-2.5">
        <span className="text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
          Inspector
        </span>
        <button
          type="button"
          aria-label="Close inspector"
          onClick={onClose}
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {error && (
          <p role="alert" className="rounded-lg border border-red-500/40 bg-red-950/30 px-2.5 py-2 text-xs text-red-200">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-2.5 py-2 text-xs text-emerald-200">
            {notice}
          </p>
        )}
        {renderContent()}
      </div>
    </aside>
  );
}
