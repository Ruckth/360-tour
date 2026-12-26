import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import type { CustomerLens } from '../../shared/customerLens';
import { stayStarted } from '../../shared/customerValue';
import { roundMoney } from '../../shared/money';
import { appointmentTotalPrice } from '../../shared/serviceAddOns';
import { budgetedReads, mergedProfiles } from './customerReads';
import { receiptTitle, TRANSACTION_KINDS, type FeedEvent, type TimelineMoney } from './customerTimeline';
import { billSettings, blockedBill, countedReads, countsTowardUnpaid, openBillDue, type BillSettings, type BillState } from './openBills';
import { classifyReceipt, type ClassifiedReceipt } from './orderNet';
import type { OrderReads } from './orderModel';

/**
 * Customers Transactions (redesign PR 4): the money rows of a customer's history, each with its
 * amount, what was paid and where it stands, by the Phase 3 credit rules (customerValue), so the Paid
 * column adds up to lifetime spend and open bills' Amount − Paid to Unpaid:
 * - a receipt the customer paid carries all of its money (classifyReceipt's buckets, net), as
 *   creditReceipt credits the payer: room, stay shares and the rest;
 * - a stay carries its own payments with no bill (amount − refunded, less older refunds of the stay),
 *   plus its share of a bill with no payer (and that bill's non-room money when it paid only this stay);
 *   a stay settled on a bill with a payer carries none and names the bill ("On bill");
 * - a visit carries its direct payments; one paid at Checkout names its bill;
 * - an open bill carries Checkout's live pricing (openBillDue), never the stored `order.due`;
 * - package, voucher and credit changes carry no money: the sale is on its receipt.
 * Money in another currency is shown but never counted (`inSpend` false). Only the kept profile's
 * receipts and stays count toward spend, as the value recompute reads them; visits follow the merge chain.
 */

export const TRANSACTION_STATUSES = [
	'paid', 'deposit', 'partRefunded', 'refunded', 'void', 'unpaid', 'paying', 'check', 'onBill', 'upcoming', 'noPayment', 'cancelled', 'noShow', 'package', 'unread', 'billVoided',
] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

/** Payment rows read per record type for one row; more marks the row's money incomplete (as customerValue's ROWS). */
const ROWS = 20;
/** Order rows looked at to find the bill a stay or visit was put on. */
const BILL_LINES = 5;
/** Payments and refunds listed under one row. */
export const PAYMENT_ROWS = 50;

export const transactionKind = v.union(...TRANSACTION_KINDS.map(kind => v.literal(kind)));
const billRef = v.object({ orderId: v.id('orders'), title: v.string() });
const status = v.union(...TRANSACTION_STATUSES.map(value => v.literal(value)));
const billState = v.union(v.literal('due'), v.literal('paying'), v.literal('checkPayment'), v.literal('awaitingApproval'), v.literal('couponReview'), v.literal('reviewRows'), v.literal('unchecked'));
const base = { key: v.string(), at: v.number(), from: v.union(v.string(), v.null()) };
/**
 * A money row's money. `amount` and `paid` are absent (not null) for viewers without the lens's
 * `money`; null means the row has none of its own (its money is on a bill). `inSpend`: `paid` adds
 * into lifetime spend.
 */
const money = {
	currency: v.string(),
	amount: v.optional(v.union(v.number(), v.null())),
	paid: v.optional(v.union(v.number(), v.null())),
	inSpend: v.boolean(),
	status,
	onBill: v.union(billRef, v.null()),
};

