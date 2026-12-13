import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { checkoutErrorText } from "@/shared/format/errors";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { payCopy } from "./pay-desk-copy";
import { withSwapOwner } from "./pay-desk-backend";
import type { InHandConfirmation, OrderId, OrderView } from "./types";

/*
 * The pay panel's Products box: before any method, each product's demand, what the branch can sell
 * and the lot payment takes (pos.payDesk.stockLines). The branch's stock mode decides what a short
 * line needs: nothing in Off, the cashier's tick in Warn, Reduce or Remove in Block. Protected stock
 * (lots, holds, bins) needs Reduce or Remove in every mode. Stock that can't be read keeps the
 * methods off. The server re-checks all of it when a part is armed.
 */

export type StockLines = NonNullable<FunctionReturnType<typeof api.pos.payDesk.stockLines>>;
export type StockRow = StockLines["rows"][number];
type SellMode = StockLines["sellMode"];
/** What a line needs before payment: nothing, the Warn tick, or Reduce / Remove. */
export type StockNeed = "ok" | "tick" | "fix";

/** Rows payment counts stock for: products and packages (which may hold products). */
export const hasGoods = (view: OrderView) => view.lines.some((line) => line.kind === "product" || line.kind === "package");

export function stockNeed(mode: SellMode, row: StockRow): StockNeed {
  if (row.protectReason) return "fix";
  if (row.quantity <= row.limit) return "ok";
  if (mode === "block") return "fix";
  return mode === "warn" && row.confirm ? "tick" : "ok";
}

/** A tick holds for the numbers it was given on; any change clears it. */
const tickKey = (row: StockRow) => `${row.quantity}:${row.onHand}`;

export type PayStock = ReturnType<typeof usePayStock>;

/** The stock check for one order: its live rows, the cashier's ticks, and whether payment may start. */
export function usePayStock(view: OrderView) {
  const goods = hasGoods(view);
  const read = useQueryStatus(api.pos.payDesk.stockLines, goods ? { orderId: view.order._id } : "skip");
  const [ticks, setTicks] = useState<ReadonlyMap<string, string>>(() => new Map());
  const lines = read.status === "success" ? read.data : undefined;
  const state: "none" | "loading" | "unknown" | "ready" = !goods ? "none" : read.status === "pending" ? "loading" : read.status === "error" || !lines ? "unknown" : "ready";
  const rows = state === "ready" && lines ? lines.rows : [];
  const mode: SellMode = lines?.sellMode ?? "warn";
  const needs = new Map(rows.map((row) => [row.variantId, stockNeed(mode, row)]));
  const ticked = (row: StockRow) => ticks.get(row.variantId) === tickKey(row);
  const changed = (row: StockRow) => needs.get(row.variantId) === "tick" && ticks.has(row.variantId) && !ticked(row);
  const toTick = rows.filter((row) => needs.get(row.variantId) === "tick");
  const ready = state === "none" || (state === "ready" && rows.every((row) => needs.get(row.variantId) !== "fix") && toTick.every(ticked));
  // The numbers the cashier ticked on, sent with the first armed part so the server never asks again.
  const review: InHandConfirmation[] | undefined = ready && toTick.length
    ? toTick.map(({ variantId, quantity, onHand }) => ({ variantId, quantity, onHandSeen: onHand }))
    : undefined;
  function toggle(row: StockRow, on: boolean) {
    setTicks((current) => {
      const next = new Map(current);
      if (on) next.set(row.variantId, tickKey(row));
      else next.delete(row.variantId);
      return next;
    });
  }
  return { goods, state, lines: state === "ready" ? lines : undefined, needs, ticked, changed, toggle, ready, review };
}

/** The pay desk's words (messages/commerce), as the rest of the pay panel reads them. */
const s = payCopy.t;

const MODE_TONE: Record<SellMode, string> = {
  off: "bg-muted text-muted-foreground",
  warn: "bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300",
  block: "bg-red-50 text-red-800 dark:bg-red-400/10 dark:text-red-300",
};
const MODE_KEY: Record<SellMode, string> = { off: "pay.stock.modeOff", warn: "pay.stock.modeWarn", block: "pay.stock.modeBlock" };
const REASON_KEY = {
  lots: "pay.stock.lots", held: "pay.stock.held", till: "pay.stock.till", reserved: "pay.stock.reserved", bins: "pay.stock.bins", expiring: "pay.stock.expiring",
} as const;
const COLLAPSE_AT = 4;

