import { defineI18n } from "fumadocs-core/i18n";

export const i18n = defineI18n({
  defaultLanguage: "en",
  languages: ["en", "fa"],
  hideLocale: "default-locale",
});

export function localePath(locale: string, path = "/") {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (locale === i18n.defaultLanguage) return normalized;
  return normalized === "/" ? `/${locale}` : `/${locale}${normalized}`;
}
