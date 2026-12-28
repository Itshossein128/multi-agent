# توسعه و اجرای محلی

## پیش‌نیاز

- Node.js 20 یا جدیدتر
- pnpm `10.17.0`
- Docker برای PostgreSQL و در صورت نیاز CLI worker
- برای سایت مستندات (`apps/docs` / Fumadocs MDX): Node.js 22.15 یا جدیدتر

وابستگی‌های سرور از `apps/server/.env` و وابستگی‌های وب از `apps/web/.env.local` خوانده می‌شوند. secretهای واقعی را commit نکنید.

برای راه‌اندازی محلی، مقدار `MEMORY_DATABASE_URL` را در هر دو سرویس و برای `pnpm db:migrate` در محیط ترمینال یا فایل `.env` ریشه تنظیم کنید. مقدار `INTERNAL_PRINCIPAL_SECRET` باید بین وب و سرور یکسان باشد. برای `AUTH_SECRET` در وب مقدار تصادفی جداگانه بسازید. نمونهٔ تنظیمات در [راهنمای شروع فارسی](../apps/docs/content/docs/getting-started.fa.mdx) و [نسخهٔ انگلیسی](../apps/docs/content/docs/getting-started.mdx) آمده است.

## راه‌های اجرا

سایت مستندات در `apps/docs` صفحه‌ی **Ways to run / راه‌های اجرا** (`/docs/running-the-platform` و `/fa/docs/running-the-platform`) را به‌عنوان فهرست کامل مسیرهای start نگه می‌دارد. خلاصه‌ی عملیاتی:

| مسیر | فرمان | پورت / خروجی |
| --- | --- | --- |
| استک کامل Studio + docs | `pnpm dev` | web `3060`, server `4000`, docs `3070` |
| Studio بدون docs | `pnpm dev:all` | web `3060`, server `4000` |
| فقط web / server / docs | `pnpm dev:web` / `dev:server` / `dev:docs` | همان پورت‌ها به‌تنهایی |
| شبیه production | `pnpm --filter web\|server build` سپس `start`؛ `pnpm build:docs && pnpm start:docs` | همان پورت‌های پکیج |
| Postgres محلی | `pnpm db:dev:up` → `db:migrate` → `db:dev:down` | `127.0.0.1:55432` |
| Credential Broker مستقل | `npx ts-node src/broker/server.ts` | پیش‌فرض `8484` |
| CLI ریشه‌ی workflow | `pnpm dev:cli -- start "..."` یا `pnpm start -- start "..."` | CLI (نه UI استودیو) |
| Compose قدیمی CLI+Langfuse+LangFlow | `docker compose -f infrastructure/docker/docker-compose.yml up` | app `3000`, Langfuse `3001`, LangFlow `7860` |
| Worker image | `pnpm worker:image:build` سپس smoke/e2e | Docker `linux/amd64` |
| ایمیج Docker CLI ریشه | `infrastructure/docker/Dockerfile` → `node dist/cli/index.js` | entrypoint CLI |
| jobهای memory / verification | `pnpm memory:*`, `pnpm verification:*`, `pnpm test --runInBand` | بدون UI محصول |

پیش از هر مسیر Studio:

```bash
pnpm install --frozen-lockfile
pnpm db:dev:up
pnpm db:migrate
pnpm dev
```

برای اجرای جداگانه:

```bash
pnpm dev:web
pnpm dev:server
pnpm dev:docs
```

`MEMORY_DATABASE_URL` به دیتابیس ایزوله‌ی Studio اشاره می‌کند و `STUDIO_STORE=postgres` persistence را فعال می‌کند. migrationها با `pnpm db:migrate` و خارج از startup اجرا می‌شوند. در production، storage volatile نباید فعال باشد. تنظیمات سرور از `apps/server/.env` و وب از `apps/web/.env.local` خوانده می‌شوند؛ کاتالوگ متغیرها در `.env.example` است.

## Organization migration (Phases 1–5)

