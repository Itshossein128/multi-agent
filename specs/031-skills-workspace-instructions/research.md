# Phase 0 Research: First-Class Skills and Workspace Instructions (`AGENTS.md`)

**Feature**: `031-skills-workspace-instructions`  
**Date**: 2026-12-26  
**Spec**: [spec.md](./spec.md)

This document consolidates codebase-verified architectural decisions, rationales, alternatives considered, and critical repository invariants uncovered before Phase 1 design.

---

## R-01: Database Migration, Canonical RLS, and Organization Deletion Cleanup

- **Decision**: Create `infrastructure/studio/migrations/034_studio_skills.sql` following the canonical tenant-RLS pattern in `031_studio_tool_authority.sql` and `032_studio_task_tool_board.sql` (NOT `033_agent_custom_catalog.sql`), register `034_studio_skills.sql` explicitly in `src/studio/infrastructure/migrate.ts`'s hardcoded `names` array, add a nullable `skills_snapshot jsonb` column to `studio_runs`, and wire `studio_skills` cleanup into both `PostgresStudioStore.purgeOrganizationData` and `InMemoryStudioStore.purgeOrganizationData` (plus `InMemoryStudioStore.transactionState()`).
- **Rationale**:
  - `withOrganization` (`src/studio/infrastructure/withOrganization.ts`) sets PostgreSQL GUC `app.tenant_id`, read by `studio_current_tenant_id()`. `033_agent_custom_catalog.sql` deviated from this convention by referencing `app.organization_id`, omitting `FORCE ROW LEVEL SECURITY`, omitting `GRANT ... TO studio_app, studio_worker`, and omitting `studio_fence_tenant_insert()`. Under `ORG_RLS=enforce` (where `postgresPool.ts` connects as `studio_app` / `studio_worker`), copying `033` would fail in production.
  - Because `studio_skills` supports optional system skills (`is_system boolean`), it uses the same dual-scope constraint and command-specific RLS policies as `studio_agents` and `studio_tools` (`019_tenant_constraints.sql`, `020_rls_prerequisites.sql`):
    - `CHECK ((is_system AND tenant_id IS NULL) OR (NOT is_system AND tenant_id IS NOT NULL))`
    - `SELECT` policy allows `is_system OR tenant_id = studio_current_tenant_id()`
    - `INSERT` / `UPDATE` / `DELETE` policies require `NOT is_system AND tenant_id = studio_current_tenant_id()`
    - Unique slug index scoped per organization (`UNIQUE (tenant_id, slug) WHERE tenant_id IS NOT NULL`, plus `UNIQUE (slug) WHERE is_system`)
    - `BEFORE INSERT` trigger `studio_fence_tenant_insert()` (requires tenant column named `tenant_id`)
  - `studio_agents` persists the full `AgentRecord` as JSONB (`record jsonb`), so adding optional `skills?: string[]` to `AgentRecord` requires zero schema changes to `studio_agents`; `migrateAgentRecord` normalizes missing `skills` to `[]`.
- **Alternatives considered**:
  - *Copying `033_agent_custom_catalog.sql`*: Rejected because it breaks under `ORG_RLS=enforce` and misses deletion fencing.
  - *Storing skills as a join table `studio_agent_skills`*: Rejected for v1 because `studio_agents.tools` is already stored inside `AgentRecord` JSONB (`tools: string[]`) and migrated/snapshotted uniformly; mirroring `tools` keeps snapshots, transactions, and atomic reference removal consistent with `StudioToolService.delete`.

---

## R-02: Built-In `read_skill` Delivery, `Auto` Mode Activation, and Approval/Step-Budget Semantics

