---
description: "Dependency-ordered task list for implementing First-Class Skills and Workspace Instructions (AGENTS.md)"
---

# Tasks: First-Class Skills and Workspace Instructions (`AGENTS.md`)

**Input**: Design documents from `/specs/031-skills-workspace-instructions/`  
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/skills-and-instructions-api.md](./contracts/skills-and-instructions-api.md), [contracts/runtime-and-events.md](./contracts/runtime-and-events.md), [quickstart.md](./quickstart.md)

**Tests**: Explicit unit, integration, security/RLS, and jsdom UI tests are included for every user story per the feature specification and [quickstart.md](./quickstart.md). React UI tests follow the repository's existing Jest `/** @jest-environment jsdom */` + `tests/renderUi.tsx` harness (`@testing-library/react` is not installed).

**Organization**: Tasks are grouped by user story (`US1`–`US5`) in priority order so each story can be implemented, verified, and shipped independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US5]`) for user story phases only
- Exact repository file paths and verbatim data-model constraints are included in every task

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Baseline sanity check and shared secret-redaction hardening used across all layers

- [X] T001 Verify monorepo baseline compiles cleanly (`pnpm typecheck:tests`) and confirm no conflicting migrations exist after `infrastructure/studio/migrations/033_agent_custom_catalog.sql`
- [X] T002 [P] Strengthen `sanitizePreviewText` in `packages/types/src/agentContextPreview.ts` to redact PEM private keys (`-----BEGIN ... PRIVATE KEY-----`), `Basic ...`, `AKIA...`, `gh[pousr]_*`, and `xox[baprs]-*` tokens in addition to existing secret patterns while remaining browser- and Node-safe

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared domain contracts, canonical multi-tenant database migration, and dual store CRUD + org-purge support that ALL user stories depend on

**⚠️ CRITICAL**: Complete Phase 2 before starting any user story phase.

- [X] T003 Create `packages/types/src/skillConfiguration.ts` defining `SkillRecord` (`id` non-empty string, `slug` lowercase `^[a-z0-9]+(?:-[a-z0-9]+)*$` length 1–64, `name` trimmed 1–120 chars, `description` trimmed 1–300 chars, `instructions` non-empty UTF-8 ≤ 65,536 bytes / 64 KB, `tags` up to 20 unique normalized non-empty strings ≤ 40 chars default `[]`, optional `recommendedToolIds` ≤ 20 non-empty strings, `enabled` boolean default `true`, integer `version >= 1`, flat primitive `metadata` default `{}`, `createdAt`, `updatedAt`, optional `ownerId`/`tenantId`/`isSystem`), `WorkspaceInstructionKind` (`"agents_md" | "claude_md" | "rules" | "skill"`), `WorkspaceInstructionFile`, `WorkspaceRepositoryInstructionsGroup`, `WorkspaceInstructionDiscoveryResult`, `InstructionProvenanceStatus` (`"injected_by_studio" | "available_on_demand" | "auto_discovered_by_cli" | "not_loaded_by_backend" | "disabled"`), `createSkillRecord`, `migrateSkillRecord`, `validateSkill` (enforcing all field bounds + `assertNoCredentials`), and `formatSkillCatalogSummary` (compact slug/name/description catalog capped at 8 KB without full bodies)
- [X] T004 Extend `packages/types/src/index.ts` to export `./skillConfiguration`, add optional `skills?: string[]` to `AgentRecord`/`LegacyAgentRecord`/`createAgentRecord`/`migrateAgentRecord` (normalizing omitted `skills` to `[]` unique non-empty strings), add `activeSkills?: string[]`, `includeWorkspaceInstructions?: boolean`, and optional `workspaceId?: string | null` to `AgentNodeConfig` and `createNode("agent", ...)` (preserving explicit `activeSkills: []` vs `undefined`), add `"agent.context_resolved"` to `RunEventType`, and add `referencesSkill` / `removeSkillReferences` helpers mirroring `referencesTool` / `removeToolNodes`
- [X] T005 [P] Extend `validateAgent` in `packages/types/src/agentConfiguration.ts` to validate optional `agent.skills` as unique non-empty strings free of credential patterns while keeping legacy agents without `skills` valid
- [X] T006 [P] Create `infrastructure/studio/migrations/034_studio_skills.sql` defining `studio_skills` (`id text PK`, `tenant_id text NULL`, `owner_id text NULL`, `is_system boolean NOT NULL DEFAULT false`, `slug text NOT NULL CHECK (length(slug) > 0 AND length(slug) <= 64)`, `name text NOT NULL CHECK (length(name) > 0)`, `enabled boolean NOT NULL DEFAULT true`, `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)`, `record jsonb NOT NULL`, `created_at`/`updated_at`, `CHECK ((is_system AND tenant_id IS NULL) OR (NOT is_system AND tenant_id IS NOT NULL))`, unique `(tenant_id, slug)` and system `slug` partial indexes, `ENABLE` + `FORCE ROW LEVEL SECURITY` using `studio_current_tenant_id()`, command-specific `SELECT`/`INSERT`/`UPDATE`/`DELETE` policies, `BEFORE INSERT` trigger `studio_fence_tenant_insert()`, and `GRANT SELECT, INSERT, UPDATE, DELETE ON studio_skills TO studio_app, studio_worker`) plus `ALTER TABLE studio_runs ADD COLUMN IF NOT EXISTS skills_snapshot jsonb NULL`
- [X] T007 Register `"034_studio_skills.sql"` in the hardcoded `names` migration array in `src/studio/infrastructure/migrate.ts` (depends on T006)
- [X] T008 Add `listSkills`, `getSkill`, `getSkillBySlug`, `saveSkill`, and `deleteSkill` methods to `StudioStore` in `src/studio/contracts.ts` (depends on T003)
- [X] T009 [P] Implement `StudioStore` skill CRUD methods and add `DELETE FROM studio_skills WHERE tenant_id = $1 AND NOT is_system` inside `purgeOrganizationData` in `src/studio/infrastructure/postgres-studio-store.ts` (depends on T006, T008)
- [X] T010 [P] Implement `StudioStore` skill CRUD methods (enforcing `assertActiveOrganization`, `assertWriteIdentity`, and per-tenant unique `slug`), register the `skills` map in `transactionState()`, and purge non-system tenant skills inside `purgeOrganizationData` in `src/studio/infrastructure/in-memory-studio-store.ts` (depends on T008)

**Checkpoint**: Shared contracts, canonical RLS migration, and dual stores are ready — User Stories 1–5 can now proceed.

---

## Phase 3: User Story 1 - Manage Reusable Studio Skills and Attach Them to Agents (Priority: P1) 🎯 MVP

**Goal**: Deliver an organization-scoped Studio Skills Registry (CRUD, RBAC, credential rejection, version bumping, usage inspection, atomic reference-cleanup delete) and clean agent skill attachment in Agent Detail and Inline Agent Drawer while labeling Layer 1 as "Base Role Prompt".

**Independent Test**: As a `member`/`admin`/`owner`, create/edit/enable/disable/delete a skill, confirm `viewer` is read-only (403), confirm credential-bearing submissions fail (400), confirm cross-tenant access returns 404, confirm system skills cannot be modified/deleted (403), attach the skill to an agent (verifying recommended tools are NOT auto-granted), confirm usage lists that agent, verify referenced delete requires `removeReferences=true`, and verify org purge deletes all tenant skills.

### Implementation for User Story 1

- [X] T011 [US1] Implement `StudioSkillService` in `apps/server/src/api/studio/skillService.ts` supporting `list`, `get` (with referencing `agents` and `workflows` usage summary), `create` (server-assigned `ownerId`, `tenantId`, `isSystem: false`, `version: 1`, `validateSkill` + `assertNoCredentials`, HTTP 409 on duplicate org `slug`), `update` (403 on `isSystem`, `validateSkill`, auto-increment `version` on `slug`/`name`/`description`/`instructions` changes), and `delete` (403 on `isSystem`, 409 if referenced without `removeReferences=true`, atomic `store.transaction` stripping references from agents and workflow nodes via `removeSkillReferences`)
- [X] T011b [US1] Update `apps/server/src/api/studio/agentService.ts` on agent create and update to verify every ID in `agent.skills` against `store.listSkills(principal)` (failing closed with an indistinguishable validation/inaccessible-resource error if any skill ID is nonexistent or belongs to another organization) (depends on T008)
- [X] T012 [US1] Create Hono routes (`GET /skills`, `POST /skills`, `GET /skills/:skillId`, `PATCH /skills/:skillId`, `DELETE /skills/:skillId`) with defensive `requirePrincipalPermission(principal, "resources.write")` on mutations in `apps/server/src/api/studio/skillRoutes.ts` and mount them in `apps/server/src/api/studio.ts` (depends on T011)
- [X] T013 [P] [US1] Add `listSkills`, `getSkill`, `createSkill`, `updateSkill`, and `deleteSkill` client methods plus optional `skills?: string[]` on `CreateAgentInput` in `apps/web/src/services/workflowService.ts`, and confirm `apps/web/src/lib/publicAgent.ts` preserves `skills` via `migrateAgentRecord`
- [X] T014 [P] [US1] Create `useSkillDetail` React Query hook (detail + usage query, save and delete mutations with query cache synchronization) in `apps/web/src/hooks/useSkillDetail.ts` mirroring `apps/web/src/hooks/useToolDetail.ts` (depends on T013)
- [X] T015 [P] [US1] Create reusable `AgentSkillsPanel` component (attach/detach organization skills, enabled/disabled badges, advisory recommended-tools note that never auto-grants tools) in `apps/web/src/components/skills/AgentSkillsPanel.tsx`
- [X] T016 [P] [US1] Add `{ href: "/org/skills", label: "Skills" }` under the `Studio` navigation group in `apps/web/src/components/layout/AppSidebar.tsx`
- [X] T017 [US1] Create Skills Registry list and creation page in `apps/web/src/app/(authenticated)/o/[orgSlug]/org/skills/page.tsx` matching `/org/tools` UX (search, tag/enabled filter, create form with bounds/slug guidance, read-only enforcement for `viewer`, linking to `/org/skills/[skillId]`) (depends on T013, T016)
- [X] T018 [US1] Create Skill Detail route wrapper in `apps/web/src/app/(authenticated)/o/[orgSlug]/org/skills/[skillId]/page.tsx` and `SkillDetail` editor/usage view in `apps/web/src/components/skills/SkillDetail.tsx` (edit fields, enable/disable toggle, version badge, referencing agents and workflows list, delete confirmation with atomic `removeReferences` option, read-only lock for `isSystem` and `viewer`) (depends on T014)
- [X] T019 [US1] Fetch organization skills in `apps/web/src/hooks/useAgentDetail.ts` and update `apps/web/src/components/agents/AgentDetail.tsx` to render `<AgentSkillsPanel>` inside the existing `"Tools"` tab (without adding a new top-level tab) and relabel `systemPrompt` in `"Configuration"` as `"Base Role Prompt"` with concise 3-layer separation guidance (depends on T013, T015)
- [X] T020 [US1] Load and store `skills` alongside `agents`/`tools` in `apps/web/src/store/useWorkflowStore.ts`, pass `skills` from `apps/web/src/components/workflow/WorkflowEditor.tsx` into `InlineAgentDrawer`, and update all five explicit field mappings (`InlineAgentDraft`, `draftFromAgent`, `emptyDraft`, `draftAsRecord`, `handleSave`), render `<AgentSkillsPanel>`, and add the `"Base Role Prompt"` 3-layer hint in `apps/web/src/components/workflow/InlineAgentDrawer.tsx` (depends on T013, T015)

### Tests for User Story 1

- [X] T021 [P] [US1] Write unit tests for `SkillRecord` validation, `slug` rules, description ≤ 300 chars, instructions ≤ 64 KB, `assertNoCredentials` secret rejection, `migrateAgentRecord` backward compatibility, and `removeSkillReferences` preserving `activeSkills: []` vs `undefined` in `tests/skillConfiguration.test.ts` (depends on T003, T004, T005)
- [X] T022 [P] [US1] Write persistence, API RBAC (`viewer` 403 vs `member`/`admin`/`owner`), system-skill 403 protection, version bumping, cross-tenant 404 isolation, cross-tenant `agent.skills` attachment rejection in `agentService`, atomic reference-cleanup deletion, `034_studio_skills.sql` canonical RLS/grants/trigger assertions, and `purgeOrganizationData` skill cleanup tests in `tests/studioSkillsPersistence.test.ts` (depends on T009, T010, T011b, T012)

**Checkpoint**: User Story 1 (MVP) is complete and independently testable.

---

## Phase 4: User Story 2 - Safely Discover and Inspect Workspace Instructions & Repository Skills (Priority: P1)

**Goal**: Implement server-side, fail-closed workspace instruction and repository skill discovery across multi-repository Studio Workspaces and sandboxed agent roots, plus the read-only **"Discovered Instructions & Repo Skills"** card on Workspace Detail.

**Independent Test**: Scan a multi-repository workspace containing `AGENTS.md`, `CLAUDE.md`, `.agents/rules/*.md`, `.cursor/rules/*.mdc`, repository `SKILL.md` files, an escaping symlink, and a secret token; verify grouped files, SHA-256 hashes, byte sizes, provider compatibility badges, and redacted previews appear while traversal, escaping symlinks, `.env`, and foreign-tenant requests fail closed.

### Implementation for User Story 2

- [X] T023 [US2] Implement `WorkspaceInstructionDiscoveryService` in `apps/server/src/studio/workspaceInstructionDiscoveryService.ts` enforcing: (a) multi-repo Studio Workspace scanning grouped per repository working copy (`assertWorkspacePathBelongsToOrganization` + `lstat` + `fs.realpathSync.native` canonical-root prefix check + `barrier.assertPathAllowed(..., "read")`), (b) agent `executionPolicy.workspaceRoot` scanning (`fs.realpathSync.native` + `barrier.assertWorkspaceConfinement` + per-entry canonical containment), (c) exact deterministic v1 patterns (`AGENTS.md`, `CLAUDE.md` up to depth `4` skipping `.git`/`node_modules`/`.next`/`dist`/`build`/`coverage`; `.agents/rules/*.md`; `.cursor/rules/*.mdc`; `.agents/skills/*/SKILL.md`, `.claude/skills/*/SKILL.md`, `.grok/skills/*/SKILL.md`), (d) passive scalar frontmatter parser for `name`/`description` with safe folder-name fallback + warning, (e) caps (`MAX_DISCOVERED_FILES = 64`, `MAX_FILE_READ_BYTES = 64 KB`, `MAX_PREVIEW_EXCERPT_BYTES = 1 KB`, binary NUL-byte skip, aggregate `MAX_INJECTED_AGENTS_MD_BYTES = 32 KB`), SHA-256 hashing, `sanitizePreviewText` redaction, canonical CLI provider compatibility mapping (`codex`, `claude-code`, `agy`, `cursor`, `grok`), and bounded single-file reading restricted strictly to allowed v1 instruction/rule/skill patterns
- [X] T024 [US2] Create read-only Hono routes (`GET /workspaces/:workspaceId/instructions`, `GET /workspaces/:workspaceId/instructions/file`, `GET /agents/:agentId/workspace-instructions`) in `apps/server/src/api/studio/workspaceInstructionRoutes.ts` and mount them in `apps/server/src/api/studio.ts` (ensuring `GET /agents/:agentId/workspace-instructions` is registered without route-precedence conflict against `agentRoutes.ts`) (depends on T023)
- [X] T025 [P] [US2] Add `getWorkspaceInstructions` and `getWorkspaceInstructionFile` helpers in `apps/web/src/lib/projectsWorkspaces.ts`, create canonical BFF routes in `apps/web/src/app/api/workspaces/[workspaceId]/instructions/route.ts` and `apps/web/src/app/api/workspaces/[workspaceId]/instructions/file/route.ts`, create 2-line org-scoped re-exports in `apps/web/src/app/api/o/[orgSlug]/workspaces/[workspaceId]/instructions/route.ts` and `apps/web/src/app/api/o/[orgSlug]/workspaces/[workspaceId]/instructions/file/route.ts`, and add `getAgentWorkspaceInstructions` in `apps/web/src/services/workflowService.ts` (depends on T024)
- [X] T026 [US2] Create read-only `WorkspaceInstructionsCard` component in `apps/web/src/components/workspaces/WorkspaceInstructionsCard.tsx` (grouped per repository working copy, showing kind, relative path, frontmatter title/description, byte size, SHA-256 hash, truncation indicator, provider compatibility badges `Codex`/`Claude Code`/`Antigravity`/`Grok`/`Cursor`, expandable redacted preview excerpt, and on-demand bounded full-content load) and render it in `apps/web/src/app/(authenticated)/o/[orgSlug]/workspaces/[workspaceId]/page.tsx` (depends on T025)

### Tests for User Story 2

- [X] T027 [P] [US2] Write server discovery and security confinement tests in `tests/workspaceInstructionDiscovery.test.ts` covering multi-repo grouping, all exact v1 file patterns (including `.agents/rules/*.md` and `.cursor/rules/*.mdc`), passive frontmatter parsing and malformed fallback, `../` traversal and escaping symlink rejection, forbidden host paths, non-instruction path rejection (`.env`), depth/file/byte caps, binary file skipping, cross-tenant 404 isolation, and secret redaction (depends on T024)

**Checkpoint**: User Story 2 is complete and independently testable.

---

## Phase 5: User Story 3 - Scope Skills & Workspace Instructions Per Workflow Step with Honest Runtime Execution (Priority: P1)

**Goal**: Deliver per-step `activeSkills` and `includeWorkspaceInstructions` validation/resolution, immutable run skill snapshots, `DefaultContextAssembler` P98/P97 sources, API ReAct/`Auto` progressive disclosure via read-only approval-free `read_skill` (counting toward `maxToolSteps`), deterministic workspace binding precedence, zero CLI double-injection, and honest `local`/`single_turn` provenance.

**Independent Test**: Execute API `Auto` step with `activeTools: []` and subset skills (verifying compact catalog only, approval-free `read_skill`, `maxToolSteps` enforcement, fail-closed unauthorized/cross-tenant slugs); toggle `includeWorkspaceInstructions` on/off under binding precedence; verify CLI stdin contains neither workspace files nor Studio skills and Codex MCP bridge never exposes `read_skill`; verify `local` and explicit `single_turn` API steps report `not_loaded_by_backend`; verify mid-run skill edits do not alter in-flight runs.

### Implementation for User Story 3

- [X] T028 [US3] Extend `packages/types/src/agentStepConfig.ts` to add `INVALID_AGENT_NODE_ACTIVE_SKILLS`, `INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS` (rejecting non-booleans and `true` on unsupported `cli`/`process`/`webhook` backends, remapped to `INCOMPATIBLE_STEP_CONFIG_FOR_AGENT` on incompatibility check), and `INVALID_AGENT_NODE_WORKSPACE_ID` (rejecting non-string/blank `workspaceId`), accept optional `registrySkills?: SkillRecord[]`, resolve `skillIds`, `skills`, `skillDeliveryMode` (`"available_on_demand" | "not_loaded_by_backend" | "none"`), `readSkillEnabled`, and `includeWorkspaceInstructions`, promote API `Auto` mode (`executionMode === undefined`) to `"react"` whenever enabled `skillIds.length > 0` (even when `activeTools: []` or `agent.tools: []`), keep explicit `"single_turn"` and `local`/`cli` non-ReAct for skills, and pass `registrySkills` (plus tenant-scoped workspace ownership validation for `node.config.workspaceId`) in `apps/server/src/compiler/nodeValidators.ts` and optional `skills: SkillRecord[] = []` in `apps/web/src/lib/workflow/validation.ts`
- [X] T029 [P] [US3] Propagate optional `skillsSnapshot?: SkillRecord[]` across run creation, persistence, pause/approval resume, subgraphs, triggers, and trials in `apps/server/src/runtime/store/contracts.ts`, `apps/server/src/runtime/store/inMemoryRunStore.ts`, `apps/server/src/runtime/store/postgresRunStore.ts` (`studio_runs.skills_snapshot`), `apps/server/src/runtime/runExecutor.ts`, `apps/server/src/runtime/approvalManager.ts` (`PausedContext`), `apps/server/src/runtime/graphRunner.ts`, `apps/server/src/compiler/subgraphRunner.ts`, `apps/server/src/api/runs/runApiService.ts` (`startRun`/`retry`/`fork`), `apps/server/src/api/studio/taskService.ts`, `apps/server/src/triggers/triggerOutboxProcessor.ts`, and `apps/server/src/api/studio/stepTrialService.ts`
- [X] T030 [P] [US3] Reserve `"read_skill"` in `isReservedStudioCallName` (`src/tools/studioToolCatalog.ts`) and enforce reserved-name shadow protection in `src/agents/runtime/toolBinding.ts`, define the built-in `studio:read_skill` descriptor (`impact: "read-only"`, `executionPolicy: { requiresApproval: false, idempotency: "optional", retryable: true }`, `isSystem: true`, schema `{ slug }` required 1–64 chars), and wire step-scoped read-only `read_skill` authorization/execution (matching strictly against snapshotted `authorizedSkills`, failing closed with indistinguishable `RESOURCE_UNAVAILABLE`, returning bounded secret-redacted skill instructions without approval gates) in `src/tools/studioToolContracts.ts` and `src/tools/toolRuntime.ts`
- [X] T031 [P] [US3] Add `ContextSource` variants `"workspace_instructions"` (`PRIORITY.WORKSPACE_INSTRUCTIONS = 98`) and `"skill_catalog"` (`PRIORITY.SKILL_CATALOG = 97`) with exhaustive `sources` diagnostics in `src/agents/runtime/contextAssembler.ts`, add `"agent.context_resolved"` to `AgentExecutionEventType` and skill/workspace/provenance inputs to `AgentExecutionInput` in `src/agents/runtime/types.ts`, and allowlist `"agent.context_resolved"` in `src/agents/runtime/mapAgentExecutionEvent.ts`
- [X] T032 [US3] Update `src/agents/runtime/reactSettings.ts` and `src/agents/runtime/apiAgentExecutor.ts` to place `workspace_instructions` and `skill_catalog` messages immediately after `system` and before `step_instruction` in `assembledContextToMessages`, dynamically bind `studio:read_skill` for API `Auto`/ReAct steps with ≥1 authorized skill (even when `agent.tools` or `activeTools` is empty, before `resolveEffectiveReactSettings`), keep `read_skill` invocations counting toward `maxToolSteps` without human approval gates, and emit sanitized `{ slug }` arguments and `{ slug, version, ok, byteSize, truncated }` metadata on `tool.started`/`tool.completed`/`tool.failed` without leaking full markdown bodies or secrets (depends on T030, T031)
- [X] T033 [P] [US3] Update `src/agents/runtime/cliAgentExecutor.ts` so `assembledContextToPrompt` and `continuationPrompt` explicitly skip `"workspace_instructions"` and `"skill_catalog"` and never pass `studio:read_skill` into CLI `resolvedTools` (preventing Codex MCP bridge leakage); update `src/agents/runtime/localAgentExecutor.ts` so `messages(input)` consumes optional bounded `"workspace_instructions"` from `assembledContext` when opted in while never injecting skill catalogs or binding tools (depends on T031)
- [X] T034 [US3] Update `src/agents/runtime/agentRuntime.ts` (resolve model context window via `resolveModelContextWindow`, pass `workspaceInstructionsText` and `skillCatalogText` to `DefaultContextAssembler`, emit redaction-safe and `streamText`-safe `agent.context_resolved` event using `byteSize`/`tokenCount` and no top-level `content`/`text`/`output` keys) and `apps/server/src/compiler/workflowCompiler.ts` + `apps/server/src/api/studio/stepTrialService.ts` to resolve effective step skills from `skillsSnapshot`, resolve workspace binding precedence server-side (`run/task-bound workspace -> optional workflow/node workspaceId -> agent.executionPolicy.workspaceRoot -> unbound`), load bounded redacted `AGENTS.md` (≤ 32 KB aggregate) when opted in for API/local or discover workspace files for CLI `auto_discovered_by_cli` provenance, and pass `authorizedSkills` + provenance into `AgentRuntime` (depends on T023, T028, T029, T032, T033)

### Tests for User Story 3

- [X] T035 [P] [US3] Add step-config unit tests covering `activeSkills` (`undefined` = inherit, `[]` = none, subset = valid, out-of-base-agent/cross-tenant = `INVALID_AGENT_NODE_ACTIVE_SKILLS`), `includeWorkspaceInstructions: true` rejection on CLI (`INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS` / `INCOMPATIBLE_STEP_CONFIG_FOR_AGENT`), `workspaceId` format validation (`INVALID_AGENT_NODE_WORKSPACE_ID`), API `Auto` mode activating ReAct when `activeTools: []` and ≥1 enabled skill, `local`/`cli`/explicit `single_turn` resolving `not_loaded_by_backend`, and base-agent swap incompatibilities to `tests/skillConfiguration.test.ts` (depends on T028)
- [X] T036 [US3] Write runtime execution and provenance integration tests in `tests/skillsRuntimeExecution.test.ts` covering: API `Auto` + `activeTools: []` progressive disclosure via `read_skill` (compact catalog only, zero approval prompts, `maxToolSteps` limit enforcement, fail-closed unauthorized/disabled/cross-tenant slugs), API and `local` `includeWorkspaceInstructions` off vs on across workspace binding precedence (including cross-tenant `node.config.workspaceId` fail-closed rejection), CLI zero double-injection and zero Codex MCP `read_skill` exposure, `local` and explicit `single_turn` API skills `not_loaded_by_backend`, `agent.context_resolved` redaction-safety (no `[redacted]` token keys, no `streamText` leakage, `truncated` flags), and mid-run `skillsSnapshot` immutability across both active runs and approval pause/resume (depends on T034)

**Checkpoint**: All P1 core capabilities (Skills Registry, Sandboxed Multi-Repo Discovery, and Honest Runtime Execution) are complete and independently verified.

---

## Phase 6: User Story 4 - Preview Effective Context, Provenance, and Workflow Canvas Indicators (Priority: P2)

**Goal**: Deliver honest Effective Context Preview (pure offline Layer 1/2 + merged/degraded Layer 3, explicit provenance badges, injected-only token accounting), Workflow Canvas Skill chips + subtle `AGENTS.md` badge, and step-local `Active Skills` / `Include Workspace AGENTS.md` controls in `NodeForms`.

**Independent Test**: Verify canvas renders max-4 truncated Skill chips (`+N`) and subtle `AGENTS.md` badge; verify `NodeForms` edits only mutate the selected node without touching the base agent; verify `AgentContextPreviewDrawer` computes Layer 1/2 offline, merges/degrades Layer 3 cleanly when offline or runtime-bound, shows accurate provenance badges, and counts only Studio-injected prompt tokens.

### Implementation for User Story 4

- [X] T037 [US4] Extend `packages/types/src/agentContextPreview.ts` (`ContextPreviewSectionId`, `ContextPreviewSection`, `AgentContextPreview`, `BuildAgentContextPreviewInput`, `buildAgentContextPreview`) to add `"workspace_instructions"` (Priority 98) and `"available_skills"` (Priority 97) sections with `provenance`, `provenanceLabel`, `informationalTokens` (for CLI `auto_discovered_by_cli` with `estimatedTokens: 0` in Studio prompt budget), compact catalog summary tokens for API ReAct/`Auto` (`available_on_demand`), pure offline Layer 1/2 computation, and clean Layer 3 degradation when `workspaceBindingStatus` is `"runtime_bound"`, `"unbound"`, or `"offline"` (depends on T028)
- [X] T038 [P] [US4] Add `buildAgentSkillChips` (`MAX_VISIBLE_SKILL_CHIPS = 4` + `+N` overflow, muted/off pill for `activeSkills: []`, mirroring `buildAgentToolChips`) and subtle `AGENTS.md` badge when workspace instructions are in scope in `apps/web/src/components/workflow/nodes/WorkflowNodes.tsx` (keeping `agentSkills?` and `workspaceInstructionsInScope?` optional on `WorkflowNodeData` for `RunExecutionGraph` compatibility); wire `skills` and `workspaceInstructionsInScope` in `apps/web/src/components/workflow/FlowCanvas.tsx` (true for API/local nodes with `includeWorkspaceInstructions: true`, and for CLI nodes using a shared React Query cache `["agent-workspace-instructions", agentId]` checking whether discovered files match the CLI agent's provider) (depends on T020, T025, T028)
- [X] T039 [P] [US4] Add step-local `Active Skills` selector (`Inherit` / `None` / `Subset`, mirroring `ActiveToolsMode` and calling only `updateNodeConfig`), opt-in `Include Workspace AGENTS.md` toggle (for API and local agents, with CLI auto-discovery explanatory note), and an optional `"Pinned Workspace"` selector (setting/clearing `node.config.workspaceId` from organization workspaces, defaulting to `"Use run/task workspace or agent root"`) in `apps/web/src/components/workflow/properties/NodeForms.tsx` (depends on T020, T028)
- [X] T040 [US4] Update `apps/web/src/components/workflow/properties/AgentContextPreviewDrawer.tsx` to read `skills` from `useWorkflowStore`, compute Layer 1 & Layer 2 purely offline via `buildAgentContextPreview`, lazily fetch server-side Layer 3 discovery (reusing the shared `["workspace-instructions", workspaceId]` / `["agent-workspace-instructions", agentId]` React Query cache when expanded and a workspace or agent `workspaceRoot` is statically bound, degrading cleanly when offline or runtime-bound), filter CLI provider compatibility per file, and render provenance badges (`Injected by Studio`, `Auto-loaded by <provider>`, `On-demand via read_skill`, `Not loaded by backend`, `Disabled`) plus informational CLI size notes (depends on T025, T037)

### Tests for User Story 4

- [X] T041 [P] [US4] Add `buildAgentContextPreview` unit tests covering API ReAct/`Auto` catalog-only token accounting, CLI `auto_discovered_by_cli` zero Studio-injected tokens + informational size, CLI mismatched-provider filtering (`CLAUDE.md`-only repo on a `codex` agent marked `not_loaded_by_backend`), `local`/`single_turn` `not_loaded_by_backend`, disabled skills, and pure offline Layer 1/2 with `"runtime_bound"`/`"unbound"`/`"offline"` Layer 3 degradation to `tests/skillConfiguration.test.ts` (depends on T037)
- [X] T042 [P] [US4] Write jsdom React UI tests (`/** @jest-environment jsdom */` + `tests/renderUi.tsx`) in `tests/skillsWorkspaceUi.test.tsx` covering `AgentContextPreviewDrawer` provenance badges, provider-mismatch filtering & offline degradation, `WorkflowNodes` Skill chips truncation & `AGENTS.md` badge (including CLI cached discovery & mismatched-provider exclusion), `NodeForms` step-local `Active Skills`, `Include Workspace AGENTS.md`, & `Pinned Workspace` isolation (asserting registry base agent is unchanged), and `WorkspaceInstructionsCard` multi-repo display (depends on T026, T038, T039, T040)

**Checkpoint**: User Story 4 is complete and independently testable.

---

## Phase 7: User Story 5 - Inspect Live and Replay Instruction & Skill Provenance During Runs (Priority: P2)

**Goal**: Surface in-scope workspace instruction files (repo label, relative path, SHA-256 hash, provenance badge) and highlight invoked vs uninvoked Studio skills (`read_skill`) inside a compact **"Active Instructions & Skills"** section in the Execution Inspector for both live runs and time-travel replay.

**Independent Test**: Feed recorded `agent.context_resolved` and `read_skill` `tool.*` events through both live projection and replay prefix slicing; verify `NodeExecutionInspector` renders exact per-attempt workspace file hashes, provenance labels, and highlights invoked skills without contaminating `streamText`.

### Implementation for User Story 5

- [X] T043 [P] [US5] Add `NodeContextProvenanceView`, `InvokedSkillView`, `contextProvenance?`, and `invokedSkills` to BOTH `NodeExecutionView` and `NodeExecutionAttemptView` in `apps/web/src/components/workflow/live/liveCanvas.types.ts`, and register `"agent.context_resolved"` and `read_skill` human-readable labels/summaries in `apps/web/src/lib/readableAgentText.ts`
- [X] T044 [US5] Extract `agent.context_resolved` provenance and `read_skill` `tool.completed`/`tool.failed` invocations in BOTH `buildNodeExecutionView` and `buildAttemptView` in `apps/web/src/lib/runCanvasProjection.ts` while ensuring `agent.context_resolved` never appends into `streamText` (depends on T043)
- [X] T045 [US5] Render compact **"Active Instructions & Skills"** section in `apps/web/src/components/workflow/live/NodeExecutionInspector.tsx` showing in-scope workspace instruction files (repository label when multi-repo, relative path, SHA-256 hash, provenance badge) and active Studio skills visually highlighting invoked skills (`Invoked` badge + version) vs uninvoked skills identically across live and replay modes (depends on T044)

### Tests for User Story 5

- [X] T046 [US5] Add live and time-travel replay tests for `buildNodeExecutionView`/`buildAttemptView` and `NodeExecutionInspector` (per-attempt provenance isolation, invoked vs uninvoked `read_skill` highlighting, CLI `AGENTS.md` SHA-256 hash + `Auto-loaded by <provider>` badge, and zero `streamText` contamination) to `tests/skillsWorkspaceUi.test.tsx` (depends on T045)

**Checkpoint**: All five user stories (US1–US5) are complete and independently verified.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Documentation updates and final full-monorepo verification gates

- [X] T047 [P] Update `docs/architecture.md` (and `docs/verification.md` if applicable) to document the 3-layer instruction model, `studio_skills` registry & RLS, server-side multi-repo workspace discovery, and progressive-disclosure `read_skill` provenance
- [X] T048 Run the full verification gate from `specs/031-skills-workspace-instructions/quickstart.md` (`pnpm test --runInBand`, `pnpm typecheck:tests`, `pnpm --filter server build`, `pnpm --filter web build`, and `graphify update .`) and fix any failures before closing

---

## Dependencies & Execution Order

### Phase Dependencies
- **Phase 1 (Setup)**: Starts immediately (`T001`, `T002`).
- **Phase 2 (Foundational)**: Depends on Phase 1; **BLOCKS** all user stories (`T003`–`T010`).
- **Phase 3 (US1 — P1 MVP)** and **Phase 4 (US2 — P1)**: Both depend only on Phase 2 and can execute **in parallel**!
- **Phase 5 (US3 — P1 Runtime)**: Depends on Phase 2 + `T023` (from US2 for workspace discovery/bounded `AGENTS.md` reading).
- **Phase 6 (US4 — P2 Preview & Canvas)**: Depends on `T020` (US1 store skills), `T025` (US2 BFF/agent workspace instructions), and `T028` (US3 step-config resolution).
- **Phase 7 (US5 — P2 Inspector)**: Depends on `T004` (`RunEventType` `"agent.context_resolved"`) and contract in `contracts/runtime-and-events.md` — UI projection/inspector (`T043`–`T046`) can even run in parallel with Phase 5/6!
- **Phase 8 (Polish)**: Depends on all desired stories completing.

### Parallel Opportunities Per Story

```text
Phase 2 (Foundational):
  Parallel after T003: T005 (agentConfiguration) + T006 (034_studio_skills.sql)
  Parallel after T008: T009 (PostgresStudioStore) + T010 (InMemoryStudioStore)

