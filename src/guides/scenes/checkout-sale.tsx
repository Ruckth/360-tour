import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { lazy, Suspense } from "react";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { EMAIL, sampleBranch } from "../sample/resort";
import type { Scene } from "./scene";

// The receipt comes once something is on the order: the first screen does not wait for it.
const loadReceipt = () => import("@/components/checkout/ReceiptView").then(({ ReceiptView }) => ({ default: ReceiptView }));
const Receipt = lazy(loadReceipt);

type OrderView = NonNullable<FunctionReturnType<typeof api.pos.orders.getOrder>>;
type Attempt = FunctionReturnType<typeof api.pos.commands.armPaymentLeg.armPaymentLeg>["attempt"];
type Fake = Parameters<typeof createFakeConvex>;
type Switch = "vouchers" | "sessionPackages";

// Checkout reads the order from the page's address, so its ID has a real one's shape.
export const orderId = "gorder0000000000000000000000000a" as Id<"orders">, lineId = "gline" as Id<"orderLines">;
const tillId = "gtill" as Id<"tills">, attemptId = "gattempt" as Id<"paymentAttempts">;

/**
 * Checkout with nothing on the order and one thing on sale: it is added, paid in cash, and its receipt opens. `line` is
 * its row, and `paidLine` what paying adds to it; `issued` is what the guest gets.
 */