- **Decision**: Implement `read_skill` as a dedicated, server-owned, read-only built-in capability (`id: "studio:read_skill"`, call name `"read_skill"`, reserved in `isReservedStudioCallName` in `src/tools/studioToolCatalog.ts` and `src/agents/runtime/toolBinding.ts`), dynamically bound ONLY for API agents (`backend.type === "api"`) when `effectiveStep.skillIds.length > 0` (enabled skills) and explicit execution mode is NOT `"single_turn"`. Resolve `read_skill` invocations against a trusted server-side snapshot of authorized step skills (passed through `AgentExecutionInput` / `ToolRuntime` skill adapter) rather than through `STUDIO_OPERATIONS` / `StudioToolPolicy`.
- **Rationale**:
  - `AgentExecutionMode` in `packages/types/src/index.ts` is `"single_turn" | "react"`, where `"Auto"` is represented by `executionMode === undefined`. Both `resolveEffectiveAgentStepConfig` (`packages/types/src/agentStepConfig.ts`) and `resolveEffectiveReactSettings` / `ApiAgentExecutor.execute` (`src/agents/runtime/reactSettings.ts`, `apiAgentExecutor.ts`) derive `"react"` when callable tools > 0. Binding `read_skill` into the API step's callable tool set before mode resolution automatically promotes `Auto` API steps with ≥1 enabled skill (even with zero regular tools or `activeTools: []`) into ReAct mode, while explicit `single_turn` keeps `read_skill` disabled.
  - Existing `STUDIO_OPERATIONS` (`studioToolPolicyService.ts` + `studioToolRunContext.ts`) require the tool ID in `agent.tools`, an explicit DB `StudioToolPolicy` grant, and an active `running` `RunEntry` (which breaks Step Trials and Agent Tests) AND `isProtectedStudioTool` strips `arguments` and `output` from `tool.*` events. A dedicated read-only built-in skill adapter avoids all of those conflicts while enforcing strict tenant + step-subset + enabled + snapshot immutability checks and failing closed with an indistinguishable `RESOURCE_UNAVAILABLE` error.
  - Marking `read_skill` with `impact: "read-only"` and `executionPolicy: { requiresApproval: false, idempotency: "optional", retryable: true }` guarantees `approvalGrantedForTool` returns `true` (zero human approval gates), while executing inside `ApiAgentExecutor`'s standard ReAct tool loop ensures every invocation counts toward `maxToolSteps` and emits standard `tool.started` / `tool.completed` / `tool.failed` events carrying sanitized `{ slug }` arguments and `{ slug, version, ok, truncated, byteSize }` metadata (never leaking raw secrets or full markdown bodies into unbounded event payloads).
  - Never adding `read_skill` to `input.resolvedTools` for `cli` or `local` agents prevents `CliAgentExecutor` from accidentally launching the Codex MCP bridge or exposing `read_skill` to CLI agents.
- **Alternatives considered**:
  - *Adding `read_skill` to `STUDIO_OPERATIONS`*: Rejected because it would require manual `StudioToolPolicy` grants on every agent, break `activeTools: []`, break Step Trials/Agent Tests, and strip `slug`/`version` telemetry needed by the Execution Inspector.
  - *Supporting `read_skill` on `local` agents in v1*: Rejected because `LocalAgentExecutor` performs a single HTTP request with no `ToolRuntime` or ReAct loop.

---

## R-03: Context Assembly Priorities, CLI Non-Duplication, and Local Backend Behavior

- **Decision**: Add two `ContextSource` variants to `src/agents/runtime/contextAssembler.ts`:
  - `"workspace_instructions"` at `PRIORITY.WORKSPACE_INSTRUCTIONS = 98`
  - `"skill_catalog"` at `PRIORITY.SKILL_CATALOG = 97`
  strictly between `PRIORITY.SYSTEM (100)` and `PRIORITY.STEP_INSTRUCTION (95)` / `PRIORITY.TASK (90)`.
  - In `ApiAgentExecutor.assembledContextToMessages`: emit `workspace_instructions` and `skill_catalog` system/context messages immediately after `system` (`Base Role Prompt`) and before `step_instruction`.
  - In `CliAgentExecutor.assembledContextToPrompt` and `continuationPrompt`: explicitly exclude `"workspace_instructions"` and `"skill_catalog"` (defense-in-depth on top of never supplying them in `ContextAssemblyRequest` for CLI agents), guaranteeing 0% double-injection and 0% CLI Studio-skill injection in v1.
  - In `LocalAgentExecutor.messages`: consume `"workspace_instructions"` from `input.assembledContext` when `includeWorkspaceInstructions: true` is opted in (after `systemPrompt` and before `taskInstruction`), while never attaching `"skill_catalog"` or ReAct tools (reporting attached Studio skills as `not_loaded_by_backend`).
