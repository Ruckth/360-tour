import { MAX_TENDERS, stillToCollect } from "convex/shared/orderMath";
import { resortTodayIso } from "convex/shared/time";
import type { ExternalMethod, OrderView, PaymentAttemptView, PaymentLeg, ReviewedCustomer } from "./types";

/*
 * The attempt flow's rules, kept out of the components so they can be read and tested on their
 * own, and out of pay-desk.ts so the direct checkout never loads them. The server is the authority
 * for every one of them; these only decide what the screen offers.
 */

/** The Bangkok business date for a payment received now. */
export const todayBusinessDate = () => resortTodayIso(Date.now());

/** The reviewed customers: today only the payer. Package owners and attendees join with their waves. */
export function reviewedCustomers(view: OrderView): ReviewedCustomer[] {
  const customer = view.customer;
  return customer && "revision" in customer && !("mergedInto" in customer && customer.mergedInto)
    ? [{ customerId: customer._id, revision: customer.revision ?? 0 }]
    : [];
}

export const isUnchecked = (leg: PaymentLeg) => leg.state === "instructed" || leg.state === "unknown";
/**
 * A fresh instruction shows only on the screen whose own arm call sent it, and only while the server
 * still allows it: after any handover (A → B → A included) the part is Check previous payment for good.
 */
export const showsInstruction = (leg: PaymentLeg, armedHere: ReadonlySet<string>) =>
  leg.state === "instructed" && !leg.checkPrevious && armedHere.has(leg.key);
export const collected = (legs: readonly PaymentLeg[]) => legs.filter((leg) => leg.direction === "collect");

/**
 * The one thing the panel shows for an attempt. `armedHere` holds the parts this panel instance
 * armed itself under the current owner revision: only those, unless the server says checkPrevious, show a fresh instruction. Any other instructed part (after a reload,
 * another device, a takeover) shows Check previous payment until staff record what happened.
 */
export type DeskStep =
  | { kind: "elsewhere" }
  | { kind: "recovery" }
  | { kind: "instruct"; leg: PaymentLeg }
  | { kind: "checkPrevious"; leg: PaymentLeg }
  | { kind: "settle" }
  | { kind: "plan" };

export function deskStep(attempt: PaymentAttemptView, armedHere: ReadonlySet<string>): DeskStep {
  if (!attempt.mine) return { kind: "elsewhere" };
  const unchecked = attempt.legs.find(isUnchecked);
  if (unchecked) return showsInstruction(unchecked, armedHere) ? { kind: "instruct", leg: unchecked } : { kind: "checkPrevious", leg: unchecked };
  if (attempt.status === "refused") return { kind: "recovery" };
  const parts = collected(attempt.legs);
  if (attempt.status === "recovering") {
    // A recovery child settles what the chain kept plus its own parts, all of which must be taken.
    return parts.every((leg) => leg.state === "taken") ? { kind: "settle" } : { kind: "plan" };
  }
  const taken = parts.filter((leg) => leg.state === "taken").reduce((sum, leg) => sum + leg.amount, 0);
  const vouchers = funded(attempt).reduce((sum, voucher) => sum + voucher.paid + voucher.goodwill, 0);
  return taken + vouchers === attempt.due && !parts.some((leg) => leg.state === "planned") ? { kind: "settle" } : { kind: "plan" };
}

/**
 * Methods that keep the receipt within three payment rows (vouchers included): methods already
 * kept can always take more; a new method needs a free row.
 */
export function methodsWithinRows(kept: readonly { method: ExternalMethod }[], vouchers: number, all: readonly ExternalMethod[]) {
  const used = new Set(kept.map((tender) => tender.method));
  return all.filter((method) => used.has(method) || used.size + vouchers < MAX_TENDERS);
}

/**
 * What the next part may charge: the reviewed due less vouchers and taken parts. A recovery
 * child's amount was fixed by the server's balance, so a part declined there is retried as it was.
 */
export function stillToCharge(attempt: PaymentAttemptView | null, due: number) {
  if (!attempt) return due;
  const parts = collected(attempt.legs);
  if (attempt.status === "recovering") return parts.filter((leg) => leg.state === "declined").at(-1)?.amount ?? 0;
  return stillToCollect(attempt.due, funded(attempt), parts);
}

/** What vouchers and the payer's prepaid credit pay of the attempt, each as an amount. */
export function funded(attempt: Pick<PaymentAttemptView, "vouchers" | "credit">) {
  return attempt.credit ? [...attempt.vouchers, attempt.credit] : attempt.vouchers;
}

/** Paid funding takes a receipt row; goodwill applies as a discount. */
export function paidFundingRows({ vouchers, credit }: { vouchers: readonly { paid: number }[]; credit?: { paid: number } | null }) {
  return vouchers.filter((voucher) => voucher.paid > 0).length + Number((credit?.paid ?? 0) > 0);
}

/** The split's external parts, before or after the server captures the funding. */
export function externalTenderSlots(attempt: Pick<PaymentAttemptView, "vouchers" | "credit"> | null, paidCreditTender: boolean) {
  return MAX_TENDERS - (attempt ? paidFundingRows(attempt) : Number(paidCreditTender));
}

/** Rows payment counts stock for: products and packages (which may hold products). */
export const hasGoods = (view: OrderView) => view.lines.some((line) => line.kind === "product" || line.kind === "package");
