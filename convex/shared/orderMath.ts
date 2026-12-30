import { assertMoney, assertSatang, MAX_MONEY, percentageOf, roundRatio, roundMoney } from './money';
export { roundMoney } from './money';
import { ConvexError } from 'convex/values';
/**
 * POS order math, shared by Convex and the checkout UI. Prices include 7% VAT (the receipt
 * shows the VAT portion); there is no service charge. Amounts are in the order currency.
 */

export const VAT_RATE = 700;
export const MAX_TENDERS = 3;
/** Bound receipt refund reads; never truncate a money balance. */
export const MAX_ORDER_REFUNDS = 1000;
export const NOTE_MAX = 500;
/**
 * Till limits. They keep every intermediate exact in doubles: a bill is at most 1e9 satang, and a
 * percent discount multiplies a line's satang by hundredths of a percent (at most 1e4), so 1e13.
 */
export const MAX_PRICE = 100_000_000;
export const MAX_QTY = 99;
/** Largest bill subtotal, and so the largest discount, payment or cash received. */
export const MAX_ORDER = MAX_MONEY;
const atMost = (max: number) => `Amounts are at most ${(max / 100).toLocaleString('en-US')}`;
export const TENDER_METHODS = ['cash', 'promptpay', 'card', 'transfer'] as const;
export type TenderMethod = (typeof TENDER_METHODS)[number];

/** Services and stay add-ons are one row per addition; rooms, extras and products can carry a quantity. */
export const LINE_KINDS = ['service', 'room', 'extra', 'stay_addon', 'booking', 'appointment', 'product', 'package', 'voucher'] as const;
export type LineKind = (typeof LINE_KINDS)[number];
export const MERGES_QTY: Record<LineKind, boolean> = { service: false, room: true, extra: true, stay_addon: false, booking: false, appointment: false, product: true, package: false, voucher: false };

export type LineDiscount = { type: 'amount' | 'percent'; value: number };
export type PricedLine = {
	/** Read for its VAT: a voucher row (a gift voucher or a credit top-up) carries none. */
	kind?: LineKind;
	unitPrice: number;
	qty: number;
	discount?: LineDiscount;
	priceOverride?: { price: number };
	/** Already paid elsewhere (e.g. a Stripe deposit on an attached booking). */
	deposit?: number;
	/**
	 * This row's share of the order's coupon (pos.applyOrderCoupon). The server recomputes it on every
	 * change to an unpaid order and it is frozen once paid, so receipts and refunds read it as stored.
	 */
	couponDiscount?: number;
	/**
	 * A paid membership's percent on this row (Customers Phase 4d), in basis points, applied after the
	 * staff discount. Recomputed while unpaid, frozen once paid (see shared/membership).
	 */
	memberDiscount?: { percent: number };
	/**
	 * A ranged product row. Its deposit receipt already carried VAT on the deposit, so a balance row
	 * (`sourceLineId`) taxes only what it collects; an exempt product carries no VAT on either receipt.
	 */
	retailRange?: { sourceLineId?: unknown; exempt?: boolean };
	/** VAT treatment frozen on the row (e.g. an exempt stay add-on). Absent means standard 7% VAT. */
	vatProfile?: 'standard' | 'exempt';
};
/** The disclosed deposit is fixed. A pickup can take discounts, but its price comes from the agreed range. */
export function retailRangeDiscountAllowed(line: Pick<PricedLine, 'retailRange'>) {
	return !line.retailRange || line.retailRange.sourceLineId !== undefined;
}

export type Tender = { method: TenderMethod; amount: number; received?: number };
/**
 * `discount` is every discount, the coupon and member discount included; `coupon` and `member` are their parts of it (`member` only when there is one, so other totals keep their shape).
 * `deposit` is what earlier payments cover on their own rows; `surplus` (only when there is one) is deposit money beyond its row's final net, returnable to the payer and never applied to other rows.
 * `vatExempt` (only when there is one) is the VAT-exempt supply total excluded from the 7% VAT base.
 * `vatUnknown`: a package on an open bill has no VAT figure yet, so `vat` leaves it out. `vatLater`: a package's sessions have their VAT counted at each visit.
 */
export type OrderTotals = { subtotal: number; discount: number; coupon: number; member?: number; total: number; vat: number; vatExempt?: number; vatUnknown?: true; vatLater?: true; deposit: number; surplus?: number; due: number };

const sum = (values: number[]) => roundMoney(values.reduce((a, b) => a + b, 0));

export function linePrice(line: PricedLine) {
	return line.priceOverride?.price ?? line.unitPrice;
}

