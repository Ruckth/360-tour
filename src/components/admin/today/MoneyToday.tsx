import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { receiptPath } from "@/components/checkout/checkout-source";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { addDaysIso } from "@/lib/booking/dates";
import { staffCalendarHref } from "@/lib/staff-links";
import { cn } from "@/lib/utils";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { resortTodayIso } from "convex/shared/time";
import { formatMoney } from "@/shared/format";
import { canOpenResortDesk } from "../admin-access";
import { useStaffAccess } from "../staff-access";
import { useRead } from "./use-read";
import { useRoom } from "./use-room";

type Day = NonNullable<FunctionReturnType<typeof api.marketing.report.dayMoney>>;
type Receipt = NonNullable<Day["receipts"]>[number];

const METHOD: Record<string, string> = { cash: "Cash", card: "Card", transfer: "Transfer", stripe: "Stripe", qr: "QR", promptpay: "Thai QR", order: "Through a bill", other: "Other" };
const methodName = (method: string) => METHOD[method] ?? method;

/**
 * The money of one resort day, for people who see the company's money: what came in, what went back, by how it was
 * paid, and on a tap the receipts that add up to it. The same rows as Finance, so the two agree.
 */
export function MoneyToday({ today }: { today: string }) {
  const [before, setBefore] = useState(false);
  const [open, setOpen] = useState(false);
  const day = before ? addDaysIso(today, -1) : today;
  const read = useRead(api.marketing.report.dayMoney, { day });
  const listed = useRead(api.marketing.report.dayMoney, open ? { day, receipts: true } : "skip");
  const money = (open && listed.data) || read.data;
  const { box, style } = useRoom("money", 68, { loading: money === undefined && !read.failed, rest: Boolean(money) && !open && !before });
  return (
    <section aria-label="Money taken" className="min-w-0">
      <div ref={box} style={style}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        {read.failed ? (
          <p className="flex flex-wrap items-center gap-x-2 text-sm"><span role="status">Could not read the money.</span><Button variant="ghost" className="min-h-11" aria-label="Try again: money" onClick={read.again}>Try again</Button></p>
        ) : money === null ? <p className="py-2 text-sm text-muted-foreground">The money is still being counted.</p> : money === undefined ? <Skeleton className="h-11 w-48"><span className="sr-only">Loading money</span></Skeleton> : (
          <button type="button" aria-expanded={open} onClick={() => setOpen((current) => !current)} className="min-h-11 text-start text-base font-semibold tabular-nums underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            In {before ? "yesterday" : "today"} {formatMoney(money.in)}{money.out ? ` · refunds ${formatMoney(money.out)}` : ""}
          </button>
        )}
        <div role="group" aria-label="Day" className="-mx-4 flex">
          {[false, true].map((past) => (
            <Button key={String(past)} variant="ghost" className={cn("min-h-11", before === past ? "font-semibold underline underline-offset-4" : "text-muted-foreground")} aria-pressed={before === past} onClick={() => setBefore(past)}>
              {past ? "Yesterday" : "Today"}
            </Button>
          ))}
        </div>
      </div>
      {money?.methods.length ? (
        <p className="flex flex-wrap gap-x-4 text-sm text-muted-foreground tabular-nums">
          {money.methods.map((row) => <span key={row.method}>{methodName(row.method)} {formatMoney(row.in)}{row.out ? ` (−${formatMoney(row.out)})` : ""}</span>)}
        </p>
      ) : null}
      {money && (money.notCounted || money.partial || money.otherCurrency) ? (
        <p className="text-xs text-muted-foreground">
          {[money.notCounted ? "Some sales are still being counted." : "", money.partial ? "Too many sales to add them all here: see Finance." : "", money.otherCurrency ? "Some sales in another currency are left out." : ""].filter(Boolean).join(" ")}
        </p>
      ) : null}
      </div>
      {open && money ? <Receipts listed={listed.data?.receipts} failed={listed.failed} again={listed.again} /> : null}
    </section>
  );
}

function Receipts({ listed, failed, again }: { listed: Receipt[] | undefined; failed: boolean; again: () => void }) {
  const access = useStaffAccess();
  const hrefOf = (row: Receipt): AppHref | null => {
    if (row.kind === "order") return access.capabilities.checkout ? receiptPath(row.id) as AppHref : null;
    if (row.kind === "stay") return canOpenResortDesk(access, "bookings") ? `/admin/hotel?booking=${encodeURIComponent(row.id)}` as AppHref : null;
    return access.capabilities.services && row.start !== undefined ? staffCalendarHref({ date: resortTodayIso(row.start), appointmentId: row.id }) : null;
  };
  return (
    <div className="mt-1 grid gap-1">
      {failed ? <p className="flex flex-wrap items-center gap-x-2 text-sm"><span role="alert">Could not list the receipts.</span><Button variant="ghost" className="min-h-11" onClick={again}>Try again</Button></p>
        : !listed ? <Skeleton className="h-11 w-full" /> : (
          <ul aria-label="Receipts" className="-mx-3 divide-y divide-border border-y border-border sm:-mx-4">
            {listed.map((row) => {
              const href = hrefOf(row);
              const words = (
                <>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.label}{row.ref ? <span className="text-muted-foreground"> · {row.ref}</span> : null}<span className="block text-xs text-muted-foreground">{row.methods.map(methodName).join(", ")}</span></span>
                  <span className="shrink-0 text-end tabular-nums">{row.in ? formatMoney(row.in) : ""}{row.out ? <span className="block text-destructive">−{formatMoney(row.out)}</span> : null}</span>
                </>
              );
              const line = "flex min-h-11 items-center gap-3 px-3 py-1 text-sm sm:px-4";
              return <li key={`${row.kind}-${row.id}`}>{href ? <Link href={href} className={cn(line, "hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>{words}</Link> : <div className={line}>{words}</div>}</li>;
            })}
            {!listed.length ? <li className="px-3 py-2 text-sm text-muted-foreground sm:px-4">No money moved.</li> : null}
          </ul>
        )}
      <p className="text-xs text-muted-foreground">
        Money is counted the day it was paid. Not in it: online and bank payments not confirmed yet, packages and credit used (counted when bought), other currencies, expenses and payouts.
      </p>
    </div>
  );
}
