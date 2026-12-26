# Phase 1 Data Model: First-Class Skills and Workspace Instructions (`AGENTS.md`)

**Feature**: `031-skills-workspace-instructions`  
**Date**: 2026-12-26  
**Spec**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

---

## 1. Shared Domain Entities (`packages/types`)

### 1.1 `SkillRecord` (`packages/types/src/skillConfiguration.ts`)

Organization-scoped, reusable markdown playbook (Layer 2).

| Field | Type | Required | Constraints & Rules |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Stable unique identifier (`skill_<uuid/uid>`), non-empty |
| `slug` | `string` | Yes | Lowercase `^[a-z0-9]+(?:-[a-z0-9]+)*$`, length 1–64; unique per `tenantId` (or globally among system skills) |
| `name` | `string` | Yes | Trimmed non-empty string, 1–120 chars |
| `description` | `string` | Yes | Trimmed non-empty short catalog summary, 1–300 chars (injected in compact catalog) |
| `instructions` | `string` | Yes | Markdown playbook body, non-empty, UTF-8 byte length ≤ 65,536 (64 KB) |
| `tags` | `string[]` | Yes | Up to 20 unique normalized non-empty strings (each ≤ 40 chars); default `[]` |
| `recommendedToolIds` | `string[]` | No | Optional advisory tool IDs (≤ 20 non-empty strings); never auto-grants tools |
| `enabled` | `boolean` | Yes | Default `true`; when `false`, never delivered or readable via `read_skill` |
| `version` | `number` | Yes | Positive integer starting at `1`; auto-incremented on any update touching `slug`, `name`, `description`, or `instructions` |
| `metadata` | `Record<string, string \| number \| boolean>` | Yes | Default `{}`; flat primitive map, key names validated against `credentialIssues` |
| `createdAt` | `string` | Yes | ISO-8601 timestamp |
| `updatedAt` | `string` | Yes | ISO-8601 timestamp |
| `ownerId` | `string` | No | Creating user ID (server-assigned from `RequestPrincipal`) |
| `tenantId` | `string` | No | Owning organization ID (server-assigned; omitted/null only when `isSystem === true`) |
| `isSystem` | `boolean` | No | Default `false`; system skills are read-only and non-deletable by org users |

**Validation (`validateSkill`)**:
- Runs `assertNoCredentials(skill)` across all fields (rejects credential-like keys and secret patterns before persistence).
- Enforces non-empty trimmed `name`, `slug` pattern, `description.length <= 300`, `utf8ByteLength(instructions) <= 65_536`, `tags` bounds, `recommendedToolIds` bounds, integer `version >= 1`, and flat primitive `metadata`.
- Avoids any property key matching `credentialIssues` or `publicAgent` scrub regexes (`secret`, `token`, `password`, `apiKey`, `credential`, `env`).

**Lifecycle & State Transitions**:
- `created (enabled=true, version=1)` → `updated (version=version+1 on content change)` → `disabled (enabled=false)` ↔ `enabled (enabled=true)` → `deleted` (blocked with HTTP 409 when referenced by any agent or workflow step unless `removeReferences=true`, which atomically strips references from referencing agents and workflow nodes and deletes the skill in one transaction).
- System skills (`isSystem === true`) reject `update` and `delete` with HTTP 403.

---

### 1.2 `WorkspaceInstructionFile` & Discovery Result (`packages/types/src/skillConfiguration.ts`)

Read-only server-discovered representation of Layer 3 repository files.

