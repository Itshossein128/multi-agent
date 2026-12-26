"use client";

import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { useOrgPath } from "@/components/organization/OrgProvider";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2, Upload } from "lucide-react";
import { ARCHETYPE_DESCRIPTORS, isWorkflowArchetypeValid, resolveWorkflowArchetype, type AgentRecord, type ToolRecord, type WorkflowArchetypeCategory, type WorkflowArchetypeConfig, type WorkflowDefinition } from "@multi-agent/types";
import { workflowService } from "@/services/workflowService";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { Button } from "@/components/ui/button";
import { deleteWorkflowConfirmMessage } from "@/lib/workflow/deleteConfirmMessage";
import { CreateWorkflowDialog, type CreateWorkflowDialogMode, type CreateWorkflowDialogSubmitPayload } from "@/components/workflow/CreateWorkflowDialog";

export type WorkspacePackage = {
  version?: number;
  workflows?: WorkflowDefinition[];
  agents?: AgentRecord[];
  tools?: ToolRecord[];
};

export function formatArchetypeLabel(
  archetype?: string | { archetype?: WorkflowArchetypeCategory; archetypeConfig?: WorkflowArchetypeConfig }
): string {
  const category: WorkflowArchetypeCategory =
    typeof archetype === "object" && archetype !== null
      ? resolveWorkflowArchetype(archetype)
      : isWorkflowArchetypeValid(archetype)
        ? archetype
        : "linear-pipeline";
  return ARCHETYPE_DESCRIPTORS[category].label;
}

const ARCHETYPE_BADGE_CLASS: Record<WorkflowArchetypeCategory, string> = {
  "linear-pipeline": `studio-badge-blue ${ARCHETYPE_DESCRIPTORS["linear-pipeline"].badgeClass}`,
  "hierarchical-supervisor": `studio-badge-purple ${ARCHETYPE_DESCRIPTORS["hierarchical-supervisor"].badgeClass}`,
  "evaluator-optimizer": ARCHETYPE_DESCRIPTORS["evaluator-optimizer"].badgeClass,
  "autonomous-swarm": ARCHETYPE_DESCRIPTORS["autonomous-swarm"].badgeClass,
};

/** Reject workspace packages whose archetype fields violate the archetype contract. */
export function assertWorkspaceArchetypes(workspace: WorkspacePackage): void {
  for (const workflow of workspace.workflows ?? []) {
    const message = archetypeImportError(workflow);
    if (message) throw new Error(message);
  }
}

export function archetypeImportError(workflow: WorkflowDefinition): string | null {
  const archetype = workflow.archetype as string | undefined;
  const category = workflow.archetypeConfig?.category as string | undefined;
  if (archetype !== undefined && !isWorkflowArchetypeValid(archetype)) {
    return `Unrecognized workflow archetype "${archetype}".`;
  }
  if (category !== undefined && !isWorkflowArchetypeValid(category)) {
    return `Unrecognized archetype category "${category}".`;
  }
  if (archetype !== undefined && category !== undefined && archetype !== category) {
    return "Workflow archetype must match archetypeConfig.category";
  }
  const steps = workflow.archetypeConfig?.maxExecutionSteps;
  if (steps !== undefined && (!Number.isInteger(steps) || steps < 1 || steps > 5000)) {
    return "maxExecutionSteps must be an integer between 1 and 5000.";
  }
  for (const guard of workflow.archetypeConfig?.recursionGuards ?? []) {
    if (!guard.routeKey?.trim() || !guard.fallbackBranch?.trim()) {
      return "Recursion guard is missing a route or fallback branch.";
    }
    if (!Number.isInteger(guard.maxIterations) || guard.maxIterations < 1 || guard.maxIterations > 10) {
      return "Recursion guard maxIterations must be an integer between 1 and 10.";
    }
  }
  return null;
}

