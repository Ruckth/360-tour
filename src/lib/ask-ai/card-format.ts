import { useMemo } from "react";
import { useLocale, useTranslations } from "use-intl";
import type { CardValue } from "convex/shared/staffTasks";
import { resortLocalParts } from "convex/shared/time";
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
export function formatCardValue(value: CardValue, format: CardFormat, label?: string): string {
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
    case "state": {
      // A row can word its own on and off ("Maintenance: Not running") instead of the plain On and Off.
      const own = label && has(`values.stateBy.${label}.on`) ? `values.stateBy.${label}` : "values.state";
      return t(`${own}.${value.on ? "on" : "off"}`);
    }
    case "percent":
      return formatNumber(value.basisPoints / 10_000, { locale, style: "percent", maximumFractionDigits: 2 });
    case "choice":
      // A fixed word the server picks ("paused", "spaMenu"); a newer one reads as its key.
      return has(`values.choice.${value.choice}`) ? t(`values.choice.${value.choice}`) : value.choice;
  }
}

/** A moment in resort (Bangkok) time, for "Undo until …". */
export function formatInstant(at: number, format: Pick<CardFormat, "locale">): string {
  return formatDateTime(at, { locale: dateLocale(format.locale) });
}

/**
 * An undo limit. One at resort midnight (a cost method change starting on the 1st) reads as the last whole day it is
 * open, "31 Dec 2026", not "1 Jan 2027, 00:00", which reads as if the 1st were still included. Any other time keeps it.
 */
export function formatUndoLimit(at: number, format: Pick<CardFormat, "locale">): string {
  if (resortLocalParts(at).time !== "00:00") return formatInstant(at, format);
  return formatDate(resortLocalParts(at - 1).date, { locale: dateLocale(format.locale) });
}

const DAY = 86_400_000;

/**
 * When something happened, as a staff member reads it: "14:03" today (resort time), "Yesterday 09:10", else "12 Dec, 16:40".
 * `now` is a parameter so the card stays pure and testable.
 */
export function formatWhen(at: number, format: Pick<CardFormat, "locale" | "t">, now: number): string {
  if (sameResortDay(at, now)) return staffTime(at);
  if (sameResortDay(at, now - DAY)) return format.t("when.yesterday", { time: staffTime(at) });
  return formatDateTime(at, { locale: dateLocale(format.locale), year: false });
}

function sameResortDay(a: number, b: number) {
  return formatDate(a, { locale: "en-GB", style: "medium" }) === formatDate(b, { locale: "en-GB", style: "medium" });
}

/** A row's label ("Waiting emails"); a label a newer server adds reads as "Detail". */
export function rowLabel(format: CardFormat, key: string): string {
  return format.has(`rows.${key}`) ? format.t(`rows.${key}`) : format.t("rows.unknown");
}

/** What "no undo" says for a task: its own line (the mail task only restarts emails), else "Cannot be undone". */
export function noUndoText(format: CardFormat, kind: string): string {
  return format.has(`noUndo.${kind}`) ? format.t(`noUndo.${kind}`) : format.t("noUndo.default");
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

/** Why the server refused: its code, and what the clash was when it said. */
export type Refusal = { reasonKey: string; details?: { from?: string; to?: string; count?: number; times?: string } };

/**
 * The words for a refusal's code (`refuse(code, …)`, verbatim); an unknown (newer) code reads generically. A clash
 * that came with details (the nights taken, a count) names them (`reasonDetail.<code>`).
 */
export function reasonText(format: CardFormat, { reasonKey, details }: Refusal): string {
  const key = REASON_ALIASES[reasonKey] ?? reasonKey;
  if (details && format.has(`reasonDetail.${key}`)) {
    const day = (value = "") => (value ? formatDate(value, { locale: dateLocale(format.locale) }) : "");
    return format.t(`reasonDetail.${key}`, { from: day(details.from), to: day(details.to), count: details.count ?? 0, times: details.times ?? "" });
  }
  return format.t(format.has(`reasons.${key}`) ? `reasons.${key}` : "reasons.default");
}

/** The cards' words for a refusal's code (aliases included, so MAINTENANCE reads as maintenance_on); null when they have none. */
export function knownReasonText(format: CardFormat, reasonKey: string): string | null {
  const key = REASON_ALIASES[reasonKey] ?? reasonKey;
  return format.has(`reasons.${key}`) ? format.t(`reasons.${key}`) : null;
}
