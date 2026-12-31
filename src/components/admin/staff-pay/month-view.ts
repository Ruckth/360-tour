import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { monthWindow } from "convex/shared/staffPay/metrics";
import { firstNameOf } from "convex/shared/staffPay/rules";
import type { Tone } from "@/components/admin/status-tones";
import { formatDate, formatDateTime } from "@/shared/format/dates";
import { baht, monthOnlyLabel, monthYearLabel } from "./staff-pay-copy";

/** The Pay › Month report while staff pay is on (services.pay.months.report). */
export type MonthReport = Extract<FunctionReturnType<typeof api.services.pay.months.report>, { enabled: true }>;
export type MonthPerson = MonthReport["people"][number];
type MonthCounting = FunctionReturnType<typeof api.services.pay.months.counting>;
export type MonthAlerts = Extract<FunctionReturnType<typeof api.services.pay.commission.alerts>, { enabled: true }>;
export type MonthChallenge = Extract<FunctionReturnType<typeof api.services.pay.levels.challenges>, { enabled: true }>["challenges"][number];

/** "December" for a month of this year or last; "December 2025" further back, where the name alone is ambiguous. */
export function monthName(month: string, currentMonth: string): string {
  return month >= shiftMonth(currentMonth, -11) ? monthOnlyLabel(month) : monthYearLabel(month);
}

/** "Bee, Nok and Ploy"; first names, and "and N more" past three. */
export function firstNames(people: readonly string[]): string {
  const first = people.slice(0, 3).map(firstNameOf);
  if (people.length > 3) return `${first.join(", ")} and ${people.length - 3} more`;
  return first.length > 1 ? `${first.slice(0, -1).join(", ")} and ${first.at(-1)}` : first.join("");
}

/** The month's state beside the period choice: open so far, ready to close, closed or paid. */
export function monthBadge(report: Pick<MonthReport, "month" | "currentMonth" | "today" | "status">): { tone: Tone; label: string } {
  const { status } = report;
  if (status.state === "paid") {
    return { tone: "success", label: status.paidAt !== undefined ? `Paid · ${formatDate(status.paidAt, { style: "short" })}` : "Paid" };
  }
  if (status.state === "closed") {
    const when = status.closedAt !== undefined ? ` · ${formatDate(status.closedAt, { style: "short" })}` : "";
    return { tone: "success", label: `Closed${when}${status.closedBy ? ` by ${status.closedBy}` : ""}` };
  }
  if (report.month < report.currentMonth) return { tone: "warning", label: "Ready to close" };
  const day = Number(report.today.slice(8));
  const short = formatDate(`${report.month}-01`, { style: "short" }).split(" ")[1] ?? "";
  return { tone: "info", label: day > 1 ? `Open · 1–${day} ${short}` : `Open · 1 ${short}` };
}

/** How a person is paid, after their level and group: "salary ฿15,000", "minimum ฿12,000", "฿600/day". */
export function payTerms(person: Pick<MonthPerson, "salary" | "floor">): string {
  const { salary, floor } = person;
  const parts: string[] = [];
  if (salary.kind === "monthly") parts.push(`salary ${baht(salary.monthFigure ?? salary.amount)}`);
  else if (salary.kind === "daily") parts.push(`${baht(salary.amount)}/day`);
  else if (salary.kind === "hourly") parts.push(`${baht(salary.amount)}/hour`);
  if (floor !== null) parts.push(`minimum ${baht(floor)}`);
  return parts.join(" · ");
}

type PartKey = "salary" | "commission" | "bonus" | "topUp" | "deduction";
export type PayPart = { key: PartKey; label: string; amount: number; color: string; taken: boolean };
/** Each part's name and colour, in the order the bar draws them. Colours keep 3:1 against the card, light and dark. */
export const PAY_PARTS: readonly { key: PartKey; label: string; color: string }[] = [
  { key: "salary", label: "Salary", color: "var(--calendar-slate)" },
  { key: "commission", label: "Commission", color: "var(--gold-text)" },
  { key: "bonus", label: "Bonus", color: "var(--calendar-teal)" },
  { key: "topUp", label: "Top-up", color: "var(--calendar-violet)" },
  { key: "deduction", label: "Deduction", color: "var(--destructive)" },
];

