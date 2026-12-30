import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { MAX_TENDERS } from "convex/shared/orderMath";
import { refusalFromData } from "./commerce-refusals";
import type { CommerceRefusal, OrderId, PayActions, PayRefusal, PaymentAttemptView, PaymentLeg, RecoveryPreview } from "./types";
import { paidFundingRows } from "./pay-desk-rules";
import { serverTillId, tillId } from "./pay-desk";
import { claimTabKey } from "./pay-desk-tab";

export { currentTab, subscribeTab } from "./pay-desk-tab";
import type { AttemptCalls, Fns, tillLoad } from "./pay-desk-backend";

/*
 * The attempt flow over the settle lane's commands (convex/pos/commands), loaded once a till can take
 * payment (or a recovery or reload screen shows). The server answers refusals as values; here they become thrown CommerceRefusals, or
 * ServerRefusals with the server's own words, so the panel handles every refusal in one place.
 */

type ServerAttempt = Extract<FunctionReturnType<Fns["start"]>, { status: "ready" }>["attempt"];
type ServerLeg = ServerAttempt["legs"][number];
type Refused = { status: "refused"; code: string; message: string };

const leg = (direction: PaymentLeg["direction"]) => (row: ServerLeg): PaymentLeg => ({
  key: row.key, direction, method: row.method, amount: row.amount, state: row.state,
  tendered: row.tendered, received: row.received ?? null, change: row.change ?? null, reference: row.reference ?? null, instructedAt: row.instructedAt ?? null,
  checkPrevious: row.checkPrevious, stockHoldUntil: row.stockHoldUntil,
});

/** The server's codes that have a CommerceRefusal of their own. */
const KNOWN: Record<string, (message: string) => CommerceRefusal> = {
  payment_handed_over: () => ({ code: "PAYMENT_HANDED_OVER" }),
  payment_limit: () => ({ code: "PAYMENT_ROWS_LIMIT", max: MAX_TENDERS }),
  voucher_limit: () => ({ code: "VOUCHER_LIMIT", max: 2 }),
  payment_key_conflict: () => ({ code: "KEY_CONFLICT" }),
};

const couponProblem = (code: string, args?: Record<string, string | number>) =>
  code === "coupon_changed" ? { couponProblem: code } : code === "coupon_unavailable" && typeof args?.problem === "string" ? { couponProblem: args.problem } : {};

/** A stored or returned refusal in the client's terms. */
export function payRefusal({ code, message, ...rest }: { code: string; message: string; args?: Record<string, string | number> }): PayRefusal {
  return refusalFromData({ code, ...rest }) ?? KNOWN[code]?.(message) ?? { code: "SERVER", reason: code, message, ...couponProblem(code, rest.args) };
}

function refuse(result: Refused): never {
  throw new ConvexError(payRefusal(result));
}

/**
 * The till's name for staff ("Front desk iPad"), once the server sends one with the attempt; ""
 * until then, and the screen says "another till".
 */
export const tillLabelOf = (row: object) => ("tillLabel" in row && typeof row.tillLabel === "string" ? row.tillLabel : "");

/** Who holds the payment, as another till reads it: their sign-in name, else from their email. */
const ownerName = (row: { owner?: string; ownerDisplayName?: string }) => row.ownerDisplayName || staffLabel(row.owner ?? "");

export function attemptView(attempt: ServerAttempt): PaymentAttemptView {
  return {
    attemptId: attempt.attemptId, orderId: attempt.orderId, status: attempt.status, ownerRevision: attempt.ownerRevision,
    tillLabel: tillLabelOf(attempt), staffName: ownerName(attempt), mine: true, due: attempt.reviewedRequest.due,
    legs: [...attempt.legs.map(leg("collect")), ...attempt.giveBackLegs.map(leg("giveBack"))],
    vouchers: attempt.reviewedRequest.vouchers.map((voucher) => ({ ...voucher, maskedCode: "" })),
    ...(attempt.reviewedRequest.credit ? { credit: attempt.reviewedRequest.credit } : {}),
    refusal: attempt.refusal ? payRefusal(attempt.refusal) : null,
    recovery: null,
    startedAt: Math.min(...attempt.legs.map((row) => row.instructedAt ?? Infinity), Date.now()),
    notifyGuest: attempt.notifyGuest,
  };
}

/** "ploy@resort.example" → "Ploy": who is taking the payment, as the other till reads it. */
export const staffLabel = (email: string) => email ? email.split("@")[0].replace(/^./, (c) => c.toUpperCase()) : "";

const NEXT = { collect: "collect", finish: "finish", give_back: "giveBack", swap_or_give_back: "swapOrGiveBack" } as const;