- **Rationale**:
  - Matches FR-016, FR-017, FR-019, FR-020, FR-021, and keeps `DefaultContextAssembler`'s priority sort deterministic (`100 -> 98 -> 97 -> 95 -> 91 -> 90 -> ...`).
  - Because `DefaultContextAssembler` greedily drops non-required items wholesale when exceeding `inputBudget`, both workspace instructions and skill catalog content MUST be byte/token-bounded before `ContextItem` creation (matching `selectWorkingMemoryForContext`).
  - Updating `AgentRuntime.execute` to pass resolved `contextWindowTokens` (via `resolveModelContextWindow`) ensures runtime budget assembly matches `buildAgentContextPreview`.
- **Alternatives considered**:
  - *Concatenating workspace instructions or skill catalog directly into `agent.systemPrompt`*: Rejected because it collapses the 3-layer instruction model, breaks provenance diagnostics in `AssembledContext.diagnostics.sources`, and risks leaking into CLI `assembledContextToPrompt`.

---

## R-04: Workspace Binding Precedence, Multi-Repository Discovery, and Sandbox/Storage Confinement

- **Decision**: Implement a dedicated server-side `WorkspaceInstructionDiscoveryService` in `apps/server/src/studio/workspaceInstructionDiscoveryService.ts` supporting two confined root modes and deterministic workflow step binding precedence:
  1. **Step Workspace Binding Precedence** (resolved server-side in `workflowCompiler.ts` / `StepTrialService` — never trusting client-supplied filesystem paths):
     1. Run/task-bound workspace (`run.taskId` -> load authoritative `task.projectId` and `task.workspaceId` from `studioStore`, resolving all active `WorkspaceRepositoryMembership` working copies or all active project repositories for implicit default workspace `workspaceId === null`).
     2. Optional workflow/node workspace binding if configured (`node.config.workspaceId` or workflow-level workspace binding if present, verified via `studioStore.getWorkspace(id, principal)`).
     3. Agent's configured `executionPolicy.workspaceRoot` (verified via `SandboxExecutionBarrier`).
     4. Unbound.
  2. **Two Security Boundary Checks (Fail-Closed)**:
     - **Studio Workspace repository working copies**: For each active repo working copy under `{STUDIO_WORKSPACE_STORAGE_ROOT}/{tenantId}/{projectId}/{workspaceId|default}/{repoId}`, verify `assertWorkspacePathBelongsToOrganization(repoRoot, tenantId)` AND canonicalize `repoRoot` and every scanned directory/file via `fs.realpathSync.native` + `lstat`, asserting strict canonical containment (`canonical === canonicalRoot || canonical.startsWith(canonicalRoot + path.sep)`) AND `barrier.assertPathAllowed(canonical, "read")` (checks `SANDBOX_FORBIDDEN_HOST_PATHS`).
     - **Agent `executionPolicy.workspaceRoot`**: Canonicalize with `fs.realpathSync.native` + verify `barrier.assertWorkspaceConfinement(canonicalRoot)` (checks `SANDBOX_CANONICAL_ROOT` / `SANDBOX_ALLOWED_ROOTS` and `SANDBOX_FORBIDDEN_HOST_PATHS`) AND enforce per-entry canonical containment on every visited path.
  3. **Deterministic v1 Discovery Patterns & Caps**:
     - Patterns: `AGENTS.md`, `CLAUDE.md` (root and nested up to depth `MAX_SCAN_DEPTH = 4`, skipping `.git`, `node_modules`, `.next`, `dist`, `build`, `coverage`), `.agents/rules/*.md`, `.cursor/rules/*.mdc`, `.agents/skills/*/SKILL.md`, `.claude/skills/*/SKILL.md`, `.grok/skills/*/SKILL.md`.
     - Caps: `MAX_DISCOVERED_FILES = 64` total per workspace scan, `MAX_FILE_READ_BYTES = 64 * 1024` (64 KB per file for bounded read), `MAX_PREVIEW_EXCERPT_BYTES = 1024`, `MAX_INJECTED_AGENTS_MD_BYTES = 32 * 1024` (32 KB aggregate budget for `Include Workspace AGENTS.md` injection), skipping binary files (NUL byte detection).
     - Passive frontmatter parsing: simple line-based YAML-frontmatter key parser (`---` fences, extracting scalar `name` and `description` only — zero code execution, zero external unsafe YAML loaders), falling back gracefully to directory name + warning note if malformed.
     - Provider compatibility mapping (server-owned canonical map):
       - `AGENTS.md`: `["codex", "agy", "cursor", "grok"]`
       - `CLAUDE.md`: `["claude-code"]`
       - `.agents/rules/*.md`: `["agy", "grok"]`
       - `.cursor/rules/*.mdc`: `["cursor"]`
       - `.agents/skills/*/SKILL.md`: `["codex", "agy", "cursor", "grok"]`
       - `.claude/skills/*/SKILL.md`: `["claude-code"]`
       - `.grok/skills/*/SKILL.md`: `["grok"]`
