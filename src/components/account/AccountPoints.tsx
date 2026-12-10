import { api } from "convex/_generated/api";
import { useQueries, type RequestForQueries } from "convex/react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { accountBookingHref, accountHref } from "@/lib/account/account-links";
import { daysBetween } from "@/lib/account/account-format";
import { formatDate, formatMoney, formatNumber } from "@/shared/format";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "use-intl";
import Link from "@/platform/link";
import { AccountGate } from "./AccountGate";
import { signed } from "./AccountBookings";
import { useAccountFrom } from "./AccountShell";
import { ItemList, ItemRow, LoadingBlock, Notice, PageTitle, SectionBoundary, SectionTitle } from "./AccountParts";
import type { PointsEntry, PointsPage } from "./account-types";
import { useResortToday } from "./useResortToday";

export const POINT_FILTERS = ["all", "earned", "redeemed", "expired", "reversed"] as const;
export type PointFilter = (typeof POINT_FILTERS)[number];

const PAGE_SIZE = 25;

export function filterPoints(entries: readonly PointsEntry[], kind: PointFilter, year: string) {
  return entries.filter((entry) => (kind === "all" || entry.kind === kind) && (year === "all" || entry.businessDate.startsWith(year)));
}

export function AccountPoints() {
  return <AccountGate>{() => <SectionBoundary><PointsBody /></SectionBoundary>}</AccountGate>;
}

/** Pages load one after another; each page's cursor comes from the previous answer. */
function usePointsPages() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const requests = useMemo(() => {
    const pages: RequestForQueries = {};
    cursors.forEach((cursor, index) => {
      pages[String(index)] = { query: api.pos.guestAccount.points, args: { paginationOpts: { numItems: PAGE_SIZE, cursor } } };
    });
    return pages;
  }, [cursors]);
  const results = useQueries(requests);
  const pages: (PointsPage | null | undefined)[] = cursors.map((_, index) => {
    const value: unknown = results[String(index)];
    if (value instanceof Error) throw value;
    return value as PointsPage | null | undefined;
  });
  const last = pages[pages.length - 1];
  const loadMore = last?.next ? () => setCursors((current) => [...current, last.next]) : undefined;
  return { pages, loadMore, loadingMore: pages.length > 1 && last === undefined };
}

