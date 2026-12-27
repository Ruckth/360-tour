import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { lazy, Suspense } from "react";
import AdminCheckoutPage from "@/components/checkout/AdminCheckoutPage";
import { voucherCodeMask } from "convex/shared/voucherCode";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { DAY, EMAIL, sampleBranch } from "../sample/resort";
import type { SceneMaker } from "./scene";

// The receipt comes once something is on the order: the first screen does not wait for it.
const loadReceipt = () => import("@/components/checkout/ReceiptView").then(({ ReceiptView }) => ({ default: ReceiptView }));
const Receipt = lazy(loadReceipt);

/** Checkout with nothing on the order and one voucher on sale: it is sold, paid in cash, and its gift slip opens. */
type OrderView = NonNullable<FunctionReturnType<typeof api.pos.orders.getOrder>>;
type Attempt = FunctionReturnType<typeof api.pos.commands.armPaymentLeg.armPaymentLeg>["attempt"];

// Checkout reads the order from the page's address, so its ID has a real one's shape.
const orderId = "gorder0000000000000000000000000a" as Id<"orders">, lineId = "gline" as Id<"orderLines">, voucherId = "gvoucher" as Id<"vouchers">;
const templateId = "gtemplate" as Id<"voucherTemplates">, tillId = "gtill" as Id<"tills">, attemptId = "gattempt" as Id<"paymentAttempts">;
const PRICE = 200_000, DAYS = 365, CODE = "GV-7KQM-Q9XD";

