import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import { useLocale, useTranslations } from "use-intl";
import { ItemList, ItemRow, LoadingBlock, Notice } from "@/components/account/AccountParts";
import { MetricChart, type MetricChartCopy } from "@/components/ui/metric-chart";
import { StatStrip } from "@/components/ui/stat";
import { formatNumber } from "@/shared/format/money";
import { baht } from "./portal-format";

/** The chart reads 7 or 30 days; the server sends twice the longest so each period has one to compare. */
const DAYS = 30;

/** Commission by day and category, clicks, bookings and earned. */
export function PortalEarnings() {
  const t = useTranslations("Partners");
  const e = useTranslations("Partners.earnings");
  const locale = useLocale();
  const series = useQuery(api.marketing.portal.series, { days: DAYS });
  if (series === undefined) return <LoadingBlock label={t("shell.loading")} />;
  const copy: MetricChartCopy = {
    locale,
    periods: e("periods"),
    periodLabel: (days) => e("periodLabel", { days }),
    vsPrevious: (days) => e("vsPrevious", { days }),
    vs: e("vs"),
    previousPeriod: e("previousPeriod"),
    inTotal: e("inTotal"),
    chart: (label, days) => e("chartLabel", { label, days }),
  };
  const empty = series.dated ? series.points.every((point) => point.parts.every((value) => value === 0)) : series.totals.every((value) => value === 0);
  const segments = series.categories.map((category) => t(`links.destinations.${category}`));
  return (
    <section aria-labelledby="partner-page-title" className="grid gap-4">
      <h1 id="partner-page-title" className="text-lg font-semibold">{e("title")}</h1>
      <StatStrip items={[
        { label: e("clicks"), value: formatNumber(series.clicks, { locale }), hint: e("clicksHint"), info: e("clicksInfo"), infoLabel: e("clicks") },
        { label: e("bookings"), value: formatNumber(series.bookings, { locale }), hint: e("period", { days: DAYS }), info: e("bookingsInfo"), infoLabel: e("bookings") },
        { label: e("earned"), value: baht(series.earned), hint: e("period", { days: DAYS }), info: e("earnedInfo"), infoLabel: e("earned") },
      ]} />
      {!series.categories.length ? null : !series.dated ? (
        // The resort hides dates: the period's totals by category, no day axis.
        <div className="grid gap-1.5" data-testid="partner-earnings-totals">
          <ItemList label={e("chart")}>
            {segments.map((segment, index) => (
              <ItemRow key={segment} title={segment} detail={e("period", { days: DAYS })} value={baht(series.totals[index] ?? 0)} />
            ))}
          </ItemList>
          <p className="text-xs text-muted-foreground">{e("totalsOnly")}</p>
        </div>
      ) : (
        <MetricChart
          label={e("chart")}
          segments={segments}
          data={series.points}
          periods={[7, 30]}
          defaultPeriod={30}
          format="currency"
          currency="THB"
          copy={copy}
        />
      )}
      {empty ? <Notice>{e("empty")}</Notice> : null}
      {series.partial ? <p className="text-xs text-muted-foreground">{t("home.partial")}</p> : null}
    </section>
  );
}
