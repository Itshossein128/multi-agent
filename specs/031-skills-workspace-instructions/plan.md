# Implementation Plan: First-Class Skills and Workspace Instructions (`AGENTS.md`)

**Branch**: `031-skills-workspace-instructions` | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/031-skills-workspace-instructions/spec.md`

---

## Summary

Implement first-class **Skills** (Layer 2) and **Workspace Instructions (`AGENTS.md`)** (Layer 3) across Multi-Agent Studio while keeping Layer 1 (`AgentRecord.systemPrompt`, labeled "Base Role Prompt") strictly focused on role/persona identity.

The technical approach delivers honest runtime provenance with zero double-injection and fail-closed security boundaries across four phases:
1. **Shared Domain Contracts (`packages/types`)**: Add `SkillRecord`, `WorkspaceInstructionFile`, `InstructionProvenanceStatus`, `validateSkill` (including `assertNoCredentials`), `AgentRecord.skills`, `AgentNodeConfig.activeSkills` / `includeWorkspaceInstructions`, step config resolution (including API `Auto` mode activating ReAct when enabled skills exist even if `activeTools: []`), and pure offline-capable Layer 1/2 `AgentContextPreview` with optional Layer 3 merge.
2. **Persistence, Server API & Sandboxed Discovery (`infrastructure/studio`, `src/studio`, `apps/server`)**: Add migration `034_studio_skills.sql` (registered in `migrate.ts`) with canonical tenant RLS (`studio_current_tenant_id()`, `ENABLE`/`FORCE ROW LEVEL SECURITY`, `studio_app`/`studio_worker` grants, `studio_fence_tenant_insert()`) plus `studio_runs.skills_snapshot`, wire organization deletion cleanup, expose RBAC-enforced Skills CRUD routes, and add server-side multi-repository workspace + sandboxed agent-root instruction discovery and bounded file reading.
3. **Runtime Execution & Provenance (`src/agents/runtime`, `src/tools`, `apps/server/src/compiler`, `apps/server/src/runtime`)**: Add `workspace_instructions` (P98) and `skill_catalog` (P97) to `DefaultContextAssembler`, bind a dedicated server-owned, read-only, approval-free built-in `read_skill` tool exclusively for API ReAct/Auto runs (counting toward `maxToolSteps` and failing closed against run-snapshotted authorized skills), guarantee zero CLI double-injection and zero v1 CLI/local Studio-skill injection, resolve workspace binding deterministically (`run/task -> workflow/node -> agent workspaceRoot -> unbound`), and emit redaction-safe `agent.context_resolved` and `read_skill` `tool.*` provenance events.
4. **Web UI, BFF & Tests (`apps/web`, `tests`)**: Add the Skills Registry (`/org/skills`), attach skills inside Agent Detail (under the existing `Tools` tab without tab bloat) and `InlineAgentDrawer`, add the read-only multi-repo `"Discovered Instructions & Repo Skills"` card on Workspace Detail, update `AgentContextPreviewDrawer` (offline Layer 1/2 + merged/degraded Layer 3), add canvas Skill chips + `AGENTS.md` badge (`WorkflowNodes`), add step-local `Active Skills` and `Include Workspace AGENTS.md` controls (`NodeForms`), and add `"Active Instructions & Skills"` to `NodeExecutionInspector` (live + replay).

Design details are documented in [research.md](./research.md), [data-model.md](./data-model.md), [contracts/skills-and-instructions-api.md](./contracts/skills-and-instructions-api.md), [contracts/runtime-and-events.md](./contracts/runtime-and-events.md), and [quickstart.md](./quickstart.md).

---

## Technical Context

**Language/Version**: TypeScript 5.x on Node.js 20+ (pnpm `10.17.0` monorepo)

**Primary Dependencies**: Hono (execution server API in `apps/server`), Next.js 16 + React 19 + TanStack Query + Zustand + Tailwind CSS (control plane in `apps/web`), `pg` (PostgreSQL driver), LangGraph / internal `AgentRuntime` + `ToolRuntime` (`src/`)

**Storage**: PostgreSQL (`infrastructure/studio/migrations/034_studio_skills.sql` + `PostgresStudioStore` + `PostgresRunStore`) with mirrored `InMemoryStudioStore` / `InMemoryRunStore` for local/test execution; read-only local disk scanning for workspace working copies under `STUDIO_WORKSPACE_STORAGE_ROOT` and sandboxed `executionPolicy.workspaceRoot`

**Testing**: Jest + `ts-jest` (`pnpm test --runInBand`), `tsc -p tsconfig.test.json` (`pnpm typecheck:tests`), `jsdom` React component tests using `tests/renderUi.tsx` (`renderUi`, `setInputValue`, `setSelectValue`; `@testing-library/react` is not installed), plus `pnpm --filter server build` and `pnpm --filter web build`

**Target Platform**: Cross-platform Node.js server (Linux Docker / Windows dev host) + modern web browsers

**Project Type**: pnpm monorepo (`packages/types`, `src/`, `apps/server`, `apps/web`, `infrastructure/`, `tests/`)

**Performance Goals**: Bounded workspace discovery completing well within interactive page loads (max depth `4`, max `64` files, max `64 KB` per file read, `1 KB` preview excerpts); compact API skill catalog reduces initial skill prompt payload by ≥ 80% vs full playbook inlining; Effective Context Preview Layer 1/2 computes synchronously offline

**Constraints**: Server-authoritative execution, tenancy, and filesystem access; strict `ENABLE` + `FORCE ROW LEVEL SECURITY` via `studio_current_tenant_id()`; canonical symlink & traversal rejection (`realpathSync.native` + `lstat` + workspace storage org check / `SandboxExecutionBarrier`); secret detection (`assertNoCredentials`) and strengthened secret redaction (`sanitizePreviewText` + `langGraphEventAdapter.redact`); zero double-injection on CLI agents; backward compatibility for all existing agents, workflows, and runs

**Scale/Scope**: Multi-tenant organizations, multi-repository Studio Workspaces, up to 64 KB per Studio skill (description ≤ 300 chars), aggregate 32 KB cap on Studio-injected `AGENTS.md` content, 64 KB event payload cap (`RUN_EVENT_MAX_PAYLOAD_BYTES`)

---

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

Note: `.specify/memory/constitution.md` currently contains unfilled placeholder template text; therefore governance gates are evaluated against the project's canonical policies in root `AGENTS.md`, `docs/implementation-gaps.md`, and the non-negotiable invariants in [spec.md](./spec.md):

| Gate | Pre-Phase 0 Status | Post-Phase 1 Design Verification |
| --- | --- | --- |
| **3-Layer Separation** (Layer 1 Base Role Prompt, Layer 2 Skills Registry, Layer 3 Disk/Git Workspace) | PASS | PASS — `SkillRecord` is stored in `studio_skills`; Layer 3 remains read-only on disk (`WorkspaceInstructionDiscoveryService`); `AgentDetail` labels `systemPrompt` as "Base Role Prompt" without adding a file IDE or extra tabs. |
| **Server-Side Authority & Fail-Closed Sandbox** (No browser-trusted paths, ownership, or permissions) | PASS | PASS — All discovery/file reads occur server-side using `studioStore` ownership checks, `realpathSync.native` + `lstat` symlink escape rejection, `assertWorkspacePathBelongsToOrganization`, and `SandboxExecutionBarrier.assertWorkspaceConfinement` + `assertPathAllowed(..., "read")`; bounded file endpoint restricts paths to exact v1 instruction/rule/skill patterns only. |
| **Zero Secret Leakage** (`assertNoCredentials` + redaction before preview/events/logs) | PASS | PASS — `validateSkill` runs `assertNoCredentials`; `sanitizePreviewText` is strengthened (PEM keys, `Basic`, `AKIA`, `gh*`, `xox*`) and applied to excerpts, bounded reads, injected `AGENTS.md`, `read_skill` outputs, and previews; `agent.context_resolved` uses redaction-safe keys (`byteSize`, `tokenCount`). |
| **Multi-Tenant RLS & Org Deletion Cleanup** | PASS | PASS — `034_studio_skills.sql` uses canonical `studio_current_tenant_id()`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, `GRANT` to `studio_app`/`studio_worker`, `studio_fence_tenant_insert()` trigger, is registered in `migrate.ts`, and is wired into both `PostgresStudioStore.purgeOrganizationData` and `InMemoryStudioStore.purgeOrganizationData`. |
| **Honest Runtime Provenance & Zero Double-Injection** | PASS | PASS — CLI `CliAgentExecutor` explicitly skips `workspace_instructions` & `skill_catalog` and never receives `read_skill` in `resolvedTools` (preventing Codex MCP bridge leakage); `local` and explicit `single_turn` API steps report `not_loaded_by_backend`; API `Auto`/ReAct uses compact catalog + fail-closed read-only `read_skill`; run `skills_snapshot` preserves in-flight immutability. |
| **Backward Compatibility & Verification Gates** | PASS | PASS — All new fields (`AgentRecord.skills`, `AgentNodeConfig.activeSkills`, `includeWorkspaceInstructions`, `studio_runs.skills_snapshot`, `WorkflowNodeData.agentSkills`, `validateWorkflow(..., skills = [])`) are optional with safe defaults; tests follow repo's Jest + `tests/renderUi.tsx` stack. |

No constitution violations; Complexity Tracking table is not required.

---

## Project Structure

### Documentation (this feature)

```text
specs/031-skills-workspace-instructions/
├── plan.md                                 # This file (/speckit-plan output)
├── research.md                             # Phase 0 architecture & gotcha decisions
├── data-model.md                           # Phase 1 domain types, SQL migration & store rules
├── quickstart.md                           # Phase 1 runnable validation & test guide
├── checklists/
│   └── requirements.md                     # Spec quality validation checklist (16/16 passing)
└── contracts/
    ├── skills-and-instructions-api.md      # Phase 1 REST & BFF API contracts + RBAC
    └── runtime-and-events.md               # Phase 1 read_skill, context assembly & event contracts
