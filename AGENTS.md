# Multi-Agent Studio

This repository is developed with Grok Build. Root `AGENTS.md` is the durable project instruction file for both the Agents Window and the Terminal UI. Nested `apps/web/AGENTS.md` and `apps/docs/AGENTS.md` are Next.js generated files and are not repository policy.

## Local setup and verification

Follow [`docs/development.md`](docs/development.md) for the full local runbook.

```bash
pnpm install --frozen-lockfile
pnpm db:dev:up
pnpm db:migrate
pnpm dev
```

Verification:

```bash
pnpm test --runInBand
pnpm --filter server build
pnpm --filter web build
```

Prerequisites: Node.js 20+, pnpm `10.17.0`, and Docker for PostgreSQL. The docs site also needs Node.js 22.15+. Server settings load from `apps/server/.env`. Web settings load from `apps/web/.env.local`. The variable catalog is [`.env.example`](.env.example).

## Monorepo layout

- `apps/web` — Next.js Studio control plane
- `apps/server` — TypeScript execution server
- `apps/docs` — Fumadocs documentation site
- `src/` — shared runtime, tools, memory, and the credential broker
- `packages/types` — shared TypeScript contracts
- `infrastructure/` — Docker worker image, compose files, and migrations
- `docs/` — canonical operator and architecture documentation
- `tests/` — Jest suites

Current architecture, gaps, and verification evidence live in [`docs/architecture.md`](docs/architecture.md), [`docs/implementation-gaps.md`](docs/implementation-gaps.md), and [`docs/verification.md`](docs/verification.md). Historical notes under `docs/history/` are not always-loaded agent policy.

## Credentials

Keep secrets server-side. Do not commit `apps/server/.env`, `apps/web/.env.local`, API keys, tokens, or live credentials. Do not copy usable secrets into agent instructions, skills, examples, or review inventories. Use placeholders from `.env.example`. Production credential delivery goes through the credential broker; details are in [`docs/deferred-credential-gateway.md`](docs/deferred-credential-gateway.md).

Studio still uses compatibility identifiers for saved CLI agents: provider `cursor`, executable `agent`, and server-side `CURSOR_API_KEY`. Those names stay in place so existing agents keep running. Operator setup for that backend is documented in [`docs/development.md`](docs/development.md).

## Grok Build workspace

- Agents Window skills: `.agents/skills/`
- Terminal UI skills: `.grok/skills/`
- Agents Window ignore file: `.cursorignore`
- Spec Kit default integration: `grok`

`.cursorignore` is an Agents Window control. The Terminal UI does not read it. Ignore files are not a security boundary. Repository sandbox, permissions, MCP, and hooks stay on current Grok Build defaults unless a later change adds an explicit project rule.

Do not treat generated Next.js warnings in nested app `AGENTS.md` files as repository policy.
