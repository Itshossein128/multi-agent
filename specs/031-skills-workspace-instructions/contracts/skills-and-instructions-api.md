# API Contracts: Skills Registry & Workspace Instruction Discovery

**Feature**: `031-skills-workspace-instructions`  
**Date**: 2026-12-26  
**Spec**: [spec.md](../spec.md) | **Data Model**: [data-model.md](../data-model.md)

All endpoints run under Studio's existing organization authentication and RLS context middleware (`requirePrincipal` + `requireOrganizationContext` -> `withOrganization`). Browser-supplied paths, tenant IDs, owner IDs, or permissions are never trusted.

---

## 1. Studio Skills Registry Endpoints (`apps/server` -> `/studio/skills`)

Proxied automatically to the web app via `/api/o/[orgSlug]/execution/studio/skills*` (`executionApiBase()`).

### RBAC Matrix
- `GET /studio/skills`, `GET /studio/skills/:skillId` (includes referencing agents/workflows `usage`): requires `resources.read` (`viewer`, `member`, `admin`, `owner`).
- `POST /studio/skills`, `PATCH /studio/skills/:skillId`, `DELETE /studio/skills/:skillId`: requires `resources.write` (`member`, `admin`, `owner`; `viewer` receives HTTP `403 ORGANIZATION_PERMISSION_DENIED`).

### 1.1 `GET /studio/skills`
Lists all skills visible to the caller's organization (tenant skills + any system skills).

- **Response `200 OK`**:
  ```json
  {
    "skills": [
      {
        "id": "skill_01...",
        "slug": "code-review-checklist",
        "name": "Code Review Checklist",
        "description": "Structured security and regression checklist for pull request reviews.",
        "instructions": "# Code Review Checklist\n...",
        "tags": ["review", "security"],
        "recommendedToolIds": ["tool_git_diff"],
        "enabled": true,
        "version": 1,
        "metadata": {},
        "createdAt": "2026-12-26T10:00:00.000Z",
        "updatedAt": "2026-12-26T10:00:00.000Z",
        "ownerId": "user_1",
        "tenantId": "org_1",
        "isSystem": false
      }
    ]
  }
  ```

### 1.2 `POST /studio/skills`
Creates a new organization-scoped skill.

- **Request Body**:
  ```json
  {
    "slug": "code-review-checklist",
    "name": "Code Review Checklist",
    "description": "Structured security and regression checklist for pull request reviews.",
    "instructions": "# Code Review Checklist\n...",
    "tags": ["review", "security"],
    "recommendedToolIds": ["tool_git_diff"],
    "enabled": true,
    "metadata": {}
  }
  ```
- **Server behavior**:
  - Ignores/rejects client-supplied `ownerId`, `tenantId`, `isSystem`, `version`.
  - Runs `validateSkill` (bounds + `assertNoCredentials`).
  - Assigns `ownerId = principal.userId`, `tenantId = principal.tenantId`, `isSystem = false`, `version = 1`.
- **Responses**:
  - `201 Created`: `{ "skill": SkillRecord }`
  - `400 Bad Request`: validation failure or credential detected (never echoes secret value)
  - `403 Forbidden`: `viewer` role
  - `409 Conflict`: duplicate `slug` within organization

### 1.3 `GET /studio/skills/:skillId`
Returns one visible skill and its referencing agents/workflows summary.

- **Response `200 OK`**:
  ```json
  {
    "skill": { "...": "SkillRecord" },
    "usage": {
      "agents": [{ "id": "agent_1", "name": "Reviewer" }],
      "workflows": [{ "id": "wf_1", "name": "PR Review", "nodeIds": ["node_review"] }]
    }
  }
  ```
- **Responses**:
  - `404 Not Found`: nonexistent OR foreign-tenant skill (indistinguishable)

### 1.4 `PATCH /studio/skills/:skillId`
Updates mutable fields (`slug`, `name`, `description`, `instructions`, `tags`, `recommendedToolIds`, `enabled`, `metadata`).

- **Server behavior**:
  - Rejects `isSystem === true` with `403 Forbidden` (`Cannot modify system skill`).
  - Runs `validateSkill` (including `assertNoCredentials`).
  - Increments `version = original.version + 1` whenever `slug`, `name`, `description`, or `instructions` changes; leaves `version` unchanged for enable/disable-only or tag-only edits.
- **Responses**:
  - `200 OK`: `{ "skill": SkillRecord }`
  - `400 Bad Request`: validation or credential failure
  - `403 Forbidden`: `viewer` role or system skill
  - `404 Not Found`: nonexistent or foreign-tenant skill
  - `409 Conflict`: updated `slug` collides with another skill in the organization

### 1.5 `DELETE /studio/skills/:skillId`
Deletes a non-system skill.

- **Query Parameters**:
  - `removeReferences?: "true" | "false"` (default `"false"`).
- **Server behavior** (mirrors `StudioToolService.delete`):
  - Rejects `isSystem === true` with `403 Forbidden`.
  - Finds all organization agents with `agent.skills.includes(skillId)` and workflows containing nodes with `node.config.activeSkills?.includes(skillId)`.
  - If references exist and `removeReferences !== "true"`, returns `409 Conflict` with referencing agent/workflow counts and message instructing confirmation.
  - If `removeReferences === "true"`, runs inside `store.transaction(...)`: removes `skillId` from referencing agents' `skills`, strips `skillId` from referencing workflow nodes' `activeSkills` (preserving explicit `[]` vs `undefined`), and deletes the skill atomically.
