import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout, EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { lastSupplier, type OrderSupplier } from "./last-purchase";
import { formatPackQuantity, formatUnits, parsePackQuantity } from "./purchase-pack";
import { newRequestLine } from "./purchase-request-lines";
import type { BalanceRow } from "./StockBalanceRow";
import { createOperationKey, parseStockError } from "./stock-format";
import { SupplierPickerField } from "./SupplierPicker";

type Saved = { orderId: Id<"purchaseOrders">; reference: string; supplier: string; lines: number };

/**
 * The low items, one draft order for each supplier they were last bought from, at the suggested quantities. Saving
 * writes drafts only: each is opened, priced and issued on its own, so nothing is sent from here. Items already on a
 * draft are left out, and items with no supplier on record wait for the buyer to choose one.
 */
export function LowStockOrderSheet({ branchId, items, canAddSupplier, returnTo, onClose }: {
  branchId: Id<"branches">;
  /** The low items as they were when the sheet opened, at most 50. */
  items: BalanceRow[];
  canAddSupplier: boolean;
  returnTo: string;
  onClose: () => void;
}) {
  const t = useTranslations("Commerce.stock.balances.lowOrder");
  const saveOrder = useMutation(api.commerce.purchasing.saveOrder);
  const [rows] = useState(items);
  const last = useQuery(api.commerce.purchasingShortcuts.lastPurchases, { branchId, variantIds: rows.map((row) => row.variantId) });
  const drafted = useQuery(api.commerce.purchasingShortcuts.draftedItems, { branchId });
  const [chosen, setChosen] = useState<OrderSupplier | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One key per draft's contents: a retry after a lost answer saves it once.
  const keys = useRef(new Map<string, string>());

  const loading = last === undefined || drafted === undefined;
  const draftOf = new Map((drafted ?? []).map((row) => [row.variantId, row]));
  const open = loading ? [] : rows.filter((row) => !draftOf.has(row.variantId));
  const supplierOf = new Map((last ?? []).map((row) => [row.variantId, lastSupplier([row]).supplier]));
  const unknown = open.filter((row) => !supplierOf.get(row.variantId));
  const groups = new Map<Id<"suppliers">, { supplier: OrderSupplier; rows: BalanceRow[] }>();
  for (const row of open) {
    const supplier = supplierOf.get(row.variantId) ?? chosen;
    if (!supplier) continue;
    const group = groups.get(supplier.id) ?? { supplier, rows: [] };
    group.rows.push(row);
    groups.set(supplier.id, group);
  }
  const quantity = (row: BalanceRow) => {
    const line = newRequestLine(row);
    const parsed = parsePackQuantity(line, line);
    const units = parsed.ok ? parsed.value! : 1;
    return { units, pack: line.pack, text: line.pack ? formatPackQuantity(units, row) : formatUnits(units, row) };
  };
  const name = (row: BalanceRow) => `${row.productName} · ${row.label}`;
  const orderHref = (orderId: Id<"purchaseOrders">) => `/admin/stock/purchasing/orders/${orderId}?returnTo=${encodeURIComponent(returnTo)}` as const;
  const alreadyDrafted = rows.filter((row) => draftOf.has(row.variantId) && !saved.some((order) => order.orderId === draftOf.get(row.variantId)!.orderId));

  async function save() {
    setBusy(true);
    setError("");
    try {
      for (const { supplier, rows: lines } of groups.values()) {
        const payload = {
          branchId, supplierId: supplier.id,
          ...(supplier.leadTimeDays === undefined ? {} : { expectedDate: addDays(resortTodayIso(), supplier.leadTimeDays) }),
          lines: lines.map((row) => {
            const { units, pack } = quantity(row);
            return { variantId: row.variantId, quantity: units, pack };
          }),
        };
        const text = JSON.stringify(payload);
        const operationKey = keys.current.get(text) ?? createOperationKey("po-low");
        keys.current.set(text, operationKey);
        const result = await saveOrder({ ...payload, operationKey });
        const order = { orderId: result.id as Id<"purchaseOrders">, reference: result.reference ?? "", supplier: supplier.name, lines: lines.length };
        setSaved((current) => [...current.filter((row) => row.orderId !== order.orderId), order]);
      }
    } catch (cause) {
      setError(parseStockError(cause, t("failed")).message);
    } finally {
      setBusy(false);
    }
  }

  const item = (row: BalanceRow) => (
    <li key={row.variantId} className="flex justify-between gap-3">
      <span className="min-w-0 wrap-anywhere">{name(row)}</span>
      <span className="shrink-0 tabular-nums">{quantity(row).text}</span>
    </li>
  );

  return (
    <EditorSheet
      open
      onClose={() => { if (!busy) onClose(); }}
      header={<><SheetTitle>{t("title")}</SheetTitle><SheetDescription>{t("description")}</SheetDescription></>}
    >
      <div className="grid content-start gap-4 px-5 py-4 text-sm sm:px-6" data-testid="low-stock-order">
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        {saved.length ? (
          <Callout tone="success" role="status" title={t("saved", { count: saved.length })}>
            <ul className="grid">
              {saved.map((order) => (
                <li key={order.orderId}>
                  <Link href={orderHref(order.orderId)} className="inline-flex min-h-11 items-center underline underline-offset-4">
                    {t("savedOrder", { reference: order.reference, supplier: order.supplier, count: order.lines })}
                  </Link>
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {loading ? <SkeletonRows label={t("loading")} rows={3} /> : (
          <>
            {[...groups.values()].map((group) => (
              <section key={group.supplier.id} className="grid gap-1">
                <h3 className="font-medium">{group.supplier.name}</h3>
                <ul className="grid gap-1">{group.rows.map(item)}</ul>
              </section>
            ))}
            {unknown.length ? (
              <section className="grid gap-2 rounded-lg border border-border p-3">
                <h3 className="font-medium">{t("noSupplier", { count: unknown.length })}</h3>
                {chosen ? null : <ul className="grid gap-1">{unknown.map(item)}</ul>}
                <SupplierPickerField branchId={branchId} value={chosen?.id ?? null} selectedName={chosen?.name} canCreate={canAddSupplier} disabled={busy} onChange={setChosen} />
                {chosen ? null : <p className="text-muted-foreground">{t("leftOut")}</p>}
              </section>
            ) : null}
            {alreadyDrafted.length ? (
              <section className="grid gap-1">
                <h3 className="font-medium">{t("alreadyDrafted")}</h3>
                <ul className="grid">
                  {alreadyDrafted.map((row) => (
                    <li key={row.variantId} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 wrap-anywhere">{name(row)}</span>
                      <Link href={orderHref(draftOf.get(row.variantId)!.orderId)} className="inline-flex min-h-11 shrink-0 items-center underline underline-offset-4">
                        {draftOf.get(row.variantId)!.reference}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onClose}>{t("close")}</Button>
        {groups.size ? (
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => void save()}>
            {busy ? <Spinner label={t("saving")} className="text-current" /> : null}
            {t("save", { count: groups.size })}
          </Button>
        ) : null}
      </div>
    </EditorSheet>
  );
}
