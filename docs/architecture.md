# معماری Multi-Agent Studio

## جریان اصلی

```text
Browser / Next.js Control Plane
        │ Auth.js session
        ▼
Next server-side BFF (/api/execution)
        │ signed X-Multi-Agent-Principal
        ▼
Hono Execution Server
        │ authenticate → authorize → validate → compile
        │ issue/consume lease ─────▶ Credential Broker خارجی (fail-closed در production)
        ▼
LangGraph StateGraph
        │
        ├── AgentRuntime → API / local model / CLI executor
        ├── ToolRuntime  → function / configured HTTP executor
        ├── Memory       → short-term checkpoint + long-term service
        └── RunStore     → events, history, approvals, snapshots
```

## مرزهای اعتماد

- مرورگر فقط control plane است و هیچ workflow، agent، tool، credential یا principal ارسالی از browser را authoritative نمی‌کند.
- Auth.js در Next.js هویت کاربر را از session resolve می‌کند. BFF فقط headerهای مجاز را forward کرده و یک assertion کوتاه‌عمر HMAC نسخه‌ی ۲ با `{ userId, organizationId, exp, nonce, v: 2 }` می‌سازد. شناسه و دسترسی سازمانی با membership کاربر resolve می‌شود و حملات replay با رد nonceهای تکراری مهار می‌شوند.
- Execution Server assertion را verify می‌کند و ownership/organization را در Store و APIها اعمال می‌کند. نبودن یا نامعتبر بودن assertion باید fail-closed باشد.
- مدل چندمستاجری بر پایه‌ی `studio_organizations` و `studio_organization_memberships` استوار است. دسترسی‌ها بر اساس چهار نقش سازمانی (`owner`, `admin`, `member`, `viewer`) و مجوزهای صریح اعتبارسنجی می‌شوند.
- لایه‌ی پایگاه‌داده از PostgreSQL Row Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`) در تمام ۳۸ جدول سازمانی (از جمله `studio_skills` در مهاجرت `034_studio_skills.sql`) استفاده می‌کند؛ اتصالات وب با نقش کمینه‌دسترسی `studio_app` و workerها با `studio_worker` اجرا می‌شوند.
- فرآیند حذف سازمان (`ORG_DELETION_ENABLED`) نیازمند تأیید دقیق نام توسط مالک است، فوراً سازمان را در وضعیت `deleting` قرار می‌دهد تا از نوشتن مجدد جلوگیری شود، تمامی منابع ذخیره‌سازی سازمانی (از جمله `studio_skills` غیرسیستمی) را پاکسازی می‌کند و رکوردهای audit بروکر را بدون اطلاعات حساس حفظ می‌نماید.
- Workflow validation و انتخاب agent/tool در سرور انجام می‌شود. داده‌ی client فقط پیشنهاد یا درخواست است.
- credentialهای provider در AgentRecord، WorkflowDefinition، ToolRecord، run input، event و `WorkerSpec.env` ذخیره نمی‌شوند.
- در production هیچ long-lived secretی از process environment برای providerها و ابزارها استفاده نمی‌شود؛ execution server فقط lease تک‌مصرف و کوتاه‌عمر از credential broker خارجی می‌گیرد و نبود آن fail-closed است.

## اجرای agent

`AgentRuntime` قبل از ساخت executor، agent فعال، backend، policy و tool assignment را بررسی می‌کند. `AgentExecutorFactory` برای backendهای API، local model و CLI executor مناسب را می‌سازد و eventهای provider-specific را به قرارداد مشترک `RunEvent` تبدیل می‌کند.

### ReAct loop (API agents)

`ApiAgentExecutor` می‌تواند در حالت `react` یک حلقهٔ محدود reason–act–observe اجرا کند:

- فیلدهای اختیاری `executionMode` (`single_turn` | `react`) و `maxToolSteps` (۱–۱۰، پیش‌فرض مؤثر ۵) روی `AgentRecord` و override سطح node روی `AgentNodeConfig`.
- بدون مقدار صریح (`Auto`): اگر `tools` مؤثر خالی باشد و هیچ مهارت فعال Studio (`skills`) روی گام وجود نداشته باشد `single_turn`، وگرنه `react` (برای عامل‌های API، وجود دست‌کم یک مهارت فعال حتی با `activeTools: []` حالت `react` و ابزار فقط‌خواندنی `read_skill` را فعال می‌کند؛ فقط `single_turn` صریح آن را غیرفعال می‌سازد).
- Compiler فقط `toolRuntime` و `resolvedTools` (تقاطع `agent.tools` ∩ registry ∩ enabled) را به‌صورت trusted injection می‌دهد؛ اجرای واقعی فقط از `ToolRuntime.execute` است (بدون `approvalGranted` خودکار برای ابزارهای mutating).
- سقف گام fail-closed است با کد `AGENT_TOOL_LIMIT_EXCEEDED`. رویدادهای تو در توی `tool.*` زیر `nodeId` عامل برای inspector منتشر می‌شوند.
- CLI/worker agents همچنان single-turn می‌مانند.

CLI از `WorkerRuntime` عبور می‌کند:

- `local`: process محدودشده برای کد trusted؛ sandbox امنیتی OS نیست.
- `container`: worker image مستقل با user غیر root، root filesystem فقط‌خواندنی، network خاموش به‌صورت پیش‌فرض، capabilityهای حذف‌شده و resource limits. برای کد untrusted باید image digest-pinned استفاده شود.

جزئیات ساخت image و credential delivery در [cli-worker-image.md](cli-worker-image.md) و [development.md](development.md) است.

### سیاست پرچم‌های امنیتی CLI

پرچم‌های امنیتی providerهای CLI از `workerMode` تصمیم‌گیری می‌شوند، نه ضمنی از نوع agent:

- `LocalProcessWorkerRuntime` مرز امنیتی OS نیست و برای کد trusted اجرا می‌شود؛ sandbox، approval و کنترل‌های امنیتی بومی provider باید دست‌نخورده بمانند. runtime فقط پیش‌فرض‌های headless خنثی تزریق می‌کند (مثل `--print` برای Claude یا `--skip-git-repo-check` برای Codex، چون workspace غیر Git برای agentهای همه‌منظوره معتبر است و نبود `.git` نشانه‌ی workspace ناقص نیست).
- `ContainerWorkerRuntime` مرز امنیتی صریح است: image digest-pinned، user غیر root، rootfs فقط‌خواندنی، `--cap-drop ALL`، `no-new-privileges`، شبکه‌ی پیش‌فرض `none` و home tmpfs موقت — همه‌ی این‌ها server-owned هستند و agent/workflow نمی‌توانند آن‌ها را تضعیف کنند. فقط در این حالت runtime مجاز است پرچم‌های sandbox/approval سطح provider را که با اجرای headless خودکار تضاد دارند تزریق کند، و workerهای یک‌بارمصرف باید از حالت ephemeral provider استفاده کنند تا session state ماندگار نشود.
- آرگومان‌های صریح agent authoritative هستند: پرچم‌های auto-managed فقط در نبودشان تزریق می‌شوند و هرگز دوبار نوشته یا بازنویسی نمی‌شوند.

مصداق کنونی — Codex در حالت بدون آرگومان صریح:

```text
local:     codex exec --skip-git-repo-check -
container: codex exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox --ephemeral -
```

در local هیچ پرچم دورزدن sandbox یا approval تزریق نمی‌شود. Claude همین الگو را با `--dangerously-skip-permissions` فقط برای container دنبال می‌کند.

قواعد الزامی برای CLI integrationهای آینده:

1. Agentهای CLI محلی باید sandbox، approval و کنترل‌های امنیتی بومی provider را حفظ کنند، مگر استثنای صریح و مستندشده.
2. شل‌کردن sandbox/approval سطح provider فقط وقتی مجاز است که runtime کانتینر مرز امنیتی صریح باشد.
3. workerهای یک‌بارمصرف container نباید session state ماندگار نگه دارند وقتی provider حالت ephemeral دارد.
4. پرچم‌های امنیتی وابسته به runtime از worker/runtime mode تصمیم‌گیری می‌شوند، نه ضمنی از نوع agent.
5. آرگومان‌های کاربر authoritative می‌مانند؛ پیش‌فرض‌های auto-managed نباید آن‌ها را دوبار بنویسند یا بی‌دلیل بازنویسی کنند.

## Workflow و اجرا

`WorkflowDefinition` منبع حقیقت ساختار graph است؛ React Flow فقط editor/view است. سرور graph را validate و compile می‌کند. `RunExecutor` یک snapshot از workflow، agentها و toolها می‌سازد، lifecycle eventها را در `RunStore` ثبت می‌کند و SSE را از همان eventهای sanitized تغذیه می‌کند.

Whole-run و conditional branch-level cancellation وجود دارد؛ branch cancel از API و scheduler عبور می‌کند و فقط downstream همان branch را cooperative skip می‌کند. loopهای عمومی همچنان محدود به guardrail هستند؛ برای محدودیت‌های دیگر به [implementation-gaps.md](implementation-gaps.md) رجوع کنید.

قراردادهای typed و نتیجه‌ی اجرا در `packages/types/src/nodeContract.ts` و `schemaValidation.ts` تعریف شده‌اند. قرارداد هر node می‌تواند schema ورودی/خروجی، نسخه، سقف payload و ثبت evidence داشته باشد. سرور schema را قبل و بعد از boundary اجرا enforce می‌کند؛ validator علاوه بر انواع پایه، pattern، formatهای محدود، compositionهای منطقی و local `$ref` را نیز واقعاً بررسی می‌کند و keywordهای ناشناخته را fail-closed رد می‌کند. failureهای validation، policy، blocked، needs-human و unknown با `NodeResultEnvelope` از هم جدا می‌شوند. شرط‌ها با resolver مشترک و fail-closed route می‌شوند و مقدار unresolved فقط به `unknownRoute` صریح می‌رود یا با `BRANCH_ROUTING_UNKNOWN` متوقف می‌شود؛ fallback ضمنی به اولین branch وجود ندارد. نتیجه‌ی `needs_human` از agent با proposal bounded در paused context ذخیره می‌شود و پس از approval بدون تکرار provider call ادامه می‌یابد. اگر `needsHuman.questions` (purpose=clarification) باشد، اپراتور از مسیر جداگانه‌ی `GET/POST /runs/:runId/clarification` و `GET/POST /studio/tasks/:id/clarification` پاسخ می‌دهد — نه Approve/Reject. فقط نتیجه‌ی ساختاریافته‌ی `success` می‌تواند task را Done کند؛ `run.completed` به‌تنهایی کافی نیست. برای runهای legacy با متن clarification، follow-up run فقط پس از submit صریح ساخته می‌شود.

## Persistence و memory

- PostgreSQL ایزوله منبع durable برای Studio entities (شامل project و workspace)، taskها، runها، eventها، approvalها و long-term memory است.
- taskها به دقیقاً یک workspace و یک یا چند project پیوند دارند؛ داشبوردهای `/projects` و `/workspaces` ارتباط‌ها را از همین پیوندها استخراج می‌کنند. package import/export همچنان روی `/studio/workspace` است و با entityهای `/studio/workspaces` فرق دارد.
- migrationها صریح و خارج از startup اجرا می‌شوند.
- checkpoint و paused context برای recovery approval استفاده می‌شوند؛ state channelهای جدید default امن دارند و proposalهای `needs_human` نیز در paused context نسخه‌پذیر ذخیره می‌شوند. runها در PostgreSQL مالک و lease دارند؛ هنگام restart فقط runهای بی‌مالک یا دارای lease منقضی claim می‌شوند. worker اجرایی، SSE listener و timerهای درون process همچنان محلی‌اند.
- assignment/comment/approval، heartbeat عامل، routine و webhook با outbox و claim پایدار در PostgreSQL پردازش می‌شوند. runهای queued از snapshotهای durable به scheduler bounded تحویل داده می‌شوند و پس از انقضای lease قابل requeue هستند؛ `GET /runs/:runId/replay` timeline persisted را بدون اجرای مجدد workflow بازسازی می‌کند.
- notification outbox، plugin registry و evaluation runner در `src/notifications`، `src/plugins` و `src/evaluation` قراردادهای عمومی و قابل جایگزینی هستند؛ sinkهای production و pluginهای واقعی باید با allowlist سرور ثبت شوند.
- short-term memory داخل state/checkpoint همان run است؛ long-term memory از `MemoryService` و namespace/tenant authorization عبور می‌کند.
- Redis در معماری فعلی استفاده نمی‌شود.

جزئیات در [phase-6-memory.md](phase-6-memory.md)، [phase-8-memory-explorer.md](phase-8-memory-explorer.md) و [phase-9-persistence.md](phase-9-persistence.md) آمده است.

## Tools و approval

Tool entity در registry مستقل است و workflow node یا agent فقط به `toolId` ارجاع می‌دهد. function و configured HTTP قابل اجرا هستند؛ database، search و MCP نیز فقط با aliasهای server-owned و lease کوتاه‌عمر credential broker اجرا می‌شوند. file، CLI و custom همچنان fail-closed هستند.

Human approval با LangGraph `interrupt`/resume انجام می‌شود و branchهای آن فقط `approved` و `rejected` هستند. در حالت PostgreSQL، رکورد approval و paused context durable است؛ execution فعال و timer پس از restart نیازمند recovery است.

Legacy workflowهایی که contract ندارند همچنان معتبرند. contractهای malformed یا دارای field/keyword غیرقابل‌پشتیبانی باید با کد پایدار رد شوند و هنگام deserialize نباید silent normalize شوند. payloadهای قدیمی که صرفاً یک field تجاری `status: "success"` دارند نیز envelope اجرا فرض نمی‌شوند؛ envelope موفق باید marker ساختاری داشته باشد.

## Credential Broker

مرز credential در `src/security/credentialGateway.ts` است: در production فقط `HttpCredentialGateway` فعال می‌شود و lease تک‌مصرف، کوتاه‌عمر و محدود به tenant/principal/run را از سرویس مستقل broker (`src/broker/`) می‌گیرد. سرویس broker policy پیش‌فرض deny (عضویت run، agent→provider، alias ابزار، quota/budget)، rate limit، consume اتمیک از PostgreSQL، revoke idempotent و audit به‌صورت hash chain با trigger append-only دارد و secret را فقط از Vault KV v2 (یا in-memory در development) می‌خواند. ابزارهای database/search/MCP، کلیدهای agentهای API و credential مربوط به worker از همین مسیر عبور می‌کنند و secret وارد AgentRecord، ToolRecord، event، log یا image نمی‌شود. سرویس standalone بدون directory پیش‌فرض deny-all است و deployment فهرست هویت خود را وصل می‌کند. جزئیات و شرط‌های deployment در [deferred-credential-gateway.md](deferred-credential-gateway.md) است.

## ابزارها و همگام‌سازی برد وظایف (Studio Task Tool)

ابزار سیستمی `studio_task_tool` امکان تعامل برنامه‌پذیر عامل‌ها (به‌ویژه سرپرست ارشد یا Lead Orchestrator) با برد کانبان وظایف Studio را فراهم می‌سازد. عملیات این ابزار شامل:
- `query_tasks`: جستجوی وظایف بر اساس وضعیت (`queued`, `in_progress`, `in_review`, `done`, `paused`, `failed`).
- `update_task_status`: گذار وضعیت طبق ماتریس مجاز چرخه حیات و ثبت دلایل.
- `assign_task`: انتساب عامل‌های متخصص به وظایف.
- `add_task_comment`: درج یافته‌های ساختاریافته‌ی ممیزی و درصد پوشش با تفکیک نقش نویسنده (`agent`, `system`, `user`).
تمامی عملیات `studio_task_tool` تحت جداسازی سخت‌گیرانه چندمستاجری (`tenant_id`) اجرا شده و تلاش برای دسترسی به وظایف مستأجر دیگر به صورت fail-closed با کد `TENANT_ISOLATION_VIOLATION` رد می‌شود.

## معماری ارکستراسیون دوحالته (Dual-Mode Orchestration)

پلتفرم از دو الگوی اصلی ارکستراسیون برای جریان‌های کاری پشتیبانی می‌کند:

1. **خط لوله‌ی متوالی مشخصات به کد (`linear-pipeline`)**:
   - گراف جهت‌دار بدون دور (Acyclic DAG) برای جریان‌های متوالی و استاندارد.
   - شامل گام‌های متوالی: دریافت ورودی (`input`)، ممیزی شکاف‌ها (`auditor`)، تجمیع گزارش (`consolidator`)، گیت بازبینی انسانی (`approval`)، مهندس پیاده‌سازی (`engineer`)، ارزیاب کیفیت (`qa_verifier`) و خروجی نهایی (`output`).
   - وجود هرگونه دور در این الگو توسط کامپایلر با خطای `LINEAR_PIPELINE_CYCLE_FORBIDDEN` رد می‌شود.

2. **سرپرست سلسله‌مراتبی و ارکستراتور هدایت‌شده با برد (`hierarchical-supervisor`)**:
   - توپولوژی ستاره‌ای (Hub-and-Spoke) همراه با مسیرهای بازخورد چرخه‌ای (Cyclic Feedback Routes).
   - گره مرکزی سرپرست (`supervisorHubNodeId`) به یک گره مسیریابی شرطی (`condition`) متصل شده و وظایف را به عامل‌های تخصصی هدایت می‌کند.
   - گاردریل‌های بازگشتی (`WorkflowRecursionGuardConfig`): حداکثر سقف تکرار (پیش‌فرض ۳ چرخه) برای مسیرهای بازخورد اصلاحی. در صورت عدم موفقیت پس از ۳ بار، اجرا به شاخه‌ی رزرو (`fallbackBranch: "loop_limit_exceeded"`) هدایت شده، وضعیت وظیفه در برد استودیو به `paused` تغییر می‌یابد و رویداد تله‌متری `node.loop_limit_reached` ثبت می‌شود.
   - گیت تایید اجباری انسانی (`approval`): بر پایه‌ی مکانیزم `interrupt()` لنگ‌گراف، جریان کاری پیش از اعمال هرگونه تغییر کد توسط مهندس پیاده‌سازی در مخزن سندباکس، متوقف شده و در وضعیت `waiting_for_human` منتظر تصمیم بازبین (`approved` / `rejected`) می‌ماند.

## ایزولاسیون فضای کاری سندباکس و حفاظت از مخزن میزبان (Sandbox Execution Barrier)

سرور اجرا بررسی می‌کند که مسیر کاری هر agent با backend از نوع CLI یا Process زیر یکی از ریشه‌های مجاز sandbox باشد. مسیر پیش‌فرض `workspaces/sandbox` نسبت به دایرکتوری کاری سرور است. برای تعیین ریشهٔ هر نصب از `SANDBOX_CANONICAL_ROOT` استفاده کنید.

محافظ قبل از بررسی، مسیر واقعی فایل‌ها و پیوندهای نمادین را محاسبه می‌کند. مسیر بیرون از ریشه‌های مجاز با `SandboxBoundaryViolationError` رد می‌شود. برای محدود کردن دسترسی خواندن و نوشتن به یک مسیر میزبان در بررسی‌های این محافظ، آن مسیر را در `SANDBOX_FORBIDDEN_HOST_PATHS` تنظیم کنید.

## Agent Conversations (Feature 024)

هر agent call داخل یک Run یک **Agent Conversation** می‌سازد (یا برای `sessionMode`های `node`/`shared` به conversation موجود می‌پیوندد). مبادله‌های کاربر از صفحهٔ Run، خارج از `workflowCompiler` و بدون تغییر `studio_runs` / `studio_run_events` اجرا می‌شوند.

- ذخیره: `studio_agent_conversations` (+ exchanges / events / approvals) با RLS؛ `InMemoryConversationStore` / `PostgresConversationStore`
- اجرا: `ConversationCoordinator` (FIFO + lease) و `ConversationRunner` از طریق `AgentRuntime` با `captureSession` / `directConversation`
- API: `GET/POST /runs/:runId/conversations…` و SSE `…/events`
- ادامهٔ CLI از session واقعی provider؛ API از `"Studio-managed history"`؛ بدون auto-fallback روی `SESSION_UNAVAILABLE`
- نگهداری session: `CONVERSATION_SESSION_RETENTION_DAYS` (پیش‌فرض ۳۰ روز)

## مدل سه‌لایه‌ای دستورالعمل‌ها: Base Role Prompt، Skills و Workspace Instructions (`AGENTS.md`)

پلتفرم دستورالعمل‌های عامل‌ها را در سه لایهٔ مجزا نگه می‌دارد:

1. **لایهٔ ۱ — Base Role Prompt** (`AgentRecord.systemPrompt`): فقط هویت، نقش و مرزهای رفتاری ثابت عامل.
2. **لایهٔ ۲ — Studio Skills Registry** (`studio_skills` / مهاجرت `034_studio_skills.sql`): playbookهای مارک‌داون قابل استفادهٔ مجدد در سطح سازمان با RLS استاندارد (`studio_current_tenant_id()` و `FORCE ROW LEVEL SECURITY`)، اعتبارسنجی ضد-credential، نسخه‌بندی خودکار، و پاکسازی اتمیک ارجاعات هنگام حذف.
   - برای عامل‌های API در حالت `Auto` (حتی با `activeTools: []`) یا `react`، فقط یک فهرست فشرده (`skill_catalog`, اولویت `97`, سقف ۸ KB) تزریق می‌شود و بارگذاری کامل از طریق ابزار سیستمی فقط‌خواندنی و بدون approval با نام رزروشدهٔ `read_skill` انجام می‌گیرد (شمرده شدن در `maxToolSteps`، ایزولاسیون بر اساس `studio_runs.skills_snapshot`، خطای یکسان `RESOURCE_UNAVAILABLE`).
   - عامل‌های `local`، `cli` و `single_turn` صریح در v1 وضعیت `not_loaded_by_backend` را صادقانه گزارش می‌کنند.
3. **لایهٔ ۳ — Workspace Instructions (`AGENTS.md`)**: فقط‌خواندنی و متعلق به دیسک/گیت مخزن.
   - `WorkspaceInstructionDiscoveryService` تمام الگوهای قطعی v1 (`AGENTS.md`، `CLAUDE.md`، `.agents/rules/*.md`، `.cursor/rules/*.mdc`، `.agents/skills/*/SKILL.md`، `.claude/skills/*/SKILL.md`، `.grok/skills/*/SKILL.md`) را با بررسی canonical `lstat`/`realpathSync.native`، `assertWorkspacePathBelongsToOrganization`، `SandboxExecutionBarrier`، سقف عمق/تعداد/بایت، و redact کردن اسرار کشف می‌کند.
   - تزریق اختیاری (`includeWorkspaceInstructions`) برای عامل‌های `api` و `local` فقط فایل‌های `AGENTS.md` را تا سقف ۳۲ KB در اولویت `98` (`workspace_instructions`) می‌افزاید. برای عامل‌های CLI هیچ‌گاه تزریق مضاعف انجام نمی‌شود و فایل‌های سازگار با provider با وضعیت `auto_discovered_by_cli` در رویداد `agent.context_resolved` ثبت می‌شوند.

## Observability

Operational truth در `RunStore`/`StudioStore` و execution timeline است. OpenTelemetry و Langfuse فقط لایه‌ی deep observability اختیاری هستند و خرابی exporter نباید workflow را fail کند. usage و cost فقط وقتی نمایش داده می‌شوند که provider مقدار معتبر گزارش کرده باشد؛ cost تخمینی ساخته نمی‌شود.

## ساختار کد

```text
apps/web/                 Next.js control plane، Auth.js، BFF و UI
apps/server/              Hono API، composition، compiler، RunExecutor و stores
packages/types/            قراردادهای مشترک domain و event
src/agents/runtime/        AgentRuntime، executors و WorkerRuntime
src/tools/                ToolRuntime و executorهای ابزار
src/security/             credential gateway client و resolver کلید provider
src/broker/               Credential Broker مستقل (contract، policy، storeها، audit، HTTP)
src/memory/                قراردادها، application و PostgreSQL/in-memory adapters
src/observability/         telemetry و redaction
infrastructure/            PostgreSQL migrations و Docker worker image
docs/                     مستندات canonical جاری
```
