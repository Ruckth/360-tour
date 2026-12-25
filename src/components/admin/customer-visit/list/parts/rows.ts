import type { api } from "convex/_generated/api";
import { parseVisitKey } from "convex/shared/visitKey";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import type { FunctionReturnType } from "convex/server";
import { customerVisitPath } from "../../page/visit-url";

export type Row = FunctionReturnType<typeof api.visits.day.list>["rows"][number];

const GROUPS = [
  { id: "inProgress", label: "In progress" }, { id: "here", label: "Here, waiting" }, { id: "coming", label: "Coming" }, { id: "finished", label: "Finished" },
] as const;

export type Filter = { text: string; mine: boolean; activity: string; unpaid: boolean; sort: "time" | "name" };
export const NO_FILTER: Filter = { text: "", mine: false, activity: "", unpaid: false, sort: "time" };

/** An unpaid online stay under a typed contact opens no customer for this person yet: its row opens the booking. */
export const rowHref = (row: Pick<Row, "customerId" | "visit" | "unconfirmed">) => {
  const stay = row.unconfirmed ? parseVisitKey(row.visit) : null;
  if (stay?.kind === "stay") return bookingPath(stay.bookingId);
  return row.customerId ? customerVisitPath(row.customerId, { visit: row.visit }) : `/admin/customers/visit/${row.visit}` as const;
};

const byTime = (a: Row, b: Row) => (a.start ?? Number.MAX_SAFE_INTEGER) - (b.start ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name);
const byName = (a: Row, b: Row) => a.name.localeCompare(b.name) || byTime(a, b);

/** The rows that pass the search and filters, in their groups; empty groups are left out. */
export function grouped(rows: readonly Row[], filter: Filter) {
  const words = filter.text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const passing = rows.filter((row) => {
    const searched = [row.name, row.what, row.withName, row.place].filter(Boolean).join(" ").toLocaleLowerCase();
    return words.every((word) => searched.includes(word)) && (!filter.mine || row.myTurn) && (!filter.activity || row.activityKey === filter.activity) && (!filter.unpaid || row.toPay === true);
  });
  return GROUPS.flatMap((group) => {
    const inGroup = passing.filter((row) => row.group === group.id).sort(filter.sort === "name" ? byName : byTime);
    return inGroup.length ? [{ ...group, rows: inGroup }] : [];
  });
}
