# Implementation Plan: Agent Capability Discovery and Manual Override

**Branch**: `030-agent-capability-discovery` | **Date**: 2026-12-22 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/030-agent-capability-discovery/spec.md`

## Summary

Add a read-only, server-side discovery service (providers, models, reasoning efforts per backend type) exposed through two Studio routes, relax reasoning-effort validation so custom slugs are accepted everywhere, make CLI execution tolerant of custom efforts, and rework `AgentBackendPanel` to consume discovery with free-form entry, source badges, refresh and cancellation. Optional org-scoped persistence of manual entries is delivered last (P3).

## Technical Context

**Language/Version**: TypeScript (Node.js 20+, pnpm 10.17.0 monorepo); Next.js (web)

**Primary Dependencies**: Hono (studio routes), `node:child_process` `execFile`/`spawn`, `fetch`, React, existing `@multi-agent/types`

**Storage**: Existing Studio PostgreSQL for the optional custom catalog (new migration `033_agent_custom_catalog.sql`, org-scoped, RLS like prior tenant migrations); discovery cache is in-process memory (TTL)

**Testing**: Jest (`pnpm test --runInBand`), React Testing Library for `AgentBackendPanel`

**Target Platform**: Linux/macOS/Windows server; browser UI

**Project Type**: Web application monorepo (`apps/web`, `apps/server`, `src/`, `packages/types`)

**Performance Goals**: Discovery <3s p95 (per-subprocess timeout ~4s hard cap), cached repeat <1s; cache TTL 60s

**Constraints**: No secrets/host paths in responses or logs; only allowlisted executables, argv arrays, bounded stdout/stderr (reuse `maxOutputBytes`); container worker mode never resolves host paths; local URLs limited by `localRuntimePolicyFromEnvironment`

**Scale/Scope**: ~5 known CLI providers + allowlist extras; tens of models per provider; per-org custom catalog capped (e.g. 200 entries)

## Constitution Check

`.specify/memory/constitution.md` is the unfilled template, so no constitution gates apply. Repository policy from root `AGENTS.md` is used as the gate instead:

| Gate | Status |
|------|--------|
| Secrets stay server-side, never in responses/examples | PASS: responses carry only availability + messages; executable reported by bare name |
| Credential broker for production delivery | PASS: `cursor` listing reuses the worker credential resolver, no new secret path |
| Compatibility identifiers (`cursor`, `agent`, `CURSOR_API_KEY`) preserved | PASS |
| Verification: `pnpm test --runInBand`, server + web builds | Planned in quickstart |
| `graphify update .` after code changes | Planned |

Post-design re-check: PASS (no new violations; see Complexity Tracking, empty).

## Project Structure

### Documentation (this feature)

```text
specs/030-agent-capability-discovery/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── capabilities-api.md
└── tasks.md              # created by /speckit-tasks
```

### Source Code (repository root)

```text
packages/types/src/
├── capabilityCatalog.ts          # NEW: catalog types + isValidReasoningEffortValue / slug rules
├── index.ts                      # relax reasoningEffort type to KnownEffort | (string & {}); re-export
├── agentConfiguration.ts         # reasoningEffortOptions keeps defaults; validate custom slugs
└── agentStepConfig.ts            # same slug validation for step override

src/agents/runtime/
├── capabilityDiscovery/          # NEW
│   ├── index.ts                  # CapabilityDiscoveryService (cache, dispatch)
│   ├── cliDiscovery.ts           # provider detection, bounded execFile runner
│   ├── parsers.ts                # parseAgyModels, parseAgentModels, deriveEfforts
│   ├── localDiscovery.ts         # Ollama /api/tags, LM Studio /v1/models
│   ├── apiDiscovery.ts           # credential-presence + optional live list
│   └── curated.ts                # curated defaults per provider
└── cliAgentExecutor.ts           # custom-effort tolerance in agyArgs / applyCodexReasoningEffortArgs

apps/server/src/api/studio/
├── capabilityRoutes.ts           # NEW: GET /agents/capabilities, /agents/models, custom catalog CRUD
├── agentRoutes.ts                # register capability routes BEFORE "/agents/:id"
└── agentService.ts               # reuse local policy helper (no behavior change)

infrastructure/studio/migrations/033_agent_custom_catalog.sql   # NEW (P3)

apps/web/src/
├── lib/agentConfiguration.ts     # BACKEND_PROVIDERS stays as offline fallback
├── lib/capabilityDiscovery.ts    # NEW: fetch client, debounce, AbortController, types
└── components/agents/AgentBackendPanel.tsx   # discovery-driven combos, badges, Refresh

tests/
├── capabilityParsers.test.ts
├── capabilityDiscoveryService.test.ts   # allowlist, timeout, container mode, cache
├── capabilityRoutes.test.ts
├── agentReasoningEffort.test.ts         # extended: custom values
└── agentBackendPanelDiscovery.test.tsx
```

**Structure Decision**: Pure parsing/detection logic lives in `src/agents/runtime/capabilityDiscovery/` beside the executor so it reuses allowlist/spawn helpers; Hono routes in `apps/server` stay thin; shared contracts in `packages/types`; the UI calls the existing `/api/execution/studio/...` proxy path used by other agent panels.

## Complexity Tracking

No constitution violations to justify.
