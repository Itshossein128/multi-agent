# Implementation Plan: Align Configurations with Grok Build Policies

**Branch**: `026-align-grok-policies` | **Date**: 2026-12-20 | **Spec**: [Align Configurations with Grok Build Policies](spec.md)

**Input**: Feature specification from `/specs/026-align-grok-policies/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Review every Cursor-related configuration in this repository and align active agent guidance, skills, Spec Kit integration, workspace policy records, and Studio operator docs with current Grok Build policy. Keep Cursor compatibility identifiers that Grok Build and saved Studio agents still require. Shared project instructions move to durable `AGENTS.md` content. Skills become one copy per surface: `.agents/skills/` for Agents Window and `.grok/skills/` for the Terminal UI. Spec Kit defaults to the `grok` integration.

## Technical Context

**Language/Version**: Markdown, JSON, TOML, and existing TypeScript 5.7 / Node.js 20+ documentation and configuration. Specify CLI `1.0.7.dev0`.

**Primary Dependencies**: Grok Build Agents Window and Terminal UI discovery rules; Spec Kit `grok` and current `cursor-agent` integrations; existing Studio Cursor CLI worker configuration.

**Storage**: Repository files only. No database change.

**Testing**: Inventory review, Agents Window session checks, `grok inspect` when the Terminal UI CLI is installed, `specify integration status`, and existing Jest suites for the Studio `cursor` provider.

**Target Platform**: Developer workstations using Grok Build on Windows, plus the existing Studio server and digest-pinned Linux worker image.

**Project Type**: Repository configuration and operator-documentation update for a multi-app Studio monorepo.

**Performance Goals**: Operator setup from updated docs in under 15 minutes, excluding credential acquisition. Discovery checks complete in one clean session per surface.

**Constraints**: No usable secrets in committed files. Saved Studio provider `cursor`, `CURSOR_API_KEY`, and executable `agent` remain. Compatibility filenames that Grok Build still reads remain. User-home, team, and device-management policy stay out of scope. Constitution file is an unfilled template.

**Scale/Scope**: One repository. Instruction files, skill trees, Spec Kit manifests, ignore and Docker context files, environment examples, worker setup comments, and English/Persian operator docs. Product runtime rename is out of scope.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

**Before research.** The repository constitution contains unresolved template placeholders and no ratified principles. Planning uses the feature requirements and current repository documentation practice as gates.

| Gate | Before research | After Phase 1 design |
| --- | --- | --- |
| Review every in-scope Cursor-related configuration | Pass. Inventory contract lists required items and exclusions. | Pass. [review-inventory.md](contracts/review-inventory.md) defines the completed record shape. |
| Keep Grok Build discovery working on both surfaces | Pass. Research covers Agents Window and Terminal UI differences. | Pass. [discovery.md](contracts/discovery.md) sets canonical instruction and skill locations. |
| Preserve saved Studio Cursor agents | Pass. Spec keeps compatibility identifiers. | Pass. [studio-cursor-setup.md](contracts/studio-cursor-setup.md) retains provider, executable, and credential names. |
| Keep secrets out of configuration artifacts | Pass. Examples remain placeholders. | Pass. Inventory and setup contracts forbid usable credentials. |
| Avoid unrelated runtime rewrites | Pass. Worker pin and provider ID stay in place. | Pass. Research R6 rejects a Studio provider rename and a worker version bump. |

No constitution violations require complexity tracking.

## Project Structure

### Documentation (this feature)

```text
specs/026-align-grok-policies/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── review-inventory.md
│   ├── discovery.md
│   └── studio-cursor-setup.md
└── tasks.md             # created later by /speckit-tasks
```

### Source Code (repository root)

```text
AGENTS.md                          # canonical durable project instructions
CLAUDE.md                          # include of AGENTS.md
apps/web/AGENTS.md                 # Next.js generated file, retained
apps/docs/AGENTS.md                # Next.js generated file, retained
.agents/skills/                    # Agents Window project skills
.grok/skills/                      # Terminal UI project skills
.cursorignore                      # Agents Window ignore file
.cursor/plans/                     # retained historical plans
.specify/                          # Spec Kit, default integration grok
.env.example                       # operator placeholders
docs/development.md
docs/cli-worker-image.md
docs/production-saas-readiness-gaps.md
apps/docs/content/docs/            # English and Persian operator docs
infrastructure/docker/worker.Dockerfile
.dockerignore
```

**Structure Decision**: Configuration stays in the existing repository roots that Grok Build and Studio already read. Native Terminal UI files are added under `.grok/`. Agents Window skills consolidate under `.agents/skills/`. Studio runtime code keeps the current Cursor compatibility identifiers.

## Implementation Sequence

1. Complete the inventory in [contracts/review-inventory.md](contracts/review-inventory.md) before editing configuration.
2. Relocate the broker status report, rewrite root `AGENTS.md`, and convert root `CLAUDE.md` to an include.
3. Install Spec Kit `grok`, switch the default integration, place skills on the two canonical trees, then remove the duplicate `.cursor/skills/speckit-*` copies and uninstall `cursor-agent`.
4. Record workspace-policy defaults, keep `.cursorignore`, and add `.grok` to `.dockerignore`.
5. Update operator docs, `.env.example` comments, and worker comments to Grok Build names while retaining compatibility identifiers.
6. Run the [quickstart](quickstart.md) checks.

## Requirement Traceability

| Requirements | Design and verification |
| --- | --- |
| FR-001, FR-014, SC-001 | Inventory contract and quickstart section 1. |
| FR-002, FR-003, FR-004, SC-002, SC-003 | Research R1–R2, discovery contract, quickstart section 2. |
| FR-005, SC-004 | Research R3, discovery contract, quickstart section 3. |
| FR-006, FR-007, FR-008 | Research R5, data model workspace policy, quickstart section 4. |
| FR-009 | Research R4, Spec Kit integration model, quickstart section 3. |
| FR-010, FR-011, FR-012, SC-005, SC-006, SC-007 | Research R6, Studio setup contract, quickstart section 5. |
| FR-013 | Inventory and setup contracts, quickstart prerequisites. |
| FR-015, SC-008 | Quickstart discovery and follow-up review. |

## Complexity Tracking

No constitution violations to justify.