Phase 0 decisions Q1–Q4 (defaults accepted 2026-10-11): removed-member runs stop at the next checkpoint; reset `TRUNCATE`s broker audit while organization deletion keeps audit rows; deletion also cancels runs and removes Vault secrets; org slugs are editable by owner/admin with no redirects.

Feature flags (server env; safe defaults keep later phases off):

| Variable | Default | Purpose |
| --- | --- | --- |
| `ORG_MEMBERSHIP_ENFORCEMENT` | `enforce` | Route-level membership/permission checks; `shadow` runs diagnostics under maintenance |
| `ORG_MEMORY_SCOPE` | `false` | Organization memory namespace exposure (`false` \| `true`) |
| `ORG_DELETION_ENABLED` | `true` | Hard-delete organization API/UI (`false` \| `true`; enabled after Phase 5 verification) |
| `ORG_RLS` | `off` | Activate Postgres RLS + least-privilege roles (`off` \| `enforce`; maps app to `studio_app` and workers to `studio_worker`) |

`shadow` evaluates authorization and logs `authz.would_deny`, but every organization-scoped request
returns 503 without executing its handler. It is a diagnostic maintenance mode, including for valid
owners and single-member organizations; removing members or restarting cannot restore weaker access.
Authenticated bootstrap routes remain independent. Invitations require `enforce`.
Legacy domain tests use an explicit Jest middleware mock, not production shadow serving; enforcement
suites use the actual boundary, and shadow-safety suites explicitly unmock it.

### Database reset runbook (maintenance window)

One-time clean start before organization foundation migrations (`018+`). Irreversible without an operator database and filesystem backup.

1. Stop schedulers/workers; drain or cancel running runs (reset refuses if the execution server reports active runs).
2. `pnpm db:reset -- --confirm-destroy-all-data` (optional `--backup <file.dump>`). Prints per-table counts, truncates studio/memory/broker data (keeps migration ledgers), clears `STUDIO_WORKSPACE_STORAGE_ROOT` working copies. Refuses without the confirmation flag.
3. `pnpm db:migrate` (applies `018–024`; migration `018` aborts if legacy tenant data exists without membership tables; `024` enables and forces RLS across all organization tables).
4. Deploy execution server, then web/BFF.
5. Register the first user (user only — no private tenant), create an organization (owner membership), or `pnpm db:seed:dev` for non-production `AUTH_DEV_*` identity.
6. Run gate commands from `specs/007-organization-tenancy-audit/test-baseline.md` §7.

Vault/secret-store entries are **not** cleared by reset (operator task).

### Recovery and rollback safety runbook (SC-006)

- **Phase 1 reset irreversibility**: `pnpm db:reset -- --confirm-destroy-all-data` permanently destroys all 26 application entity tables and filesystem workspace folders. Recovery is impossible without an external operator backup (`pg_dump`) and filesystem snapshot.
- **Phases 2–5 rollback**: Only a security-compatible rollback build preserving tenant, membership, role, lifecycle, and credential guarantees may serve traffic; otherwise maintenance mode (`503`) plus forward-fix. Additive columns alone do not establish rollback safety. Disabling feature exposure or RLS must preserve effective authorization.

## Verification

### Workflow inputs

The workflow toolbar also supports an explicit **JSON object** input format.
Paste a structured intake there to preserve named fields and attachment
references; invalid JSON or a non-object root produces an inline error before
any run is submitted. **Text** mode retains the original `{ input: text }`
behavior. This selector does not upload files: references must already be
available in the execution workspace.

```bash
pnpm test --runInBand
pnpm --filter server build
pnpm --filter web build
pnpm --filter web test:e2e
```

E2E به سرویس‌های web/server و PostgreSQL نیاز دارد؛ نتیجه‌ی آن را جدا از unit/integration tests گزارش کنید.

برای اجرای کامل Jest، `MEMORY_TEST_DATABASE_URL` را به PostgreSQL آزمایشی با افزونهٔ pgvector وصل کنید. برای Playwright، `MEMORY_DATABASE_URL` را روی دیتابیس آزمایشی جداگانه تنظیم کنید و قبل از اجرا `pnpm db:migrate` را روی همان دیتابیس اجرا کنید. تست‌ها کاربر، سازمان و گردش کار می‌سازند.