```

### Source Code (repository root)

```text
packages/types/src/
├── skillConfiguration.ts                   # NEW: SkillRecord, WorkspaceInstructionFile, InstructionProvenanceStatus, validateSkill, compact catalog builder
├── index.ts                                # MODIFY: export skillConfiguration; extend AgentRecord.skills, AgentNodeConfig.activeSkills/includeWorkspaceInstructions/workspaceId, RunEventType ("agent.context_resolved"), migrateAgentRecord, createNode, referencesSkill/removeSkillReferences
├── agentConfiguration.ts                   # MODIFY: validate AgentRecord.skills in validateAgent
├── agentStepConfig.ts                      # MODIFY: resolve activeSkills, skillDeliveryMode, readSkillEnabled, includeWorkspaceInstructions, API Auto->ReAct promotion with skills, INVALID_AGENT_NODE_ACTIVE_SKILLS
└── agentContextPreview.ts                  # MODIFY: strengthen sanitizePreviewText; add workspace_instructions (P98) & available_skills (P97) sections, provenance badges, offline Layer 1/2 + merged/degraded Layer 3, accurate injected vs informational token accounting

infrastructure/studio/migrations/
└── 034_studio_skills.sql                   # NEW: studio_skills table (canonical RLS, FORCE RLS, grants, tenant_slug unique, deletion fence trigger) + studio_runs.skills_snapshot column

