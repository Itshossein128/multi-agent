# Quickstart & End-to-End Validation Guide

**Feature**: `031-skills-workspace-instructions`  
**Spec**: [spec.md](./spec.md) | **Data Model**: [data-model.md](./data-model.md) | **Contracts**: [API](./contracts/skills-and-instructions-api.md), [Runtime & Events](./contracts/runtime-and-events.md)

Use this guide to validate all four phases end-to-end after implementation.

---

## 1. Prerequisites & Local Environment Setup

```bash
pnpm install --frozen-lockfile
pnpm db:dev:up
pnpm db:migrate
```

Verify that `034_studio_skills.sql` ran cleanly (creating `studio_skills` with `ENABLE` + `FORCE ROW LEVEL SECURITY` and adding `studio_runs.skills_snapshot`).

Start Studio locally:

```bash
pnpm dev
```

---

## 2. Automated Verification Gate

Run all automated suites, type checks, production builds, and knowledge-graph refresh:

```bash
pnpm test --runInBand
pnpm typecheck:tests
pnpm --filter server build
pnpm --filter web build
graphify update .
```

### Required Automated Coverage Areas
1. **Domain & Step Config (`packages/types`)**:
   - `validateSkill` field limits (description ≤ 300 chars, instructions ≤ 64 KB, slug pattern, `assertNoCredentials`).
   - `migrateAgentRecord` backward compatibility (`skills` defaults to `[]`).
   - `resolveEffectiveAgentStepConfig` for `activeSkills` (`undefined` = inherit, `[]` = none, subset = valid, out-of-base-agent = rejected), `Auto` mode activating ReAct for API agents with ≥1 enabled skill even when `activeTools: []`, and `local` / `cli` / explicit `single_turn` marking skills `not_loaded_by_backend`.
   - `buildAgentContextPreview` token accounting and provenance badges across `api`, `local`, and `cli` backends, including pure offline Layer 1/2 rendering with runtime-bound/offline Layer 3 degradation.
2. **Persistence, RLS & Org Cleanup (`apps/server`, `src/studio`)**:
   - Multi-tenant isolation across organizations (`InMemoryStudioStore` and `PostgresStudioStore` under `ORG_RLS=enforce`).
   - Role authorization (`viewer` read-only 403 on mutations; `member`/`admin`/`owner` read/write; system skills immutable).
   - Reference-checked deletion (`409` without `removeReferences=true`; atomic cleanup across agents & workflows with `removeReferences=true`).
   - Organization deletion purge removes all `studio_skills` rows for the purged tenant.
3. **Sandboxed Multi-Repo Workspace Discovery (`apps/server`)**:
   - Discovers `AGENTS.md`, `CLAUDE.md`, `.agents/rules/*.md`, `.cursor/rules/*.mdc`, `.agents/skills/*/SKILL.md`, `.claude/skills/*/SKILL.md`, `.grok/skills/*/SKILL.md` grouped per repository working copy.
   - Rejects `../` traversal, escaping symlinks, forbidden host paths, non-instruction files (e.g., `.env`), and cross-tenant workspace IDs.
   - Enforces depth/file/byte caps and redacts secrets in excerpts and bounded reads.
4. **Runtime Execution & Provenance (`src/agents/runtime`, `apps/server/src/compiler`)**:
   - API agent in `Auto` mode with `activeTools: []` and active skills enters ReAct, receives compact catalog only (not full body), executes read-only `read_skill` without approval gates, counts toward `maxToolSteps`, and fails closed on out-of-subset/disabled/cross-tenant slugs.
   - API agent `includeWorkspaceInstructions: false` vs `true` follows workspace precedence (task/run -> workflow/node -> agent root -> unbound) and injects bounded redacted `AGENTS.md` only when enabled.
   - CLI agent zero double-injection regression test: stdin prompt contains neither workspace `AGENTS.md`/repo skills nor Studio skills, Codex MCP bridge does not expose `read_skill`, and `agent.context_resolved` records `auto_discovered_by_cli` (workspace) and `not_loaded_by_backend` (Studio skills).
   - `local` agent and explicit `single_turn` API agent emit `not_loaded_by_backend` for Studio skills without binding `read_skill`.
   - Run snapshot immutability: editing/disabling a skill mid-run does not alter an in-flight run's `read_skill` snapshot or historical provenance.
5. **Web UI (`tests/*.test.tsx` with `/** @jest-environment jsdom */` and `tests/renderUi.tsx`)**:
   - `AgentContextPreviewDrawer`: Layer 1/2 offline preview, Layer 3 merge & degradation, provenance badges, accurate token totals.
   - `WorkflowNodes`: Skill chips with max-4 truncation (`+N`) and subtle `AGENTS.md` badge.
   - `NodeForms`: step-local `Active Skills` selector (`Inherit` / `None` / `Subset`) and `Include Workspace AGENTS.md` toggle without mutating the base agent.
   - `WorkspaceDashboardPage` card: multi-repo grouped discovered files, hashes, provider badges, expandable redacted preview.
   - `NodeExecutionInspector`: live and replay rendering of `"Active Instructions & Skills"` highlighting invoked vs uninvoked skills.

---

## 3. Manual Smoke Walkthrough

1. **Create & Attach a Skill (Layer 2)**:
   - Open `/o/<orgSlug>/org/skills`, create skill `security-review` (description ≤ 300 chars, markdown instructions, tags).
   - Confirm saving a skill with `sk-test-secret-1234567890` fails with HTTP 400 and does not save.
   - Open an API agent in Agent Detail (`/o/<orgSlug>/org/agents/<id>`): verify `Configuration` labels the prompt **Base Role Prompt** with 3-layer guidance, attach `security-review` inside the **Tools** tab, and confirm `/org/skills/<skillId>` lists that agent under Usage.
2. **Inspect Workspace Instructions (Layer 3)**:
   - Open a Workspace with repository working copies containing `AGENTS.md` and `.agents/skills/*/SKILL.md` at `/o/<orgSlug>/workspaces/<workspaceId>`.
   - Verify the read-only **Discovered Instructions & Repo Skills** card lists files grouped by repository with SHA-256 hashes, byte sizes, CLI provider badges, and an expandable redacted preview.
3. **Configure Workflow Canvas, Step Scoping & Context Preview**:
   - Place an API agent node (`Auto` mode, `Active Tools = None`, `Active Skills = Subset [security-review]`, `Include Workspace AGENTS.md = On`) and a CLI agent node (`codex`) on a workflow canvas.
   - Verify Skill chips and the subtle `AGENTS.md` badge render on the canvas nodes.
   - Open **Effective Context Preview** on both nodes:
     - API node shows `Available Skills` (`On-demand via read_skill`, compact catalog tokens only) and `Workspace Instructions` (`Injected by Studio` or runtime-bound notice).
     - CLI node shows `Workspace Instructions` (`Auto-loaded by Codex`, 0 Studio-injected tokens + informational size note) and any attached Studio skills as `Not loaded by backend`.
4. **Run & Inspect Live + Replay Provenance**:
   - Run the workflow against a task bound to the workspace.
   - Open the **Execution Inspector** on both live and replayed attempts: verify **Active Instructions & Skills** lists in-scope `AGENTS.md` relative paths + SHA-256 hashes + provenance badges, and highlights `security-review` as **Invoked** once `read_skill` fires.
