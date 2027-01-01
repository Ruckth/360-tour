import { DAY_MS, resortMidnight } from '../shared/time';
import { blocksTime } from '../shared/schedule';
import { matchesPickupOrder, pickupHoldDeadline, refundablePickupDeposit } from './private/retailRange';
import { orderSellingBranch } from '../shared/branchTypes';
import { maskVoucherCodes } from '../shared/voucherCode';
import { seenOnArg } from '../shared/customerToday';
import { keptProfile } from './private/customerIds';
import { requireBranchAccess } from '../branches/model';
import { draftVat, readStockAvailability } from '../commerce/model';
import { packedPart } from './validators';
import { defaultPaymentBranch } from './private/paymentAttempt';
import { assertHandoverEditable } from './private/handoverCustody';
import type { QueryCtx } from '../_generated/server';
import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { staffMutation, staffQuery } from '../auth/model';
import { appointmentMoney, APPOINTMENT_LOOKBACK } from '../services/model';
import { stayMoney } from '../shared/stayMoney';
import { couponVersion } from '../marketing/model';
import { orderLineLinks } from './private/lineLinks';
import { correctionPreviewBlocker, externalOrderPayments, isCommerceReceipt, lineGoodwillDiscount, NOT_KEPT, openOrderReturn, readOrderProjection, receiptTotals, voucherCodeMask, voucherOrderPayments, receiptWaysBack } from './private/orderLifecycle';
import { orderLines, sourceRows } from './private/orderLines';
import { packageContentVariant } from '../shared/commerce';
import { activeOrderFor, orderState, ordersForSource } from './private/orderLinks';
import { isOpenOrder } from './private/orderLinks';
import { MAX_ORDER_REFUNDS, lineDepositSurplus, lineNet, orderTitle, roundMoney } from '../shared/orderMath';
import { cameBack, returnedBackfilled } from './private/returnedOrders';
import { isWalkInLine, orderRefundTotal, orderRefundView, orderRefunds } from './private/orderRefunds';
import { COMMERCE_LIMITS } from '../shared/commerce/caps';
import { orderPaymentRecord } from '../shared/tenderProjection';
import { type OrderPromotionView } from '../shared/posCoupons';
import { usesExpandedTargets } from '../shared/guestCouponScope';
import { MAX_STAY_ROWS } from '../bookings/model';
import { customerCard } from './private/customerModel';
import { correctionsWithinReach, payerLine, reachReader } from './private/customerScope';
import { discardedInfo, restoreConflicts } from './private/lifecycleModel';
import { ORDERS_PAGE_MAX, appointmentAttachable, appointmentRef, bookingClosed, customerName, discardedField, editableLine, isSourceRow, lineDuration, linePhoto, oneSource, orderReads, orderSourceRefs, remaining, sourceArgs, sourceIssue, stayAddOnUsedByStay, stayRef, tripStayView } from './private/orderModel';

import { publicReturnClaim } from './private/returnModel';
import { grantUsable, voucherSpendable } from './private/benefitUse';
import { coversBranch, fundedAmounts } from './private/creditSpend';
import type { StaffActor } from '../auth/model';
import { creditIds, maskedCorrections, withoutCreditIds, withoutCreditTenders } from './private/creditViews';
import { receiptVisitReturnParts } from './private/returnPlan';
import { paymentLocked } from './private/orderPaymentClaim';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder } from './private/checkoutAccess';
import { packageName, sessionsLeft } from './private/sessionDesk';
import { flags } from '../lib/env';
import { inGroups, whileRoom } from '../lib/readBudget';
import { isSellerLine } from '../shared/staffPay/lines';
import { lotExpired } from '../shared/commerce/stock';
import { visitCost, visitReceived } from '../shared/serviceAddOns';

const RECEIPT_REFUNDS = 50;

async function readPaymentAttempt(ctx: QueryCtx, order: Doc<'orders'>) {
	const { activeAttemptId } = order;
	if (!activeAttemptId) return null;
	const attempt = await readOrderProjection(ctx, () => ctx.db.get(activeAttemptId));
	if (!attempt || attempt.orderId !== order._id) return null;
	const { _id, status, legs, owner, tillId, tillLabel, ownerDisplayName, ownerRevision, parentAttemptId, refusal, resolution, updatedAt } = attempt;
	// Vouchers and prepaid credit fund the attempt as one amount here: voucher ids authorize spending, so only the owning till's resume sees them.
	const voucherAmount = fundedAmounts(attempt.reviewedRequest).reduce((sum, voucher) => sum + voucher.paid + voucher.goodwill, 0);
	return { _id, status, legs, owner, tillId, tillLabel, ownerDisplayName, ownerRevision, parentAttemptId, refusal, resolution, updatedAt, due: attempt.reviewedRequest.due, voucherAmount };
}

async function readHandovers(ctx: QueryCtx, order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[]) {
	if (!lines.some(line => line.kind === 'product' || line.kind === 'package')) return [];
	const forOrder = (orderId: Id<'orders'>) => readOrderProjection(ctx, () => ctx.db.query('handovers')
		.withIndex('by_orderId_and_status', q => q.eq('orderId', orderId)).take(COMMERCE_LIMITS.sale.rows));
	const [current, recollection] = await Promise.all([
    forOrder(order._id),
    order.parentOrderId ? readOrderProjection(ctx, () => ctx.db.query('handovers')
      .withIndex('by_successorOrderId_and_status', q => q.eq('successorOrderId', order._id)).take(COMMERCE_LIMITS.sale.rows)) : [],
  ]);
  return [...new Map([...current, ...recollection].map(row => [row._id, row])).values()];
}

function handoverView(handover: Doc<'handovers'>) {
	const { _id, kind, orderId, lineId, bookingId, variantId, unitPrice, quantity, withGuest,
		backSellable, backDamaged, unpaid, paid, contents, status, pendingReturnId, successorOrderId,
		successorLineId, originalMovementId, movementIds, revision } = handover;
	return {
		_id, kind, orderId, lineId, bookingId, variantId, unitPrice, quantity, withGuest,
		backSellable, backDamaged, unpaid, paid, contents, status, pendingReturnId, successorOrderId,
		successorLineId, originalMovementId, movementIds, revision,
		editHistory: { targetType: 'handover' as const, targetId: _id },
	};
}

async function readDraftPackages(ctx: QueryCtx, lines: readonly Doc<'orderLines'>[]) {
	const ids = new Set(lines.flatMap(line =>
		line.kind === 'package' && !line.saleSnapshot && line.packageVersionId ? [line.packageVersionId] : []));
	const versions = await Promise.all([...ids].slice(0, COMMERCE_LIMITS.sale.packageRows).map(
		id => readOrderProjection(ctx, () => ctx.db.get(id)),
	));
	return new Map(versions.flatMap(version => version ? [[version._id, {
		contents: version.contents, estimatedSplit: version.estimatedSplit,
	}] as const] : []));
}