Phase 3 (US1 — MVP):
  Parallel after T012: T013 (workflowService), T015 (AgentSkillsPanel), T016 (AppSidebar), T021 (skillConfiguration tests), T022 (persistence/RBAC tests)
  Parallel after T013: T014 (useSkillDetail), T017 (Skills list page), T019 (AgentDetail), T020 (InlineAgentDrawer + store)

Phase 4 (US2 — Workspace Discovery):
  Parallel with US1 once Phase 2 finishes: T023 -> T024 -> (T025 + T027 in parallel) -> T026

Phase 5 (US3 — Runtime Execution):
  Parallel start: T028 (agentStepConfig), T029 (skillsSnapshot propagation), T030 (read_skill catalog/ToolRuntime), T031 (ContextAssembler + event types)
  Parallel after T031: T032 (ApiAgentExecutor) + T033 (CliAgentExecutor & LocalAgentExecutor) + T035 (stepConfig tests)
  Then: T034 (AgentRuntime + workflowCompiler + StepTrialService) -> T036 (runtime integration tests)

Phase 6 (US4 — Context Preview & Canvas):
  Parallel after T028: T037 (agentContextPreview), T038 (WorkflowNodes + FlowCanvas), T039 (NodeForms)
  Then: T040 (AgentContextPreviewDrawer) + T041 (preview unit tests) -> T042 (jsdom UI tests)