| Entity | Field | Type | Notes |
| --- | --- | --- | --- |
| `WorkspaceInstructionKind` | — | `"agents_md" \| "claude_md" \| "rules" \| "skill"` | Matches exact v1 deterministic file patterns |
| `WorkspaceInstructionFile` | `kind` | `WorkspaceInstructionKind` | `agents_md` (`AGENTS.md`), `claude_md` (`CLAUDE.md`), `rules` (`.agents/rules/*.md`, `.cursor/rules/*.mdc`), `skill` (`*/SKILL.md`) |
| | `relativePath` | `string` | POSIX-normalized path relative to repository root or agent workspace root (never absolute host path) |
| | `repositoryId` | `string` (opt) | `ProjectRepository.id` when scanned inside a Studio Workspace |
| | `repositoryName` | `string` (opt) | Display name of the repository working copy |
| | `branch` | `string` (opt) | Active branch of the repository working copy |
| | `title` | `string` (opt) | Parsed frontmatter `name` (or fallback folder name for `SKILL.md`) |
| | `description` | `string` (opt) | Parsed frontmatter `description` (bounded ≤ 300 chars, redacted) |
| | `byteSize` | `number` | Exact UTF-8 byte length on disk (non-negative integer) |
| | `sha256` | `string` | Lowercase hex SHA-256 digest of raw file bytes (verifiable integrity fingerprint) |
| | `truncated` | `boolean` | `true` if `byteSize` exceeded excerpt/read cap |
| | `previewExcerpt` | `string` | Bounded (≤ 1,024 bytes), secret-redacted UTF-8 excerpt |
| | `discoveredForProviders` | `string[]` | Subset of `["codex", "claude-code", "agy", "cursor", "grok"]` |
| | `warnings` | `string[]` (opt) | Non-fatal discovery notes (e.g., malformed frontmatter fallback) |
| `WorkspaceRepositoryInstructionsGroup` | `repositoryId` | `string` (opt) | Absent when scanning a single agent `executionPolicy.workspaceRoot` |
| | `repositoryName` | `string` | Repo display name or `"Workspace Root"` |
| | `branch` | `string` (opt) | Branch name for workspace repository working copies |
| | `availability` | `"ready" \| "unavailable" \| "error"` | Mirrors working copy status; unavailable repos fail safely with warning |
| | `files` | `WorkspaceInstructionFile[]` | Sorted deterministically by `relativePath` |
| | `warnings` | `string[]` | Repo-scoped warnings (e.g., skipped symlink, cap reached, working copy missing) |
| `WorkspaceInstructionDiscoveryResult` | `source` | `"workspace" \| "agent_root" \| "unbound"` | Which precedence tier supplied discovery |
| | `workspaceId` | `string \| null` (opt) | Studio Workspace ID when `source === "workspace"` |
| | `repositories` | `WorkspaceRepositoryInstructionsGroup[]` | Grouped per repository working copy |
| | `files` | `WorkspaceInstructionFile[]` | Flattened deterministic list sorted by `(repositoryName, relativePath)` |
| | `truncatedByCaps` | `boolean` | `true` if `MAX_DISCOVERED_FILES` or scan depth cap truncated results |
| | `warnings` | `string[]` | Top-level bounded diagnostic warnings (no host paths, no secrets) |

---

### 1.3 `InstructionProvenanceStatus` (`packages/types/src/skillConfiguration.ts`)

```ts
export type InstructionProvenanceStatus =
  | "injected_by_studio"
  | "available_on_demand"
  | "auto_discovered_by_cli"
  | "not_loaded_by_backend"
  | "disabled";
```

---

### 1.4 Extensions to `AgentRecord` & `AgentNodeConfig` (`packages/types/src/index.ts`)

- **`AgentRecord`** (and `LegacyAgentRecord` / `createAgentRecord` / `migrateAgentRecord`):
  - Add `skills?: string[]` — optional array of attached Studio `SkillRecord.id` values.
  - `migrateAgentRecord` normalizes `skills` to unique non-empty strings (default `[]` when omitted) so all legacy agents continue working seamlessly.
  - `validateAgent` checks `skills` (if present) contains non-empty strings without duplicates or credential-like values.
- **`AgentNodeConfig`** (and `createNode("agent", ...)`):
  - Add `activeSkills?: string[]`:
    - `undefined` = **Inherit** (all enabled skills attached to base agent)
    - `[]` = **None** (explicitly disable all Studio skills for this step; preserved across `createNode`, serialization, and skill-deletion cleanup)
    - non-empty `string[]` = **Subset** (must be a subset of `agent.skills`; never expands access)
  - Add `includeWorkspaceInstructions?: boolean`:
    - Default `undefined` / `false` (off by default).
    - Supported on `api` and `local` backends only. Setting `includeWorkspaceInstructions: true` on a `cli` (or `process`/`webhook`) agent emits `INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS` (remapped to `INCOMPATIBLE_STEP_CONFIG_FOR_AGENT` when `asIncompatibility = true`), matching existing `activeTools`/`modelSettingsOverride` incompatibility behavior, and runtime defense-in-depth still guarantees `includeWorkspaceInstructions: false` on CLI so double-injection is impossible.
  - Add optional `workspaceId?: string | null` (optional node-pinned workspace participating as tier 2 of workspace binding precedence after run/task-bound workspace; must be a non-empty string belonging to the active organization when set).
- **Reference cleanup helpers** (`packages/types/src/index.ts`):
  - Add `referencesSkill(node: WorkflowNode, skillId: string): boolean` and `removeSkillReferences(workflow: WorkflowDefinition, skillId: string): WorkflowDefinition` mirroring `referencesTool` / `removeToolNodes` (preserving explicit `activeSkills: []` vs `undefined`).

---