export function PayStockBox({ stock, disabled }: { stock: PayStock; disabled: boolean }) {
  if (stock.state === "none") return null;
  if (stock.state !== "ready" || !stock.lines) {
    return (
      <section data-testid="pay-stock" data-state={stock.state} aria-label={s("pay.stock.title")} className="grid gap-1 rounded-xl border border-border/70 p-3 text-sm">
        <h3 className="font-medium">{s(stock.state === "loading" ? "pay.stock.checking" : "pay.stock.unknown")}</h3>
        {stock.state === "unknown" ? <p className="text-muted-foreground">{s("pay.stock.unknownHint")}</p> : null}
      </section>
    );
  }
  const { rows, sellMode, branchName } = stock.lines;
  if (!rows.length) return null;
  const needing = rows.filter((row) => stock.needs.get(row.variantId) !== "ok");
  const short = rows.filter((row) => row.quantity > row.limit);
  const title = short.length ? s("pay.stock.titleShort", { count: short.length }) : sellMode === "off" ? s("pay.stock.title") : s("pay.stock.titleAllInStock");
  const collapsed = rows.length >= COLLAPSE_AT && !needing.length && !short.length;
  const waitingTick = rows.some((row) => stock.needs.get(row.variantId) === "tick" && !stock.ticked(row));
  return (
    <section data-testid="pay-stock" data-state="ready" data-mode={sellMode} aria-label={s("pay.stock.title")} className="grid gap-2 rounded-xl border border-border/70 p-3 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{collapsed ? s("pay.stock.collapsed", { count: rows.length }) : title}</h3>
        <span data-testid="pay-stock-mode" className={cn("rounded-full px-2 py-0.5 text-xs font-medium", MODE_TONE[sellMode])}>{s(MODE_KEY[sellMode])}</span>
      </header>
      {collapsed ? null : (
        <ul className="grid gap-2">
          {rows.map((row) => <StockLine key={row.variantId} row={row} mode={sellMode} branch={branchName} stock={stock} disabled={disabled} />)}
        </ul>
      )}
      {sellMode === "off" ? <p data-testid="pay-stock-off" className="text-muted-foreground">{s("pay.stock.off", { branch: branchName })}</p> : null}
      {needing.length ? (
        <p role="status" className="text-xs text-amber-800 dark:text-amber-300">{s(waitingTick && needing.every((row) => stock.needs.get(row.variantId) === "tick") ? "pay.stock.tickFirst" : "pay.stock.fixFirst")}</p>
      ) : null}
    </section>
  );
}

function StockLine({ row, mode, branch, stock, disabled }: { row: StockRow; mode: SellMode; branch: string; stock: PayStock; disabled: boolean }) {
  const need = stock.needs.get(row.variantId) ?? "ok";
  const missing = Math.max(0, row.quantity - row.limit);
  const tone = mode === "off" && !row.protectReason ? "text-muted-foreground" : missing ? "text-destructive" : "text-emerald-700 dark:text-emerald-400";
  const lot = row.nextLot ? s("pay.stock.lot", { code: row.nextLot.code, date: payCopy.date(row.nextLot.expiresAt) }) : s("pay.stock.noLots");
  return (
    <li data-testid="pay-stock-line" data-variant={row.variantId} data-need={need} className="grid gap-2">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3">
        <p className="min-w-0 break-words font-medium">{row.label}<span className="block text-xs font-normal text-muted-foreground">{lot}</span></p>
        <p className="text-right tabular-nums">
          <span className="block">× {row.quantity}</span>
          <span data-testid="pay-stock-count" className={cn("block text-xs", tone)}>
            {missing ? s("pay.stock.sellableShort", { count: row.limit, n: missing }) : s("pay.stock.sellable", { count: row.sellable })}
          </span>
        </p>
      </div>
      {need === "tick" ? <StockTick row={row} stock={stock} disabled={disabled} /> : null}
      {need === "fix" ? <StockFix row={row} branch={branch} disabled={disabled} /> : null}
    </li>
  );
}

