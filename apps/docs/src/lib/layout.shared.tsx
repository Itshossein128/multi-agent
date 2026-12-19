import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { fa } from "@fumadocs/language/fa";
import { uiTranslations } from "fumadocs-ui/i18n";
import { i18n, localePath } from "@/lib/i18n";

export const translations = i18n
  .translations()
  .extend(uiTranslations())
  .preset("fa", fa())
  .add({
    en: {
      displayName: "English",
    },
    fa: {
      displayName: "فارسی",
    },
  });

export function baseOptions(locale: string): BaseLayoutProps {
  const isFa = locale === "fa";

  return {
    nav: {
      title: "Multi-Agent Studio",
      url: localePath(locale, "/"),
    },
    githubUrl: "https://github.com/Itshossein128/multi-agent",
    links: [
      {
        type: "main",
        text: isFa ? "مستندات" : "Docs",
        url: localePath(locale, "/docs/getting-started"),
      },
    ],
  };
}