type ConfirmStock = Extract<FunctionReturnType<Fns["arm"]>, { status: "confirm_stock" }>;
const stockQuestion = ({ shortages }: ConfirmStock): PayRefusal => {
  const [first] = shortages;
  return { code: "STOCK_CONFIRM_NEEDED", variantId: first.variantId, variantLabel: first.label, onHand: first.onHand, quantity: first.quantity, shortages };
};

/** Only "instruct" is a fresh instruction; "check_previous" means another call armed a part first. */
function armAnswer(result: FunctionReturnType<Fns["arm"]>): Awaited<ReturnType<PayActions["armLeg"]>> | { refusal: PayRefusal } {
  if (result.status === "refused") return { refusal: payRefusal(result) };
  if (result.status === "confirm_stock") return { refusal: stockQuestion(result) };
  if (result.status === "tendered") throw new Error("Unexpected cash tender update");
  return { attempt: attemptView(result.attempt), instructed: result.status === "instruct" };
}

function settleAnswer(orderId: OrderId, result: Exclude<FunctionReturnType<Fns["settle"]>, ConfirmStock>): Awaited<ReturnType<PayActions["settleAttempt"]>> {
  return result.status === "settled" ? { status: "settled", orderId, receiptNumber: result.receiptNumber } : { status: "refused", refusal: payRefusal(result) };
}

function startAnswer(result: FunctionReturnType<Fns["start"]>): PaymentAttemptView {
  if (result.status === "refused") refuse(result);
  if (result.status === "in_progress_elsewhere") refuse({ status: "refused", code: "in_progress_elsewhere", message: `Payment in progress on ${tillLabelOf(result) || "another till"} · ${ownerName(result)}` });
  return attemptView(result.attempt);
}

