import { parseMoneyInput } from "@/lib/money-input";
import type { api } from "convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { formatMoney } from "@/shared/format";
import { refusalData } from "@/shared/format/errors";
import type { OrderLine, OrderView } from "./types";

/**
 * POS line refunds as checkout shows them (convex/pos/private/orderRefunds.ts). Refund amounts are integer
 * satang throughout the backend and receipt model; form text and display use baht.
 */

export type RefundMethod = FunctionArgs<typeof api.pos.commands.refundLine.refundLine>["method"];

/** The methods staff pick from, in the till's order. */
export const REFUND_METHODS: { value: RefundMethod; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "promptpay", label: "PromptPay" },
  { value: "card", label: "Card" },
  { value: "transfer", label: "Transfer" },
  { value: "other", label: "Other" },
];
const METHOD_NAMES: Record<RefundMethod, string> = { cash: "Cash", promptpay: "PromptPay", card: "Card", transfer: "Transfer", stripe: "Stripe", other: "Other", unrecorded: "Not recorded" };
export const refundMethodName = (method: string) => METHOD_NAMES[method as RefundMethod] ?? method;

/** "฿250", "฿99.50" from satang. */
export const satangMoney = (satang: number, currency = "THB") => formatMoney(satang, currency);

/** The form's amount text for a satang value: "250", "99.50". */
export const satangInput = (satang: number) => (satang / 100).toFixed(satang % 100 ? 2 : 0);

/** The money button: "Record refund ฿300", or "Send refund ฿300 to manager" for a cashier who asks. */
export const refundButtonLabel = (ask: boolean, money: string | null) =>
  ask ? `Send refund${money ? ` ${money}` : ""} to manager` : `Record refund${money ? ` ${money}` : ""}`;

/** Typed baht ("250", "99.5") to whole satang, or null when it isn't a positive amount with at most two decimals. */
export function refundAmountSatang(text: string) {
  const clean = text.trim();
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(clean)) return null;
  const satang = parseMoneyInput(clean);
  return Number.isSafeInteger(satang) && satang > 0 ? satang : null;
}

/**
 * The method the money came in by: the largest tender as currently recorded, else cash. On a receipt paid in several
 * ways, the one that still has this amount after what went back before; never cash the drawer did not take.
 */
export function defaultRefundMethod(view: Pick<OrderView, "paymentRecord" | "refundWays">, amount = 0): RefundMethod {
  const ways = view.refundWays ?? [];
  const way = ways.find((one) => one.amount >= amount) ?? ways.find((one) => one.method !== "cash");
  if (way) return way.method;
  const tenders = [...view.paymentRecord.tenders].sort((a, b) => b.amount - a.amount);
  return tenders[0]?.method ?? "cash";
}

/** Where an attached or linked row's money is refunded instead: its booking or appointment. */
export function refundElsewhere(view: Pick<OrderView, "links">, line: OrderLine): "booking" | "appointment" | null {
  if (line.bookingId || line.kind === "booking") return "booking";
  // A visit's add-on is refunded on its own row.
  if (line.addOnAppointmentId) return null;
  if (line.appointmentId || line.kind === "appointment") return "appointment";
  const link = view.links.find((row) => row.lineId === line._id && row.status === "active");
  return link ? link.kind : null;
}

/** POS refunds recorded on this receipt (0 for older adapters without the field). */
export const refundedSatang = (view: Pick<OrderView, "refundedAmountSatang" | "posRefunds">) => view.refundedAmountSatang ?? 0;
export const hasLineRefunds = (view: Pick<OrderView, "refundedAmountSatang" | "posRefunds">) => refundedSatang(view) > 0 || Boolean(view.posRefunds?.length);

/** A typed refusal's code: the server answered and wrote nothing. Absent for a lost or unknown answer. */
function errorCode(err: unknown) {
  const code = refusalData(err)?.code;
  return typeof code === "string" ? code : null;
}

/** The server answered with a refusal (typed, or a ConvexError with a plain message), so nothing was written. */
export const answeredRefusal = (err: unknown) =>
  errorCode(err) !== null || (Boolean(err) && typeof err === "object" && typeof (err as { data?: unknown }).data === "string");

/** The server's remaining satang from REFUND_EXCEEDS_REMAINING, or null. */
export function remainingFromError(err: unknown) {
  const data = refusalData(err);
  return data?.code === "REFUND_EXCEEDS_REMAINING" && typeof data.remaining === "number" ? data.remaining : null;
}