### 1.5 Effective Step Configuration (`packages/types/src/agentStepConfig.ts`)

- **New validation error codes**:
  - `INVALID_AGENT_NODE_ACTIVE_SKILLS`
  - `INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS` (rejects non-boolean values and `true` on unsupported `cli`/`process`/`webhook` backends)
  - `INVALID_AGENT_NODE_WORKSPACE_ID` (rejects non-string or blank `workspaceId`; server-side validation additionally verifies organization ownership via `store.getWorkspace(workspaceId, principal)` and fails closed if missing or cross-tenant)
  - Remapped to `INCOMPATIBLE_STEP_CONFIG_FOR_AGENT` when `asIncompatibility = true` (mirroring `activeTools`).
- **`ResolveEffectiveAgentStepConfigInput`**:
  - Add optional `registrySkills?: SkillRecord[]` (default `[]` for backward compatibility with all existing callers/tests).
- **`EffectiveAgentStepConfig`**:
  - Add:
    - `skillIds: string[]` (effective enabled Studio skill IDs for this step)
    - `skills: SkillRecord[]` (resolved enabled `SkillRecord` objects)
    - `skillDeliveryMode: "available_on_demand" | "not_loaded_by_backend" | "none"`
      - `"available_on_demand"` iff `agent.backend.type === "api" && skillIds.length > 0 && explicitMode !== "single_turn"`
      - `"not_loaded_by_backend"` iff `skillIds.length > 0` AND (`agent.backend.type === "cli"` || `agent.backend.type === "local"` || `explicitMode === "single_turn"`)
      - `"none"` iff `skillIds.length === 0`
    - `readSkillEnabled: boolean` (`skillDeliveryMode === "available_on_demand"`)
    - `includeWorkspaceInstructions: boolean` (`(agent.backend.type === "api" || agent.backend.type === "local") && nodeConfig.includeWorkspaceInstructions === true`; defense-in-depth false on `cli`/`process`/`webhook`)
- **`executionMode` Auto derivation update**:
  - When `agent.backend.type === "api"` and explicit `nodeMode ?? agentMode` is `undefined` (`Auto`):
    - `executionMode = (toolIds.length > 0 || skillIds.length > 0) ? "react" : "single_turn"`
  - Explicit `"single_turn"` ALWAYS stays `"single_turn"` (disabling `read_skill` and marking skills `"not_loaded_by_backend"`).
  - For `local` and `cli` backends, `skillIds` never trigger ReAct mode.

---

### 1.6 Effective Context Preview (`packages/types/src/agentContextPreview.ts`)

- **New `ContextPreviewSectionId` values**:
  - `"workspace_instructions"` — **Priority 98** (between `base_system_prompt` P100 and `available_skills` P97)
  - `"available_skills"` — **Priority 97** (between `workspace_instructions` P98 and `step_instructions` P95)
- **Extensions to `ContextPreviewSection`**:
  - `provenance?: InstructionProvenanceStatus`
  - `provenanceLabel?: string` (e.g. `"Injected by Studio"`, `"Auto-loaded by Codex"`, `"On-demand via read_skill"`, `"Not loaded by backend"`, `"Disabled"`)
  - `informationalTokens?: number` (for `auto_discovered_by_cli` display ONLY — NOT added to `budget.estimatedInputTokens`)
- **New preview items on `AgentContextPreview`**:
  - `skills: ResolvedSkillPreviewItem[]` (`{ id, slug, name, description, version, provenance: InstructionProvenanceStatus, status: "inherited" | "active" | "restricted" | "disabled" }`)
  - `workspaceInstructions: { bindingStatus: "bound" | "runtime_bound" | "unbound" | "offline"; provenance: InstructionProvenanceStatus; files: WorkspaceInstructionFile[]; warnings: string[] }`
- **Extensions to `BuildAgentContextPreviewInput`** (all optional for full backward compatibility):
  - `skills?: SkillRecord[]`
  - `workspaceInstructions?: WorkspaceInstructionDiscoveryResult | null`
  - `workspaceBindingStatus?: "bound" | "runtime_bound" | "unbound" | "offline"`

---

## 2. Database Schema & Persistence (`infrastructure/studio/migrations/034_studio_skills.sql`)

### 2.1 `studio_skills` Table

Follows canonical Studio multi-tenant RLS (`019`/`020`/`027`/`031`/`032`):