export const transactionRow = v.union(
	v.object({
		kind: v.literal('stay'), ...base, ...money, bookingId: v.id('bookings'), property: v.string(), checkIn: v.string(), checkOut: v.string(), nights: v.number(),
		bookingStatus: v.union(v.literal('pending'), v.literal('confirmed'), v.literal('cancelled'), v.literal('completed')),
		stayStatus: v.union(v.literal('checked_in'), v.literal('checked_out'), v.null()),
	}),
	// `due`: what Checkout would take now; `inUnpaid`: whether Unpaid adds it up (countsTowardUnpaid).
	// `amount`: the bill after deposits paid on its stays and visits (those show as Paid on their own rows);
	// `paid`: what was taken on this bill itself; `deposits`: the deposits taken off. Amount − Paid = `due`.
	v.object({
		kind: v.literal('bill'), ...base, ...money, orderId: v.id('orders'), title: v.string(),
		due: v.optional(v.number()), deposits: v.optional(v.number()), billState, inUnpaid: v.boolean(),
	}),
	v.object({
		kind: v.literal('receipt'), ...base, ...money, orderId: v.id('orders'), title: v.string(), voided: v.boolean(), noMoneyReceived: v.boolean(),
		/** What it gave back (the timeline's figure); null when its records couldn't all be read. Absent without `money`. */
		refunded: v.optional(v.union(v.number(), v.null())),
	}),
	v.object({
		kind: v.literal('visit'), ...base, ...money, appointmentId: v.id('appointments'), service: v.string(), staff: v.string(),
		visitStatus: v.union(v.literal('booked'), v.literal('arrived'), v.literal('in_service'), v.literal('completed'), v.literal('cancelled'), v.literal('no_show')),
	}),
	v.object({ kind: v.union(v.literal('package'), v.literal('voucher')), ...base, change: v.string(), label: v.string(), before: v.number(), after: v.number() }),
	v.object({ kind: v.literal('credit'), ...base, change: v.string(), label: v.string(), before: v.number(), after: v.number(), reason: v.union(v.string(), v.null()) }),
);
export type TransactionRow = Infer<typeof transactionRow>;

/** One row's money as read; `trimTransaction` takes amounts away from viewers without `money`. */
export type RowMoney = {
	currency: string; amount: number | null; paid: number | null; inSpend: boolean; status: TransactionStatus; onBill: Infer<typeof billRef> | null;
	bill?: { due: number; deposits: number; state: BillState; inUnpaid: boolean };
};

/**
 * A row as the server sends it to this viewer: without the lens's `money`, no amount, paid, refunded or
 * deposits fields at all; open bills keep `due` for viewers with `due` (the lens's open bills).
 */
export function trimTransaction(row: TransactionRow, lens: Pick<CustomerLens, 'money' | 'due'>): TransactionRow {
	const hidden = [...(lens.money ? [] : ['amount', 'paid', 'refunded', 'deposits']), ...(lens.due ? [] : ['due'])].filter(field => field in row);
	if (!hidden.length) return row;
	const rest: Record<string, unknown> = { ...row };
	for (const field of hidden) delete rest[field];
	return rest as TransactionRow;
}

/** A page event and its money as one row; null for an event Transactions never show. */
export function transactionRowOf(event: FeedEvent, read: RowMoney | undefined, appointmentId: (key: string) => Id<'appointments'> | null): TransactionRow | null {
	const fields = (value: RowMoney) => ({ currency: value.currency, amount: value.amount, paid: value.paid, inSpend: value.inSpend, status: value.status, onBill: value.onBill });
	const head = { key: event.key, at: event.at, from: event.from };
	switch (event.kind) {
		case 'stay':
			return read ? { kind: 'stay', ...head, ...fields(read), bookingId: event.bookingId, property: event.property, checkIn: event.checkIn, checkOut: event.checkOut, nights: event.nights, bookingStatus: event.status, stayStatus: event.stayStatus } : null;
		case 'bill':
			return read?.bill ? { kind: 'bill', ...head, ...fields(read), orderId: event.orderId, title: event.title, due: read.bill.due, deposits: read.bill.deposits, billState: read.bill.state, inUnpaid: read.bill.inUnpaid } : null;
		case 'receipt':
			return read ? { kind: 'receipt', ...head, ...fields(read), orderId: event.orderId, title: event.title, voided: event.voided, noMoneyReceived: event.noMoneyReceived, refunded: event.refunded } : null;
		case 'visit': {
			const id = appointmentId(event.key);
			return read && id ? { kind: 'visit', ...head, ...fields(read), appointmentId: id, service: event.service, staff: event.staff, visitStatus: event.status } : null;
		}
		case 'package':
		case 'voucher':
			return { kind: event.kind, ...head, change: event.change, label: event.label, before: event.before, after: event.after };
		case 'credit':
			return { kind: 'credit', ...head, change: event.change, label: event.label, before: event.before, after: event.after, reason: event.reason };
		default:
			return null;
	}
}

const sum = <T>(rows: readonly T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0);

