"use client";

import { useContext, useEffect, useState } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type { WorkspaceInstructionDiscoveryResult } from "@multi-agent/types";
import { scopedApiPath } from "@/lib/orgRoute";
import { workflowService } from "@/services/workflowService";

const INSTRUCTIONS_STALE_TIME_MS = 60_000;

export function workspaceInstructionsQueryKey(workspaceId: string) {
  return ["workspace-instructions", workspaceId] as const;
}

export function agentWorkspaceInstructionsQueryKey(agentId: string) {
  return ["agent-workspace-instructions", agentId] as const;
}

async function fetchWorkspaceInstructionsById(
  workspaceId: string,
): Promise<WorkspaceInstructionDiscoveryResult> {
  const res = await fetch(
    scopedApiPath(`/api/workspaces/${encodeURIComponent(workspaceId)}/instructions`),
  );
  if (!res.ok) {
    throw new Error(`Workspace instruction discovery failed (${res.status}).`);
  }
  return (await res.json()) as WorkspaceInstructionDiscoveryResult;
}

export function fetchWorkspaceInstructionsCached(
  queryClient: QueryClient,
  workspaceId: string,
): Promise<WorkspaceInstructionDiscoveryResult> {
  return queryClient.fetchQuery({
    queryKey: workspaceInstructionsQueryKey(workspaceId),
    queryFn: () => fetchWorkspaceInstructionsById(workspaceId),
    staleTime: INSTRUCTIONS_STALE_TIME_MS,
    retry: false,
  });
}

export function fetchAgentWorkspaceInstructionsCached(
  queryClient: QueryClient,
  agentId: string,
): Promise<WorkspaceInstructionDiscoveryResult> {
  return queryClient.fetchQuery({
    queryKey: agentWorkspaceInstructionsQueryKey(agentId),
    queryFn: () => workflowService.getAgentWorkspaceInstructions(agentId),
    staleTime: INSTRUCTIONS_STALE_TIME_MS,
    retry: false,
  });
}

export interface LazyLayer3DiscoveryState {
  data: WorkspaceInstructionDiscoveryResult | null;
  status: "idle" | "loading" | "success" | "error";
}

/**
 * Lazily fetches Layer 3 workspace instructions via the shared React Query cache.
 * Safely degrades to `idle` when rendered outside a `<QueryClientProvider>`.
 */
export function useLazyWorkspaceInstructions(params: {
  enabled: boolean;
  workspaceId?: string | null;
  agentId?: string | null;
  hasAgentRoot?: boolean;
}): LazyLayer3DiscoveryState {
  const queryClient = useContext(QueryClientContext) as QueryClient | undefined;
  const { enabled, workspaceId, agentId, hasAgentRoot } = params;
  const trimmedWorkspaceId = workspaceId?.trim() || undefined;
  const targetKind: "workspace" | "agent" | "none" = !enabled
    ? "none"
    : trimmedWorkspaceId
      ? "workspace"
      : agentId && hasAgentRoot
        ? "agent"
        : "none";

  const [state, setState] = useState<LazyLayer3DiscoveryState>({
    data: null,
    status: "idle",
  });

  useEffect(() => {
    if (!queryClient || targetKind === "none") {
      setState({ data: null, status: "idle" });
      return;
    }

    const queryKey =
      targetKind === "workspace"
        ? workspaceInstructionsQueryKey(trimmedWorkspaceId!)
        : agentWorkspaceInstructionsQueryKey(agentId!);

    const cached = queryClient.getQueryData<WorkspaceInstructionDiscoveryResult>(queryKey);
    if (cached) {
      setState({ data: cached, status: "success" });
    } else {
      setState({ data: null, status: "loading" });
    }

    let cancelled = false;
    const promise =
      targetKind === "workspace"
        ? fetchWorkspaceInstructionsCached(queryClient, trimmedWorkspaceId!)
        : fetchAgentWorkspaceInstructionsCached(queryClient, agentId!);

    promise
      .then((result) => {
        if (!cancelled) {
          setState({ data: result, status: "success" });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) =>
            prev.data ? prev : { data: null, status: "error" },
          );
        }
      });

    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (cancelled) return;
      const latest = queryClient.getQueryData<WorkspaceInstructionDiscoveryResult>(queryKey);
      if (latest) {
        setState({ data: latest, status: "success" });
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [queryClient, targetKind, trimmedWorkspaceId, agentId]);

  return state;
}