async function readIssuedBenefits(ctx: QueryCtx, lines: readonly Doc<'orderLines'>[]) {
	const contents = lines.flatMap(line => (line.saleSnapshot?.contents ?? []).map(content => ({ lineId: line._id, ...content })));
	const grants = contents.flatMap(({ lineId, contentKey, grantId }) => grantId ? [{ lineId, contentKey, grantId }] : [])
		.slice(0, COMMERCE_LIMITS.sale.sessionGrants);
	const vouchers = contents.flatMap(({ lineId, contentKey, voucherId }) => voucherId ? [{ lineId, contentKey, voucherId }] : [])
		.slice(0, COMMERCE_LIMITS.sale.voucherIssuances);
	const benefits = await Promise.all([
		...grants.map(async ({ lineId, contentKey, grantId }) => {
			const grant = await readOrderProjection(ctx, () => ctx.db.get(grantId));
			if (grant?.lineId !== lineId || grant.contentKey !== contentKey) return null;
			return { lineId, contentKey, issuedExpiresAt: grant.issuedTerms.expiresAt, unusedPaidSessions: grant.paidUnits,
				editHistory: { targetType: 'grant' as const, targetId: grant._id } };
		}),
		...vouchers.map(async ({ lineId, contentKey, voucherId }) => {
			const voucher = await readOrderProjection(ctx, () => ctx.db.get(voucherId));
			if (!voucher || !('lineId' in voucher.source) || voucher.source.lineId !== lineId) return null;
			if (voucher.source.kind === 'package' && voucher.source.contentKey !== contentKey) return null;
			const codeMask = await voucherCodeMask(ctx, voucher);
			return { lineId, contentKey, issuedExpiresAt: voucher.issuedExpiresAt, ...(codeMask ? { codeMask } : {}), ...(voucher.paidBalance + voucher.goodwillBalance ? {} : { usedUp: true as const }),
				editHistory: { targetType: 'voucher' as const, targetId: voucher._id } };
		}),
	]);
	return benefits.filter(benefit => benefit !== null);
}

/** Voucher spends with the voucher's current masked code, so the receipt reads "Gift voucher GV-••••-7PAX". */
async function readVoucherTenders(ctx: QueryCtx, payments: readonly Doc<'orderPayments'>[], read: Map<Id<'vouchers'>, Doc<'vouchers'> | null>) {
	return await Promise.all(payments.flatMap(payment => payment.method === 'voucher' ? [payment] : []).map(async payment => {
		const voucher = await readOrderProjection(ctx, () => ctx.db.get(payment.voucherId));
		read.set(payment.voucherId, voucher);
		const codeMask = voucher ? await voucherCodeMask(ctx, voucher) : null;
		return { ...payment, ...(codeMask ? { codeMask } : {}) };
	}));
}

/** What is still on a voucher, for who may look at it here; nothing for one that can't be spent now. */
function voucherLeft(actor: StaffActor, voucher: Doc<'vouchers'> | null | undefined, now: number) {
	if (!voucher || !voucherSpendable(voucher, now) || !coversBranch(actor, voucher.branchId)) return {};
	return { left: { amount: voucher.paidBalance + voucher.goodwillBalance, of: voucher.faceValue, expiresAt: voucher.effectiveExpiresAt } };
}

/** The sessions left in each package this bill used that can still be used, for who may open its guest. */
async function readPackagesLeft(ctx: QueryCtx, actor: StaffActor, lines: readonly Doc<'orderLines'>[], now: number) {
	const reach = reachReader(ctx, actor);
	const rows = await Promise.all([...new Set(lines.flatMap(line => line.coverage ? [line.coverage.grantId] : []))].map(async grantId => {
		const grant = await readOrderProjection(ctx, () => ctx.db.get(grantId));
		if (!grant || !grantUsable(grant, now) || !await reach.customer(grant.ownerId)) return null;
		return { name: await packageName(ctx, grant), left: sessionsLeft(grant), total: grant.total, expiresAt: grant.expiresAt };
	}));
	return rows.filter(row => row !== null);
}

function returnCreditMask(mask: string | null | undefined) {
	return mask && /^(?:GV-)?••••[- ]?[A-Z0-9]{4}$/i.test(mask) ? mask : null;
}

async function readReturnVoucherCredits(
	ctx: QueryCtx, credits: Doc<'orderReturns'>['voucherCredits'], tenders: Awaited<ReturnType<typeof readVoucherTenders>>,
) {
	const tenderMasks = new Map(tenders.map(tender => [tender.voucherId, returnCreditMask(tender.codeMask)]));
	const lookedUp = new Map<Id<'vouchers'>, Promise<string | null>>();
	const lookup = (voucherId: Id<'vouchers'>) => {
		const previous = lookedUp.get(voucherId);
		if (previous) return previous;
		if (lookedUp.size >= COMMERCE_LIMITS.sale.distinctFundingVouchers) return null;
		const read = readOrderProjection(ctx, () => ctx.db.get(voucherId))
			.then(async voucher => returnCreditMask(voucher ? await voucherCodeMask(ctx, voucher) : null));
		lookedUp.set(voucherId, read);
		return read;
	};
	return await Promise.all(credits.map(async credit => {
		if (credit.destination?.kind === 'newVoucher') return { ...credit, destination: credit.destination };
		const voucherId = credit.destination?.voucherId ?? credit.voucherId;
		const codeMask = returnCreditMask(credit.destination?.codeMask) ?? tenderMasks.get(voucherId) ?? await lookup(voucherId);
		return { ...credit, destination: { kind: 'existingVoucher' as const, voucherId, codeMask } };
	}));
}

/** An open return's voucher credits: gift vouchers as before, prepaid credit as amounts only. */
function splitReturnCredits(credits: Doc<'orderReturns'>['voucherCredits'], credit: ReadonlySet<Id<'vouchers'>>) {
	return {
		vouchers: credits.filter(item => !credit.has(item.voucherId)),
		credit: credits.filter(item => credit.has(item.voucherId)).map(({ paid, goodwill }) => ({ paid, goodwill })),
	};
}

/** The payment record with prepaid credit tenders by amount only. */
function maskedPaymentRecord(record: ReturnType<typeof orderPaymentRecord>, credit: ReadonlySet<Id<'vouchers'>>) {
	return record.allTenders ? { ...record, allTenders: withoutCreditTenders(record.allTenders, credit) } : record;
}

async function readReceiptRefunds(ctx: QueryCtx, order: Doc<'orders'>, settled: boolean, commerce: boolean) {
	if (!settled || commerce) return [];
	// Pre-commerce receipts have no aggregate. Preserve their existing totals and truncation cap.
	return readOrderProjection(ctx, () => orderRefunds(ctx, order._id, true));
}

