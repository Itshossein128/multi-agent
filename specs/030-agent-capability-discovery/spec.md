# Feature Specification: Agent Capability Discovery and Manual Override

**Feature Branch**: `030-agent-capability-discovery`

**Created**: 2026-12-22

**Status**: Draft

**Input**: User description: "Implement automatic discovery AND manual entry/override for providers, models, and reasoning efforts in Multi-Agent Studio's agent configuration flow (cli, local and api backends), keeping credentials, executable allowlists and process spawning strictly server-side."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Pick from what is actually available (Priority: P1)

An operator configuring an agent selects a backend type. The form lists providers for that type and marks which are installed/configured on the server versus only suggested. After choosing a provider, the form loads the models and reasoning efforts that provider really offers, with a loading indicator and a refresh control. When live data cannot be obtained, curated suggestions appear along with a short, non-blocking explanation.

**Why this priority**: Static, partly wrong suggestions (for example API model names shown for a CLI provider) cause misconfigured agents. Accurate discovery is the core value.

**Independent Test**: Open the agent form with a CLI backend on a server where one provider is installed and one is not; confirm availability markers, that choosing the installed provider shows its models, and that the uninstalled one shows curated suggestions with an explanation.

**Acceptance Scenarios**:

1. **Given** the backend type is CLI, **When** the form loads, **Then** known providers plus any additional allowlisted executables found on the server are listed, each marked available or not.
2. **Given** a CLI provider that can list its models, **When** the user selects it, **Then** the discovered models are offered, with per-model reasoning efforts where the model identifier encodes one (e.g. `-low`, `-high`), and full model identifiers are preserved.
3. **Given** a provider that cannot list models (not installed, unauthenticated, no listing capability, timeout, or the server runs agents in an isolated worker environment), **When** the user selects it, **Then** curated defaults are shown, labelled "Curated fallback", with a message stating the reason and no secret values.
4. **Given** the backend type is local, **When** a local provider is reachable, **Then** its live models are listed; if unreachable, the form degrades gracefully with a message.
5. **Given** the backend type is API, **When** the form loads, **Then** providers are shown as configured or not based on server-side credentials, without revealing any secret; live model lists are used when credentials exist and the provider supports it, otherwise curated suggestions.
6. **Given** results were just loaded, **When** the user switches fields and returns, **Then** results appear quickly from a short-lived cache, and the Refresh control forces a fresh lookup.

---

### User Story 2 - Enter custom provider, model or reasoning effort (Priority: P1)

A user whose provider, model, or reasoning effort is not in any list can type it directly into each field. The value is accepted, saved, validated consistently (agent level and step-level override), and never silently replaced because it is absent from discovered results.

**Why this priority**: New models and providers appear faster than any catalog; the user must never be blocked.

**Independent Test**: Enter a custom provider ID, custom model ID and custom reasoning effort, save, reload, and run validation at agent and step level; all persist and pass.

**Acceptance Scenarios**:

1. **Given** the provider field, **When** the user types an ID not in the suggestions, **Then** the form offers an "add custom provider" hint and accepts it.
2. **Given** a manually entered model or reasoning effort not in the discovered list, **When** discovery results refresh or the provider changes within the same backend type, **Then** the manual value is retained.
3. **Given** a reasoning effort string that is non-empty, bounded in length, and free of whitespace and control characters, **When** the agent or a step override is validated, **Then** it is accepted for any provider; values that are empty, too long, or contain whitespace/control characters are rejected with a clear message.
4. **Given** built-in providers (`agy`, `codex`, `openai`), **When** reasoning effort options are requested, **Then** their known defaults are still returned.
5. **Given** the backend type is switched, **When** the user confirms, **Then** incompatible values are cleared; they are never cleared otherwise.
6. **Given** a field value, **When** displayed, **Then** a subtle badge shows `Live`, `Curated fallback`, or `Manual`.

---

### User Story 3 - Custom values run safely (Priority: P2)

When an agent with a custom reasoning effort executes via a CLI provider, known values are passed through the provider's existing conventions. Custom values are forwarded only where the provider supports them; otherwise they are ignored with a clear log note, and the run does not crash.

**Why this priority**: Prevents manual entry from breaking runs or enabling argument injection.

**Independent Test**: Run agents with known and custom efforts against each CLI provider and confirm the resulting arguments and that no run fails because of the custom value.

**Acceptance Scenarios**:

1. **Given** a known effort on `agy` or `codex`, **When** the agent runs, **Then** behavior is unchanged.
2. **Given** a custom effort on a provider with no convention for it, **When** the agent runs, **Then** it is ignored with a logged note and the run proceeds.

---

### User Story 4 - Remember my custom entries (Priority: P3)

Custom providers, models, and reasoning efforts a user has entered can be saved so they reappear as `Manual` suggestions in later agent forms. No secrets are ever stored in this catalog.

**Why this priority**: Convenience; the feature works without it.

**Independent Test**: Save an agent with custom values, open a new agent form, and see them as suggestions.

**Acceptance Scenarios**:

1. **Given** previously saved custom values, **When** a new agent form opens for the same scope, **Then** they appear as `Manual` suggestions.
2. **Given** a custom entry that looks like a credential, **When** the user saves, **Then** it is rejected from the catalog.

### Edge Cases