- **Rationale**:
  - Codebase research revealed two critical security gotchas: `assertWorkspacePathBelongsToOrganization` is lexical only (does not resolve symlinks), and `SandboxExecutionBarrier.assertPathAllowed(path, "read")` only checks `forbiddenPaths` (not `allowedRoots`). Combining `lstat` + `realpathSync.native` + explicit canonical-root prefix check + `assertPathAllowed(..., "read")` + org/confinement check closes both gaps completely.
  - Grouping results by repository working copy (`repositoryId`, `repositoryName`, `branch`, `availability`) matches `WorkspaceDashboardPage`'s multi-repo architecture cleanly.
- **Alternatives considered**:
  - *Scanning only `primaryWorkspacePath`*: Rejected because Studio Workspaces hold multiple repository working copies (`WorkspaceRepositoryMembership[]`), so scanning only one repo would silently drop instructions in sibling repositories.
  - *Using `js-yaml` or full YAML parser*: Rejected because a bounded passive scalar frontmatter parser for `name`/`description` eliminates parser attack surface and external dependencies.

---

## R-05: Secret Redaction, Runtime Provenance Events, and Replay Projection Safety

- **Decision**:
  1. Strengthen `sanitizePreviewText` in `packages/types/src/agentContextPreview.ts` to cover PEM private keys (`-----BEGIN ... PRIVATE KEY-----`), `Basic ...`, `AKIA...`, `gh[pousr]_*`, and `xox[baprs]-*` in addition to existing patterns, and apply it consistently to workspace discovery excerpts, bounded file reads, injected `AGENTS.md`, `read_skill` outputs, and context previews.
  2. Introduce explicit `RunEventType` `"agent.context_resolved"` across `packages/types/src/index.ts`, `src/agents/runtime/types.ts`, `src/agents/runtime/mapAgentExecutionEvent.ts`, and `apps/web/src/lib/readableAgentText.ts`, emitted right after `node.started` / context assembly (before model execution) with `nodeId` and `agentId`.
  3. Design the `"agent.context_resolved"` payload carefully to satisfy BOTH `langGraphEventAdapter.ts` (`isSensitiveKey` redaction) AND `runCanvasProjection.ts` (`streamText` extraction):
     - Use `byteSize` and `tokenCount` (NOT `estimatedTokens` / `catalogTokens` — which `isSensitiveKey` would silently replace with `"[redacted]"`!).
     - NEVER place metadata in top-level `content`, `text`, `output`, `delta`, or `chunk` fields (which `buildNodeExecutionView` / `buildAttemptView` concatenate into `streamText`).
  4. Extract provenance (`contextProvenance`) and invoked `read_skill` entries (`invokedSkills`) in **both** `buildNodeExecutionView` and `buildAttemptView` in `apps/web/src/lib/runCanvasProjection.ts` and expose them on both `NodeExecutionView` and `NodeExecutionAttemptView` in `apps/web/src/components/workflow/live/liveCanvas.types.ts`.
- **Rationale**:
  - Directly prevents two silent data-corruption bugs discovered during research (`isSensitiveKey` redacting `*Tokens` keys and `runCanvasProjection` concatenating top-level text fields into `streamText`).
  - Emitting `"agent.context_resolved"` between `node.started` and `node.completed` guarantees `partitionNodeAttempts` and `buildRunReplayIndex` associate provenance with the exact attempt in both live runs and time-travel replay without modifying `studio_run_events` schema.
- **Alternatives considered**:
  - *Piggybacking provenance onto a `"log"` event*: Works, but a first-class `"agent.context_resolved"` event gives clean type safety across server, replay, and UI timeline formatting (`readableAgentText.ts`) while keeping `isCanvasProjectionEvent` lightweight.

---

## R-06: Web UI Architecture, BFF Routing, Offline Context Preview, and Testing Harness