Phase 7 (US5 — Live & Replay Inspector):
  T043 (types + readableAgentText) -> T044 (runCanvasProjection) -> T045 (NodeExecutionInspector) -> T046 (inspector UI tests)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)
1. Complete Phase 1 (Setup) + Phase 2 (Foundational).
2. Complete Phase 3 (US1 — Skills Registry, RBAC, agent attachment, Base Role Prompt guidance, and unit/persistence tests).
3. **Validate MVP checkpoint** with `pnpm test --runInBand tests/skillConfiguration.test.ts tests/studioSkillsPersistence.test.ts`.

### Incremental Delivery
1. **Increment 1 (US1)**: Reusable Studio Skills Registry + Agent attachment.
2. **Increment 2 (US2)**: Sandboxed multi-repo Workspace instruction & repository skill discovery + Workspace Detail card.
3. **Increment 3 (US3)**: Per-step workflow scoping, `Auto` -> ReAct progressive disclosure via `read_skill`, opt-in bounded `AGENTS.md`, zero CLI double-injection, and immutable run snapshots.
4. **Increment 4 (US4)**: Workflow Canvas Skill chips + `AGENTS.md` badge, step-local `NodeForms`, and offline-capable Effective Context Preview with provenance & honest token budgets.
5. **Increment 5 (US5)**: Live & Replay Execution Inspector `"Active Instructions & Skills"` provenance + invoked-skill highlighting.
6. **Final Gate (Phase 8)**: Docs update + `pnpm test --runInBand`, `pnpm typecheck:tests`, `pnpm --filter server build`, `pnpm --filter web build`, `graphify update .`.