Playwright به‌طور پیش‌فرض وب و سرور را روی پورت‌های `3060` و `4100` اجرا می‌کند. با `E2E_PORT` و `E2E_EXECUTION_PORT` می‌توانید پورت‌های آزاد دیگری انتخاب کنید. اگر `next dev` از قبل فعال است، پس از بیلد وب با `E2E_USE_BUILD=1` از `next start` استفاده کنید. برای اتصال به سرویس‌های آزمایشی موجود، `E2E_BASE_URL` را تعیین کنید. تست لغو اجرای عامل از یک مدل شبیه‌سازی‌شده روی `http://127.0.0.1:11435` استفاده می‌کند. اگر سرور را خودتان اجرا کرده‌اید، این مبدأ را در `LOCAL_MODEL_ALLOWED_ORIGINS` سرور آزمایشی مجاز کنید. با `E2E_MODEL_PORT` می‌توانید پورت مدل را تغییر دهید.

## Clarification answers

When a run pauses with structured `needs_human` questions (or a legacy clarification-text completed run), operators answer via:

- `GET/POST /runs/:runId/clarification`
- `GET/POST /studio/tasks/:id/clarification` (task board UI)

These are distinct from Approve/Reject at `POST /runs/:runId/approvals/:approvalId/resolve`. Focused regression: `tests/clarificationResponse.test.ts`, `tests/workflowRuntimeContracts.test.ts`, `tests/taskBoardPhase2.test.ts`.

## Agent Conversations

Direct chat with any agent call of a Run (post-run and mid-run) lives under `/runs/:runId/conversations/*` and the Run page **Agent Conversations** panel.

- Migration: `infrastructure/studio/migrations/029_agent_conversations.sql` (applied by `pnpm db:migrate`)
- Retention: `CONVERSATION_SESSION_RETENTION_DAYS` (default `30`)
- Deterministic CLI fixture: `tests/fixtures/mockResumableCli.cjs`
- Focused tests:

```bash
pnpm test --runInBand tests/agentConversations.foundation.test.ts
pnpm test --runInBand tests/agentConversations.test.ts tests/agentConversationPolicy.test.ts tests/agentConversationMidRun.test.ts
# PostgreSQL durability (optional):
# $env:MEMORY_TEST_DATABASE_URL="postgresql://studio_memory:studio_memory_local@127.0.0.1:55432/studio_memory"
pnpm test --runInBand tests/agentConversationPersistence.test.ts
```

## Credential Broker

کد broker در `src/broker/` است و هر دو سمت را دارد: سرویس مستقل (سرور) و client سرور اجرایی (`HttpCredentialGateway` در `src/security/credentialGateway.ts`).

اجرای محلی سرور broker در development (بدون mTLS؛ بدون `CREDENTIAL_BROKER_DATABASE_URL` از lease/audit in-memory استفاده می‌شود):

```bash
CREDENTIAL_BROKER_SERVICE_TOKENS=dev:local-dev-token \
CREDENTIAL_BROKER_PORT=8484 \
npx ts-node src/broker/server.ts
```

DDL جدول‌های lease و audit (نیازمند `CREDENTIAL_BROKER_DATABASE_URL`):

```bash
CREDENTIAL_BROKER_DATABASE_URL=postgresql://... node infrastructure/broker/migrate.cjs
```

نکات:

