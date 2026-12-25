import type { Locale } from "@/i18n/routing";
import type en from "../../messages/health/en.json";

/**
 * What a customer reads or signs about health records (messages/health/<language>.json): the consent and
 * the results page. Kept beside messages/commerce/, and loaded only where it is shown.
 */
export type HealthMessages = typeof en;

const CATALOGS: Record<Locale, () => Promise<{ default: unknown }>> = {
  en: () => import("../../messages/health/en.json"),
  th: () => import("../../messages/health/th.json"),
  "zh-CN": () => import("../../messages/health/zh-CN.json"),
  ja: () => import("../../messages/health/ja.json"),
  ko: () => import("../../messages/health/ko.json"),
  fr: () => import("../../messages/health/fr.json"),
  de: () => import("../../messages/health/de.json"),
  es: () => import("../../messages/health/es.json"),
  it: () => import("../../messages/health/it.json"),
  ru: () => import("../../messages/health/ru.json"),
  hi: () => import("../../messages/health/hi.json"),
};

export const loadHealthMessages = async (locale: Locale) => (await CATALOGS[locale]()).default as HealthMessages;
