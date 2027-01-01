import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { METRIC_META, SALE_TYPES, rateText, type SaleType } from "convex/shared/staffPay/programme";
import { useState } from "react";
import { Row } from "@/components/ui/layout/row";
import { METRIC_CHART_COPY, MetricChart } from "@/components/ui/metric-chart";
import { Spinner } from "@/components/ui/spinner";
import { SplitBar } from "@/components/ui/split-bar";
import { StatStrip } from "@/components/ui/stat";
import { SALE_TYPE_SEGMENTS } from "@/components/staff-pay/sale-types";
import { metricText, monthToDateText } from "@/lib/staff-pay/format";
import Link from "@/platform/link";
import { LIST, SALE_TYPE_META, baht, monthOnlyLabel, payLineKind, payLineWhen, salaryText } from "./staff-pay-copy";

type Profile = Extract<FunctionReturnType<typeof api.services.pay.profile.profile>, { found: true }>;
type Challenge = Profile["month"]["challenge"][number];

const H3 = "text-sm font-semibold";

/** What each sale type is drawn in: 3:1 on the page in both themes, like Pay › Month's parts. */
const SALE_TYPE_COLOR: Record<SaleType, string> = {
  service: "var(--foreground)",
  product: "var(--gold-text)",
  package: "var(--calendar-teal)",
  session: "var(--calendar-violet)",
  stayAddon: "var(--calendar-slate)",
};

/** "Packages sold 3 of 5" for the first challenge this month. */
function challengeText(challenge: Challenge) {
  const unit = challenge.unit;
  return `${METRIC_META[challenge.metric].label} ${metricText(unit, challenge.value, "down")} of ${metricText(unit, challenge.target)}`;
}

function salaryValue(salary: Profile["month"]["salary"]) {
  if (salary.monthFigure !== null) return { value: baht(salary.monthFigure), hint: salary.kind === "monthly" ? "Monthly" : "No salary" };
  return { value: salaryText(salary), hint: salary.kind === "daily" ? "Daily rate" : "Hourly rate" };
}

/** Whole percents of what was earned that add up to 100, the left-over points to the largest remainders. Money taken back has no share. */
export function shareTexts(amounts: readonly number[]): (string | null)[] {
  const total = amounts.reduce((sum, amount) => sum + Math.max(0, amount), 0);
  const exact = amounts.map((amount) => total > 0 && amount > 0 ? amount * 100 / total : 0);
  const shares = exact.map(Math.floor);
  const byRemainder = exact.map((value, index) => ({ index, left: value % 1 })).sort((a, b) => b.left - a.left);
  const missing = total > 0 ? 100 - shares.reduce((sum, share) => sum + share, 0) : 0;
  for (const { index } of byRemainder.slice(0, missing)) shares[index]! += 1;
  return amounts.map((amount, index) => amount > 0 ? shares[index] ? `${shares[index]}%` : "<1%" : null);
}

/**
 * This month's pay on one strip, then its commission once: the days against the same days of last month, and one list by
 * sale type with each one's share and the bills behind it. Then the rates it was earned at.
 */
