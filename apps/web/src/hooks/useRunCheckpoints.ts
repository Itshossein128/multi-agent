"use client";

import { useEffect, useState } from "react";
import type { RunCheckpointsResponse, RunStatus } from "@multi-agent/types";
import { runService } from "@/services/runService";

export function useRunCheckpoints(runId: string | null, status?: RunStatus) {
  const [result, setResult] = useState<RunCheckpointsResponse | null>(null);

  useEffect(() => {
    setResult(null);
    if (!runId) return;
    let active = true;
    void runService.getRunCheckpoints?.(runId)
      .then(value => {
        if (active && value.runId === runId) setResult(value);
      })
      .catch(() => {
        if (active) setResult(null);
      });
    return () => { active = false; };
  }, [runId, status]);

  return result?.runId === runId ? result : null;
}
