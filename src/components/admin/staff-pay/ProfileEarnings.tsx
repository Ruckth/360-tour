import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { shiftMonth } from "convex/shared/calendar";
import { METRIC_META, SALE_TYPES, rateText, type SaleType } from "convex/shared/staffPay/programme";
import { useState } from "react";
import { Row } from "@/components/ui/layout/row";
import { MetricChart } from "@/components/ui/metric-chart";
import { Spinner } from "@/components/ui/spinner";
import { StatStrip } from "@/components/ui/stat";
import { SALE_TYPE_ICON, SALE_TYPE_SEGMENTS } from "@/components/staff-pay/sale-types";
import { metricText, monthToDateText } from "@/lib/staff-pay/format";
import { formatDate } from "@/shared/format/dates";
import Link from "@/platform/link";
import { LIST, SALE_TYPE_META, baht, monthOnlyLabel, salaryText } from "./staff-pay-copy";

type Profile = Extract<FunctionReturnType<typeof api.services.pay.profile.profile>, { found: true }>;
type Challenge = Profile["month"]["challenge"][number];
type PayLine = Profile["payLines"][number];

const H3 = "text-sm font-semibold";

/** "Packages sold 3 of 5" for the first challenge this month. */
function challengeText(challenge: Challenge) {
  const unit = challenge.unit;
  return `${METRIC_META[challenge.metric].label} ${metricText(unit, challenge.value, "down")} of ${metricText(unit, challenge.target)}`;
}

/** "Challenge bonus", "Top-up", or a hand-added "Bonus" / "Deduction" by its sign. */
const lineKind = (line: Pick<PayLine, "kind" | "amount">) =>
  line.kind === "bonus" ? "Challenge bonus" : line.kind === "top_up" ? "Top-up" : line.amount < 0 ? "Deduction" : "Bonus";

function salaryValue(salary: Profile["month"]["salary"]) {
  if (salary.monthFigure !== null) return { value: baht(salary.monthFigure), hint: salary.kind === "monthly" ? "Monthly" : "No salary" };
  return { value: salaryText(salary), hint: salary.kind === "daily" ? "Daily rate" : "Hourly rate" };
}

/** This month's pay on one strip, the daily chart, commission by sale type with the bills behind it, and the rates. */
export function ProfileEarnings({ staffId }: { staffId: Id<"staff"> }) {
  const view = useQuery(api.services.pay.profile.profile, { staffId });
  const [open, setOpen] = useState<SaleType | null>(null);
  if (view === undefined) return <Spinner label="Loading earnings" />;
  if (!view.enabled || !view.found) return null;
  const { month, lastMonth, rates, subtitles } = view;
  const monthName = monthOnlyLabel(month.month);
  const salary = salaryValue(month.salary);
  const challenge = month.challenge[0];
  // Challenge bonuses and bonuses or deductions added by hand, as Pay › Month counts them.
  const bonus = month.bonus + month.adjustments;
  const overrides = rates.overrides;
  return (
    <>
      <StatStrip items={[
        { label: "Pay so far", value: baht(month.paySoFar), hint: monthToDateText(view.today),
          info: `Salary for the month, commission earned so far, and bonuses or deductions. Final once ${monthName} is closed.` },
        { label: "Salary", value: salary.value, hint: salary.hint, info: "From the pay plan. Daily and hourly rates aren’t added to month totals." },
        { label: "Commission", value: baht(month.commissionTotal), hint: `${monthOnlyLabel(shiftMonth(month.month, -1)).slice(0, 3)} at this point: ${baht(month.lastMonthSamePoint)}`,
          info: "Earned on paid lines, after discounts, excluding VAT. Refunds take it back in the month they happen." },
        { label: "Bonus", value: baht(bonus), hint: challenge ? challengeText(challenge) : "No challenge this month",
          info: `Challenge bonuses, and bonuses or deductions added on Pay › Month.${challenge ? ` ${monthName} challenge: ${challenge.title}, for a ${baht(challenge.amount)} bonus, added when ${monthName} is closed.` : ""}` },
      ]} />
      {view.partial ? <p className="text-xs text-muted-foreground">Some lines couldn’t be read, so these totals may be low.</p> : null}

      <MetricChart label="Commission" segments={SALE_TYPE_SEGMENTS} data={view.daily} periods={[7, 30]} defaultPeriod={30} />

      <section aria-labelledby="profile-commission" className="grid gap-2">
        <h3 id="profile-commission" className={H3}>Commission in {monthName}</h3>
        <ul className={LIST}>
          {SALE_TYPES.map((type) => (
            <Row
              key={type}
              leading={SALE_TYPE_ICON[type]}
              title={SALE_TYPE_META[type].label}
              subtitle={`${subtitles[type]} · ${rateText(rates.rates[type])}`}
              meta={<span className="text-sm font-semibold tabular-nums">{baht(month.commission[type])}</span>}
              open={open === type}
              onClick={() => setOpen((current) => (current === type ? null : type))}
              detail={open === type ? <BillLines staffId={staffId} month={month.month} saleType={type} /> : null}
            />
          ))}
        </ul>
      </section>

      {view.payLines.length ? (
        <section aria-labelledby="profile-pay-lines" className="grid gap-2">
          <h3 id="profile-pay-lines" className={H3}>Bonuses and deductions in {monthName}</h3>
          <ul className={LIST}>
            {view.payLines.map((line) => (
              <li key={line.id} className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-sm sm:px-4">
                <span className="grid min-w-0 gap-0.5">
                  <span className="[overflow-wrap:anywhere]">{line.label} <span className="text-xs text-muted-foreground">· {lineKind(line)}</span></span>
                  {line.reason ? <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{line.reason}</span> : null}
                </span>
                <span className="shrink-0 font-medium tabular-nums">{baht(line.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="profile-rates" className="grid gap-2">
        <h3 id="profile-rates" className={H3}>Rates</h3>
        <ul className={LIST}>
          <li className="grid gap-0.5 px-3 py-2.5 text-sm sm:px-4">
            <span className="font-medium">{rates.groupName}</span>
            <span className="text-xs text-muted-foreground">
              {SALE_TYPES.map((type) => `${SALE_TYPE_META[type].short} ${rateText(rates.rates[type])}`).join(" · ")}
            </span>
          </li>
          {overrides.map((override) => (
            <li key={`${override.saleType}:${override.label}`} className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-sm sm:px-4">
              <span className="min-w-0 [overflow-wrap:anywhere]">{override.label} <span className="text-xs text-muted-foreground">· {SALE_TYPE_META[override.saleType].short}</span></span>
              <span className="shrink-0 font-medium tabular-nums">{rateText(override.rate)}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Last month ({monthOnlyLabel(lastMonth.month)}): {baht(lastMonth.total)} · {lastMonth.status === "paid" ? "paid" : lastMonth.status === "closed" ? "owed" : "not closed yet"}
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
                <td className="py-1.5 pr-2 whitespace-nowrap">
                  {line.orderId ? (
                    <Link href={`/admin/receipt/${line.orderId}`} className="font-medium text-primary underline-offset-2 hover:underline">
                      {line.receiptNumber ? `#${line.receiptNumber}` : "Bill"}
                    </Link>
                  ) : <span className="font-medium">{line.confirmationCode ?? "Visit"}</span>}{" "}
                  <span className="text-muted-foreground">{formatDate(line.day, { style: "short" })}</span>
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
