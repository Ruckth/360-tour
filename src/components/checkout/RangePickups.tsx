import { useState, type FormEvent } from "react";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { useNow } from "@/lib/staff-bookings";
import { errorText } from "@/shared/format/errors";
import { parseMoneyInput } from "@/lib/money-input";
import { useCommerceCopy } from "./commerce-copy";

type Props = { branchId: Id<"branches">; onOpenOrder: (id: Id<"orders">) => Promise<boolean> };
type Pickup = FunctionReturnType<typeof api.pos.retail.pickups>["page"][number];
const states = ["reserved", "quoted", "cancelled", "fulfilled"] as const;

export function RangePickups(props: Props) {
  const [open, setOpen] = useState(false);
  const { t } = useCommerceCopy();
  return <details onToggle={event => setOpen(event.currentTarget.open)} className="border-b border-border pb-3 text-sm">
    <summary className="cursor-pointer font-medium">{t("range.pickupTitle")}</summary>
    {open && <PickupList key={props.branchId} {...props} />}
  </details>;
}

function PickupList({ branchId, onOpenOrder }: Props) {
  const [state, setState] = useState<(typeof states)[number]>("reserved");
  const rows = usePaginatedQuery(api.pos.retail.pickups, { branchId, state }, { initialNumItems: 10 });
  const { t, money, date } = useCommerceCopy();
  const now = useNow(1_000);
  return <div className="mt-3 grid gap-1">
    <label>{t("range.reservations")} <SelectField value={state} onValueChange={chosen => {
      const next = states.find(key => key === chosen);
      if (next) setState(next);
    }}
      options={states.map(key => ({ value: key, label: t(`range.${key}`) }))}
    /></label>
    {rows.status === "Exhausted" && !rows.results.length && <p>{t("range.noReservations")}</p>}
    {rows.results.map(row => {
      const unavailable = (state === "reserved" || state === "quoted") && (row.pickupExpiresAt ?? 0) <= now;
      return <div className="grid gap-2 border-t border-border py-3" key={row.id}>
        <strong>{row.name} · #{row.orderNumber}</strong>
        <p>{t("range.units", { quantity: row.quantity, minimum: money(row.range.minimum), maximum: money(row.range.maximum) })} · {t("range.depositPaid", { amount: money(row.range.deposit * row.quantity) })}</p>
        <p>{row.range.conditions}</p>
        <p>{row.disclosedCancellation ?? (row.range.cancellationPolicy?.trim() || t("range.defaultCancellation"))} · {t("range.pickupBy", { date: date(row.pickupBy) })}</p>
        {row.refundDue > 0 && <strong>{t("range.refundDue", { amount: money(row.refundDue) })}</strong>}
        {unavailable && <p>{t(state === "quoted" ? "range.expiredQuote" : "range.unavailablePickup")}</p>}
        {row.canOpenDeposit
          ? <button type="button" className="text-left underline" onClick={() => void onOpenOrder(row.orderId)}>{t("range.openDeposit")}</button>
          : row.refundDue > 0 && <p>{t("range.receiptAccessNeeded")}</p>}
        {row.balanceOrderId && <Button type="button" variant="secondary" onClick={() => void onOpenOrder(row.balanceOrderId!)}>{t("range.openBalance")}</Button>}
        {row.draftBalanceOrderId && <Button type="button" variant="secondary" onClick={() => void onOpenOrder(row.draftBalanceOrderId!)}>
          {t(unavailable ? "range.openBalanceForRemoval" : "range.openBalance")}
        </Button>}
        {state === "reserved" && <ReservationActions branchId={branchId} row={{ id: row.id, range: row.range, quantity: row.quantity, canQuote: row.canQuote && !unavailable }}
          onOpenOrder={id => id === row.orderId && !row.canOpenDeposit ? Promise.resolve(false) : onOpenOrder(id)} />}
      </div>;
    })}
    {rows.status === "CanLoadMore" && <Button type="button" variant="ghost" className="justify-self-start" onClick={() => rows.loadMore(10)}>{t("range.more")}</Button>}
  </div>;
}

export function ReservationActions({ branchId, row, onOpenOrder }: Props & {
  row: Pick<Pickup, "id" | "range" | "quantity" | "canQuote"> & { pickupExpiresAt?: number | null };
}) {
  const [action, setAction] = useState<"quote" | "cancel">();
  const [byBusiness, setByBusiness] = useState(false);
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const quote = useMutation(api.pos.retail.quotePickup);
  const cancel = useMutation(api.pos.retail.cancelPickup);
  const { t, money } = useCommerceCopy();
  const now = useNow(1_000);
  const unavailable = row.pickupExpiresAt !== undefined && (row.pickupExpiresAt ?? 0) <= now;
  const canQuote = row.canQuote && !unavailable;
  const paid = row.range.deposit * row.quantity;
  const customRefund = action === "cancel" && !byBusiness && !!row.range.cancellationPolicy?.trim();
  function choose(next?: typeof action) {
    setAction(next);
    setPrice("");
    setReason("");
    setError("");
    setByBusiness(false);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const receipt = action === "quote" ? await quote({ branchId, lineId: row.id, unitPrice: parseMoneyInput(price), reason })
        : await cancel({ branchId, lineId: row.id, byBusiness, refundDue: customRefund ? parseMoneyInput(price) : paid, reason });
      choose();
      await onOpenOrder(receipt);
    } catch (cause) {
      setError(errorText(cause, t("range.updateFailed")));
    } finally {
      setBusy(false);
    }
  }
  if (!action) return <div className="flex flex-wrap gap-2">
    {unavailable && <p className="w-full">{t("range.unavailablePickup")}</p>}
    <Button type="button" variant="secondary" disabled={!canQuote} onClick={() => choose("quote")}>{t("range.setPrice")}</Button>
    <Button type="button" variant="ghost" onClick={() => choose("cancel")}>{t("range.cancelReservation")}</Button>
  </div>;
  return <form className="grid gap-2" onSubmit={submit}>
    {action === "cancel" && <label>{t("range.requestedBy")}
      <SelectField value={byBusiness ? "business" : "guest"} onValueChange={chosen => setByBusiness(chosen === "business")}
        options={[{ value: "guest", label: t("range.customer") }, { value: "business", label: t("range.business") }]}
      /></label>}
    {action === "quote" || customRefund ? <label>{t(customRefund ? "range.refundPolicy" : "range.finalPrice", { currency: "THB" })}
      <Input required inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} /></label>
      : <p>{t("range.fullRefund", { amount: money(paid) })}</p>}
    <label>{t(action === "quote" ? "range.whichCondition" : "range.cancelReason")}
      <Input required maxLength={action === "quote" ? 1000 : 500} value={reason} onChange={e => setReason(e.target.value)} /></label>
    {action === "cancel" && <p>{t("range.cancelHelp")}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2"><Button disabled={busy || action === "quote" && !canQuote}>{t(action === "quote" ? "range.reviewBalance" : "range.confirmCancel")}</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => choose()}>{t("range.back")}</Button></div>
  </form>;
}
