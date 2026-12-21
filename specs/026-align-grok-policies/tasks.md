---
description: "Implementation tasks for Align Configurations with Grok Build Policies"
---

# Tasks: Align Configurations with Grok Build Policies

**Input**: Design documents from `/specs/026-align-grok-policies/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: TDD is required. Write the story tests first and confirm they fail before the implementation they exercise. Use the existing Jest setup in `jest.config.js` and `tests/`.

**Organization**: Tasks are grouped by user story so each story can be implemented and tested independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1, US2, US3)
- Include exact file paths in descriptions

## Path Conventions

Repository-root configuration and docs: `AGENTS.md`, `.agents/skills/`, `.grok/skills/`, `.specify/`, `docs/`, `apps/docs/`, `tests/`.

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Confirm the current configuration baseline and create the TDD test locations

- [x] T001 Confirm Specify CLI `1.0.7.dev0`, current default integration `cursor-agent`, and the design artifacts in `specs/026-align-grok-policies/plan.md`, `specs/026-align-grok-policies/spec.md`, and `specs/026-align-grok-policies/quickstart.md`
- [x] T002 [P] Create the shared file-assertion helper in `tests/helpers/grokBuildConfig.ts` for reading repository files, listing skill folders, hashing skill trees, and scanning for usable secrets
- [x] T003 [P] Create empty Jest suites `tests/grokBuildConfig.discovery.test.ts`, `tests/grokBuildConfig.inventory.test.ts`, and `tests/grokBuildConfig.studioDocs.test.ts`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Capture the current Cursor-related baseline that every story uses

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [x] T004 Record the current instruction, skill, Spec Kit, ignore, env-example, worker, and operator-doc baseline from `AGENTS.md`, `CLAUDE.md`, `.cursor/skills/`, `.agents/skills/`, `.specify/integration.json`, `.cursorignore`, `.env.example`, `docs/development.md`, and `infrastructure/docker/worker.Dockerfile` into `specs/026-align-grok-policies/contracts/review-inventory.md` as starting `currentPurpose` notes without final dispositions
- [x] T005 [P] Confirm existing Studio Cursor provider coverage still lives in `tests/agentExecutor.test.ts`, `tests/workerCredentials.test.ts`, and `tests/m1TypesProvidersSessions.test.ts`
- [x] T006 Confirm no usable credentials from `apps/server/.env` or other secret files are copied into `specs/026-align-grok-policies/contracts/review-inventory.md` or `.env.example`

**Checkpoint**: Baseline recorded. User story implementation can now begin.

---

## Phase 3: User Story 1 - Develop with current Grok Build policies (Priority: P1) 🎯 MVP

**Goal**: A developer opening this repository in Grok Build receives durable project instructions, one copy of each project skill, and the reviewed workspace safety policy.

**Independent Test**: Open the repository in the Grok Build interactive workspace and, if installed, the terminal assistant. Confirm discovered instructions and skills match `specs/026-align-grok-policies/contracts/discovery.md`, and that `pnpm test --runInBand tests/grokBuildConfig.discovery.test.ts` passes.

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [x] T007 [US1] Add failing instruction-discovery tests in `tests/grokBuildConfig.discovery.test.ts` asserting root `AGENTS.md` contains durable project guidance, uses Grok Build except retained compatibility identifiers, and no longer contains the broker completion report; assert root `CLAUDE.md` includes `AGENTS.md`; assert nested `apps/web/AGENTS.md` and `apps/docs/AGENTS.md` remain framework-managed and that generated Next.js text is not treated as repository policy
- [x] T008 [US1] Add failing skill-discovery tests in `tests/grokBuildConfig.discovery.test.ts` asserting Spec Kit skills `speckit-analyze`, `speckit-checklist`, `speckit-clarify`, `speckit-constitution`, `speckit-converge`, `speckit-implement`, `speckit-plan`, `speckit-specify`, `speckit-tasks`, and `speckit-taskstoissues` plus design skills `banner-design`, `brand`, `design`, `design-system`, `slides`, `ui-styling`, and `ui-ux-pro-max` exist under `.agents/skills/<name>/` and `.grok/skills/<name>/`, that each skill has required `description` frontmatter, that matching skill names share the same content hash, and that `.cursor/skills/speckit-*` is absent
- [x] T009 [US1] Add failing workspace-policy tests in `tests/grokBuildConfig.discovery.test.ts` asserting `.cursorignore` still excludes `.vscode/`, `dist/`, `graphify-out/`, and `node_modules/`; asserting `.cursor/sandbox.json`, `.cursor/permissions.json`, `.cursor/mcp.json`, and `.cursor/hooks.json` remain absent as the documented Grok Build default choice; and asserting `.dockerignore` excludes `.cursor`, `.agents`, and `.grok`
- [x] T010 [US1] Run `pnpm test --runInBand tests/grokBuildConfig.discovery.test.ts` and confirm the new US1 tests fail before changing `AGENTS.md`, skill trees, or ignore files

### Implementation for User Story 1

- [x] T011 [US1] Relocate the current broker completion report from `AGENTS.md` and `CLAUDE.md` to `docs/history/credential-broker-completed-work.md`
- [x] T012 [US1] Rewrite root `AGENTS.md` with durable project guidance: Grok Build product name, local setup and verification commands from `docs/development.md`, monorepo layout, credential-handling rules, and pointers to `docs/development.md`
- [x] T013 [US1] Convert root `CLAUDE.md` to an include of `AGENTS.md`
- [x] T014 [P] [US1] Leave `apps/web/AGENTS.md` and `apps/docs/AGENTS.md` as Next.js-managed generated files, and keep `apps/web/CLAUDE.md` and `apps/docs/CLAUDE.md` as `@AGENTS.md` includes
- [x] T015 [US1] Run `specify integration install grok` and `specify integration use grok` so `.specify/init-options.json`, `.specify/integration.json`, and the Spec Kit manifests identify `grok` and install Spec Kit skills under `.grok/skills/speckit-*`
- [x] T016 [US1] Ensure Agents Window Spec Kit skills exist under `.agents/skills/speckit-*` with the same content as `.grok/skills/speckit-*`
- [x] T017 [US1] Mirror design skills `banner-design`, `brand`, `design`, `design-system`, `slides`, `ui-styling`, and `ui-ux-pro-max` from `.agents/skills/` into `.grok/skills/`
- [x] T018 [US1] Review Spec Kit and design skill files under `.agents/skills/` and `.grok/skills/` and update any Cursor-only product wording to Grok Build, leaving compatibility identifiers only where required
- [x] T019 [US1] Remove `.cursor/skills/speckit-*` after Agents Window discovery uses `.agents/skills/`, then run `specify integration uninstall cursor-agent` and confirm `specify integration status` reports `grok` as default
- [x] T020 [P] [US1] Keep `.cursorignore` as the Agents Window ignore file and update it only if the baseline review found a repository path that must stay out of agent context
- [x] T021 [P] [US1] Add `.grok` to `.dockerignore` next to `.cursor` and `.agents`
- [x] T022 [US1] Re-run `pnpm test --runInBand tests/grokBuildConfig.discovery.test.ts` and confirm the US1 tests pass
- [x] T023 [US1] Verify Agents Window discovery at the repository root by invoking `/speckit-specify` and one design skill by name; if `grok` is installed, run `grok inspect` and confirm root `AGENTS.md` and the Terminal UI skill names from `specs/026-align-grok-policies/contracts/discovery.md`

**Checkpoint**: User Story 1 is fully functional and testable independently.

---

## Phase 4: User Story 2 - Review every Cursor-related configuration (Priority: P2)

**Goal**: A maintainer can see a complete review of every Cursor-related configuration, with one disposition and reason per item.

**Independent Test**: Compare `specs/026-align-grok-policies/contracts/review-inventory.md` against a fresh repository search. Every matching configuration item appears once, with `disposition` exactly one of `updated`, `retained-compatibility`, `relocated`, or `excluded`, and `pnpm test --runInBand tests/grokBuildConfig.inventory.test.ts` passes.

### Tests for User Story 2 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [x] T024 [US2] Add failing inventory-shape tests in `tests/grokBuildConfig.inventory.test.ts` asserting every review record has unique `id`, `path`, `kind` (`instruction`, `skill`, `ignore`, `speckit`, `plan`, `env-example`, `worker-setup`, `operator-doc`, or `exclusion`), `currentPurpose`, `surfaces`, `grokPolicy`, exactly one `disposition` (`updated`, `retained-compatibility`, `relocated`, or `excluded`), required `reason`, and `secretSafe` true
- [x] T025 [US2] Add failing coverage tests in `tests/grokBuildConfig.inventory.test.ts` asserting `specs/026-align-grok-policies/contracts/review-inventory.md` includes `AGENTS.md`, `CLAUDE.md`, `apps/web/AGENTS.md`, `apps/web/CLAUDE.md`, `apps/docs/AGENTS.md`, `apps/docs/CLAUDE.md`, `.cursor/skills/`, `.agents/skills/`, `.cursorignore`, `.cursor/plans/`, `.specify/init-options.json`, `.specify/integration.json`, `.specify/integrations/cursor-agent.manifest.json`, `.env.example`, `docs/development.md`, `docs/cli-worker-image.md`, `docs/production-saas-readiness-gaps.md`, `apps/docs/content/docs/agents.mdx`, `apps/docs/content/docs/agents.fa.mdx`, `apps/docs/content/docs/workers.mdx`, `apps/docs/content/docs/workers.fa.mdx`, `apps/docs/content/docs/running-the-platform.mdx`, `infrastructure/docker/worker.Dockerfile`, and `.dockerignore`
- [x] T026 [US2] Add failing exclusion and secret-safety tests in `tests/grokBuildConfig.inventory.test.ts` asserting UI cursor styles, `cli-cursor` / `restore-cursor` packages, historical `specs/00*` evidence, user-home settings, team dashboard rules, and organization device-management policies are recorded as `excluded` or out of scope, and that the inventory contains no usable secrets
- [x] T027 [US2] Run `pnpm test --runInBand tests/grokBuildConfig.inventory.test.ts` and confirm the new US2 tests fail before completing the inventory

### Implementation for User Story 2

- [x] T028 [US2] Complete every required review record in `specs/026-align-grok-policies/contracts/review-inventory.md` with current purpose, surfaces, Grok Build policy, exactly one disposition, and a reason
- [x] T029 [US2] Mark retained compatibility identifiers in `specs/026-align-grok-policies/contracts/review-inventory.md`, including Studio provider `cursor`, `CURSOR_API_KEY`, executable `agent`, `.cursorignore`, and installer hostnames, with `retained-compatibility` and a reason
- [x] T030 [US2] Record `.cursor/plans/` in `specs/026-align-grok-policies/contracts/review-inventory.md` as retained historical plans rather than active agent policy
- [x] T031 [US2] Record exclusions and out-of-scope user or organization settings in `specs/026-align-grok-policies/contracts/review-inventory.md`
- [x] T032 [US2] Search the repository again and add any remaining Cursor-related configuration item to `specs/026-align-grok-policies/contracts/review-inventory.md` so each item appears once
- [x] T033 [US2] Re-run `pnpm test --runInBand tests/grokBuildConfig.inventory.test.ts` and confirm the US2 tests pass

**Checkpoint**: User Story 2 is independently testable from the published inventory.

---

## Phase 5: User Story 3 - Keep Studio Cursor agent setup accurate (Priority: P3)

**Goal**: A Studio operator can configure and run the existing Cursor CLI agent backend from updated docs, and saved Cursor provider agents continue to run.

**Independent Test**: Follow only the updated operator configuration and documentation, then run `pnpm test --runInBand tests/grokBuildConfig.studioDocs.test.ts tests/agentExecutor.test.ts tests/workerCredentials.test.ts tests/m1TypesProvidersSessions.test.ts`. Saved agents still resolve with provider `cursor`, executable `agent`, and `CURSOR_API_KEY`.

### Tests for User Story 3 ⚠️

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [x] T034 [US3] Add failing operator-doc tests in `tests/grokBuildConfig.studioDocs.test.ts` asserting `docs/development.md`, `docs/cli-worker-image.md`, `.env.example`, `apps/docs/content/docs/agents.mdx`, `apps/docs/content/docs/workers.mdx`, and `apps/docs/content/docs/running-the-platform.mdx` name Grok Build, retain provider `cursor`, executable `agent`, credential `CURSOR_API_KEY`, installer `https://cursor.com/install`, worker path `/opt/cursor-agent`, and pin `2026.09.18-9a7762b`, and document local flags `-p`, `--output-format text`, and `--trust` plus container `--force`
- [x] T035 [US3] Add failing bilingual consistency tests in `tests/grokBuildConfig.studioDocs.test.ts` asserting `apps/docs/content/docs/agents.fa.mdx` and `apps/docs/content/docs/workers.fa.mdx` agree with the English pages on product name, credential requirement, and local versus container approval behavior
- [x] T036 [US3] Add failing compatibility tests in `tests/grokBuildConfig.studioDocs.test.ts` asserting `src/agents/runtime/cliProviderDefaults.ts` still maps provider `cursor` to executable `agent`, `.env.example` still documents `CURSOR_API_KEY` as a server-side placeholder, and `infrastructure/docker/worker.Dockerfile` still pins `2026.09.18-9a7762b` at `/opt/cursor-agent`
- [x] T037 [US3] Run `pnpm test --runInBand tests/grokBuildConfig.studioDocs.test.ts` and confirm the new US3 tests fail before updating operator docs