- **Decision**:
  1. **BFF Routing**:
     - Skills CRUD (`/studio/skills`, `/studio/skills/:skillId`) flows automatically through the existing catch-all proxy `/api/o/[orgSlug]/execution/studio/skills*` via `executionApiBase()` in `apps/web/src/services/workflowService.ts` — no duplicate Next.js route files needed.
     - Workspace instructions (`/studio/workspaces/:workspaceId/instructions` and `/studio/workspaces/:workspaceId/instructions/file`) are exposed both through `apps/server` (`/studio/workspaces/:workspaceId/instructions*`, usable via `executionApiBase()` from `AgentContextPreviewDrawer`) AND dedicated BFF routes (`apps/web/src/app/api/workspaces/[workspaceId]/instructions/route.ts` and `.../file/route.ts` with 2-line `/api/o/[orgSlug]/workspaces/[workspaceId]/instructions/...` re-exports) matching `WorkspaceDashboardPage`'s `scopedApiPath("/api/workspaces/...")` convention.
     - Agent-scoped workspace discovery (`GET /studio/agents/:agentId/workspace-instructions`) flows automatically via `executionApiBase()`.
  2. **Pure Offline Layer 1 & Layer 2 Preview + Optional Layer 3 Merge**:
     - Extend `BuildAgentContextPreviewInput` with optional `skills?: SkillRecord[]` and optional `workspaceInstructions?: WorkspaceInstructionDiscoveryResult | null` (plus `workspaceBindingStatus?: "bound" | "runtime_bound" | "unbound" | "offline"`).
     - `buildAgentContextPreview` remains 100% pure, synchronous, and offline-capable for Layer 1 (`base_system_prompt`) and Layer 2 (`available_skills`, priority `97`). When `workspaceInstructions` is supplied by `AgentContextPreviewDrawer`'s server fetch (triggered lazily only when expanded and a workspace/agent root is statically resolvable), Layer 3 (`workspace_instructions`, priority `98`) renders discovered files, provenance badges, and exact injected vs informational size estimates; when offline or runtime-bound/unbound, it degrades cleanly with a non-blocking status note and zero fabricated tokens.
  3. **Clean UI Integration Without Tab Bloat**:
     - `AppSidebar.tsx`: add `Skills` under `Studio` group (`/org/skills`) alongside `Tools & MCP` (`/org/tools`).
     - `AgentDetail.tsx`: keep existing 9 tabs unchanged; render a clean `<AgentSkillsPanel>` inside the existing `"Tools"` tab (alongside `<AgentToolsPanel>`, making it a unified Tools & Skills capabilities tab) and relabel `systemPrompt` in `"Configuration"` as `"Base Role Prompt"` with 3-layer helper text.
     - `InlineAgentDrawer.tsx`: update all 5 explicit field mappings (`InlineAgentDraft`, `draftFromAgent`, `emptyDraft`, `draftAsRecord`, `handleSave`), pass `skills` from `WorkflowEditor.tsx`, render `<AgentSkillsPanel>` below `<AgentToolsPanel>`, and update the Base Role Prompt hint.
     - `WorkflowNodes.tsx`: keep `agentSkills?: SkillRecord[]` and `workspaceInstructionsInScope?: boolean` optional on `WorkflowNodeData` so `RunExecutionGraph.tsx` stays backward-compatible.
  4. **Testing Harness**:
     - Use the repository's existing Jest + `ts-jest` (`pnpm test --runInBand`) and `/** @jest-environment jsdom */` + `tests/renderUi.tsx` (`renderUi`, `setInputValue`, `setSelectValue`) pattern for all React UI tests (NOT `@testing-library/react`, which is not installed).
- **Rationale**:
  - Aligns 100% with verified repository conventions (`AppSidebar`, `AgentDetail`, `InlineAgentDrawer`, `WorkspaceDashboardPage`, `useWorkflowStore`, `tests/renderUi.tsx`), avoids unnecessary dependencies, and preserves backward compatibility with existing tests and `RunExecutionGraph`.
- **Alternatives considered**:
  - *Adding `@testing-library/react` as a new dependency*: Rejected to keep dependency surface unchanged and stay consistent with all existing UI tests in `tests/*.test.tsx`.
  - *Adding a 10th top-level tab in `AgentDetail.tsx`*: Rejected per user principle ("do not add clutter or extra tabs to `AgentDetail.tsx` unless necessary").
