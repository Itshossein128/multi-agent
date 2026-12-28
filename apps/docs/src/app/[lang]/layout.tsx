import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Inter, Vazirmatn } from "next/font/google";
import { RootProvider } from "fumadocs-ui/provider/next";
import { i18nProvider } from "fumadocs-ui/i18n";
import { translations } from "@/lib/layout.shared";
import { i18n } from "@/lib/i18n";
import "../global.css";

const inter = Inter({
  subsets: ["latin"],
});

const vazirmatn = Vazirmatn({
  subsets: ["arabic"],
});

export const metadata: Metadata = {
  title: {
    default: "Multi-Agent Studio Docs",
    template: "%s · Multi-Agent Studio Docs",
  },
  description:
    "Architecture, security, development and operations documentation for Multi-Agent Studio.",
};

export default async function Layout({ params, children }: LayoutProps<"/[lang]">) {
  const { lang } = await params;
  if (!i18n.languages.some((locale) => locale === lang)) notFound();
  const dir = lang === "fa" ? "rtl" : "ltr";
  const font = lang === "fa" ? vazirmatn : inter;

  return (
    <html lang={lang} dir={dir} className={font.className} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col" dir={dir}>
        <RootProvider dir={dir} i18n={i18nProvider(translations, lang)}>
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