```sql
CREATE TABLE IF NOT EXISTS studio_skills (
  id text PRIMARY KEY CHECK (length(id) > 0),
  tenant_id text NULL,
  owner_id text NULL,
  is_system boolean NOT NULL DEFAULT false,
  slug text NOT NULL CHECK (length(slug) > 0 AND length(slug) <= 64),
  name text NOT NULL CHECK (length(name) > 0),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  record jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((is_system AND tenant_id IS NULL) OR (NOT is_system AND tenant_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS studio_skills_tenant_slug_uidx
  ON studio_skills (tenant_id, slug)
  WHERE tenant_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS studio_skills_system_slug_uidx
  ON studio_skills (slug)
  WHERE is_system = true;

CREATE UNIQUE INDEX IF NOT EXISTS studio_skills_tenant_id_uidx
  ON studio_skills (tenant_id, id)
  WHERE tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS studio_skills_tenant_updated_idx
  ON studio_skills (tenant_id, updated_at DESC);

ALTER TABLE studio_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_skills FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS studio_skills_select ON studio_skills;
CREATE POLICY studio_skills_select ON studio_skills
  FOR SELECT
  USING (is_system OR tenant_id = studio_current_tenant_id());

DROP POLICY IF EXISTS studio_skills_insert ON studio_skills;
CREATE POLICY studio_skills_insert ON studio_skills
  FOR INSERT
  WITH CHECK (NOT is_system AND tenant_id = studio_current_tenant_id());

DROP POLICY IF EXISTS studio_skills_update ON studio_skills;
CREATE POLICY studio_skills_update ON studio_skills
  FOR UPDATE
  USING (NOT is_system AND tenant_id = studio_current_tenant_id())
  WITH CHECK (NOT is_system AND tenant_id = studio_current_tenant_id());

DROP POLICY IF EXISTS studio_skills_delete ON studio_skills;
CREATE POLICY studio_skills_delete ON studio_skills
  FOR DELETE
  USING (NOT is_system AND tenant_id = studio_current_tenant_id());

DROP TRIGGER IF EXISTS studio_fence_tenant_insert ON studio_skills;
CREATE TRIGGER studio_fence_tenant_insert
  BEFORE INSERT ON studio_skills
  FOR EACH ROW EXECUTE FUNCTION studio_fence_tenant_insert();

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'studio_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_app;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'studio_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_worker;
  END IF;
END $$;
```

### 2.2 Run Snapshot Immutability Column on `studio_runs`

```sql
ALTER TABLE studio_runs
  ADD COLUMN IF NOT EXISTS skills_snapshot jsonb NULL;
```

- Existing rows have `skills_snapshot = NULL` (treated as `[]` on hydration).
- New runs persist the cloned tenant-visible `SkillRecord[]` snapshot at run start alongside `workflow_snapshot`, `agents_snapshot`, and `tools_snapshot`, ensuring in-flight runs and approval resumes remain immutable even if skills are edited, disabled, or deleted mid-run.

### 2.3 Migration Registration & Store Wiring

1. **Migration runner** (`src/studio/infrastructure/migrate.ts`): append `"034_studio_skills.sql"` to the hardcoded `names` list.
2. **`StudioStore` contract** (`src/studio/contracts.ts`):
   - `listSkills(principal: StudioPrincipal): Promise<SkillRecord[]>`
   - `getSkill(id: string, principal: StudioPrincipal): Promise<SkillRecord | undefined>`
   - `getSkillBySlug(slug: string, principal: StudioPrincipal): Promise<SkillRecord | undefined>`
   - `saveSkill(skill: SkillRecord, principal: StudioPrincipal): Promise<SkillRecord>`
   - `deleteSkill(id: string, principal: StudioPrincipal): Promise<boolean>`
3. **`PostgresStudioStore`** (`src/studio/infrastructure/postgres-studio-store.ts`):
   - Implement the 5 skill methods using `this.query(...)` and `studio_current_tenant_id()` / `tenant_id` scoping.
   - Add `DELETE FROM studio_skills WHERE tenant_id = $1 AND NOT is_system` inside `purgeOrganizationData(organizationId)` before `DELETE FROM studio_organizations`.
4. **`InMemoryStudioStore`** (`src/studio/infrastructure/in-memory-studio-store.ts`):
   - Add `skills: Map<string, SkillRecord>` collection.
   - Register `skills` in `transactionState()` so `transaction()` rollbacks/commits stay atomic.
   - Enforce `assertActiveOrganization` / `assertWriteIdentity` + tenant-unique `slug` constraint on `saveSkill`.
   - Delete matching non-system tenant entries in `purgeOrganizationData(organizationId)`.
5. **`AgentRecord` persistence**:
   - `studio_agents.record` is JSONB, so `skills?: string[]` persists with zero DDL changes to `studio_agents`. All agent read/write paths normalize via `migrateAgentRecord`.
