import { stillToCollect } from "convex/shared/orderMath";
import type { OrderView } from "./backend";

/**
 * What the order panel's header shows while paying: the bill's due, or, once a payment in progress
 * has taken a part or applied a voucher, what is still to collect (the shared stillToCollect, as the
 * pay panel and the Customers Unpaid amount). `part` says the header reads "Still to collect".
 */
export function headerDue(view: Pick<OrderView, "totals" | "paymentAttempt"> | null | undefined) {
  const due = view?.totals.due ?? 0;
  const attempt = view?.paymentAttempt;
  if (attempt?.status !== "collecting") return { due, part: false };
  // getOrder sends the vouchers as one amount (their ids stay with the owning till).
  const still = stillToCollect(attempt.due, [{ paid: attempt.voucherAmount, goodwill: 0 }], attempt.legs);
  return { due: still, part: still !== due };
}
