import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { inGroups, readBudget } from '../../lib/readBudget';
import { budgetedReads } from './customerReads';
import type { TransactionRow } from './customerTransactions';
import { MAX_LINES, orderLines } from './orderLines';

/**
 * What each Transactions row is about, for the visit page's Money tab, which shows one row for one thing:
 * what a receipt or bill covers, how a row's money was paid, and the visit or bill a package or voucher
 * change belongs to. Names and ids only; no amount comes from here.
 */

/** Payment rows read for how one row was paid. */
const PAYMENTS = 10;
/** Rows described side by side. */
const ROWS_AT_ONCE = 10;

export const rowAbout = v.object({
	key: v.string(),
	/** A receipt's or bill's rows by name, each once. */
	what: v.optional(v.array(v.string())),
	/** The visits and stays its rows are for. */
	appointmentIds: v.optional(v.array(v.id('appointments'))),
	bookingIds: v.optional(v.array(v.id('bookings'))),
	/** How it was paid, by method name. */
	methods: v.optional(v.array(v.string())),
	/** A package or voucher change: the visit it was used for, or the bill that sold or took it. */
	appointmentId: v.optional(v.id('appointments')),
	orderId: v.optional(v.id('orders')),
});
export type RowAbout = Infer<typeof rowAbout>;

const unique = <T>(values: readonly T[]) => [...new Set(values)];

/** Bounded per row; past the page's read budget the remaining rows are left as they are (`partial`). */
export async function readRowAbout(ctx: QueryCtx, rows: readonly TransactionRow[]) {
	let partial = false;
	const read = budgetedReads(ctx, () => { partial = true; });
	const budget = readBudget(ctx);
	const about = await inGroups(rows.map(row => async (): Promise<RowAbout[]> => {
		if (budget.exhausted) {
			partial = true;
			return [];
		}
		const found = await one(row);
		return found ? [{ key: row.key, ...found }] : [];
	}), ROWS_AT_ONCE);
	return { about: about.flat(), partial };

	/** How a bill was paid: its corrected tenders, else its payments. */
	async function billMethods(order: Doc<'orders'>) {
		return order.amendedTenders
			? order.amendedTenders.map(tender => tender.method)
			: (await read.rows(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(PAYMENTS), PAYMENTS)).map(payment => payment.method);
	}

	/** Every way it was paid: its own payments, then the bills that took the rest, which may be on another list or none. */
	async function methodsOf(payments: Promise<readonly { method: string; status?: string; orderId?: Id<'orders'> }[]>) {
		const found = (await read.rows(payments as Promise<{ method: string; status?: string; orderId?: Id<'orders'> }[]>, PAYMENTS)).filter(payment => payment.status !== 'cancelled');
		const methods = found.filter(payment => !payment.orderId).map(payment => payment.method);
		const bills = await Promise.all(unique(found.flatMap(payment => payment.orderId ? [payment.orderId] : [])).map(async orderId => {
			const order = await read.get(ctx.db.get(orderId));
			return order ? await billMethods(order) : [];
		}));
		return unique([...methods, ...bills.flat()]);
	}

	async function one(row: TransactionRow): Promise<Omit<RowAbout, 'key'> | null> {
		switch (row.kind) {
			case 'receipt':
			case 'bill': {
				const order = await read.get(ctx.db.get(row.orderId));
				if (!order) return null;
				const [lines, methods] = await Promise.all([read.rows<Doc<'orderLines'>>(orderLines(ctx, order._id), MAX_LINES), billMethods(order)]);
				return {
					what: unique(lines.map(line => line.name)),
					appointmentIds: unique(lines.flatMap(line => line.appointmentId ? [line.appointmentId] : [])),
					bookingIds: unique(lines.flatMap(line => line.bookingId && !line.appointmentId ? [line.bookingId] : [])),
					methods: unique(methods),
				};
			}
			case 'visit':
				return row.paid ? { methods: await methodsOf(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', row.appointmentId)).take(PAYMENTS)) } : null;
			case 'stay':
				return row.paid ? { methods: await methodsOf(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', row.bookingId)).take(PAYMENTS)) } : null;
			case 'package': {
				const id = ctx.db.normalizeId('sessionUses', row.key);
				const use = id ? await read.get(ctx.db.get(id)) : null;
				const line = use?.lineId ? await read.get(ctx.db.get(use.lineId)) : null;
				const appointmentId = use?.activeAppointmentId ?? line?.appointmentId;
				if (appointmentId) return { appointmentId };
				return line ? { orderId: line.orderId } : null;
			}
			case 'voucher':
			case 'credit': {
				const id = ctx.db.normalizeId('voucherEntries', row.key);
				const entry = id ? await read.get(ctx.db.get(id)) : null;
				if (!entry) return null;
				// As the writers name them: a top-up after its bill's row, a spend after the bill, a new voucher by what issued it.
				const [from, source] = entry.sourceKey.split(':');
				const spentOn = from === 'sale' ? ctx.db.normalizeId('orders', source ?? '') : null;
				if (spentOn) return { orderId: spentOn };
				const lineId = from === 'topup' ? ctx.db.normalizeId('orderLines', source ?? '') : null;
				const line = lineId ? await read.get(ctx.db.get(lineId)) : null;
				if (line) return { orderId: line.orderId };
				const voucher = entry.kind === 'issue' ? await read.get(ctx.db.get(entry.voucherId)) : null;
				return voucher && 'orderId' in voucher.source ? { orderId: voucher.source.orderId } : null;
			}
			default:
				return null;
		}
	}
}