src/
├── studio/
│   ├── contracts.ts                        # MODIFY: StudioStore skill CRUD methods
│   └── infrastructure/
│       ├── migrate.ts                      # MODIFY: register "034_studio_skills.sql" in hardcoded names array
│       ├── postgres-studio-store.ts        # MODIFY: implement skill CRUD + purgeOrganizationData cleanup
│       └── in-memory-studio-store.ts       # MODIFY: implement skill CRUD, transactionState(), unique slug guard, purgeOrganizationData cleanup
├── tools/
│   ├── studioToolCatalog.ts                # MODIFY: reserve "read_skill" call name & define studio:read_skill read-only descriptor
│   ├── studioToolContracts.ts              # MODIFY: optional step-scoped authorizedSkills context / built-in skill reader adapter interface
│   └── toolRuntime.ts                      # MODIFY: invoke built-in read-only skill reader cleanly (fail-closed, zero human approval)
└── agents/runtime/
    ├── types.ts                            # MODIFY: add "agent.context_resolved" event type + skill/workspace context fields on AgentExecutionInput
    ├── mapAgentExecutionEvent.ts           # MODIFY: allowlist "agent.context_resolved"
    ├── contextAssembler.ts                 # MODIFY: add ContextSource "workspace_instructions" (P98) & "skill_catalog" (P97) + exhaustive source diagnostics
    ├── reactSettings.ts                    # MODIFY: align Auto mode derivation when read_skill is active on API agents
    ├── agentRuntime.ts                     # MODIFY: resolve model context window; assemble workspace_instructions & skill_catalog cleanly; emit agent.context_resolved
    ├── apiAgentExecutor.ts                 # MODIFY: serialize workspace_instructions/skill_catalog after system; bind read_skill for API ReAct/Auto; emit sanitized skill slug/version on tool.* events
    ├── cliAgentExecutor.ts                 # MODIFY: defense-in-depth exclusion of workspace_instructions & skill_catalog; never pass read_skill into resolvedTools / Codex MCP bridge
    └── localAgentExecutor.ts               # MODIFY: consume optional bounded workspace_instructions from assembledContext when opted in; never load skills or ReAct tools

