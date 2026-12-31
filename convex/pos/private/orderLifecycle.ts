import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { includedVat, isExemptSaleContent, isLineVatExempt, lineAppliedDeposit, lineDepositSurplus, lineExemptAmount, lineNet, lineVatBase, orderTitle, orderTotals } from '../../shared/orderMath';
import { assertMoney, satangToBaht } from '../../shared/money';
import { feeCap } from '../../shared/appointmentMoney';
import { receiptVat } from '../../shared/commerce/vat';
import { splitExternalRefund } from '../../shared/commerce/returns';
import { orderPaymentRecord } from '../../shared/tenderProjection';
import { readBudget } from '../../lib/readBudget';
import { isOpenOrder } from './orderLinks';
import { orderLines } from './orderLines';

/**
 * Rules for the order lifecycle beyond paying: discarding and restoring unpaid orders, and
 * no-show / late-cancellation fee rows. The mutations live in convex/pos/.
 */

type ReadCtx = QueryCtx | MutationCtx;

export const DISCARDED_ORDER = 'This order was discarded. Restore it from Orders → Discarded before changing or paying it.';

export type FeeKind = 'no_show' | 'late_cancellation';

/** The appointment status a fee kind is for. The appointment itself is never changed by a fee. */
export const FEE_STATUS: Record<FeeKind, Doc<'appointments'>['status']> = { no_show: 'no_show', late_cancellation: 'cancelled' };

export const FEE_LABEL: Record<FeeKind, string> = { no_show: 'No-show fee', late_cancellation: 'Late cancellation fee' };

/** How many fee rows one appointment's guard reads. More is refused rather than half-checked. */
const FEE_SCAN = 50;

/**
 * Whether a fee of this kind may be charged for the appointment now, or why not. The appointment
 * must still be marked no-show (or cancelled, for a late cancellation) and unpaid: a fee is not a
 * payment for the service, and a prepaid appointment's money is corrected by a refund instead.
 */
export function feeBlocker(appointment: Doc<'appointments'> | null, kind: FeeKind): string | null {
	if (!appointment) return 'This appointment no longer exists.';
	if (appointment.status !== FEE_STATUS[kind]) {
		return kind === 'no_show'
			? 'Only an appointment marked as a no-show can take a no-show fee.'
			: 'Only a cancelled appointment can take a late cancellation fee.';
	}
	if (appointment.paymentStatus !== 'unpaid') {
		return appointment.paymentStatus === 'paid'
			? 'This appointment is already paid. Record a refund of the difference instead of charging a fee.'
			: 'This appointment was refunded, so a fee can’t be charged on it.';
	}
	if (appointment.currency !== 'THB') return `This appointment is priced in ${appointment.currency}. Checkout takes THB only.`;
	return null;
}

const baht = (satang: number) => `฿${satangToBaht(satang).toLocaleString('en-US')}`;

/** Rechecked at settlement too: corrected service prices, and a deposit, must still cap an existing fee. */
export function feePriceBlocker(amount: number, appointment: Doc<'appointments'>): string | null {
	const { deposit, most } = feeCap(appointment);
	if (most === null || amount <= most) return null;
	if (!deposit) return 'A fee can’t be more than the appointment’s price.';
	return most > 0 ? `The deposit of ${baht(deposit)} counts towards the fee, so it can be at most ${baht(most)}.` : 'The deposit covers the whole price, so no fee can be added.';
}

/** A fee amount: more than zero, whole satang, no more than the appointment's price less the deposit kept, when it has a price. */
export function assertFeeAmount(amount: number, appointment: Doc<'appointments'>) {
	assertMoney(amount, 'Fee');
	const blocked = feePriceBlocker(amount, appointment);
	if (blocked) throw new ConvexError(blocked);
}

/**
 * Other fee rows for this appointment that still count: on an open order (could be charged) or on
 * a settled one that retained its money. Plain void does not return money or release the fee.
 */
export async function liveFees(ctx: ReadCtx, appointmentId: Id<'appointments'>, exceptOrderId?: Id<'orders'>, metered = false) {
	const feeRows = () => ctx.db.query('orderLines').withIndex('by_feeAppointmentId', (q) => q.eq('feeAppointmentId', appointmentId)).take(FEE_SCAN + 1);
	const rows = metered ? await readOrderProjection(ctx, feeRows) : await feeRows();
	if (rows.length > FEE_SCAN) throw new ConvexError('This appointment has too many fee rows to check. Contact support.');
	const live: Array<{ line: Doc<'orderLines'>; order: Doc<'orders'> }> = [];
	for (const line of rows) {
		if (line.orderId === exceptOrderId) continue;
		const readOrder = () => ctx.db.get(line.orderId);
		const order = metered ? await readOrderProjection(ctx, readOrder) : await readOrder();
		if (order && (isOpenOrder(order) || order.status === 'paid' || (order.status === 'void' && !order.voidUnreceived))) live.push({ line, order });
	}
	return live;
}

