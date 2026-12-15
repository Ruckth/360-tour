import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { checkoutErrorText } from "@/shared/format/errors";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { countingValues } from "./commerce-refusals";
import { payCopy } from "./pay-desk-copy";
import { withSwapOwner } from "./pay-desk-backend";
import { hasGoods } from "./pay-desk-rules";
import type { InHandConfirmation, OrderId, OrderView } from "./types";

/*
 * The pay panel's Products box: before any method, each product's demand, what the branch can sell
 * and the lot payment takes (pos.payDesk.stockLines, decided by payment's own check). The branch's
 * stock mode decides what a short line needs: nothing in Off, the cashier's tick in Warn, Reduce or
 * Remove in Block. Protected stock (lots, holds, bins, packed lots) and an item a count pauses need a
 * fix in every mode. Stock that can't be read keeps the methods off. The server re-checks all of it
 * when a part is armed.
 */

type StockLines = NonNullable<FunctionReturnType<typeof api.pos.payDesk.stockLines>>;
export type StockRow = StockLines["rows"][number];
type SellMode = StockLines["sellMode"];
/** What a line needs before payment: nothing, the Warn tick, or Reduce / Remove. */
export type StockNeed = "ok" | "tick" | "fix";

function stockNeed(mode: SellMode, row: StockRow): StockNeed {
  if (row.protectReason) return "fix";
  if (row.quantity <= row.limit) return "ok";
  if (mode === "block") return "fix";
  return mode === "warn" && row.confirm ? "tick" : "ok";
}

/** A tick is given on these numbers; once they change it is void for good, even if they change back. */
const tickKey = (row: StockRow) => `${row.quantity}:${row.onHand}`;

export type PayStock = ReturnType<typeof usePayStock>;

/**
 * The stock check for one order: its live rows, the cashier's ticks, and whether payment may start.
 * `charge`: a part will be charged (arm places the ten-minute checkout hold); `credit`: the prepaid
 * credit spent, which can pin the selling branch. Both as payment will receive them.
 */
export function usePayStock(view: OrderView, plan: { charge: boolean; credit?: { amount: number; branchId?: Id<"branches"> } }) {
  const goods = hasGoods(view);
  // The answer can change by time alone (a lot expiring); the server says when, and it is read again then.
  const [asOf, setAsOf] = useState<number | undefined>(undefined);
  const args = { orderId: view.order._id, charge: plan.charge, ...(plan.credit ? { credit: plan.credit } : {}) };
  const read = useQueryStatus(api.pos.payDesk.stockLines, goods ? { ...args, ...(asOf ? { asOf } : {}) } : "skip");
  // While a timed re-check reads again, the last answer for the same order and plan stays (no flash of "Checking stock…").
  const key = JSON.stringify(args);
  const [kept, setKept] = useState<{ key: string; data: StockLines | null } | null>(null);
  if (read.status === "success" && (kept?.key !== key || kept.data !== read.data)) setKept({ key, data: read.data });
  const rechecking = read.status === "pending" && asOf !== undefined && kept?.key === key;
  const lines = read.status === "success" ? read.data : rechecking ? kept?.data : undefined;
  const recheckAt = lines?.recheckAt;
  useEffect(() => {
    if (recheckAt === undefined) return;
    const timer = setTimeout(() => setAsOf(recheckAt), Math.max(0, recheckAt - Date.now()) + 250);
    return () => clearTimeout(timer);
  }, [recheckAt]);

  const [ticks, setTicks] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Rows whose tick was voided by new numbers, for the "stock changed" warning; kept apart from the ticks.
  const [changed, setChanged] = useState<ReadonlySet<string>>(() => new Set());
  const state: "none" | "loading" | "unknown" | "ready" = !goods ? "none" : read.status === "pending" && !rechecking ? "loading" : read.status === "error" || !lines ? "unknown" : "ready";
  const rows = state === "ready" && lines ? lines.rows : [];
  const mode: SellMode = lines?.sellMode ?? "warn";
  const needs = new Map<string, StockNeed>(rows.map((row) => [row.variantId, stockNeed(mode, row)]));

  // A tick ends when its numbers change, its row goes or stock can't be read. Dropped here, during
  // render, so it can never come back when the numbers do.
  if (ticks.size && state !== "loading") {
    const current = new Map<string, StockRow>(rows.map((row) => [row.variantId, row]));
    const stale = [...ticks].filter(([id, key]) => {
      const row = current.get(id);
      return !row || needs.get(id) !== "tick" || tickKey(row) !== key;
    }).map(([id]) => id);
    if (stale.length) {
      setTicks((now) => new Map([...now].filter(([id]) => !stale.includes(id))));
      const warn = stale.filter((id) => needs.get(id) === "tick");
      if (warn.length) setChanged((now) => new Set([...now, ...warn]));
    }
  }

  const ticked = (row: StockRow) => ticks.get(row.variantId) === tickKey(row);
  const toTick = rows.filter((row) => needs.get(row.variantId) === "tick");
  const blocked = lines?.branchUnavailable === true;
  const ready = state === "none" || (state === "ready" && !blocked && rows.every((row) => needs.get(row.variantId) !== "fix") && toTick.every(ticked));
  // The numbers the cashier ticked on, sent with the first armed part so the server never asks again.
  const review: InHandConfirmation[] | undefined = ready && toTick.length
    ? toTick.map(({ variantId, quantity, onHand }) => ({ variantId, quantity, onHandSeen: onHand }))
    : undefined;
  function toggle(row: StockRow, on: boolean) {
    setTicks((now) => {
      const next = new Map(now);
      if (on) next.set(row.variantId, tickKey(row));
      else next.delete(row.variantId);
      return next;
    });
    if (on) setChanged((now) => new Set([...now].filter((id) => id !== row.variantId)));
  }
  return {
    goods, state, lines: state === "ready" ? lines : undefined, needs, ticked, toggle, ready, review,
    changed: (row: StockRow) => changed.has(row.variantId) && !ticked(row),
  };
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
  lots: "pay.stock.lots", held: "pay.stock.held", till: "pay.stock.till", reserved: "pay.stock.reserved", bins: "pay.stock.bins",
  expiring: "pay.stock.expiring", packing: "pay.stock.packing", holds: "pay.stock.holds",
  // The till's refusal itself, so the panel and a refused payment say the same.
  counting: "refusals.stockBeingCounted",
} as const;
const COLLAPSE_AT = 4;

