import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { firstNameOf } from "convex/shared/staffPay/rules";
import type { Tone } from "@/components/admin/status-tones";
import { formatDate } from "@/shared/format/dates";
import { baht, monthOnlyLabel, monthYearLabel } from "./staff-pay-copy";

/** The Pay › Month report while staff pay is on (services.pay.months.report). */
export type MonthReport = Extract<FunctionReturnType<typeof api.services.pay.months.report>, { enabled: true }>;
export type MonthPerson = MonthReport["people"][number];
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

/** A challenge with incomplete results: they never block closing, so the owner can add a bonus by hand. */
export const challengeWarningText = (warning: Pick<MonthReport["challengeWarnings"][number], "title">) =>
  `Some ${warning.title} results are incomplete; bonuses are awarded from the figures available. Add a bonus by hand if someone missed out.`;

/** The payroll CSV's file name. */
export const csvFileName = (month: string) => `staff-pay-${month}.csv`;
