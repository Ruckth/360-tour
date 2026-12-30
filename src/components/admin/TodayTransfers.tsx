import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";
import { useNow } from "@/lib/staff-bookings";
import { useStaffAccess } from "./staff-access";
import { useWaitingTransfers, waitedWords, waitsLong } from "./waiting-transfers";

/** Today's rows for guests who say their bank transfer is sent, the longest wait first: their nights stay closed until someone answers. */
export function TodayTransfers() {
  const waiting = useWaitingTransfers(useStaffAccess().capabilities.checkout);
  const now = useNow();
  if (!waiting?.count) return null;
  const others = waiting.count - waiting.rows.length;
  return (
    <section aria-label="Guest transfers to check">
      <ul className="grid gap-3">
        {waiting.rows.map((row) => {
          const long = waitsLong(row.submittedAt, now);
          return (
            <li key={row.checkId}>
              <Link
                href={`/admin/transfers?check=${encodeURIComponent(row.checkId)}` as AppHref}
                className={cn(
                  "flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-4",
                  long ? "border-destructive/50 bg-destructive/5" : "border-amber-500/50 bg-amber-50/70 dark:bg-amber-400/5",
                )}
              >
                <span className="min-w-40 flex-1 wrap-anywhere">
                  <span className="font-semibold">Check the bank: {formatMoney(row.amountMinor)} from {row.guestName}</span>
                  {row.villa ? `, ${row.villa}` : ""}
                </span>
                <span className={cn("font-medium", long ? "text-destructive" : "text-muted-foreground")}>{waitedWords(row.submittedAt, now)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {others > 0 ? <Link href="/admin/transfers" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">{others}{waiting.more ? "+" : ""} more to check</Link> : null}
    </section>
  );
}
