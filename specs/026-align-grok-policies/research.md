# Research: Align Configurations with Grok Build Policies

## R1 — Shared project instructions live in `AGENTS.md`

**Decision.** Make root `AGENTS.md` the canonical always-loaded project instruction file. Rewrite it with durable repository guidance: product name Grok Build, local setup and verification commands, monorepo layout, credential-handling rules, and pointers to `docs/development.md`. Convert root `CLAUDE.md` to a short include of `AGENTS.md` so the Terminal UI does not load the same broker status dump twice. Move the current broker completion notes out of always-loaded instruction files into historical documentation.

**Rationale.** Agents Window treats `AGENTS.md` as a first-class alternative to `.cursor/rules`. The Terminal UI loads `AGENTS.md`, `CLAUDE.md`, and related names from the repository root to the working directory. Today both root files contain a 2026-09-24 credential-broker completion report, so every session is steered by stale status text. [Agents Window rules](https://docs.grok.com/build/agents-window/rules) · [Terminal UI AGENTS.md](https://docs.grok.com/build/features/project-rules) · current [`AGENTS.md`](../../AGENTS.md) · current [`CLAUDE.md`](../../CLAUDE.md)

**Alternatives considered.** Put the same guidance only in `.cursor/rules/*.mdc`. Agents Window would load it, but Terminal UI treatment of `.mdc` is compatibility-only and nested rule folders are not searched. Duplicating full text into both `AGENTS.md` and `CLAUDE.md` would create conflicting always-loaded copies.

## R2 — Nested Next.js instruction files keep generated framework text and drop policy role

**Decision.** Leave `apps/web/AGENTS.md` and `apps/docs/AGENTS.md` as Next.js-managed generated files, and keep `apps/web/CLAUDE.md` and `apps/docs/CLAUDE.md` as `@AGENTS.md` includes. Record them in the inventory as retained framework files. Add any app-specific durable guidance to the nested `AGENTS.md` files only after the generated block, and only if the review finds a real package-level rule. Do not treat the generated Next.js warning as repository policy.

**Rationale.** `next dev` rewrites those `AGENTS.md` files. Removing the generated block only recreates the uncommitted change. Nested `AGENTS.md` is scoped to that subtree on both surfaces. [Nested AGENTS.md](https://docs.grok.com/build/features/project-rules) · [`apps/web/AGENTS.md`](../../apps/web/AGENTS.md)

**Alternatives considered.** Delete the nested files, or gitignore them. Deletion fights the framework rewrite. Ignoring them would hide any later package-level guidance.

## R3 — One skill copy per surface, with native Terminal UI skills

**Decision.** Keep project skills in two canonical trees:

- Agents Window: `.agents/skills/` for every project skill, including design skills and Spec Kit skills.
- Terminal UI: `.grok/skills/` for the same skill set.

Install the Spec Kit `grok` integration, set it as the default, and uninstall `cursor-agent` after the Agents Window copies exist under `.agents/skills/`. Remove `.cursor/skills/speckit-*` once Agents Window discovery no longer depends on that tree. Mirror non-Spec Kit skills from `.agents/skills/` into `.grok/skills/`. Keep one content hash per skill name across the two remaining trees.

**Rationale.** Agents Window reads `.agents/skills/` and `.cursor/skills/`. Terminal UI natively reads `.grok/skills/`. Cursor skill scanning on the Terminal UI defaults on, so leaving Spec Kit skills in both `.cursor/skills/` and `.grok/skills/` would load two copies. Spec Kit `1.0.7.dev0` in this repository currently defaults to `cursor-agent` and installs skills only under `.cursor/skills/`. The same CLI already lists a multi-install-safe `grok` integration that writes `.grok/skills/`. Current Spec Kit skill files in `.agents/skills/` and `.cursor/skills/` are byte-identical, so the extra Agents Window copy is unmanaged duplication. [Agents Window skills](https://docs.grok.com/build/agents-window/skills) · [Terminal UI skills](https://docs.grok.com/build/features/skills-plugins-marketplaces) · [Spec Kit Grok Build integration](https://github.github.io/spec-kit/integrations/grok.html) · [`specify integration list`](../../.specify/integration.json)

**Alternatives considered.** Keep `cursor-agent` as default and rely on Terminal UI Cursor compatibility. That leaves Spec Kit identified as Cursor and still misses design skills on the Terminal UI, because those skills currently exist only under `.agents/skills/`. Keep all three trees and accept duplicates. That fails the one-copy success criterion.

## R4 — Spec Kit identifier changes from `cursor-agent` to `grok`

**Decision.** Run `specify integration install grok`, `specify integration use grok`, then uninstall `cursor-agent` after verifying `/speckit-*` skills are present for both surfaces. Update `.specify/init-options.json`, `.specify/integration.json`, and the integration manifest through the Specify CLI rather than by hand. Record the old `cursor-agent` key as retired after the switch.

**Rationale.** Spec Kit documents `grok` as the Grok Build key and `cursor-agent` as the Cursor key. FR-009 requires the assistant path to identify Grok Build unless the kit still requires the old identifier. The installed CLI already exposes `grok`. [Spec Kit integrations](https://github.github.io/spec-kit/integrations/) · [`specify integration status`](../../.specify/integration.json)

**Alternatives considered.** Keep `cursor-agent` and only rewrite comments. That leaves the default assistant identity on the old product name. Hand-edit the manifests. The Specify CLI owns those files and skill hashes.

## R5 — Workspace safety stays on current Grok Build defaults, with compatibility filenames retained

**Decision.** Keep `.cursorignore` and update it only if the review finds a repository path that should stay out of agent context. Leave `.cursor/sandbox.json`, `.cursor/permissions.json`, `.cursor/mcp.json`, and `.cursor/hooks.json` absent, and record that explicit choice: Grok Build defaults remain in force. Do not add a project `.grok/config.toml` unless implementation finds a required project permission or MCP rule. Add `.grok` to `.dockerignore` next to `.cursor` and `.agents`. Document that `.cursorignore` is an Agents Window control, that Terminal UI has no equivalent ignore file, and that ignore files are not a security boundary.

**Rationale.** Grok Build still reads `.cursorignore`. The repository already relies on that file plus `.gitignore`. Sandbox, permissions, MCP, and hooks files are optional; missing files use documented defaults. Tightening sandbox network policy in this feature would change local agent development behavior without a spec requirement to add a new restriction. `.cursor/*.json` policy files are write-protected by Grok Build, which is another reason to add them only when a real repository rule exists. [Ignore file](https://docs.grok.com/build/agents-window/reference/ignore-file) · [sandbox.json](https://docs.grok.com/build/agents-window/reference/sandbox) · [permissions.json](https://docs.grok.com/build/agents-window/reference/permissions) · current [`.cursorignore`](../../.cursorignore)

**Alternatives considered.** Add a repository sandbox allowlist for npm, Docker, and local Studio ports. That would be a new policy, not a rename. Rename `.cursorignore` to a Grok-specific filename. Grok Build still documents the Cursor filename.

## R6 — Studio keeps Cursor compatibility identifiers and updates operator-facing names

**Decision.** Keep Studio runtime identifiers that saved agents and workers already use: provider `cursor`, environment variable `CURSOR_API_KEY`, credential alias mapping, executable `agent`, install path `/opt/cursor-agent`, and the current digest-pinned worker artifact `2026.09.18-9a7762b`. Update operator documentation and comments to say Grok Build, and state that those identifiers remain for compatibility. Keep the official installer URL `https://cursor.com/install` because current Grok Help still publishes it. Correct the checksum note: the installer now publishes a `.sha256` beside the tarball, while this repository still records its own digest at pin time. Do not bump the worker CLI version in this feature.

**Rationale.** Saved Studio agents, credential delivery, tests, and the worker image all key off the compatibility identifiers. Official docs still describe `agent` / `cursor-agent`, `CURSOR_API_KEY`, and `https://cursor.com/install` for the legacy CLI. The Terminal UI `grok` command is a separate install and is not what Studio currently launches. Changing provider IDs would break FR-011. [Grok Help CLI](https://grok.com/help/integrations/cli) · [legacy CLI worker reference](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted/worker-reference) · [`cliProviderDefaults.ts`](../../src/agents/runtime/cliProviderDefaults.ts) · [`worker.Dockerfile`](../../infrastructure/docker/worker.Dockerfile)

**Alternatives considered.** Rename the Studio provider to `grok` and switch workers to the `grok` TUI binary. That is a product-runtime change outside this configuration update and would break saved agents. Bump the worker image to the current installer version as part of the rename. Version bumps need a separate digest review.

## R7 — Inventory, exclusions, and verification

**Decision.** Publish the review as `contracts/review-inventory.md`, with one record per configuration item and one disposition. Exclude UI cursor styles, packages named `cli-cursor` / `restore-cursor`, historical `specs/00*` evidence, and `.cursor/plans/` as saved editor plans rather than active agent policy. Keep `.cursor/plans/` in the inventory as retained historical files. Verify Agents Window discovery by inspecting loaded instructions and skills. Verify Terminal UI discovery with `grok inspect` when the `grok` CLI is installed. Treat a missing local `grok` CLI as a documented verification prerequisite, not as a reason to skip the repository changes. Verify Studio compatibility with existing unit tests for the `cursor` provider and, when a saved agent fixture is available, one start of that agent.

**Rationale.** FR-001 and FR-015 require a complete review and a maintainer-visible verification path. This planning environment has Specify CLI `1.0.7.dev0` and does not have `grok` on `PATH`. [CLI inspect](https://docs.grok.com/build/cli/reference)

**Alternatives considered.** Verify only by repository search. Search cannot prove either Grok Build surface actually loads the updated guidance. Require a live Studio Cursor run as a hard gate for this configuration change. Existing provider tests already prove the compatibility identifiers still resolve; a live run remains optional evidence when credentials are present.

## R8 — Constitution and documentation language

**Decision.** Treat the unfilled constitution template as having no enforceable gates. Use repository documentation practice as the design gate: English operator docs in `docs/` and `apps/docs/content/docs/*.mdx`, matching Persian docs in `*.fa.mdx`, and no secrets in committed examples. Update every active operator page that currently says Cursor without a compatibility note.

**Rationale.** `.specify/memory/constitution.md` still contains placeholders. The spec already records that fact. Current Cursor mentions in operator docs include `docs/development.md`, `docs/cli-worker-image.md`, `.env.example`, and the English and Persian docs pages for agents, workers, and running the platform.

**Alternatives considered.** Block planning until the constitution is ratified. The spec already allows planning against the request and existing repository documentation.
