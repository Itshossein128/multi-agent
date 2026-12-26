import {
  assertNoCredentials,
  createSkillRecord,
  migrateSkillRecord,
  nowIso,
  referencesSkill,
  removeSkillReferences,
  validateSkill,
  type SkillRecord,
} from "@multi-agent/types";
import type { StudioPrincipal, StudioStore } from "../../../../../src/studio/contracts";
import type { RequestPrincipal } from "../../auth/principal";
import { ApiError } from "../shared/http";
import { requireResource } from "./resource";

export interface SkillUsageSummary {
  agents: Array<{ id: string; name: string }>;
  workflows: Array<{ id: string; name: string; nodeIds: string[] }>;
}

export interface SkillDetailResponse {
  skill: SkillRecord;
  usage: SkillUsageSummary;
}

export type CreateSkillInput = {
  slug?: string;
  name?: string;
  description?: string;
  instructions?: string;
  tags?: string[];
  recommendedToolIds?: string[];
  enabled?: boolean;
  metadata?: Record<string, string | number | boolean>;
};

export type UpdateSkillInput = Partial<CreateSkillInput>;

function isDuplicateSlugError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const pgCode = (error as { code?: unknown }).code;
  if (pgCode === "23505") return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /slug.*already exists|studio_skills_tenant_slug_uidx|studio_skills_system_slug_uidx/i.test(msg);
}

function assertRawSkillFieldTypes(raw: Record<string, unknown>, isCreate: boolean): void {
  const stringFields = ["slug", "name", "description", "instructions"] as const;
  for (const field of stringFields) {
    if (raw[field] !== undefined && typeof raw[field] !== "string") {
      throw new ApiError(400, `Skill field "${field}" must be a string.`);
    }
    if (isCreate && raw[field] === undefined) {
      throw new ApiError(400, `Skill field "${field}" is required.`);
    }
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    throw new ApiError(400, 'Skill field "enabled" must be a boolean.');
  }
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some((item) => typeof item !== "string")) {
      throw new ApiError(400, 'Skill field "tags" must be an array of strings.');
    }
  }
  if (raw.recommendedToolIds !== undefined) {
    if (!Array.isArray(raw.recommendedToolIds) || raw.recommendedToolIds.some((item) => typeof item !== "string")) {
      throw new ApiError(400, 'Skill field "recommendedToolIds" must be an array of strings.');
    }
  }
  if (raw.metadata !== undefined) {
    if (!raw.metadata || typeof raw.metadata !== "object" || Array.isArray(raw.metadata)) {
      throw new ApiError(400, 'Skill field "metadata" must be an object.');
    }
    for (const [k, v] of Object.entries(raw.metadata as Record<string, unknown>)) {
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") {
        throw new ApiError(400, `Skill metadata value for "${k}" must be a string, number, or boolean.`);
      }
    }
  }
}

export class StudioSkillService {
  constructor(private readonly store: StudioStore) {}

  private orgScopePrincipal(principal: RequestPrincipal): StudioPrincipal {
    return {
      userId: principal.userId,
      tenantId: principal.tenantId,
      principalKind: "service",
      allowOwnershipBypass: true,
    };
  }

  async list(principal: RequestPrincipal): Promise<{ skills: SkillRecord[] }> {
    const skills = await this.store.listSkills(principal);
    return { skills };
  }

  async get(id: string, principal: RequestPrincipal): Promise<SkillDetailResponse> {
    const skill = requireResource(await this.store.getSkill(id, principal), "Skill");
    const usage = await this.computeUsage(skill.id, principal);
    return { skill, usage };
  }

  async create(body: CreateSkillInput | undefined, principal: RequestPrincipal): Promise<{ skill: SkillRecord }> {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError(400, "Skill request body must be a JSON object.");
    }
    assertNoCredentials(body);
    assertRawSkillFieldTypes(body as Record<string, unknown>, true);

    const record = createSkillRecord({
      slug: body.slug,
      name: body.name,
      description: body.description,
      instructions: body.instructions,
      tags: body.tags,
      recommendedToolIds: body.recommendedToolIds,
      enabled: body.enabled,
      metadata: body.metadata,
      ownerId: principal.userId,
      tenantId: principal.tenantId,
      isSystem: false,
      version: 1,
    });

    const validationErrors = validateSkill(record);
    if (validationErrors.length > 0) {
      throw new ApiError(400, validationErrors[0]!, validationErrors);
    }

    const existingSlug = await this.store.getSkillBySlug(record.slug, principal);
    if (existingSlug && !existingSlug.isSystem && existingSlug.tenantId === principal.tenantId) {
      throw new ApiError(409, `A skill with slug "${record.slug}" already exists in this organization.`);
    }