function StockTick({ row, stock, disabled }: { row: StockRow; stock: PayStock; disabled: boolean }) {
  return (
    <div className="grid gap-1 rounded-lg bg-amber-50/60 p-2 dark:bg-amber-400/5">
      {stock.changed(row) ? <p role="alert" className="text-xs font-medium text-destructive">{s("pay.stock.changed")}</p> : null}
      <label className="flex min-h-11 items-start gap-2">
        <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={stock.ticked(row)} disabled={disabled} onChange={(e) => stock.toggle(row, e.target.checked)} />
        <span className="min-w-0">
          <span className="block font-medium">{s("pay.stock.tick", { quantity: row.quantity, label: row.label })}</span>
          <span className="block text-xs text-muted-foreground">{s("pay.stock.tickHint")}</span>
        </span>
      </label>
    </div>
  );
}

/** Block's or protected stock's way out: Reduce to what can be sold (whole units) or Remove, as a normal order edit. */
function StockFix({ row, branch, disabled }: { row: StockRow; branch: string; disabled: boolean }) {
  const updateLine = withSwapOwner(useMutation(api.pos.commands.updateLine.updateLine));
  const removeLine = withSwapOwner(useMutation(api.pos.commands.removeLine.removeLine));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [line] = row.lines.length === 1 ? row.lines : [];
  // One row: the rest of the item's demand is that row's; reduce never goes below one (zero is Remove).
  const reduceTo = line && !line.package ? Math.max(0, Math.floor(row.limit - (row.quantity - line.units))) : 0;
  async function edit(write: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await write(); } catch (err) { setError(checkoutErrorText(err, s("pay.stock.unknownHint"))); } finally { setBusy(false); }
  }
  const reason = row.protectReason
    ? s(REASON_KEY[row.protectReason], { count: row.held, time: row.heldUntil ? payCopy.time(row.heldUntil) : "", label: row.label })
    : s("pay.stock.notEnough", { branch });
  return (
    <div className="grid gap-2 rounded-lg bg-destructive/5 p-2">
      <p className="text-xs">{reason}</p>
      {line ? (
        <div className="flex flex-wrap gap-2">
          {reduceTo > 0 && reduceTo < line.units ? (
            <Button type="button" variant="outline" className="h-11 bg-transparent" disabled={disabled || busy}
              onClick={() => void edit(() => updateLine({ lineId: line.lineId, qtyChange: reduceTo - line.units }))}>{s("pay.stock.reduceTo", { count: reduceTo })}</Button>
          ) : null}
          <Button type="button" variant="outline" className="h-11 bg-transparent" disabled={disabled || busy}
            onClick={() => void edit(() => removeLine({ lineId: line.lineId }))}>{s("pay.stock.removeLine")}</Button>
        </div>
      ) : <p className="text-xs text-muted-foreground">{s("pay.stock.fixInOrder")}</p>}
      {row.otherBranches.length ? (
        <ul className="grid gap-0.5 text-xs text-muted-foreground">
          {row.otherBranches.map((other) => <li key={other.branchId}>{s("pay.stock.otherBranch", { branch: other.name, count: other.sellable })}</li>)}
        </ul>
      ) : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/** After payment, on screen only: the items sold past sellable stock on this order (Warn or Off). */
export function StockCheckNotice({ orderId }: { orderId: OrderId }) {
  const flags = useQuery(api.pos.payDesk.stockFlags, { orderId });
  if (!flags?.length) return null;
  return (
    <section data-testid="receipt-stock-check" role="status" className="grid gap-1 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-400/10 dark:text-amber-200 print:hidden">
      <h3 className="font-medium">{s("pay.stock.paidTitle")}</h3>
      <ul className="grid gap-0.5">
        {flags.map((flag) => <li key={flag.variantId}>{s("pay.stock.paidRow", { label: flag.label, quantity: flag.quantity, count: flag.sellableSeen })}</li>)}
      </ul>
      <p className="text-xs">{s("pay.stock.paidHint")}</p>
    </section>
  );
}
