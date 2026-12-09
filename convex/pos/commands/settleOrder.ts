import { releaseCheckoutHolds } from '../../commerce/model';
import { markOrderChaseStale } from '../private/customerChaseQueue';
import { ConvexError, v } from 'convex/values';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder, staffMutation, type StaffActor } from '../../auth/model';
import { completeTransferSettlement, markBookingPaid, prepareTransferSettlement } from '../../bookings/model';
import { captureAffiliateSnapshot, syncAffiliateCredit } from '../../marketing/model';
import { assertVisitReturnAvailable, recordAppointmentChange } from '../../services/model';
import { serviceReceiptShares } from '../../shared/serviceVat';
import { effectiveTime } from '../../shared/bookingMoney';
import { consumeOrderCoupon } from '../../marketing/model';
import { DISCARDED_ORDER } from '../private/orderLifecycle';
import { orderLines } from '../private/orderLines';
import { RECEIPT_COUNTER, nextCounter } from '../private/orderLinks';
import { isOpenOrder } from '../private/orderLinks';
import { assertTenders, lineNet, roundMoney, type Tender } from '../../shared/orderMath';
import { appendRecordHistory } from '../../settings/model';
import { assertOrderCouponAdmitted, isSourceRow, sourceIssue, tenderValidator } from '../private/orderModel';
import { assertNoPendingApprovals } from '../private/staffApprovalState';
import { assertCustomerReviewed, CUSTOMER_POS_INTEGRATION_ENABLED } from '../private/customerModel';
import { markCustomerValueStale } from '../private/customerValueQueue';
import { assertDeskStayReleased, closeSettledDirectPanel } from '../private/directPanels';
import { openSourceOrder } from '../private/sourceModel';
import { isRoomPaymentLine, splitRoomCharge } from '../private/stayPaymentRouting';
import { assertCurrentPaymentSource, checkPaymentCart, checkPaymentTotals, isCommerceLine } from '../private/paymentReview';
import { assertCatalogueCollection } from '../private/catalogueCollection';
import { paymentEvidence } from '../private/paymentRecovery';
import { preflightAttempt } from '../private/attemptPreflight';
import { reviewedStock, stockReviewMatches, writeCommercePayment } from '../private/paymentCommerce';
import {
  assertActiveAttempt, attemptForOwner, attemptOwnerArgs, checkoutPaymentSettings, externalTenders,
  needsPaymentCheck, paymentError, paymentRefusal,
} from '../private/paymentAttempt';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { assertDirectPaymentAdmission, cutoverStarted } from '../../commerce/model';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import type { Doc } from '../../_generated/dataModel';
import { fundedAmounts } from '../private/creditSpend';
import { issueMemberships } from '../private/membershipModel';
import type { MutationCtx } from '../../_generated/server';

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
 * or merge, and becomes required when customers.ts turns on CUSTOMER_POS_INTEGRATION_ENABLED.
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
		if (!isOpenOrder(order)) {
			throw new ConvexError(order.status === 'void' ? 'This order was voided' : order.status === 'discarded' ? DISCARDED_ORDER : 'This order is already paid');
		}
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
    // An owned direct instruction admitted before switch-off finishes; fresh settlement still checks the switch.
    const couponAdmitted = order.promotion !== undefined &&
      panel.admittedCoupon?.couponId === order.promotion.couponId &&
      panel.admittedCoupon.couponVersion === order.promotion.couponVersion;
    if (!couponAdmitted) await assertOrderCouponAdmitted(ctx, order);
    const totals = await checkPaymentTotals(ctx, order, lines, { revision: args.expectedRevision, due: roundMoney(args.expectedDue) }, false);
    assertTenders(args.tenders, totals.due);
    const customer = order.customerId ? await ctx.db.get(order.customerId) : null;
    if (order.customerId) {
      assertCustomerReviewed(customer, args.expectedCustomerRevision ?? (CUSTOMER_POS_INTEGRATION_ENABLED ? undefined : (customer?.revision ?? 0)));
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
    });
    await closeSettledDirectPanel(ctx, order._id, panel.owner, panel.till, args.panelKey);
    return result;
  }
});

type SaleTender = Tender | { method: 'voucher'; voucherId: Doc<'vouchers'>['_id']; amount: number };