export function lineGross(line: PricedLine) {
	return roundMoney(linePrice(line) * line.qty);
}

/** The staff discount (amount or percent) alone, at most the row's gross. */
export function lineStaffDiscount(line: PricedLine) {
	const gross = lineGross(line);
	if (!line.discount) return 0;
	const value = Math.max(line.discount.value, 0);
	// Percent: satang × hundredths of a percent, so 10% of 10.05 is exactly 1.005 → 1.01.
	const raw = line.discount.type === 'percent' ? percentageOf(gross, value) : value;
	return roundMoney(Math.min(raw, gross));
}

/** The row's price after the staff discount: what the staff discount limit and the member percent read. */
export function lineAfterStaffDiscount(line: PricedLine) {
	return roundMoney(lineGross(line) - lineStaffDiscount(line));
}

/** The member discount (Customers Phase 4d): its percent of the price after the staff discount. */
export function lineMemberDiscount(line: PricedLine) {
	const percent = line.memberDiscount?.percent ?? 0;
	if (!(percent > 0)) return 0;
	return percentageOf(lineAfterStaffDiscount(line), Math.min(Math.round(percent), 10000));
}

/** What a coupon may discount on a row: its price after the staff and member discounts. */
export function lineCouponBase(line: PricedLine) {
	return roundMoney(lineAfterStaffDiscount(line) - lineMemberDiscount(line));
}

/** The row's coupon share, never more than the staff discount leaves. */
export function lineCouponDiscount(line: PricedLine) {
	return roundMoney(Math.min(Math.max(line.couponDiscount ?? 0, 0), lineCouponBase(line)));
}

/** Every discount on the row: the staff discount, the member discount, then the coupon share. */
export function lineDiscount(line: PricedLine) {
	return roundMoney(lineStaffDiscount(line) + lineMemberDiscount(line) + lineCouponDiscount(line));
}

export function lineNet(line: PricedLine) {
	return roundMoney(lineGross(line) - lineDiscount(line));
}

/** Money already taken for this row (a stay or ranged-product deposit): whole satang, never negative. */
export function lineDepositTaken(line: Pick<PricedLine, 'deposit'>) {
	const deposit = line.deposit ?? 0;
	if (!Number.isSafeInteger(deposit) || deposit < 0) throw new ConvexError('A deposit must be zero or more whole satang');
	return deposit;
}

/**
 * The part of a row's deposit applied to that row: at most its own net (after `otherDiscount`, a
 * goodwill share frozen at payment). A deposit never pays for another row, and a discount never
 * shrinks the money already taken; the excess is `lineDepositSurplus`.
 */
export function lineAppliedDeposit(line: PricedLine, otherDiscount = 0) {
	return Math.min(lineDepositTaken(line), Math.max(0, assertSatang(lineNet(line) - otherDiscount)));
}

/** Deposit money beyond the row's final net: a returnable advance, refunded through its original payment. */
export function lineDepositSurplus(line: PricedLine, otherDiscount = 0) {
	return lineDepositTaken(line) - lineAppliedDeposit(line, otherDiscount);
}

/** What this row still collects: its net less its own applied deposit, never below zero. */
export function lineBalance(line: PricedLine, otherDiscount = 0) {
	return Math.max(0, assertSatang(lineNet(line) - otherDiscount)) - lineAppliedDeposit(line, otherDiscount);
}

export type VatExemptContent = {
	vatProfile?: 'standard' | 'exempt';
	voucherId?: unknown;
	contentKey?: string;
};

/** Whether a frozen sale content entry is a VAT-exempt supply (never a voucher or credit top-up). */
export function isExemptSaleContent(content: VatExemptContent): boolean {
	return (
		content.vatProfile === 'exempt' &&
		!content.voucherId &&
		content.contentKey !== 'voucher' &&
		content.contentKey !== 'credit'
	);
}

/**
 * Whether a row is a VAT-exempt supply (via its own `vatProfile`, an exempt ranged product, or a
 * frozen product row whose contents are all VAT-exempt supplies, never a voucher or credit top-up).
 */
export function isLineVatExempt(
	line: Pick<PricedLine, 'vatProfile' | 'retailRange'> & {
		kind?: LineKind;
		saleSnapshot?: { contents: readonly VatExemptContent[] };
	},
) {
	if (line.vatProfile === 'exempt' || line.retailRange?.exempt === true) return true;
	if (line.kind === 'product' && line.saleSnapshot?.contents.length) {
		return line.saleSnapshot.contents.every(isExemptSaleContent);
	}
	return false;
}

/**
 * The row's supply net before tax treatment. A ranged-product balance credits only the VAT its
 * deposit receipt collected for the applied deposit; VAT on any surplus is credited once, when
 * that surplus is refunded from the deposit receipt.
 */