apps/server/src/
├── api/studio/
│   ├── skillService.ts                     # NEW: StudioSkillService (CRUD, usage lookup, version bump, credential check, transactional removeReferences delete)
│   ├── skillRoutes.ts                      # NEW: Hono routes GET/POST /skills, GET/PATCH/DELETE /skills/:skillId with defensive resources.write checks
│   ├── workspaceInstructionRoutes.ts       # NEW: GET /workspaces/:workspaceId/instructions, GET /workspaces/:workspaceId/instructions/file, GET /agents/:agentId/workspace-instructions
│   └── agentRoutes.ts                      # MODIFY: wire agent-scoped workspace-instructions route (registered before /:id conflicts if needed)
├── api/studio.ts                           # MODIFY: mount skillRoutes and workspaceInstructionRoutes
├── studio/
│   └── workspaceInstructionDiscoveryService.ts # NEW: multi-repo workspace storage + sandboxed agent_root discovery, symlink/traversal rejection, passive frontmatter parser, bounded read, redaction, provider map
├── compiler/
│   ├── workflowCompiler.ts                 # MODIFY: resolve step skills from snapshot, resolve workspace binding precedence (task/run -> workflow/node -> agent root -> unbound), pass authorizedSkills & workspaceInstructions into runtime, emit provenance
│   ├── nodeValidators.ts                   # MODIFY: pass registrySkills to validateAgentNodeStepConfig
│   └── subgraphRunner.ts                   # MODIFY: forward skillsSnapshot into nested subgraphs
├── runtime/
│   ├── store/contracts.ts                  # MODIFY: add skillsSnapshot? to RunCreateRequest & RunEntry
│   ├── store/inMemoryRunStore.ts           # MODIFY: clone & store skillsSnapshot
│   ├── store/postgresRunStore.ts           # MODIFY: persist & hydrate studio_runs.skills_snapshot
│   ├── runExecutor.ts                      # MODIFY: accept & store skillsSnapshot
│   ├── approvalManager.ts                  # MODIFY: preserve skillsSnapshot in PausedContext
│   └── graphRunner.ts                      # MODIFY: forward skillsSnapshot on start & approval resume
├── api/runs/runApiService.ts               # MODIFY: snapshot organization skills on startRun / retry / fork
├── api/studio/taskService.ts               # MODIFY: snapshot organization skills on task start
├── triggers/triggerOutboxProcessor.ts      # MODIFY: snapshot organization skills on trigger run start
└── api/studio/stepTrialService.ts          # MODIFY: load organization skills & resolve workspace precedence for step playground trials

