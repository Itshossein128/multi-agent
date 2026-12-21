# Contract: Configuration Review Inventory

The review is the maintainer-facing interface for this feature. Implementation writes the completed inventory to this file.

## Record shape

Each item is one Markdown table row or equivalent structured entry with:

- `id`
- `path`
- `kind`
- `currentPurpose`
- `surfaces`
- `grokPolicy`
- `disposition` (`updated` | `retained-compatibility` | `relocated` | `excluded`)
- `reason`

## Required coverage

The completed inventory MUST include at least these current repository items:

| Path | Expected starting kind |
| --- | --- |
| `AGENTS.md` | instruction |
| `CLAUDE.md` | instruction |
| `apps/web/AGENTS.md` | instruction |
| `apps/web/CLAUDE.md` | instruction |
| `apps/docs/AGENTS.md` | instruction |
| `apps/docs/CLAUDE.md` | instruction |
| `.cursor/skills/` | skill |
| `.agents/skills/` | skill |
| `.cursorignore` | ignore |
| `.cursor/plans/` | plan |
| `.specify/init-options.json` | speckit |
| `.specify/integration.json` | speckit |
| `.specify/integrations/cursor-agent.manifest.json` | speckit |
| `.env.example` | env-example |
| `docs/development.md` | operator-doc |
| `docs/cli-worker-image.md` | operator-doc |
| `docs/production-saas-readiness-gaps.md` | operator-doc |
| `apps/docs/content/docs/agents.mdx` | operator-doc |
| `apps/docs/content/docs/agents.fa.mdx` | operator-doc |
| `apps/docs/content/docs/workers.mdx` | operator-doc |
| `apps/docs/content/docs/workers.fa.mdx` | operator-doc |
| `apps/docs/content/docs/running-the-platform.mdx` | operator-doc |
| `infrastructure/docker/worker.Dockerfile` | worker-setup |
| `.dockerignore` | worker-setup |

The inventory MUST also record exclusions for UI cursor styles, third-party packages whose names contain `cursor`, historical feature-spec evidence, and out-of-scope user or organization settings.

## Completion rules

- Every listed item has exactly one disposition.
- Compatibility identifiers that remain, including Studio provider `cursor`, `CURSOR_API_KEY`, executable `agent`, `.cursorignore`, and installer hostnames, are marked `retained-compatibility`.
- The inventory contains no usable secrets.

## Review records

