import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { shiftMonth } from "convex/shared/calendar";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { adminPayMonthPath } from "@/components/admin/admin-routes";
import { whenIdle } from "@/components/admin/customer-visit/load/when-idle";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { staffCalendarHref } from "@/lib/staff-links";
import { useStoredState } from "@/lib/use-stored-state";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { monthNameLong } from "@/shared/format/dates";
import { useRead } from "./use-read";

type Row = FunctionReturnType<typeof api.marketing.monthEnd.left>[number];
/** The last day of the next month the list still stands on Today. */
export const LAST_DAY = 20;

const several = (count: number, more: boolean, one: string, many: string) => `${count}${more ? "+" : ""} ${count === 1 && !more ? one : many}`;

/** What is left, what it says once done, and the page it is done on. */
const ROWS: Record<Row["key"], { left: (row: Row) => string; done: string; href: (row: Row, month: string) => AppHref }> = {
  visits: { left: ({ left, more }) => several(left, more, "visit still open", "visits still open"), done: "Every visit closed", href: ({ at }) => staffCalendarHref({ date: at, openOnly: true }) },
  bills: { left: ({ left, more }) => several(left, more, "bill not paid", "bills not paid"), done: "Every bill paid", href: ({ at }) => (at ? `/admin/checkout?order=${at}` : "/admin/checkout") as AppHref },
  sellers: { left: ({ left, more }) => several(left, more, "sold line without a seller", "sold lines without a seller"), done: "Every sold line has a seller", href: (_, month) => adminPayMonthPath(month) },
  payClosed: { left: () => "Staff pay not closed", done: "Staff pay closed", href: (_, month) => adminPayMonthPath(month) },
  payPaid: { left: () => "Staff pay not marked as paid", done: "Staff pay paid", href: (_, month) => adminPayMonthPath(month) },
  partners: { left: ({ left, more }) => several(left, more, "partner to pay", "partners to pay"), done: "Partners paid", href: () => "/admin/marketing/affiliates?tab=payouts" },
  stock: { left: ({ branches }) => `Stock not counted${branches ? `: ${branches.join(", ")}` : ""}`, done: "Stock counted", href: () => "/admin/stock/counts" },
  costs: { left: ({ left, more }) => several(left, more, "item without a cost", "items without a cost"), done: "Every item has a cost", href: () => "/admin/stock/valuation?view=needs-cost&scope=all" as AppHref },
  papers: { left: ({ left, more }) => several(left, more, "paper missing", "papers missing"), done: "No papers missing", href: () => "/admin/customers/settings?tab=receipts" as AppHref },
  counts: { left: ({ left, more }) => several(left, more, "day the drawer wasn't counted", "days the drawer wasn't counted"), done: "Drawer counted every day", href: ({ at }) => (at ? `/admin/cash-count?day=${at}` : "/admin/cash-count") as AppHref },
};
const LINE = "flex min-h-11 w-full items-center gap-3 px-3 py-2 text-start text-sm sm:px-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring hover:bg-muted/60";

/**
 * What is left of the month before, for the owner, from the 1st to the 20th: one line that opens the rows. It is asked only
 * once the rest of Today is there (`ready`), and is gone when everything is done.
 */
export function MonthEnd({ today, ready }: { today: string; ready: boolean }) {
  const month = shiftMonth(today.slice(0, 7), -1), name = monthNameLong(Number(month.slice(5)), "en");
  const [asked, setAsked] = useState(false);
  useEffect(() => (ready && !asked ? whenIdle(() => setAsked(true)) : undefined), [ready, asked]);
  const read = useRead(api.marketing.monthEnd.left, asked ? { month } : "skip");
  const [open, setOpen] = useState(false);
  const [showDone, setShowDone] = useState(false);
  // Known done on this device: no room is kept for the line while it is asked, so nothing moves when it stays away.
  const [doneMonth, setDoneMonth] = useStoredState("today-month-done", "");
  const left = read.data?.filter((row) => row.left > 0), done = read.data?.filter((row) => row.left === 0) ?? [];
  const over = left ? left.length === 0 : null;
  useEffect(() => {
    if (over !== null && over !== (doneMonth === month)) setDoneMonth(over ? month : "");
  }, [over, doneMonth, month, setDoneMonth]);

  if (read.failed) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-sm">
        <span role="status">Could not check what is left of {name}.</span>
        <Button variant="ghost" className="min-h-11" aria-label={`Try again: ${name}`} onClick={read.again}>Try again</Button>
      </p>
    );
  }
  if (!left) return doneMonth === month ? null : <div className="flex h-11 items-center"><Skeleton className="h-5 w-48" /></div>;
  if (!left.length) return null;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <section aria-label={`Left of ${name}`} className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((now) => !now)}
        className="flex min-h-11 items-center gap-2 text-start text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {name}: {left.length} {left.length === 1 ? "thing" : "things"} left<Icon aria-hidden className="size-4 text-muted-foreground" />
      </button>
      {open ? (
        <>
          <ul className="-mx-3 sm:-mx-4">
            {left.map((row) => (
              <li key={row.key} className="border-b border-border">
                <Link href={ROWS[row.key].href(row, month)} className={LINE}>
                  <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{ROWS[row.key].left(row)}</span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
          {done.length ? <Button variant="ghost" className="-ms-4 min-h-11" aria-expanded={showDone} onClick={() => setShowDone((now) => !now)}>{done.length} done</Button> : null}
          {showDone && done.length ? (
            <ul className="grid gap-1 pb-2 text-sm text-muted-foreground">
              {done.map((row) => <li key={row.key} className="flex items-center gap-2"><Check aria-hidden className="size-4 shrink-0" />{ROWS[row.key].done}</li>)}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