export const getOrder = staffQuery({
  capability: 'checkout',
	// Deep links are untrusted strings. Normalize after auth so a bad link is recoverable,
	// rather than failing argument validation before checkout can render its recovery controls.
	args: { orderId: v.string(), view: v.optional(v.literal('checkout')), ...seenOnArg },
	handler: async (ctx, args) => {
		const actor = ctx.staff;
		const orderId = ctx.db.normalizeId('orders', args.orderId);
		if (!orderId) return null;
		const order = await readOrderProjection(ctx, () => ctx.db.get(orderId));
		if (!order || !canAccessCheckoutOrderBranch(actor, order)) return null;
		const settled = order.status === 'paid' || order.status === 'void';
		const activeReturn = order.status === 'paid' ? await openOrderReturn(ctx, orderId) : null;
		if (!canReadCheckoutOrder(actor, order) && activeReturn?.operator !== actor.tokenIdentifier) return null;
		const open = isOpenOrder(order);
		// The till needs operational data while the order is draft. Preserve the full receipt for
		// existing callers and when a subscribed order becomes paid, void or discarded.
		const receiptHistory = args.view !== 'checkout' || !open;
		const read = <T>(fetch: () => Promise<T>) => readOrderProjection(ctx, fetch);
		const [lines, payments, audit, customer, parent, refunds, corrections, appointmentRefunds, activeLinks, unlinkedHistory, paymentAttempt] = await Promise.all([
			read(() => orderLines(ctx, order._id)),
			read(() => ctx.db.query('orderPayments').withIndex('by_orderId', (q) => q.eq('orderId', order._id)).take(10)),
			receiptHistory ? read(() => ctx.db.query('orderAudit').withIndex('by_orderId_and_at', (q) => q.eq('orderId', order._id)).order('desc').take(50)) : [],
			order.customerId ? read(() => ctx.db.get(order.customerId!)) : null,
			order.parentOrderId ? read(() => ctx.db.get(order.parentOrderId!)) : null,
			receiptHistory ? read(() => ctx.db.query('bookingRefunds').withIndex('by_orderId', (q) => q.eq('orderId', order._id)).take(MAX_STAY_ROWS)) : [],
			// Staff pay: seller changes move no money and are not counted as payment corrections.
			receiptHistory ? read(() => ctx.db.query('orderCorrections').withIndex('by_orderId_and_sellerAfter_and_sequence', (q) => q.eq('orderId', order._id).eq('sellerAfter', undefined)).order('desc').take(20)) : [],
			receiptHistory ? read(() => ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).order('desc').take(MAX_STAY_ROWS)) : [],
			open ? [] : read(() => orderLineLinks(ctx, order._id, 'active')),
			open ? [] : read(() => orderLineLinks(ctx, order._id, 'unlinked')),
			readPaymentAttempt(ctx, order),
		]);
		const links = [...activeLinks, ...unlinkedHistory];
		const voucherPayments = voucherOrderPayments(payments);
		const fundingRead = new Map<Id<'vouchers'>, Doc<'vouchers'> | null>();
		const [handovers, issuedBenefits, draftPackages, voucherTenders] = await Promise.all([
			readHandovers(ctx, order, lines),
			readIssuedBenefits(ctx, lines),
			open ? readDraftPackages(ctx, lines) : null,
			readVoucherTenders(ctx, voucherPayments, fundingRead),
		]);
		// Prepaid credit is sent by amount only, never by its account id (Customers Phase 4c).
		const credit = await creditIds(ctx, lines, fundingRead);
		const giftTenders = voucherTenders.filter(tender => !credit.has(tender.voucherId));
		const creditPayments = voucherTenders.filter(tender => credit.has(tender.voucherId)).map(({ _id, amount }) => ({ _id, amount }));
		const returnCredits = activeReturn ? splitReturnCredits(activeReturn.voucherCredits, credit) : null;
		const returnVoucherCredits = returnCredits ? await readReturnVoucherCredits(ctx, returnCredits.vouchers, giftTenders) : [];
		const unlimitedIssuedBenefits = issuedBenefits.filter(benefit => benefit.issuedExpiresAt === null);
		const totals = receiptTotals(order, lines, open ? await draftVat(ctx, lines) : undefined);
		const commerce = isCommerceReceipt(order, lines, voucherPayments.length > 0);
		const correctionBlocker = settled ? correctionPreviewBlocker(commerce, activeReturn) : null;
		const posRefunds = await readReceiptRefunds(ctx, order, settled, commerce);
		const refundHistoryTruncated = posRefunds.length > MAX_ORDER_REFUNDS;
		const refundedByLine = new Map<Id<'orderLines'>, number>();
		for (const refund of posRefunds) refundedByLine.set(refund.lineId, (refundedByLine.get(refund.lineId) ?? 0) + refund.amount);
		const refundedAmountSatang = commerce ? order.returnedTotal ?? 0 : posRefunds.reduce((sum, row) => sum + row.amount, 0);
		const returnedAmountSatang = lines.reduce((sum, line) => sum + (line.saleSnapshot?.returnedAmount ?? 0), 0);
		// A completed return issued gift slips (a voucher-only return refunds no cash): the receipt reads them back.
		const replacementSlips = commerce && order.status === 'paid' && returnedAmountSatang > 0 && await read(() => ctx.db.query('orderReturns')
			.withIndex('by_orderId_and_hasReplacementSlips', q => q.eq('orderId', order._id).eq('hasReplacementSlips', true)).first()) !== null;
		const reads = orderReads(ctx);
		// Someone with their own list reads phone and email only of a customer they reach, with `book`; names and totals always.
		const reach = reachReader(ctx, actor);
		const payerOpen = await reach.billContact(order.customerId);
		// A corrected receipt was issued to somebody else, whose profile the order no longer names.
		const issuedOpen = order.amendedCustomer === undefined ? payerOpen : await reach.billContact(undefined);
		const [allSources, tripStay, tripStayAddOnUsedMap] = await Promise.all([
			orderSourceRefs(ctx, order, lines, reads),
			order.tripBookingId ? tripStayView(ctx, order.tripBookingId, reads) : null,
			open && order.tripBookingId ? stayAddOnUsedByStay(ctx, order.tripBookingId, { excludeOrderId: order._id, metered: true }) : null,
		]);
		// The stay an open bill is for or charges, when it is one stay. Its rows were read for the header above.
		// A link one of its visits made doesn't settle it when the bill charges another stay's villa.
		const charged = new Set([...order.bookingId ? [order.bookingId] : [], ...order.bookingId && !order.implicitSourceLink ? [] : lines.flatMap((line) => line.bookingId ?? [])]);
		const ownStay = open && !order.tripBookingId && charged.size === 1 ? await tripStayView(ctx, [...charged][0], reads) : null;
		const sources = await Promise.all(allSources.map(async source => {
			const row = source.kind === 'booking' ? await reads.booking(source.id as Id<'bookings'>) : await reads.appointment(source.id as Id<'appointments'>);
			return !row || await reach.guestContact(row) ? source : { ...source, guestPhone: undefined, guestEmail: undefined };
		}));
		const tripStayAddOnUsed = tripStayAddOnUsedMap
			? [...tripStayAddOnUsedMap.entries()].map(([stayAddOnId, qty]) => ({ stayAddOnId, qty }))
			: [];
		const linkRows = [];
		for (const link of [...links].sort((a, b) => b.linkedAt - a.linkedAt)) {
			const target = link.appointmentId ? await appointmentRef(ctx, link.appointmentId, false, undefined, reads) : await stayRef(ctx, link.bookingId!, false, reads);
			linkRows.push({
				_id: link._id, lineId: link.lineId, kind: link.kind, status: link.status, amount: link.amount, currency: link.currency,
				effectiveAt: link.effectiveAt, reason: link.reason, linkedAt: link.linkedAt, linkedBy: link.linkedBy, sequence: link.sequence,
				unlinkedAt: link.unlinkedAt ?? null, unlinkedBy: link.unlinkedBy ?? null, unlinkReason: link.unlinkReason ?? null,
				target: { id: target.id, reference: target.reference, name: target.name, guestName: target.guestName ?? null }
			});
		}
		const staffNames = new Map<Id<'staff'>, string>();
		for (const id of new Set(lines.flatMap((line) => (line.staffId && (!settled || line.staffName == null) ? [line.staffId] : [])))) {
			const person = await read(() => ctx.db.get(id));
			if (person) staffNames.set(id, person.name);
		}
		const photos = new Map<string, Promise<string | undefined>>();
		const rows = [];
		for (const line of lines) {
			const photoKey = line.serviceId ?? line.propertyId ?? line.bookingId ?? line.stayAddOnId;
			if (photoKey && !photos.has(photoKey)) photos.set(photoKey, linePhoto(ctx, line, reads));
			const stay = line.bookingId ? await reads.booking(line.bookingId) : null;
			// Optional at the type boundary so existing offline checkout adapters remain compatible.
			const refunded = commerce ? line.saleSnapshot?.returnedAmount ?? 0 : refundedByLine.get(line._id) ?? 0;
			const refundAmounts: { refundedAmountSatang?: number; remainingRefundableSatang?: number } = {
				refundedAmountSatang: refunded,
				remainingRefundableSatang: !commerce && posRefunds.length < MAX_ORDER_REFUNDS && order.status === 'paid' && order.paidAt !== undefined && isWalkInLine(line) && !activeLinks.some(link => link.lineId === line._id)
					? Math.max(0, lineNet(line) - refunded) : 0,
			};
			const goodwillDiscount = lineGoodwillDiscount(line);
			// Use the settlement row's recorded deposit and discounts, even after the original deposit is refunded.
			const depositSourceId = line.retailRange?.sourceLineId;
			const depositSurplus = depositSourceId ? lineDepositSurplus(line, goodwillDiscount) : 0;
			const depositSource = depositSurplus && depositSourceId ? await read(() => ctx.db.get(depositSourceId)) : null;
			const depositReceiptNumber = depositSource ? (await read(() => ctx.db.get(depositSource.orderId)))?.receiptNumber : undefined;
			const draftPackage = !line.saleSnapshot && line.packageVersionId ? draftPackages?.get(line.packageVersionId) : undefined;
			const durationMin = lineDuration(line);
      const pickupExpiresAt = line.retailRange && line.retailRangeState === 'reserved' &&
        !line.retailRange.sourceLineId && matchesPickupOrder(order, line.retailRange)
        ? pickupHoldDeadline(line, await read(() => ctx.db.get(line.retailRange!.reservationId))) : null;
			rows.push({
				...withoutCreditIds(line, credit),
        ...(line.retailRange && !line.retailRange.sourceLineId ? {
          pickupExpiresAt,
          // eslint-disable-next-line convex-queries/no-clock -- hold expiry: a pickup can't be priced after it; the open bill goes on from `pickupExpiresAt`
          pickupCanQuote: (pickupExpiresAt ?? 0) > Date.now() && !line.saleSnapshot?.returnedAmount,
          pickupRefundDue: Math.max(0, refundablePickupDeposit(line) - (line.saleSnapshot?.returnedAmount ?? 0)),
        } : {}),
				...(durationMin === undefined ? {} : { durationMin }),
				name: line.saleSnapshot?.label ?? line.name,
				net: lineNet(line) - goodwillDiscount,
				...(depositSurplus ? { depositSurplus, depositReceiptNumber } : {}),
				...(goodwillDiscount ? { goodwillDiscount } : {}),
				...(draftPackage ? { draftPackage } : {}),
				...refundAmounts,
				imageUrl: photoKey ? await photos.get(photoKey) : undefined,
				// A paid row keeps the name it was issued with; an open row shows the therapist's current name.
				staffName: line.staffId ? (open ? undefined : line.staffName) ?? staffNames.get(line.staffId) ?? 'Former staff member' : undefined,
				// History is not re-checked: a paid row stays as it was paid.
				sourceIssue: open && isSourceRow(line) ? await sourceIssue(ctx, line, reads) : null,
				/** R2b: a booking row's own promotion (the stay was priced with it; checkout never discounts it again). */
				stayCoupon: stay?.promotion && !stay.priceOverride ? { code: stay.promotion.code, discount: stay.promotion.discount } : null
			});
		}
		// Staff pay: the people named as sellers on sold rows, archived ones included, so a paid bill still shows them.
		const sellerEnabled = flags.staffPay();
		const sellers: Record<Id<'staff'>, { id: Id<'staff'>; name: string; color: string; avatarUrl?: string }> = {};
		for (const id of new Set(sellerEnabled ? lines.flatMap(line => isSellerLine(line) && line.sellerId ? [line.sellerId] : []) : [])) {
			const person = await read(() => ctx.db.get(id));
			if (person) sellers[id] = { id, name: person.name, color: person.color, ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}) };
		}
		const refundSummary: { posRefunds?: ReturnType<typeof orderRefundView>[]; refundedAmountSatang?: number; fullyRefunded?: boolean; refundHistoryTruncated?: boolean } = {
			refundHistoryTruncated,
			posRefunds: posRefunds.slice(-RECEIPT_REFUNDS).reverse().map(orderRefundView), refundedAmountSatang,
			fullyRefunded: !refundHistoryTruncated && order.status === 'paid' && totals.total > 0 && (commerce ? returnedAmountSatang === totals.total : refundedAmountSatang === totals.total),
		};
		const promotionVersion = order.promotion ? await couponVersion(ctx, order.promotion.couponId, order.promotion.couponVersion) : null;
		const promotion: OrderPromotionView | null = order.promotion && promotionVersion ? {
			code: order.promotion.code, couponVersion: order.promotion.couponVersion, discount: order.promotion.discount,
			problem: order.promotion.problem ?? null,
			terms: promotionVersion.terms ?? null,
			...(usesExpandedTargets(promotionVersion) ? { expandedScope: true } : {}),
		} : null;
		// The guests of visits a package pays for: payment reviews their profile with the payer's (paymentReview).
		const covered = open ? new Set(lines.flatMap(line => line.coverage ? [line.coverage.attendeeId] : [])) : [];
		const sessionGuests = (await Promise.all([...covered].map(id => read(() => keptProfile(ctx, id)))))
			.flatMap(guest => guest ? [{ customerId: guest._id, revision: guest.revision ?? 0 }] : []);
		// A paid receipt says what is left on what paid for it, as it stands now. A guest's link never gets this.
		const holding = order.status === 'paid';
		// eslint-disable-next-line convex-queries/no-clock -- expiry: only what can be used now is offered; the page asks again each day (`seenOn`)
		const now = holding ? Date.now() : 0;
		const packagesLeft = holding ? await readPackagesLeft(ctx, ctx.staff, lines, now) : [];
		const paidWith = orderPaymentRecord(order, payments);
		// Paid in more than one way: a refund of a row starts on one that still has the money.
		const refundWays = !commerce && new Set(paidWith.tenders.map(tender => tender.method)).size > 1 && rows.some(row => (row.remainingRefundableSatang ?? 0) > 0)
			? await receiptWaysBack(ctx, order, order.total) : [];
		const paymentRecord = maskedPaymentRecord(paidWith, credit);
		return {
			order: {
				...order,
				...(order.customerSnapshot ? { customerSnapshot: payerLine(order.customerSnapshot, issuedOpen) } : {}),
				...(order.amendedCustomer ? { amendedCustomer: payerLine(order.amendedCustomer, payerOpen) } : {}),
				title: orderTitle(order.orderNumber), state: orderState(order),
			},
			/** The linked profile as it is now. */
			customer: customer ? payerLine(customerCard(customer), payerOpen) : order.customerId ? { _id: order.customerId, name: 'Deleted customer', phone: undefined, email: undefined } : null,
			/** Who the receipt names: frozen at payment, never the live profile. */
			receiptCustomer: payerLine(order.customerSnapshot ?? null, issuedOpen),
			/** The order's booking as shown in its header: its own, else the first it charges (see orderSourceRefs). */
			source: sources[0] ?? null,
			/** Every booking the order is for, its own first. */
			sources,
			/** Stay referenced by `orders.tripBookingId` (separate sale that never charges the stay, D2). */
			tripStay,
			/** The stay this open bill is for: what the till counts breakfasts and nights from. */
			ownStay,
			/** Stay add-on quantities already on other active/paid orders for `tripStay` (while this order is open). */
			...(open && tripStay ? { tripStayAddOnUsed } : {}),
			...(sessionGuests.length ? { sessionGuests } : {}),
			parentOrder: parent ? { _id: parent._id, title: orderTitle(parent.orderNumber) } : null,
			lines: rows,
			/** Staff pay (switch on only): sold rows take a seller (`sellerId`); `sellers` names everyone referenced. */
			...(sellerEnabled ? { sellerEnabled: true as const, sellers } : {}),
			...refundSummary,
			/** What is left of each way it was paid, the most first; only for a receipt paid in several ways that a row can be refunded on. */
			...(refundWays.length ? { refundWays } : {}),
			...(commerce ? {
				commerce: {
					returnedAmountSatang,
					...(replacementSlips ? { hasReplacementSlips: true as const } : {}),
          ...(order.status === 'paid' && !activeReturn ? { returnableVisitParts: await receiptVisitReturnParts(ctx, lines, activeLinks) } : {}),
					issuedBenefits: issuedBenefits.flatMap(benefit => benefit.issuedExpiresAt === null ? [] : [{ ...benefit, issuedExpiresAt: benefit.issuedExpiresAt }]),
					...(unlimitedIssuedBenefits.length ? { unlimitedIssuedBenefits } : {}),
					handovers: handovers.map(handoverView),
					editHistory: { targetType: 'order' as const, targetId: order._id },
				},
			} : {}),
			...(activeReturn ? { activeReturn: {
				_id: activeReturn._id, status: activeReturn.status, parts: activeReturn.parts, claims: activeReturn.claims.map(publicReturnClaim),
				voucherCredits: returnVoucherCredits, ...(returnCredits?.credit.length ? { creditReturns: returnCredits.credit } : {}), operator: activeReturn.operator, tillId: activeReturn.tillId,
				operatorRevision: activeReturn.operatorRevision, approvalId: activeReturn.approvalId, reason: activeReturn.reason,
				createdAt: activeReturn.createdAt, ...(activeReturn.lineAmounts ? { lineAmounts: activeReturn.lineAmounts } : {}),
			} } : {}),
			...(paymentAttempt ? { paymentAttempt } : {}),
			...(correctionBlocker ? { correctionBlocker } : {}),
			/** R2b: the order's coupon; the split is on each row's `couponDiscount`, the total in `totals.coupon`. */
			promotion,
			/** As recorded when the receipt was issued; never changed (see `paymentRecord` for corrections). */
			payments: externalOrderPayments(payments),
			...(giftTenders.length ? { voucherPayments: holding ? giftTenders.map(tender => ({ ...tender, ...voucherLeft(ctx.staff, fundingRead.get(tender.voucherId), now) })) : giftTenders } : {}),
			...(packagesLeft.length ? { packagesLeft } : {}),
			...(creditPayments.length ? { creditPayments } : {}),
			audit,
			totals,
			/**
			 * The payment as it stands after corrections (pos.amendOrderPayment), for the receipt screen.
			 * `correctionRevision` is what a correction must send back.
			 */
			paymentRecord: {
				...paymentRecord, customer: payerLine(paymentRecord.customer, order.amendedCustomer === undefined ? issuedOpen : payerOpen),
				tendersAmended: order.amendedTenders !== undefined,
				customerAmended: order.amendedCustomer !== undefined,
				correctionRevision: order.correctionRevision ?? 0,
				voidUnreceived: order.voidUnreceived ?? false
			},
			/** Audited corrections, newest first (prepaid credit restorations by amount only). */
			corrections: await maskedCorrections(ctx, await correctionsWithinReach(reach, corrections)),
			/**
			 * Paid rows applied to an appointment or stay after payment (pos.linkPaidLine), newest first,
			 * with links since undone. The receipt and its rows never change; scheduling is tracked here.
			 */
			links: linkRows,
			/** Set while the order is discarded (pos.discardOrder): who, when and why. Restore with pos.restoreOrder. */
			discarded: order.status === 'discarded'
				? { at: order.discardedAt ?? order.updatedAt, by: order.discardedBy ?? null, reason: order.discardReason ?? null }
				: null,
			/** Recent linked refunds; complete paginated histories are in orderHistoryPages. Receipt stays as issued. */
			refunds: [...refunds.map((refund) => ({
				sourceType: 'booking' as const,
				_id: refund._id, bookingId: refund.bookingId, amount: refund.amount, currency: refund.currency, method: refund.method,
				reason: refund.reason, effectiveAt: refund.effectiveAt, recordedAt: refund.recordedAt, recordedBy: refund.recordedBy
			})), ...appointmentRefunds.map(refund => ({
				sourceType: 'appointment' as const,
				_id: refund._id, appointmentId: refund.appointmentId, amount: refund.amount, currency: refund.currency, method: refund.method,
				reason: refund.reason, effectiveAt: refund.effectiveAt, recordedAt: refund.recordedAt, recordedBy: refund.recordedBy
			}))].sort((a, b) => b.recordedAt - a.recordedAt)
		};
	}
});

