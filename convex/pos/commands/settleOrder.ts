import { releaseCheckoutHolds } from '../../commerce/model';
import { markOrderChaseStale } from '../private/customerChaseQueue';
import { ConvexError, v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { settleStayTransferCheck } from '../../bookings/model';
import { syncAffiliateCredit } from '../../marketing/model';
import { assertVisitReturnAvailable } from '../../services/model';
import { effectiveTime } from '../../shared/bookingMoney';
import { orderLines } from '../private/orderLines';
import { isOpenOrder } from '../private/orderLinks';
import { assertTenders, roundMoney } from '../../shared/orderMath';
import { assertOrderStayAddOnsAllowed, tenderValidator } from '../private/orderModel';
import { assertNoPendingApprovals } from '../private/staffApprovalState';
import { assertCustomerReviewed } from '../private/customerModel';
import { closeSettledDirectPanel } from '../private/directPanels';
import { checkPaymentTotals, isCommerceLine } from '../private/paymentReview';
import { assertCatalogueCollection } from '../private/catalogueCollection';
import { paymentEvidence } from '../private/paymentRecovery';
import { preflightAttempt } from '../private/attemptPreflight';
import { settleOrderTransferCheck } from '../private/onlinePaymentRecovery';
import { reviewedStock, stockCheck, writeCommercePayment } from '../private/paymentCommerce';
import {
  assertActiveAttempt, attemptForOwner, attemptOwnerArgs, checkoutPaymentSettings, externalTenders,
  needsPaymentCheck, paymentError, paymentRefusal,
} from '../private/paymentAttempt';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { assertDirectPaymentAdmission } from '../../commerce/model';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import type { Doc } from '../../_generated/dataModel';
import { fundedAmounts } from '../private/creditSpend';
import { assertNoOnlinePayment } from '../private/orderPaymentClaim';
import { writeOrderPayment } from '../private/finalizeOrderPayment';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder } from '../private/checkoutAccess';
import { closedOrderMessage, orderAllows } from '../private/orderStates';

/**
 * Pays the order. `idempotencyKey` identifies one payment attempt: retrying it after a dropped
 * connection returns the first result instead of charging twice. `expectedDue` and
 * `expectedRevision` are what staff reviewed; if the order changed since (items, prices or its
 * customer), nothing is written.
 *
 * `effectiveAt` is the business date the money was received (default now; any past date, never the
 * future). It is kept on the payments, on each stay's payment record and on each appointment's
 * `paidAt`; the receipt's issue time (`paidAt` on the order) is always now. `notifyGuest` decides
 * whether a charged stay's confirmation is emailed (default: not for stays that started before
 * today). `expectedCustomerRevision` is the linked customer's profile revision staff reviewed
 * (customers.ts assertCustomerReviewed); it refuses a payment reviewed before a profile correction
 * or merge, and is required whenever the order has a customer.
 *
 * During the payments rollout pause only a registered direct panel (`tillId` + `panelKey`) may
 * still settle. Clients without a registration can use direct settlement before the pause.
 */
