# Quickstart: Verify Grok Build Configuration Alignment

Use a checkout that implements the [plan](plan.md). The [inventory contract](contracts/review-inventory.md), [discovery contract](contracts/discovery.md), and [Studio setup contract](contracts/studio-cursor-setup.md) define the expected records and identifiers.

## Prerequisites

- Repository checkout with the configuration update applied.
- Grok Build Agents Window for interactive discovery checks.
- Grok Build Terminal UI (`grok`) for `grok inspect`, if that CLI is installed.
- Specify CLI for Spec Kit integration status.
- Existing Studio test environment only if verifying a saved Cursor agent start.

Do not copy live secrets into review files or example env files.

## 1. Inventory completeness

1. Open [contracts/review-inventory.md](contracts/review-inventory.md) after implementation fills it.
2. Search the repository for Cursor-related configuration, excluding UI cursor styles, lockfile package names, and historical spec evidence.
3. Confirm every remaining configuration item appears once, with one disposition and a reason.
4. Confirm the inventory contains no usable credentials.

Expected: 100% of in-scope items are accounted for.

## 2. Project instructions

1. Read root `AGENTS.md`. Confirm it contains durable project guidance and uses Grok Build except for retained compatibility identifiers.
2. Read root `CLAUDE.md`. Confirm it includes `AGENTS.md` and does not repeat a status dump.
3. Confirm the former broker completion report is no longer in an always-loaded instruction file.
4. Start a clean Agents Window session at the repository root and confirm the agent can follow the root guidance.
5. If `grok` is installed, run `grok inspect` at the repository root and confirm the instruction file is discovered.

Expected: both surfaces receive the same essential project rules, with no conflicting always-loaded status report.

## 3. Skills

1. Confirm Spec Kit skills exist under `.agents/skills/` and `.grok/skills/`.
2. Confirm design skills exist in both of those trees.
3. Confirm `.cursor/skills/speckit-*` is gone after the Spec Kit switch.
4. Invoke `/speckit-specify` in Agents Window and, if available, in the Terminal UI.
5. Confirm `specify integration status` reports `grok` as the default integration.

Expected: each intended skill is discoverable by name, and a session loads one copy.

## 4. Workspace policy

1. Read `.cursorignore` and confirm it still excludes the current generated and dependency paths.
2. Confirm the inventory records the decision to keep Grok Build sandbox, permissions, MCP, and hooks defaults.
3. Confirm `.dockerignore` excludes `.grok` as well as `.cursor` and `.agents`.

Expected: in-workspace edits and ordinary development commands remain possible, and ignored paths stay out of Agents Window context.

## 5. Studio operator setup

1. Read `docs/development.md`, `docs/cli-worker-image.md`, `.env.example`, and the English and Persian docs pages listed in the inventory.
2. Confirm they use Grok Build naming and still document provider `cursor`, executable `agent`, and `CURSOR_API_KEY`.
3. Confirm English and Persian pages agree on credential and approval behavior.
4. Run the existing Cursor provider tests:

```powershell
pnpm test --runInBand tests/agentExecutor.test.ts tests/workerCredentials.test.ts tests/m1TypesProvidersSessions.test.ts
```

5. If a saved Studio Cursor agent and credential are available, start that agent and confirm it still resolves.

Expected: operator setup can be followed from the updated docs, and saved Cursor agents still start.

## Done when

- Inventory, instruction, skill, policy, and Studio checks above all pass.
- Any skipped live `grok inspect` or live Studio run is recorded with the missing prerequisite.