export function lineTaxableNet(line: PricedLine, otherDiscount = 0) {
	const net = Math.max(0, assertSatang(lineNet(line) - otherDiscount));
	return line.retailRange?.sourceLineId ? net - lineAppliedDeposit(line, otherDiscount) : net;
}

/**
 * The VAT-inclusive amount this row taxes before payment freezes its base. Selling voucher value taxes
 * nothing: the VAT is due on what the voucher later buys.
 */
export function lineVatBase(line: PricedLine, otherDiscount = 0) {
	return line.kind === 'voucher' || isLineVatExempt(line) ? 0 : lineTaxableNet(line, otherDiscount);
}

/** The VAT-exempt supply amount on this row (excluded from the 7% VAT base). */
export function lineExemptAmount(line: PricedLine, otherDiscount = 0) {
	return isLineVatExempt(line) ? lineTaxableNet(line, otherDiscount) : 0;
}

/** VAT included at 7% in a VAT-inclusive base, rounded once to whole satang. */
export function includedVat(base: number) {
	return roundRatio(BigInt(Math.max(assertSatang(base), 0)) * 7n, 107);
}

export function orderTotals(lines: readonly PricedLine[]): OrderTotals {
	const subtotal = sum(lines.map(lineGross));
	const discount = sum(lines.map(lineDiscount));
	const coupon = sum(lines.map(lineCouponDiscount));
	const member = sum(lines.map(lineMemberDiscount));
	const total = roundMoney(subtotal - discount);
	// Row by row: one row's deposit surplus never reduces what another row owes.
	const deposit = sum(lines.map((line) => lineAppliedDeposit(line)));
	const surplus = sum(lines.map((line) => lineDepositSurplus(line)));
	// VAT included at 7%, computed once on the bill's total taxable base.
	const vat = includedVat(sum(lines.map((line) => lineVatBase(line))));
	const vatExempt = sum(lines.map((line) => lineExemptAmount(line)));
	return { subtotal, discount, coupon, ...(member ? { member } : {}), total, vat, ...(vatExempt ? { vatExempt } : {}), deposit, ...(surplus ? { surplus } : {}), due: roundMoney(total - deposit) };
}

export function assertDiscount(discount: LineDiscount) {
	if (!Number.isSafeInteger(discount.value) || discount.value < 0) throw new ConvexError('Discount must be zero or more');
	if (discount.type === 'percent' && discount.value > 10000) throw new ConvexError('A percent discount is at most 100%');
	if (discount.value > MAX_ORDER) throw new ConvexError(atMost(MAX_ORDER));
}

/** A typed price: finite, zero or more, and within MAX_PRICE. */
export function assertPrice(price: number) {
	if (!Number.isSafeInteger(price) || price < 0) throw new ConvexError('Price must be zero or more');
	if (price > MAX_PRICE) throw new ConvexError(atMost(MAX_PRICE));
}

/** Every write to an order checks its subtotal, which also bounds booked stays and catalog prices. */
export function assertOrderSize(totals: Pick<OrderTotals, 'subtotal'>) {
	if (totals.subtotal > MAX_ORDER) throw new ConvexError(`An order is at most ${(MAX_ORDER / 100).toLocaleString('en-US')}. Split it into two orders.`);
}

/** A one-off price change needs a reason for the audit trail. Returns the trimmed note. */
export function assertPriceOverride(price: number, note: string) {
	assertPrice(price);
	const trimmed = note.trim();
	if (!trimmed) throw new ConvexError('Add a note explaining the price change');
	if (trimmed.length > NOTE_MAX) throw new ConvexError(`Note must be at most ${NOTE_MAX} characters`);
	return trimmed;
}

/** One to three payments that add up to exactly what is due; cash may be handed over in excess. */
export function assertTenders(tenders: readonly Tender[], due: number) {
	if (due === 0 && tenders.length === 0) return;
	if (tenders.length === 0) throw new ConvexError('Choose how the guest pays');
	if (tenders.length > MAX_TENDERS) throw new ConvexError(`Split across at most ${MAX_TENDERS} payments`);
	for (const tender of tenders) {
		if (!TENDER_METHODS.includes(tender.method)) throw new ConvexError('Unknown payment method');
		assertMoney(tender.amount, 'Each payment');
		if (tender.received !== undefined) {
			if (tender.method !== 'cash') throw new ConvexError('Only cash can have an amount received');
			assertMoney(tender.received, 'Cash received');
			if (!(tender.received >= tender.amount)) throw new ConvexError('Cash received is less than the amount');
		}
	}
	const paid = sum(tenders.map((tender) => tender.amount));
	if (paid !== roundMoney(due)) throw new ConvexError(`Payments add up to ${paid / 100}, but ${roundMoney(due) / 100} is due`);
}