/** The attempt commands, each refusal thrown in the client's terms. */
export function payActions(call: AttemptCalls, readTillLoad: typeof tillLoad): PayActions {
  const till = tillId;
  // Every owner command names this till and this tab; another tab of the same browser is another operator.
  const owner = async (ref: { attemptId: Id<"paymentAttempts">; ownerRevision: number }) =>
    ({ attemptId: ref.attemptId, ownerRevision: ref.ownerRevision, tillId: till(), tabKey: await claimTabKey() });
  const review = (args: { orderRevision: number; customers: { customerId: Id<"customers">; revision: number }[]; vouchers: { voucherId: Id<"vouchers">; paid: number; goodwill: number }[] }) =>
    ({ expectedRevision: args.orderRevision, customers: args.customers, vouchers: args.vouchers });
  const startArgs = async ({ clientKey, orderId, orderRevision, due, businessDate, customers, legs, vouchers, credit }: Parameters<PayActions["startAttempt"]>[0]) =>
    ({ orderId, tillId: till(), tabKey: await claimTabKey(), clientKey, expectedRevision: orderRevision, expectedDue: due, businessDate, customers, legs, vouchers, ...(credit ? { credit } : {}), ...readTillLoad() });
  const recordArgs = async ({ legKey, direction, outcome, received, reference, ...ref }: Parameters<PayActions["recordLeg"]>[0]) => ({
    ...await owner(ref), legKey, kind: direction === "giveBack" ? "give_back" as const : "collection" as const,
    outcome: outcome === "notTaken" ? "declined" as const : outcome, received, reference,
  });
  const recordAnswer = (result: FunctionReturnType<Fns["record"]>) => {
    if (result.status === "refused") refuse(result);
    return attemptView(result.attempt);
  };
  return {
    async startAttempt(quote) {
      return startAnswer(await call.start(await startArgs(quote)));
    },
    async startAndArm({ legKey, stockReview, ...quote }) {
      const args = await startArgs(quote);
      let both;
      try {
        both = await call.startAndArm({ ...args, legKey, stockReview });
      } catch {
        // Nothing of it was saved, or its answer was lost. The key is the same, so this start is the first or the one it made.
        return { attempt: startAnswer(await call.start(args)), armed: null };
      }
      return { attempt: startAnswer(both.started), armed: both.armed && armAnswer(both.armed) };
    },
    async changePlan({ legs, ...ref }) {
      const result = await call.change({ ...await owner(ref), legs });
      if (result.status === "refused") refuse(result);
      return attemptView(result.attempt);
    },
    async armLeg({ legKey, stockReview, tendered, ...ref }) {
      const armed = armAnswer(await call.arm({ ...await owner(ref), ...readTillLoad(), legKey, stockReview, tendered }));
      if ("refusal" in armed) throw new ConvexError(armed.refusal);
      return armed;
    },
    async saveCashTendered({ legKey, tendered, ...ref }) {
      const result = await call.arm({ ...await owner(ref), ...readTillLoad(), legKey, tendered, updateTendered: true });
      if (result.status === "refused") refuse(result);
    },
    async recordLeg(part) {
      return recordAnswer(await call.record(await recordArgs(part)));
    },
    async settleAttempt({ orderId, stockReview, notifyGuest, ...ref }) {
      const result = await call.settle({ ...await owner(ref), stockReview, ...(notifyGuest === undefined ? {} : { notifyGuest }) });
      if (result.status === "confirm_stock") throw new ConvexError(stockQuestion(result));
      return settleAnswer(orderId, result);
    },
    async recordAndSettle({ orderId, stockReview, notifyGuest, ...part }) {
      const args = await recordArgs(part);
      let both;
      try {
        both = await call.recordAndSettle({ ...args, stockReview, ...(notifyGuest === undefined ? {} : { notifyGuest }) });
      } catch {
        // Nothing of it was saved, or its answer was lost: what the guest paid goes on record first, whatever the sale needs.
        recordAnswer(await call.record(args));
        return null;
      }
      recordAnswer(both.recorded);
      return both.settled && both.settled.status !== "confirm_stock" ? settleAnswer(orderId, both.settled) : null;
    },
    async setEmailChoice({ notifyGuest, ...ref }) {
      const result = await call.emailChoice({ ...await owner(ref), notifyGuest });
      if (result.status === "refused") refuse(result);
    },
    async cancelAttempt(ref) {
      const result = await call.cancel(await owner(ref));
      if (result.status === "refused") refuse(result);
      return null;
    },
    async previewRecovery({ attemptId, ownerRevision, ...rest }): Promise<RecoveryPreview> {
      const result = await call.preview({ ...await owner({ attemptId, ownerRevision }), ...review(rest) });
      if (result.status === "refused") refuse(result);
      return {
        kept: result.kept.map(({ method, amount }) => ({ method, amount })),
        paidFundingRows: paidFundingRows(result),
        balance: result.balance, next: NEXT[result.next], refusal: result.refusal ? payRefusal(result.refusal) : null,
      };
    },
    async recover(args) {
      const mine = await owner(args);
      const base = { ...mine, ...review(args) };
      if (args.action === "swap") {
        const result = await call.swap({ ...mine, expectedRevision: args.orderRevision });
        if (result.status === "refused") refuse(result);
        return { child: null, instructed: false };
      }
      if (args.action === "giveBack") {
        const result = await call.giveBack({ ...base, ...readTillLoad(), leg: args.leg, cancelSale: args.cancelSale });
        if (result.status === "refused") refuse(result);
        return { child: null, instructed: result.status === "instruct" };
      }
      const result = await call.startRecovery({ ...base, clientKey: args.clientKey, legs: args.action === "collectRest" ? args.legs : [] });
      if (result.status === "refused") refuse(result);
      return { child: attemptView(result.attempt), instructed: false };
    },
    async handOver({ nextTillId, ...ref }) {
      const result = await call.release({ ...await owner(ref), nextTillId });
      if (result.status === "refused") refuse(result);
    },
    async takeOver({ orderId, ownerRevision, stoppedPreviousOperator }) {
      const result = await call.takeOver({ orderId, tillId: till(), tabKey: await claimTabKey(), ...readTillLoad(), expectedOwnerRevision: ownerRevision, stoppedPreviousOperator });
      if (result.status === "refused") refuse(result);
      return attemptView(result.attempt);
    },
    async payRoomFirst({ clientKey, orderId, orderRevision }) {
      const result = await call.split({ orderId, expectedRevision: orderRevision, clientKey });
      if (result.status === "refused") refuse(result);
      return { roomOrderId: result.roomOrderId, shopOrderId: result.shopOrderId };
    },
  };
}

/** The resume query's answer as the panel reads it: this tab's attempt, another's, or none. */
export function attemptReading(result: FunctionReturnType<typeof api.pos.commands.resumePaymentAttempt.resumePaymentAttempt>, orderId: OrderId, activeAttemptId: Id<"paymentAttempts"> | undefined): PaymentAttemptView | null {
  if (result.status === "resume") return attemptView(result.attempt);
  if (result.status !== "in_progress_elsewhere" || !activeAttemptId) return null;
  // Handed over: nobody owns it until the chosen till accepts.
  const handedOverTo = result.owner ? null : { label: tillLabelOf(result), here: result.tillId === serverTillId() };
  return {
    attemptId: activeAttemptId, orderId, status: "collecting", ownerRevision: result.ownerRevision,
    tillLabel: tillLabelOf(result), staffName: ownerName(result), mine: false, due: 0, legs: [], vouchers: [],
    refusal: null, recovery: null, startedAt: 0, handedOverTo,
  };
}