- **Responses**:
  - `200 OK`: `{ "deleted": true, "id": "skill_01..." }`
  - `403 Forbidden`: `viewer` role or system skill
  - `404 Not Found`: nonexistent or foreign-tenant skill
  - `409 Conflict`: skill is referenced and `removeReferences` was not confirmed

---

## 2. Workspace Instruction & Repository Skill Discovery Endpoints

All discovery and bounded read endpoints require `resources.read` (`viewer`+) and are strictly **read-only (`GET`)**.

### 2.1 `GET /studio/workspaces/:workspaceId/instructions`
**Web BFF routes**:
- Canonical: `GET /api/workspaces/[workspaceId]/instructions`
- Org-scoped re-export: `GET /api/o/[orgSlug]/workspaces/[workspaceId]/instructions`
- Also reachable via `GET /api/o/[orgSlug]/execution/studio/workspaces/:workspaceId/instructions`

**Server behavior**:
1. Authorizes workspace ownership via `store.getWorkspace(workspaceId, principal)` (`404` if missing/cross-tenant).
2. Resolves active repository memberships (`WorkspaceRepositoryMembership[]` + `ProjectRepository[]`) for the workspace.
3. For each repository working copy, validates path ownership via `assertWorkspacePathBelongsToOrganization(repoRoot, principal.tenantId)` + `realpathSync.native` canonicalization + `barrier.assertPathAllowed(canonical, "read")`.
4. Scans deterministically within bounded depth (`4`), file cap (`64`), and per-file cap (`64 KB`) for exact v1 patterns (`AGENTS.md`, `CLAUDE.md`, `.agents/rules/*.md`, `.cursor/rules/*.mdc`, `.agents/skills/*/SKILL.md`, `.claude/skills/*/SKILL.md`, `.grok/skills/*/SKILL.md`).
5. Rejects symlinks resolving outside canonical repo root or into forbidden host paths (recording a safe non-host-path warning).
6. Redacts every preview excerpt and frontmatter field via strengthened `sanitizePreviewText`.

- **Response `200 OK`**: `WorkspaceInstructionDiscoveryResult` (see [data-model.md](../data-model.md#12-workspaceinstructionfile--discovery-result-packagestypessrcskillconfigurationts)).
- **Responses**: `404 Not Found` (missing or foreign-tenant workspace).

### 2.2 `GET /studio/workspaces/:workspaceId/instructions/file`
Explicit bounded, secret-redacted read for a single discovered workspace instruction/skill file.

**Web BFF routes**:
- Canonical: `GET /api/workspaces/[workspaceId]/instructions/file`
- Org-scoped re-export: `GET /api/o/[orgSlug]/workspaces/[workspaceId]/instructions/file`

- **Query Parameters**:
  - `path` (required): workspace/repo-relative POSIX path matching an allowed v1 discovery pattern (rejects absolute paths, `..`, NUL bytes, backslashes escaping root, or non-instruction file paths).
  - `repoId` (optional; required when workspace has multiple repositories): `ProjectRepository.id` belonging to this workspace.
- **Server behavior**:
  - Resolves canonical target path, verifies strict containment inside canonical repo root + `assertWorkspacePathBelongsToOrganization` + `barrier.assertPathAllowed(..., "read")` + `lstat` symlink-escape check.
  - Verifies the relative path matches one of the v1 instruction/rule/skill patterns (prevents using this endpoint as a general-purpose file reader for arbitrary repo files such as `.env` or source code!).
  - Reads up to `64 KB`, rejects binary files, computes SHA-256, and redacts content with `sanitizePreviewText`.
- **Response `200 OK`**:
  ```json
  {
    "file": {
      "kind": "agents_md",
      "repositoryId": "repo_1",
      "repositoryName": "multi-agent",
      "relativePath": "AGENTS.md",
      "byteSize": 2410,
      "sha256": "a1b2c3...",
      "truncated": false,
      "discoveredForProviders": ["codex", "agy", "cursor", "grok"],
      "content": "# Multi-Agent Studio\n..."
    }
  }
  ```
- **Responses**:
  - `400 Bad Request`: missing/invalid relative path, traversal attempt, non-instruction path, or binary file
  - `403 Forbidden`: path escapes repository/workspace/sandbox boundary or hits forbidden host path
  - `404 Not Found`: workspace, repository, or file not found / foreign tenant

### 2.3 `GET /studio/agents/:agentId/workspace-instructions`
Optional agent-scoped helper when an agent has `executionPolicy.workspaceRoot` configured within sandbox boundaries (used by Agent Detail / Effective Context Preview when no Studio Workspace is statically bound).

- **Server behavior**:
  - Authorizes `store.getAgent(agentId, principal)` (`404` if missing/foreign-tenant).
  - If `agent.executionPolicy?.workspaceRoot` is absent, returns `200 OK` with `{ source: "unbound", repositories: [], files: [], truncatedByCaps: false, warnings: [] }`.
  - Otherwise canonicalizes `workspaceRoot`, enforces `barrier.assertWorkspaceConfinement(canonicalRoot)` (checks `SANDBOX_CANONICAL_ROOT` / `SANDBOX_ALLOWED_ROOTS` + `SANDBOX_FORBIDDEN_HOST_PATHS`), and runs the same bounded discovery & redaction scanner.
  - If `workspaceRoot` violates sandbox confinement or forbidden paths, fails closed (`403` or safe error without echoing host filesystem layout).
- **Response `200 OK`**: `WorkspaceInstructionDiscoveryResult` with `source: "agent_root"` (or `"unbound"`).
