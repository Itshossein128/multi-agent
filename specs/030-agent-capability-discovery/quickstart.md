# Quickstart: Validating Capability Discovery

## Prerequisites
Follow [docs/development.md](../../docs/development.md): `pnpm install --frozen-lockfile`, `pnpm db:dev:up`, `pnpm db:migrate`, `pnpm dev`. For CLI discovery set `CLI_AGENT_ENABLED=true` and `CLI_AGENT_ALLOWED_EXECUTABLES` in `apps/server/.env` (placeholders from `.env.example`).

## Automated
```bash
pnpm test --runInBand
pnpm --filter server build
pnpm --filter web build
graphify update .
```

## Manual scenarios
1. **CLI discovery**: new agent → Backend `cli` → provider list shows available/unavailable markers; select `agy` → models appear with `Live` badge (if `agy` installed), otherwise `Curated fallback` + message.
2. **Fallback**: stop Ollama, choose `local`/`ollama` → curated suggestions and "unreachable" message; start it, press Refresh → `Live`.
3. **Custom values**: type a custom provider, model, and effort `ultra-1`; save; reload → values retained, validation passes, step override with `ultra-1` also passes; `bad value` (space) is rejected.
4. **Container mode**: `CLI_WORKER_MODE=container` → curated defaults with worker-image message, no host paths in the response (see [contract](contracts/capabilities-api.md)).
5. **Switch backend type** → incompatible fields cleared; switching provider within a type keeps manual model/effort.
6. **Execution**: run an agent with custom effort on `codex` and `agy` → run completes; log notes ignored effort where unsupported.
