import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { staffDate } from "@/shared/format/dates";
import { MONEY_METHOD_LABELS, REFUND_METHODS } from "./admin-bookings-shared";
import { paidWays } from "./BookingRefundSource";
import type { RefundSource } from "./RefundRows";

type Finance = Pick<FunctionReturnType<typeof api.services.admin.getAppointmentFinancials>, "orders" | "payments">;
export type VisitRefundReference = { orderId: Id<"orders"> } | { paymentId: Id<"appointmentPayments"> };

/**
 * What was paid for a visit as refund rows: its bill by the way each part was paid, and payments recorded on it.
 * Money on a bill that goes back only through Return items is in `returnItems`, not in `sources`.
 */
export function visitRefundSources({ orders, payments }: Finance) {
  const paid = orders.filter((order) => order.refundable > 0);
  const sources: RefundSource<VisitRefundReference>[] = [
    ...paid.filter((order) => !order.returnItems).flatMap((order) => paidWays({ method: order.method ?? "cash" }, order.refundable, order.ways ?? []).map(({ method, amount }, index) => ({
      key: `${order.orderId}:${index}`, name: `${MONEY_METHOD_LABELS[method]} · Receipt ${order.receiptNumber ?? "record"}`, paidBy: MONEY_METHOD_LABELS[method],
      left: amount, method, methods: REFUND_METHODS, reference: { orderId: order.orderId },
    }))),
    ...payments.filter((payment) => payment.status === "recorded" && payment.amount > payment.refunded).map((payment) => {
      const [{ method, amount }] = paidWays(payment, payment.amount - payment.refunded, []);
      const paidBy = payment.origin === "online" ? "Online" : MONEY_METHOD_LABELS[method];
      return { key: payment._id, name: `${paidBy} · ${staffDate(payment.effectiveAt)}`, paidBy, left: amount, method, methods: REFUND_METHODS, reference: { paymentId: payment._id } };
    }),
  ];
  return { sources, returnItems: paid.find((order) => order.returnItems)?.orderId ?? null };
}