/**
 * `locked`: a payment attempt holds the order, so rows can't be edited here; `onBack` is the panel's
 * own Back to order (it releases an attempt with nothing taken).
 */
export function PayStockBox({ stock, disabled, locked, onBack }: { stock: PayStock; disabled: boolean; locked: boolean; onBack: () => void }) {
  if (stock.state === "none") return null;
  if (stock.state !== "ready" || !stock.lines) {
    return (
      <section data-testid="pay-stock" data-state={stock.state} aria-label={s("pay.stock.title")} className="grid gap-1 rounded-xl border border-border/70 p-3 text-sm">
        <h3 className="font-medium">{s(stock.state === "loading" ? "pay.stock.checking" : "pay.stock.unknown")}</h3>
        {stock.state === "unknown" ? <p className="text-muted-foreground">{s("pay.stock.unknownHint")}</p> : null}
      </section>
    );
  }
  const { rows, sellMode, branchName, branchId, branchUnavailable } = stock.lines;
  if (branchUnavailable) {
    return (
      <section data-testid="pay-stock" data-state="branch-unavailable" aria-label={s("pay.stock.title")} className="grid gap-2 rounded-xl border border-border/70 p-3 text-sm">
        <p role="status" className="font-medium text-destructive [overflow-wrap:anywhere]">{s("pay.stock.branchUnavailable", { branch: branchName })}</p>
        <BackToOrder onBack={onBack} disabled={disabled} />
      </section>
    );
  }
  if (!rows.length) return null;
  const needing = rows.filter((row) => stock.needs.get(row.variantId) !== "ok");
  const short = rows.filter((row) => row.quantity > row.limit);
  // Protected stock or an item a count pauses can't be sold even with enough on the shelf.
  const unsellable = rows.filter((row) => row.protectReason && row.quantity <= row.limit);
  const title = unsellable.length ? s("pay.stock.titleCantSell", { count: short.length + unsellable.length })
    : short.length ? s("pay.stock.titleShort", { count: short.length }) : sellMode === "off" ? s("pay.stock.title") : s("pay.stock.titleAllInStock");
  const collapsed = rows.length >= COLLAPSE_AT && !needing.length && !short.length;
  // Only what still stops payment is announced: a fix first, else a tick still to give.
  const fixing = rows.some((row) => stock.needs.get(row.variantId) === "fix");
  const waiting = rows.some((row) => stock.needs.get(row.variantId) === "tick" && !stock.ticked(row));
  const announce = fixing ? s(unsellable.length ? "pay.stock.fixListed" : "pay.stock.fixFirst") : waiting ? s("pay.stock.tickFirst") : "";
  return (
    <section data-testid="pay-stock" data-state="ready" data-mode={sellMode} aria-label={s("pay.stock.title")} className="grid gap-2 rounded-xl border border-border/70 p-3 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 font-medium [overflow-wrap:anywhere]">{collapsed ? s("pay.stock.collapsed", { count: rows.length }) : title}</h3>
        <span data-testid="pay-stock-mode" className={cn("rounded-full px-2 py-0.5 text-xs font-medium", MODE_TONE[sellMode])}>{s(MODE_KEY[sellMode])}</span>
      </header>
      {collapsed ? null : (
        <ul className="grid gap-2">
          {rows.map((row) => <StockLine key={row.variantId} row={row} mode={sellMode} branch={branchName} branchId={branchId} stock={stock} disabled={disabled} locked={locked} onBack={onBack} />)}
        </ul>
      )}
      {sellMode === "off" ? <p data-testid="pay-stock-off" className="text-muted-foreground [overflow-wrap:anywhere]">{s("pay.stock.off", { branch: branchName })}</p> : null}
      {/* Always rendered, so screen readers announce a change; hidden while there is nothing to say. */}
      <p role="status" data-testid="pay-stock-status" className={cn("text-xs text-amber-800 dark:text-amber-300", !announce && "sr-only")}>{announce}</p>
    </section>
  );
}

