"use client";

import { scopedApiPath } from "@/lib/orgRoute";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { TaskBoardData, TaskPriority, TaskStatus } from "@/lib/taskStatus";

export interface CreateTaskInput {
  title: string;
  description?: string;
  priority?: TaskPriority;
  assignedAgent?: string | null;
  assignedAgents?: string[];
  workflowId?: string | null;
  parentTaskId?: string | null;
  dependencies?: string[];
  status?: TaskStatus;
  /** Omit when using deferred `createProject`. */
  projectId?: string;
  workspaceId?: string | null;
  createProject?: { name?: string; description?: string };
}

export interface UpdateTaskInput {
  taskId: string;
  expectedRevision?: string;
  title?: string;
  description?: string;
  priority?: TaskPriority;
  status?: TaskStatus;
  assignedAgent?: string | null;
  assignedAgents?: string[];
  workflowId?: string | null;
  parentTaskId?: string | null;
  dependencies?: string[];
  output?: string | null;
  projectId?: string;
  workspaceId?: string | null;
}

export interface DependencyBlocker {
  id: string;
  title: string;
  status: TaskStatus;
}

export class TaskRequestError extends Error {
  public blockedBy: DependencyBlocker[];
  constructor(message: string, blockedBy: DependencyBlocker[] = [], readonly code?: string, readonly details?: { currentStatus?: TaskStatus; currentRevision?: string; allowedTransitions?: TaskStatus[] }) {
    super(message);
    this.name = "TaskRequestError";
    this.blockedBy = blockedBy;
  }
}

async function fetchBoard(): Promise<TaskBoardData> {
  const res = await fetch(scopedApiPath("/api/tasks"), { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Failed to load task board: ${res.statusText}`);
  }
  return res.json();
}

async function postTaskAction<T = unknown>(body: Record<string, unknown>, requestId?: string): Promise<T> {
  const res = await fetch(scopedApiPath("/api/tasks"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(requestId ? { "Idempotency-Key": requestId } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new TaskRequestError(json.error ?? `Request failed: ${res.statusText}`, json.blockedBy, json.code, json.details);
  }
  return json as T;
}

export function useTasksQuery() {
  const queryClient = useQueryClient();
  const orgId = useOptionalOrg()?.org.id ?? "none";
  const tasksKey = ["org", orgId, "tasks"] as const;

  const query = useQuery({
    queryKey: tasksKey,
    queryFn: fetchBoard,
    refetchInterval: 3000,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: tasksKey });

  const retryTransport = (count: number, error: Error) => count === 0 && error instanceof TypeError;
  const createMutation = useMutation({
    mutationFn: ({ requestId, ...input }: CreateTaskInput & { requestId: string }) => postTaskAction({ action: "create", ...input }, requestId),
    retry: retryTransport,
    onSuccess: invalidate,
  });

  // Optimistic move: update cache immediately, roll back on rejection
  const moveMutation = useMutation({
    mutationFn: ({ requestId, ...vars }: { taskId: string; toStatus: TaskStatus; expectedRevision?: string; requestId: string }) =>
      postTaskAction({ action: "move", ...vars }, requestId),
    retry: retryTransport,
    onMutate: async ({ taskId, toStatus }) => {
      await queryClient.cancelQueries({ queryKey: tasksKey });
      const previous = queryClient.getQueryData<TaskBoardData>(tasksKey);
      queryClient.setQueryData<TaskBoardData>(tasksKey, (old) =>
        old
          ? {
              ...old,
              tasks: old.tasks.map((t) =>
                t.id === taskId
                  ? { ...t, status: toStatus, paused: false, updatedAt: new Date().toISOString() }
                  : t,
              ),
            }
          : old,
      );
      return { previous };
    },
    onError: (error, vars, context) => {
      if (!context?.previous) return;
      const details = error instanceof TaskRequestError ? error.details : undefined;
      queryClient.setQueryData(tasksKey, !details?.currentStatus ? context.previous : {
        ...context.previous,
        tasks: context.previous.tasks.map((task) => task.id === vars.taskId
          ? { ...task, status: details.currentStatus!, revision: details.currentRevision ?? task.revision }
          : task),
      });
    },
    onSettled: invalidate,
  });

  const updateMutation = useMutation({
    mutationFn: ({ taskId, requestId, ...patch }: UpdateTaskInput & { requestId: string }) =>
      postTaskAction({ action: "update", taskId, patch }, requestId),
    retry: retryTransport,
    onSettled: invalidate,
  });

  const startMutation = useMutation({
    mutationFn: (taskId: string) => postTaskAction({ action: "start", taskId }),
    onSuccess: invalidate,
  });

  const retryMutation = useMutation({
    mutationFn: (taskId: string) => postTaskAction({ action: "retry", taskId }),
    onSuccess: invalidate,
  });

  const pauseMutation = useMutation({
    mutationFn: (vars: { taskId: string; paused: boolean }) =>
      postTaskAction({ action: vars.paused ? "pause" : "resume", taskId: vars.taskId }),
    onSuccess: invalidate,
  });

  const cancelMutation = useMutation({
    mutationFn: (taskId: string) => postTaskAction({ action: "cancel", taskId }),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (taskId: string) => postTaskAction({ action: "delete", taskId }),
    onSuccess: invalidate,
  });

  return {
    ...query,
    tasks: query.data?.tasks ?? [],
    agents: query.data?.agents ?? [],
    workflows: query.data?.workflows ?? [],
    createTask: (input: CreateTaskInput) => createMutation.mutateAsync({ ...input, requestId: crypto.randomUUID() }),
    moveTask: (input: { taskId: string; toStatus: TaskStatus; expectedRevision?: string }) =>
      moveMutation.mutateAsync({ ...input, requestId: crypto.randomUUID() }),
    updateTask: (input: UpdateTaskInput) => updateMutation.mutateAsync({ ...input, requestId: crypto.randomUUID() }),
    startTask: startMutation.mutateAsync,
    retryTask: retryMutation.mutateAsync,
    setTaskPaused: pauseMutation.mutateAsync,
    cancelTask: cancelMutation.mutateAsync,
    deleteTask: deleteMutation.mutateAsync,
    isMutating:
      createMutation.isPending ||
      moveMutation.isPending ||
      updateMutation.isPending ||
      startMutation.isPending ||
      retryMutation.isPending ||
      pauseMutation.isPending ||
      cancelMutation.isPending ||
      deleteMutation.isPending,
    mutations: {
      create: createMutation,
      move: moveMutation,
      update: updateMutation,
      start: startMutation,
      retry: retryMutation,
      pause: pauseMutation,
      cancel: cancelMutation,
      delete: deleteMutation,
    },
  };
}
