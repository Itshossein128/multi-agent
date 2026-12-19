import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { source } from "@/lib/source";
import { localePath } from "@/lib/i18n";

const copy = {
  en: {
    pill: "Complete User Tutorial · 24 Guides",
    title: "Master Multi-Agent Studio",
    titleAccent: "from first install to production.",
    intro:
      "The complete, step-by-step user manual and tutorial for building, governing and operating multi-agent software workflows — covering organizations, projects, workspaces, agents, visual graphs, tasks, approvals, memory, goals, routines, webhooks and budgets.",
    start: "Start the tutorial",
    firstWorkflow: "10-minute first workflow",
    signals: [
      {
        title: "Studio Web (:3060) & Server (:4000)",
        body: "Authenticated Next.js control plane + Hono LangGraph runtime",
      },
      {
        title: "4 Workflow Archetypes & 10 Node Types",
        body: "Linear DAG, Hierarchical Supervisor, Evaluator-Optimizer & Swarm",
      },
      {
        title: "Fail-Closed Governance",
        body: "PostgreSQL RLS, Credential Broker leases, container workers & USD budgets",
      },
    ],
    pathEyebrow: "STEP-BY-STEP LEARNING PATH",
    pathTitle: "Follow the 6-stage curriculum from zero to autonomous operations.",
    pathLink: "Hands-on walkthrough",
    directoryEyebrow: "COMPLETE DOCUMENTATION DIRECTORY",
    directoryTitle: "Every feature, screen and operational boundary explained.",
    architectureLink: "View architecture",
    steps: [
      {
        number: "01",
        title: "Install & onboard",
        text: "Start PostgreSQL, run migrations, launch Studio, register your account and create an organization.",
        slug: "getting-started",
      },
      {
        number: "02",
        title: "Projects & workspaces",
        text: "Create a project, attach Git repositories and configure isolated branch workspaces.",
        slug: "projects-and-workspaces",
      },
      {
        number: "03",
        title: "Agents & tools",
        text: "Register API, CLI or local agents, set execution policies, enable heartbeats and test live.",
        slug: "agents",
      },
      {
        number: "04",
        title: "Visual workflows",
        text: "Connect all 10 node types across Linear, Supervisor, Evaluator-Optimizer or Swarm archetypes.",
        slug: "workflows",
      },
      {
        number: "05",
        title: "Tasks, approvals & runs",
        text: "Dispatch work on the Kanban board, approve human gates and inspect live SSE run timelines.",
        slug: "tasks",
      },
      {
        number: "06",
        title: "Automate & govern",
        text: "Delegate company goals, schedule cron routines, wire HMAC webhooks and enforce USD cost budgets.",
        slug: "goals-and-delegation",
      },
    ],
  },
  fa: {
    pill: "آموزش جامع کاربری · ۲۴ راهنمای گام‌به‌گام",
    title: "تسلط کامل بر Multi-Agent Studio",
    titleAccent: "از نصب اولیه تا عملیات Production.",
    intro:
      "راهنمای آموزشی کامل و گام‌به‌گام برای کار با تمامی بخش‌های Multi-Agent Studio: سازمان‌ها، پروژه‌ها، Workspaceها، ساخت Agent و Tool، طراحی گراف‌های تصویری، بورد کانبان Taskها، تایید انسانی، حافظه‌ی بلندمدت، اهداف سازمانی، زمان‌بندی‌ها، وب‌هوک‌ها و کنترل بودجه.",
    start: "شروع آموزش گام‌به‌گام",
    firstWorkflow: "اولین Workflow در ۱۰ دقیقه",
    signals: [
      {
        title: "وب Studio (:3060) و سرور (:4000)",
        body: "رابط کنترلی Next.js به همراه موتور اجرایی Hono و LangGraph",
      },
      {
        title: "۴ الگوی معماری و ۱۰ نوع گره",
        body: "پشتیبانی از Linear DAG، Supervisor، Evaluator-Optimizer و Swarm",
      },
      {
        title: "حاکمیت و امنیت Fail-Closed",
        body: "ایزولاسیون RLS، سرویس Credential Broker، کانتینر ورکر و سقف بودجه",
      },
    ],
    pathEyebrow: "مسیر یادگیری گام‌به‌گام",
    pathTitle: "در ۶ مرحله از نصب اولیه به اجرای خودکار و سازمانی برسید.",
    pathLink: "آموزش عملی اولین گراف",
    directoryEyebrow: "فهرست کامل مستندات و آموزش‌ها",
    directoryTitle: "تمامی صفحات، قابلیت‌ها و مرزهای عملیاتی پلتفرم در یک نگاه.",
    architectureLink: "مشاهده‌ی معماری",
    steps: [
      {
        number: "۰۱",
        title: "نصب و راه‌اندازی سازمان",
        text: "اجرای PostgreSQL، اعمال Migrationها، ساخت حساب کاربری و تکمیل ویزارد سازمان.",
        slug: "getting-started",
      },
      {
        number: "۰۲",
        title: "پروژه‌ها و Workspaceها",
        text: "ساخت پروژه، اتصال مخازن Git و تعریف Workspaceهای ایزوله با Branch اختصاصی.",
        slug: "projects-and-workspaces",
      },
      {
        number: "۰۳",
        title: "ساخت Agent و Tool",
        text: "تعریف عامل‌های API، CLI یا Local، تنظیم سیاست‌های امنیتی، ضربان خودکار و تست زنده.",
        slug: "agents",
      },
      {
        number: "۰۴",
        title: "طراحی گراف Workflow",
        text: "کار با ۱۰ نوع گره و ۴ الگوی معماری (Linear، Supervisor، Evaluator-Optimizer و Swarm).",
        slug: "workflows",
      },
      {
        number: "۰۵",
        title: "مدیریت Task، تایید و Run",
        text: "اجرای کار در بورد کانبان، پاسخ به درگاه تایید انسانی و بررسی تایم‌لاین زنده‌ی رویدادها.",
        slug: "tasks",
      },
      {
        number: "۰۶",
        title: "اتوماسیون، اهداف و بودجه",
        text: "تفویض اهداف سازمانی، زمان‌بندی Routines، وب‌هوک‌های HMAC و سقف بودجه‌ی دلاری.",
        slug: "goals-and-delegation",
      },
    ],
  },
} as const;