/**
 * Reads shared React Query cache entries for CLI agent/workspace instruction discovery
 * and subscribes to updates. Optionally warms the cache for CLI agents that have a
 * statically bound workspace ID or `executionPolicy.workspaceRoot`.
 */
export function useCachedCliInstructionMatches(
  targets: ReadonlyArray<{
    nodeId: string;
    agentId: string;
    provider: string;
    workspaceId?: string | null;
    hasAgentRoot: boolean;
  }>,
  options: { prefetch?: boolean } = {},
): ReadonlyMap<string, boolean> {
  const queryClient = useContext(QueryClientContext) as QueryClient | undefined;
  const prefetch = options.prefetch !== false;
  const targetsKey = targets
    .map((t) => `${t.nodeId}:${t.agentId}:${t.provider}:${t.workspaceId ?? ""}:${t.hasAgentRoot ? 1 : 0}`)
    .join("|");
  const [matches, setMatches] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  useEffect(() => {
    if (!queryClient || targets.length === 0) {
      setMatches((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }

    const computeMatches = () => {
      const next = new Map<string, boolean>();
      for (const target of targets) {
        const wsId = target.workspaceId?.trim();
        const result = wsId
          ? queryClient.getQueryData<WorkspaceInstructionDiscoveryResult>(
              workspaceInstructionsQueryKey(wsId),
            )
          : queryClient.getQueryData<WorkspaceInstructionDiscoveryResult>(
              agentWorkspaceInstructionsQueryKey(target.agentId),
            );
        if (result) {
          const matched = result.files.some((file) =>
            file.discoveredForProviders.includes(target.provider),
          );
          next.set(target.nodeId, matched);
        }
      }
      setMatches((prev) => {
        if (prev.size !== next.size) return next;
        for (const [key, value] of next) {
          if (prev.get(key) !== value) return next;
        }
        return prev;
      });
    };

    computeMatches();

    if (prefetch) {
      const seenWs = new Set<string>();
      const seenAgents = new Set<string>();
      for (const target of targets) {
        const wsId = target.workspaceId?.trim();
        if (wsId) {
          if (seenWs.has(wsId)) continue;
          seenWs.add(wsId);
          void fetchWorkspaceInstructionsCached(queryClient, wsId).catch(() => {});
        } else if (target.hasAgentRoot) {
          if (seenAgents.has(target.agentId)) continue;
          seenAgents.add(target.agentId);
          void fetchAgentWorkspaceInstructionsCached(queryClient, target.agentId).catch(() => {});
        }
      }
    }

    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      computeMatches();
    });

    return () => {
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, targetsKey, prefetch]);

  return matches;
}

export interface OrgWorkspaceOption {
  id: string;
  name: string;
}

/**
 * Fetches active organization workspaces for selectors (e.g. NodeForms pinned workspace).
 * Safely degrades to an empty list when rendered outside a `<QueryClientProvider>` or offline.
 */
export function useOrgWorkspaces(orgId?: string): OrgWorkspaceOption[] {
  const queryClient = useContext(QueryClientContext) as QueryClient | undefined;
  const [workspaces, setWorkspaces] = useState<OrgWorkspaceOption[]>([]);

  useEffect(() => {
    if (!queryClient) {
      setWorkspaces([]);
      return;
    }
    const queryKey = ["org", orgId ?? "none", "workspaces-list"] as const;
    const cached = queryClient.getQueryData<OrgWorkspaceOption[]>(queryKey);
    if (cached) setWorkspaces(cached);

    let cancelled = false;
    queryClient
      .fetchQuery({
        queryKey,
        queryFn: async () => {
          const res = await fetch(scopedApiPath("/api/workspaces"));
          if (!res.ok) return [] as OrgWorkspaceOption[];
          const body = (await res.json()) as { workspaces?: Array<{ id?: string; name?: string }> };
          return Array.isArray(body.workspaces)
            ? body.workspaces
                .filter((w): w is { id: string; name?: string } => typeof w?.id === "string" && w.id.trim().length > 0)
                .map((w) => ({ id: w.id, name: (w.name ?? w.id).trim() || w.id }))
            : [];
        },
        staleTime: INSTRUCTIONS_STALE_TIME_MS,
        retry: false,
      })
      .then((rows) => {
        if (!cancelled) setWorkspaces(rows);
      })
      .catch(() => {
        if (!cancelled) setWorkspaces((prev) => prev);
      });

    return () => {
      cancelled = true;
    };
  }, [queryClient, orgId]);

  return workspaces;
}
