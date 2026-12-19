import { useMemo } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { CardValue } from "@/components/admin/ask-ai/ask-ai-types";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "@/shared/format";
import { staffTime } from "@/shared/format/dates";

/** `Commerce.assistant` as the formatter needs it: words by key, and whether a key exists. */
export type CardFormat = {
  locale: string;
  t: (key: string, values?: Record<string, string | number>) => string;
  has: (key: string) => boolean;
};

/** The viewer's language and the Commerce.assistant words, for every card and list on the page. */
export function useCardFormat(): CardFormat {
  const locale = useLocale();
  const t = useTranslations("Commerce.assistant");
  return useMemo(() => ({ locale, t: (key, values) => t(key, values), has: (key) => t.has(key) }), [locale, t]);
}

/** English reads the admin's own 24-hour style ("1 Feb 2027, 00:00"); other languages use theirs. */
const dateLocale = (locale: string) => (locale === "en" ? undefined : locale);

/**
 * One typed card value as the viewer reads it. Dates and times are resort (Bangkok) time and money is
 * integer satang through the shared helpers; the server never sends a sentence.
 */
export function formatCardValue(value: CardValue, format: CardFormat): string {
  const { locale, t, has } = format;
  switch (value.type) {
    case "text":
      return value.text;
    case "sku":
      return value.sku ?? t("values.none");
    case "method":
      return has(`values.method.${value.method}`) ? t(`values.method.${value.method}`) : value.method;
    case "date":
      return formatDate(value.date, { locale: dateLocale(locale) });
    case "money":
      return formatMoney(value.satang, "THB", { locale });
    case "count":
      return `${formatNumber(value.count, { locale })}${value.atLeast ? "+" : ""}`;
    case "state":
      return t(value.on ? "values.state.on" : "values.state.off");
  }
}

/** A moment in resort (Bangkok) time, for "Undo until …". */
export function formatInstant(at: number, format: Pick<CardFormat, "locale">): string {
  return formatDateTime(at, { locale: dateLocale(format.locale) });
}

const DAY = 86_400_000;

/**
 * When something happened, as a staff member reads it: "14:03" today (resort time), else "14 Dec, 14:03".
 * `now` is a parameter so the card stays pure and testable.
 */
export function formatWhen(at: number, format: Pick<CardFormat, "locale">, now: number): string {
  return Math.abs(now - at) < DAY && sameResortDay(at, now) ? staffTime(at) : formatDateTime(at, { locale: dateLocale(format.locale), year: false });
}

function sameResortDay(a: number, b: number) {
  return formatDate(a, { locale: "en-GB", style: "medium" }) === formatDate(b, { locale: "en-GB", style: "medium" });
}

/** A task's title, short description or domain in the viewer's language; an unknown (newer) task reads generically. */
export function taskText(format: CardFormat, kind: string, field: "title" | "description" | "domain"): string {
  return format.has(`taskInfo.${kind}.${field}`) ? format.t(`taskInfo.${kind}.${field}`) : format.t(`taskInfo.unknown.${field}`);
}

/** Reasons the server words in more than one way, read as one. */
const REASON_ALIASES: Record<string, string> = { maintenance: "maintenance_on", MAINTENANCE: "maintenance_on" };

/** Who asked, as a name: their display name, or "another owner" when the server has none. */
export function askerName(format: CardFormat, name: string | null): string {
  return name ?? format.t("card.someoneElse");
}

/** The words for a refusal's code (`refuse(code, …)`, verbatim); an unknown (newer) code reads generically. */
export function reasonText(format: CardFormat, reasonKey: string | null | undefined): string {
  const key = reasonKey ? (REASON_ALIASES[reasonKey] ?? reasonKey) : null;
  return key && format.has(`reasons.${key}`) ? format.t(`reasons.${key}`) : format.t("reasons.default");
}