- در production سرور اجرایی بدون `CREDENTIAL_BROKER_URL`، `CREDENTIAL_BROKER_SERVICE_TOKEN`، mTLS و `CREDENTIAL_BROKER_FAIL_CLOSED=true` بالا نمی‌آید؛ هیچ fallback خاموشی به gateway process-local وجود ندارد.
- secretهای provider از Vault خوانده می‌شوند (`CREDENTIAL_BROKER_VAULT_URL` و `CREDENTIAL_BROKER_VAULT_TOKEN`)؛ مسیر هر secret `secret/<tenant>/<provider>/<alias>` است و ورودی مشترک فقط با policy صریح مجاز است.
- سرویس standalone بدون directory پیش‌فرض deny-all است؛ deployment باید `AuthorizationSource` و `QuotaUsageSource` خود را از طریق `startBroker(..., overrides)` وصل کند.
- فهرست کامل متغیرها در بلوک `CREDENTIAL_BROKER_*` فایل `.env.example` آمده است (اولویت `CREDENTIAL_BROKER_*` بر `TOOL_CREDENTIAL_GATEWAY_*`).
- برای اتصال BookStack MCP به workflow، مراحل و مرز دسترسی در [bookstack-mcp-workflow.md](bookstack-mcp-workflow.md) آمده است. اتصال stdio در Codex به‌صورت خودکار به Agent Studio منتقل نمی‌شود.
- تست‌های broker:

```bash
pnpm test --runInBand tests/brokerContract.test.ts tests/brokerService.test.ts tests/brokerHttp.test.ts tests/brokerSecurity.test.ts tests/brokerPersistence.test.ts
```

suiteهای PostgreSQL این تست‌ها فقط با `MEMORY_TEST_DATABASE_URL` فعال می‌شوند و هر اجرا schema ایزوله می‌سازد و در پایان حذف می‌کند؛ Vault در تست‌ها fake است و هیچ secret واقعی خوانده نمی‌شود.

Organization creation/discovery and deletion recovery require Studio migration `028`.
For deletion configuration, response semantics, and restart recovery, see
[organization-lifecycle.md](organization-lifecycle.md).

### Managed integrations in the workflow editor

Register MCP endpoints and credentials on the execution server. Add `mcp` to
`WORKFLOW_SUPPORTED_TOOL_CATEGORIES` and scope a structured integration using the
alias-specific organization and operation allowlists shown in `.env.example`.
In the tool registry, select MCP as the category and enter `server`, `tool`, and
`resultMode: "structured"` in the configuration. The server uses MCP
`structuredContent` as the outgoing workflow value. For a registered write
operation, set the tool's impact to Write and authorize the operation in the
server's write allowlist.

Use **Upstream node results** in a Tool node's properties to select exactly
which earlier results it receives. The tool gets an object with a
`nodeResults` field keyed by node ID. A result from a conditional path is
included only after that node has run. Leave the selection empty to use normal
incoming data. In an Agent node, the same control adds the selected results
to the agent's prompt while preserving its normal incoming data.

A final tool can return `deliveryOutcome: { status, summary }` in its
structured output. An agent can include `delivery` in its versioned result
envelope. Set `status` to `delivered`, `needs_review`, `blocked`, or `failed`,
and supply a short `summary`. You can also provide `reason`, `issues`,
`nextAction`, and `items`. Studio displays the reported delivery alongside
execution status and uses it to update the associated task.

For normal CLI agents, use the agent's **Backend** tab to save the provider, model and provider options there. For Codex, configure
**Reasoning effort** beside **Model**. The execution server's worker image,
credentials, executable allowlist and workspace roots still apply. When
migrating a restricted agent from a host profile, update its **Allowed
commands** to permit the managed provider command, such as `codex`.

## Guardrailهای سرور

سرور قبل از ساخت run، workflow را validate و سپس ownership، agent/tool registry و execution policy را اعمال می‌کند. limits مهم از environment خوانده می‌شوند:

- graph: `WORKFLOW_MAX_NODES`, `WORKFLOW_MAX_EDGES`, `WORKFLOW_MAX_BRANCHES`
- execution: `WORKFLOW_RECURSION_LIMIT`, `WORKFLOW_MAX_STEPS`, `RUN_MAX_DURATION_MS`
- concurrency/retry: `WORKFLOW_MAX_CONCURRENT_BRANCHES`, `NODE_RETRY_MAX_ATTEMPTS`, `NODE_RETRY_MAX_BACKOFF_MS`
- payloads: `RUN_MAX_EVENTS`, `RUN_EVENT_MAX_PAYLOAD_BYTES`, `RUN_MAX_PAYLOAD_BYTES`, `AGENT_MAX_OUTPUT_BYTES`, `TOOL_MAX_OUTPUT_BYTES`