/**
 * Where a stay or visit stands from what it costs and what was paid for it: `gross` before refunds,
 * `paid` after. Cancellations, no-shows, packages and bills are decided before this.
 */
function paidState(amount: number, gross: number, paid: number, ahead: boolean): TransactionStatus {
	if (paid >= amount && paid > 0) return 'paid';
	if (gross > 0 && paid <= 0) return 'refunded';
	if (gross >= amount && gross > 0) return 'partRefunded';
	if (paid > 0) return 'deposit';
	if (amount <= 0) return 'paid';
	return ahead ? 'upcoming' : 'noPayment';
}
/** The bill a stay or visit is on: a receipt before an open bill. A voided bill settles nothing. */
const BILL_ORDER: Doc<'orders'>['status'][] = ['paid', 'draft'];

/**
 * Reads each money row's money while a Transactions page is built, within the page's read budget.
 * `keptId`: the customer the page is for (receipts and stays count toward spend only on it). `today`:
 * the caller's resort date, which bills are priced for and stays are upcoming from. `incomplete()`:
 * a capped read may have hidden a payment or refund on some row.
 */
export function transactionMoney(ctx: QueryCtx, keptId: Id<'customers'>, actor: StaffActor, today: string) {
	let incomplete = false;
	const read = budgetedReads(ctx, () => { incomplete = true; });
	/**
	 * The page's rows are built after its rows were found, from the half of Convex's limits the read
	 * budget leaves (customerTimeline): each row's reads are bounded, so a row started within the budget
	 * is read in full. Once the budget is spent, a row's money is left unread (never counted) and the
	 * page says it is partial, rather than the page coming back empty.
	 */
	const budget = readBudget(ctx);
	const unread = (currency: string, amount: number | null): RowMoney | null => {
		if (!budget.exhausted) return null;
		incomplete = true;
		return { currency, amount, paid: null, inSpend: false, status: 'unread', onBill: null };
	};
	const orders = new Map<Id<'orders'>, Promise<Doc<'orders'> | null>>();
	const order = (id: Id<'orders'>) => {
		let found = orders.get(id);
		if (!found) {
			found = read.get(ctx.db.get(id));
			orders.set(id, found);
		}
		return found;
	};
	const receipts = new Map<Id<'orders'>, Promise<ClassifiedReceipt>>();
	const classify = (receipt: Doc<'orders'>) => {
		let found = receipts.get(receipt._id);
		if (!found) {
			found = classifyReceipt(ctx, receipt).then(classified => {
				if (!classified.complete) incomplete = true;
				return classified;
			});
			receipts.set(receipt._id, found);
		}
		return found;
	};
	let pricing: Promise<{ settings: BillSettings; reads: OrderReads }> | null = null;
	const ref = (bill: Doc<'orders'>) => ({ orderId: bill._id, title: receiptTitle(bill) });
	/**
	 * The first bill, by BILL_ORDER, of these orders and of those holding one of `lines` (a stay's or
	 * visit's order rows), and whether a voided bill held it (the row then counts as not on a bill).
	 */
	const billOf = async (found: Doc<'orders'>[], lines: () => Promise<Doc<'orderLines'>[]>) => {
		const all = [...found];
		if (!all.some(bill => bill.status === 'paid')) {
			const held = await Promise.all((await read.rows(lines(), BILL_LINES)).map(line => order(line.orderId)));
			all.push(...held.filter(bill => bill !== null));
		}
		const bill = all.filter(bill => BILL_ORDER.includes(bill.status)).sort((a, b) => BILL_ORDER.indexOf(a.status) - BILL_ORDER.indexOf(b.status))[0];
		return { onBill: bill ? ref(bill) : null, voided: !bill && all.some(other => other.status === 'void') };
	};
	/** A row a voided bill held and nothing settled since: "Bill voided" rather than looking unpaid or settled. */
	const afterVoid = (state: TransactionStatus, voided: boolean): TransactionStatus => voided && (state === 'noPayment' || state === 'upcoming' || state === 'deposit') ? 'billVoided' : state;

	const reader: TimelineMoney<RowMoney> = {
		classify,
		async receipt(receipt) {
			const skipped = unread(receipt.currency, receipt.total);
			if (skipped) return skipped;
			if (receipt.status === 'void' && receipt.voidUnreceived) return { currency: receipt.currency, amount: receipt.total, paid: null, inSpend: false, status: 'void', onBill: null };
			const classified = await classify(receipt);
			const buckets = [...classified.stays.values(), classified.unlinkedRoom, classified.nonRoom];
			const paid = roundMoney(sum(buckets, bucket => bucket.net));
			const gross = roundMoney(sum(buckets, bucket => bucket.gross));
			const state: TransactionStatus = receipt.status === 'void' ? 'void' : gross > 0 && paid <= 0 ? 'refunded' : paid < gross ? 'partRefunded' : 'paid';
			// As payerReceipts: the kept profile's paid or voided receipts with items, in THB.
			return { currency: receipt.currency, amount: receipt.total, paid, inSpend: receipt.customerId === keptId && receipt.hasItems && receipt.currency === 'THB', status: state, onBill: null };
		},

		async stay(booking) {
			const skipped = unread(booking.currency, booking.total);
			if (skipped) return skipped;
			// As guestStays: payment rows only when the stay has money paid, refund rows only when it has refunds.
			const [payments, refunds] = await Promise.all([
				booking.amountPaid > 0 ? read.rows(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(ROWS + 1), ROWS) : [],
				booking.amountRefunded > 0 ? read.rows(ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(ROWS + 1), ROWS) : [],
			]);
			const paidOn = await Promise.all(payments.map(payment => payment.status === 'recorded' && payment.orderId ? order(payment.orderId) : null));
			let direct = 0;
			let gross = 0;
			let own = false;
			const bills: Doc<'orders'>[] = [];
			const payerless = new Map<Id<'orders'>, Doc<'orders'>>();
			for (const [index, payment] of payments.entries()) {
				if (payment.status !== 'recorded') continue;
				const bill = paidOn[index];
				if (bill) {
					bills.push(bill);
					// A bill with a payer is that payer's money; one with no payer gives this stay its share below.
					if (!bill.customerId && !bill.voidUnreceived) payerless.set(bill._id, bill);
					continue;
				}
				direct += payment.amount - payment.refunded;
				gross += payment.amount;
				own = true;
			}
			// Refunds of a payment are in its `refunded`; older refunds of the stay itself come off here.
			for (const refund of refunds) {
				if (refund.paymentId || refund.orderId) continue;
				direct -= refund.amount;
				own = true;
			}
			let shares = 0;
			for (const bill of payerless.values()) {
				if (bill.currency !== 'THB') continue;
				const classified = await classify(bill);
				shares += classified.stays.get(booking._id)?.net ?? 0;
				gross += classified.stays.get(booking._id)?.gross ?? 0;
				// The bill's non-room money goes with the one stay it paid (guestStays), when that stay is this one.
				if (classified.stays.size === 1 && classified.stays.has(booking._id)) {
					shares += classified.nonRoom.net;
					gross += classified.nonRoom.gross;
				}
				own = true;
			}
			const { onBill, voided } = await billOf(bills, () => ctx.db.query('orderLines').withIndex('by_bookingId', q => q.eq('bookingId', booking._id)).take(BILL_LINES + 1));
			const paid = roundMoney(direct + shares);
			const state: TransactionStatus = booking.status === 'cancelled' ? 'cancelled' : onBill ? 'onBill' : afterVoid(paidState(booking.total, gross, paid, !stayStarted(booking, today)), voided);
			return {
				currency: booking.currency, amount: onBill ? null : booking.total, paid: onBill && !own ? null : paid,
				inSpend: booking.customerId === keptId && booking.currency === 'THB', status: state, onBill,
			};
		},

		async visit(visit) {
			const skipped = unread(visit.currency, appointmentTotalPrice(visit));
			if (skipped) return skipped;
			// As serviceVisits: direct payments only (a visit paid at Checkout has no payment rows; its receipt counts).
			const [payments, { onBill, voided }] = await Promise.all([
				visit.amountPaid > 0 ? read.rows(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id)).take(ROWS + 1), ROWS) : [],
				billOf([], () => ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', visit._id)).take(BILL_LINES + 1)),
			]);
			const recorded = payments.filter(payment => payment.status === 'recorded');
			const paid = roundMoney(sum(recorded, payment => payment.amount - payment.refunded));
			const amount = appointmentTotalPrice(visit);
			const ahead = visit.status === 'booked' || visit.status === 'arrived' || visit.status === 'in_service';
			// On a bill, the rest of the money is the bill's: the row keeps only its own payments (a deposit), as a stay does.
			const state: TransactionStatus = visit.status === 'cancelled' ? 'cancelled' : visit.status === 'no_show' ? 'noShow' : visit.coverage ? 'package'
				: onBill ? 'onBill' : afterVoid(paidState(amount, sum(recorded, payment => payment.amount), paid, ahead), voided);
			return {
				currency: visit.currency, amount: onBill ? null : amount, paid: onBill && !recorded.length ? null : paid,
				inSpend: visit.currency === 'THB', status: state, onBill,
			};
		},

		async bill(bill) {
			// Past the read budget openBillDue says the bill is `unchecked`, so it is listed but not added up.
			pricing ??= billSettings(ctx, actor, today).then(settings => ({ settings, reads: countedReads(ctx) }));
			const { reads, settings } = await pricing;
			const { due, state, total, owed } = await openBillDue(ctx, bill, reads, settings);
			const inUnpaid = countsTowardUnpaid({ currency: bill.currency, state });
			// Deposits already show as Paid on their stays and visits, so the bill shows what is left after them,
			// and as Paid only what was taken on it (a payment in progress, its vouchers).
			return {
				currency: bill.currency, amount: owed, paid: roundMoney(owed - due), inSpend: false,
				status: blockedBill({ state }) ? 'check' : state === 'paying' ? 'paying' : 'unpaid', onBill: null, bill: { due, deposits: roundMoney(total - owed), state, inUnpaid },
			};
		},
	};
	return { reader, incomplete: () => incomplete };
}