/**
 * Orders with items, newest change first. Returned uses the same bounded pages as paid orders.
 * Unpaid never includes discarded orders; `discarded` lists them newest discard first.
 */
export const listOrders = staffQuery({
	capability: 'operations',
	args: { filter: v.union(v.literal('unpaid'), v.literal('paid'), v.literal('returned'), v.literal('void'), v.literal('discarded')), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		const numItems = Math.min(Math.max(args.paginationOpts.numItems, 1), ORDERS_PAGE_MAX);
		const status = args.filter === 'unpaid' ? 'draft' : args.filter === 'returned' ? 'paid' : args.filter;
		// Returned orders have their own index; until the backfill has marked the earlier ones, every paid order is checked.
		const marked = args.filter === 'returned' && await returnedBackfilled(ctx);
		const source = ctx.db.query('orders');
		const page = await (marked
			? source.withIndex('by_hasItems_and_status_and_returned_and_updatedAt', q => q.eq('hasItems', true).eq('status', status).eq('returned', true))
			: source.withIndex('by_hasItems_and_status_and_updatedAt', q => q.eq('hasItems', true).eq('status', status)))
			.order('desc')
			.paginate({ ...args.paginationOpts, numItems });
		const rows = await inGroups(page.page.filter(order => canAccessCheckoutOrderBranch(ctx.staff, order)).map(order => async () => {
			if (args.filter !== 'returned' || marked) return orderListRow(ctx, order);
			const refunded = order.returnedTotal ?? await orderRefundTotal(ctx, order._id);
			return await readOrderProjection(ctx, () => cameBack(ctx, order, refunded)) ? orderListRow(ctx, order, refunded) : null;
		}), whileRoom(ctx, ROWS_AT_ONCE));
		return { ...page, page: rows.filter(row => row !== null) };
	}
});

