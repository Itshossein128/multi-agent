# Research: Agent Capability Discovery

## R1. Reasoning-effort validation
- **Decision**: Keep the known union as `KnownReasoningEffort`; widen the field type to `KnownReasoningEffort | (string & {})`. Validation accepts any value matching `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$` (no whitespace/control chars). `reasoningEffortOptions(backend)` still returns built-in defaults and is used for suggestions, not as a hard allowlist.
- **Rationale**: Satisfies FR-013 while keeping autocomplete and existing tests; one shared helper is used by `validateAgent` and `agentStepConfig`.
- **Alternatives**: Drop the type entirely to `string` (loses known-value typing); allowlist-only with a "custom" flag (extra schema field, migration burden).

## R2. Where discovery runs
- **Decision**: In `src/agents/runtime/capabilityDiscovery/`, instantiated by the server and injected into routes.
- **Rationale**: Reuses `cliRuntimePolicyFromEnvironment`, `resolveCliSpawnExecutable`, `cliExecutableAvailable`, `defaultCliExecutable`, `localRuntimePolicyFromEnvironment`.
- **Alternatives**: Putting it in `apps/server` (would duplicate runtime policy imports).

## R3. Subprocess safety
- **Decision**: `execFile` with argv array, `timeout` ≈ 4s, `maxBuffer` = policy `maxOutputBytes` (capped lower, e.g. 256 KB), `shell: false`, minimal env (PATH + the one credential the provider needs, resolved server-side). Executable must be a known provider default, or listed in `CLI_AGENT_ALLOWED_EXECUTABLES`; a request-supplied `executable` is honored only if it matches the allowlist.
- **Rationale**: Matches FR-008; stderr is sanitized and never returned verbatim, only mapped to messages like "authentication required".

## R4. Provider-specific listing
- **agy**: `agy models`; split lines on tab; require `id\tlabel` shape, ignore lines without a tab or starting with status text (e.g. `Fetching`). Efforts derived from `-(none|low|medium|high|xhigh|max)$` suffix; base ID preserved intact.
- **cursor (`agent`)**: `agent models`, falling back to `--list-models` if the first exits non-zero with "unknown command". Auth failures (exit non-zero + auth/login text) → curated + message.
- **codex / claude-code / grok / custom**: no known listing subcommand → curated + `available` from executable detection.
- **Container mode** (`CLI_WORKER_MODE=container`): host PATH detection is meaningless; report `available` as unknown-by-host (`available: true` for known providers baked into the image only if the image list says so, else curated message "discovery runs in worker image; showing curated defaults"). No host paths emitted. In-worker execution is deferred.
- **Alternatives**: Docker exec per request (slow, needs docker socket exposure).

## R5. Local and API providers
- **Local**: reuse origin allowlist; `/api/tags` (Ollama) → `models[].name`; `/v1/models` (LM Studio) → `data[].id`; 3s fetch timeout via `AbortSignal.timeout`; failure → curated + message.
- **API**: `available` = server-side credential presence (boolean only). Live listing is optional per provider (OpenAI-compatible `/v1/models`); in this iteration only presence + curated are mandatory, live listing for OpenAI behind the same timeout.

## R6. Caching
- **Decision**: In-memory `Map` keyed by `type|provider|executable|baseUrl` with 60s TTL, in-flight de-duplication, `refresh=true` bypass. Not keyed per principal because responses contain no tenant data (custom catalog entries merged after the cache).

## R7. Frontend behavior
- **Decision**: `<input list>` + `<datalist>` (already used) fed by discovery; 250ms debounce on provider/baseUrl/executable edits; `AbortController` per request; Refresh button sends `refresh=true`. Reasoning effort becomes an input+datalist for all backends. Clearing only occurs on backend-type change (existing behavior).
- **Alternatives**: Select with "Custom…" (extra interaction, harder to test).

## R8. Custom catalog persistence (P3)
- **Decision**: Org-scoped table `studio_agent_custom_catalog(organization_id, kind, value, created_by, created_at)`, unique on (org, kind, value), kind ∈ provider|model|reasoningEffort, same slug validation plus a credential-likeness rejection (reuse `credentialIssues`). Endpoints `GET/POST/DELETE` under `/agents/catalog/custom`; entries merged into discovery responses with `source: "manual"`. Permission: read = any member, write = `resources.write`.
- **Alternatives**: Browser localStorage (not shared, no org scope).

## R9. Route ordering and auth
- Register `/agents/capabilities`, `/agents/models`, `/agents/catalog/custom` before `/agents/:id`; reads use the existing principal middleware; no extra permission beyond authenticated membership. Resolves the spec assumption.
