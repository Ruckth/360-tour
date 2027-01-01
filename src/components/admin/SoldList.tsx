import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { lazy, Suspense, useDeferredValue, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { staffDate, useResortBusinessDate } from "@/shared/format/dates";
import { soldSearch } from "./sold-search";

const EditHistory = lazy(() => import("@/components/checkout/EditHistory"));

type Row = FunctionReturnType<typeof api.pos.vouchers.sold>["page"][number];
const STATE = { active: "", used: "Used up", ended: "Ended", stopped: "Cancelled", paused: "Paused" } as const;

/** What a row has left: money on a voucher, sessions on a package. */
const leftWords = (row: Row) => row.state !== "active" ? STATE[row.state]
  : row.kind === "voucher" ? `${formatMoney(row.left)} left` : `${row.left} ${row.left === 1 ? "session" : "sessions"} left`;

/** Every gift voucher and package sold, newest first, with one box to find one by name, price or day. A row opens it. */
export default function SoldList() {
  const id = useId();
  const [text, setText] = useState("");
  const today = useResortBusinessDate();
  const search = soldSearch(useDeferredValue(text), today);
  const searching = Object.keys(search).length > 0;
  const { results, status, loadMore } = usePaginatedQuery(api.pos.vouchers.sold, search, { initialNumItems: 8 });
  const [open, setOpen] = useState<Row | null>(null);
  return (
    <section aria-labelledby={id} className="grid gap-2" data-testid="sold-list">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id={id} className="font-semibold">Sold</h2>
        <Input value={text} onChange={(event) => setText(event.target.value)} aria-label="Find a sold voucher or package by name, amount or day" placeholder="Name, amount or day" autoComplete="off" className="h-11 min-w-0 flex-1 basis-48 sm:max-w-sm" />
      </div>
      {status === "LoadingFirstPage" ? <Spinner label="Loading what was sold" /> : results.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {results.map((row) => (
            <li key={row.kind === "voucher" ? row.voucherId : row.grantId}>
              <button type="button" onClick={() => setOpen(row)} className="flex min-h-14 w-full items-center gap-4 py-2 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium [overflow-wrap:anywhere]">{row.who ?? "No name"}</span>
                  <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">{row.kind === "voucher" ? "Gift voucher" : row.name} · sold {staffDate(row.soldAt)}</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-semibold tabular-nums">{formatMoney(row.amount)}</span>
                  <span className="block text-sm text-muted-foreground tabular-nums">{leftWords(row)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">{!searching ? "Nothing sold yet." : status === "Exhausted" ? "Nothing sold matches." : "Nothing among the latest sales."}</p>}
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button type="button" variant="ghost" className="h-11 justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(20)}>{searching ? "Look further back" : "Show older"}</Button>
      ) : null}
      {open ? (
        <Suspense fallback={null}>
          <EditHistory target={open.kind === "voucher" ? { targetType: "voucher", targetId: open.voucherId } : { targetType: "grant", targetId: open.grantId }} title={open.kind === "voucher" ? "Gift voucher" : open.name} onClose={() => setOpen(null)} />
        </Suspense>
      ) : null}
    </section>
  );
}