/**
 * Paid bills, the latest first: all, one resort day's (by when it was recorded), or those of an exact amount or a
 * name. A search looks through one page at a time, so "Load more" goes on looking. A cashier's same-day limit is
 * the one every read has (canReadCheckoutOrder): the day they ask for can only narrow it.
 */
export const listPaidOrders = staffQuery({
  capability: 'checkout',
  args: { date: v.optional(v.string()), amount: v.optional(v.number()), name: v.optional(v.string()), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { date, amount, name, paginationOpts }) => {
    const searching = amount !== undefined || Boolean(name);
    const numItems = searching ? ORDERS_PAGE_MAX : Math.min(Math.max(paginationOpts.numItems, 1), ORDERS_PAGE_MAX);
    const start = date ? resortMidnight(date) : undefined;
    const page = await ctx.db.query('orders')
      .withIndex('by_status_and_paidAt', (q) => start === undefined || Number.isNaN(start) ? q.eq('status', 'paid') : q.eq('status', 'paid').gte('paidAt', start).lt('paidAt', start + DAY_MS))
      .order('desc')
      .paginate({ ...paginationOpts, numItems });
    const wanted = name?.trim().toLocaleLowerCase();
    const rows = await inGroups(page.page.filter((order) => canReadCheckoutOrder(ctx.staff, order) && (amount === undefined || order.total === amount)).map((order) => async () =>
      wanted && !(await customerName(ctx, order))?.toLocaleLowerCase().includes(wanted) ? null : orderListRow(ctx, order)), whileRoom(ctx, ROWS_AT_ONCE));
    return { ...page, page: rows.filter((row) => row !== null) };
  },
});

