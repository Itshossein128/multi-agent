import { assertNoCredentials, credentialIssues } from "./agentConfiguration";

export const SKILL_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SKILL_SLUG_LENGTH = 64;
export const MAX_SKILL_NAME_LENGTH = 120;
export const MAX_SKILL_DESCRIPTION_LENGTH = 300;
export const MAX_SKILL_INSTRUCTIONS_BYTES = 64 * 1024; // 64 KB UTF-8
export const MAX_SKILL_TAGS = 20;
export const MAX_SKILL_TAG_LENGTH = 40;
export const MAX_SKILL_RECOMMENDED_TOOLS = 20;
export const MAX_SKILL_CATALOG_BYTES = 8 * 1024; // 8 KB compact catalog cap

export type WorkspaceInstructionKind = "agents_md" | "claude_md" | "rules" | "skill";

export type InstructionProvenanceStatus =
  | "injected_by_studio"
  | "available_on_demand"
  | "auto_discovered_by_cli"
  | "not_loaded_by_backend"
  | "disabled";

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  instructions: string;
  tags: string[];
  recommendedToolIds?: string[];
  enabled: boolean;
  version: number;
  metadata: Record<string, string | number | boolean>;
  createdAt: string;
  updatedAt: string;
  ownerId?: string;
  tenantId?: string;
  isSystem?: boolean;
}

export interface LegacySkillRecord {
  id?: string;
  slug?: string;
  name?: string;
  description?: string;
  instructions?: string;
  tags?: string[];
  recommendedToolIds?: string[];
  enabled?: boolean;
  version?: number;
  metadata?: Record<string, string | number | boolean>;
  createdAt?: string;
  updatedAt?: string;
  ownerId?: string;
  tenantId?: string;
  isSystem?: boolean;
}

export interface WorkspaceInstructionFile {
  kind: WorkspaceInstructionKind;
  relativePath: string;
  repositoryId?: string;
  repositoryName?: string;
  branch?: string;
  title?: string;
  description?: string;
  byteSize: number;
  sha256: string;
  truncated: boolean;
  previewExcerpt: string;
  discoveredForProviders: string[];
  warnings?: string[];
}

export interface WorkspaceRepositoryInstructionsGroup {
  repositoryId?: string;
  repositoryName: string;
  branch?: string;
  availability: "ready" | "unavailable" | "error";
  files: WorkspaceInstructionFile[];
  warnings: string[];
}