### Implementation for User Story 3

- [x] T038 [P] [US3] Update `docs/development.md` to use Grok Build naming while retaining Studio provider `cursor`, executable `agent`, `CURSOR_API_KEY`, installer `https://cursor.com/install`, local approval flags, and container `--force`
- [x] T039 [P] [US3] Update `docs/cli-worker-image.md` and comments in `infrastructure/docker/worker.Dockerfile` to use Grok Build naming, keep pin `2026.09.18-9a7762b`, and correct the checksum note: the installer may publish a `.sha256`, and this repository still records the digest used by the pin
- [x] T040 [P] [US3] Update Cursor comments in `.env.example` to Grok Build naming while keeping placeholder `CURSOR_API_KEY`, `CLI_CURSOR_CREDENTIAL_ENV_VAR`, and provider `cursor`
- [x] T041 [P] [US3] Update `docs/production-saas-readiness-gaps.md` Cursor canary wording to Grok Build while keeping the compatibility provider name where the gap still refers to the Studio `cursor` backend
- [x] T042 [P] [US3] Update `apps/docs/content/docs/agents.mdx`, `apps/docs/content/docs/workers.mdx`, and `apps/docs/content/docs/running-the-platform.mdx` to Grok Build naming with retained compatibility identifiers
- [x] T043 [P] [US3] Update `apps/docs/content/docs/agents.fa.mdx` and `apps/docs/content/docs/workers.fa.mdx` so Persian docs match the English setup rules
- [x] T044 [US3] Leave `src/agents/runtime/cliProviderDefaults.ts`, worker launch name `agent`, and credential mapping unchanged so saved Cursor agents still resolve
- [x] T045 [US3] Re-run `pnpm test --runInBand tests/grokBuildConfig.studioDocs.test.ts tests/agentExecutor.test.ts tests/workerCredentials.test.ts tests/m1TypesProvidersSessions.test.ts` and confirm the US3 and existing Cursor provider tests pass