async function writeOrderPayment(
  ctx: MutationCtx, order: Doc<'orders'>, cart: Pick<Awaited<ReturnType<typeof checkPaymentCart>>, 'lines' | 'totals' | 'customer' | 'appointment'>,
  tenders: SaleTender[], admin: StaffActor, options: { key: string; now: number; effectiveAt: number; notifyGuest?: boolean; paidShares?: number[]; vatBases?: number[]; settledRevision?: number },
) {
    const { key, now, effectiveAt, notifyGuest, paidShares, settledRevision } = options;
    const { lines, totals, customer } = cart;
    const receiptTax = serviceReceiptShares(options.vatBases ?? lines.map(lineNet));
		if (order.promotion) await consumeOrderCoupon(ctx, order._id, order.promotion);
		for (const [index, line] of lines.entries()) {
			if (!paidShares && isSourceRow(line)) assertCurrentPaymentSource(await sourceIssue(ctx, line), line);
			if (line.bookingId) {
				// Charged at the booked price, so what the stay still owed is what this order collected for it.
				await markBookingPaid(ctx, line.bookingId, 'pos', { actor: admin.email, effectiveAt, orderId: order._id, notifyGuest });
			}
			if (line.appointmentId && !line.coverage) {
				const appointment = (await cart.appointment(line.appointmentId))!;
				// The appointment keeps what was charged for it, after any discount or price change here.
				const amount = paidShares?.[index] ?? lineNet(line);
				await recordAppointmentChange(ctx, appointment, { paymentStatus: 'paid', receiptVatShare: receiptTax[index], price: amount, amountPaid: amount, amountRefunded: 0, paidAt: effectiveAt, paidBy: admin.email }, { actor: admin.email, kind: 'payment', reason: 'Paid at checkout', effectiveAt });
			}
		}
		// The receipt prints each therapist's name as it is now; a later rename doesn't rewrite it.
		for (const line of lines) {
			if (!line.staffId) continue;
			const person = await ctx.db.get(line.staffId);
			await ctx.db.patch(line._id, { staffName: person?.name ?? 'Former staff member' });
		}
		for (const tender of tenders) {
			await ctx.db.insert('orderPayments', { orderId: order._id, ...tender, idempotencyKey: key, createdBy: admin.email, createdAt: now, effectiveAt });
		}
		const collected = paidShares?.reduce((sum, amount) => sum + amount, 0) ?? totals.due;
		const receiptNumber = await nextCounter(ctx, RECEIPT_COUNTER);
		const linkedBooking = order.bookingId ? await ctx.db.get(order.bookingId) : null;
		const affiliateProperty = linkedBooking ? await ctx.db.get(linkedBooking.propertyId) : null;
		const affiliateSnapshot = await captureAffiliateSnapshot(ctx, {linkId: order.promotion?.viaLinkId, couponId: order.promotion?.couponId, propertySlug: affiliateProperty?.slug, guestEmail: customer?.email, staff: true});
		// The receipt names who it was issued to as they were then; later profile edits don't change it.
		const customerSnapshot = customer
			? { name: customer.name, phone: customer.phone, email: customer.email }
			: undefined;
		// A membership sold here starts now, for the payer (Customers Phase 4d).
		await issueMemberships(ctx, order, lines, admin, now);
		await ctx.db.patch(order._id, {
			status: 'paid', affiliateSnapshot, receiptNumber, settleKey: key, total: collected + totals.deposit, due: 0, customerSnapshot, paidAt: now, paidBy: admin.email, updatedAt: now,
			paymentEffectiveAt: effectiveAt, ...(settledRevision !== undefined ? { settledRevision } : {}), ...(paidShares ? { vatVersion: 2, activeAttemptId: undefined } : {}), ...(customer ? { customerRevisionAtPayment: customer.revision ?? 0 } : {})
		});
		if (!paidShares) await syncAffiliateCredit(ctx, {orderId: order._id}, admin.email);
		await ctx.db.insert('orderAudit', { orderId: order._id, at: now, actor: admin.email, kind: 'paid', toPrice: collected });
		// The payer's value is recomputed after this transaction; each stay's guest was queued by its stay payment (writeBooking).
		await markCustomerValueStale(ctx, [order.customerId]);
		// A fee is noted on its appointment's history; the appointment itself (status, payment) is unchanged.
		for (const line of lines) {
			if (!line.fee || !line.feeAppointmentId) continue;
			await appendRecordHistory(ctx, {
				entityType: 'appointment', entityId: line.feeAppointmentId, actor: admin.email, kind: 'fee_charged', effectiveAt,
				...(line.fee.reason ? { reason: line.fee.reason } : {}),
				after: { feeKind: line.fee.kind, amount: lineNet(line), currency: line.currency, orderId: order._id, receiptNumber }
			});
		}
		return { receiptNumber, replayed: false };
}

/**
 * The verified legs, customer review and date all come from the durable attempt. `notifyGuest` is the
 * cashier's booking confirmation choice at this payment, as on the direct panel (settleOrder); without
 * it, the choice stored on the attempt (setPaymentEmailChoice) survives a reload or a handover.
 */