export const settleOrder = staffMutation({
  capability: 'checkout',
	args: {
		orderId: v.id('orders'), idempotencyKey: v.string(), expectedDue: v.number(), expectedRevision: v.number(), tenders: v.array(tenderValidator),
		effectiveAt: v.optional(v.number()),
		notifyGuest: v.optional(v.boolean()),
		expectedCustomerRevision: v.optional(v.number()),
		// The direct panel's registration (commerce/paymentCutover openDirectPanel); required while checkout is paused.
		tillId: v.optional(v.id('tills')),
		panelKey: v.optional(v.string()),
		// The panel's device and tab: a registration belongs to one till and tab.
		deviceKey: v.optional(v.string()),
		tabKey: v.optional(v.string())
	},
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		const key = args.idempotencyKey.trim();
		if (key.length < 8 || key.length > 100) throw new ConvexError('Invalid payment attempt');
		const order = await ctx.db.get(args.orderId);
		if (!order || !canAccessCheckoutOrderBranch(admin, order)) throw new ConvexError('Order not found');
		const inScope = canReadCheckoutOrder(admin, order);
		// The original direct cashier can recover a lost acknowledgement for a backdated sale.
		if (!isOpenOrder(order) && order.vatVersion !== 2 && order.settleKey === key && order.receiptNumber !== undefined &&
			(inScope || order.paidBy === admin.email)) {
			return { receiptNumber: order.receiptNumber, replayed: true };
		}
		if (!inScope) throw new ConvexError('Order not found');
		if (!orderAllows('pay', order.status)) throw new ConvexError(closedOrderMessage(order.status));
    assertNoOnlinePayment(order);
    const settings = await checkoutPaymentSettings(ctx);
    if (settings.paymentsMode === 'attempts') paymentError('attempt_required', 'Reload checkout before taking payment.');
    const panel = await assertDirectPaymentAdmission(ctx, {
      orderId: order._id, actor: admin.tokenIdentifier, tillId: args.tillId, panelKey: args.panelKey, deviceKey: args.deviceKey, tabKey: args.tabKey,
      payment: { revision: args.expectedRevision, due: roundMoney(args.expectedDue), tenders: args.tenders.map(({ method, amount }) => ({ method, amount })) },
    }, settings);
    await assertNoPendingApprovals(ctx, order._id);
    const lines = await orderLines(ctx, order._id);
    if (!lines.length) throw new ConvexError('Add an item first');
    if (lines.some(isCommerceLine)) paymentError('sale_disabled', 'Commerce rows require the new payments panel.');
    if (!panel.catalogueInstructed) await assertCatalogueCollection(ctx, lines);
    const totals = await checkPaymentTotals(ctx, order, lines, { revision: args.expectedRevision, due: roundMoney(args.expectedDue) }, false);
    await assertOrderStayAddOnsAllowed(ctx, order, lines);
    assertTenders(args.tenders, totals.due);
    const customer = order.customerId ? await ctx.db.get(order.customerId) : null;
    if (order.customerId) {
      assertCustomerReviewed(customer, args.expectedCustomerRevision);
    }
    const appointments = new Map<Doc<'appointments'>['_id'], Promise<Doc<'appointments'> | null>>();
    const appointment = (id: Doc<'appointments'>['_id']) => {
      if (!appointments.has(id)) appointments.set(id, ctx.db.get(id));
      return appointments.get(id)!;
    };
    for (const line of lines) if (line.appointmentId) assertVisitReturnAvailable(await appointment(line.appointmentId)); // W2B visit return guard (direct settlement).
    const now = Date.now();
    const effectiveAt = effectiveTime(args.effectiveAt, now);
    const cart = { lines, totals, customer, appointment };
    const result = await writeOrderPayment(ctx, order, cart, args.tenders, admin, {
      key, now, effectiveAt, notifyGuest: args.notifyGuest ?? panel.notifyGuest, settledRevision: args.expectedRevision,
      defaultSeller: { tokenIdentifier: admin.tokenIdentifier },
    });
    await closeSettledDirectPanel(ctx, order._id, panel.owner, panel.till, args.panelKey);
    return result;
  }
});

/**
 * The verified legs, customer review and date all come from the durable attempt. `notifyGuest` is the
 * cashier's booking confirmation choice at this payment, as on the direct panel (settleOrder); without
 * it, the choice stored on the attempt (setPaymentEmailChoice) survives a reload or a handover.
 */
