import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { staffDate } from "@/shared/format/dates";
import { DESK_PAYMENT_METHODS, MONEY_METHOD_LABELS, PAYMENT_ORIGIN_LABELS, REFUND_METHODS, type RefundMethod } from "./admin-bookings-shared";
import { formatMoney } from "@/shared/format";
import type { RefundSource } from "./RefundRows";

type Financials = NonNullable<FunctionReturnType<typeof api.bookings.admin.bookingFinancials>>;
type RefundInput = FunctionArgs<typeof api.bookings.commands.recordRefund.recordRefund>;
export type BookingRefundSource = {
  value: string; label: string; left: number;
  /** How it was paid, which is how it usually goes back. */
  method: RefundMethod;
  reference: Pick<RefundInput, "paymentId" | "orderId">;
};

/** The way a payment came in, for the refund form to start on: a card payment given back as "Cash" would leave the drawer short. */
export const usualRefundMethod = (payment: { origin?: string; method: string } | undefined): RefundMethod =>
  payment?.origin === "online" ? "stripe" : DESK_PAYMENT_METHODS.find((method) => method === payment?.method) ?? "cash";

/** Each option names the payment date and what is still refundable, once for each way a bill was paid; a reference is added when those still collide. */
export function bookingRefundSources(data: Financials): BookingRefundSource[] {
  const rows = data.payments.filter(p => p.status === "recorded" && p.refundable > 0).flatMap(p => paidWays(p, p.refundable, p.ways ?? []).map((way, index, { length }) => ({
    p, way, index, base: `${formatMoney(p.amount, p.currency)} · ${PAYMENT_ORIGIN_LABELS[p.origin]}${p.order ? ` (${p.order.title})` : ""} · paid ${staffDate(p.effectiveAt)} · ${length > 1 ? `${MONEY_METHOD_LABELS[way.method]} ` : ""}${formatMoney(way.amount, p.currency)} refundable`,
  })));
  const counts = new Map<string, number>();
  for (const { base } of rows) counts.set(base, (counts.get(base) ?? 0) + 1);
  return rows.map(({ p, way, index, base }) => ({
    value: `payment:${p._id}${index ? `:${index}` : ""}`,
    label: (counts.get(base) ?? 0) > 1 ? `${base} · ${p.method} ref …${p._id.slice(-6)}` : base,
    left: way.amount, method: way.method, reference: { paymentId: p._id },
  }));
}

/** What is left of a payment by the way it was paid: one part, or one for each tender of the bill it was paid on. */
export function paidWays(payment: { origin?: string; method: string }, left: number, ways: readonly { method: string; amount: number }[]): { method: RefundMethod; amount: number }[] {
  const parts = ways.map(({ method, amount }) => ({ method: usualRefundMethod({ method }), amount }));
  const rest = left - parts.reduce((sum, part) => sum + part.amount, 0);
  if (!parts.length) return [{ method: usualRefundMethod(payment), amount: left }];
  return rest > 0 ? [{ ...parts[0], amount: parts[0].amount + rest }, ...parts.slice(1)] : parts;
}

/** A stay's payments as refund rows. A Thai QR payment names no way back: staff say how they gave it. */
export function stayRefundSources(data: Financials): RefundSource<BookingRefundSource["reference"]>[] {
  const thaiQr = paidByThaiQr(data), methods = refundMethodsFor(thaiQr);
  return data.payments.filter((payment) => payment.status === "recorded" && payment.refundable > 0).flatMap((payment) =>
    paidWays(payment, payment.refundable, payment.ways ?? []).map(({ method, amount }, index) => {
      const paidBy = payment.tender === "promptpay" ? "Thai QR" : payment.origin === "online" ? "Online" : MONEY_METHOD_LABELS[method];
      return {
        key: `payment:${payment._id}${index ? `:${index}` : ""}`, name: `${paidBy} · ${staffDate(payment.effectiveAt)}`, paidBy, left: amount,
        method: thaiQr && method === "stripe" ? null : method, methods, reference: { paymentId: payment._id },
      };
    }));
}

/** W1a-2: Thai QR money goes back only in Stripe, and Stripe's refund events record it on the stay. */
export const THAI_QR_REFUND_NOTE = "Thai QR refunds are made in Stripe and recorded here automatically. Record only money you gave back another way, such as cash or a bank transfer.";

/** Shown while a Thai QR refund has no method yet: staff must say how the money went back. */
export const PICK_REFUND_METHOD = "Choose how you gave the money back.";

/** Whether the stay has a Thai QR payment, on which the server refuses a hand-recorded Stripe refund. */
export function paidByThaiQr(data: Pick<Financials, "payments"> | null | undefined): boolean {
  return Boolean(data?.payments.some(p => p.tender === "promptpay"));
}

/** How staff may say they gave money back: never "Stripe" on a Thai QR stay. */
export function refundMethodsFor(thaiQr: boolean): readonly RefundMethod[] {
  return thaiQr ? REFUND_METHODS.filter(method => method !== "stripe") : REFUND_METHODS;
}

export function BookingRefundSourcePicker({ id, sources, value, onChange }: { id: string; sources: BookingRefundSource[]; value: string; onChange: (value: string) => void }) {
  return <div className="grid min-w-0 gap-2">
    <Label htmlFor={id}>Refund from</Label>
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="min-w-0"><SelectValue /></SelectTrigger>
      <SelectContent className="max-w-[min(24rem,calc(100vw-2rem))]">{sources.map(source => <SelectItem key={source.value} value={source.value} className="whitespace-normal break-words">{source.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}