/** The order with this number, for "go to order #". */
export const findOrderByNumber = staffQuery({
  capability: 'checkout',
	args: { orderNumber: v.number(), receipt: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const actor = ctx.staff;
		if (!Number.isSafeInteger(args.orderNumber) || args.orderNumber < 1) return null;
		const order = await readOrderProjection(ctx, () => args.receipt
      ? ctx.db.query('orders').withIndex('by_receiptNumber', q => q.eq('receiptNumber', args.orderNumber)).first()
      : ctx.db.query('orders').withIndex('by_orderNumber', q => q.eq('orderNumber', args.orderNumber)).first());
    if (!order || !canAccessCheckoutOrderBranch(actor, order)) return null;
    if (canReadCheckoutOrder(actor, order)) return order._id;
    const active = order.status === 'paid' ? await openOrderReturn(ctx, order._id) : null;
    return active?.operator === actor.tokenIdentifier ? order._id : null;
	}
});

/**
 * A booking's or appointment's orders for its detail screen: where checkout continues (the open
 * order, if any), recent orders and what is owed on the source itself.
 */
export const ordersForBooking = staffQuery({
	capability: ['operations', 'bookings'],
	args: sourceArgs,
	handler: async (ctx, args) => {
		const source = oneSource(args);
		let active = await activeOrderFor(ctx, source);
		let owed = 0;
		let total = 0;
		let paid = 0;
		let refunded = 0;
		let credit = 0;
		let refunds: Array<Doc<'bookingRefunds'> | Doc<'appointmentRefunds'>> = [];
		if ('bookingId' in source) {
			const booking = await ctx.db.get(source.bookingId);
			if (!booking) return null;
			// Net of recorded refunds: a refunded stay shows nothing paid, a shortened one its credit.
			const money = stayMoney(booking);
			({ owed, credit, refunded } = money);
			paid = money.net;
			total = booking.total;
			if (bookingClosed(booking)) owed = 0;
			refunds = await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', booking._id)).order('desc').take(MAX_STAY_ROWS + 1);
		} else {
			const appointment = await ctx.db.get(source.appointmentId);
			if (!appointment) return null;
			total = visitCost(appointment);
			({ net: paid, refunded } = visitReceived(appointment));
			owed = appointmentAttachable(appointment) ? appointmentMoney(appointment).owed : 0;
			refunds = await ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', appointment._id)).order('desc').take(MAX_STAY_ROWS + 1);
			// An appointment that is part of a stay continues on the stay's open order.
			if (!active && appointment.bookingId) active = await activeOrderFor(ctx, { bookingId: appointment.bookingId });
		}
		if (refunds.length > MAX_STAY_ROWS) throw new ConvexError('Full refund history needs review before showing per-order balances.');
		// Empty unpaid orders (such as the one made with the booking, when its stay was charged on
		// another order) are left out, as in the orders list; the active one is returned above.
		if (active && !canAccessCheckoutOrderBranch(ctx.staff, active)) active = null;
		const recentOrders = await ordersForSource(ctx, source, 6);
		const recent = recentOrders.filter(order => canAccessCheckoutOrderBranch(ctx.staff, order));
		// Discarded orders charge nothing, so they are listed apart rather than as open or settled history.
		const discarded = recent.filter((order) => order.status === 'discarded');
		const orders = recent.filter((order) => order.status !== 'discarded' && (order.hasItems || !isOpenOrder(order))).slice(0, 5);
		const history = [];
		for (const order of orders) {
			history.push({
				_id: order._id,
				title: orderTitle(order.orderNumber),
				state: orderState(order) as 'unpaid' | 'paid' | 'void',
				total: order.total,
				due: await remaining(ctx, order),
				receiptNumber: order.receiptNumber,
				updatedAt: order.updatedAt,
				/** Refunds recorded on this stay against money this order took. The receipt itself is unchanged. */
				refunded: roundMoney(refunds.filter((refund) => refund.orderId === order._id).reduce((sum, refund) => sum + refund.amount, 0)),
				corrected: (order.correctionRevision ?? 0) > 0,
				voidUnreceived: order.voidUnreceived ?? false
			});
		}
		const knownOrders = new Map(recentOrders.map(order => [order._id, order]));
		const refundRows = await Promise.all(refunds.slice(0, 10).map(async refund => {
			const linked = refund.orderId && !ctx.staff.companyScope
				? knownOrders.get(refund.orderId) ?? await ctx.db.get(refund.orderId)
				: null;
			const orderId = linked && !canAccessCheckoutOrderBranch(ctx.staff, linked) ? null : refund.orderId ?? null;
			return { _id: refund._id, amount: refund.amount, method: refund.method, reason: refund.reason, effectiveAt: refund.effectiveAt, orderId };
		}));
		return {
			balance: { total, paid: roundMoney(paid), owed: Math.max(roundMoney(owed), 0), refunded, credit },
			/** Recorded refunds on the stay, newest first (none for appointments here; see adminServices). */
			refunds: refundRows,
			activeOrder: active ? { _id: active._id, title: orderTitle(active.orderNumber), total: active.total, due: await remaining(ctx, active) } : null,
			orders: history,
			/** Discarded orders for this source (they charge nothing until restored), newest first. */
			discardedOrders: discarded.map((order) => ({
				_id: order._id, title: orderTitle(order.orderNumber), total: order.total, discardedAt: order.discardedAt ?? order.updatedAt, discardReason: order.discardReason ?? null
			}))
		};
	}
});

