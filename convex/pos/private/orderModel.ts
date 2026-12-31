// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { holdsCreditBranch, orderSellingBranch } from '../../shared/branchTypes';
import { quoteMemberShares, writeMemberShares } from './membershipModel';
import { ConvexError, v, type Infer } from 'convex/values';
import { markBillChaseStale, markChaseStale, sourceGuest } from './customerChaseQueue';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { isDocumentedLiveRefund } from '../../bookings/model';
import { checkoutExpiresAt } from '../../shared/siteSettings';
import { TRANSFER_CHECK_OPEN } from '../../shared/bookingMoney';
import { serviceMinutes } from '../../shared/appointmentWindow';
import { attemptKey } from '../../shared/bookingMoney';
import { couponVersion, inviteProblem } from '../../marketing/model';
import type { PromotionInvite } from '../../shared/inviteOffers';
import { resortTodayIso } from '../../shared/time';
import { correctedTender } from '../../shared/financeValidators';
import { feeBlocker, feePriceBlocker, liveFees, otherFeeMessage, readOrderProjection } from './orderLifecycle';
import { MAX_LINES, orderLines } from './orderLines';
import { addOnRows, insertOrder, linkedOpenOrder, openOrderCharging, ordersForSource, type OrderSource } from './orderLinks';
import { isOpenOrder } from './orderLinks';
import { unitsKept } from './stayExtras';
import { assertOrderSize, bookingBalance, bookingChargeTotal, catalogKey, orderTitle, orderTotals } from '../../shared/orderMath';
import { shownPrice } from '../../shared/pricing';
import { refuse } from '../../shared/refuse';
import { realPictures } from '../../shared/pictures';
import { stayAddOnMaxForProperty, stayAddOnQtyOnOrder, sumStayAddOnQuantities } from '../../shared/stayAddOns';
import { evaluateOrderCoupon, posCouponMessage, type OrderCouponResult, type PosCouponProblem } from '../../shared/posCoupons';
import { assertVisitReturnAvailable, serviceOptions } from '../../services/model';
import { resortLocalParts } from '../../shared/time';
import { type StaffActor } from '../../auth/model';
import { requireReach, requireSource } from './customerScope';
import { lineDiscountValidator } from '../../shared/staffTypes';
import { ownsPaymentAttempt, paymentTabArgs } from './tillPayments';
import { assertCustomerCanLink } from './customerAccess';
import { linkOrderCustomer } from './customerModel';
import { assertNoOnlinePayment } from './orderPaymentClaim';
import { assertCashierDiscount } from './checkoutAccess';
import { appendRecordHistory } from '../../audit/model';
import { closedOrderMessage, orderAllows } from './orderStates';

/**
 * Staff POS orders. An order is the persistent commercial record: a permanent order number,
 * its items, payments and receipt. It is a server draft (so it can be saved and reopened on any
 * device) until its payment settles in one transaction: payments, the receipt number and the
 * charged bookings and appointments are written together, or not at all.
 *
 * Orders live in the `orders` table (and their rows in `orderLines`) so ids, payments and audit
 * history from before orders had numbers stay valid. See convex/pos/private/orderLinks.ts for how orders relate
 * to bookings and appointments, and convex/pos/customers.ts for the optional customer link.
 */

export const ORDERS_PAGE_MAX = 50;

export const ATTACH_SCAN = 20;

/** Unpaid appointments from before the lookup fields that Add booking still matches directly. */
export const PAYABLE_LOOKUP_SCAN = 500;

export const CURRENCY = 'THB';

export const discountValidator = lineDiscountValidator;