export const settlePaymentAttempt = staffMutation({
  capability: 'checkout',
  // stockInHand is accepted and ignored: an older till may still send it; Warn needs stockReview.
  args: { ...attemptOwnerArgs, stockInHand: v.optional(v.boolean()), stockReview: v.optional(reviewedStock), notifyGuest: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    let prepared;
    try {
      const { attempt, order } = await attemptForOwner(ctx, ctx.staff, args);
      const { receiptNumber } = order;
      if (attempt.status === 'settled' && receiptNumber !== undefined && order.settleKey === attempt.key) {
        return { status: 'settled' as const, receiptNumber, replayed: true };
      }
      assertActiveAttempt(order, attempt);
      if (attempt.status === 'refused' && attempt.refusal) return { status: 'refused' as const, ...attempt.refusal };
      if (attempt.legs.some(needsPaymentCheck) || attempt.resolution?.giveBackLegs.some(needsPaymentCheck)) paymentError('check_previous', 'Check the previous payment first.');
      if (attempt.legs.some(leg => leg.state === 'planned')) paymentError('payment_incomplete', 'Finish recording the payment first.');
      if (attempt.status !== 'collecting' && attempt.status !== 'recovering') paymentError('attempt_not_collecting', 'Review this payment again.');

      const settings = await checkoutPaymentSettings(ctx);
      const now = Date.now();
      const businessDate = attempt.reviewedRequest.businessDate;
      const effectiveAt = effectiveTime(businessDate === resortTodayIso(now) ? now : resortMidnight(businessDate), now);
      try {
        const tenders = attempt.parentAttemptId ? (await paymentEvidence(ctx, attempt)).kept :
          externalTenders(attempt.legs.filter(leg => leg.state === 'taken'));
        if (tenders.reduce((sum, tender) => sum + tender.amount, 0) + fundedAmounts(attempt.reviewedRequest).reduce((sum, voucher) => sum + voucher.paid + voucher.goodwill, 0) !== attempt.reviewedRequest.due) {
          paymentError('payment_incomplete', 'Finish recording the payment first.');
        }
        const checks = await preflightAttempt(ctx, order, attempt, settings, ctx.staff, tenders, now, false, undefined, tenders.length > 0);
        for (const line of checks.cart.lines) if (line.appointmentId) assertVisitReturnAvailable(await checks.cart.appointment(line.appointmentId)); // W2B visit return guard (attempt settlement).
        const { confirmed, reviewed } = stockCheck(checks.sale, args.stockReview, ctx.staff.email, now);
        if (!tenders.length && !confirmed) {
          return { status: 'confirm_stock' as const, shortages: checks.sale.stockShortages };
        }
        if (readBudget(ctx).documents > 4000) paymentError('pay_room_first', 'Split this order into smaller payments.');
        prepared = { ...checks, attempt, order, effectiveAt, now, reviewed };
      } catch (error) {
        if (!(error instanceof ConvexError)) throw error;
        const refusal = paymentRefusal(error);
        const { status, ...stored } = refusal;
        reserveWrites(ctx, 1);
        await ctx.db.patch(attempt._id, { status, refusal: stored, updatedAt: now });
        await markOrderChaseStale(ctx, order);
        return refusal;
      }
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return paymentRefusal(error);
    }

    const { attempt, order, cart, sale, effectiveAt, now, reviewed } = prepared;
    // The tick taken now (a sale with nothing to collect), else the one stored when a part was armed.
    const stockReview = reviewed ?? attempt.stockReview;
    const result = await writeOrderPayment(ctx, order, cart, sale.payments, ctx.staff, {
      key: attempt.key, now, effectiveAt, notifyGuest: args.notifyGuest ?? attempt.notifyGuest, paidShares: sale.snapshots.map(snapshot => snapshot.paidShare), vatBases: sale.snapshots.map(snapshot=>snapshot.vatBase),
      defaultSeller: { tokenIdentifier: ctx.staff.tokenIdentifier },
    });
    await writeCommercePayment(ctx, sale, ctx.staff.email, now, { attemptId: attempt._id, review: stockReview });
    await releaseCheckoutHolds(ctx, order._id, ctx.staff.email);
    await syncAffiliateCredit(ctx, { orderId: order._id }, ctx.staff.email);
    reserveWrites(ctx, 1);
    await ctx.db.patch(attempt._id, { status: 'settled', updatedAt: now, ...(reviewed ? { stockReview: reviewed } : {}) });
    return { status: 'settled' as const, ...result };
  },
});

/**
 * Staff "Money found" for a guest bank transfer check (bookings/transferChecks.ts). A stay's check
 * posts straight to the stay's own payments (bookings settleStayTransferCheck); a bill's check posts
 * through the online attempt's finishing step, which issues the till receipt (W1b-2). Each rechecks
 * the check, bank credit, deadline and competing payments in this one transaction, so one credit
 * never pays twice. Retrying with the same credit replays the first result.
 */
export const settleTransferCheck = staffMutation({
  capability: 'checkout',
  args: {
    checkId: v.id('guestTransferChecks'), expectedBookingRevision: v.number(), amountMinor: v.number(),
    creditReference: v.string(), receivedAt: v.number(), note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const target = await ctx.db.get(args.checkId);
    if (target?.orderId && !target.bookingId) return await settleOrderTransferCheck(ctx, ctx.staff, args);
    const { replayed } = await settleStayTransferCheck(ctx, ctx.staff, args);
    return { status: 'confirmed' as const, orderId: null, receiptNumber: null, replayed };
  },
});