export function checkoutSale({ sells, price, vat, line: row, paidLine, customer = null, issued, reads, writes }: {
  sells: Switch; price: number; vat: number; line: object; paidLine?: object; customer?: object | null; issued: object[];
  reads: Fake[0]; writes: (added: () => { orderId: typeof orderId; lineId: typeof lineId }) => NonNullable<Fake[1]>;
}): Scene {
  const now = Date.now(), branch = sampleBranch();
  let added = false, attempt: Attempt | null = null, paid = false;
  const only = (on: Switch) => on === sells;

  // As the server sends an order with only this one item: what such a sale never fills stays out.
  const order = (): OrderView | null => added ? ({
    order: {
      _id: orderId, _creationTime: now, orderNumber: 1, title: "Order #1", status: paid ? "paid" : "draft", state: paid ? "paid" : "unpaid",
      createdAt: now, updatedAt: now, createdBy: EMAIL, creditBranchId: branch.id, currency: "THB", itemCount: 1, hasItems: true, revision: 1, total: price, due: paid ? 0 : price,
      ...(attempt && !paid ? { activeAttemptId: attemptId } : {}), ...(paid ? { receiptNumber: 1, paidAt: now, paidBy: EMAIL, paymentEffectiveAt: now } : {}),
    },
    lines: [{
      _id: lineId, _creationTime: now, orderId, qty: 1, unitPrice: price, catalogUnitPrice: price, net: price, currency: "THB", createdAt: now,
      refundedAmountSatang: 0, remainingRefundableSatang: 0, sourceIssue: null, stayCoupon: null, ...row, ...(paid ? paidLine : {}),
    }],
    links: [], source: null, sources: [], customer, receiptCustomer: customer, parentOrder: null, tripStay: null, ownStay: null, promotion: null, discarded: null,
    audit: [], corrections: [], refunds: [], posRefunds: [], refundHistoryTruncated: false, refundedAmountSatang: 0, fullyRefunded: false, sessionGuests: [],
    payments: paid ? [{ _id: "gpayment" as Id<"orderPayments">, _creationTime: now, orderId, method: "cash", amount: price, received: price, createdAt: now, effectiveAt: now, createdBy: EMAIL, idempotencyKey: "gsale" }] : [],
    paymentRecord: { correctionRevision: 0, customer: null, customerAmended: false, effectiveAt: paid ? now : null, tenders: paid ? [{ method: "cash", amount: price, received: price }] : [], tendersAmended: false, voidUnreceived: false },
    totals: { subtotal: price, discount: 0, coupon: 0, deposit: 0, total: price, due: paid ? 0 : price, vat },
    commerce: { editHistory: { targetType: "order", targetId: orderId }, handovers: [], returnedAmountSatang: 0, issuedBenefits: paid ? issued : [] },
    ...(attempt && !paid ? { paymentAttempt: { _id: attemptId, due: price, legs: attempt.legs, owner: EMAIL, ownerRevision: 0, status: "collecting", tillId, tillLabel: "Till 1", updatedAt: now, voucherAmount: 0 } } : {}),
  } as unknown as OrderView) : null;

  const client = createFakeConvex([
    answer(api.commerce.settings.getAccess)(() => ({
      settingsRevision: 1, branches: [{ branchId: branch.id, name: branch.name }], till: { tillId, retired: false },
      switches: { products: "off", vouchers: only("vouchers") ? "everyone" : "off", sessionPackages: only("sessionPackages") ? "everyone" : "off", mixedPackages: "off" },
      canSell: { products: false, vouchers: only("vouchers"), sessionPackages: only("sessionPackages"), mixedPackages: false, credit: false, memberships: false },
    })),
    answer(api.pos.catalog.stableCatalog)(() => ({ rooms: [], services: [], extras: [], stayAddOns: [], staff: [], sellerEnabled: false, viewerStaffId: null })),
    answer(api.pos.catalog.recentCatalogRanking)(() => []),
    answer(api.pos.displays.listDisplays)(() => ({ displays: [], driver: "none" })),
    answer(api.pos.orders.getOrder)(order),
    answer(api.pos.orders.listOpenOrders)(() => []),
    answer(api.pos.memberships.orderMembership)(() => null),
    answer(api.pos.staffApprovals.forOrder)(() => []),
    answer(api.pos.payDesk.stockFlags)(() => []),
    answer(api.pos.commands.resumePaymentAttempt.resumePaymentAttempt)(() => attempt && !paid ? { status: "resume", attempt, checkPrevious: null, due: price, giveBackLegs: [], orderRevision: 1 } : { status: "none" }),
    answer(api.commerce.history.staffPage)(() => []),
    ...reads,
  ], [
    write(api.pos.displays.releaseDisplay)(() => null),
    write(api.pos.commands.startPaymentAttempt.startPaymentAttempt)(({ legs, businessDate }) => {
      const started: Attempt = {
        attemptId, orderId, parentAttemptId: undefined, refusal: undefined, ownerDisplayName: undefined, status: "collecting", owner: EMAIL, ownerRevision: 0, tillId, tillLabel: "Till 1", notifyGuest: false, giveBackLegs: [],
        legs: legs.map(({ key, method, amount }) => ({ key, method, amount, state: "planned", checkPrevious: false })),
        reviewedRequest: { businessDate, customers: [], due: price, revision: 1, settingsRevision: 1, vouchers: [] },
      };
      attempt = started;
      return { status: "ready", replayed: false, attempt: started };
    }),
    write(api.pos.commands.armPaymentLeg.armPaymentLeg)(() => {
      const leg = { ...attempt!.legs[0]!, state: "instructed" as const, instructedAt: now, instructedTillId: tillId, instructedTab: undefined, instructedOwnerRevision: 0, tendered: undefined, stockHoldUntil: undefined };
      attempt = { ...attempt!, legs: [leg] };
      return { status: "instruct", attempt, leg };
    }),
    write(api.pos.commands.recordPaymentLeg.recordPaymentLeg)(({ received }) => {
      attempt = { ...attempt!, legs: attempt!.legs.map((leg) => ({ ...leg, state: "taken", received, change: 0 })) };
      return { status: "recorded", replayed: false, attempt };
    }),
    write(api.pos.commands.settleOrder.settlePaymentAttempt)(() => { paid = true; return { status: "settled", replayed: false, receiptNumber: 1 }; }),
    ...writes(() => { void loadReceipt(); added = true; return { orderId, lineId }; }),
  ]);
  return {
    client, role: "manager", start: "/admin/checkout",
    pages: { "/admin/checkout": <AdminCheckoutPage />, [`/admin/receipt/${orderId}`]: <Suspense fallback={null}><Receipt orderId={orderId} onNewSale={() => undefined} onOpenOrder={() => undefined} /></Suspense> },
  };
}