- Discovery times out, returns oversized output, or returns malformed lines (status lines such as "Fetching available models..." are ignored).
- Provider requires authentication that the server lacks: curated fallback plus an auth-required message, never exposing credentials.
- Provider executable is not on the server's allowlist: it is never run; reported as unavailable.
- Server runs agents in isolated worker mode: host-only paths are never shown; discovery runs in the worker if supported, otherwise curated defaults with explanation.
- Local provider endpoint is outside the permitted origin list: rejected.
- User changes provider rapidly: earlier in-flight lookups are cancelled and only the latest result is shown.
- Duplicate IDs across live, curated, and manual sources: shown once, preferring live.
- Existing saved agents using previously valid values continue to validate unchanged.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST define a shared catalog contract describing providers (id, optional label, backend type, availability, source, optional executable and message), models (id, optional label, optional reasoning efforts, source), and reasoning efforts (value, optional label, source), where source is live, curated, or manual.
- **FR-002**: The system MUST provide authenticated, read-only discovery of providers for a given backend type (cli, api, local), following existing Studio access conventions.
- **FR-003**: The system MUST provide read-only discovery of models and reasoning efforts for a selected provider, reporting overall source (live, curated, or mixed) and an optional explanatory message.
- **FR-004**: For CLI, the system MUST list known providers (`codex`, `claude-code`, `agy`, `cursor`, `grok`) plus other allowlisted executables found on the server, with availability.
- **FR-005**: For `agy`, the system MUST list models from the tool's model listing, ignore non-model status lines, preserve full model IDs, and derive per-model reasoning efforts encoded in IDs.
- **FR-006**: For `cursor`, the system MUST attempt model listing using server-side credentials and, if unauthenticated, return curated results with a clear message that never leaks credentials.
- **FR-007**: For other CLI providers without a listing capability or not installed, the system MUST return curated defaults and still report executable availability.
- **FR-008**: The system MUST only execute allowlisted executables, using explicit argument lists (never shell strings), strict timeouts, and bounded output.
- **FR-009**: In isolated worker mode, the system MUST NOT expose host-only paths and MUST either discover inside the worker or return curated defaults with an explanation.
- **FR-010**: For local providers, the system MUST honor the existing origin allowlist and list live models from supported local servers (Ollama, LM Studio), falling back gracefully when unreachable.
- **FR-011**: For API providers, the system MUST report configured status from server-side credential presence without exposing secrets, use live lists when possible, and otherwise return curated suggestions.
- **FR-012**: The system MUST cache discovery results briefly per backend type, provider, and executable/endpoint, with an explicit refresh bypass.
- **FR-013**: Validation MUST accept custom provider names, custom model IDs, and custom reasoning efforts (non-empty, bounded, no whitespace or control characters) consistently at the agent and step-override levels, while retaining known defaults for built-in providers.
- **FR-014**: CLI execution MUST pass known efforts through existing conventions and handle custom efforts safely (forward only where supported, otherwise ignore with a log note) without crashing.
- **FR-015**: The agent form MUST load providers on backend type change, and models and reasoning efforts on provider change, with a loading indicator, debouncing, cancellation of superseded requests, and a manual Refresh control.
- **FR-016**: The `agy` provider's fallback suggestions MUST NOT be API model names.
- **FR-017**: Provider, model, and reasoning effort fields MUST each allow free-form entry alongside suggestions, with a visible way to add a custom provider.
- **FR-018**: The form MUST NOT clear manually entered model or reasoning effort values merely because they are absent from discovered lists; incompatible values are cleared only on backend type change or explicit request.
- **FR-019**: The form MUST show a source indicator (`Live`, `Curated fallback`, `Manual`) and any non-blocking server message.
- **FR-020**: The system SHOULD allow saving custom providers, models, and reasoning efforts for reuse as suggestions, scoped to the user or organization, without storing secrets.
- **FR-021**: Credentials, allowlists, executable paths, and process spawning MUST remain server-side and never appear in discovery responses.
- **FR-022**: Automated tests MUST cover discovery parsing (including status lines, auth failure fallback, Ollama and LM Studio responses), allowlist/timeout/worker-mode behavior, validation with discovered and custom values, and the form's auto-fetch, refresh, manual entry, and fallback display.

### Key Entities

- **Capability Catalog**: Providers, models, and reasoning efforts offered for a backend type/provider, each tagged with source and availability.
- **Provider Entry**: Identifier, label, backend type, availability, source, optional executable name, optional message.
- **Model Entry**: Identifier, label, supported reasoning efforts, source.
- **Reasoning Effort Entry**: Value, label, source.
- **Custom Catalog Entry**: User- or organization-saved provider, model, or effort, containing no secrets.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can select an available provider and one of its discovered models in under 30 seconds without typing.
- **SC-002**: 100% of custom values meeting the format rules save and pass validation at agent and step levels; 100% of values violating them are rejected with a clear message.
- **SC-003**: Discovery results display within 3 seconds in 95% of requests, and repeat requests within the cache window display within 1 second.
- **SC-004**: When discovery fails, 100% of cases show usable curated suggestions plus a reason, and the user can still complete configuration.
- **SC-005**: No discovery response or log contains secret values or host-only paths (verified by tests).
- **SC-006**: No manually entered value is silently removed in tested flows.
- **SC-007**: All existing agents validate and run unchanged after release.

## Assumptions

- Existing Studio authentication, authorization, and rate conventions apply to the new read-only discovery endpoints.
- Discovery uses a short timeout (a few seconds) and a cache lifetime of about one minute.
- Saved custom entries are scoped to the organization (existing tenancy model); a per-user scope is out of scope for this version.
- Curated defaults for providers lacking listing support are maintained in the product and may lag the real offerings.
- Providers without a known convention for custom reasoning efforts ignore them at runtime rather than failing.
- Compatibility identifiers for the `cursor` CLI backend remain unchanged.
