import Link from "next/link";

type Props = { input?: Record<string, unknown>; output?: Record<string, unknown>; workflowUrl: string };
export function DocumentationRunContext({ input, output, workflowUrl }: Props) {
  const topic = typeof input?.scope === "string" ? input.scope : undefined;
  const title = topic === "base-command-center" ? "مرکز فرمان" : topic === "base-dashboard" ? "داشبورد" : topic;
  const receipts = Array.isArray(output?.receipts) ? output.receipts as Record<string, unknown>[] : [];
  return <section dir="rtl" className="rounded-xl border border-zinc-700 p-5 space-y-3">
    <h2 className="font-semibold">موضوع مستندسازی · {title ?? "خواندن ورودی اجرا"}</h2>
    {topic && <code dir="ltr" className="block text-sm">{topic}</code>}
    <p className="text-sm">این اجرا برای تولید مستندات موضوع بالا است. پایان اجرای عوامل به معنی تأیید انتشار نیست.</p>
    {receipts.map((receipt, index) => {
      const repair = receipt.repair as { draftPath?: string; description?: string; destinations?: string[] } | undefined;
      const issues = [...(Array.isArray(receipt.issues) ? receipt.issues : []), ...(Array.isArray(receipt.review) ? receipt.review : [])].filter(v => typeof v === "string");
      const pages = Array.isArray(receipt.pages) ? receipt.pages : [];
      const executionFailed = receipt.status === "failed" || typeof receipt.error === "string";
      return <div key={index} className="space-y-2 text-sm">
        <p>{String(receipt.topic)} · {executionFailed ? "خطای اجرای سرویس" : receipt.delivered ? "منتشر شد" : "منتشر نشده است"}</p>
        {typeof receipt.error === "string" && <p role="alert" dir="auto" className="whitespace-pre-wrap break-words text-amber-500">{receipt.error}</p>}
        {repair?.description && <p>{repair.description}</p>}
        {issues.length > 0 && <><p className="font-medium">اصلاحات مورد نیاز</p><ul className="list-disc ps-5 space-y-2">{issues.map((issue, i) => <li key={i}>{String(issue)}</li>)}</ul></>}
        <p className="font-medium">محل مستندات پس از تأیید در مخزن pishgaman-docs</p>
        {pages.map((page, i) => Array.isArray(page) && typeof page[0] === "string" &&
          <code key={i} dir="ltr" className="block break-all">content/docs/{page[0]}/index.mdx</code>)}
        {repair?.destinations?.map(p => <code key={p} dir="ltr" className="block break-all">{p}</code>)}
        {repair?.draftPath ? <><p>پیش‌نویس ردشده در فایل خصوصی زیر ذخیره شده است. این فایل هنوز در سایت منتشر نشده است.</p>
          <code dir="ltr" className="block break-all">{repair.draftPath}</code></>
          : !receipt.delivered && !executionFailed && <p>در این اجرای قدیمی، پیش‌نویس ذخیره نشده است. متن نویسنده و نویسندهٔ اصلاح‌شده را در تاریخچهٔ اجرا ببینید.</p>}
      </div>;
    })}
    <p className="text-sm">برای اصلاح رفتار مشترک تولید مستندات، دستور نویسنده و بازبین و اتصال بازخورد را در گردش کار «نگارش و بازبینی یک موضوع» ویرایش کنید. پس از اصلاح، موضوع را با Scope همین شناسه دوباره اجرا کنید.</p>
    <Link className="text-sm underline" href={workflowUrl}>بازکردن گردش کار نگارش و بازبینی</Link>
  </section>;
}