eventها و telemetry قبل از persistence یا ارسال بیرونی redacted و bounded می‌شوند. credential را در workflow، agent، tool یا run input قرار ندهید.

## احراز هویت و BFF

در web، Auth.js session هویت را تعیین می‌کند. درخواست‌های execution از `/api/execution` عبور می‌کنند؛ BFF assertion داخلی امضاشده می‌سازد و browser نمی‌تواند `userId`، `tenantId` یا header هویتی دلخواه را تزریق کند. سرور assertion را verify و در نبود آن درخواست را رد می‌کند.

## CLI worker

Set `SANDBOX_CANONICAL_ROOT` to use a deployment-specific base directory for
sandboxed execution. The default is `workspaces/sandbox`. Configure paths
that must be excluded in `SANDBOX_FORBIDDEN_HOST_PATHS`.

`CLI_WORKER_MODE=local` فقط برای کد trusted است. برای کد untrusted:

```env
CLI_WORKER_MODE=container
CLI_WORKER_IMAGE=registry.example/worker@sha256:<digest>
```

ساخت و smoke test image در [cli-worker-image.md](cli-worker-image.md) آمده است. credential delivery سه مسیر دارد: دو adapter توسعه‌ای file و environment (پیش‌فرض هر دو خاموش) و مسیر credential broker. مسیرهای file/environment مرز production multi-tenant محسوب نمی‌شوند؛ در production از broker استفاده کنید: `CLI_CREDENTIAL_BROKER_ENABLED=true` با تحویل server-mediated که خودش در production فقط با `CREDENTIAL_BROKER_TRUSTED_SERVER_DELIVERY=true` مجاز است.

### Grok CLI local proxy

For local `grok` agents with network access, set `CLI_GROK_LOCAL_PROXY=http://127.0.0.1:2080`
in `apps/server/.env` and restart the execution server. Use the actual HTTP or HTTPS proxy
origin without credentials, paths, query strings or fragments. The worker sets HTTP and
HTTPS proxy variables only for the Grok child process and excludes loopback connections.
This setting needs no change to `WORKER_ALLOWED_ENV_KEYS`. Leave it unset for direct access.

### agy local setup

In development, set `CLI_AGY_LOCAL_EXECUTABLE` to an absolute path to the host
`agy` binary to run only Antigravity agents locally while other CLI providers
keep the configured worker mode. Set `CLI_AGY_LOCAL_PROXY` if the host CLI
requires a proxy. This route uses a read-only workspace policy, restricted
shell, network access and server-controlled Antigravity tool permissions.

Local execution mode (`CLI_WORKER_MODE=local`) is trusted-code only. Prompts use NDJSON stdin, and permissions are not auto-bypassed. Container agy requires a custom digest-pinned image without mounting host home. agy currently requires the proxy in this environment and returns HTTP 403 without it. The corresponding proxy variables must already exist in the server environment and must not contain URL credentials.

```env
CLI_AGENT_ENABLED=true
CLI_WORKER_MODE=local
CLI_AGENT_ALLOWED_EXECUTABLES=agy # or explicit absolute path, e.g. /usr/local/bin/agy
CLI_AGENT_WORKSPACE_ROOTS=/absolute/path/to/allowed/workspaces
WORKER_ALLOWED_ENV_KEYS=HTTP_PROXY,HTTPS_PROXY,ALL_PROXY,NO_PROXY,http_proxy,https_proxy,all_proxy,no_proxy
```

### Grok Build CLI (env API key)

The desktop product is Grok Build. Studio still uses the compatibility CLI identifiers so saved agents keep running: provider `cursor`, executable `agent`, and server-side `CURSOR_API_KEY`. The compatibility CLI (`agent`) is installed in the default digest-pinned worker image, and can also be installed on the server host for local mode (`curl https://cursor.com/install -fsS | bash`). Authentication always uses the `CURSOR_API_KEY` environment variable delivered through the credential mechanism; browser login is never used.