/** The no-show fee asked for a stay that still counts, as `liveFees`. Its bill refers to the stay (`tripBookingId`). */
export async function stayFee(ctx: ReadCtx, bookingId: Id<'bookings'>, exceptOrderId?: Id<'orders'>) {
	const bills = await ctx.db.query('orders').withIndex('by_tripBookingId_and_status', (q) => q.eq('tripBookingId', bookingId)).take(FEE_SCAN + 1);
	if (bills.length > FEE_SCAN) throw new ConvexError('This stay has too many bills to check. Contact support.');
	for (const order of bills) {
		if (order._id === exceptOrderId || order.status === 'discarded' || order.voidUnreceived) continue;
		const line = (await orderLines(ctx, order._id)).find((row) => row.fee && !row.feeAppointmentId);
		if (line) return { order, line };
	}
	return null;
}

/** Why another fee row for the appointment rules this one out, or null. */
export function otherFeeMessage(other: { order: Doc<'orders'> } | undefined) {
	if (!other) return null;
	return isOpenOrder(other.order)
		? `A fee for this appointment is already on ${orderTitle(other.order.orderNumber)}.`
		: `A fee for this appointment was already charged on ${orderTitle(other.order.orderNumber)}${other.order.receiptNumber !== undefined ? ` (receipt ${other.order.receiptNumber})` : ''}.`;
}

export function externalOrderPayments(payments: readonly Doc<'orderPayments'>[]) {
  return payments.filter(payment => payment.method !== 'voucher');
}

export function voucherOrderPayments(payments: readonly Doc<'orderPayments'>[]) {
	return payments.filter(payment => payment.method === 'voucher');
}

/**
 * How a receipt was paid, for a refund of it to start on: the largest tender as recorded now, as Checkout's own
 * refund form does. Null when part of it was paid online, which goes back another way, or nothing is recorded.
 */
export async function receiptPaidBy(ctx: ReadCtx, order: Doc<'orders'>) {
	const payments = await ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(10);
	if (payments.some(payment => payment.provider)) return null;
	const tenders = [...orderPaymentRecord(order, payments).tenders].sort((a, b) => b.amount - a.amount);
	return tenders[0]?.method ?? null;
}

/** Refunds of one kind looked at on one receipt; far above any real one. */
const GIVEN_BACK_ROWS = 100;
/** Earlier payouts of returned items looked at; the rest only counts in `returnedTotal`. */
const RETURNED_PAYOUTS = 20;

/**
 * Money that went back on a receipt so far, by the way it went: for its rows, its visits, its stay and returned items.
 * `total` is all of it, also what is not listed. A session or a voucher given back is no money of the drawer.
 */
export async function receiptGivenBack(ctx: ReadCtx, { _id: orderId, returnedTotal = 0 }: Pick<Doc<'orders'>, '_id' | 'returnedTotal'>) {
	const [rows, visits, stays, returns] = await Promise.all([
		readOrderProjection(ctx, () => ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(GIVEN_BACK_ROWS)),
		readOrderProjection(ctx, () => ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(GIVEN_BACK_ROWS)),
		readOrderProjection(ctx, () => ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(GIVEN_BACK_ROWS)),
		readOrderProjection(ctx, () => ctx.db.query('returnPayouts').withIndex('by_orderId_and_businessDate', q => q.eq('orderId', orderId)).take(RETURNED_PAYOUTS)),
	]);
	// Returned items write a row's or a visit's refund too: that money is in the return's own payouts.
	const own = [...[...rows, ...visits].filter(refund => !refund.returnId), ...stays].filter(refund => refund.method !== 'voucher');
	return { ways: [...returns, ...own].map(({ method, amount }) => ({ method, amount })), total: own.reduce((sum, row) => sum + row.amount, returnedTotal) };
}

/**
 * How `amount` of a receipt goes back: the way it was paid, the biggest first, after everything that went back on it
 * already. Less than `amount`, or nothing, when part was paid online or with a voucher, or isn't recorded.
 */
export async function receiptWaysBack(ctx: ReadCtx, order: Doc<'orders'>, amount: number) {
	const payments = await ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(10);
	if (payments.some(payment => payment.provider)) return [];
	const { tenders } = orderPaymentRecord(order, payments);
	const given = await receiptGivenBack(ctx, order);
	return splitExternalRefund(amount, tenders, given.ways, given.total);
}

export function lineGoodwillDiscount(line: Doc<'orderLines'>) {
	return line.saleSnapshot?.goodwillDiscounts.reduce((sum, discount) => sum + discount.amount, 0) ?? 0;
}