apps/web/src/
├── app/
│   ├── api/workspaces/[workspaceId]/instructions/
│   │   ├── route.ts                        # NEW: canonical BFF GET /api/workspaces/:workspaceId/instructions
│   │   └── file/route.ts                   # NEW: canonical BFF GET /api/workspaces/:workspaceId/instructions/file
│   ├── api/o/[orgSlug]/workspaces/[workspaceId]/instructions/
│   │   ├── route.ts                        # NEW: 2-line org-scoped re-export
│   │   └── file/route.ts                   # NEW: 2-line org-scoped re-export
│   └── (authenticated)/o/[orgSlug]/
│       ├── org/skills/
│       │   ├── page.tsx                    # NEW: Skills Registry list/create page (matching /org/tools UX)
│       │   └── [skillId]/page.tsx          # NEW: Skill Detail server wrapper
│       └── workspaces/[workspaceId]/page.tsx # MODIFY: add read-only "Discovered Instructions & Repo Skills" multi-repo card
├── components/
│   ├── layout/AppSidebar.tsx               # MODIFY: add "Skills" (/org/skills) under Studio navigation group
│   ├── skills/
│   │   ├── SkillDetail.tsx                 # NEW: Skill edit/enable/disable/usage/delete view
│   │   └── AgentSkillsPanel.tsx            # NEW: reusable attach/detach skills panel (shared by AgentDetail & InlineAgentDrawer)
│   ├── workspaces/
│   │   └── WorkspaceInstructionsCard.tsx   # NEW: read-only multi-repo discovered instructions & repo skills card with expandable redacted preview
│   ├── agents/AgentDetail.tsx              # MODIFY: render AgentSkillsPanel inside Tools tab (no extra tab); relabel systemPrompt to "Base Role Prompt" with 3-layer hint
│   └── workflow/
│       ├── InlineAgentDrawer.tsx           # MODIFY: wire skills across all 5 explicit field mappings + render AgentSkillsPanel + Base Role Prompt hint
│       ├── WorkflowEditor.tsx              # MODIFY: pass skills from store into InlineAgentDrawer
│       ├── FlowCanvas.tsx                  # MODIFY: pass optional agentSkills & workspaceInstructionsInScope into Agent node data
│       ├── nodes/WorkflowNodes.tsx         # MODIFY: add buildAgentSkillChips (max 4 + overflow) & subtle AGENTS.md badge
│       ├── properties/NodeForms.tsx        # MODIFY: add step-local Active Skills (Inherit/None/Subset) & Include Workspace AGENTS.md toggle
│       ├── properties/AgentContextPreviewDrawer.tsx # MODIFY: pass skills; lazily fetch optional Layer 3 discovery with offline/runtime-bound degradation; render provenance badges
│       └── live/
│           ├── liveCanvas.types.ts         # MODIFY: add contextProvenance & invokedSkills to NodeExecutionView and NodeExecutionAttemptView
│           └── NodeExecutionInspector.tsx  # MODIFY: render compact "Active Instructions & Skills" section (live & replay)
├── hooks/
│   └── useSkillDetail.ts                   # NEW: React Query detail/mutation hook (mirroring useToolDetail.ts)
├── lib/
│   ├── projectsWorkspaces.ts               # MODIFY: add getWorkspaceInstructions & getWorkspaceInstructionFile BFF helpers
│   ├── workflow/validation.ts              # MODIFY: accept optional skills: SkillRecord[] = [] and pass to validateAgentNodeStepConfig
│   ├── runCanvasProjection.ts              # MODIFY: dual-extract agent.context_resolved & read_skill tool.* into BOTH buildNodeExecutionView and buildAttemptView
│   └── readableAgentText.ts                # MODIFY: format "agent.context_resolved" & read_skill labels cleanly for timeline
├── services/
│   └── workflowService.ts                  # MODIFY: add listSkills/getSkill/createSkill/updateSkill/deleteSkill & getAgentWorkspaceInstructions; include skills in CreateAgentInput
└── store/
    └── useWorkflowStore.ts                 # MODIFY: load & store skills alongside agents/tools; pass skills to validateWorkflow