export function WorkflowSwitcher() {
  const org = useOptionalOrg()?.org;
  const orgId = org?.id ?? "none";
  const isViewer = org?.role === "viewer";
  const orgUrl = useOrgPath();
  const router = useRouter();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const definition = useWorkflowStore((state) => state.definition);
  const agents = useWorkflowStore(state => state.agents);
  const tools = useWorkflowStore(state => state.tools);
  const skills = useWorkflowStore(state => state.skills);
  const upsertAgentRecord = useWorkflowStore(state => state.upsertAgentRecord);
  const dirty = useWorkflowStore((state) => state.isDirty);
  const saveState = useWorkflowStore((state) => state.saveState);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<CreateWorkflowDialogMode>("starter");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => {
      if (isViewer) return;
      setError("");
      setCreateMode("describe");
      setCreateOpen(true);
    };
    window.addEventListener("studio:open-workflow-architect", handler);
    return () => window.removeEventListener("studio:open-workflow-architect", handler);
  }, [isViewer]);
  const workflows = useQuery({
    queryKey: ["org", orgId, "workflows", definition.id, saveState],
    queryFn: () => workflowService.listWorkflows(),
  });

  const canLeave = () => !dirty || window.confirm("Discard unsaved workflow changes?");

  const currentArchetype = resolveWorkflowArchetype(definition);

  async function importPackage(workspace: WorkspacePackage) {
    if (!Array.isArray(workspace.workflows) || !Array.isArray(workspace.agents) || !Array.isArray(workspace.tools)) {
      throw new Error("Workspace package must include workflows, agents, and tools arrays.");
    }
    assertWorkspaceArchetypes(workspace);
    await workflowService.importWorkspace(workspace);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "workflows"] }),
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "agents"] }),
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "tools"] }),
    ]);
    const workflowId = workspace.workflows[0]?.id;
    if (workflowId) router.push(orgUrl(`/org?workflowId=${encodeURIComponent(workflowId)}`));
  }

  async function deleteCurrentWorkflow() {
    if (!window.confirm(deleteWorkflowConfirmMessage(definition.name, dirty))) return;
    const deletedId = definition.id;
    setBusy(true);
    setError("");
    try {
      await workflowService.deleteWorkflow(deletedId);
      await queryClient.invalidateQueries({ queryKey: ["org", orgId, "workflows"] });
      const remaining = (await workflowService.listWorkflows()).filter((item) => item.id !== deletedId);
      if (remaining[0]) {
        router.push(orgUrl(`/org?workflowId=${encodeURIComponent(remaining[0].id)}`));
      } else {
        const created = await workflowService.createWorkflow();
        router.push(orgUrl(`/org?workflowId=${encodeURIComponent(created.id)}`));
      }
      setBusy(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/80 bg-zinc-950/90 px-3 py-1.5 text-xs text-zinc-200">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <label className="flex min-w-0 items-center gap-2">
          <span className="hidden text-[10px] font-semibold uppercase tracking-wider text-zinc-500 sm:inline">
            Workflow
          </span>
          <select
            aria-label="Saved workflow"
            dir="ltr"
            className="studio-select h-8 w-56 max-w-64 cursor-pointer truncate rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 pr-9 text-left text-xs font-medium text-zinc-100 transition-colors hover:border-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 sm:w-64"
            value={definition.id}
            disabled={busy}
            onChange={(event) => {
              const nextId = event.target.value;
              if (nextId === definition.id) return;
              if (canLeave()) {
                router.push(orgUrl(`/org?workflowId=${encodeURIComponent(nextId)}`));
              }
            }}
          >
            {!workflows.data?.some((item) => item.id === definition.id) && (
              <option value={definition.id}>
                {definition.name} · {formatArchetypeLabel(currentArchetype)}
              </option>
            )}
            {workflows.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {formatArchetypeLabel(resolveWorkflowArchetype(item))}
              </option>
            ))}
          </select>
        </label>

        {/* Archetype Badge */}
        <span
          data-testid="workflow-archetype-badge"
          className={`hidden items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium xl:inline-flex ${ARCHETYPE_BADGE_CLASS[currentArchetype]}`}
        >
          {ARCHETYPE_DESCRIPTORS[currentArchetype].label}
        </span>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || isViewer}
            onClick={() => {
              if (!canLeave()) return;
              setError("");
              setCreateMode("starter");
              setCreateOpen(true);
            }}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New workflow
          </Button>
          <CreateWorkflowDialog
            isOpen={createOpen}
            initialMode={createMode}
            agents={agents}
            tools={tools}
            skills={skills}
            readOnly={isViewer}
            submitError={error}
            isSubmitting={busy}
            onAgentCreated={(agent) => upsertAgentRecord(agent)}
            onArchitectCommitted={async (result) => {
              for (const agent of result.createdAgents) {
                upsertAgentRecord(agent);
              }
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["org", orgId, "workflows"] }),
                queryClient.invalidateQueries({ queryKey: ["org", orgId, "agents"] }),
              ]);
              setCreateOpen(false);
              router.push(orgUrl(`/org?workflowId=${encodeURIComponent(result.workflow.id)}`));
            }}
            onClose={() => { if (!busy) setCreateOpen(false); }}
            onSubmit={async (payload: CreateWorkflowDialogSubmitPayload) => {
              setBusy(true);
              setError("");
              try {
                const created = await workflowService.createWorkflow(payload.name, payload.archetype, payload.starter);
                setCreateOpen(false);
                router.push(orgUrl(`/org?workflowId=${encodeURIComponent(created.id)}`));
                setBusy(false);
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
                setBusy(false);
              }
            }}
          />

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file || !canLeave()) return;
              setBusy(true);
              setError("");
              try {
                await importPackage(JSON.parse(await file.text()) as WorkspacePackage);
                setBusy(false);
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
                setBusy(false);
              }
            }}
          />

          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (!canLeave()) return;
              fileInputRef.current?.click();
            }}
            className="hidden h-8 gap-1.5 px-2.5 text-xs sm:inline-flex"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import package
          </Button>

          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => { void deleteCurrentWorkflow(); }}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Delete
          </Button>
        </div>
      </div>

      <nav
        aria-label="Workflow studio shortcuts"
        className="flex w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-0.5 lg:ml-auto lg:w-auto"
      >
        <Button size="sm" variant="ghost" onClick={() => { if (canLeave()) router.push(orgUrl("/org/agents")); }} className="h-7 shrink-0 rounded-md px-2.5 text-xs">
          Agent registry
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { if (canLeave()) router.push(orgUrl("/org/tools")); }} className="h-7 shrink-0 rounded-md px-2.5 text-xs">
          Tool registry
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { if (canLeave()) router.push(orgUrl("/org/memory")); }} className="h-7 shrink-0 rounded-md px-2.5 text-xs">
          Memory explorer
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { if (canLeave()) router.push(orgUrl("/runs")); }} className="h-7 shrink-0 rounded-md px-2.5 text-xs">
          Run history
        </Button>
      </nav>

      {(error || workflows.error) && (
        <p role="alert" className="w-full text-xs text-red-400">
          {error || workflows.error?.message}
        </p>
      )}
    </div>
  );
}