export function changeDue(tenders: readonly Tender[]) {
	return sum(tenders.map((tender) => (tender.received ?? tender.amount) - tender.amount));
}

type BookingMoney = { status: string; paymentStatus: string; total: number; amountPaid?: number; amountRefunded?: number; providerRefundWaived?: number; rangeOffer?: unknown; rangeFinal?: unknown };


export function bookingBalance(booking: BookingMoney) {
	const gross = roundMoney(booking.amountPaid ?? 0);
	const refunded = roundMoney(Math.min(Math.max(booking.amountRefunded ?? 0, 0), gross));
	const paid = roundMoney(gross - refunded);
	if (booking.rangeOffer && !booking.rangeFinal) return { paid, owed: 0, gross, refunded };
	// A provider refund waives that charge; it is neither money received nor a new deposit.
	const collectible = Math.max(0, roundMoney(booking.total - paid - (booking.providerRefundWaived ?? 0)));
	const credit = Math.max(0, roundMoney(paid - booking.total));
	return { paid, owed: roundMoney(collectible - credit), gross, refunded };
}

/** Chargeable stay terms after a provider return, without treating waived money as a deposit. */
export function bookingChargeTotal(booking: Pick<BookingMoney, 'total' | 'providerRefundWaived'>) {
	return Math.max(0, roundMoney(booking.total - (booking.providerRefundWaived ?? 0)));
}

/** A live booking with money still owed, which checkout can collect (e.g. a paid stay that was extended). */
export function bookingPayable(booking: BookingMoney) {
	return booking.status !== 'cancelled' && booking.paymentStatus !== 'refunded' && booking.paymentStatus !== 'failed' && bookingBalance(booking).owed > 0;
}

export function formatReceiptNumber(n: number) {
	return `R-${String(n).padStart(6, '0')}`;
}

/** The permanent order number, separate from the receipt number issued at payment. */
export function formatOrderNumber(n: number) {
	return `#${n}`;
}


export function orderTitle(orderNumber: number | undefined) {
	return orderNumber === undefined ? 'Order' : `Order ${formatOrderNumber(orderNumber)}`;
}

/**
 * What a payment in progress still has to collect: the due it was started with, less its vouchers and
 * the parts already taken. Checkout's "still to charge" and the Customers Unpaid amount both use it.
 */
export function stillToCollect(due: number, vouchers: readonly { paid: number; goodwill: number }[], legs: readonly { amount: number; state: string }[]) {
	return roundMoney(due - sum(vouchers.map((voucher) => voucher.paid + voucher.goodwill)) - sum(legs.filter((leg) => leg.state === 'taken').map((leg) => leg.amount)));
}

/**
 * Whether a payment has every part it asked for, so saving the sale is all that is left: nobody has to decide anything
 * between the last part and that. The pay panel and the call that does both at once (oneCallPayment) go by it.
 * `recovering`: what was kept before is counted by the server, so only this payment's own parts are looked at.
 */
export function everyPartTaken({ recovering, due, vouchers, legs }: {
	recovering: boolean; due: number; vouchers: readonly { paid: number; goodwill: number }[]; legs: readonly { amount: number; state: string }[];
}) {
	if (legs.some((leg) => leg.state !== 'taken' && (recovering || leg.state !== 'declined'))) return false;
	return recovering || stillToCollect(due, vouchers, legs) === 0;
}

export type CatalogKeyLine = {
	kind: LineKind;
	serviceId?: string;
	durationMin?: number;
	propertyId?: string;
	stayAddOnId?: string;
	name?: string;
};

/**
 * Stable catalog tile key for an order row (shared by the server's frequent-item ranking and
 * Checkout's on-order tile badges). Returns `null` for rows without a catalog tile.
 */
export function catalogKey(line: CatalogKeyLine, { includeDuration = true }: { includeDuration?: boolean } = {}): string | null {
	switch (line.kind) {
		case 'service':
			if (!line.serviceId) return null;
			return includeDuration && line.durationMin !== undefined
				? `service:${line.serviceId}:${line.durationMin}`
				: `service:${line.serviceId}`;
		case 'room':
			return line.propertyId ? `room:${line.propertyId}` : null;
		case 'stay_addon':
			return line.stayAddOnId ? `stay_addon:${line.stayAddOnId}` : null;
		case 'extra':
			return line.name ? `extra:${line.name}` : null;
		default:
			return null;
	}
}
