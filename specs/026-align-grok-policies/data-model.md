# Data Model: Align Configurations with Grok Build Policies

This feature stores review and configuration records as repository files. It adds no database tables.

## Review record

| Field | Rules |
| --- | --- |
| `id` | Stable inventory identifier, unique in the review. |
| `path` | Repository-relative path or documentation location. |
| `kind` | One of: instruction, skill, ignore, speckit, plan, env-example, worker-setup, operator-doc, exclusion. |
| `currentPurpose` | What the item does today. |
| `surfaces` | Agents Window, Terminal UI, Studio operator, or none. |
| `grokPolicy` | The current Grok Build rule that applies. |
| `disposition` | Exactly one of: `updated`, `retained-compatibility`, `relocated`, `excluded`. |
| `reason` | Required for every disposition. Compatibility and exclusion records must say why the old name or path remains. |
| `secretSafe` | Must be true. Usable credentials are forbidden. |

Validation:

- Every Cursor-related repository configuration appears once.
- A compatibility identifier may remain only with `retained-compatibility` and a reason.
- User-home, team-dashboard, and device-management settings are recorded as out of scope, not as repository updates.

## Project instruction

| Field | Rules |
| --- | --- |
| `location` | Root `AGENTS.md` is canonical. Nested `AGENTS.md` files apply to their subtree. |
| `audience` | Agents Window and Terminal UI. |
| `content` | Durable working rules only. Status reports and generated framework warnings are not policy. |
| `productName` | Grok Build, except retained compatibility identifiers. |
| `aliases` | Root `CLAUDE.md` includes `AGENTS.md`. Nested app `CLAUDE.md` files include the nested `AGENTS.md`. |

State:

- Before: root instruction files contain a completed broker report.
- After: root instruction files contain durable project guidance, and the broker report is relocated.

## Project skill

| Field | Rules |
| --- | --- |
| `name` | Matches the skill folder name. |
| `agentsWindowPath` | `.agents/skills/<name>/` |
| `terminalPath` | `.grok/skills/<name>/` |
| `description` | Required skill frontmatter so agents can discover it. |
| `contentHash` | Same skill name must have the same content on both surfaces. |

Validation:

- Spec Kit skills exist on both surfaces after the `grok` integration switch.
- Design skills currently only under `.agents/skills/` are mirrored to `.grok/skills/`.
- `.cursor/skills/speckit-*` is removed after Agents Window discovery uses `.agents/skills/`.
- A session loads one copy of each skill name.

## Workspace policy

| Field | Rules |
| --- | --- |
| `ignoreFile` | `.cursorignore` remains the Agents Window ignore file. |
| `sandbox` | Absent repository override means Grok Build defaults. |
| `permissions` | Absent repository override means Grok Build defaults. |
| `mcpAndHooks` | Absent unless a repository rule is required. |
| `terminalIgnore` | Terminal UI does not read `.cursorignore`; this limit is documented. |
| `dockerContext` | `.dockerignore` excludes `.cursor`, `.agents`, and `.grok`. |

## Spec Kit integration

| Field | Rules |
| --- | --- |
| `defaultIntegration` | `grok` after the switch. |
| `skillRoot` | `.grok/skills/speckit-*` for the Terminal UI and Spec Kit `grok` integration. |
| `legacyIntegration` | `cursor-agent` is uninstalled after Agents Window skills are available from `.agents/skills/`. |
| `managedFiles` | Specify CLI owns manifests and generated skills. |

## Studio Cursor agent setup

| Field | Rules |
| --- | --- |
| `provider` | Remains `cursor`. |
| `executable` | Remains `agent`. |
| `credential` | Remains `CURSOR_API_KEY`, server-side only. |
| `installSource` | Remains the published compatibility installer and digest-pinned worker artifact. |
| `docsName` | Operator docs use Grok Build and name the retained compatibility identifiers. |
| `approval` | Local runs keep the existing approval model; container runs keep `--force`. |

Validation:

- Existing saved Cursor agents still resolve.
- Example files contain placeholders only.
- English and Persian operator docs agree on name, credential, and approval behavior.