| id | path | kind | currentPurpose | surfaces | grokPolicy | disposition | reason | secretSafe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| inst-root-agents | AGENTS.md | instruction | Canonical always-loaded project guidance for Grok Build sessions | Agents Window, Terminal UI | Durable project rules live in root AGENTS.md | updated | Replaced the broker completion report with durable Grok Build project guidance | true |
| inst-root-claude | CLAUDE.md | instruction | Terminal UI alias that includes AGENTS.md | Terminal UI | CLAUDE.md includes AGENTS.md so the same rules are not loaded twice | updated | Converted the duplicate broker dump into an AGENTS.md include | true |
| inst-web-agents | apps/web/AGENTS.md | instruction | Next.js generated agent-rules block rewritten by next dev | Agents Window, Terminal UI | Nested generated files are not repository policy | retained-compatibility | Grok Build still loads nested AGENTS.md; next dev regenerates the framework warning | true |
| inst-web-claude | apps/web/CLAUDE.md | instruction | Include of nested web AGENTS.md | Terminal UI | Nested CLAUDE.md includes the nested AGENTS.md | retained-compatibility | Terminal UI still reads CLAUDE.md includes for Claude compatibility | true |
| inst-docs-agents | apps/docs/AGENTS.md | instruction | Next.js generated agent-rules block rewritten by next dev | Agents Window, Terminal UI | Nested generated files are not repository policy | retained-compatibility | Grok Build still loads nested AGENTS.md; next dev regenerates the framework warning | true |
| inst-docs-claude | apps/docs/CLAUDE.md | instruction | Include of nested docs AGENTS.md | Terminal UI | Nested CLAUDE.md includes the nested AGENTS.md | retained-compatibility | Terminal UI still reads CLAUDE.md includes for Claude compatibility | true |
| skill-cursor | .cursor/skills/ | skill | Former Spec Kit skill tree under the Cursor compatibility location | Agents Window | Agents Window reads .agents/skills/; duplicate Spec Kit copies were removed | updated | Removed .cursor/skills/speckit-* so a session loads one copy of each skill | true |
| skill-agents | .agents/skills/ | skill | Canonical Agents Window project skills including Spec Kit and design skills | Agents Window | Agents Window discovers project skills from .agents/skills/ | updated | Spec Kit and design skills remain available by name on the Agents Window tree | true |
| skill-grok | .grok/skills/ | skill | Canonical Terminal UI project skills including Spec Kit and design skills | Terminal UI | Terminal UI natively discovers .grok/skills/ | updated | Added the native Grok Build skill tree so Terminal UI sessions receive the same skills | true |
| ignore-cursorignore | .cursorignore | ignore | Agents Window ignore file excluding .vscode/, dist/, graphify-out/, and node_modules/ | Agents Window | Grok Build still reads .cursorignore | retained-compatibility | Renaming this ignore file would hide Agents Window ignore rules | true |
| plan-cursor | .cursor/plans/ | plan | Historical saved editor plans from earlier sessions | none | Historical plans are not active agent policy | excluded | Retained as historical plans rather than active Grok Build agent policy | true |
| speckit-init | .specify/init-options.json | speckit | Specify init options now identify grok | none | Spec Kit default assistant path identifies Grok Build | updated | Switched the recorded assistant key from cursor-agent to grok | true |
| speckit-integration | .specify/integration.json | speckit | Installed default integration is grok | none | Spec Kit default assistant path identifies Grok Build | updated | Installed grok and set it as the default integration | true |
| speckit-cursor-manifest | .specify/integrations/cursor-agent.manifest.json | speckit | Retired managed-file manifest for the former cursor-agent integration | none | Legacy Cursor integration is uninstalled after the grok switch | relocated | Uninstalling cursor-agent removed this manifest after Agents Window skills moved to .agents/skills/ | true |
| speckit-grok-manifest | .specify/integrations/grok.manifest.json | speckit | Managed-file hashes for the grok Spec Kit integration | none | Specify CLI owns grok manifests and generated skills | updated | Grok integration install wrote the current managed skill hashes | true |
| env-example | .env.example | env-example | Operator comments for CLI credentials including CURSOR_API_KEY and provider cursor | Studio operator | Examples keep compatibility identifiers and Grok Build product names | updated | Product wording moves to Grok Build while CURSOR_API_KEY and CLI_CURSOR_CREDENTIAL_ENV_VAR stay | true |
| doc-development | docs/development.md | operator-doc | Local setup guide including the Studio CLI agent section | Studio operator | Operator docs use Grok Build names and retain Studio identifiers | updated | Setup docs name Grok Build and keep provider cursor, executable agent, and CURSOR_API_KEY | true |
| doc-worker-image | docs/cli-worker-image.md | operator-doc | Worker image docs for the digest-pinned CLI including /opt/cursor-agent | Studio operator | Worker docs keep pin and path while updating product names | updated | Product wording moves to Grok Build; pin 2026.09.18-9a7762b and installer notes stay | true |
| doc-saas-gaps | docs/production-saas-readiness-gaps.md | operator-doc | Production gap list includes the Studio cursor backend canary | Studio operator | Canary wording uses Grok Build while the Studio backend stays cursor | updated | Canary label uses Grok Build and still refers to the compatibility cursor backend | true |
| doc-agents-en | apps/docs/content/docs/agents.mdx | operator-doc | English agent docs for CLI backends including provider cursor | Studio operator | English and Persian docs agree on Grok Build setup rules | updated | English agent setup names Grok Build and retained Studio identifiers | true |
| doc-agents-fa | apps/docs/content/docs/agents.fa.mdx | operator-doc | Persian agent docs for CLI backends including provider cursor | Studio operator | English and Persian docs agree on Grok Build setup rules | updated | Persian agent setup matches English product name, credential, and approval rules | true |
| doc-workers-en | apps/docs/content/docs/workers.mdx | operator-doc | English worker docs for CLI agents including the compatibility agent executable | Studio operator | English and Persian docs agree on Grok Build setup rules | updated | English worker setup names Grok Build and retained Studio identifiers | true |
| doc-workers-fa | apps/docs/content/docs/workers.fa.mdx | operator-doc | Persian worker docs for CLI agents including the compatibility agent executable | Studio operator | English and Persian docs agree on Grok Build setup rules | updated | Persian worker setup matches English product name, credential, and approval rules | true |
| doc-running-en | apps/docs/content/docs/running-the-platform.mdx | operator-doc | English run-path docs for CLI workers | Studio operator | English operator docs use Grok Build names and retained identifiers | updated | Run-path docs name Grok Build and keep the compatibility worker setup | true |
| doc-running-fa | apps/docs/content/docs/running-the-platform.fa.mdx | operator-doc | Persian run-path docs for CLI workers | Studio operator | Persian operator docs stay consistent with the English setup rules | updated | Persian run-path page is included so bilingual setup stays aligned | true |
| compat-installer | https://cursor.com/install | worker-setup | Official compatibility installer hostname still published for the Studio CLI | Studio operator | Installer hostname stays https://cursor.com/install | retained-compatibility | Current Grok Help still publishes https://cursor.com/install for the compatibility CLI | true |
| worker-dockerfile | infrastructure/docker/worker.Dockerfile | worker-setup | Pins the compatibility CLI 2026.09.18-9a7762b at /opt/cursor-agent and launches agent | Studio operator | Worker pin, path, and executable agent stay compatible | retained-compatibility | Saved Studio workers still launch agent from /opt/cursor-agent at the current pin | true |
| worker-dockerignore | .dockerignore | worker-setup | Docker context excludes .cursor, .agents, and .grok | Studio operator | Docker context excludes agent config trees | updated | Added .grok beside .cursor and .agents so native Grok files stay out of the image context | true |
| worker-smoke | infrastructure/docker/smoke-worker-image.ts | worker-setup | Smoke test checks the compatibility CLI binary under /opt/cursor-agent | Studio operator | Worker smoke checks keep the compatibility install path | retained-compatibility | The image still installs the CLI at /opt/cursor-agent | true |
| compat-provider-defaults | src/agents/runtime/cliProviderDefaults.ts | worker-setup | Maps Studio provider cursor to executable agent | Studio operator | Saved agents keep provider cursor and executable agent | retained-compatibility | Renaming the Studio provider or default executable would break saved agents | true |
| compat-worker-credentials | src/agents/runtime/workerCredentials.ts | env-example | Delivers CURSOR_API_KEY for the Studio cursor provider | Studio operator | Credential mapping stays CURSOR_API_KEY | retained-compatibility | Saved credential delivery still keys off CURSOR_API_KEY | true |
| compat-cli-executor | src/agents/runtime/cliAgentExecutor.ts | worker-setup | Launches the compatibility CLI with local approval flags and container --force | Studio operator | Local runs keep -p, --output-format text, and --trust; container runs add --force | retained-compatibility | Runtime launch behavior stays compatible with saved cursor agents | true |
| compat-agent-health | apps/server/src/api/studio/agentService.ts | operator-doc | Health diagnostics for the Studio cursor backend and CURSOR_API_KEY | Studio operator | Operator diagnostics keep compatibility provider and credential names | retained-compatibility | Saved agents and health checks still identify the backend as cursor | true |
| compat-node-forms | apps/web/src/components/workflow/properties/NodeForms.tsx | operator-doc | Studio UI copy still names the Cursor CLI backend beside other CLI providers | Studio operator | Saved Studio agents keep the Cursor provider label until a separate product rename | retained-compatibility | The Studio UI still labels the saved cursor backend as Cursor | true |
| history-broker-report | docs/history/credential-broker-completed-work.md | instruction | Relocated broker completion report formerly stored in AGENTS.md and CLAUDE.md | none | Status reports stay out of always-loaded instruction files | relocated | Moved the completed-work dump out of Grok Build project instructions | true |
| policy-defaults | .cursor/sandbox.json | exclusion | Optional Agents Window sandbox, permissions, MCP, and hooks files remain absent | Agents Window | Missing files mean documented Grok Build defaults | excluded | Review kept Grok Build defaults and did not add a new repository restriction | true |
| excl-ui-cursor | exclusion:ui-cursor-styles | exclusion | UI cursor styles and pointer CSS are not Cursor product configuration | none | Out of scope for this configuration review | excluded | UI cursor styles are visual CSS, not agent configuration | true |
| excl-packages | exclusion:cli-cursor-packages | exclusion | Third-party packages named cli-cursor or restore-cursor | none | Out of scope for this configuration review | excluded | Package names containing cursor are not repository Cursor product configuration | true |
| excl-historical-specs | exclusion:specs-00-historical | exclusion | Historical specs/00* feature evidence that still mentions Cursor | none | Historical specification evidence may keep old product names | excluded | Historical specs/00* evidence is not active agent configuration | true |
| excl-user-home | exclusion:user-home-settings | exclusion | User-home Grok Build or Cursor settings outside this repository | none | User-home settings stay unchanged | excluded | User-home settings are outside repository-owned configuration | true |
| excl-team-dashboard | exclusion:team-dashboard-rules | exclusion | Team dashboard rules stored outside this repository | none | Team-admin policy cannot be weakened here | excluded | Team dashboard rules are out of scope for a repository change | true |
| excl-device-management | exclusion:organization-device-management | exclusion | Organization device-management policies stored outside this repository | none | Organization policy stays unchanged | excluded | Organization device-management policies are out of scope | true |

## Implementation verification

- Specify CLI `1.0.7.dev0` reports default integration `grok`.
- `pnpm test --runInBand tests/grokBuildConfig.discovery.test.ts tests/grokBuildConfig.inventory.test.ts tests/grokBuildConfig.studioDocs.test.ts` is the repository verification suite.
- Agents Window: `.agents/skills/speckit-specify` and `.agents/skills/design` are present for invocation by name. This implementation ran inside Grok Build Agents Window.
- Terminal UI: default `grok inspect` skipped project instructions because this checkout was untrusted in the user trust store. Isolated `grok --trust inspect` with a temporary `GROK_HOME` listed root `AGENTS.md`, the `CLAUDE.md` include, and one project copy of each required skill name.
- Saved Studio Cursor agent start was skipped: no saved agent fixture and live `CURSOR_API_KEY` were used. Existing provider tests still resolve provider `cursor`, executable `agent`, and `CURSOR_API_KEY`.
- Follow-up search: remaining `Cursor` product wording in active skills is UI cursor-style language, recorded as excluded. Runtime and Studio UI compatibility labels remain where this inventory marked `retained-compatibility`.

