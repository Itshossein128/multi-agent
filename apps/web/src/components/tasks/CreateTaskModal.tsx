"use client";

import { scopedApiPath } from "@/lib/orgRoute";

import React, { useEffect, useState } from "react";
import { Link2, Sparkles, X } from "lucide-react";
import {
  BoardAgent,
  BoardWorkflow,
  TASK_COLUMNS,
  TASK_PRIORITIES,
  Task,
  TaskPriority,
  TaskStatus,
} from "@/lib/taskStatus";
import { Button } from "@/components/ui/button";
import { CreateTaskInput } from "@/hooks/useTasksQuery";

interface ProjectOption {
  id: string;
  name: string;
  usesDefaultWorkspace?: boolean;
}

interface WorkspaceOption {
  id: string;
  name: string;
  projectId: string;
}

interface CreateTaskModalProps {
  defaultStatus: TaskStatus;
  tasks: Task[];
  agents: BoardAgent[];
  workflows: BoardWorkflow[];
  isMutating: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onCreate: (input: CreateTaskInput) => Promise<unknown>;
}

const selectClass =
  "w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500";
const labelClass = "text-[11px] font-semibold uppercase tracking-wider text-zinc-500";

export function CreateTaskModal({
  defaultStatus,
  tasks,
  agents,
  workflows,
  isMutating,
  errorMessage,
  onClose,
  onCreate,
}: CreateTaskModalProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [status, setStatus] = useState<TaskStatus>(defaultStatus);
  const [assignedAgent, setAssignedAgent] = useState("");
  const [workflowId, setWorkflowId] = useState("");
  const [parentTaskId, setParentTaskId] = useState("");
  const [dependencies, setDependencies] = useState<string[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectWorkspaces, setProjectWorkspaces] = useState<WorkspaceOption[]>([]);
  const [projectId, setProjectId] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [newProjectName, setNewProjectName] = useState("");
  const [pendingInlineProject, setPendingInlineProject] = useState(false);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(false);

  const selectedProject = projects.find((p) => p.id === projectId);
  const usesDefaultWorkspace =
    !pendingInlineProject &&
    (Boolean(selectedProject?.usesDefaultWorkspace) ||
      (!loadingWorkspaces && Boolean(projectId) && projectWorkspaces.length === 0));
  const workspaceRequired =
    !pendingInlineProject && Boolean(projectId) && !loadingWorkspaces && !usesDefaultWorkspace;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isMutating) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMutating, onClose]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const projRes = await fetch(scopedApiPath("/api/projects"));
        const projBody = await projRes.json();
        if (!projRes.ok) throw new Error(projBody.error ?? "Failed to load projects");
        if (cancelled) return;
        const proj = (projBody as ProjectOption[]) ?? [];
        setProjects(proj);
        if (proj[0]) setProjectId(proj[0].id);
      } catch (err) {
        if (!cancelled) setOptionsError(err instanceof Error ? err.message : "Failed to load options");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!projectId) {
      setProjectWorkspaces([]);
      setWorkspaceId("");
      return;
    }
    let cancelled = false;
    setLoadingWorkspaces(true);
    (async () => {
      try {
        const res = await fetch(scopedApiPath(`/api/projects/${encodeURIComponent(projectId)}/workspaces`));
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Failed to load workspaces");
        if (cancelled) return;
        const list = (body as WorkspaceOption[]) ?? [];
        setProjectWorkspaces(list);
        const project = projects.find((p) => p.id === projectId);
        if (project?.usesDefaultWorkspace || list.length === 0) {
          setWorkspaceId("");
        } else if (!list.some((ws) => ws.id === workspaceId)) {
          setWorkspaceId(list[0]?.id ?? "");
        }
        setOptionsError(null);
      } catch (err) {
        if (!cancelled) {
          setProjectWorkspaces([]);
          setOptionsError(err instanceof Error ? err.message : "Failed to load workspaces");
        }
      } finally {
        if (!cancelled) setLoadingWorkspaces(false);
      }
    })();
    return () => { cancelled = true; };
    // workspaceId intentionally omitted — only reload when project changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projects]);

  const toggleDependency = (taskId: string) => {
    setDependencies((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
    );
  };

  const stageInlineProject = () => {
    setPendingInlineProject(true);
    setProjectId("");
    setWorkspaceId("");
    setProjectWorkspaces([]);
    setOptionsError(null);
  };

  const clearInlineProject = () => {
    setPendingInlineProject(false);
    setNewProjectName("");
  };

  const canSubmit =
    Boolean(title.trim()) &&
    (pendingInlineProject || Boolean(projectId)) &&
    (!workspaceRequired || Boolean(workspaceId)) &&
    !isMutating;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    await onCreate({
      title: title.trim(),
      description: description.trim() || undefined,
      priority,
      status,
      assignedAgent: assignedAgent || null,
      assignedAgents: assignedAgent ? [assignedAgent] : [],
      workflowId: workflowId || null,
      parentTaskId: parentTaskId || null,
      dependencies,
      ...(pendingInlineProject
        ? {
            createProject: newProjectName.trim()
              ? { name: newProjectName.trim() }
              : {},
            workspaceId: null,
          }
        : {
            projectId,
            workspaceId: workspaceRequired && workspaceId ? workspaceId : null,
          }),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-task-modal-title"
        className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <h3 id="create-task-modal-title" className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Sparkles className="h-4 w-4 text-indigo-400" aria-hidden="true" />
            Create Task
          </h3>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-5 py-4 overflow-y-auto flex-1">
          <div className="space-y-1.5">
            <label htmlFor="create-task-title" className={labelClass}>Title *</label>
            <input
              id="create-task-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="E.g., Implement JWT auth middleware"
              autoFocus
              className={selectClass}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="create-task-description" className={labelClass}>Description</label>
            <textarea
              id="create-task-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Acceptance criteria, context, links..."
              rows={3}
              className={selectClass}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="create-task-project" className={labelClass}>Project *</label>
            {pendingInlineProject ? (
              <div className="space-y-2">
                <input
                  id="create-task-project"
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="New project name (optional — derived from title if empty)"
                  className={selectClass}
                />
                <p className="text-[11px] text-zinc-500">
                  Project is created when you save the task. Cancel leaves no project.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={clearInlineProject}
                  className="text-xs"
                >
                  Use existing project
                </Button>
              </div>
            ) : (
              <>
                <select
                  id="create-task-project"
                  value={projectId}
                  onChange={(e) => {
                    setProjectId(e.target.value);
                    setPendingInlineProject(false);
                  }}
                  className={selectClass}
                  required
                >
                  <option value="">Select project</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>{project.name}</option>
                  ))}
                </select>
                <div className="flex gap-2 items-center pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={stageInlineProject}
                    className="shrink-0 text-xs"
                  >
                    New project…
                  </Button>
                </div>
              </>
            )}
          </div>

          {workspaceRequired && (
            <div className="space-y-1.5">
              <label htmlFor="create-task-workspace" className={labelClass}>Workspace *</label>
              <select
                id="create-task-workspace"
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
                className={selectClass}
                required
                disabled={loadingWorkspaces}
              >
                <option value="">Select workspace</option>
                {projectWorkspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>{ws.name}</option>
                ))}
              </select>
            </div>
          )}
          {(pendingInlineProject || (projectId && usesDefaultWorkspace)) && (
            <p className="text-[11px] text-zinc-500">Uses the project default workspace.</p>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="create-task-priority" className={labelClass}>Priority</label>
              <select
                id="create-task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className={selectClass}
              >
                {TASK_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p.charAt(0).toUpperCase() + p.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="create-task-status" className={labelClass}>Initial Column</label>
              <select
                id="create-task-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as TaskStatus)}
                className={selectClass}
              >
                {TASK_COLUMNS.filter((c) => c.id !== "done" && c.id !== "failed").map(
                  (c) => (
                    <option key={c.targetStatus} value={c.targetStatus}>
                      {c.label}
                    </option>
                  ),
                )}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="create-task-agent" className={labelClass}>Assign Agent</label>
              <select
                id="create-task-agent"
                value={assignedAgent}
                onChange={(e) => setAssignedAgent(e.target.value)}
                className={selectClass}
              >
                <option value="">Unassigned</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agents.filter((candidate) => candidate.name === agent.name).length > 1 ? `${agent.name} (${agent.id})` : agent.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="create-task-workflow" className={labelClass}>Workflow (Optional)</label>
              <select
                id="create-task-workflow"
                value={workflowId}
                onChange={(e) => setWorkflowId(e.target.value)}
                className={selectClass}
              >
                <option value="">No workflow selected</option>
                {workflows.map((wf) => (
                  <option key={wf.id} value={wf.id}>
                    {wf.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="create-task-parent" className={labelClass}>Parent Task (Optional)</label>
            <select
              id="create-task-parent"
              value={parentTaskId}
              onChange={(e) => setParentTaskId(e.target.value)}
              className={selectClass}
            >
              <option value="">None (Top-level task)</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <Link2 className="h-3 w-3" aria-hidden="true" />
              Dependencies ({dependencies.length})
            </label>
            <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-900/60 p-2">
              {tasks.length === 0 && (
                <p className="px-1 py-2 text-xs text-zinc-600">No other tasks to depend on yet.</p>
              )}
              {tasks.map((task) => (
                <label
                  key={task.id}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-zinc-800/60"
                >
                  <input
                    type="checkbox"
                    checked={dependencies.includes(task.id)}
                    onChange={() => toggleDependency(task.id)}
                    className="h-3.5 w-3.5 accent-indigo-500"
                  />
                  <span className="flex-1 truncate text-zinc-200">{task.title}</span>
                  <span className="text-[10px] text-zinc-500 capitalize">
                    {task.status.replace("_", " ")}
                  </span>
                </label>
              ))}
            </div>
          </div>

          {(errorMessage || optionsError) && (
            <p role="alert" className="rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300">
              {errorMessage ?? optionsError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800/60">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              className="text-xs cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!canSubmit}
              className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs cursor-pointer"
            >
              {isMutating ? "Creating..." : "Create Task"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