Container mode (default worker image, Grok Build compatibility CLI included):

```env
CLI_AGENT_ENABLED=true
CLI_WORKER_MODE=container
CLI_WORKER_ALLOW_NETWORK=true
CLI_AGENT_ALLOWED_EXECUTABLES=codex,claude,agent
CLI_AGENT_WORKSPACE_ROOTS=/absolute/path/to/allowed/workspaces
CLI_WORKER_IMAGE=registry.example/worker@sha256:<digest>
CLI_CREDENTIAL_ENVIRONMENT_ENABLED=true
CLI_CURSOR_CREDENTIAL_ENV_VAR=CURSOR_API_KEY
CURSOR_API_KEY=cursor_...
```

Local mode (Grok Build compatibility CLI installed on the server host):

```env
CLI_AGENT_ENABLED=true
CLI_WORKER_MODE=local
CLI_AGENT_ALLOWED_EXECUTABLES=agent
CLI_AGENT_WORKSPACE_ROOTS=/absolute/path/to/allowed/workspaces
CLI_CREDENTIAL_ENVIRONMENT_ENABLED=true
CLI_CURSOR_CREDENTIAL_ENV_VAR=CURSOR_API_KEY
CURSOR_API_KEY=cursor_...
```

Create a Studio agent with backend `type: cli`, `provider: cursor` (executable defaults to `agent`). Allow `agent` in the agent's restricted `allowedCommands`, and set an absolute `workspaceRoot` under `CLI_AGENT_WORKSPACE_ROOTS`. The agent policy must also enable `network` for provider calls. Container runs add `--force`; local runs keep the compatibility CLI approval model and only auto-add `-p`, `--output-format text`, and `--trust`.

Grok Build CLI version pinning: the official installer may now publish a `.sha256` beside the tarball. This repository still records the digest used by the pin. The worker image pins the exact artifact URL the official installer downloads (`https://downloads.cursor.com/lab/<version>/linux/x64/agent-cli-package.tar.gz`) at `2026.09.18-9a7762b` under `/opt/cursor-agent` and locks it with a recorded SHA-256 digest that BuildKit verifies on every build. Bump the version and its checksum together in `infrastructure/docker/worker.Dockerfile`. The CLI tries to auto-update at runtime by default, but the worker's read-only root filesystem and non-writable installation paths prevent mutation; the image stays reproducible for the pinned artifact.

### Separate developer vs agent Codex accounts

Keep account A in `~/.codex` for local development. Login account B into an isolated home that workers read:

```bash
pnpm credentials:login-codex
```

Then set server env (typically `apps/server/.env`) to that file only:

```env
CLI_WORKER_MODE=container
CLI_WORKER_ALLOW_NETWORK=true
CLI_CREDENTIAL_FILE_ENABLED=true
CLI_CODEX_AUTH_FILE=<repo>/.local/agent-credentials/codex/auth.json
CLI_CREDENTIAL_ENVIRONMENT_ENABLED=false
```

Do not omit `CLI_CODEX_AUTH_FILE` if you want isolation; the default is `~/.codex/auth.json` and would share account A. Token refresh writeback targets only the configured path.

## ابزارها

function پیش‌فرض data-only است. `repo-tests` و `repo-checks` خاموش هستند و فقط با `WorkerRuntime` اجرا می‌شوند؛ local trusted-only و container حالت پیشنهادی است. `repo-checks` فقط checkهای ثابت `test,typecheck,build,lint,diff` را می‌پذیرد و command دلخواه اجرا نمی‌کند. categoryهای پشتیبانی‌نشده باید fail-closed بمانند. جزئیات در [phase-6-tools.md](phase-6-tools.md) است.

### ReAct agent loop (API)