function PointsBody() {
  const t = useTranslations("Account");
  const locale = useLocale();
  const from = useAccountFrom();
  const today = useResortToday();
  const { pages, loadMore, loadingMore } = usePointsPages();
  const [kind, setKind] = useState<PointFilter>("all");
  const [year, setYear] = useState("all");
  const first = pages[0];
  const entries = useMemo(() => pages.flatMap((page) => page?.entries ?? []), [pages]);
  const years = useMemo(() => [...new Set(entries.map((entry) => entry.businessDate.slice(0, 4)))], [entries]);
  const rows = filterPoints(entries, kind, year);

  if (first === undefined) return <><PageTitle>{t("pointsTitle")}</PageTitle><LoadingBlock lines={4} label={t("loading")} /></>;
  if (first === null) return <><PageTitle>{t("pointsTitle")}</PageTitle><Notice role="alert">{t("loadFailed")}</Notice></>;
  const { summary } = first;
  const days = summary.expiresOn ? daysBetween(today, summary.expiresOn) : null;
  const filtered = kind !== "all" || year !== "all";

  return (
    <div data-testid="account-points">
      <PageTitle>{t("pointsTitle")}</PageTitle>
      <div className="grid gap-8 md:grid-cols-[minmax(260px,340px)_minmax(0,1fr)] md:gap-12">
        <section aria-labelledby="pt-balance" className="grid content-start gap-3">
          <h2 id="pt-balance" className="sr-only">{t("currentBalance")}</h2>
          <p className="flex items-baseline gap-2">
            <b className="font-serif text-5xl font-semibold tabular-nums text-foreground" data-testid="points-balance">{formatNumber(summary.balance, { locale })}</b>
            <span className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{t("points")}</span>
          </p>
          <p className="text-sm leading-relaxed text-foreground" data-testid="points-expiry">
            {summary.expiresOn && summary.balance > 0 ? (
              <b className={cn(days !== null && days <= 30 && "text-amber-800 dark:text-amber-300")}>
                {t("pointsAllExpire", { points: formatNumber(summary.balance, { locale }), date: formatDate(summary.expiresOn, { locale }), days: Math.max(0, days ?? 0) })}
              </b>
            ) : t("pointsNoExpiry")}
          </p>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border text-center sm:grid-cols-4 md:grid-cols-2">
            {(["earned", "redeemed", "expired", "reversed"] as const).map((key) => (
              <div key={key} className="bg-background px-2 py-2">
                <dt className="text-xs text-muted-foreground">{t(`pointsKind.${key}`)}</dt>
                <dd className="font-semibold tabular-nums text-foreground">{formatNumber(summary[key], { locale })}</dd>
              </div>
            ))}
          </dl>
          {summary.program === "on" && summary.earnRule ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("pointsEarnExplain", { points: summary.earnRule.points, amount: formatMoney(summary.earnRule.perAmount, summary.earnRule.currency, { locale }) })}
            </p>
          ) : summary.program === "off" ? <Notice>{t("pointsProgramOff")}</Notice> : <Notice>{t("pointsProgramNone")}</Notice>}
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("pointsNotMoney")}{" "}
            <Link href={accountHref("wallet", locale, from)} className="font-semibold text-primary hover:underline">{t("sections.wallet")}</Link>
          </p>
        </section>

        <section aria-labelledby="pt-history">
          <SectionTitle id="pt-history" extra={<span className="text-xs text-muted-foreground" aria-live="polite" data-testid="points-count">{t("entries", { count: rows.length })}</span>}>
            {t("history")}
          </SectionTitle>
          <div className="flex flex-wrap items-center gap-2 py-2">
            <div role="group" aria-label={t("showFilter")} className="flex flex-wrap gap-1.5">
              {POINT_FILTERS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={kind === option}
                  onClick={() => setKind(option)}
                  className={cn(
                    "min-h-11 rounded-full border px-3 text-sm font-semibold",
                    kind === option ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-muted",
                  )}
                >
                  {option === "all" ? t("all") : t(`pointsKind.${option}`)}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-2 text-sm text-foreground">
              <span id="points-year-label">{t("year")}</span>
              <SelectField
                aria-labelledby="points-year-label"
                data-testid="points-year"
                className="min-h-11 w-auto min-w-32"
                value={year}
                onValueChange={setYear}
                options={[{ value: "all", label: t("allYears") }, ...years.map((value) => ({ value, label: value }))]}
              />
            </div>
          </div>
          {rows.length ? (
            <ItemList>
              {rows.map((entry) => (
                <ItemRow
                  key={entry.key}
                  testId="points-row"
                  href={entry.bookingKey ? accountBookingHref(entry.bookingKey, locale, from, "points") : undefined}
                  title={`${t(`pointsKind.${entry.kind}`)} · ${entry.label}`}
                  detail={formatDate(entry.businessDate, { locale })}
                  value={<span className={entry.points > 0 ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground"}>{signed(entry.points, locale)}</span>}
                />
              ))}
            </ItemList>
          ) : (
            <div className="grid justify-items-start gap-3 py-4" data-testid="points-empty">
              <p className="text-sm text-muted-foreground">{filtered ? t("pointsNoneFiltered") : t("pointsNone")}</p>
              {filtered ? (
                <Button type="button" variant="outline" className="min-h-11" onClick={() => { setKind("all"); setYear("all"); }}>{t("showAllHistory")}</Button>
              ) : null}
            </div>
          )}
          {loadMore || loadingMore ? (
            <Button type="button" variant="outline" className="mt-3 min-h-11" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? t("loading") : t("loadOlder")}
            </Button>
          ) : null}
        </section>
      </div>
    </div>
  );
}