/**
 * What a person's total is made of, without the empty parts; they add up to it to the satang. Day and hour pay the owner
 * confirmed counts as salary. Commission below zero (refunds of earlier bills) is money taken off, like a deduction.
 */
export function payParts(person: Pick<MonthPerson, "salary" | "commissionTotal" | "bonus" | "topUp" | "adjustments" | "lines">): PayPart[] {
  const byHand = person.lines.filter((line) => line.kind === "adjustment");
  const sum = (lines: typeof byHand) => lines.reduce((total, line) => total + line.amount, 0);
  const dayPay = sum(byHand.filter((line) => line.origin === "roster"));
  const added = sum(byHand.filter((line) => line.origin !== "roster" && line.amount > 0));
  const amounts: Record<PartKey, number> = {
    salary: (person.salary.monthFigure ?? 0) + dayPay, commission: person.commissionTotal, bonus: person.bonus + added, topUp: person.topUp,
    deduction: person.adjustments - dayPay - added,
  };
  return PAY_PARTS.map((part) => ({ ...part, amount: amounts[part.key], taken: amounts[part.key] < 0 })).filter((part) => part.amount !== 0);
}

/** "Salary ฿15,000, commission ฿1,250, deduction -฿500": the bar in words. */
export const partsText = (parts: readonly PayPart[]) =>
  parts.map((part, index) => `${index ? part.label.toLowerCase() : part.label} ${baht(part.amount)}`).join(", ");

/** "Includes -฿25 from December": what of the commission corrects bills of earlier months. */
export const earlierText = (earlier: MonthPerson["earlier"], currentMonth: string) =>
  earlier.length ? `Commission includes ${earlier.map((row) => `${baht(row.amount)} from ${monthName(row.month, currentMonth)}`).join(" and ")}.` : "";

/** Paid by the day or hour, with nothing added for it yet. */
export const dayPayMissing = (person: Pick<MonthPerson, "salary" | "lines">) =>
  person.salary.monthFigure === null && !person.lines.some((line) => line.origin === "roster");

const dayAndTime = (at: number) => formatDateTime(at, { year: false });
/** Since when a month's sales were counted, and how many that left out. For an open month: a bonus can still make up for them. */
export function countingText({ spans, missing, more }: NonNullable<MonthCounting>, month: string, currentMonth: string): string {
  const label = monthName(month, currentMonth), window = monthWindow(month);
  const [first] = spans;
  const since = spans.length === 1 && first && first.from === window.from && first.to < window.to;
  const when = since ? `Staff pay has counted since ${dayAndTime(first.to)}.`
    : `Staff pay wasn’t counting ${spans.map(({ from, to }) => from === window.from && to === window.to ? `in ${label}` : `from ${dayAndTime(from)} to ${dayAndTime(to)}`).join(" or ")}.`;
  if (!missing) return `${when} ${more ? "There are too many bills and visits from before to check them here." : `No paid bill or visit of ${label} is missing.`}`;
  return `${when} ${more ? "At least " : ""}${missing} ${missing === 1 ? "bill or visit" : "bills and visits"} paid ${since ? `earlier in ${label}` : "then"} ${missing === 1 ? "isn’t" : "aren’t"} in these figures, and nothing adds ${missing === 1 ? "it" : "them"} later. Add a bonus by hand if someone should be paid for ${missing === 1 ? "it" : "them"}.`;
}

/** A challenge with incomplete results: they never block closing, so the owner can add a bonus by hand. */
export const challengeWarningText = (warning: Pick<MonthReport["challengeWarnings"][number], "title">) =>
  `Some ${warning.title} results are incomplete; bonuses are awarded from the figures available. Add a bonus by hand if someone missed out.`;

/** The payroll CSV's file name. */
export const csvFileName = (month: string) => `staff-pay-${month}.csv`;