export const settlePaymentAttempt = staffMutation({
  capability: 'checkout',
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
        const checks = await preflightAttempt(ctx, order, attempt, settings, ctx.staff, tenders, now);
        for (const line of checks.cart.lines) if (line.appointmentId) assertVisitReturnAvailable(await checks.cart.appointment(line.appointmentId)); // W2B visit return guard (attempt settlement).
        const confirmed = args.stockInHand && !order.stockBranchId || stockReviewMatches(checks.sale.stockShortages, args.stockReview);
        if (!tenders.length && !confirmed) {
          return { status: 'confirm_stock' as const, shortages: checks.sale.stockShortages };
        }
        if (readBudget(ctx).documents > 4000) paymentError('pay_room_first', 'Split this order into smaller payments.');
        prepared = { ...checks, attempt, order, effectiveAt, now };
      } catch (error) {
        if (!(error instanceof ConvexError)) throw error;
        const { status, code, message } = paymentRefusal(error);
        reserveWrites(ctx, 1);
        await ctx.db.patch(attempt._id, { status, refusal: { code, message }, updatedAt: now });
        await markOrderChaseStale(ctx, order);
        return { status, code, message };
      }
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return paymentRefusal(error);
    }

    const { attempt, order, cart, sale, effectiveAt, now } = prepared;
    const result = await writeOrderPayment(ctx, order, cart, sale.payments, ctx.staff, {
      key: attempt.key, now, effectiveAt, notifyGuest: args.notifyGuest ?? attempt.notifyGuest, paidShares: sale.snapshots.map(snapshot => snapshot.paidShare), vatBases: sale.snapshots.map(snapshot=>snapshot.vatBase),
    });
    await writeCommercePayment(ctx, sale, ctx.staff.email, now);
    await releaseCheckoutHolds(ctx, order._id, ctx.staff.email);
    await syncAffiliateCredit(ctx, { orderId: order._id }, ctx.staff.email);
    reserveWrites(ctx, 1);
    await ctx.db.patch(attempt._id, { status: 'settled', updatedAt: now });
    return { status: 'settled' as const, ...result };
  },
});

/**
 * W1a staff "Money found" for a guest bank transfer check (bookings/transferChecks.ts). The till's
 * own stay checkout opens or reuses the stay's room-only draft. This one transaction rechecks the
 * check, stay, bank credit, deadline and competing payments, posts the exact amount as a transfer
 * tender, issues the numbered receipt and consumes the credit, so one credit never pays two stays
 * and an abandoned screen strands nothing. A mixed draft is refused until the room charge is split
 * into its own bill. Retrying with the same credit replays the first result.
 */
export const settleTransferCheck = staffMutation({
  capability: 'checkout',
  args: {
    checkId: v.id('guestTransferChecks'), expectedBookingRevision: v.number(), amountMinor: v.number(),
    creditReference: v.string(), receivedAt: v.number(), note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const prepared = await prepareTransferSettlement(ctx, ctx.staff, args);
    if (prepared.kind === 'replay') {
      return { status: 'confirmed' as const, orderId: prepared.orderId, receiptNumber: prepared.receiptNumber, replayed: true };
    }
    const { check, booking } = prepared;
    // The direct stay checkout posts it; a till moving to payment attempts cannot (transferTillReady).
    const settings = await checkoutPaymentSettings(ctx);
    if (cutoverStarted(settings)) paymentError('till_mode', 'This till takes payments through the new payments panel, which cannot confirm guest transfers yet. Close the check and record the money as an exception.');
    await assertDeskStayReleased(ctx, booking);
    const opened = await openSourceOrder(ctx, { bookingId: booking._id }, ctx.staff);
    let order = await ctx.db.get(opened.orderId);
    if (!order || order.status !== 'draft' || !canAccessCheckoutOrderBranch(ctx.staff, order)) paymentError('order_unavailable', 'Open this stay in checkout and try again.');
    if (order.activeAttemptId) paymentError('payment_in_progress', 'A till is taking payment for this stay. Resolve that payment first.');
    await assertNoPendingApprovals(ctx, order._id);
    let lines = await orderLines(ctx, order._id);
    const rooms = lines.filter(isRoomPaymentLine);
    if (!rooms.length) paymentError('order_unavailable', 'The stay’s till bill has no room charge. Open this stay in checkout and try again.');
    if (rooms.some(line => line.bookingId !== booking._id)) {
      paymentError('other_stay', 'This till bill also charges another stay. Remove the other stay from the bill, then confirm again.');
    }
    // Other items on the stay's bill move to their own Shop & spa bill, so they never share this receipt.
    const others = lines.filter(line => !isRoomPaymentLine(line));
    if (others.length) {
      await splitRoomCharge(ctx, order, others, booking._id, ctx.staff);
      order = (await ctx.db.get(order._id))!;
      lines = await orderLines(ctx, order._id);
    }
    const totals = await checkPaymentTotals(ctx, order, lines, { revision: order.revision, due: check.amountMinor }, false);
    const customer = order.customerId ? await ctx.db.get(order.customerId) : null;
    if (order.customerId) assertCustomerReviewed(customer, customer?.revision ?? 0);
    const now = Date.now();
    const result = await writeOrderPayment(ctx, order, { lines, totals, customer, appointment: id => ctx.db.get(id) }, [{ method: 'transfer', amount: check.amountMinor }], ctx.staff, {
      key: `transfer-check:${check._id}`, now, effectiveAt: prepared.receivedAt, notifyGuest: true, settledRevision: order.revision,
    });
    await completeTransferSettlement(ctx, prepared, { orderId: order._id }, ctx.staff.email);
    return { status: 'confirmed' as const, orderId: order._id, receiptNumber: result.receiptNumber, replayed: false };
  },
});