**Checkpoint**: User Story 3 is independently functional. Saved Studio Cursor agents still start.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Cross-story verification, follow-up search, and quickstart evidence

- [x] T046 Update remaining inventory dispositions in `specs/026-align-grok-policies/contracts/review-inventory.md` after US1 and US3 file changes so every item still has exactly one disposition
- [x] T047 Run a follow-up search of active agent instructions, skills, and operator setup docs and confirm Cursor product references remain only where `specs/026-align-grok-policies/contracts/review-inventory.md` retained a compatibility identifier
- [x] T048 [P] Confirm `AGENTS.md`, skill files, `.env.example`, and `specs/026-align-grok-policies/contracts/review-inventory.md` contain no usable secrets
- [x] T049 Run the validation scenarios in `specs/026-align-grok-policies/quickstart.md` and record any skipped live `grok inspect` or saved Studio Cursor agent start with the missing prerequisite
- [x] T050 Run `pnpm test --runInBand tests/grokBuildConfig.discovery.test.ts tests/grokBuildConfig.inventory.test.ts tests/grokBuildConfig.studioDocs.test.ts`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies - can start immediately
- **Foundational (Phase 2)**: Depends on Setup completion - BLOCKS all user stories
- **User Stories (Phase 3+)**: All depend on Foundational phase completion
  - User stories can then proceed in parallel (if staffed)
  - Sequential delivery should follow P1 → P2 → P3 because inventory dispositions are most accurate after the file updates