    try {
      const saved = await this.store.saveSkill(record, principal);
      return { skill: saved };
    } catch (error) {
      if (isDuplicateSlugError(error)) {
        throw new ApiError(409, `A skill with slug "${record.slug}" already exists in this organization.`);
      }
      throw error;
    }
  }

  async update(
    id: string,
    patch: UpdateSkillInput | undefined,
    principal: RequestPrincipal,
  ): Promise<{ skill: SkillRecord }> {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new ApiError(400, "Skill update body must be a JSON object.");
    }
    assertNoCredentials(patch);
    assertRawSkillFieldTypes(patch as Record<string, unknown>, false);

    const original = requireResource(await this.store.getSkill(id, principal), "Skill");
    if (original.isSystem) {
      throw new ApiError(403, "Cannot modify system skill");
    }

    // Explicitly pick only mutable fields (ignore client-supplied ownerId/tenantId/isSystem/version/id/createdAt).
    const merged = migrateSkillRecord({
      ...original,
      ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.instructions !== undefined ? { instructions: patch.instructions } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.recommendedToolIds !== undefined ? { recommendedToolIds: patch.recommendedToolIds } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.metadata !== undefined ? { metadata: patch.metadata } : {}),
      id: original.id,
      ownerId: original.ownerId,
      tenantId: original.tenantId,
      isSystem: false,
      createdAt: original.createdAt,
    });

    const contentChanged =
      merged.slug !== original.slug ||
      merged.name !== original.name ||
      merged.description !== original.description ||
      merged.instructions !== original.instructions;

    const updated: SkillRecord = {
      ...merged,
      version: contentChanged ? original.version + 1 : original.version,
      updatedAt: nowIso(),
    };

    const validationErrors = validateSkill(updated);
    if (validationErrors.length > 0) {
      throw new ApiError(400, validationErrors[0]!, validationErrors);
    }

    if (updated.slug !== original.slug) {
      const existingSlug = await this.store.getSkillBySlug(updated.slug, principal);
      if (
        existingSlug &&
        existingSlug.id !== original.id &&
        !existingSlug.isSystem &&
        existingSlug.tenantId === principal.tenantId
      ) {
        throw new ApiError(409, `A skill with slug "${updated.slug}" already exists in this organization.`);
      }
    }

    try {
      const saved = await this.store.saveSkill(updated, principal);
      return { skill: saved };
    } catch (error) {
      if (isDuplicateSlugError(error)) {
        throw new ApiError(409, `A skill with slug "${updated.slug}" already exists in this organization.`);
      }
      throw error;
    }
  }

  async delete(
    id: string,
    removeReferences: boolean,
    principal: RequestPrincipal,
  ): Promise<{ deleted: true; id: string }> {
    const original = requireResource(await this.store.getSkill(id, principal), "Skill");
    if (original.isSystem) {
      throw new ApiError(403, "Cannot delete system skill");
    }

    const orgScope = this.orgScopePrincipal(principal);
    const [agents, workflows] = await Promise.all([
      this.store.listAgents(orgScope),
      this.store.listWorkflows(orgScope),
    ]);
    const referencingAgents = agents.filter(
      (agent) => !agent.isSystem && agent.tenantId === principal.tenantId && Array.isArray(agent.skills) && agent.skills.includes(id),
    );
    const referencingWorkflows = workflows.filter(
      (workflow) => workflow.tenantId === principal.tenantId && workflow.nodes.some((node) => referencesSkill(node, id)),
    );

    if ((referencingAgents.length > 0 || referencingWorkflows.length > 0) && !removeReferences) {
      throw new ApiError(
        409,
        `Skill "${original.name}" is referenced by ${referencingAgents.length} agent(s) and ${referencingWorkflows.length} workflow(s). Confirm removal with removeReferences=true to detach references and delete it.`,
      );
    }

    if (!removeReferences) {
      await this.store.deleteSkill(id, principal);
      return { deleted: true, id };
    }

    try {
      await this.store.transaction(async (transaction) => {
        for (const agent of referencingAgents) {
          const writePrincipal: StudioPrincipal = {
            userId: agent.ownerId ?? principal.userId,
            tenantId: principal.tenantId,
          };
          await transaction.saveAgent(
            {
              ...agent,
              skills: (agent.skills ?? []).filter((skillId) => skillId !== id),
              updatedAt: nowIso(),
            },
            writePrincipal,
          );
        }
        for (const workflow of referencingWorkflows) {
          const writePrincipal: StudioPrincipal = {
            userId: workflow.ownerId ?? principal.userId,
            tenantId: principal.tenantId,
          };
          await transaction.saveWorkflow(
            {
              ...removeSkillReferences(workflow, id),
              updatedAt: nowIso(),
            },
            writePrincipal,
          );
        }
        await transaction.deleteSkill(id, principal);
      });
      return { deleted: true, id };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(500, error instanceof Error ? error.message : String(error));
    }
  }

  private async computeUsage(skillId: string, principal: RequestPrincipal): Promise<SkillUsageSummary> {
    const orgScope = this.orgScopePrincipal(principal);
    const [agents, workflows] = await Promise.all([
      this.store.listAgents(orgScope),
      this.store.listWorkflows(orgScope),
    ]);
    const referencingAgents = agents
      .filter((agent) => agent.tenantId === principal.tenantId && Array.isArray(agent.skills) && agent.skills.includes(skillId))
      .map((agent) => ({ id: agent.id, name: agent.name }));
    const referencingWorkflows: SkillUsageSummary["workflows"] = [];
    for (const workflow of workflows) {
      if (workflow.tenantId !== principal.tenantId) continue;
      const nodeIds = workflow.nodes.filter((node) => referencesSkill(node, skillId)).map((node) => node.id);
      if (nodeIds.length > 0) {
        referencingWorkflows.push({ id: workflow.id, name: workflow.name || workflow.id, nodeIds });
      }
    }
    return { agents: referencingAgents, workflows: referencingWorkflows };
  }
}
