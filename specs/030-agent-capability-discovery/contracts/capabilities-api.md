# Contract: Capability Discovery API

Mounted on the Studio app (proxied by web as `/api/execution/studio/...`). Auth: existing principal middleware. All responses `200` JSON unless noted; discovery failures degrade to `source: "curated"` with `message` instead of 5xx.

## GET /agents/capabilities?type=cli|api|local[&refresh=true]

Response:
```json
{
  "type": "cli",
  "providers": [
    { "id": "agy", "label": "Antigravity", "backendType": "cli", "available": true, "source": "live", "executable": "agy" },
    { "id": "grok", "backendType": "cli", "available": false, "source": "curated", "message": "Executable not found on server." }
  ]
}
```
Errors: `400` invalid `type`.

## GET /agents/models?type=&provider=[&baseUrl=][&executable=][&refresh=true]

Response:
```json
{
  "type": "cli", "provider": "agy", "source": "live",
  "models": [{ "id": "gemini-3-pro-high", "label": "Gemini 3 Pro (High)", "reasoningEfforts": ["high"], "source": "live" }],
  "reasoningEfforts": [{ "value": "low", "source": "curated" }, { "value": "high", "source": "curated" }],
  "message": null, "fetchedAt": "2026-12-22T00:00:00.000Z"
}
```
Rules:
- `executable` accepted only if it is a known default or matches `CLI_AGENT_ALLOWED_EXECUTABLES`; otherwise `400`.
- `baseUrl` (local) must satisfy the local origin allowlist; otherwise `400`.
- Messages are fixed phrases (e.g. "Authentication required", "Timed out", "Executable not found", "Discovery runs in the worker image; showing curated defaults"). Raw stderr, env values, and absolute paths never appear.
- Custom catalog entries for the organization are appended with `source: "manual"` (de-duplicated, live wins).

## Custom catalog (P3)
- `GET /agents/catalog/custom` → `{ entries: [{ id, kind, provider?, value }] }`
- `POST /agents/catalog/custom` body `{ kind, provider?, value }` (`resources.write`) → `201`; `400` on invalid/credential-like value
- `DELETE /agents/catalog/custom/:id` (`resources.write`)