- **Polish (Final Phase)**: Depends on all desired user stories being complete

### User Story Dependencies

- **User Story 1 (P1)**: Can start after Foundational (Phase 2) - No dependencies on other stories
- **User Story 2 (P2)**: Can start after Foundational (Phase 2) - Independently testable as an inventory, and should refresh dispositions after US1 and US3 if those stories land first
- **User Story 3 (P3)**: Can start after Foundational (Phase 2) - Independently testable through operator docs and existing Cursor provider tests

### Within Each User Story

- Tests MUST be written and FAIL before implementation
- Shared helpers before story tests
- Instruction and skill file updates before discovery verification
- Inventory completion after the repository search
- Operator docs after failing doc tests
- Story complete before moving to next priority

### Parallel Opportunities

- T002 and T003 can run in parallel
- T005 can run in parallel with T004 after T001
- US1 file updates T014, T020, and T021 can run in parallel after the US1 tests fail
- US3 doc updates T038 through T043 can run in parallel after the US3 tests fail

---

## Parallel Example: User Story 1

```bash
# After US1 tests fail, launch independent file updates:
Task: "Leave apps/web/AGENTS.md and apps/docs/AGENTS.md as Next.js-managed generated files"
Task: "Keep .cursorignore as the Agents Window ignore file"
Task: "Add .grok to .dockerignore next to .cursor and .agents"
```