export function ProfileEarnings({ staffId }: { staffId: Id<"staff"> }) {
  const view = useQuery(api.services.pay.profile.profile, { staffId });
  const [open, setOpen] = useState<SaleType | null>(null);
  if (view === undefined) return <Spinner label="Loading earnings" />;
  if (!view.enabled || !view.found) return null;
  const { month, lastMonth, rates, subtitles } = view;
  const monthName = monthOnlyLabel(month.month), lastName = monthOnlyLabel(lastMonth.month);
  const salary = salaryValue(month.salary);
  const challenge = month.challenge[0];
  // Challenge bonuses and bonuses or deductions added by hand, as Pay › Month counts them.
  const bonus = month.bonus + month.adjustments;
  const overrides = rates.overrides;
  const daysOf = (key: string) => view.daily.filter((point) => point.date.startsWith(key));
  const days = daysOf(month.month);
  // Sold or taken back this month: a type with neither says nothing.
  const types = SALE_TYPES.filter((type) => month.commission[type] !== 0 || month.counts[type] !== 0);
  const shares = shareTexts(types.map((type) => month.commission[type]));
  const parts = types.filter((type) => month.commission[type] !== 0)
    .map((type) => ({ key: type, amount: month.commission[type], color: SALE_TYPE_COLOR[type], taken: month.commission[type] < 0 }));
  return (
    <>
      <StatStrip plain items={[
        { label: "Pay so far", value: baht(month.paySoFar), hint: monthToDateText(view.today),
          info: `Salary for the month, commission earned so far, and bonuses or deductions. Final once ${monthName} is closed.` },
        { label: "Salary", value: salary.value, hint: salary.hint, info: "From the pay plan. Daily and hourly rates aren’t added to month totals." },
        { label: "Commission", value: baht(month.commissionTotal), hint: `${lastName.slice(0, 3)} at this point: ${baht(month.lastMonthSamePoint)}`,
          info: "Earned on paid lines, after discounts, excluding VAT. Refunds take it back in the month they happen." },
        { label: "Bonus", value: baht(bonus), hint: challenge ? challengeText(challenge) : "No challenge this month",
          info: `Challenge bonuses, and bonuses or deductions added on Pay › Month.${challenge ? ` ${monthName} challenge: ${challenge.title}, for a ${baht(challenge.amount)} bonus, added when ${monthName} is closed.` : ""}` },
      ]} />
      {view.partial ? <p className="text-xs text-muted-foreground">Some lines couldn’t be read, so these totals may be low.</p> : null}

      <section aria-labelledby="profile-commission" className="grid gap-4">
        <h3 id="profile-commission" className={H3}>Commission in {monthName}</h3>
        {types.length ? (
          <>
            <MetricChart
              label={`Commission in ${monthName}`}
              segments={SALE_TYPE_SEGMENTS}
              data={days}
              against={daysOf(lastMonth.month).slice(0, days.length)}
              copy={{
                ...METRIC_CHART_COPY,
                vsPrevious: () => `${month.lastMonthSamePoint ? "vs" : "none on"} the same days in ${lastName}`,
                previousPeriod: lastName,
                chart: (label) => `${label}, day by day. Arrow keys read each day.`,
              }}
            />
            {parts.length > 1 ? (
              <SplitBar label={parts.map(({ key, amount }) => `${SALE_TYPE_META[key].label} ${baht(amount)}`).join(", ")} parts={parts} />
            ) : null}
            <ul className={LIST}>
              {types.map((type, index) => (
                <Row
                  key={type}
                  leading={<span aria-hidden className="mt-1.5 block size-2 rounded-full" style={{ background: SALE_TYPE_COLOR[type] }} />}
                  title={SALE_TYPE_META[type].label}
                  subtitle={`${subtitles[type]} · ${rateText(rates.rates[type])}`}
                  meta={
                    <span className="flex flex-wrap items-baseline justify-end gap-x-3 tabular-nums *:whitespace-nowrap">
                      {parts.length > 1 && shares[index] ? <span className="text-xs text-muted-foreground">{shares[index]}</span> : null}
                      <span className="text-sm font-semibold">{baht(month.commission[type])}</span>
                    </span>
                  }
                  open={open === type}
                  onClick={() => setOpen((current) => (current === type ? null : type))}
                  detail={open === type ? <BillLines staffId={staffId} month={month.month} saleType={type} /> : null}
                />
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing sold or treated yet.</p>
        )}
      </section>

      {view.payLines.length ? (
        <section aria-labelledby="profile-pay-lines" className="grid gap-2">
          <h3 id="profile-pay-lines" className={H3}>Bonuses and deductions in {monthName}</h3>
          <ul className={LIST}>
            {view.payLines.map((line) => (
              <li key={line.id} className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-sm sm:px-4">
                <span className="grid min-w-0 gap-0.5">
                  <span className="[overflow-wrap:anywhere]">{line.label} <span className="text-xs text-muted-foreground">· {payLineKind(line)}</span></span>
                  {line.reason ? <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{line.reason}</span> : null}
                </span>
                <span className="shrink-0 font-medium tabular-nums">{baht(line.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="profile-rates" className="grid gap-2">
        <h3 id="profile-rates" className={H3}>Rates · {rates.groupName}</h3>
        <p className="text-sm text-muted-foreground">{SALE_TYPES.map((type) => `${SALE_TYPE_META[type].short} ${rateText(rates.rates[type])}`).join(" · ")}</p>
        {overrides.length ? (
          <ul className={LIST}>
            {overrides.map((override) => (
              <li key={`${override.saleType}:${override.label}`} className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-sm sm:px-4">
                <span className="min-w-0 [overflow-wrap:anywhere]">{override.label} <span className="text-xs text-muted-foreground">· {SALE_TYPE_META[override.saleType].short}</span></span>
                <span className="shrink-0 font-medium tabular-nums">{rateText(override.rate)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Last month ({lastName}): {baht(lastMonth.total)} · {lastMonth.status === "paid" ? "paid" : lastMonth.status === "closed" ? "owed" : "not closed yet"}
        </p>
      </section>
    </>
  );
}

/** The paid lines behind one sale type this month, with the rate saved on each. */
function BillLines({ staffId, month, saleType }: { staffId: Id<"staff">; month: string; saleType: SaleType }) {
  const result = useQuery(api.services.pay.commission.personLines, { staffId, month, saleType });
  if (result === undefined) return <Spinner label="Loading lines" />;
  if (!result.enabled || !result.lines.length) return <p className="text-sm text-muted-foreground">Nothing this month.</p>;
  return (
    <div className="grid gap-1.5">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px] tabular-nums">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 font-medium">Bill</th>
              <th scope="col" className="font-medium">Line</th>
              <th scope="col" className="text-right font-medium">Counted</th>
              <th scope="col" className="text-right font-medium">Rate</th>
              <th scope="col" className="text-right font-medium">Earned</th>
            </tr>
          </thead>
          <tbody>
            {result.lines.map((line) => (
              <tr key={line._id} className="border-t border-border">
                <td className="py-1.5 pr-2">
                  {line.orderId ? (
                    <Link href={`/admin/receipt/${line.orderId}`} className="font-medium text-primary underline-offset-2 hover:underline">
                      {line.receiptNumber ? `#${line.receiptNumber}` : "Bill"}
                    </Link>
                  ) : <span className="font-medium">{line.confirmationCode ?? "Visit"}</span>}{" "}
                  <span className="text-muted-foreground">{payLineWhen(line, saleType)}</span>
                </td>
                <td className="pr-2">{line.label}</td>
                <td className="text-right">{line.base ? baht(line.base) : "—"}</td>
                <td className="text-right whitespace-nowrap">{rateText(line.rate)}</td>
                <td className="text-right font-semibold">{baht(line.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.partial ? <p className="text-xs text-muted-foreground">Showing the newest 200 lines.</p> : null}
      <p className="text-xs text-muted-foreground">The rate is saved on each line when it’s paid, so later rate changes never change these.</p>
    </div>
  );
}
