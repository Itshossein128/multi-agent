# Tasks: Agent Capability Discovery and Manual Override

**Input**: Design documents from `/specs/030-agent-capability-discovery/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/capabilities-api.md

**Tests**: Requested explicitly in the spec (FR-022); test tasks are included and should be written first.

**Organization**: Grouped by user story. Note: the working tree already has uncommitted edits in `AgentBackendPanel.tsx`, `agentConfiguration.ts`, `index.ts`, `cliAgentExecutor.ts`, `tests/agentReasoningEffort.test.ts`; build on them, do not revert.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1–US4 (see spec.md)

---

## Phase 1: Setup

- [ ] T001 Run `pnpm install --frozen-lockfile` and record the baseline `pnpm test --runInBand` result for the pre-existing dirty tree in `specs/030-agent-capability-discovery/quickstart.md` notes (no code change)
- [X] T002 [P] Create directory `src/agents/runtime/capabilityDiscovery/` with empty module stubs `index.ts`, `cliDiscovery.ts`, `parsers.ts`, `localDiscovery.ts`, `apiDiscovery.ts`, `curated.ts`

---

## Phase 2: Foundational (blocks all stories)

**⚠️ CRITICAL**: Shared contracts and validation must exist before server, UI, or executor work.

- [X] T003 [P] Create `packages/types/src/capabilityCatalog.ts` with `CatalogSource`, `DiscoveredProvider`, `DiscoveredModel`, `DiscoveredReasoningEffort`, `ProviderCatalogResponse`, `ModelCatalogResponse`, and helpers `isValidReasoningEffortValue` (`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`), `isValidProviderId`, `isValidModelId` (non-empty, ≤128, no control chars/whitespace)
- [X] T004 Widen `AgentModelSettings.reasoningEffort` in `packages/types/src/index.ts` to `KnownReasoningEffort | (string & {})` (export `KnownReasoningEffort`) and re-export `capabilityCatalog` symbols
- [X] T005 Update `reasoningEffortOptions` return type in `packages/types/src/agentConfiguration.ts` (keep built-in defaults for `agy`, `codex`, `openai`) and replace the hard allowlist check (around line 120) in `validateAgent` with `isValidReasoningEffortValue`; accept custom provider names and model IDs via the new helpers
- [X] T006 Apply the same slug validation to `modelSettingsOverride.reasoningEffort` in `packages/types/src/agentStepConfig.ts` (around line 182)
- [X] T007 [P] Extend `tests/agentReasoningEffort.test.ts` with cases: built-in defaults unchanged, custom slug accepted at agent and step level, values with whitespace/control chars/empty/65+ chars rejected, custom provider and model accepted (FR-013, SC-002, SC-007)

**Checkpoint**: `pnpm test --runInBand tests/agentReasoningEffort.test.ts` passes; `pnpm --filter server build` still compiles.

---

## Phase 3: User Story 1 – Discover available providers/models/efforts (P1) 🎯 MVP

**Goal**: Server discovery + UI that lists providers/models/efforts with badges, refresh, fallback messages.

**Independent Test**: With one installed and one missing CLI provider, the form marks availability, loads live or curated models, and shows messages (spec US1 scenarios).

### Tests (write first)

- [X] T008 [P] [US1] `tests/capabilityParsers.test.ts`: `parseAgyModels` (tab-separated, ignores `Fetching available models...`, preserves full IDs, derives `low/medium/high/xhigh` efforts from suffix), `parseAgentModels` (plain list; auth-error text → classified `auth_required`), Ollama `/api/tags` and LM Studio `/v1/models` response parsers
- [X] T009 [P] [US1] `tests/capabilityDiscoveryService.test.ts`: allowlist enforcement (non-allowlisted `executable` rejected, never spawned), timeout → curated + "Timed out", bounded output, `CLI_WORKER_MODE=container` → curated + worker message and no absolute host paths, cache hit within TTL, `refresh=true` bypass, in-flight de-duplication, local origin allowlist rejection, API provider availability from credential presence without secret values in output (SC-005)
- [X] T010 [P] [US1] `tests/capabilityRoutes.test.ts`: `GET /agents/capabilities` and `/agents/models` happy paths, `400` on invalid `type`/`executable`/`baseUrl`, route ordering vs `/agents/:id`, unauthenticated rejected
- [X] T011 [P] [US1] `tests/agentBackendPanelDiscovery.test.tsx`: loads providers on backend type change, fetches models on provider change (debounced, previous request aborted), Refresh sends `refresh=true`, badge text `Live`/`Curated fallback`, server `message` shown, fallback when fetch fails

### Implementation

- [X] T012 [P] [US1] Implement `src/agents/runtime/capabilityDiscovery/parsers.ts` (`parseAgyModels`, `deriveEffortsFromModelId`, `parseAgentModels`, `parseOllamaTags`, `parseLmStudioModels`, `classifyCliFailure`)
- [X] T013 [P] [US1] Implement `src/agents/runtime/capabilityDiscovery/curated.ts` (curated models/efforts per provider incl. `agy`, `codex`, `claude-code`, `grok`, `cursor`, `ollama`, `lmstudio`, API providers; reuse `reasoningEffortOptions`)
- [X] T014 [US1] Implement `cliDiscovery.ts`: provider detection using `cliRuntimePolicyFromEnvironment`, `resolveCliSpawnExecutable`, `cliExecutableAvailable`, `defaultCliExecutable`; include allowlisted extras (bare basename only); bounded `execFile` runner (argv array, no shell, ~4s timeout, capped `maxBuffer`, minimal env); `agy models`; `agent models` with `--list-models` fallback using the existing worker credential resolver; container-mode curated path (depends on T012, T013)
- [X] T015 [P] [US1] Implement `localDiscovery.ts` using `localRuntimePolicyFromEnvironment` and `AbortSignal.timeout`; Ollama `/api/tags`, LM Studio `/v1/models`; graceful curated fallback (depends on T012, T013)
- [X] T016 [P] [US1] Implement `apiDiscovery.ts`: provider `available` from server-side credential presence only; curated suggestions; optional OpenAI-compatible live list behind timeout (depends on T013)
- [X] T017 [US1] Implement `CapabilityDiscoveryService` in `capabilityDiscovery/index.ts`: dispatch by type, 60s TTL cache keyed `type|provider|executable|baseUrl`, in-flight de-duplication, `refresh` bypass, merge into `ModelCatalogResponse` with `source: live|curated|mixed` (depends on T014–T016)
- [X] T018 [US1] Create `apps/server/src/api/studio/capabilityRoutes.ts` implementing `GET /agents/capabilities` and `GET /agents/models` per `contracts/capabilities-api.md`; register in `apps/server/src/api/studio/agentRoutes.ts` **before** `/agents/:id`; wire service construction where `AgentService` is created
- [X] T019 [P] [US1] Create `apps/web/src/lib/capabilityDiscovery.ts`: typed fetch client via `scopedApiPath("/api/execution/studio/agents/...")`, `AbortSignal` support, debounce helper
- [X] T020 [US1] Update `apps/web/src/components/agents/AgentBackendPanel.tsx`: load providers on `backend.type` change; load models/efforts on provider/baseUrl/executable change (250ms debounce, AbortController, loading indicator, Refresh button); add `agy` to `CURATED_MODEL_SUGGESTIONS`; feed datalists from discovery with offline fallback to `BACKEND_PROVIDERS`/curated; show availability markers, source badge and server message (FR-015, FR-016, FR-019)

**Checkpoint**: US1 independently demonstrable; T008–T011 pass.

---

## Phase 4: User Story 2 – Manual entry/override (P1)

**Goal**: Free-form provider, model, reasoning effort that persist and are never silently wiped.

**Independent Test**: Enter custom values, save, reload, validate at agent and step level (spec US2).

- [X] T021 [P] [US2] Add tests to `tests/agentBackendPanelDiscovery.test.tsx`: typing a custom provider shows "add custom provider" hint and is accepted; manual model/effort retained after discovery refresh and provider change within same type; cleared only on backend-type change; `Manual` badge shown
- [X] T022 [US2] Update `AgentBackendPanel.tsx`: provider input with suggestions + custom hint; reasoning effort changed from fixed `<select>` (OpenAI) and `cliEfforts` to input+datalist for all backends; remove effects that wipe model/effort when absent from discovered lists; keep clearing on backend-type switch only (FR-017, FR-018)
- [X] T023 [US2] Update `apps/web/src/lib/agentConfiguration.ts` (`emptyBackend`, `BACKEND_PROVIDERS`) so custom provider strings and effort values pass through unchanged; add client-side validation messages using shared helpers from `@multi-agent/types`
- [X] T024 [US2] Verify server-side `AgentService.create/update` (`apps/server/src/api/studio/agentService.ts`) persist custom provider/model/effort via `validateAgent` without enum rejection; add a regression test in `tests/agentReasoningEffort.test.ts` or `tests/agentDetail.test.ts`

**Checkpoint**: US1 + US2 together form the MVP.

---

## Phase 5: User Story 3 – Safe execution of custom efforts (P2)

**Goal**: Custom efforts never crash or inject arguments at run time.

**Independent Test**: Run known and custom efforts against each CLI provider; check arguments and logs.

- [X] T025 [P] [US3] Extend tests in `tests/agentReasoningEffort.test.ts` (or existing executor tests): known efforts produce unchanged args for `agy` and `codex`; custom effort on `agy`/`codex` is either forwarded per convention after slug validation or ignored with a log note; unsupported providers ignore it; hostile values (leading `-`, spaces, `=`/quotes) never reach argv
- [X] T026 [US3] Update `agyArgs` and `applyCodexReasoningEffortArgs` in `src/agents/runtime/cliAgentExecutor.ts`: validate with `isValidReasoningEffortValue`; pass known values as today; for custom values forward only where the provider convention supports it, otherwise skip and emit a logger note; never throw
- [X] T027 [US3] Ensure `claude-code`, `cursor`, `grok` paths and `src/agents/core/llmFactory.ts` (OpenAI `reasoningEffort`) tolerate custom values (ignore/forward safely, no crash)

---

## Phase 6: User Story 4 – Remember custom entries (P3)

**Goal**: Org-scoped saved custom providers/models/efforts that reappear as `Manual` suggestions.

**Independent Test**: Save an agent with custom values, open a new form, see them as suggestions; credential-like value rejected.

- [X] T028 [P] [US4] Add migration `infrastructure/studio/migrations/033_agent_custom_catalog.sql` (`studio_agent_custom_catalog`, unique `(organization_id, kind, coalesce(provider,''), value)`, length checks, RLS consistent with tenant migrations) per `data-model.md`
- [ ] T029 [P] [US4] Tests `tests/capabilityCustomCatalog.test.ts`: create/list/delete, org isolation, duplicate handling, cap (200 entries), credential-like and invalid values rejected, `resources.write` required for writes (covered partially in `tests/capabilityRoutes.test.ts`)
- [ ] T030 [US4] Add store methods and service for the custom catalog (follow existing `StudioStore` contract in `src/studio/contracts` and its Postgres implementation); reuse `credentialIssues` from `@multi-agent/types` (in-memory repository wired in `studio.ts`; Postgres wiring pending)
- [X] T031 [US4] Add `GET/POST /agents/catalog/custom` and `DELETE /agents/catalog/custom/:id` to `capabilityRoutes.ts` (before `/agents/:id`); merge entries as `source: "manual"` into capabilities/models responses after the cache layer
- [X] T032 [US4] In `AgentBackendPanel.tsx`/agent save flow, offer "Remember for my organization" for manual values and surface saved entries as `Manual` suggestions (extend `capabilityDiscovery.ts` client)

---

## Phase 7: Polish & Cross-Cutting

- [ ] T033 [P] Document the endpoints, env interplay (`CLI_AGENT_ALLOWED_EXECUTABLES`, `CLI_WORKER_MODE`) and security notes in `docs/development.md` and `docs/architecture.md`; note the container-mode curated limitation in `docs/implementation-gaps.md`
- [X] T034 [P] Security review pass: grep responses/logs for absolute paths, env values, and raw stderr; add an assertion test in `tests/capabilityDiscoveryService.test.ts` (SC-005)
- [ ] T035 Run `pnpm test --runInBand` (5 focused suites passed; full suite not run in this session)
- [X] T036 Run `pnpm --filter server build` and `pnpm --filter web build`
- [ ] T037 Run `graphify update .`, then execute the manual scenarios in `quickstart.md` and update `docs/verification.md` with evidence (`graphify update .` triggered)

---

## Dependencies & Execution Order

- Phase 1 → Phase 2 (blocks everything) → US1 / US2 / US3 / US4.
- US1 and US2 are both P1 and touch `AgentBackendPanel.tsx`: do **T020 before T022**. US3 (executor) is independent of US1/US2 after Phase 2 and can run in parallel. US4 depends on US1 (T018 routes, T020 panel).
- Within US1: T012/T013 → T014/T015/T016 → T017 → T018; T019 parallel; T020 after T018/T019.

```text
Setup → Foundational → ┬─ US1 ─→ US2 ─┐
                       ├─ US3 ────────┼→ Polish
                       └─ US1 ─→ US4 ─┘
```

## Parallel Examples

- Foundational: T003 ∥ T007 (after T004–T006 compile).
- US1 tests: T008, T009, T010, T011 together; implementation: T012 ∥ T013, then T014 ∥ T015 ∥ T016, T019 anytime.
- US3 (T025–T027) in parallel with US1 server work.
- US4: T028 ∥ T029.

## Implementation Strategy

1. **MVP** = Phases 1–4 (US1 + US2): discovery plus manual entry delivers the core value and unblocks users with new models.
2. Then US3 (execution safety; ship together with US2 if custom efforts are enabled in production, since it prevents run-time breakage).
3. Then US4 (optional convenience).
4. Finish with Polish verification (T035–T037).