/** An order's history of ordinary edits (rows added, changed, removed, cleared), newest first. */
export const orderHistory = staffQuery({
  capability: 'checkout',
	args: { orderId: v.id('orders'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		const actor = ctx.staff;
		if (!canReadCheckoutOrder(actor, await ctx.db.get(args.orderId))) throw new ConvexError('Order not found');
		const { numItems } = args.paginationOpts;
		if (!Number.isInteger(numItems) || numItems < 1 || numItems > 50) throw new ConvexError('Page size must be 1–50');
		return await ctx.db
			.query('recordChanges')
			.withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'order').eq('entityId', args.orderId))
			.order('desc')
			.paginate(args.paginationOpts);
	}
});

/** What restoring a discarded order would meet (see restoreConflicts). Read-only. */
export const restoreCheck = staffQuery({
  capability: 'checkout',
	args: { orderId: v.id('orders') },
	handler: async (ctx, args) => {
		const order = await ctx.db.get(args.orderId);
		if (!order || !canAccessCheckoutOrderBranch(ctx.staff, order)) return null;
		if (!ctx.staff.capabilities.orders) return null;
		if (order.status !== 'discarded') return { discarded: null, revision: order.revision, conflicts: [], blocking: 0, rowsLeft: 0 };
		const lines = await orderLines(ctx, order._id);
		const conflicts = await restoreConflicts(ctx, order, lines, ctx.staff);
		const blocking = conflicts.filter((conflict) => conflict.blocking).length;
		const orderBlocked = conflicts.some((conflict) => conflict.blocking && conflict.lineId === null);
		return {
			discarded: discardedInfo(order),
			revision: order.revision,
			conflicts,
			blocking,
			/** Rows that would come back if blocking rows were taken off. 0 = it can't be restored. */
			rowsLeft: orderBlocked ? 0 : Math.max(0, lines.length - blocking)
		};
	}
});

/** Fee rows for an appointment (any order state), newest first, for its detail sheet. */
export const appointmentFees = staffQuery({
	capability: 'operations',
	args: { appointmentId: v.id('appointments') },
	handler: async (ctx, args) => {
		const rows = await ctx.db.query('orderLines').withIndex('by_feeAppointmentId', (q) => q.eq('feeAppointmentId', args.appointmentId)).order('desc').take(20);
		const fees = [];
		for (const line of rows) {
			const order = await ctx.db.get(line.orderId);
			if (!order || !line.fee || !canAccessCheckoutOrderBranch(ctx.staff, order)) continue;
			fees.push({
				lineId: line._id, kind: line.fee.kind, amount: lineNet(line), currency: line.currency, reason: line.fee.reason ?? null, by: line.fee.by, at: line.fee.at,
				order: { _id: order._id, title: orderTitle(order.orderNumber), state: orderState(order), receiptNumber: order.receiptNumber ?? null }
			});
		}
		return fees;
	}
});

/**
 * Who has a visit at `at`, and when they are free again (visits back to back count as one stretch). For the till's
 * therapist picker: ids and times only, nothing about a guest.
 */
export const busyTherapists = staffQuery({
  capability: 'checkout',
	args: { at: v.number() },
	returns: v.array(v.object({ staffId: v.id('staff'), until: v.number() })),
	handler: async (ctx, { at }) => {
		if (!Number.isSafeInteger(at)) return [];
		const rows = await ctx.db.query('appointments')
			.withIndex('by_start', q => q.gte('start', at - APPOINTMENT_LOOKBACK).lt('start', at + DAY_MS / 3))
			.take(500);
		const until = new Map<Id<'staff'>, number>();
		for (const row of rows) {
			if (!blocksTime(row) || row.blockedUntil <= at) continue;
			const free = until.get(row.staffId) ?? at;
			if (row.start <= free) until.set(row.staffId, Math.max(free, row.blockedUntil));
		}
		return [...until].map(([staffId, free]) => ({ staffId, until: free }));
	},
});

/** Rows of an orders list read side by side. */
const ROWS_AT_ONCE = 10;

async function orderListRow(ctx: QueryCtx, order: Doc<"orders">, refunded?: number) {
	const [sources, refundedAmountSatang, name, first] = await Promise.all([
		sourceRows(ctx, order._id).then(lines => orderSourceRefs(ctx, order, lines)),
		refunded ?? order.returnedTotal ?? orderRefundTotal(ctx, order._id),
		customerName(ctx, order),
		ctx.db.query('orderLines').withIndex('by_orderId', (q) => q.eq('orderId', order._id)).take(2),
	]);
	const refundAmounts: { refundedAmountSatang?: number } = { refundedAmountSatang };
	const paidAt = order.paymentEffectiveAt ?? order.paidAt;
	const paymentTime: { paidAt?: number } = paidAt === undefined ? {} : { paidAt };
	return {
		_id: order._id,
		orderNumber: order.orderNumber,
		title: orderTitle(order.orderNumber),
		state: orderState(order),
		itemCount: order.itemCount,
		/** What is on it, to tell one bill from another: the first two rows. */
		items: first.map((line) => maskVoucherCodes(line.name)),
		label: order.label,
		total: order.total,
		...refundAmounts,
		due: await remaining(ctx, order),
		currency: order.currency,
		updatedAt: order.updatedAt,
		...paymentTime,
		receiptNumber: order.receiptNumber,
		customerName: name,
		/** The order's booking, as in its header (see orderSourceRefs), else its frozen or live stay reference (`tripBookingId`). */
		bookingReference: sources[0]?.reference ?? order.tripBookingCode ?? (order.tripBookingId ? (await readOrderProjection(ctx, () => ctx.db.get(order.tripBookingId!)))?.confirmationCode : undefined),
		/** How many more bookings it is for. */
		otherBookings: Math.max(sources.length - 1, 0),
		...discardedField(order)
	};
}