export const paymentRow = v.object({
	key: v.string(),
	at: v.number(),
	type: v.union(v.literal('payment'), v.literal('refund')),
	/** How it was paid or given back; `voucher` names the method only, never which voucher. */
	method: v.string(),
	amount: v.number(),
	/** What later refunds took back from this payment (payments only). */
	refunded: v.number(),
	cancelled: v.boolean(),
	/** A stay payment settled on a bill: that bill. */
	onBill: v.union(billRef, v.null()),
	/** A refund's reason. */
	note: v.union(v.string(), v.null()),
});
export type PaymentRow = Infer<typeof paymentRow>;

export const NOT_THIS_CUSTOMER = 'This row isn\'t on this customer any more. Reload the profile.';

/** Names the bill an id points at, each read once. */
function billNames(ctx: QueryCtx, read: ReturnType<typeof budgetedReads>) {
	const found = new Map<Id<'orders'>, Promise<Doc<'orders'> | null>>();
	return async (id: Id<'orders'> | undefined) => {
		if (!id) return null;
		let bill = found.get(id);
		if (!bill) {
			bill = read.get(ctx.db.get(id));
			found.set(id, bill);
		}
		const doc = await bill;
		return doc ? { orderId: doc._id, title: receiptTitle(doc) } : null;
	};
}

