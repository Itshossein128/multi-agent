# Data Model

## Shared types (`packages/types/src/capabilityCatalog.ts`)

| Type | Fields |
|------|--------|
| `CatalogSource` | `"live" \| "curated" \| "manual"` |
| `DiscoveredProvider` | `id: string`, `label?`, `backendType: "cli"\|"api"\|"local"`, `available: boolean`, `source: CatalogSource`, `executable?: string` (bare name, never a host path), `message?` |
| `DiscoveredModel` | `id: string`, `label?`, `reasoningEfforts?: string[]`, `source: CatalogSource` |
| `DiscoveredReasoningEffort` | `value: string`, `label?`, `source: CatalogSource` |
| `ProviderCatalogResponse` | `type`, `providers: DiscoveredProvider[]`, `message?` |
| `ModelCatalogResponse` | `type`, `provider`, `models`, `reasoningEfforts`, `source: "live"\|"curated"\|"mixed"`, `message?`, `fetchedAt` |

Validation: `isValidReasoningEffortValue(v)` → `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`. Provider IDs and model IDs: non-empty, ≤128 chars, no control characters (model IDs may contain `/`, `:`, `@`, spaces disallowed).

## Cache entry (in memory)
`key = type|provider|executable|baseUrl` → `{ value: ModelCatalogResponse, expiresAt }`; TTL 60s.

## Custom catalog (P3, PostgreSQL)
`studio_agent_custom_catalog`
- `id uuid pk`, `organization_id` (FK `studio_organizations`), `kind` (`provider|model|reasoningEffort`), `provider text null` (scope for model/effort), `value text`, `created_by`, `created_at`
- Unique `(organization_id, kind, coalesce(provider,''), value)`; check on `char_length(value) BETWEEN 1 AND 128`; RLS consistent with tenant migrations.
- Never stores secrets; writes reject values flagged by credential detection.

## Existing types touched
- `AgentModelSettings.reasoningEffort`: `KnownReasoningEffort | (string & {})`.
