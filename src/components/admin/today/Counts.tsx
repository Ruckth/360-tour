import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { balanceTotals, stayBalance } from "../admin-bookings-shared";
import type { todayGroups, TodayGroup } from "../TodayStrip";

type Groups = ReturnType<typeof todayGroups>;

/** Each currency apart, short enough for a quarter of a phone: "฿13K". */
function shortBalance(stays: Groups["balanceDue"]) {
  const totals = new Map<string, number>();
  for (const stay of stays) totals.set(stay.currency ?? "THB", (totals.get(stay.currency ?? "THB") ?? 0) + stayBalance(stay));
  return [...totals].map(([currency, total]) => formatMoney(total, currency, { decimals: "compact" })).join(" ");
}

/** The hotel's four numbers in one row, each opening Hotel with that list. A zero is quiet, not gone. */
export function Counts({ groups, complete, failed, retry }: { groups: Groups | null; complete: boolean; failed: boolean; retry: () => void }) {
  const counts: [TodayGroup, string][] = [["arriving", "Arriving"], ["leaving", "Leaving"], ["inHouse", "In house"], ["balanceDue", "Balance due"]];
  return (
    <section aria-label="Hotel" className="min-w-0">
      <div className="-mx-2 grid grid-cols-4">
        {counts.map(([group, label]) => {
          const stays = groups?.[group];
          const money = group === "balanceDue";
          return (
            <Link
              key={group}
              href={`/admin/hotel?today=${group}` as AppHref}
              aria-label={money && stays ? `Balance due: ${stays.length ? `${stays.length} ${stays.length === 1 ? "stay" : "stays"}, ${balanceTotals(stays).map(({ text }) => text).join(" and ")}` : "none"}` : undefined}
              className="grid min-h-11 min-w-0 content-center rounded-md px-2 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <span className="text-xs leading-4 text-muted-foreground">{label}</span>
              <span data-count="" className={cn("text-base leading-6 font-semibold wrap-anywhere tabular-nums", stays && !stays.length && "font-normal text-muted-foreground")}>
                {failed ? <span className="text-xs">Unavailable</span> : !stays ? <><span className="sr-only">Loading count</span><Skeleton className="h-5 w-8" /></>
                  : money ? stays.length ? shortBalance(stays) : "—" : `${stays.length}${complete ? "" : "+"}`}
              </span>
            </Link>
          );
        })}
      </div>
      {complete ? null : <p role="status" className="text-xs text-muted-foreground">Some of today’s stays could not be loaded.</p>}
      {failed ? <Button variant="ghost" className="min-h-11" aria-label="Try again: Hotel counts" onClick={retry}>Try again</Button> : null}
    </section>
  );
}
