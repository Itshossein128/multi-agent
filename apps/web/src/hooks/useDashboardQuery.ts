"use client";

import { scopedApiPath } from "@/lib/orgRoute";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { StudioDashboardData, TimeFilter } from "@/lib/dashboard/types";
import { useStudioStore } from "@/store/useStudioStore";
import { useEffect } from "react";

async function fetchDashboardData(timeFilter: TimeFilter): Promise<StudioDashboardData> {
  const res = await fetch(scopedApiPath(`/api/dashboard?filter=${timeFilter}`), {
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch dashboard data: ${res.statusText}`);
  }
  return res.json();
}

export interface UseDashboardQueryOptions {
  enabled?: boolean;
}

export function useDashboardQuery(options: UseDashboardQueryOptions = {}) {
  const enabled = options.enabled ?? true;
  const queryClient = useQueryClient();
  const orgId = useOptionalOrg()?.org.id ?? "none";
  const { timeFilter, syncWithBackend, setIsLive } = useStudioStore();

  const query = useQuery({
    queryKey: ["org", orgId, "dashboard", timeFilter],
    queryFn: () => fetchDashboardData(timeFilter),
    refetchInterval: enabled ? 3000 : false,
    enabled,
  });

  // Keep Zustand store in sync with live backend react-query state
  useEffect(() => {
    if (!enabled) return;
    if (query.isError) {
      setIsLive(false);
      return;
    }
    if (query.data) {
      syncWithBackend(query.data);
    }
  }, [enabled, query.data, query.dataUpdatedAt, query.isError, syncWithBackend, setIsLive]);

  const retryMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(scopedApiPath("/api/dashboard"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry", taskId }),
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "tasks"] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (taskId: string) => {
      const res = await fetch(scopedApiPath("/api/dashboard"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", taskId }),
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "tasks"] });
    },
  });

  const enqueueMutation = useMutation({
    mutationFn: async (data: { title: string; role: string; priority?: string }) => {
      const res = await fetch(scopedApiPath("/api/dashboard"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enqueue", ...data }),
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["org", orgId, "tasks"] });
    },
  });

  return {
    ...query,
    retryTask: retryMutation.mutate,
    cancelTask: cancelMutation.mutate,
    enqueueTask: enqueueMutation.mutate,
    isMutating: retryMutation.isPending || cancelMutation.isPending || enqueueMutation.isPending,
  };
}