/** Open orders with items that this checkout actor can recall, in the Orders browser's order. */
export const listOpenOrders = staffQuery({
  capability: 'checkout',
	args: { paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		const actor = ctx.staff;
		const numItems = Math.min(Math.max(args.paginationOpts.numItems, 1), ORDERS_PAGE_MAX);
		const page = await ctx.db.query('orders')
			.withIndex('by_hasItems_and_status_and_updatedAt', q => q.eq('hasItems', true).eq('status', 'draft'))
			.order('desc')
			.paginate({ ...args.paginationOpts, numItems });
		// Paginate before the access check: never scan beyond this bounded page to fill it.
		// The current read rule permits every draft/held order, irrespective of its creator.
		const orders = page.page.filter(order => canReadCheckoutOrder(actor, order));
		return { ...page, page: await inGroups(orders.map(order => () => orderListRow(ctx, order)), whileRoom(ctx, ROWS_AT_ONCE)) };
	}
});

/** Not-kept bills of a day looked through, and shown. */
const NOT_KEPT_READ = 200, NOT_KEPT_SHOWN = 10;

/**
 * The bills this person left today with only tapped items on them (pos.leaveBill), the latest first: their way back
 * once the line about it is gone. Discarded itself is for who may open all orders.
 */
export const notKeptBills = staffQuery({
  capability: 'checkout',
  args: { date: v.string() },
  handler: async (ctx, { date }) => {
    const start = resortMidnight(date);
    if (Number.isNaN(start)) return [];
    const discarded = await ctx.db.query('orders')
      .withIndex('by_hasItems_and_status_and_updatedAt', q => q.eq('hasItems', true).eq('status', 'discarded').gte('updatedAt', start))
      .order('desc').take(NOT_KEPT_READ);
    const mine = discarded.filter(order => order.discardedBy === ctx.staff.email && order.discardReason === NOT_KEPT && canAccessCheckoutOrderBranch(ctx.staff, order));
    return await inGroups(mine.slice(0, NOT_KEPT_SHOWN).map(order => () => orderListRow(ctx, order)), whileRoom(ctx, ROWS_AT_ONCE));
  },
});

async function packingParts(ctx: QueryCtx, line: Doc<'orderLines'>) {
  if (line.kind === 'product' && line.variantId) {
    return [{ contentKey: 'product', variantId: line.variantId, units: line.qty }];
  }
  const { packageVersionId } = line;
  const version = line.kind === 'package' && packageVersionId
    ? await readOrderProjection(ctx, () => ctx.db.get(packageVersionId)) : null;
  return (version?.contents ?? []).flatMap(part => {
    if (part.kind !== 'product' && part.kind !== 'chooseProduct') return [];
    const variantId = packageContentVariant(line, part);
    return variantId ? [{ contentKey: part.contentKey, variantId, units: part.units }] : [];
  });
}

async function packingOptions(ctx: QueryCtx, line: Doc<'orderLines'>, branchId: Id<'branches'>, display = true) {
  const parts = await packingParts(ctx, line);
  const variantIds = new Set(parts.map(part => part.variantId));
  const now = Date.now();
  const byVariant = new Map(await Promise.all([...variantIds].map(async variantId => {
    const stock = await readOrderProjection(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
      q.eq('variantId', variantId).eq('branchId', branchId)).unique());
    const availability = await readStockAvailability(ctx, { branchId, variantId, onHand: stock?.onHand ?? 0 });
    if (!availability.tracking) return [variantId, null] as const;
    const [variant, lots] = await Promise.all([
      display ? readOrderProjection(ctx, () => ctx.db.get(variantId)) : null,
      Promise.all(availability.lots.filter(lot => lot.available > 0 && !lotExpired(lot.expiresAt, now)).map(async lot => ({
        lotId: lot.lotId, quantity: lot.available, code: display ? (await readOrderProjection(ctx, () => ctx.db.get(lot.lotId)))?.code ?? '' : '',
      }))),
    ]);
    return [variantId, { label: variant?.label ?? line.name, lots }] as const;
  })));
  return parts.flatMap(part => {
    const options = byVariant.get(part.variantId);
    return options ? [{ ...part, ...options }] : [];
  });
}

export const packedLotOptions = staffQuery({
  capability: 'checkout',
  args: { lineId: v.id('orderLines') },
  handler: async (ctx, { lineId }) => {
    const line = await ctx.db.get(lineId);
    const order = line && await ctx.db.get(line.orderId);
    if (!line || order?.status !== 'draft' || paymentLocked(order) || !canReadCheckoutOrder(ctx.staff, order)) return null;
    const branchId = orderSellingBranch(order) ?? (await defaultPaymentBranch(ctx))._id;
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    if (branch.state !== 'active') return null;
    return { revision: order.revision, packing: line.packing ?? [], parts: await packingOptions(ctx, line, branchId) };
  },
});

export const savePackedLots = staffMutation({
  capability: 'checkout',
  args: { lineId: v.id('orderLines'), expectedRevision: v.number(), parts: v.array(packedPart) },
  handler: async (ctx, { lineId, expectedRevision, parts }) => {
    const { line, order } = await editableLine(ctx, lineId, ctx.staff);
    if (order.revision !== expectedRevision || !canReadCheckoutOrder(ctx.staff, order)) {
      throw new ConvexError('This order changed. Review the packed lots again.');
    }
    await assertHandoverEditable(ctx, order, line);
    const branchId = orderSellingBranch(order) ?? (await defaultPaymentBranch(ctx))._id;
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    if (branch.state !== 'active') throw new ConvexError('Choose an active selling branch.');
    if (parts.length > COMMERCE_LIMITS.package.contents || new Set(parts.map(part => part.contentKey)).size !== parts.length) {
      throw new ConvexError('Choose each packed component once.');
    }
    const options = parts.length ? await packingOptions(ctx, line, branchId, false) : [];
    for (const { contentKey, allocations } of parts) {
      const part = options.find(option => option.contentKey === contentKey);
      if (!part || allocations.length > part.lots.length ||
          new Set(allocations.map(lot => lot.lotId)).size !== allocations.length ||
          allocations.reduce((sum, lot) => sum + lot.quantity, 0) !== part.units ||
          !allocations.every(lot => Number.isSafeInteger(lot.quantity) && lot.quantity > 0 &&
            part.lots.some(option => option.lotId === lot.lotId && option.quantity >= lot.quantity))) {
        throw new ConvexError('Choose available lots matching the packed quantity for this component.');
      }
    }
    await ctx.db.patch(lineId, { packing: parts.length ? parts : undefined });
    await ctx.db.patch(order._id, { revision: order.revision + 1, updatedAt: Date.now() });
    return true;
  },
});