/**
 * The payments and refunds under one Transactions row, oldest first, for a viewer with `money`. The
 * row must belong to the customer or a profile merged into them (receipts and bills by payer, stays by
 * guest, visits by `attendeeId ?? reportCustomerId`); anything else is refused before its money is read.
 * Reads: the merge chain, the row, then at most 51 rows per payment or refund table.
 */
export async function readRowPayments(ctx: QueryCtx, customer: Doc<'customers'>, kind: 'stay' | 'visit' | 'receipt' | 'bill', id: string) {
	let more = false;
	const read = budgetedReads(ctx, () => { more = true; });
	const chain = new Set<string>([customer._id]);
	try {
		for (const alias of await mergedProfiles(ctx, customer._id, read)) chain.add(alias._id);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		// A chain this long can't be checked in full: refuse rather than guess the row is theirs.
		throw new ConvexError(NOT_THIS_CUSTOMER);
	}
	const mine = (owner: Id<'customers'> | undefined) => {
		if (!owner || !chain.has(owner)) throw new ConvexError(NOT_THIS_CUSTOMER);
	};
	const rows: PaymentRow[] = [];
	const take = <T>(range: Promise<T[]>) => read.rows(range, PAYMENT_ROWS);
	if (kind === 'stay') {
		const bookingId = ctx.db.normalizeId('bookings', id);
		const booking = bookingId ? await read.get(ctx.db.get(bookingId)) : null;
		mine(booking?.customerId);
		const stayId = booking!._id;
		const payments = await take(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', stayId)).take(PAYMENT_ROWS + 1));
		const billOf = billNames(ctx, read);
		for (const payment of payments) {
			rows.push({ key: payment._id, at: payment.effectiveAt, type: 'payment', method: payment.method, amount: payment.amount, refunded: payment.refunded, cancelled: payment.status === 'cancelled', onBill: await billOf(payment.orderId), note: payment.note ?? null });
		}
		// A refund of money taken on a bill is the bill's (its receipt lists it too): named "On <bill>", as the row's Paid leaves it out.
		const viaBill = new Map(payments.map(payment => [payment._id as string, payment.orderId]));
		for (const refund of await take(ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', stayId)).take(PAYMENT_ROWS + 1))) {
			const onBill = await billOf(refund.orderId ?? (refund.paymentId ? viaBill.get(refund.paymentId) : undefined));
			rows.push({ key: refund._id, at: refund.effectiveAt, type: 'refund', method: refund.method, amount: refund.amount, refunded: 0, cancelled: false, onBill, note: refund.reason });
		}
	} else if (kind === 'visit') {
		const appointmentId = ctx.db.normalizeId('appointments', id);
		const visit = appointmentId ? await read.get(ctx.db.get(appointmentId)) : null;
		mine(visit?.attendeeId ?? visit?.reportCustomerId);
		const visitId = visit!._id;
		for (const payment of await take(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visitId)).take(PAYMENT_ROWS + 1))) {
			rows.push({ key: payment._id, at: payment.effectiveAt, type: 'payment', method: payment.method, amount: payment.amount, refunded: payment.refunded, cancelled: payment.status === 'cancelled', onBill: null, note: null });
		}
		const billOf = billNames(ctx, read);
		for (const refund of await take(ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visitId)).take(PAYMENT_ROWS + 1))) {
			// The row's Paid is its payments less their `refunded`: a refund of a payment is in it, one on a bill is the bill's,
			// and one of neither was never taken off (as lifetime spend).
			const note = refund.paymentId || refund.orderId ? refund.reason : `${refund.reason} · not taken off Paid`;
			rows.push({ key: refund._id, at: refund.effectiveAt, type: 'refund', method: refund.method, amount: refund.amount, refunded: 0, cancelled: false, onBill: await billOf(refund.orderId), note });
		}
	} else {
		const orderId = ctx.db.normalizeId('orders', id);
		const bill = orderId ? await read.get(ctx.db.get(orderId)) : null;
		mine(bill?.customerId);
		const billId = bill!._id;
		// A corrected receipt's tenders replace its payment rows (orderNet receiptRows).
		if (bill!.amendedTenders) {
			bill!.amendedTenders.forEach((tender, index) => rows.push({ key: `${billId}:${index}`, at: bill!.paymentEffectiveAt ?? bill!.paidAt ?? bill!.updatedAt, type: 'payment', method: tender.method, amount: tender.amount, refunded: 0, cancelled: false, onBill: null, note: null }));
		} else {
			for (const payment of await take(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', billId)).take(PAYMENT_ROWS + 1))) {
				rows.push({ key: payment._id, at: payment.effectiveAt ?? payment.createdAt, type: 'payment', method: payment.method, amount: payment.amount, refunded: 0, cancelled: false, onBill: null, note: null });
			}
		}
		const refunds = await Promise.all([
			take(ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', billId)).take(PAYMENT_ROWS + 1)),
			take(ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', billId)).take(PAYMENT_ROWS + 1)),
			take(ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', billId)).take(PAYMENT_ROWS + 1)),
		]);
		for (const refund of refunds[0]) rows.push({ key: refund._id, at: refund.createdAt, type: 'refund', method: refund.method, amount: refund.amount, refunded: 0, cancelled: false, onBill: null, note: refund.reason });
		for (const refund of [...refunds[1], ...refunds[2]]) rows.push({ key: refund._id, at: refund.effectiveAt, type: 'refund', method: refund.method, amount: refund.amount, refunded: 0, cancelled: false, onBill: null, note: refund.reason });
	}
	return { payments: rows.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key)), more };
}