## Parallel Example: User Story 2

```bash
# Inventory tests share tests/grokBuildConfig.inventory.test.ts and run sequentially.
# After those tests fail, complete specs/026-align-grok-policies/contracts/review-inventory.md.
```

## Parallel Example: User Story 3

```bash
Task: "Update docs/development.md to use Grok Build naming"
Task: "Update docs/cli-worker-image.md and comments in infrastructure/docker/worker.Dockerfile"
Task: "Update Cursor comments in .env.example"
Task: "Update apps/docs/content/docs/agents.mdx, workers.mdx, and running-the-platform.mdx"
Task: "Update apps/docs/content/docs/agents.fa.mdx and workers.fa.mdx"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1: Setup
2. Complete Phase 2: Foundational
3. Complete Phase 3: User Story 1, including failing tests first
4. **STOP and VALIDATE**: Run `tests/grokBuildConfig.discovery.test.ts` and the Agents Window discovery check
5. Demo Grok Build sessions that load durable `AGENTS.md` guidance and one copy of each project skill

### Incremental Delivery

1. Complete Setup + Foundational → baseline ready
2. Add User Story 1 → Test independently → MVP
3. Add User Story 2 → Test independently → auditable inventory
4. Add User Story 3 → Test independently → operator docs and saved Cursor agents
5. Finish polish and `quickstart.md`

### Parallel Team Strategy

With multiple developers:

1. Team completes Setup + Foundational together
2. Once Foundational is done:
   - Developer A: User Story 1
   - Developer B: User Story 2 inventory draft, then refresh after A and C
   - Developer C: User Story 3
3. Stories complete and integrate through the shared inventory and quickstart

---

## Notes

- [P] tasks = different files, no dependencies
- [Story] label maps task to specific user story for traceability
- Each user story is independently completable and testable
- Verify tests fail before implementing
- Do not commit live credentials from `apps/server/.env`
- `grok` may be absent on this machine; record that skipped check instead of blocking repository updates