export default async function HomePage({ params }: PageProps<"/[lang]">) {
  const { lang } = await params;
  const locale = lang === "fa" ? "fa" : "en";
  const t = copy[locale];
  const Arrow = locale === "fa" ? ArrowLeft : ArrowRight;
  const pages = source
    .getPages(locale)
    .slice()
    .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0));
  const groups = [...new Set(pages.map((page) => page.data.group).filter(Boolean))] as string[];

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-4 py-12 md:px-8">
      <section className="grid gap-8 md:grid-cols-[1.1fr_0.9fr] md:items-center">
        <div>
          <p className="mb-4 inline-flex rounded-full border bg-fd-card px-3 py-1 text-xs font-medium text-fd-muted-foreground">
            {t.pill}
          </p>
          <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">
            {t.title}
            <span className="mt-2 block text-fd-primary">{t.titleAccent}</span>
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-7 text-fd-muted-foreground">{t.intro}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link
              href={localePath(locale, "/docs/getting-started")}
              className="inline-flex items-center gap-2 rounded-lg bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
            >
              {t.start} <Arrow size={16} />
            </Link>
            <Link
              href={localePath(locale, "/docs/first-workflow")}
              className="inline-flex items-center gap-2 rounded-lg border bg-fd-card px-4 py-2 text-sm font-medium"
            >
              {t.firstWorkflow}
            </Link>
          </div>
        </div>
        <div className="rounded-2xl border bg-fd-card p-6">
          <div className="grid gap-3">
            {["AgentRuntime", "Workflow", "Policy", "RunStore"].map((label) => (
              <div key={label} className="rounded-xl border bg-fd-background px-4 py-3 text-sm font-medium">
                {label}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        {t.signals.map((signal) => (
          <div key={signal.title} className="rounded-xl border bg-fd-card p-4">
            <h2 className="text-sm font-semibold">{signal.title}</h2>
            <p className="mt-2 text-sm text-fd-muted-foreground">{signal.body}</p>
          </div>
        ))}
      </section>

      <section>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium tracking-[0.14em] text-fd-primary">{t.pathEyebrow}</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight">{t.pathTitle}</h2>
          </div>
          <Link href={localePath(locale, "/docs/first-workflow")} className="text-sm font-medium text-fd-primary">
            {t.pathLink}
          </Link>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {t.steps.map((step) => (
            <Link
              key={step.slug}
              href={localePath(locale, `/docs/${step.slug}`)}
              className="rounded-xl border bg-fd-card p-4 transition-colors hover:bg-fd-accent/60"
            >
              <div className="text-xs font-medium text-fd-primary">{step.number}</div>
              <h3 className="mt-3 text-base font-semibold">{step.title}</h3>
              <p className="mt-2 text-sm leading-6 text-fd-muted-foreground">{step.text}</p>
            </Link>
          ))}
        </div>
      </section>

      <section>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium tracking-[0.14em] text-fd-primary">{t.directoryEyebrow}</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight">{t.directoryTitle}</h2>
          </div>
          <Link href={localePath(locale, "/docs/architecture")} className="text-sm font-medium text-fd-primary">
            {t.architectureLink}
          </Link>
        </div>
        <div className="flex flex-col gap-8">
          {groups.map((group) => (
            <div key={group}>
              <h3 className="mb-3 text-xs font-medium uppercase tracking-[0.12em] text-fd-primary">{group}</h3>
              <div className="grid gap-3 md:grid-cols-2">
                {pages
                  .filter((page) => page.data.group === group)
                  .map((page) => (
                    <Link
                      key={page.url}
                      href={page.url}
                      className="rounded-xl border bg-fd-card p-4 transition-colors hover:bg-fd-accent/60"
                    >
                      <h4 className="text-sm font-semibold">{page.data.title}</h4>
                      <p className="mt-2 text-sm leading-6 text-fd-muted-foreground">{page.data.description}</p>
                    </Link>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