export const checkoutVoucher: SceneMaker = () => {
  const now = Date.now(), branch = sampleBranch(), expiresAt = now + DAYS * DAY;
  let line: OrderView["lines"][number] | null = null, attempt: Attempt | null = null, paid = false;

  // As the server sends an order with only this one item: what a voucher sale never fills stays out.
  const order = (): OrderView | null => line && ({
    order: {
      _id: orderId, _creationTime: now, orderNumber: 1, title: "Order #1", status: paid ? "paid" : "draft", state: paid ? "paid" : "unpaid",
      createdAt: now, updatedAt: now, createdBy: EMAIL, creditBranchId: branch.id, currency: "THB", itemCount: 1, hasItems: true, revision: 1, total: PRICE, due: paid ? 0 : PRICE,
      ...(attempt && !paid ? { activeAttemptId: attemptId } : {}), ...(paid ? { receiptNumber: 1, paidAt: now, paidBy: EMAIL, paymentEffectiveAt: now } : {}),
    },
    lines: [line], links: [], source: null, sources: [], customer: null, receiptCustomer: null, parentOrder: null, tripStay: null, promotion: null, discarded: null,
    audit: [], corrections: [], refunds: [], posRefunds: [], refundHistoryTruncated: false, refundedAmountSatang: 0, fullyRefunded: false,
    payments: paid ? [{ _id: "gpayment" as Id<"orderPayments">, _creationTime: now, orderId, method: "cash", amount: PRICE, received: PRICE, createdAt: now, effectiveAt: now, createdBy: EMAIL, idempotencyKey: "gsale" }] : [],
    paymentRecord: { correctionRevision: 0, customer: null, customerAmended: false, effectiveAt: paid ? now : null, tenders: paid ? [{ method: "cash", amount: PRICE, received: PRICE }] : [], tendersAmended: false, voidUnreceived: false },
    totals: { subtotal: PRICE, discount: 0, coupon: 0, deposit: 0, total: PRICE, due: paid ? 0 : PRICE, vat: 0 },
    commerce: {
      editHistory: { targetType: "order", targetId: orderId }, handovers: [], returnedAmountSatang: 0,
      issuedBenefits: paid ? [{ lineId, contentKey: "voucher", codeMask: voucherCodeMask(CODE), issuedExpiresAt: expiresAt, editHistory: { targetType: "voucher", targetId: voucherId } }] : [],
    },
    ...(attempt && !paid ? { paymentAttempt: { _id: attemptId, due: PRICE, legs: attempt.legs, owner: EMAIL, ownerRevision: 0, status: "collecting", tillId, tillLabel: "Till 1", updatedAt: now, voucherAmount: 0 } } : {}),
  } as unknown as OrderView);

  const client = createFakeConvex([
    answer(api.commerce.settings.getAccess)(() => ({
      settingsRevision: 1, branches: [{ branchId: branch.id, name: branch.name }], till: { tillId, retired: false },
      switches: { products: "off", vouchers: "everyone", sessionPackages: "off", mixedPackages: "off" },
      canSell: { products: false, vouchers: true, sessionPackages: false, mixedPackages: false, credit: false, memberships: false },
    })),
    answer(api.pos.catalog.stableCatalog)(() => ({ rooms: [], services: [], extras: [], stayAddOns: [], staff: [], sellerEnabled: false, viewerStaffId: null })),
    answer(api.pos.catalog.recentCatalogRanking)(() => []),
    answer(api.commerce.vouchers.forSale)(() => ({ defaultDays: DAYS, products: [{ templateId, name: "Spa gift", amount: PRICE, days: DAYS }] })),
    answer(api.pos.displays.listDisplays)(() => ({ displays: [], driver: "none" })),
    answer(api.pos.orders.getOrder)(order),
    answer(api.pos.orders.listOpenOrders)(() => []),
    answer(api.pos.memberships.orderMembership)(() => null),
    answer(api.pos.staffApprovals.forOrder)(() => []),
    answer(api.pos.vouchers.onOrder)(() => ({ offered: true, max: 2, block: "sellsVoucherValue", vouchers: [] })),
    answer(api.pos.payDesk.stockFlags)(() => []),
    answer(api.pos.commands.resumePaymentAttempt.resumePaymentAttempt)(() => attempt && !paid ? { status: "resume", attempt, checkPrevious: null, due: PRICE, giveBackLegs: [], orderRevision: 1 } : { status: "none" }),
    answer(api.pos.vouchers.detail)(() => ({
      voucherId, revision: 0, state: "active", maskedCode: voucherCodeMask(CODE), faceValue: PRICE, paid: PRICE, goodwill: 0, lost: 0, expiresAt, soldAt: now,
      name: null, guest: null, branchName: branch.name, slip: true, edits: [],
    })),
    answer(api.commerce.history.staffPage)(() => []),
  ], [
    write(api.pos.displays.releaseDisplay)(() => null),
    write(api.pos.vouchers.addToOrder)(() => {
      void loadReceipt();
      line = {
        _id: lineId, _creationTime: now, orderId, kind: "voucher", name: "Gift voucher", detail: "Spa gift", qty: 1, unitPrice: PRICE, catalogUnitPrice: PRICE, net: PRICE, currency: "THB", createdAt: now,
        voucherSale: { templateId, validityDays: DAYS }, refundedAmountSatang: 0, remainingRefundableSatang: 0, sourceIssue: null, stayCoupon: null,
      } as OrderView["lines"][number];
      return { orderId, lineId };
    }),
    write(api.pos.commands.startPaymentAttempt.startPaymentAttempt)(({ legs, businessDate }) => {
      const started: Attempt = {
        attemptId, orderId, parentAttemptId: undefined, refusal: undefined, ownerDisplayName: undefined, status: "collecting", owner: EMAIL, ownerRevision: 0, tillId, tillLabel: "Till 1", notifyGuest: false, giveBackLegs: [],
        legs: legs.map(({ key, method, amount }) => ({ key, method, amount, state: "planned", checkPrevious: false })),
        reviewedRequest: { businessDate, customers: [], due: PRICE, revision: 1, settingsRevision: 1, vouchers: [] },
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
    write(api.pos.vouchers.openSlip)(() => ({ businessName: "Auralis Cove Retreat", code: CODE, amount: PRICE, expiresAt, name: null, branchName: branch.name })),
  ]);
  return {
    client, role: "manager", start: "/admin/checkout",
    pages: { "/admin/checkout": <AdminCheckoutPage />, [`/admin/receipt/${orderId}`]: <Suspense fallback={null}><Receipt orderId={orderId} onNewSale={() => undefined} onOpenOrder={() => undefined} /></Suspense> },
  };
};