---

## Phase 9: Convergence

- [X] T049 Plumb `skills` through `validateWorkflow()` in `apps/server/src/compiler/validation.ts`, `apps/server/src/compiler/workflowCompiler.ts`, `apps/server/src/runtime/runExecutor.ts`, `apps/server/src/api/studio/workflowService.ts`, `apps/web/src/store/useWorkflowStore.ts` (all 11 call sites), and `apps/web/src/components/workflow/FlowCanvas.tsx` (`applyStarterTemplate`), and add server-side tenant ownership validation of `node.config.workspaceId` against `store.getWorkspace(workspaceId, principal)` emitting `INVALID_AGENT_NODE_WORKSPACE_ID` per FR-009, FR-011, T028 (missing)
- [X] T050 Fail closed in `apps/server/src/compiler/workflowCompiler.ts` (`resolveStepSkillsAndWorkspace`) when an explicitly configured `nodeConfig.workspaceId` is nonexistent or belongs to another organization instead of falling through to Tier 3 `agent.executionPolicy.workspaceRoot` per FR-011, FR-012, US2/AC4 (contradicts)
- [X] T051 Enforce strict fail-closed tenant matching (`skill.isSystem === true || (Boolean(callerTenantId) && skill.tenantId === callerTenantId)`) in `src/tools/toolRuntime.ts` (`executeReadSkill`) and `apps/server/src/compiler/workflowCompiler.ts` (`resolveStepSkillsAndWorkspace`) so missing caller tenant context or missing non-system `skill.tenantId` never authorizes a skill read per FR-018, contracts/runtime-and-events §1 (contradicts)
- [X] T052 Update `StudioSkillService.computeUsage` and `StudioSkillService.delete` in `apps/server/src/api/studio/skillService.ts` to inspect and atomically detach referencing agents and workflows across the entire organization (using an org-scoped service principal with `allowOwnershipBypass: true` and the caller's `tenantId`) so viewers see org usage and non-owner members cannot delete referenced skills without `removeReferences=true` per FR-006, US1/AC2, US1/AC7 (contradicts)
- [X] T053 Include `skills: context.skills`, `studioStore: this.deps.studioStore`, and `taskId` in `compileOptionsBase` inside `ApprovalManager.continueAfterApproval()` in `apps/server/src/runtime/approvalManager.ts` so parent-workflow nodes executing after a human approval pause retain snapshotted skills and Tier 1/2 workspace bindings per spec:Run snapshot immutability, T029 (missing)
- [X] T054 Wire organization skill loading (`studioStore.listSkills`), step skill resolution, `read_skill` authorization, deterministic workspace binding precedence (`node.config.workspaceId -> agent.executionPolicy.workspaceRoot -> unbound` with fail-closed cross-tenant rejection), opt-in `AGENTS.md` / CLI discovery, and subgraph `skills` forwarding into `apps/server/src/runtime/stepTrialService.ts` per T029, T034, plan:StepTrialService (missing)
- [X] T055 Pass complete step skill provenance entries (separate from callable `authorizedSkills`) from `apps/server/src/compiler/workflowCompiler.ts` into `src/agents/runtime/agentRuntime.ts` so `agent.context_resolved` reports attached/step skills for `cli`, `local`, explicit `single_turn` API steps (`not_loaded_by_backend`), and disabled skills (`disabled`) instead of emitting `items: []`, and restrict auto-`react` `executionMode` reporting in `agentRuntime.ts` to `backend.type === "api"` per FR-015, FR-019, FR-021, FR-022, US3/AC8-9 (contradicts)
- [X] T056 Complete `skillsSnapshot` propagation across remaining run lifecycle paths: load and pass skills in `RunApiService.fork` / `RunExecutor.fork` and `RunApiService.retry` / `RunExecutor.retry` (`apps/server/src/api/runs/runApiService.ts`, `apps/server/src/runtime/runExecutor.ts`, including `listCheckpoints`), all four remaining `executor.start` branches in `apps/server/src/triggers/triggerOutboxProcessor.ts`, restored `PausedContext` in `apps/server/src/runtime/recovery.ts`, `getSkillSnapshot(runId)` and fallback `INSERT` in `apps/server/src/runtime/store/postgresRunStore.ts`, and `dynamic_fanout` agent nodes in `apps/server/src/compiler/workflowCompiler.ts` per T029, plan:Run snapshots (partial)
- [X] T057 Fix `apps/web/src/components/workflow/live/NodeExecutionInspector.tsx` to render `"Available (unused)"` only when `item.provenance === "available_on_demand"` (rendering the honest provenance badge for `not_loaded_by_backend` and `disabled` skills), display `file.byteSize` on each workspace instruction row, and prefer a successful `read_skill` invocation over an earlier failed call for the same slug per FR-015, FR-019, FR-021, FR-028, US5/AC3 (contradicts)
- [X] T058 Update `packages/types/src/agentContextPreview.ts` and `apps/web/src/components/workflow/properties/AgentContextPreviewDrawer.tsx` to render per-skill `preview.skills` badges/chips (preventing disabled and step-restricted skills from disappearing when enabled skills exist), include `repositoryName` and bounded redacted `previewExcerpt` inside `Injected by Studio` workspace preview content, avoid flashing `"unbound"` for static workspace bindings during Layer 3 loading/offline fallback, and align the section title to `"Workspace Instructions (AGENTS.md)"` per FR-026, US4/AC5, US4/AC6 (partial)
- [X] T059 Update `apps/web/src/components/workflow/properties/NodeForms.tsx` to replace the free-text `Pinned workspace ID` `<input>` with an organization workspaces `<select>` defaulting to `"Use run/task workspace or agent root"`, keep `Active skills` clearable whenever `config.activeSkills !== undefined` after switching base agents, and provide a clear control when a `cli` node retains stale `includeWorkspaceInstructions: true` per FR-027, spec:152, T039 (partial)
- [X] T060 Replace the CLI stub test in `tests/skillsRuntimeExecution.test.ts` and add the missing unit, security, runtime, and jsdom UI tests across `tests/skillsRuntimeExecution.test.ts` (compact catalog-only initial prompt, `maxToolSteps` exhaustion via `read_skill`, `"read_skill"` tool-shadowing guard, real `CliAgentExecutor` non-duplication & Codex MCP exclusion, `local`/`single_turn` `not_loaded_by_backend`, workspace precedence & cross-tenant `workspaceId` fail-closed, `langGraphEventAdapter.redact()` verification & >32 truncation flags, approval pause/resume snapshot immutability), `tests/skillsWorkspaceUi.test.tsx` (`WorkflowNodes`, `NodeForms` step-local isolation, `WorkspaceInstructionsCard`, `AgentContextPreviewDrawer` offline/CLI-mismatch/loading, `NodeExecutionInspector` multi-attempt & replay), `tests/workspaceInstructionDiscovery.test.ts` (forbidden host paths, depth >4, >64 files, 64 KB cap, `agent_root`, missing `repoId`, escaping file symlink, absolute `/AGENTS.md`), `tests/studioSkillsPersistence.test.ts` (`PATCH /agents/:id` cross-tenant skills, `admin`/`owner` RBAC, cross-member usage & 409 delete), and `tests/skillConfiguration.test.ts` (base-agent swap incompatibility, multi-byte UTF-8 64 KB check, `local`/`single_turn`/disabled/`Injected by Studio`/`runtime_bound`/`unbound` preview cases) per T022, T027, T035, T036, T041, T042, T046 (partial)
- [X] T061 Fix `apps/server/src/studio/workspaceInstructionDiscoveryService.ts` and `apps/server/src/compiler/workflowCompiler.ts` to reject leading `/` absolute paths in `readWorkspaceInstructionFile` before normalization, set `truncatedByCaps = true` when hitting `MAX_SCAN_DEPTH`, back off incomplete multi-byte UTF-8 trailing sequences in `readBoundedUtf8`, aggregate `repositories[*].warnings` into discovery and `loadInjectedAgentsMd` results, remove the dead `discoverWorkspace` call at `workflowCompiler.ts:2337`, and allow Tier 3 `agent_root` discovery for API/local/CLI without requiring `studioStore` per contracts/skills-and-instructions-api §2.2, data-model §1.2, FR-020 (contradicts)
- [X] T062 Update `src/agents/runtime/apiAgentExecutor.ts` to include `shouldBindReadSkill` in the missing-`toolRuntime` fail-closed guard (preventing silent `single_turn` fallback after `skill_catalog` injection), emit `toolName: "read_skill"` consistently on `tool.started`, and sanitize `requestedSlug` via `sanitizePreviewText` before emitting `tool.started`/`tool.failed` events per FR-017, FR-029, contracts/runtime-and-events §1 & §3.2 (partial)
- [X] T063 Fix Skills Registry UI issues in `apps/web/src/components/skills/SkillDetail.tsx` (change referencing workflow link query param from `?workflow=` to `?workflowId=`, send `recommendedToolIds: []` when cleared so updates persist, and reveal the `Confirm detach & delete` `removeReferences=true` flow on any HTTP 409 Conflict) and add optional `recommendedToolIds` input to the skill creation form in `apps/web/src/app/(authenticated)/o/[orgSlug]/org/skills/page.tsx` per US1/AC1, FR-006, T017, T018 (contradicts)
- [X] T064 Replace `export { dynamic, GET }` with the Next.js App Router 2-line static literal pattern (`export const dynamic = "force-dynamic";` + `export { GET } from ...`) in `apps/web/src/app/api/o/[orgSlug]/workspaces/[workspaceId]/instructions/route.ts` and `apps/web/src/app/api/o/[orgSlug]/workspaces/[workspaceId]/instructions/file/route.ts` per T025, plan:BFF routes (contradicts)
- [X] T065 Reject malformed raw field types strictly before normalization in `apps/server/src/api/studio/skillService.ts` (e.g., non-boolean `enabled`, non-array `tags`, non-object `metadata`) and `apps/server/src/api/studio/agentService.ts` (enforce `Array.isArray(skills)` before length check and preserve deduplicated normalized `skills` on update), and extend `sanitizePreviewText` in `packages/types/src/agentContextPreview.ts` to redact truncated unclosed PEM private key bodies through end-of-block/EOF per data-model §1.1, FR-029, T002, T011, T011b (partial)
- [X] T066 Pass organization `skills` into `<InlineAgentDrawer>` in `apps/web/src/components/workflow/CreateWorkflowDialog.tsx`, render per-file `file.warnings` notes in `apps/web/src/components/workspaces/WorkspaceInstructionsCard.tsx`, and add `summarizeEventPreview` branches for `"agent.context_resolved"` and `read_skill` `tool.*` events in `apps/web/src/lib/readableAgentText.ts` per T020, T026, T043 (partial)
- [X] T067 Reconcile stale org table count and outdated `Auto`-mode description in `docs/architecture.md` (`lines 30-31, 45`) and append feature `031` verification evidence to `docs/verification.md` per T047 (partial)

---

## Phase 10: Convergence

- [X] T068 Reconcile `docs/architecture.md` so the organizational RLS/purge inventory no longer states “۲۸ جدول سازمانی” / “۲۸ منبع ذخیره‌سازی” and the Auto-mode bullet no longer claims empty `tools` always yields `single_turn` without noting that at least one effective enabled Studio skill promotes API Auto to ReAct per plan: Phase 4 documentation, T047, FR-017 (partial)
- [X] T069 Append feature `031` Skills / Workspace Instructions verification evidence (Jest suites, `typecheck:tests`, server/web builds, and any recorded gate results) to `docs/verification.md` per plan: Phase 4 documentation, T047, T048 (partial)