function StockLine({ row, mode, branch, branchId, stock, disabled, locked, onBack }: {
  row: StockRow; mode: SellMode; branch: string; branchId: Id<"branches">; stock: PayStock; disabled: boolean; locked: boolean; onBack: () => void;
}) {
  const need = stock.needs.get(row.variantId) ?? "ok";
  const missing = Math.max(0, row.quantity - row.limit);
  const tone = missing && (mode !== "off" || row.protectReason) ? "text-destructive"
    : row.protectReason || mode === "off" ? "text-muted-foreground" : "text-emerald-700 dark:text-emerald-400";
  const lot = row.nextLot ? s("pay.stock.lot", { code: row.nextLot.code, date: payCopy.date(row.nextLot.expiresAt) }) : s("pay.stock.noLots");
  return (
    <li data-testid="pay-stock-line" data-variant={row.variantId} data-need={need} className="grid gap-2">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3">
        <p className="min-w-0 font-medium [overflow-wrap:anywhere]">{row.label}<span className="block text-xs font-normal text-muted-foreground">{lot}</span></p>
        <p className="text-right tabular-nums">
          <span className="block">× {row.quantity}</span>
          <span data-testid="pay-stock-count" className={cn("block text-xs", tone)}>
            {missing ? s("pay.stock.sellableShort", { count: row.limit, n: missing }) : s("pay.stock.sellable", { count: row.sellable })}
          </span>
          {/* The tick binds the recorded count, so Warn shows it (negative after an oversell). */}
          {need === "tick" ? <span data-testid="pay-stock-on-hand" className="block text-xs text-muted-foreground">{s("pay.stock.onHand", { count: row.onHand })}</span> : null}
        </p>
      </div>
      {need === "tick" ? <StockTick row={row} stock={stock} disabled={disabled} /> : null}
      {need === "fix" ? <StockFix row={row} branch={branch} branchId={branchId} disabled={disabled} locked={locked} onBack={onBack} /> : null}
    </li>
  );
}

function StockTick({ row, stock, disabled }: { row: StockRow; stock: PayStock; disabled: boolean }) {
  const hint = useId();
  return (
    <div className="grid gap-1 rounded-lg bg-amber-50/60 p-2 dark:bg-amber-400/5">
      {stock.changed(row) ? <p role="alert" className="text-xs font-medium text-destructive">{s("pay.stock.changed")}</p> : null}
      <label className="flex min-h-11 items-start gap-2">
        <input type="checkbox" className="mt-0.5 size-5 shrink-0" aria-describedby={hint} checked={stock.ticked(row)} disabled={disabled} onChange={(e) => stock.toggle(row, e.target.checked)} />
        <span className="block min-w-0 font-medium [overflow-wrap:anywhere]">{s("pay.stock.tick", { quantity: row.quantity, label: row.label })}</span>
      </label>
      <p id={hint} className="pl-7 text-xs text-muted-foreground">{s("pay.stock.tickHint")}</p>
    </div>
  );
}

function BackToOrder({ onBack, disabled }: { onBack: () => void; disabled: boolean }) {
  return <Button type="button" variant="outline" className="h-11 justify-self-start bg-transparent" disabled={disabled} onClick={onBack}>{s("pay.backToOrder")}</Button>;
}