export interface WorkspaceInstructionDiscoveryResult {
  source: "workspace" | "agent_root" | "unbound";
  workspaceId?: string | null;
  repositories: WorkspaceRepositoryInstructionsGroup[];
  files: WorkspaceInstructionFile[];
  truncatedByCaps: boolean;
  warnings: string[];
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(text, "utf8");
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function generateSkillId(): string {
  const rand =
    typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `skill_${rand}`;
}

export function normalizeSkillTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const normalized = raw.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function normalizeSkillIdList(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function createSkillRecord(input?: {
  id?: string;
  slug?: string;
  name?: string;
  description?: string;
  instructions?: string;
  tags?: string[];
  recommendedToolIds?: string[];
  enabled?: boolean;
  version?: number;
  metadata?: Record<string, string | number | boolean>;
  ownerId?: string;
  tenantId?: string;
  isSystem?: boolean;
}): SkillRecord {
  const stamp = new Date().toISOString();
  const slug = typeof input?.slug === "string" ? input.slug.trim().toLowerCase() : "";
  const recommendedToolIds = input?.recommendedToolIds
    ? normalizeSkillIdList(input.recommendedToolIds)
    : undefined;
  return {
    id: typeof input?.id === "string" && input.id.trim() ? input.id.trim() : generateSkillId(),
    slug,
    name: typeof input?.name === "string" ? input.name.trim() : "",
    description: typeof input?.description === "string" ? input.description.trim() : "",
    instructions: typeof input?.instructions === "string" ? input.instructions : "",
    tags: normalizeSkillTags(input?.tags),
    ...(recommendedToolIds && recommendedToolIds.length > 0 ? { recommendedToolIds } : {}),
    enabled: input?.enabled !== false,
    version:
      typeof input?.version === "number" && Number.isInteger(input.version) && input.version >= 1
        ? input.version
        : 1,
    metadata:
      input?.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
        ? { ...input.metadata }
        : {},
    createdAt: stamp,
    updatedAt: stamp,
    ...(typeof input?.ownerId === "string" ? { ownerId: input.ownerId } : {}),
    ...(typeof input?.tenantId === "string" ? { tenantId: input.tenantId } : {}),
    ...(typeof input?.isSystem === "boolean" ? { isSystem: input.isSystem } : {}),
  };
}

export function migrateSkillRecord(raw: unknown): SkillRecord {
  const record = (raw ?? {}) as LegacySkillRecord;
  const stamp = new Date().toISOString();
  const recommendedToolIds = Array.isArray(record.recommendedToolIds)
    ? normalizeSkillIdList(record.recommendedToolIds)
    : undefined;
  const versionRaw = Number(record.version);
  const version =
    Number.isFinite(versionRaw) && Number.isInteger(versionRaw) && versionRaw >= 1
      ? versionRaw
      : 1;
  return {
    id: typeof record.id === "string" && record.id.trim() ? record.id.trim() : generateSkillId(),
    slug: typeof record.slug === "string" ? record.slug.trim().toLowerCase() : "",
    name: typeof record.name === "string" ? record.name.trim() : "",
    description: typeof record.description === "string" ? record.description.trim() : "",
    instructions: typeof record.instructions === "string" ? record.instructions : "",
    tags: normalizeSkillTags(record.tags),
    ...(recommendedToolIds && recommendedToolIds.length > 0 ? { recommendedToolIds } : {}),
    enabled: record.enabled !== false,
    version,
    metadata:
      record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
        ? { ...record.metadata }
        : {},
    createdAt: typeof record.createdAt === "string" ? record.createdAt : stamp,
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : stamp,
    ...(typeof record.ownerId === "string" ? { ownerId: record.ownerId } : {}),
    ...(typeof record.tenantId === "string" ? { tenantId: record.tenantId } : {}),
    ...(typeof record.isSystem === "boolean" ? { isSystem: record.isSystem } : {}),
  };
}

export function validateSkill(skill: SkillRecord): string[] {
  const errors: string[] = [];

  if (!skill || typeof skill !== "object") {
    return ["Skill record must be an object."];
  }

  errors.push(...credentialIssues(skill));

  if (typeof skill.id !== "string" || !skill.id.trim()) {
    errors.push("Skill ID must be a non-empty string.");
  }

  if (typeof skill.slug !== "string") {
    errors.push("Skill slug is required.");
  } else {
    const slug = skill.slug.trim();
    if (!slug || slug.length > MAX_SKILL_SLUG_LENGTH || !SKILL_SLUG_PATTERN.test(slug)) {
      errors.push(
        `Skill slug must be 1-${MAX_SKILL_SLUG_LENGTH} lowercase characters matching ^[a-z0-9]+(?:-[a-z0-9]+)*$.`,
      );
    }
  }

  if (typeof skill.name !== "string") {
    errors.push("Skill name is required.");
  } else {
    const name = skill.name.trim();
    if (!name || name.length > MAX_SKILL_NAME_LENGTH) {
      errors.push(`Skill name must be 1-${MAX_SKILL_NAME_LENGTH} characters.`);
    }
  }

  if (typeof skill.description !== "string") {
    errors.push("Skill description is required.");
  } else {
    const desc = skill.description.trim();
    if (!desc || desc.length > MAX_SKILL_DESCRIPTION_LENGTH) {
      errors.push(`Skill description must be 1-${MAX_SKILL_DESCRIPTION_LENGTH} characters.`);
    }
  }

  if (typeof skill.instructions !== "string" || !skill.instructions.trim()) {
    errors.push("Skill instructions must be non-empty.");
  } else if (utf8ByteLength(skill.instructions) > MAX_SKILL_INSTRUCTIONS_BYTES) {
    errors.push(
      `Skill instructions exceed the maximum size of ${MAX_SKILL_INSTRUCTIONS_BYTES} bytes (64 KB).`,
    );
  }

  if (!Array.isArray(skill.tags)) {
    errors.push("Skill tags must be an array of strings.");
  } else {
    if (skill.tags.length > MAX_SKILL_TAGS) {
      errors.push(`Skill tags cannot exceed ${MAX_SKILL_TAGS} entries.`);
    }
    const seen = new Set<string>();
    for (const tag of skill.tags) {
      if (typeof tag !== "string") {
        errors.push("Each skill tag must be a string.");
        break;
      }
      const trimmed = tag.trim().toLowerCase();
      if (!trimmed || trimmed.length > MAX_SKILL_TAG_LENGTH) {
        errors.push(`Each skill tag must be 1-${MAX_SKILL_TAG_LENGTH} characters.`);
        break;
      }
      if (seen.has(trimmed)) {
        errors.push("Skill tags must be unique.");
        break;
      }
      seen.add(trimmed);
    }
  }

  if (skill.recommendedToolIds !== undefined) {
    if (!Array.isArray(skill.recommendedToolIds)) {
      errors.push("recommendedToolIds must be an array of non-empty strings.");
    } else if (skill.recommendedToolIds.length > MAX_SKILL_RECOMMENDED_TOOLS) {
      errors.push(`recommendedToolIds cannot exceed ${MAX_SKILL_RECOMMENDED_TOOLS} entries.`);
    } else if (skill.recommendedToolIds.some((id) => typeof id !== "string" || !id.trim())) {
      errors.push("Each recommendedToolId must be a non-empty string.");
    }
  }

  if (typeof skill.enabled !== "boolean") {
    errors.push("Skill enabled must be a boolean.");
  }

  if (!Number.isInteger(skill.version) || skill.version < 1) {
    errors.push("Skill version must be an integer >= 1.");
  }

  if (
    !skill.metadata ||
    typeof skill.metadata !== "object" ||
    Array.isArray(skill.metadata) ||
    Object.entries(skill.metadata).some(
      ([key, value]) => !key.trim() || !["string", "number", "boolean"].includes(typeof value),
    )
  ) {
    errors.push("Skill metadata values must be strings, numbers, or booleans.");
  }

  // Re-check credentials defensively if called directly by services expecting throw-free list.
  // Callers needing throwing behavior can invoke assertNoCredentials directly.
  void assertNoCredentials;

  return errors;
}

export interface SkillCatalogSummaryResult {
  text: string;
  byteSize: number;
  truncated: boolean;
  includedCount: number;
  totalCount: number;
}

/**
 * Formats a compact, on-demand skill catalog summary without full markdown bodies,
 * capped at `maxBytes` (default 8 KB).
 */
export function formatSkillCatalogSummary(
  skills: readonly Pick<SkillRecord, "slug" | "name" | "description" | "enabled">[],
  maxBytes: number = MAX_SKILL_CATALOG_BYTES,
): SkillCatalogSummaryResult {
  const enabledSkills = skills.filter((s) => s.enabled !== false);
  if (enabledSkills.length === 0) {
    return { text: "", byteSize: 0, truncated: false, includedCount: 0, totalCount: 0 };
  }

  const header = [
    "## Available Skills (On-Demand via read_skill)",
    "You have access to the following reusable playbooks. Only short summaries are loaded here.",
    'Call the `read_skill` tool with `{ "slug": "<slug>" }` when a task matches a skill to load its full instructions.',
    "",
  ].join("\n");

  const lines: string[] = [];
  let currentText = header;
  let truncated = false;
  let includedCount = 0;

  for (let i = 0; i < enabledSkills.length; i++) {
    const skill = enabledSkills[i];
    const cleanDesc = skill.description.replace(/\s+/g, " ").trim();
    const cleanName = skill.name.replace(/\s+/g, " ").trim();
    const line = `- \`${skill.slug}\` — ${cleanName}: ${cleanDesc}`;
    const remainingAfter = enabledSkills.length - (i + 1);
    const reserveNote =
      remainingAfter > 0 ? `\n- ... (+${remainingAfter} more skill(s) omitted due to catalog cap)` : "";
    const candidate = `${currentText}${lines.length > 0 ? "\n" : ""}${line}`;
    if (utf8ByteLength(candidate + reserveNote) > maxBytes) {
      truncated = true;
      break;
    }
    lines.push(line);
    currentText = candidate;
    includedCount += 1;
  }

  if (truncated) {
    const omitted = enabledSkills.length - includedCount;
    const note = `\n- ... (+${omitted} more skill(s) omitted due to catalog cap)`;
    if (utf8ByteLength(currentText + note) <= maxBytes) {
      currentText += note;
    }
  }

  const finalText = currentText.trimEnd();
  return {
    text: finalText,
    byteSize: utf8ByteLength(finalText),
    truncated,
    includedCount,
    totalCount: enabledSkills.length,
  };
}