/** What of an open package's price has VAT now, what is exempt, and what has its VAT counted at each visit. */
export type PackageVat = { base: number; exempt: number; later: number };
/** VAT facts of an open bill's rows (pos/private/draftVat). A package without a figure yet is null. */
export type DraftVat = { exemptVariants: ReadonlySet<Id<'productVariants'>>; packages: ReadonlyMap<Id<'orderLines'>, PackageVat | null> };

/** A package sold with sessions whose VAT counts when each is used: paid for, taxed, and nothing counted yet. */
export const vatComesLater = (sold: Doc<'orderLines'>['saleSnapshot']) => !!sold?.contents.some(part => part.vatProfile === 'standard' && part.paidShare > 0 && part.vatBase === 0);

const isExemptDraft = (line: Doc<'orderLines'>, draft?: DraftVat) => line.kind === 'product' && !line.retailRange && !line.saleSnapshot && !!line.variantId && !!draft?.exemptVariants.has(line.variantId);
/** What a row not paid yet has VAT on, with what the bill's own look-up found. */
export function draftVatBase(line: Doc<'orderLines'>, draft?: DraftVat) {
	const sold = draft?.packages.get(line._id);
	return sold !== undefined ? sold?.base ?? 0 : isExemptDraft(line, draft) ? 0 : lineVatBase(line, lineGoodwillDiscount(line));
}

/** Draft fixed products use the same current catalog VAT profile as payment review. */
export async function draftExemptVariants(ctx: ReadCtx, lines: readonly Doc<'orderLines'>[]) {
	const variantIds = new Set(lines.flatMap(line =>
		line.kind === 'product' && line.variantId && !line.retailRange && !line.saleSnapshot ? [line.variantId] : []));
	const variants = await Promise.all([...variantIds].map(id => readOrderProjection(ctx, () => ctx.db.get(id))));
	const productIds = new Set(variants.flatMap(variant => variant ? [variant.productId] : []));
	const products = await Promise.all([...productIds].map(id => readOrderProjection(ctx, () => ctx.db.get(id))));
	const exempt = new Set(products.flatMap(product => product?.vatProfile === 'exempt' ? [product._id] : []));
	return new Set(variants.flatMap(variant => variant && exempt.has(variant.productId) ? [variant._id] : []));
}

function lineExemptTotal(line: Doc<'orderLines'>, draft?: DraftVat) {
	const goodwill = lineGoodwillDiscount(line);
	if (isLineVatExempt(line)) {
		return lineExemptAmount(line, goodwill);
	}
	if (line.saleSnapshot?.contents.length) {
		return line.saleSnapshot.contents.reduce(
			(sum, content) => (isExemptSaleContent(content) ? sum + content.paidShare : sum),
			0,
		);
	}
	if (isExemptDraft(line, draft)) return Math.max(0, lineNet(line) - goodwill);
	return draft?.packages.get(line._id)?.exempt ?? 0;
}

export function receiptTotals(order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[], draft?: DraftVat) {
	const totals = orderTotals(lines);
	const goodwillDiscount = lines.reduce((sum, line) => sum + lineGoodwillDiscount(line), 0);
	const total = totals.total - goodwillDiscount;
	// Goodwill only discounts what a row still owed, so each deposit stays on its own row.
	const deposit = lines.reduce((sum, line) => sum + lineAppliedDeposit(line, lineGoodwillDiscount(line)), 0);
	const surplus = lines.reduce((sum, line) => sum + lineDepositSurplus(line, lineGoodwillDiscount(line)), 0);
	const vatExempt = lines.reduce((sum, line) => sum + lineExemptTotal(line, draft), 0);
	// The VAT of a package session used here is on money paid earlier: it is no part of this total (its paper and the reports say it).
	const vat = order.vatVersion === 2
		? receiptVat({ vatVersion: 2, lines: lines.map(line => ({ vatBase: line.coverage ? 0 : line.saleSnapshot?.vatBase ?? draftVatBase(line, draft) })) })
		: draft ? { vat: includedVat(lines.reduce((base, line) => base + draftVatBase(line, draft), 0)) } : null;
	const vatUnknown = lines.some(line => draft?.packages.get(line._id) === null);
	const vatLater = lines.some(line => vatComesLater(line.saleSnapshot) || !!draft?.packages.get(line._id)?.later);
	return {
		...totals,
		...(goodwillDiscount ? { goodwillDiscount, discount: totals.discount + goodwillDiscount, total, deposit, due: total - deposit, ...(surplus ? { surplus } : {}) } : {}),
		...(vatExempt ? { vatExempt } : {}),
		...(vatUnknown ? { vatUnknown: true as const } : {}),
		...(vatLater ? { vatLater: true as const } : {}),
		...vat,
	};
}