tests/
├── skillConfiguration.test.ts              # NEW: SkillRecord validation, credential rejection, migrateAgentRecord, activeSkills resolution, Auto->ReAct, AgentContextPreview provenance & token budgets
├── studioSkillsPersistence.test.ts         # NEW: Skill CRUD, RBAC (viewer/member/admin/owner), system protection, reference-checked delete, tenant isolation, org purge cleanup, migration/RLS SQL verification
├── workspaceInstructionDiscovery.test.ts   # NEW: Multi-repo & agent-root discovery, exact v1 patterns, frontmatter parsing, path traversal & escaping symlink rejection, caps, secret redaction
├── skillsRuntimeExecution.test.ts          # NEW: API Auto+activeTools:[] read_skill ReAct execution, approval-free + maxToolSteps counting, fail-closed cross-tenant/subset read_skill, workspace binding precedence, CLI zero double-injection + Codex MCP exclusion, local/single_turn not_loaded_by_backend, mid-run snapshot immutability
└── skillsWorkspaceUi.test.tsx              # NEW (jsdom + tests/renderUi.tsx): AgentContextPreviewDrawer offline/degraded & badges, WorkflowNodes skill chips & AGENTS.md badge, NodeForms step-local isolation, WorkspaceInstructionsCard multi-repo display, NodeExecutionInspector live & replay provenance
```

**Structure Decision**: Reuse the existing pnpm monorepo layout verbatim (`packages/types` for shared contracts and pure builders, `src/` for shared store/runtime/tool engines, `apps/server` for Hono routes, compiler, and workspace discovery, `apps/web` for Next.js UI & BFF, `infrastructure/studio/migrations` for PostgreSQL DDL, and `tests/` for Jest unit/integration/jsdom-UI suites). No new workspace packages or external runtime dependencies are required.

---

## Phased Implementation Architecture

### Phase 1: Shared Domain Contracts (`packages/types`)
- Implement `packages/types/src/skillConfiguration.ts` with `SkillRecord`, `WorkspaceInstructionFile`, `WorkspaceRepositoryInstructionsGroup`, `WorkspaceInstructionDiscoveryResult`, `InstructionProvenanceStatus`, `validateSkill` (`assertNoCredentials` + bounds), and `formatSkillCatalogSummary`.
- Extend `AgentRecord` (`skills?: string[]`), `migrateAgentRecord` (default `[]`), `validateAgent`, `AgentNodeConfig` (`activeSkills?`, `includeWorkspaceInstructions?`, `workspaceId?`), `createNode`, `RunEventType` (`"agent.context_resolved"`), and `referencesSkill` / `removeSkillReferences`.
- Extend `packages/types/src/agentStepConfig.ts` to resolve `skillIds`/`skills`/`skillDeliveryMode`/`readSkillEnabled`/`includeWorkspaceInstructions`, emit `INVALID_AGENT_NODE_ACTIVE_SKILLS` / `INVALID_AGENT_NODE_WORKSPACE_INSTRUCTIONS`, and promote API `Auto` mode (`executionMode === undefined`) to `"react"` whenever enabled `skillIds.length > 0` (even when `activeTools: []`).
- Strengthen `sanitizePreviewText` and extend `packages/types/src/agentContextPreview.ts` with `"workspace_instructions"` (P98) and `"available_skills"` (P97) sections, provenance badges, accurate injected-only token accounting, pure offline Layer 1/2 computation, and clean Layer 3 merge/degradation.

### Phase 2: Persistence, Server API & Sandboxed Discovery (`infrastructure/studio`, `src/studio`, `apps/server`)
- Author `infrastructure/studio/migrations/034_studio_skills.sql` (canonical RLS, `FORCE ROW LEVEL SECURITY`, grants, `studio_fence_tenant_insert`, `studio_runs.skills_snapshot`) and register it in `src/studio/infrastructure/migrate.ts`.
- Implement `StudioStore` skill CRUD + org purge cleanup in both `PostgresStudioStore` and `InMemoryStudioStore` (including `transactionState()`).
- Build `StudioSkillService` and `skillRoutes` (`/studio/skills`, `/studio/skills/:skillId`) with RBAC (`viewer` read-only, `member`+ write), version auto-increment on content edits, usage lookup, and atomic `removeReferences` deletion.
- Build `WorkspaceInstructionDiscoveryService` and `workspaceInstructionRoutes` (`/studio/workspaces/:workspaceId/instructions`, `/studio/workspaces/:workspaceId/instructions/file`, `/studio/agents/:agentId/workspace-instructions`) enforcing canonical symlink/traversal rejection, organization workspace storage confinement (multi-repo grouping), `SandboxExecutionBarrier.assertWorkspaceConfinement` (agent roots), exact v1 file patterns, passive frontmatter parsing, caps, and secret redaction.

### Phase 3: Runtime Execution & Provenance (`src/agents/runtime`, `src/tools`, `apps/server/src/compiler`, `apps/server/src/runtime`)
- Propagate `skillsSnapshot` across run creation, `RunEntry`, `PostgresRunStore` / `InMemoryRunStore`, `PausedContext` / `ApprovalManager`, `GraphRunner`, `SubgraphRunner`, `RunApiService`, `TaskService`, `TriggerOutboxProcessor`, and `StepTrialService`.
- Add `"workspace_instructions"` (P98) and `"skill_catalog"` (P97) to `DefaultContextAssembler` and resolve model context window in `AgentRuntime.execute`.
- Implement built-in read-only `studio:read_skill` (`impact: "read-only"`, `requiresApproval: false`, reserved name `"read_skill"`), wired exclusively for API ReAct/Auto steps against the step's authorized snapshotted skills, failing closed with `RESOURCE_UNAVAILABLE`, counting toward `maxToolSteps`, and emitting sanitized `tool.*` skill metadata.
- Implement server-side step workspace binding precedence (`run/task -> workflow/node -> agent executionPolicy.workspaceRoot -> unbound`) inside `workflowCompiler.ts` and `StepTrialService`.
- Enforce zero double-injection on `CliAgentExecutor` (defense-in-depth skipping of `workspace_instructions` & `skill_catalog`, never passing `read_skill` into `resolvedTools` or Codex MCP bridge); update `LocalAgentExecutor` to optionally consume `workspace_instructions` while keeping skills `not_loaded_by_backend`.
- Emit redaction-safe, `streamText`-safe `agent.context_resolved` once per attempt after `node.started`.

### Phase 4: Web UI, BFF & Verification (`apps/web`, `tests`)
- Add BFF routes + org-scoped re-exports for `/api/workspaces/[workspaceId]/instructions` and `.../file`; add skills client methods to `workflowService.ts` and load `skills` in `useWorkflowStore.ts`.
- Add `/org/skills` sidebar link, Skills Registry list/detail views (`SkillDetail`, `useSkillDetail`), and reusable `AgentSkillsPanel` integrated inside `AgentDetail` (under `Tools` tab, keeping 9 tabs) and `InlineAgentDrawer` (all 5 draft/save mappings), relabeling `systemPrompt` to `"Base Role Prompt"` with 3-layer guidance.
- Add read-only `WorkspaceInstructionsCard` to `WorkspaceDashboardPage`.
- Update `WorkflowNodes` (`buildAgentSkillChips` + subtle `AGENTS.md` badge), `NodeForms` (step-local `Active Skills` selector + `Include Workspace AGENTS.md` toggle), and `AgentContextPreviewDrawer` (offline Layer 1/2 + lazy Layer 3 fetch/degradation + provenance badges).
- Update `runCanvasProjection.ts` (dual extraction in both `buildNodeExecutionView` and `buildAttemptView`), `liveCanvas.types.ts`, `readableAgentText.ts`, and `NodeExecutionInspector.tsx` (`"Active Instructions & Skills"` section for live + replay).
- Write all 5 test suites under `tests/` (including `jsdom` UI tests with `tests/renderUi.tsx`), then verify with `pnpm test --runInBand`, `pnpm typecheck:tests`, `pnpm --filter server build`, `pnpm --filter web build`, and `graphify update .`.