API agents can run a bounded ReAct loop when `executionMode` is `react` (default when the agent has assigned tools). Configure `maxToolSteps` (integer 1–10, effective default 5) on the agent or as a node override. Tool schemas are bound for the model; execution goes only through `ToolRuntime` with the agent’s authorized tool IDs. Exhausting the step ceiling fails closed with `AGENT_TOOL_LIMIT_EXCEEDED`. Primary suite: `pnpm test --runInBand -- tests/apiAgentExecutorReAct.test.ts`.

برای smoke/load verification داخلی:

```bash
pnpm verification:load
```

این harness graph compilation، loop budget، چند subscriber هم‌زمان SSE، event retention و بار چند run را بررسی می‌کند. اجرای سناریوی Docker به image digest-pinned و Docker daemon محیط deployment نیاز دارد.


## Studio Design and Live modes

### Canvas routing and layout (Design)

In **Design** mode, Approval nodes expose distinct outcome handles (`approved`, `rejected`, `needs_clarification`) with text labels. Drawing from a handle creates a conditional edge bound to that branch key without opening the edge properties panel. Condition nodes place each branch handle with its labeled chip (non-overlapping). Use the toolbar **Auto-Arrange** control to apply a hierarchical layout; **Undo** restores prior positions. Auto-Arrange is unavailable in Live. Creating a Hierarchical Supervisor workflow starts from a minimal valid scaffold (hub + router + worker + approval) instead of an empty invalid graph.

The workflow editor opens in **Design** mode. **Run** starts execution through the existing authenticated run API, then stays on the same visual canvas in **Live** mode. The studio URL includes the run, so it can be copied or reopened:

```text
/o/{orgSlug}/org?workflowId={workflowId}&runId={runId}
/o/{orgSlug}/org?workflowId={workflowId}&runId={runId}&focusNode={nodeId}
```

The `runId` query parameter selects Live mode. Live displays the execution definition snapshot, leaving the current draft intact. Palette insertion, dragging, connecting, deletion, property editing, and edit shortcuts are disabled. **Exit Live** removes `runId` and restores Design; it does not cancel server execution. Standalone `/o/{orgSlug}/runs/{runId}` bookmarks continue to work and include **Open on canvas**.

Live node rings and labeled badges show idle, running, waiting for approval, completed, failed, or skipped evidence. Traversed edges glow and animate, with reduced-motion support. Clicking a node opens its execution inspector alongside the mounted canvas. The inspector shows recorded inputs, timings, starts/retries, an open Thinking area, the answer stream, tool calls, result envelopes, and failure diagnostics. Thinking stays separate from the answer. A step that shared none says "No thinking was shared." A run recorded before thinking was stored says "Thinking is unavailable for this run." Missing event evidence is labeled unavailable rather than inferred from the draft.

Pending approvals and run controls remain authenticated server operations. Use the in-canvas approval panel for decisions/clarification, and the bottom tray for status/connection health, elapsed time, step budget, Cancel, Retry, and event filtering. Retry attaches a new run ID. Authorization errors are shown in place; client display state does not grant permission or assert outcomes. Decision controls use server-calculated capabilities for the current reviewer, including trusted custom approval-role overrides. The server checks authorization again when a decision is submitted.

### Live rendering budget

Graph status snapshots are committed on a fixed **32 ms** window, bounded within the 16–50 ms design target. New lifecycle events replace the pending snapshot without restarting its timer, so sustained tool bursts cannot indefinitely postpone the graph update. Changing the attached run flushes immediately to avoid displaying previous-run evidence. Stream-only log/state/memory events do not invalidate the graph's status slice, and pending timers/subscriptions are cleared when leaving Live or unmounting.

The node inspector subscribes directly to only the selected node's explicitly associated event slice. Its stream updates are independent of the graph commit window; unrelated-node output does not rebuild the inspector. The store's existing event-retention bounds still apply. These are update/coalescing guarantees, not a browser FPS measurement; validate pan/zoom responsiveness under representative production runs separately.

```bash
pnpm test --runInBand -- tests/flowCanvasLiveMode.test.tsx tests/nodeExecutionInspector.test.tsx
```
