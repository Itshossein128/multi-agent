# Multi-Agent Studio

> یک پلتفرم self-hosted برای تعریف، اجرای و مشاهده‌ی workflowهای چندایجنتی است.

وب‌اپلیکیشن نقش control plane را دارد؛ سرور TypeScript اجرای workflow، policy، مالکیت، ابزارها و persistence را کنترل می‌کند و LangGraph موتور اجرای graph است.

## شروع سریع

پیش‌نیازها: Node.js 20+، pnpm 10.17.0 و Docker برای PostgreSQL.

```bash
pnpm install --frozen-lockfile
pnpm db:dev:up
pnpm db:migrate
pnpm dev
```

برای verification کامل:

```bash
pnpm test --runInBand
pnpm --filter server build
pnpm --filter web build
```

برای baseline تکرارپذیر کیفیت حافظه، `pnpm memory:benchmark` را اجرا کنید. سناریوها، modeها، metricها و مسیر اختیاری live-provider در [`docs/memory-benchmark.md`](docs/memory-benchmark.md) مستند شده‌اند.

## ساخت و اجرای گردش‌کار بدون کدنویسی

۱. در ویرایشگر، یک گره **Input**، یک **Agent** و یک **Output** اضافه کنید و به همین ترتیب به هم وصل کنید. یک ایجنت با مدل پیکربندی‌شده انتخاب کنید.

۲. برای ورودی چندفیلدی، در گره Input قالب JSON یا Text & JSON را مجاز کنید. در **I/O Contract** و بخش **Input schema**، نام و نوع هر فیلد را انتخاب کنید و **Add field** را بزنید. برای نمونه، `topic` را از نوع `string` و `count` را از نوع `integer` بسازید. با برداشتن تیک **Required** فیلد اختیاری می‌شود.

۳. در نوار ابزار **Fill fields** را بزنید، مقدارها را وارد کنید و **Use values** را انتخاب کنید. **Run** تغییرات را پیش از اجرا ذخیره می‌کند. اگر ذخیره شکست بخورد، اجرا آغاز نمی‌شود. تغییرات تنظیمات مشترک ایجنت و ابزار در حین ویرایش ذخیره می‌شوند.

فرم بصری از فیلدهای سادهٔ متنی، عددی، عدد صحیح و بولی پشتیبانی می‌کند. برای ساختارهای تودرتو یا قیود پیشرفته، از **Advanced JSON** استفاده کنید.

## امتحان حافظه بدون کدنویسی

بعد از به‌روزرسانی، با `pnpm db:migrate` جدول حافظهٔ ورک‌فلو را ایجاد کنید. در **New workflow** از فهرست **Start with** گزینهٔ **Remember the last request** را انتخاب کنید. با **Fill fields** یک درخواست غیرحساس وارد کنید و **Run** را بزنید. بار اول `previous` برابر `null` است. در **New Run** با ورودی دوم، `previous` درخواست قبلی و `current` ورودی تازه است. این قالب نیازی به کلید مدل ندارد.

| گزینهٔ گره Memory | محل و مدت نگهداری |
| --- | --- |
| Short term | وضعیت همان اجرا، از جمله هنگام ادامه از نقطهٔ ذخیره |
| Shared | فضای جداگانهٔ `sharedMemory` برای ایجنت‌های همان اجرا |
| Long term | PostgreSQL به تفکیک سازمان، مالک اجرا، ورک‌فلو و کلید، تا جایگزینی مقدار یا حذف ورک‌فلو |

گره **Read** برای کلید ناموجود `{"found":false}` برمی‌گرداند. **Write** مقدار تازه را ذخیره می‌کند و **Read / Write** مقدار پیشین و تازه را با هم برمی‌گرداند. در گردش‌های قدیمی که از خروجی مستقیم Read / Write استفاده می‌کردند، برای حفظ شکل خروجی **Write** را انتخاب کنید. نوشتن پایدار در زمان موفقیت گره انجام می‌شود و لغو مراحل بعدی آن را برنمی‌گرداند. اندازهٔ مقدار پایدار حداکثر ۶۴ کیلوبایت است. مقادیری که فیلتر اطلاعات حساس یا محدودیت عمق و طول تغییرشان می‌دهد رد می‌شوند. از درج رمز و دادهٔ حساس در ورودی خودداری کنید. سابقهٔ اجرا می‌تواند نسخه‌ای از ورودی و خروجی را نگه دارد.

حافظهٔ خود ایجنت را در **Agent memory** تنظیم کنید. سابقهٔ کوتاه‌مدت را می‌توان برای هر ایجنت یا گره جدا کرد. برای فراخوانی بین اجراها، نوع معنایی برای واقعیت‌ها، رویدادی برای تجربه‌ها و رویه‌ای برای روش‌های قابل‌تکرار است. مجوزهای سرور دامنهٔ خواندن و نوشتن را محدود می‌کنند. این تنظیمات از کلیدهای دقیق گره Memory مستقل‌اند.

## مستندات

فهرست canonical مستندات در [`docs/README.md`](docs/README.md) قرار دارد. از فایل‌های prompt، plan و report تاریخی به‌عنوان منبع معماری استفاده نکنید؛ وضعیت جاری در [`docs/roadmap.md`](docs/roadmap.md)، محدودیت‌ها در [`docs/implementation-gaps.md`](docs/implementation-gaps.md) و شواهد آخرین verification در [`docs/verification.md`](docs/verification.md) ثبت می‌شود.

راهنمای هدف‌های سازمانی، تفویض به ایجنت‌ها و سقف هزینهٔ شرکت/ایجنت/پروژه در [`docs/organization-and-cost-budgets.md`](docs/organization-and-cost-budgets.md) آمده است.

برای مطالعه‌ی آموزشی و استفاده‌ی مرحله‌به‌مرحله از نرم‌افزار، سایت مستندات را اجرا کنید:

```bash
pnpm --filter docs dev
```

سپس به `http://localhost:3070` بروید. فهرست کامل مسیرهای اجرا (Studio، CLI، broker، worker و build تولیدی) در [`/docs/running-the-platform`](http://localhost:3070/docs/running-the-platform) است. کد سایت در [`apps/docs`](apps/docs) قرار دارد و محتوای canonical این repository همچنان در `docs/` نگه‌داری می‌شود.
