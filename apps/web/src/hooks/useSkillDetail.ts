"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SkillRecord } from "@multi-agent/types";
import { validateSkill } from "@multi-agent/types";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { workflowService } from "@/services/workflowService";

const options = { refetchInterval: false as const, refetchOnWindowFocus: false, retry: false };

export function useSkillDetail(skillId: string) {
  const cache = useQueryClient();
  const orgId = useOptionalOrg()?.org.id ?? "none";
  const detailKey = ["org", orgId, "skill", skillId] as const;
  const listKey = ["org", orgId, "skill-registry"] as const;

  const detail = useQuery({
    ...options,
    queryKey: detailKey,
    queryFn: () => workflowService.getSkill(skillId),
  });

  const save = useMutation({
    mutationFn: async (draft: SkillRecord) => {
      const errors = validateSkill(draft);
      if (errors.length > 0) throw new Error(errors.join(" "));
      return workflowService.updateSkill(draft.id, {
        slug: draft.slug,
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
        tags: draft.tags,
        recommendedToolIds: draft.recommendedToolIds,
        enabled: draft.enabled,
        metadata: draft.metadata,
      });
    },
    onSuccess: (saved) => {
      cache.setQueryData(detailKey, (prev: { skill: SkillRecord; usage: unknown } | null | undefined) =>
        prev ? { ...prev, skill: saved } : { skill: saved, usage: { agents: [], workflows: [] } },
      );
      void cache.invalidateQueries({ queryKey: listKey });
    },
  });

  const remove = useMutation({
    mutationFn: async (opts?: { removeReferences?: boolean }) => {
      await workflowService.deleteSkill(skillId, opts);
      cache.removeQueries({ queryKey: detailKey });
      void cache.invalidateQueries({ queryKey: listKey });
    },
  });

  return { detail, save, remove };
}
