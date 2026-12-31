import { everyPartTaken, MAX_TENDERS, stillToCollect } from "convex/shared/orderMath";
import { resortTodayIso } from "convex/shared/time";
import type { CustomerId, ExternalMethod, OrderView, PaymentAttemptView, PaymentLeg, ReviewedCustomer } from "./types";

/*
 * The attempt flow's rules, kept out of the components so they can be read and tested on their
 * own. The server is the authority for every one of them; these only decide what the screen offers.
 */

/** The Bangkok business date for a payment received now. */
export const todayBusinessDate = () => resortTodayIso(Date.now());

/** The reviewed customers: the payer, and the guests of visits a package session pays for, each once. */
export function reviewedCustomers(view: OrderView): ReviewedCustomer[] {
  const customer = view.customer;
  const reviewed = new Map<CustomerId, number>((view.sessionGuests ?? []).map(({ customerId, revision }) => [customerId, revision]));
  if (customer && "revision" in customer && !("mergedInto" in customer && customer.mergedInto)) reviewed.set(customer._id, customer.revision ?? 0);
  return [...reviewed].map(([customerId, revision]) => ({ customerId, revision }));
}

/** "÷2" and "÷3": whole satang each, the last part taking what is left over. */
export const equalParts = (due: number, count: number) => {
  const each = Math.floor(due / count);
  return Array.from({ length: count }, (_, index) => (index === count - 1 ? due - each * (count - 1) : each));
};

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
  // A recovery child settles what the chain kept plus its own parts, all of which must be taken.
  const all = everyPartTaken({ recovering: attempt.status === "recovering", due: attempt.due, vouchers: funded(attempt), legs: collected(attempt.legs) });
  return { kind: all ? "settle" : "plan" };
}

/** Whether taking this part is the last thing before the sale is saved. */
export function isLastPart(attempt: PaymentAttemptView, leg: PaymentLeg) {
  const taken = attempt.legs.map((part) => (part.direction === leg.direction && part.key === leg.key ? { ...part, state: "taken" as const } : part));
  return leg.direction === "collect" && deskStep({ ...attempt, legs: taken }, new Set()).kind === "settle";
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

/** The split's external parts beside the vouchers and credit: as chosen on the order, then as the server captured them. */
export const externalTenderSlots = (funding: Parameters<typeof paidFundingRows>[0]) => MAX_TENDERS - paidFundingRows(funding);

/** Rows payment counts stock for: products and packages (which may hold products). */
export const hasGoods = (view: OrderView) => view.lines.some((line) => line.kind === "product" || line.kind === "package");
