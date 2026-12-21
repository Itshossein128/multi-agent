# Contract: Grok Build Discovery

This contract describes what a developer session must discover after the update.

## Instructions

| Surface | Must discover | Must not load as policy |
| --- | --- | --- |
| Agents Window | Root `AGENTS.md` durable project guidance | Broker completion report, generated Next.js warning as repository policy |
| Terminal UI | Root `AGENTS.md` durable project guidance | A second full copy of the same guidance from `CLAUDE.md` |

Nested app sessions may also load the nested `AGENTS.md` for that package.

## Skills

| Surface | Canonical location |
| --- | --- |
| Agents Window | `.agents/skills/` |
| Terminal UI | `.grok/skills/` |

Required skill names include every current project skill:

- Spec Kit: `speckit-analyze`, `speckit-checklist`, `speckit-clarify`, `speckit-constitution`, `speckit-converge`, `speckit-implement`, `speckit-plan`, `speckit-specify`, `speckit-tasks`, `speckit-taskstoissues`
- Design: `banner-design`, `brand`, `design`, `design-system`, `slides`, `ui-styling`, `ui-ux-pro-max`

A skill invoked by name on either surface resolves to one content version.

## Workspace policy

- Agents Window continues to honor `.cursorignore`.
- Missing sandbox, permissions, MCP, and hooks files mean documented Grok Build defaults.
- Team-admin and machine policy can override repository settings and cannot be weakened here.

## Verification commands

When the Terminal UI CLI is installed:

```powershell
grok inspect
```

The inspect output must list the root instruction file and the Terminal UI skill names above.

Agents Window verification is a clean session at the repository root that can invoke `/speckit-specify` and a design skill by name.