/**
 * Block's or protected stock's way out. A single standalone product row: Reduce to what can be sold
 * or Remove, each guarded by the numbers read (another till's edit refuses it). Package contents,
 * several rows, packed lots or a started payment: the rows are named and the order is the place to fix them.
 */
function StockFix({ row, branch, branchId, disabled, locked, onBack }: {
  row: StockRow; branch: string; branchId: Id<"branches">; disabled: boolean; locked: boolean; onBack: () => void;
}) {
  const updateLine = withSwapOwner(useMutation(api.pos.commands.updateLine.updateLine));
  const removeLine = withSwapOwner(useMutation(api.pos.commands.removeLine.removeLine));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [only] = row.lines;
  const line = row.lines.length === 1 && !only.package && !row.packed && !locked ? only : undefined;
  // The item's only row: reduce never goes below one (zero is Remove). A paused item can only be removed.
  const reduceTo = line && row.protectReason !== "counting" ? Math.floor(row.limit) : 0;
  async function edit(write: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try { await write(); } catch (err) { setError(checkoutErrorText(err, s("pay.stock.unknownHint"))); } finally { setBusy(false); }
  }
  const reason = row.protectReason === "counting" && row.counting
    ? s(REASON_KEY.counting, countingValues(row.label, row.counting.scope, row.counting.leads))
    : row.protectReason
      ? s(REASON_KEY[row.protectReason], { count: row.held, time: row.heldUntil ? payCopy.time(row.heldUntil) : "", label: row.label })
      : s("pay.stock.notEnough", { branch });
  const packages = row.lines.filter((entry) => entry.package);
  return (
    <div className="grid gap-2 rounded-lg bg-destructive/5 p-2">
      <p className="text-xs [overflow-wrap:anywhere]">{reason}</p>
      {line ? (
        <div className="flex flex-wrap gap-2">
          {reduceTo > 0 && reduceTo < line.qty ? (
            <Button type="button" variant="outline" className="h-11 bg-transparent" disabled={disabled || busy}
              onClick={() => void edit(() => updateLine({ lineId: line.lineId, qtyChange: reduceTo - line.qty, expectedQty: line.qty }))}>{s("pay.stock.reduceTo", { count: reduceTo })}</Button>
          ) : null}
          <Button type="button" variant="outline" className="h-11 bg-transparent" disabled={disabled || busy} aria-label={s("pay.stock.removeNamed", { label: row.label })}
            onClick={() => void edit(() => removeLine({ lineId: line.lineId, expected: { qty: line.qty, unitPrice: line.unitPrice } }))}>{s("pay.stock.removeLine")}</Button>
        </div>
      ) : (
        <>
          {locked ? <p className="text-xs text-muted-foreground">{s("pay.stock.lockedHint")}</p> : null}
          {packages.length ? (
            <ul className="grid gap-0.5 text-xs text-muted-foreground">
              {packages.map((entry) => <li key={entry.lineId} className="[overflow-wrap:anywhere]">{s("pay.stock.inPackage", { name: entry.name })}</li>)}
            </ul>
          ) : null}
          {row.lines.length > 1 ? <p className="text-xs text-muted-foreground">{s("pay.stock.manyRows", { count: row.lines.length })}</p> : null}
          <BackToOrder onBack={onBack} disabled={disabled} />
        </>
      )}
      {row.quantity > row.limit && !row.packed ? <OtherBranches variantId={row.variantId} branchId={branchId} /> : null}
      {error ? <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">{error}</p> : null}
    </div>
  );
}

/** Other branches' sellable stock for a short line: a separate, bounded read that never decides anything here. */
function OtherBranches({ variantId, branchId }: { variantId: StockRow["variantId"]; branchId: Id<"branches"> }) {
  const others = useQuery(api.pos.payDesk.stockElsewhere, { variantId, branchId });
  if (!others?.length) return null;
  return (
    <ul data-testid="pay-stock-elsewhere" className="grid gap-0.5 text-xs text-muted-foreground">
      {others.map((other) => <li key={other.branchId} className="[overflow-wrap:anywhere]">{s("pay.stock.otherBranch", { branch: other.name, count: other.sellable })}</li>)}
    </ul>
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
        {flags.map((flag) => <li key={flag.variantId} className="[overflow-wrap:anywhere]">{s("pay.stock.paidRow", { label: flag.label, quantity: flag.quantity, count: flag.sellableSeen })}</li>)}
      </ul>
      <p className="text-xs">{s("pay.stock.paidHint")}</p>
    </section>
  );
}