export const tenderValidator = v.object({
	method: v.union(v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer')),
	amount: v.number(),
	received: v.optional(v.number())
});

export const itemValidator = v.union(
	v.object({ kind: v.literal('service'), serviceId: v.id('services'), durationMin: v.optional(v.number()), expectedPrice: v.optional(v.number()) }),
	v.object({ kind: v.literal('room'), propertyId: v.id('properties') }),
	v.object({ kind: v.literal('extra'), name: v.string(), price: v.number() }),
	v.object({
		kind: v.literal('stay_addon'),
		stayAddOnId: v.id('stayAddOns'),
		qty: v.optional(v.number()),
		note: v.optional(v.string()),
		/** A pick-up's day, time and flight. */
		date: v.optional(v.string()),
		time: v.optional(v.string()),
		flight: v.optional(v.string()),
		tripBookingId: v.optional(v.id('bookings')),
	})
);

export const sourceArgs = { bookingId: v.optional(v.id('bookings')), appointmentId: v.optional(v.id('appointments')) };

export type ReadCtx = QueryCtx | MutationCtx;

export type Order = Doc<'orders'>;

export type Line = Doc<'orderLines'>;

export type LineFields = Omit<Line, '_id' | '_creationTime' | 'orderId' | 'createdAt' | 'catalogUnitPrice'> & { catalogUnitPrice?: number };

export type JoinTable = 'bookings' | 'properties' | 'appointments' | 'services' | 'stayAddOns';

/** Source joins as plain reads: what every mutation uses, so nothing read before a write is reused after it. */
export function directReads(ctx: ReadCtx) {
	const get = <T extends JoinTable>(table: T) => (id: Id<T>) => ctx.db.get(table, id);
	return { booking: get('bookings'), property: get('properties'), appointment: get('appointments'), service: get('services'), stayAddOn: get('stayAddOns') };
}

export type OrderReads = ReturnType<typeof directReads>;

/** Query-only: one getOrder invocation shares each join's promise, including missing docs. */
export function orderReads(ctx: QueryCtx): OrderReads {
	const direct = directReads(ctx);
	function reuse<T extends JoinTable>(read: (id: Id<T>) => Promise<Doc<T> | null>) {
		const pending = new Map<Id<T>, Promise<Doc<T> | null>>();
		return (id: Id<T>) => {
			let result = pending.get(id);
			if (!result) pending.set(id, (result = read(id)));
			return result;
		};
	}
	return { booking: reuse(direct.booking), property: reuse(direct.property), appointment: reuse(direct.appointment), service: reuse(direct.service), stayAddOn: reuse(direct.stayAddOn) };
}

/** Why a booking or appointment row can't be paid as it stands. `changed` can be updated in place; `settled` and `gone` rows must go. */
export type SourceIssue = { kind: 'changed' | 'settled' | 'gone' | 'online'; message: string };

export const FEE_FIXED = 'A fee row keeps the amount it was added with. Remove it and add the fee again with the right amount.';

export const ATTACHED_PRICE = 'A stay is charged at its booked price. Set a custom price on the booking (Edit booking → Custom price), then update the row.';

export const ONLINE_CHECKOUT = 'Online checkout is in progress. Wait for it to finish or expire before taking payment at the desk.';

/** Orders are in baht; a price in another currency is refused rather than read as baht. */
export function assertBaht(currency: string, what: string) {
	if (currency !== CURRENCY) throw new ConvexError(`${what} is priced in ${currency}. Checkout takes ${CURRENCY} only.`);
}

export function oneSource(args: { bookingId?: Id<'bookings'>; appointmentId?: Id<'appointments'> }): OrderSource {
	if (Boolean(args.bookingId) === Boolean(args.appointmentId)) throw new ConvexError('Choose one booking or appointment');
	return args.bookingId ? { bookingId: args.bookingId } : { appointmentId: args.appointmentId! };
}

const swapOwner = v.object({ tillId: v.string(), ...paymentTabArgs });
export const swapOwnerArgs = { swapOwner: v.optional(swapOwner) };
type SwapOwner = Infer<typeof swapOwner>;
type EditActor = Pick<StaffActor, 'email'> & Partial<Pick<StaffActor, 'tokenIdentifier' | 'companyScope' | 'branchIds'>>;

/**
 * The order a first-write command changes. When it starts a new order, `customerId` (Checkout's
 * ?customer= payer) is checked and linked in the same transaction, as linkCustomer would; a refused
 * customer creates no order. With an existing order, `customerId` is ignored. Someone with their own
 * list may name only a customer it reaches, or one they added today.
 */
export async function orderForWrite(ctx: MutationCtx, args: { orderId?: Id<'orders'>; customerId?: Id<'customers'>; swapOwner?: SwapOwner }, actor: StaffActor): Promise<Order> {
	if (args.orderId || !args.customerId) return await editableOrder(ctx, args.orderId, actor, args.swapOwner);
	await requireReach(ctx, actor, args.customerId, { created: true });
	const customer = assertCustomerCanLink(await ctx.db.get(args.customerId));
	return await linkOrderCustomer(ctx, await insertOrder(ctx, actor.email), customer, actor.email);
}

/** The order to change, created on first use. Paid and void orders never change. */
export async function editableOrder(ctx: MutationCtx, orderId: Id<'orders'> | undefined, actor: EditActor, swap?: SwapOwner): Promise<Order> {
	if (!orderId) return await insertOrder(ctx, actor.email);
	const order = await ctx.db.get(orderId);
	const sellsAt = orderSellingBranch(order);
	if (!order || sellsAt && !actor.companyScope && !actor.branchIds?.includes(sellsAt)) {
		throw new ConvexError('Order not found');
	}
	if (!orderAllows('edit', order.status)) throw new ConvexError(closedOrderMessage(order.status));
  if (order.activeAttemptId) {
    const { activeAttemptId } = order;
    const attempt = swap ? await readOrderProjection(ctx, () => ctx.db.get(activeAttemptId)) : null;
    if (!swap || !attempt || attempt.status !== 'refused' || attempt.refusal?.code !== 'swap_requested' ||
        !await ownsPaymentAttempt(attempt, actor, swap)) {
      throw new ConvexError({ code: 'payment_in_progress', message: 'Resolve the payment in progress before changing this order.' });
    }
  }
  assertNoOnlinePayment(order);
	// Every draft edit comes through here: what its payer and its guests owe may change (a failed edit rolls this back).
	await markBillChaseStale(ctx, order);
	return order;
}

export async function editableLine(ctx: MutationCtx, lineId: Id<'orderLines'>, actor: EditActor, swap?: SwapOwner) {
	const line = await ctx.db.get(lineId);
	if (!line) throw new ConvexError('Item not found');
	const order = await editableOrder(ctx, line.orderId, actor, swap);
	return { line, order };
}

export function orderCouponUnavailable(problem: PosCouponProblem, couponCode?: string): never {
	// `args`: what a payment attempt's refusal keeps of the problem (paymentRefusal), for the coupon report.
	throw new ConvexError({ code: 'coupon_unavailable', message: posCouponMessage(problem), problem, args: { problem: problem.code }, ...(couponCode ? { couponCode } : {}) });
}

type CouponQuoteLine = Pick<Line, 'kind' | 'unitPrice' | 'qty' | 'discount' | 'priceOverride' | 'couponDiscount' | 'bookingId' | 'fee'> & { _id: string; currency?: string };

/**
 * The order's selling branch for a coupon limited to branches (shop W12a): the stock branch while a
 * product or package row is on it, as refreshOrder keeps it. A services-only order has none.
 */
export function couponSellingBranch(order: Pick<Doc<'orders'>, 'stockBranchId'>, lines: readonly Pick<Line, 'kind'>[]) {
	return lines.some(line => line.kind === 'product' || line.kind === 'package') ? order.stockBranchId : undefined;
}

/**
 * Frozen benefit and eligibility, live status and counters, and the real business date; drafts
 * reserve nothing. The usage limit and budget always come from the current version: they are how
 * a marketer stops a promotion, so lowering them stops open orders too. The order's stored currency
 * and selling branch are checked against the version's (shop W12a).
 */
export async function quoteOrderCoupon(ctx: ReadCtx, order: Pick<Doc<'orders'>, 'currency' | 'stockBranchId'> & Partial<Pick<Doc<'orders'>, '_id' | 'customerId' | 'promotion'>>, lines: CouponQuoteLine[], couponId: Id<'coupons'>, version: number, extraBookingId?: Id<'bookings'>, booking: (id: Id<'bookings'>) => Promise<Doc<'bookings'> | null> = id => ctx.db.get(id), today = resortTodayIso()): Promise<OrderCouponResult> {
	const coupon = await ctx.db.get(couponId);
	if (!coupon) return { ok: false, problem: { code: 'not_found' } };
	const rules = await couponVersion(ctx, couponId, version);
	const limits = coupon.currentVersion === version ? rules : await couponVersion(ctx, couponId, coupon.currentVersion);
	let usedOnAttachedStay = false;
	const attachedStays = new Set(lines.flatMap(line => line.bookingId ? [line.bookingId] : []));
	if (extraBookingId) attachedStays.add(extraBookingId);
	for (const bookingId of attachedStays) {
		if ((await booking(bookingId))?.promotion?.couponId === couponId) usedOnAttachedStay = true;
	}
	// A friend offer the order already holds keeps its frozen version (settings changes are for
	// new sales only), so removing the offer or turning invites off doesn't reprice it. Guest rules still apply.
	const heldInvite = coupon.system === 'invite' && order.promotion?.couponId === couponId && order.promotion.couponVersion === version;
	const result = evaluateOrderCoupon({
		lines: lines.map(line => ({ ...line, id: line._id })), today, usedOnAttachedStay,
		currency: order.currency, branchId: couponSellingBranch(order, lines),
		coupon: { ...rules, usageLimit: limits.usageLimit, discountBudget: limits.discountBudget, code: coupon.code, version, status: heldInvite ? 'active' : coupon.status,
			used: coupon.used, held: coupon.held, discountGranted: coupon.discountGranted, heldDiscount: coupon.heldDiscount }
	});
	// A friend offer also needs a guest who may use it, re-checked on every change and at payment.
	const invite = order.promotion?.couponId === couponId ? order.promotion.invite : undefined;
	if (!result.ok || !invite) return result;
	const problem = await orderInviteProblem(ctx, order, invite, rules);
	return problem ? { ok: false, problem } : result;
}

/**
 * Whether the order's customer may use the friend offer. The invite rules need someone
 * to check, so a walk-in sale, or a profile with neither phone nor email, can't use one.
 */
export async function orderInviteProblem(ctx: ReadCtx, order: Partial<Pick<Doc<'orders'>, '_id' | 'customerId'>>, invite: PromotionInvite, rules: Pick<Doc<'couponVersions'>, 'newGuest' | 'onePerGuest'>): Promise<PosCouponProblem | null> {
	const customer = order.customerId ? await ctx.db.get(order.customerId) : null;
	if (!customer || (!customer.emailNormalized && !customer.phoneDigits)) return { code: 'invite_needs_customer' };
	return inviteProblem(ctx, {
		invite, version: rules, exclude: order._id ? { orderId: order._id } : {},
		guest: { customerId: customer._id, emailNormalized: customer.emailNormalized, phoneDigits: customer.phoneDigits },
	});
}

/** Only changed shares are written; absent shares stay absent on excluded rows. */
export async function writeCouponShares(ctx: MutationCtx, lines: Line[], result: OrderCouponResult | null) {
	const shares = new Map(result?.ok ? result.allocation.map(share => [share.lineId, share.discount]) : []);
	for (const line of lines) {
		const couponDiscount = shares.get(line._id);
		if (line.couponDiscount !== couponDiscount) await ctx.db.patch(line._id, { couponDiscount });
		line.couponDiscount = couponDiscount;
	}
}

/**
 * What refreshOrder would make of an unpaid bill's rows for the payer on `order`, writing nothing: the
 * member percents, then the coupon's shares over what they leave. The Money tab quotes a bill with this.
 */
export async function priceRows(ctx: ReadCtx, order: Doc<'orders'>, rows: Line[], couponBookingId?: Id<'bookings'>) {
	// An order with no payer and no member price yet has nothing to read for one.
	const members = order.customerId || rows.some(line => line.memberDiscount) ? await quoteMemberShares(ctx, order, rows) : new Map<string, never>();
	const lines: Line[] = rows.map(line => ({ ...line, memberDiscount: members.get(line._id) }));
	if (!order.promotion) return { order, lines, members, coupon: null };
	const coupon = await quoteOrderCoupon(ctx, order, lines, order.promotion.couponId, order.promotion.couponVersion, couponBookingId);
	const shares = new Map(coupon.ok ? coupon.allocation.map(share => [share.lineId, share.discount]) : []);
	for (const line of lines) line.couponDiscount = shares.get(line._id);
	const promotion = { ...order.promotion, discount: coupon.ok ? coupon.discount : 0, problem: coupon.ok ? undefined : coupon.problem };
	return { order: { ...order, promotion }, lines, members, coupon };
}

/** Keeps the order's item count, total and due in step with its lines, and marks it changed. */
export async function refreshOrder(ctx: MutationCtx, orderId: Id<'orders'>, couponBookingId?: Id<'bookings'>) {
	const [order, lines] = await Promise.all([ctx.db.get(orderId), orderLines(ctx, orderId)]);
	if (!order || !isOpenOrder(order)) throw new Error('Only an unpaid order can be refreshed');
	// Member prices first (Customers Phase 4d): the coupon discounts what they leave.
	const priced = await priceRows(ctx, order, lines, couponBookingId);
	await writeMemberShares(ctx, lines, priced.members);
	if (order.promotion) {
		const result = priced.coupon!;
		await writeCouponShares(ctx, lines, result);
		// The code can be renamed before its first use; show the one the coupon has now. A friend offer shows its invite code.
		const code = order.promotion.invite ? order.promotion.code : (await ctx.db.get(order.promotion.couponId))?.code ?? order.promotion.code;
		await ctx.db.patch(orderId, { promotion: { ...order.promotion, code, discount: result.ok ? result.discount : 0, problem: result.ok ? undefined : result.problem } });
	}
	const totals = orderTotals(lines);
	assertOrderSize(totals);
	// An emptied bill is for the next guest: a voucher entered for the last one goes with its rows.
	const enteredVouchers = lines.length ? order.enteredVouchers : undefined;
	// An explicit booking-owned order keeps its identity when emptied. A link acquired only
	// by attaching a row lasts as long as at least one row still belongs to that source.
	let releaseSource = order?.implicitSourceLink === true;
	if (releaseSource) {
		for (const line of lines) {
			if (order!.bookingId && line.bookingId === order!.bookingId) { releaseSource = false; break; }
			const appointmentId = line.appointmentId ?? line.feeAppointmentId;
			if (!appointmentId) continue;
			if (order!.appointmentId === appointmentId) { releaseSource = false; break; }
			if (order!.bookingId && (await ctx.db.get(appointmentId))?.bookingId === order!.bookingId) { releaseSource = false; break; }
		}
	}
	await ctx.db.patch(orderId, {
		...(releaseSource ? { bookingId: undefined, appointmentId: undefined, implicitSourceLink: undefined } : {}),
		...(order.stockBranchId && !lines.some(line => line.kind === 'product' || line.kind === 'package' || line.retailRange) ? { stockBranchId: undefined } : {}),
		// A credit branch lasts while a voucher or top-up row, an entered voucher or a payment (which may spend credit) holds it.
		...(order.creditBranchId && !order.activeAttemptId && !holdsCreditBranch({ enteredVouchers }, lines) ? { creditBranchId: undefined } : {}),
		enteredVouchers,
		itemCount: lines.reduce((n, line) => n + line.qty, 0),
		total: totals.total,
		due: totals.due,
		// Keep an empty swap in the existing unpaid-order index until its money is resolved.
		hasItems: lines.length > 0 || order?.activeAttemptId !== undefined,
		revision: order!.revision + 1,
		updatedAt: Date.now()
	});
}

export async function assertRoom(ctx: MutationCtx, orderId: Id<'orders'>, rows = 1) {
	if ((await orderLines(ctx, orderId)).length + rows > MAX_LINES) throw new ConvexError(`An order holds at most ${MAX_LINES} items`);
}

export function cleanText(value: string | undefined, label: string, max = 200) {
	const trimmed = value?.trim();
	if (trimmed && trimmed.length > max) throw new ConvexError(`${label} must be at most ${max} characters`);
	return trimmed || undefined;
}

/** What a row was, for order history: every business field, nothing derived. */
export function lineSnapshot(line: LineFields | Line) {
	const fields = {
		kind: line.kind, name: line.name, detail: line.detail, staffNote: line.staffNote, flight: line.flight, unitPrice: line.unitPrice, currency: line.currency, qty: line.qty,
		discount: line.discount, priceOverride: line.priceOverride ? { price: line.priceOverride.price, note: line.priceOverride.note } : undefined,
		staffId: line.staffId, sellerId: line.sellerId, startAt: line.startAt, serviceDate: line.schedule?.date, serviceTime: line.schedule?.time,
		serviceId: line.serviceId, durationMin: line.durationMin, propertyId: line.propertyId,
		stayAddOnId: line.stayAddOnId, vatProfile: line.vatProfile,
		bookingId: line.bookingId, appointmentId: line.appointmentId, addOnAppointmentId: line.addOnAppointmentId, serviceAddOnId: line.serviceAddOnId, deposit: line.deposit,
		feeAppointmentId: line.feeAppointmentId, feeKind: line.fee?.kind,
		...('_id' in line ? { lineId: line._id } : {})
	};
	return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/**
 * Ordinary order edits (rows added, changed, removed, cleared) in the shared history
 * (recordChanges, entity type `order`), in the same transaction as the edit. Money events
 * (payment, void, price overrides, source updates) stay in orderAudit and orderCorrections.
 */
export async function logOrder(ctx: MutationCtx, orderId: Id<'orders'>, actor: string, kind: string, change: { before?: unknown; after?: unknown; reason?: string }) {
	await appendRecordHistory(ctx, {
		entityType: 'order', entityId: orderId, actor, kind,
		...(change.reason ? { reason: change.reason } : {}),
		...(change.before !== undefined ? { before: change.before } : {}),
		...(change.after !== undefined ? { after: change.after } : {})
	});
}

export function appointmentAttachable(appointment: Doc<'appointments'>) {
	if (appointment.rangeOffer) return false;
	return appointment.paymentStatus === 'unpaid' && appointment.status !== 'cancelled' && appointment.status !== 'no_show';
}

export function appointmentRangePosReason(appointment: Doc<'appointments'>): string | null {
	if (!appointment.rangeOffer) return null;
	if (!appointment.rangeFinal) return 'Set the final price within the agreed range on the appointment before taking the balance.';
	return 'Settle ranged service deposits and balances from the appointment sheet or guest payment link so the deposit is credited accurately.';
}

export function bookingCheckoutBlock(booking: Doc<'bookings'>) {
	if (checkoutExpiresAt(booking) > Date.now()) return ONLINE_CHECKOUT;
	// W1a: a guest transfer check holds the stay; only its own confirmation may post it.
	return booking.activeTransferCheckId ? TRANSFER_CHECK_OPEN : null;
}

export function bookingClosedReason(booking: Doc<'bookings'>) {
	if (booking.status === 'cancelled') return 'This booking was cancelled';
	if (booking.paymentStatus === 'failed') return 'This booking’s payment failed; reopen it first';
	if (booking.paymentStatus === 'refunded' && !isDocumentedLiveRefund(booking)) return 'This booking was marked refunded without refund amounts; reopen it first';
	return null;
}

export const bookingClosed = (booking: Doc<'bookings'>) => bookingClosedReason(booking) !== null;

/** Open to charges and still owing something (net of refunds and waived provider charges). */
export function bookingPayable(booking: Doc<'bookings'>) {
	return !bookingClosed(booking) && bookingBalance(booking).owed > 0;
}

export async function bookingLine(ctx: ReadCtx, booking: Doc<'bookings'>, reads: OrderReads = directReads(ctx)) {
	const property = await reads.property(booking.propertyId);
	const { paid } = bookingBalance(booking);
	return {
		kind: 'booking' as const,
		bookingId: booking._id,
		name: `Stay · ${property?.name ?? 'Villa'}`,
		detail: `${booking.checkIn} → ${booking.checkOut} · ${booking.nights} ${booking.nights === 1 ? 'night' : 'nights'}${booking.confirmationCode ? ` · ${booking.confirmationCode}` : ''}${booking.providerRefundWaived ? ` · ${booking.providerRefundWaived / 100} ${booking.currency} refunded charge waived` : ''}${booking.rangeFinal ? ` · ${booking.rangeFinal.condition}` : ''}`,
		unitPrice: bookingChargeTotal(booking),
		// Booking overrides are authorized by operations (Owner/Manager); checkout starts at that agreed charge.
		catalogUnitPrice: bookingChargeTotal(booking),
		currency: booking.currency,
		qty: 1,
		...(paid > 0 ? { deposit: paid } : {})
	};
}

export function lineDuration(line: Pick<Line, 'durationMin' | 'kind' | 'detail'>) {
	if (line.durationMin !== undefined) return line.durationMin;
	// Walk-in lines already saved the purchased duration in their catalogue detail.
	const detailDuration = line.kind === 'service' && /^(\d+) min$/.exec(line.detail ?? '');
	return detailDuration ? Number(detailDuration[1]) : undefined;
}

export async function bookedServiceName(ctx: ReadCtx, appointment: Doc<'appointments'>, reads: OrderReads = directReads(ctx)) {
	return appointment.serviceNameSnapshot ?? (await reads.service(appointment.serviceId))?.name ?? 'Appointment';
}

export async function appointmentLine(ctx: ReadCtx, appointment: Doc<'appointments'>) {
	const { date, time } = resortLocalParts(appointment.start);
	const durationMin = serviceMinutes(appointment);
	return {
		kind: 'appointment' as const,
		appointmentId: appointment._id,
		serviceId: appointment.serviceId,
		durationMin,
		name: await bookedServiceName(ctx, appointment),
		detail: `${date} ${time} · ${durationMin} min · ${appointment.confirmationCode}`,
		unitPrice: appointment.price,
		catalogUnitPrice: appointment.price,
		currency: appointment.currency,
		qty: 1,
		staffId: appointment.staffId,
		startAt: appointment.start
	};
}

/**
 * A row for each add-on of the visit, at the price it was sold at. An `appointment` row without the visit's own
 * fields: it is discounted and taxed as the massage is, but charges, refunds and pays nothing of the massage.
 */
export async function visitAddOnLines(ctx: ReadCtx, appointment: Doc<'appointments'>) {
	if (!appointment.addOns?.length) return [];
	const detail = `With ${await bookedServiceName(ctx, appointment)}`;
	return appointment.addOns.map(addOn => ({
		kind: 'appointment' as const, addOnAppointmentId: appointment._id, serviceAddOnId: addOn.addOnId, name: addOn.name, detail,
		unitPrice: addOn.price, catalogUnitPrice: addOn.price, currency: appointment.currency, qty: 1,
	}));
}

/** Whether the visit's own row still says what the visit says. Its add-ons have rows of their own. */
export const visitRowCurrent = (line: Line, appointment: Doc<'appointments'>) => line.durationMin !== undefined
	&& appointment.currency === line.currency && appointment.price === (line.coverage?.priceBefore ?? line.unitPrice) && appointment.serviceId === line.serviceId
	&& appointment.staffId === line.staffId && appointment.start === line.startAt && serviceMinutes(appointment) === line.durationMin;

/** A visit's row, or its add-on's: gone, paid meanwhile or changed. `metered`: the settlement check's read budget. */
async function visitIssue(ctx: ReadCtx, line: Line, appointment: Doc<'appointments'> | null, metered: boolean): Promise<SourceIssue | null> {
	if (!appointment) return { kind: 'gone', message: 'This appointment no longer exists. Remove it from the order.' };
	const rangedReason = appointmentRangePosReason(appointment);
	if (rangedReason) return { kind: 'settled', message: `${rangedReason} Remove it from the order.` };
	if ((appointment.stripeCheckoutExpiresAt ?? 0) > Date.now()) return { kind: 'online', message: ONLINE_CHECKOUT };
	if (!appointmentAttachable(appointment)) return { kind: 'settled', message: 'This appointment was paid or cancelled since it was added. Remove it from the order.' };
	if (line.addOnAppointmentId) {
		const sold = appointment.addOns?.find(addOn => addOn.addOnId === line.serviceAddOnId);
		if (!sold) return { kind: 'gone', message: `${line.name} was taken off the appointment. Remove it from the order.` };
		return sold.price === line.unitPrice && appointment.currency === line.currency ? null
			: { kind: 'changed', message: `The price of ${line.name} changed since it was added. Update the row and review the total.` };
	}
	if (line.durationMin === undefined) return { kind: 'changed', message: 'Update the row to confirm the appointment duration and review the total.' };
	if (!visitRowCurrent(line, appointment)) {
		return { kind: 'changed', message: 'The appointment changed since it was added (service, therapist, time, duration or price). Update the row and review the total.' };
	}
	if (!appointment.addOns?.length) return null;
	const read = () => addOnRows(ctx, line.orderId, appointment);
	const rows = new Set((metered ? await readOrderProjection(ctx, read) : await read()).map(row => row.serviceAddOnId));
	const missing = appointment.addOns.filter(addOn => !rows.has(addOn.addOnId)).map(addOn => addOn.name);
	return missing.length ? { kind: 'changed', message: `${missing.join(', ')} ${missing.length === 1 ? 'isn’t' : 'aren’t'} on this bill yet. Update the row and review the total.` } : null;
}

/**
 * Whether a booking or appointment row still matches its source. Rows are a snapshot taken when
 * they were added; payment is refused until a changed row is updated (or a settled one removed),
 * so a stay edited, paid online or cancelled meanwhile is never charged stale or twice.
 */
export async function sourceIssue(ctx: ReadCtx, line: Line, reads: OrderReads = directReads(ctx), meterFees = false): Promise<SourceIssue | null> {
	if (line.bookingId) {
		const booking = await reads.booking(line.bookingId);
		if (!booking) return { kind: 'gone', message: 'This booking no longer exists. Remove it from the order.' };
		const closed = bookingClosedReason(booking);
		if (closed) return { kind: 'settled', message: `${closed}. Remove it from the order.` };
		if (!bookingPayable(booking)) return { kind: 'settled', message: 'This stay was paid since it was added. Remove it from the order.' };
		const blocked = bookingCheckoutBlock(booking);
		if (blocked) return { kind: 'online', message: blocked };
		const fresh = await bookingLine(ctx, booking, reads);
		if (
			fresh.currency !== line.currency || fresh.name !== line.name || fresh.detail !== line.detail ||
			fresh.unitPrice !== line.unitPrice || (fresh.deposit ?? 0) !== (line.deposit ?? 0)
		) {
			return { kind: 'changed', message: 'The booking changed since it was added (villa, dates, price or deposit). Update the row and review the total.' };
		}
	}
	const visitId = line.appointmentId ?? line.addOnAppointmentId;
	if (visitId) return await visitIssue(ctx, line, await reads.appointment(visitId), meterFees);
	if (line.feeAppointmentId && line.fee) {
		const appointment = await reads.appointment(line.feeAppointmentId);
		if (!appointment) return { kind: 'gone', message: 'The appointment this fee is for no longer exists. Remove the fee from the order.' };
		const blocked = feeBlocker(appointment, line.fee.kind) ?? feePriceBlocker(line.unitPrice, appointment) ?? otherFeeMessage((await liveFees(ctx, appointment._id, line.orderId, meterFees))[0]);
		if (blocked) return { kind: 'settled', message: `${blocked} Remove the fee from the order.` };
	}
	return null;
}

export const isSourceRow = (line: Line) => Boolean(line.bookingId || line.appointmentId || line.addOnAppointmentId || line.feeAppointmentId);

/**
 * Makes an order with no booking of its own the order of the stay (or standalone appointment)
 * first charged on it, so opening that booking later finds this order. Skipped if that booking
 * already has another open order of its own, usually the empty one created with it: that order
 * stays the booking's (for later extras), and this one still lists the booking because it charges
 * it (see orderSourceRefs).
 */
export async function linkFirstSource(ctx: MutationCtx, order: Order, source: OrderSource, appointment?: Doc<'appointments'>) {
	if (order.bookingId || order.appointmentId) return;
	const bookingId = 'bookingId' in source ? source.bookingId : appointment?.bookingId;
	const link: OrderSource = bookingId ? { bookingId } : source;
	const other = await linkedOpenOrder(ctx, link);
	if (other && other._id !== order._id) return;
	await ctx.db.patch(order._id, { ...('bookingId' in link ? { bookingId: link.bookingId } : { appointmentId: link.appointmentId }), implicitSourceLink: true });
}

/** A bill with a package or a package session takes no stay: a stay is paid on its own bill. */
export async function assertNoPackages(ctx: MutationCtx, orderId: Id<'orders'>) {
	if ((await orderLines(ctx, orderId)).some(line => line.kind === 'package' || line.coverage)) {
		refuse('PACKAGE_NOT_ALLOWED', 'This bill has a package. Put the stay on its own bill.');
	}
}

/** Charges a booking or appointment on the order. Customer and guest details are left alone. */
async function prepareAttach(ctx: MutationCtx, order: Order, source: OrderSource, actor: StaffActor) {
	await requireSource(ctx, actor, order, source);
	await assertRoom(ctx, order._id);
	let line: LineFields;
	let addOns: Awaited<ReturnType<typeof visitAddOnLines>> = [];
	let appointment: Doc<'appointments'> | undefined;
	const other = await openOrderCharging(ctx, source);
	const what = 'bookingId' in source ? 'This booking' : 'This appointment';
	if (other) throw new ConvexError(other._id === order._id ? `${what} is already on this order` : `${what} is already on ${orderTitle(other.orderNumber)}`);
	if ('bookingId' in source) {
		const booking = await ctx.db.get(source.bookingId);
		if (!booking) throw new ConvexError('Booking not found');
		if (!bookingPayable(booking)) throw new ConvexError('This booking has nothing left to pay');
		const blocked = bookingCheckoutBlock(booking);
		if (blocked) throw new ConvexError(blocked);
		assertBaht(booking.currency, 'This booking');
		await assertNoPackages(ctx, order._id);
		line = await bookingLine(ctx, booking);
	} else {
		appointment = (await ctx.db.get(source.appointmentId)) ?? undefined;
		if (!appointment) throw new ConvexError('Appointment not found');
		assertVisitReturnAvailable(appointment);
		const rangedReason = appointmentRangePosReason(appointment);
		if (rangedReason) throw new ConvexError(rangedReason);
		if ((appointment.stripeCheckoutExpiresAt ?? 0) > Date.now()) throw new ConvexError(ONLINE_CHECKOUT);
		if (!appointmentAttachable(appointment)) throw new ConvexError('This appointment has nothing left to pay');
		assertBaht(appointment.currency, 'This appointment');
		addOns = await visitAddOnLines(ctx, appointment);
		if (addOns.length) await assertRoom(ctx, order._id, 1 + addOns.length);
		line = await appointmentLine(ctx, appointment);
	}
	// Only this new source line is subject to the cashier ceiling; approved existing rows stay usable.
	await assertCashierDiscount(ctx, actor, line);
	return { line, addOns, appointment };
}

/** Skip only pre-write string refusals. Errors after the first write abort the transaction. */
export async function attachTo(ctx: MutationCtx, order: Order, source: OrderSource, actor: StaffActor, skipUnavailable = false) {
  let prepared: Awaited<ReturnType<typeof prepareAttach>>;
  try { prepared = await prepareAttach(ctx, order, source, actor); }
  catch (error) {
    if (skipUnavailable && error instanceof ConvexError && typeof error.data === 'string') return error.data;
    throw error;
  }
  const { line, addOns, appointment } = prepared;
	const lineId = await ctx.db.insert('orderLines', { orderId: order._id, ...line, catalogUnitPrice: line.catalogUnitPrice ?? line.unitPrice, createdAt: Date.now() });
	for (const addOn of addOns) await ctx.db.insert('orderLines', { orderId: order._id, ...addOn, createdAt: Date.now() });
	await linkFirstSource(ctx, order, source, appointment);
	await markChaseStale(ctx, [await sourceGuest(ctx, line)]);
	await refreshOrder(ctx, order._id);
	await logOrder(ctx, order._id, actor.email, 'source_attached', { after: { ...lineSnapshot(line), lineId, ...(addOns.length ? { addOns: addOns.map(addOn => ({ name: addOn.name, unitPrice: addOn.unitPrice })) } : {}) } });
	return null;
}

/** The newest paid order for a source, which a later charge on it follows. */
export async function lastPaidOrder(ctx: ReadCtx, source: OrderSource) {
	return (await ordersForSource(ctx, source)).find((order) => order.status === 'paid');
}

/**
 * A booking an order is for, as checkout, the orders list and the receipt show it. `linked` is
 * true for the order's own booking (`orders.bookingId` / `appointmentId`) and false for one it
 * only charges on a row.
 */
export type SourceRef = {
	kind: 'booking' | 'appointment';
	id: string;
	reference: string;
	guestName: string | undefined;
	guestPhone: string | undefined;
	guestEmail: string | undefined;
	name: string;
	linked: boolean;
	/** The stay an appointment was booked for, so its bill leads there too. */
	stayId?: Id<'bookings'>;
};

export async function stayRef(ctx: ReadCtx, bookingId: Id<'bookings'>, linked: boolean, reads: OrderReads = directReads(ctx)): Promise<SourceRef> {
	const booking = await reads.booking(bookingId);
	if (!booking) return { kind: 'booking', id: bookingId, reference: 'Deleted booking', guestName: undefined, guestPhone: undefined, guestEmail: undefined, name: 'Stay', linked };
	const property = await reads.property(booking.propertyId);
	return {
		kind: 'booking', id: booking._id, reference: booking.confirmationCode ?? `${booking.checkIn} → ${booking.checkOut}`,
		guestName: booking.guestName, guestPhone: booking.guestPhone || undefined, guestEmail: booking.guestEmail, name: `Stay · ${property?.name ?? 'Villa'}`, linked
	};
}

export async function appointmentRef(ctx: ReadCtx, appointmentId: Id<'appointments'>, linked: boolean, found?: Doc<'appointments'> | null, reads: OrderReads = directReads(ctx)): Promise<SourceRef> {
	const appointment = found === undefined ? await reads.appointment(appointmentId) : found;
	if (!appointment) return { kind: 'appointment', id: appointmentId, reference: 'Deleted appointment', guestName: undefined, guestPhone: undefined, guestEmail: undefined, name: 'Appointment', linked };
	return {
		kind: 'appointment', id: appointment._id, reference: appointment.confirmationCode,
		guestName: appointment.guestName || undefined, guestPhone: appointment.guestPhone || undefined, guestEmail: appointment.guestEmail, name: await bookedServiceName(ctx, appointment, reads), linked,
		...(appointment.bookingId ? { stayId: appointment.bookingId } : {})
	};
}

/**
 * The bookings an order is for, from what is actually linked and charged, never guessed:
 * 1. its own booking (`orders.bookingId` or `appointmentId`), if it has one;
 * 2. then each other stay charged on its rows, in row order;
 * 3. then each charged appointment, unless its stay is already listed (it is part of that booking).
 * The first is what checkout shows as the order's booking. A sale that charges a stay whose own
 * (empty) order was made with the booking therefore shows that stay, without moving the booking's
 * order. Paid rows never change, so a receipt keeps the same references.
 */
export async function orderSourceRefs(ctx: ReadCtx, order: Order, lines: Array<Pick<Line, 'bookingId' | 'appointmentId'>>, reads: OrderReads = directReads(ctx)): Promise<SourceRef[]> {
	const refs: SourceRef[] = [];
	const stays = new Set<Id<'bookings'>>();
	const appointments = new Set<Id<'appointments'>>();
	if (order.bookingId) {
		stays.add(order.bookingId);
		refs.push(await stayRef(ctx, order.bookingId, true, reads));
	} else if (order.appointmentId) {
		appointments.add(order.appointmentId);
		refs.push(await appointmentRef(ctx, order.appointmentId, true, undefined, reads));
	}
	for (const { bookingId } of lines) {
		if (!bookingId || stays.has(bookingId)) continue;
		stays.add(bookingId);
		refs.push(await stayRef(ctx, bookingId, false, reads));
	}
	for (const { appointmentId } of lines) {
		if (!appointmentId || appointments.has(appointmentId)) continue;
		appointments.add(appointmentId);
		const appointment = await reads.appointment(appointmentId);
		if (appointment?.bookingId && stays.has(appointment.bookingId)) continue;
		refs.push(await appointmentRef(ctx, appointmentId, false, appointment, reads));
	}
	return refs;
}

export async function customerName(ctx: ReadCtx, order: Order) {
	if (order.amendedCustomer !== undefined) return order.amendedCustomer?.name;
	if (order.customerSnapshot) return order.customerSnapshot.name;
	if (order.customerId) return (await ctx.db.get(order.customerId))?.name ?? 'Deleted customer';
	return undefined;
}

export async function remaining(ctx: ReadCtx, order: Order) {
	if (!isOpenOrder(order)) return 0;
	return order.due;
}

/** A villa's first real picture, its photo in the catalog; undefined when it has none. */
export function villaPhoto(property: Doc<'properties'> | null): string | undefined {
	return property ? realPictures(property.images)[0] : undefined;
}

/**
 * The photo shown beside an order row: its service's, its stay add-on's, its room's, or the booked villa's first image.
 * Display only, read as the catalog is now; it is never copied onto the row or its receipt.
 */
export async function linePhoto(ctx: ReadCtx, line: Line, reads: OrderReads = directReads(ctx)) {
	if (line.serviceId) return (await reads.service(line.serviceId))?.imageUrl;
	if (line.stayAddOnId) return (await reads.stayAddOn(line.stayAddOnId))?.imageUrl;
	const propertyId = line.propertyId ?? (line.bookingId ? (await reads.booking(line.bookingId))?.propertyId : undefined);
	return propertyId ? villaPhoto(await reads.property(propertyId)) : undefined;
}

export const MAX_TRIP_STAY_ORDERS = 200;

/** Summary of a stay referenced by `orders.tripBookingId` (separate sale; never charges the stay). */
export async function tripStayView(ctx: ReadCtx, bookingOrId: Id<'bookings'> | Doc<'bookings'>, reads: OrderReads = directReads(ctx)) {
	const booking = typeof bookingOrId === 'string' ? await reads.booking(bookingOrId) : bookingOrId;
	if (!booking) return null;
	const property = await reads.property(booking.propertyId);
	const propertyName = property?.name ?? 'Villa';
	return {
		bookingId: booking._id,
		propertyId: booking.propertyId,
		propertyName,
		name: `Stay · ${propertyName}`,
		checkIn: booking.checkIn,
		checkOut: booking.checkOut,
		nights: booking.nights,
		guests: booking.guests,
		confirmationCode: booking.confirmationCode ?? null,
		reference: booking.confirmationCode ?? `${booking.checkIn} → ${booking.checkOut}`,
		guestName: booking.guestName,
		balanceOwed: Math.max(0, bookingBalance(booking).owed),
		currency: booking.currency,
	};
}

/**
 * Units of each stay add-on already on active or paid orders referencing `tripBookingId`
 * (excluding `excludeOrderId` when given, and excluding voided or discarded orders).
 * Refuses explicitly if the stay exceeds `MAX_TRIP_STAY_ORDERS` active or paid orders instead of silently truncating.
 */
export async function stayAddOnUsedByStay(
	ctx: ReadCtx,
	tripBookingId: Id<'bookings'>,
	options: { excludeOrderId?: Id<'orders'>; metered?: boolean } = {},
): Promise<Map<Id<'stayAddOns'>, number>> {
	const read = <T>(fn: () => Promise<T>) => (options.metered ? readOrderProjection(ctx, fn) : fn());
	const [drafts, paid] = await Promise.all([
		read(() =>
			ctx.db
				.query('orders')
				.withIndex('by_tripBookingId_and_status', (q) => q.eq('tripBookingId', tripBookingId).eq('status', 'draft'))
				.take(MAX_TRIP_STAY_ORDERS + 1),
		),
		read(() =>
			ctx.db
				.query('orders')
				.withIndex('by_tripBookingId_and_status', (q) => q.eq('tripBookingId', tripBookingId).eq('status', 'paid'))
				.take(MAX_TRIP_STAY_ORDERS + 1),
		),
	]);
	if (drafts.length > MAX_TRIP_STAY_ORDERS || paid.length > MAX_TRIP_STAY_ORDERS) {
		refuse('trip_stay_order_limit', 'Too many orders on this stay to add another add-on. Tell the owner.');
	}
	const orders = [...drafts, ...paid];
	const counts = new Map<Id<'stayAddOns'>, number>();
	for (const order of orders) {
		if (order._id === options.excludeOrderId) continue;
		if (order.guestSource?.kind === 'villa_menu') continue;
		const rows = await read(() =>
			ctx.db.query('orderLines').withIndex('by_orderId_and_kind', (q) => q.eq('orderId', order._id).eq('kind', 'stay_addon')).take(MAX_LINES),
		);
		for (const row of rows) {
			if (!row.stayAddOnId) continue;
			const remainingUnits = await unitsKept(ctx, order, row, read);
			if (remainingUnits > 0) {
				counts.set(row.stayAddOnId, (counts.get(row.stayAddOnId) ?? 0) + remainingUnits);
			}
		}
	}
	return counts;
}

/**
 * Verifies a stay add-on is offered for `targetBooking`'s villa and that adding `addQty` stays within
 * the per-stay or per-property cap (counting both `existingLines` and other open/paid orders on the stay).
 */
export async function assertStayAddOnQuantityAllowed(
	ctx: ReadCtx,
	order: Pick<Order, '_id'>,
	existingLines: readonly Line[],
	addOn: Doc<'stayAddOns'>,
	addQty: number,
	targetBooking: Doc<'bookings'> | null,
	options: { usedByStay?: ReadonlyMap<Id<'stayAddOns'>, number>; metered?: boolean } = {},
) {
	const max = stayAddOnMaxForProperty(addOn, targetBooking?.propertyId);
	if (max === null) return;
	if (max === 0) {
		refuse('stay_addon_not_offered', `${addOn.name} is not offered for this villa.`);
	}
	const onOrder = stayAddOnQtyOnOrder(existingLines, addOn._id);
	const onOtherOrders = targetBooking
		? (options.usedByStay ?? await stayAddOnUsedByStay(ctx, targetBooking._id, { excludeOrderId: order._id, metered: options.metered })).get(addOn._id) ?? 0
		: 0;
	if (onOrder + onOtherOrders + addQty > max) {
		refuse('stay_addon_limit', `At most ${max} of ${addOn.name} can be added for this stay.`);
	}
}

/**
 * Verifies an order's linked `tripBookingId` stay is still live and every `stay_addon` row on the
 * order respects its villa scope and per-stay/per-property cap (shared by payment review and settlement).
 */
export async function assertOrderStayAddOnsAllowed(
	ctx: ReadCtx,
	order: Order,
	lines: readonly Line[],
	options: {
		booking?: (id: Id<'bookings'>) => Promise<Doc<'bookings'> | null>;
		stayAddOn?: (id: Id<'stayAddOns'>) => Promise<Doc<'stayAddOns'> | null>;
		metered?: boolean;
	} = {},
) {
	const totals = sumStayAddOnQuantities(lines);
	if (!totals.size) return;
	const readBooking = options.booking ?? ((id: Id<'bookings'>) => ctx.db.get(id));
	const readAddOn = options.stayAddOn ?? ((id: Id<'stayAddOns'>) => ctx.db.get(id));
	let tripBooking: Doc<'bookings'> | null = null;
	if (order.tripBookingId) {
		tripBooking = await readBooking(order.tripBookingId);
		if (!tripBooking) refuse('trip_stay_unavailable', 'The linked stay no longer exists.');
		if (tripBooking.status === 'cancelled') refuse('trip_stay_cancelled', 'This booking was cancelled.');
	}
	const usedByStay = tripBooking
		? await stayAddOnUsedByStay(ctx, tripBooking._id, { excludeOrderId: order._id, metered: options.metered })
		: undefined;
	for (const [stayAddOnId, qty] of totals) {
		const addOn = await readAddOn(stayAddOnId as Id<'stayAddOns'>);
		if (!addOn) refuse('stay_addon_unavailable', 'This stay add-on is no longer offered.');
		await assertStayAddOnQuantityAllowed(ctx, order, [], addOn, qty, tripBooking, { usedByStay, metered: options.metered });
	}
}

/** Stable catalog dependencies stay separate from frequently edited order lines. */
export async function catalogItems(ctx: QueryCtx) {
	const [services, properties, stayAddOns, staff] = await Promise.all([
		ctx.db.query('services').withIndex('by_status', (q) => q.eq('status', 'active')).take(200),
		ctx.db.query('properties').withIndex('by_status', (q) => q.eq('status', 'active')).take(100),
		ctx.db.query('stayAddOns').withIndex('by_status', (q) => q.eq('status', 'active')).take(100),
		ctx.db.query('staff').withIndex('by_status', (q) => q.eq('status', 'active')).take(200)
	]);
	// Only baht prices can go on an order (see assertBaht). A service's description and a villa's tagline aren't shown at the till, so they aren't sent.
	return {
		services: services.filter((s) => s.currency === CURRENCY).map((s) => ({ _id: s._id, name: s.name, category: s.category, durationMin: s.durationMin, price: s.price, ...(s.rangedPrice ? { rangedPrice: s.rangedPrice } : {}), options: serviceOptions(s), currency: s.currency, staffIds: s.staffIds, imageUrl: s.imageUrl })),
		rooms: properties.filter((p) => p.currency === CURRENCY).map((p) => {
			const { price, fullPrice }: ReturnType<typeof shownPrice> = p.rangedPrice ? { price: p.pricePerNight } : shownPrice(p);
			return { _id: p._id, name: p.name, price, ...(fullPrice ? { fullPrice } : {}), ...(p.rangedPrice ? { rangedPrice: p.rangedPrice } : {}), currency: p.currency, maxGuests: p.maxGuests, imageUrl: villaPhoto(p) };
		}),
		stayAddOns: stayAddOns
			.filter((a) => a.currency === CURRENCY)
			.sort((a, b) => a.createdAt - b.createdAt)
			.map((a) => ({
				_id: a._id,
				name: a.name,
				description: a.description,
				price: a.price,
				currency: a.currency,
				chargeUnit: a.chargeUnit,
				vatProfile: a.vatProfile,
				limit: a.limit,
				propertyScope: a.propertyScope,
				propertyIds: a.propertyIds,
				requiresConfirmation: a.requiresConfirmation,
				imageUrl: a.imageUrl,
			})),
		/** No non-stay extras catalog exists yet; the Extras tab lists Stay add-ons and Custom item. */
		extras: [] as Array<{ name: string; price: number; category: string }>,
		staff: staff.map((s) => ({ _id: s._id, name: s.name, color: s.color, ...(s.avatarUrl ? { avatarUrl: s.avatarUrl } : {}) }))
	};
}

/** Ranks the newest 300 order lines. Heavy: only the refresh cron and the first-deploy fallback call it. */
async function computeCatalogRanking(ctx: QueryCtx) {
	const recent = await ctx.db.query('orderLines').order('desc').take(300);
	// Count rows, not quantities. Stable sort preserves newest-first encounter order on ties.
	const counts = new Map<string, number>();
	for (const line of recent) {
		if (line.fee) continue;
		const key = catalogKey({ ...line, durationMin: lineDuration(line) });
		if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([key]) => key);
}

/**
 * The checkout's "frequent" ranking, from the one row the refresh cron keeps, so order-line writes
 * do not re-run every open checkout. Before the cron's first run (a fresh deploy) it ranks live.
 */
export async function catalogRanking(ctx: QueryCtx) {
	const row = await ctx.db.query('posCatalogRanking').first();
	return row ? row.keys : computeCatalogRanking(ctx);
}

/**
 * Rewrites the ranking row once there is a sale line it hasn't counted; until then a run reads one line and stops.
 * Nothing to rank creates no row, so a fresh database stays empty for the seed (the live fallback is free then).
 */
export async function refreshCatalogRanking(ctx: MutationCtx) {
	const [row, newest] = await Promise.all([ctx.db.query('posCatalogRanking').first(), ctx.db.query('orderLines').order('desc').first()]);
	if (!newest || row?.newestLineId === newest._id) return;
	const ranking = { keys: await computeCatalogRanking(ctx), computedAt: Date.now(), newestLineId: newest._id };
	if (row) await ctx.db.patch(row._id, ranking);
	else if (ranking.keys.length) await ctx.db.insert('posCatalogRanking', ranking);
}

export type DiscardedInfo = { at: number; by: string | null; reason: string | null };

/** Discarded orders only: when, by whom and why. Absent (or null in fixtures) on other rows. */
export function discardedField(order: Order): { discarded?: DiscardedInfo | null } {
	return order.status === 'discarded'
		? { discarded: { at: order.discardedAt ?? order.updatedAt, by: order.discardedBy ?? null, reason: order.discardReason ?? null } }
		: {};
}

/** `customerId`: the payer to link when this write starts a new order (see orderForWrite). */
export const addItemArgs = v.object({ ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')), item: itemValidator });

/** Links or clears the order's stay reference (`orders.tripBookingId`, separate sale — never charges the stay). */
export const linkTripStayArgs = v.object({
	...swapOwnerArgs,
	orderId: v.optional(v.id('orders')),
	customerId: v.optional(v.id('customers')),
	tripBookingId: v.union(v.id('bookings'), v.null()),
});

/** Adds a stay or appointment to the order (a new order if none is given). */
export const attachArgs = v.object({ ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')), ...sourceArgs });

export const updateLineArgs = v.object({
  ...swapOwnerArgs,
		lineId: v.id('orderLines'),
		staffId: v.optional(v.union(v.id('staff'), v.null())),
		/** Staff pay: who sold a sold row (shared/staffPay/lines isSellerLine); null = the payer at payment. */
		sellerId: v.optional(v.union(v.id('staff'), v.null())),
		serviceDate: v.optional(v.union(v.string(), v.null())),
		serviceTime: v.optional(v.union(v.string(), v.null())),
		qtyChange: v.optional(v.number()),
		/** The quantity the change was worked out from: refused if another till changed the row meanwhile. */
		expectedQty: v.optional(v.number()),
		discount: v.optional(v.union(discountValidator, v.null()))
	});

/** A row edit made from an older read (the pay panel's Reduce or Remove) is refused once another till changed it. */
export function assertLineAsSeen(line: Pick<Line, 'qty' | 'unitPrice'>, seen: { qty?: number; unitPrice?: number }) {
	if ((seen.qty !== undefined && seen.qty !== line.qty) || (seen.unitPrice !== undefined && seen.unitPrice !== line.unitPrice)) {
		throw new ConvexError({ code: 'line_changed', message: 'This row changed on another till. Check the numbers again.' });
	}
}

/** One-off price for a row. Setting a price needs a note; every change is kept in orderAudit. */
export const overrideLinePriceArgs = v.object({ ...swapOwnerArgs, lineId: v.id('orderLines'), price: v.union(v.number(), v.null()), note: v.string() });

/**
 * Brings a booking or appointment row in line with its source after the stay or appointment
 * changed (new dates, price, deposit, therapist or time), or removes it if it was paid or
 * cancelled elsewhere meanwhile. The order's revision changes, so any payment begun on the old
 * row has to be reviewed again.
 */
export const updateSourceLineArgs = v.object({ ...swapOwnerArgs, lineId: v.id('orderLines') });

/**
 * Voids a paid order. The record, its order and receipt numbers, payments and audit trail stay;
 * charged bookings and appointments keep their paid status, because the money was received (record
 * a refund on them if it is returned). For a payment recorded by mistake when no money changed
 * hands, use voidUnreceivedOrder instead.
 */
export const voidOrderArgs = v.object({ orderId: v.id('orders'), reason: v.string() });

export const correctionArgs = { orderId: v.id('orders'), expectedCorrectionRevision: v.number(), idempotencyKey: v.string(), reason: v.string() };

export async function correctionReplay(ctx: MutationCtx, orderId: Id<'orders'>, idempotencyKey: string, kind: Doc<'orderCorrections'>['kind']) {
	const key = attemptKey(idempotencyKey);
	const existing = await ctx.db.query('orderCorrections').withIndex('by_idempotencyKey', (q) => q.eq('idempotencyKey', key)).first();
	if (existing && (existing.orderId !== orderId || existing.kind !== kind)) throw new ConvexError('This correction attempt was already used for something else. Start again.');
	return { key, existing };
}

export function assertCorrectionRevision(order: Order, expected: number) {
	if (expected !== (order.correctionRevision ?? 0)) throw new ConvexError('This receipt was corrected since you opened it. Review it and try again.');
}

export const cleanTender = (tender: Infer<typeof correctedTender>) => ({
	method: tender.method, amount: tender.amount, ...(tender.received !== undefined ? { received: tender.received } : {})
});

/**
 * Corrects a paid order's payment record: how it was paid (tenders, same total), the business date
 * it was received, or who the receipt is for. The issued receipt, its number, its original payments
 * and `customerSnapshot` are never changed; the correction is a orderCorrections row with before and
 * after, and getOrder returns both. Deposits paid online are not tenders and can't be touched here.
 * A new effective date also moves the stays' payment records and appointments' `paidAt`.
 */
export const amendOrderPaymentArgs = v.object({
		...correctionArgs,
		tenders: v.optional(v.array(correctedTender)),
		effectiveAt: v.optional(v.number()),
		/** The corrected payer, with the profile revision staff reviewed; null = no named customer. */
		customer: v.optional(v.object({ customerId: v.union(v.null(), v.id('customers')), expectedCustomerRevision: v.optional(v.number()) }))
	});

export const MISSING_PAYMENT_EVIDENCE = (name: string) =>
	`This order has no recorded stay payment proving what it took for ${name}. Correct its tenders instead, or record a refund on the booking if money was returned.`;

/**
 * Voids a paid order whose payment was recorded by mistake: no money was ever received. Unlike
 * voidOrder, it reopens what the order charged, exactly by what this order took: each stay loses
 * this order's itemised payment (an earlier online deposit stays), each appointment goes back to
 * unpaid at its price before checkout. It refuses, writing nothing, when any part can't be proved:
 * a stay paid before payments were itemised, money already refunded, or an appointment changed
 * since. The receipt number is never reused.
 */
export const voidUnreceivedOrderArgs = v.object(correctionArgs);

// ---------------------------------------------------------------------------------------------
// Discarding and restoring unpaid orders
// ---------------------------------------------------------------------------------------------

export const lifecycleArgs = { orderId: v.id('orders'), expectedRevision: v.number(), idempotencyKey: v.string() };

// ---------------------------------------------------------------------------------------------
// Linking a paid row to its appointment or stay later
// ---------------------------------------------------------------------------------------------

/** Which source a paid row can be applied to: a service row to an appointment of that service, a room row to a stay in that villa. */
export const LINK_TARGET: Partial<Record<Line['kind'], 'appointment' | 'booking'>> = { service: 'appointment', room: 'booking' };

/**
 * Applies a paid service row to its appointment, or a paid room row to its stay, after payment.
 * No money moves and the issued receipt, its rows, tenders, total and issue date never change: the
 * link is a orderLineLinks row and a numbered `linked` correction. The target is recorded as paid by
 * this order exactly as checkout would have done: the appointment becomes paid at what the row was
 * charged (its price before is kept for an unlink); the stay gets a `pos` payment row for the
 * row's amount with this order's `orderId` (part of what it owes is allowed, more is refused). The
 * money's date is the order's payment date.
 *
 * Refused, with nothing written, unless the order is paid, the row is a service (or room) row with
 * no active link, and the appointment (stay) is for the same service (villa), still owes it, has no
 * active link, is on no open order and is still at `expectedTargetRevision`. `expectedCorrectionRevision`
 * is the order's correction revision staff reviewed. Retrying `idempotencyKey` returns the first result.
 */
export const linkPaidLineArgs = v.object({
		...correctionArgs,
		lineId: v.id('orderLines'),
		appointmentId: v.optional(v.id('appointments')),
		bookingId: v.optional(v.id('bookings')),
		expectedTargetRevision: v.number(),
		notifyGuest: v.optional(v.boolean())
	});

/**
 * Undoes a link (linkPaidLine) with a reason: reverses exactly what it applied (see linkReversal)
 * and keeps the link as `unlinked`, with an `unlinked` correction. The receipt never changes; the
 * row can be linked again. Refused, writing nothing, if the reversal can't be proved.
 */
export const unlinkPaidLineArgs = v.object({ ...correctionArgs, linkId: v.id('orderLineLinks') });
