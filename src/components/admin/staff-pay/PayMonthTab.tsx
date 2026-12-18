import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { monthOf, shiftMonth } from "convex/shared/calendar";
import { METRIC_META } from "convex/shared/staffPay/programme";
import { firstNameOf } from "convex/shared/staffPay/rules";
import { resortTodayIso } from "convex/shared/time";
import { useState } from "react";
import { adminStaffPayPath } from "@/components/admin/admin-routes";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { StatStrip, type StatStripItem } from "@/components/ui/stat";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { metricText } from "@/lib/staff-pay/format";
import Link from "@/platform/link";
import { MonthCloseBar } from "./MonthCloseBar";
import { MonthNeedsYou } from "./MonthNeedsYou";
import { MonthPeople } from "./MonthPeople";
import { monthBadge, monthName, type MonthChallenge, type MonthReport } from "./month-view";
import { LIST, baht, monthYearLabel, peopleCount } from "./staff-pay-copy";

/** Months before last month offered under “Earlier…”. */
const EARLIER_MONTHS = 12;

type Period = "current" | "last" | "";

/**
 * Pay › Month: what the month costs in staff pay, what needs the owner, this month's challenges, each person's pay,
 * and closing the month for payroll. Owner only (StaffPayGate); the server checks again.
 */
export function PayMonthTab() {
  const current = monthOf(resortTodayIso());
  const last = shiftMonth(current, -1);
  const [month, setMonth] = useState(current);
  const result = useQuery(api.services.pay.months.report, { month });
  const report = result?.enabled ? result : null;
  const needsYou = report?.status.state === "open";
  const alerts = useQuery(api.services.pay.commission.alerts, needsYou ? { month } : "skip");
  const challenges = useQuery(api.services.pay.levels.challenges, { month });
  const toast = useToast();
  const period: Period = month === current ? "current" : month === last ? "last" : "";
  const earlier = Array.from({ length: EARLIER_MONTHS }, (_, i) => shiftMonth(current, -2 - i));

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup<Period>
            variant="segmented"
            tone="subtle"
            sizing="fit"
            aria-label="Month"
            value={period}
            onValueChange={(next) => setMonth(next === "last" ? last : current)}
          >
            <ToggleGroupItem value="current">{monthName(current, current)} so far</ToggleGroupItem>
            <ToggleGroupItem value="last">{monthName(last, current)}</ToggleGroupItem>
          </ToggleGroup>
          <div className="w-44">
            <SelectField
              aria-label="Earlier month"
              value={period ? "" : month}
              onValueChange={(next) => { if (next) setMonth(next); }}
              options={[{ value: "", label: "Earlier…", disabled: true }, ...earlier.map((m) => ({ value: m, label: monthYearLabel(m) }))]}
            />
          </div>
        </div>
        {report ? <StatusBadge {...monthBadge(report)} /> : null}
      </div>

      {result === undefined ? (
        <Spinner label="Loading the month" />
      ) : !report ? (
        <p className="text-sm text-muted-foreground">Staff pay is switched off.</p>
      ) : (
        <>
          <StatStrip items={statItems(report)} />
          {report.partial ? (
            <p className="text-xs text-amber-800 dark:text-amber-300">Some records weren’t counted, so these totals may be low.</p>
          ) : null}
          {needsYou ? <MonthNeedsYou report={report} alerts={alerts?.enabled ? alerts : undefined} notify={toast.show} /> : null}
          <MonthChallenges report={report} items={challenges?.enabled ? challenges.challenges : []} />
          <MonthPeople key={`people-${report.month}`} report={report} notify={toast.show} />
          <MonthCloseBar key={`close-${report.month}`} report={report} notify={toast.show} />
        </>
      )}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}

function statItems(report: MonthReport): StatStripItem[] {
  const { totals, status, month, currentMonth } = report;
  const isCurrent = month === currentMonth;
  const label = monthName(month, currentMonth);
  const earners = report.people.filter((person) => person.commissionTotal !== 0).length;
  const salaryHint = [`${totals.onSalary} on salary`, totals.rated ? `${totals.rated} on a day or hour rate` : ""].filter(Boolean).join(" · ");
  return [
    {
      label: "Commission", value: baht(totals.commission), hint: status.state === "open" ? peopleCount(earners) : "Final",
      info: "On paid lines, after discounts, excluding VAT. Refunds take it back in the month they happen.",
    },
    {
      label: "Salaries", value: baht(totals.salaries), hint: salaryHint,
      info: "Monthly pay plans, by calendar day when a plan starts mid-month. Daily and hourly rates aren’t totalled.",
    },
    {
      label: "Bonus & top-ups", value: baht(totals.bonusesTopUps),
      hint: isCurrent ? "Settled at month end" : status.state === "open" ? `When ${label} closes` : "Challenges and top-ups",
      info: "Challenge bonuses, and top-ups to a guaranteed minimum.",
    },
    {
      label: "Total pay", value: baht(totals.total),
      hint: isCurrent ? "So far" : status.state === "paid" ? "Paid" : status.state === "closed" ? "To pay" : "If closed now",
      info: totals.adjustments
        ? `What the month costs in staff pay, including ${baht(totals.adjustments)} of bonuses and deductions added by hand.`
        : "What the month costs in staff pay: salaries, commission, bonuses and top-ups.",
    },
  ];
}

function names(people: readonly { name: string }[]): string {
  const first = people.slice(0, 3).map((person) => firstNameOf(person.name));
  return people.length > 3 ? `${first.join(", ")} and ${people.length - 3} more` : first.join(", ");
}

function challengeProgress(item: MonthChallenge): string {
  const unit = METRIC_META[item.challenge.metric].unit;
  const text = (value: number) => metricText(unit, value, "down");
  if (item.mode === "team") return `Team ${text(item.total)} of ${text(item.target)}${item.met ? " · reached" : ""}`;
  if (!item.people.length) return "No one is taking part";
  const met = item.people.filter((person) => person.met);
  if (met.length) return `${met.length} of ${item.people.length} reached it · ${names(met)}`;
  return `No one yet · best ${text(Math.max(...item.people.map((person) => person.value)))} of ${text(item.target)}`;
}

function MonthChallenges({ report, items }: { report: MonthReport; items: MonthChallenge[] }) {
  if (!items.length) return null;
  return (
    <section aria-labelledby="pay-challenges" className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="pay-challenges" className="text-sm font-semibold">Challenges · {monthName(report.month, report.currentMonth)}</h3>
        <Link href={adminStaffPayPath("rules")} className="text-xs font-medium text-primary underline-offset-2 hover:underline">Edit in Level-up rules</Link>
      </div>
      <ul aria-label="Challenges" className={LIST}>
        {items.map((item) => (
          <li key={item.challenge.id} className="grid gap-0.5 px-3 py-2.5 text-sm sm:px-4">
            <span className="font-medium">{item.challenge.title} · {baht(item.amount)} bonus</span>
            <span className="text-xs text-muted-foreground">{challengeProgress(item)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