export function isCommerceLine(line: Doc<'orderLines'>) {
	return !!line.retailRange || line.kind === 'product' || line.kind === 'package' || line.kind === 'voucher' || line.coverage !== undefined ||
		lineGoodwillDiscount(line) > 0 || line.saleSnapshot?.tenderCells.some(cell => cell.kind === 'voucher') === true;
}

/** Count a single get or bounded index range against the invocation's read budget. */
export async function readOrderProjection<T>(ctx: ReadCtx, read: () => Promise<T>): Promise<T> {
	const budget = readBudget(ctx);
	budget.range();
	budget.assert();
	const result = await read();
	for (const row of Array.isArray(result) ? result : [result]) {
		if (row !== null) budget.document(row);
		budget.assert();
	}
	return result;
}

export function openOrderReturn(ctx: ReadCtx, orderId: Id<'orders'>) {
	return readOrderProjection(ctx, () => ctx.db.query('orderReturns')
		.withIndex('by_orderId_and_status', q => q.eq('orderId', orderId).eq('status', 'authorized')).first());
}

export async function voucherCodeMask(ctx: ReadCtx, voucher: Doc<'vouchers'>) {
	const { activeCodeId } = voucher;
	if (!activeCodeId) return null;
	const code = await readOrderProjection(ctx, () => ctx.db.get(activeCodeId));
	return code?.voucherId === voucher._id && code.status === 'active' && code.mask && !code.mask.includes(code.code) ? code.mask : null;
}

export function correctionPreviewBlocker(commerce: boolean, activeReturn: Doc<'orderReturns'> | null) {
	if (activeReturn) {
		return { code: 'RETURN_IN_PROGRESS' as const, message: 'Return in progress', returnId: activeReturn._id };
	}
	if (commerce) return { code: 'COMMERCE_CORRECTION_UNAVAILABLE' as const, message: 'This receipt has commerce items or voucher value. Use the commerce correction flow.' };
	return null;
}

// W1 treats the whole receipt as the correction unit, including links on a pre-commerce sibling.
export function isCommerceReceipt(order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[], hasVoucherTender: boolean) {
	return order.returnedTotal !== undefined || hasVoucherTender || lines.some(isCommerceLine);
}

export async function readCommerceReceiptStatus(ctx: ReadCtx, order: Doc<'orders'>, lines: readonly Doc<'orderLines'>[]) {
	if (isCommerceReceipt(order, lines, false)) return true;
	const voucherTender = await readOrderProjection(ctx, () => ctx.db.query('orderPayments')
		.withIndex('by_orderId_and_method', q => q.eq('orderId', order._id).eq('method', 'voucher')).first());
	return voucherTender !== null;
}

export async function assertReceiptCorrectionSupported(ctx: ReadCtx, order: Doc<'orders'>, lines?: readonly Doc<'orderLines'>[]) {
	const activeReturn = await openOrderReturn(ctx, order._id);
	const commerce = !activeReturn && await readCommerceReceiptStatus(ctx, order, lines ?? await readOrderProjection(ctx, () => orderLines(ctx, order._id)));
	const blocker = correctionPreviewBlocker(commerce, activeReturn);
	if (blocker) throw new ConvexError(blocker);
}

/** The discard reason of a bill that was left without anybody keeping it (pos.leaveBill). */
export const NOT_KEPT = 'Not kept: only items were tapped';

/**
 * Only catalogue items were tapped: nobody is named, no stay or appointment, nothing typed or chosen, no money and
 * no promise on it. Anything else, and anything added later that isn't listed here, is a bill to keep.
 */
export function isBareBill(order: Doc<'orders'>, lines: Doc<'orderLines'>[]) {
	// An unchosen schedule is stored as {}.
	const empty = (value: unknown) => value === undefined || (typeof value === 'object' && value !== null && !Object.keys(value).length);
	const ORDER = new Set(['_id', '_creationTime', 'status', 'stockBranchId', 'orderNumber', 'currency', 'itemCount', 'total', 'due', 'hasItems', 'revision', 'commerceRevision', 'vatVersion', 'createdBy', 'createdAt', 'updatedAt', 'enteredVouchers']);
	const LINE = new Set(['_id', '_creationTime', 'orderId', 'kind', 'name', 'detail', 'unitPrice', 'catalogUnitPrice', 'currency', 'qty', 'serviceId', 'durationMin', 'propertyId', 'variantId', 'vatProfile', 'couponDiscount', 'createdAt']);
	return lines.length > 0
		&& Object.entries(order).every(([key, value]) => ORDER.has(key) || empty(value))
		&& empty(order.enteredVouchers)
		&& lines.every((line) => (line.kind === 'service' || line.kind === 'room' || line.kind === 'product')
			&& line.unitPrice === line.catalogUnitPrice
			&& Object.entries(line).every(([key, value]) => LINE.has(key) || empty(value)));
}
