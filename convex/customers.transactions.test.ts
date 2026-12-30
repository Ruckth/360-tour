// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { trimTransaction, type TransactionRow } from './pos/private/customerTransactions';
import { customerLens } from './shared/customerLens';
import { staffCapabilities } from './shared/staffTypes';
import { roundMoney } from './shared/money';
import { resortMidnight, resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const DAY = 86_400_000;
const resortDay = (days = 0) => resortTodayIso(Date.now() + days * DAY);
const { saleSwitches, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void saleSwitches;
const COMPANY_WIDE = 'Customers is open to company-wide staff only until customers have branches.';
const NOT_THEIRS = 'This row isn\'t on this customer any more';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); });

/**
 * The visit page's Money tab reads through its own endpoints (`pos/customerMoney`). Every read this suite
 * makes of today's ones is made of those too, and the two have to answer the same to the satang.
 */
const TO_PAY = ['items', 'otherBills', 'totals', 'mayBeMore', 'adjustCredit'];
const same = async <T>(today: Promise<T>, money: Promise<T>): Promise<T> => {
	const [a, b] = await Promise.all([today, money]);
	// The visit page also says what each row is about; the rows and figures are the profile's.
	const shared = { ...b as T & { about?: unknown } };
	delete shared.about;
	expect(shared).toEqual(a);
	return a;
};

async function setup(options: { transactionLimits?: boolean } = {}) {
	vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
	const t = convexTest({ schema, modules, ...options });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	const ids = await t.run(async ctx => ({
		propertyId: await ctx.db.insert('properties', {
			slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
			bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}),
		serviceId: await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 107000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 }),
		staffId: await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 }),
	}));
	/** A customer written directly, so no recompute is queued; `mergedInto` makes it a merged-in profile. */
	const customer = (name: string, fields: Partial<Doc<'customers'>> = {}) => t.run(ctx => ctx.db.insert('customers', { name, revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, ...fields }));
	const stay = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, checkIn: string, fields: Partial<Doc<'bookings'>> = {}) => insertFixture(ctx, 'bookings', {
		propertyId: ids.propertyId, guestName: 'Guest', guestPhone: '0812345678', checkIn, checkOut: checkIn, guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000,
		currency: 'THB', paymentStatus: 'pending', amountPaid: 0, status: 'confirmed', createdAt: 0, ...(customerId ? { customerId, customerLink: { source: 'staff' as const, at: 1, by: 'owner@example.com' } } : {}), ...fields,
	});
	const receipt = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, paidAt: number, fields: Partial<Doc<'orders'>> = {}) =>
		insertFixture(ctx, 'orders', { ...(customerId ? { customerId } : {}), status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: paidAt, updatedAt: paidAt, paidAt, ...fields });
	const line = (ctx: MutationCtx, orderId: Id<'orders'>, fields: Partial<Doc<'orderLines'>> = {}) =>
		insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 1, unitPrice: 100000, currency: 'THB', createdAt: 1, ...fields });
	const tender = (ctx: MutationCtx, orderId: Id<'orders'>, amount: number, method: 'cash' | 'card' = 'cash') =>
		ctx.db.insert('orderPayments', { orderId, method, amount, idempotencyKey: `${orderId}:${method}:${amount}`, createdBy: 'owner@example.com', createdAt: 1 });
	/** An open bill of one extra row. */
	const bill = async (ctx: MutationCtx, customerId: Id<'customers'>, price: number, qty = 1) => {
		const orderId = await insertFixture(ctx, 'orders', { customerId, status: 'draft', hasItems: true, itemCount: qty, total: price * qty, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: Date.now(), updatedAt: Date.now() });
		await line(ctx, orderId, { unitPrice: price, qty });
		return orderId;
	};
	const stayPayment = (ctx: MutationCtx, bookingId: Id<'bookings'>, amount: number, fields: Partial<Doc<'bookingPayments'>> = {}) =>
		ctx.db.insert('bookingPayments', { bookingId, origin: 'online', method: 'card', amount, currency: 'THB', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', refunded: 0, status: 'recorded', ...fields });
	const visit = (ctx: MutationCtx, end: number, fields: Partial<Doc<'appointments'>>) => insertFixture(ctx, 'appointments', {
		serviceId: ids.serviceId, staffId: ids.staffId, start: end - 3_600_000, end, blockedUntil: end, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'completed',
		paymentStatus: 'unpaid', price: 107000, currency: 'THB', confirmationCode: `APPT-${end}-${Math.random()}`, accessToken: 'test-only', createdAt: 1, ...fields,
	});
	const visitPayment = (ctx: MutationCtx, appointmentId: Id<'appointments'>, amount: number, refunded = 0) =>
		ctx.db.insert('appointmentPayments', { appointmentId, amount, currency: 'THB', method: 'cash', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', idempotencyKey: `pay-${appointmentId}-${amount}`, status: 'recorded', refunded });
	/** A package grant with one entry per time in `uses`, sold on a receipt at `soldAt`. */
	const grant = async (ctx: MutationCtx, ownerId: Id<'customers'>, soldAt: number, uses: number[]) => {
		const orderId = await receipt(ctx, ownerId, soldAt);
		const lineId = await line(ctx, orderId, { kind: 'package', name: 'Spa 5', unitPrice: 500000 });
		const packageId = await ctx.db.insert('packages', { name: 'Spa 5', status: 'active', sort: 0, revision: 0 });
		const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Spa 5', price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
		const expiresAt = Date.now() + 100 * DAY;
		const grantId = await ctx.db.insert('sessionGrants', {
			ownerId, packageVersionId, branchId, orderId, lineId, contentKey: 'massage', total: uses.length, used: 0, paidUnits: uses.length, goodwillUnits: 0,
			paidShare: 500000, returnedUnits: 0, expiresAt, issuedTerms: { expiresAt, serviceIds: [], allowTransfer: true }, settingsRevision, terms, revision: 1, grantServiceIds: [],
		});
		for (const [index, at] of uses.entries()) {
			await ctx.db.insert('sessionUses', { grantId, kind: index ? 'use' : 'issue', sourceKey: `u:${grantId}:${index}`, createdAt: at, actor: 'owner', guestFact: 'x', before: { paid: uses.length - index, goodwill: 0 }, after: { paid: uses.length - index - 1, goodwill: 0 } });
		}
		return grantId;
	};
	/** A gift voucher (or with `credit`, a credit account) with one entry per time in `entries`. */
	const voucher = async (ctx: MutationCtx, customerId: Id<'customers'>, soldAt: number, entries: number[], credit = false) => {
		const source = credit ? { kind: 'credit' as const } : await (async () => {
			const orderId = await receipt(ctx, customerId, soldAt);
			return { kind: 'sale' as const, orderId, lineId: await line(ctx, orderId, { kind: 'voucher', name: 'Gift voucher', unitPrice: 300000 }) };
		})();
		const voucherId = await ctx.db.insert('vouchers', {
			faceValue: 300000, paidBalance: 300000, goodwillBalance: 0, status: 'active', branchId, customerId, source,
			issuedExpiresAt: null, effectiveExpiresAt: null, revision: 1, settingsRevision, terms,
		});
		for (const [index, at] of entries.entries()) {
			await ctx.db.insert('voucherEntries', { voucherId, kind: index ? 'spend' : 'issue', sourceKey: `v:${voucherId}:${index}`, createdAt: at, actor: 'owner', guestFact: 'x', before: { paid: 300000 - index, goodwill: 0 }, after: { paid: 299999 - index, goodwill: 0 } });
		}
		return voucherId;
	};
	type Page = { rows: TransactionRow[]; next: string | null; partial: boolean };
	const transactions = (customerId: Id<'customers'>, cursor: string | null = null, kind: 'stays' | 'spa' | 'bills' | 'credit' | 'unpaid' | null = null, today = resortDay(0)): Promise<Page> =>
		same(owner.query(api.pos.customerHistory.customerTransactions, { customerId, cursor, kind, today }), owner.query(api.pos.customerMoney.transactions, { customerId, cursor, kind, today }));
	/** Every page, in order, and whether any was partial. */
	const allRows = async (customerId: Id<'customers'>, kind: Parameters<typeof transactions>[2] = null, today = resortDay(0)) => {
		const rows: TransactionRow[] = [];
		let cursor: string | null = null;
		let partial = false;
		let pages = 0;
		do {
			const page: Page = await transactions(customerId, cursor, kind, today);
			rows.push(...page.rows);
			partial ||= page.partial;
			cursor = page.next;
			pages++;
		} while (cursor !== null && pages < 50);
		return { rows, partial, pages };
	};
	const payments = (customerId: Id<'customers'>, kind: 'stay' | 'visit' | 'receipt' | 'bill', id: string) =>
		same(owner.query(api.pos.customerHistory.customerTransactionPayments, { customerId, kind, id }), owner.query(api.pos.customerMoney.payments, { customerId, kind, id }));
	// The tab's answer is Unpaid's own for the bills, with its "To pay" rows beside it (customers.toPay.test.ts).
	const unpaidOf = (customerId: Id<'customers'>, today = resortDay(0)) =>
		same(owner.query(api.pos.customerHistory.customerUnpaid, { customerId, today }).then(({ unbilled, moreUnbilled, owed, ...bills }) => { void unbilled; void moreUnbilled; void owed; return bills; }),
			owner.query(api.pos.customerMoney.unpaid, { customerId, today }).then(answer => Object.fromEntries(Object.entries(answer).filter(([key]) => !TO_PAY.includes(key))) as Pick<typeof answer, 'total' | 'bills'>));
	const balancesOf = (customerId: Id<'customers'>, today = resortDay(0)) =>
		same(owner.query(api.pos.customerHistory.customerBalances, { customerId, today }), owner.query(api.pos.customerMoney.balances, { customerId, today }));
	return { t, owner, manager, branchId, ...ids, customer, stay, receipt, line, tender, bill, stayPayment, visit, visitPayment, grant, voucher, transactions, allRows, payments, unpaidOf, balancesOf };
}

const moneyOf = (row: TransactionRow) => 'paid' in row ? row : null;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe('transactions', () => {
	it('lists money rows newest first, upcoming on top, and leaves profile changes, links and chats to Activity', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const now = Date.now();
		const seeded = await s.t.run(async ctx => {
			const upcoming = await s.stay(ctx, mia, resortDay(30), { total: 900000, amountPaid: 270000 });
			await s.stayPayment(ctx, upcoming, 270000);
			const past = await s.stay(ctx, mia, resortDay(-10));
			const soon = await s.visit(ctx, now + 5 * DAY, { reportCustomerId: mia, status: 'booked' });
			const done = await s.visit(ctx, now - 2 * DAY, { reportCustomerId: mia, amountPaid: 107000, paymentStatus: 'paid' });
			await s.visitPayment(ctx, done, 107000, 7000);
			const openBill = await s.bill(ctx, mia, 45000, 2);
			const paid = await s.receipt(ctx, mia, now - DAY, { receiptNumber: 12 });
			await s.tender(ctx, paid, 100000);
			await s.voucher(ctx, mia, now - 20 * DAY, [now - 20 * DAY, now - 3 * DAY]);
			await ctx.db.insert('conversations', { channel: 'web', visitorId: 'v', createdAt: now, customerId: mia });
			await ctx.db.insert('recordChanges', { entityType: 'customer', entityId: mia, kind: 'edited', recordedAt: now, effectiveAt: now, actor: 'owner@example.com' });
			return { upcoming, past, soon, done, openBill, paid };
		});
		const { rows, partial } = await s.allRows(mia);
		expect(partial).toBe(false);
		const times = rows.map(row => row.at);
		expect(times).toEqual([...times].sort((a, b) => b - a));
		expect(rows[0]).toMatchObject({ kind: 'stay', key: seeded.upcoming, status: 'deposit', amount: 900000, paid: 270000, inSpend: true, onBill: null });
		expect(rows[1]).toMatchObject({ kind: 'visit', key: seeded.soon, status: 'upcoming', visitStatus: 'booked', amount: 107000, paid: 0 });
		expect(new Set(rows.map(row => row.kind))).toEqual(new Set(['stay', 'visit', 'bill', 'receipt', 'voucher']));
		expect(rows.find(row => row.key === seeded.openBill)).toMatchObject({ kind: 'bill', amount: 90000, paid: 0, due: 90000, billState: 'due', inUnpaid: true, status: 'unpaid', inSpend: false });
		expect(rows.find(row => row.key === seeded.paid)).toMatchObject({ kind: 'receipt', title: 'Receipt R-000012', amount: 100000, paid: 100000, status: 'paid', inSpend: true });
		expect(rows.find(row => row.key === seeded.done)).toMatchObject({ kind: 'visit', status: 'partRefunded', paid: 100000, visitStatus: 'completed' });
		expect(rows.find(row => row.key === seeded.past)).toMatchObject({ kind: 'stay', status: 'noPayment', amount: 400000, paid: 0 });
		// Ledger rows carry no money: the sale is on its receipt.
		const ledger = rows.filter(row => row.kind === 'voucher');
		expect(ledger).toHaveLength(2);
		for (const row of ledger) expect(Object.keys(row)).not.toEqual(expect.arrayContaining(['amount']));

		// Activity is the rest of the timeline: no money rows.
		const activity = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId: mia, cursor: null, only: 'activity' });
		expect(new Set(activity.events.map(event => event.kind))).toEqual(new Set(['profile', 'chat']));
		// Each filter shows its own rows.
		expect((await s.balancesOf(mia)).items).toHaveLength(1);
		const kinds = async (kind: Parameters<typeof s.transactions>[2]) => (await s.allRows(mia, kind)).rows.map(row => row.kind);
		expect(await kinds('stays')).toEqual(['stay', 'stay']);
		expect(await kinds('spa')).toEqual(['visit', 'visit']);
		expect(new Set(await kinds('bills'))).toEqual(new Set(['bill', 'receipt']));
		expect(await kinds('credit')).toEqual(['voucher', 'voucher']);
		expect(await kinds('unpaid')).toEqual(['bill']);
	});

	it('follows the money rule: a stay on a bill carries none and names it, a bill with no payer gives the stay its share', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const other = await s.customer('Other payer');
		const now = Date.now();
		const seeded = await s.t.run(async ctx => {
			// Paid on Mia's own receipt: the receipt carries it all.
			const onMine = await s.stay(ctx, mia, resortDay(-20), { amountPaid: 400000 });
			const mine = await s.receipt(ctx, mia, now - 19 * DAY, { total: 400000, receiptNumber: 1 });
			await s.line(ctx, mine, { kind: 'booking', name: 'Stay', unitPrice: 400000, bookingId: onMine });
			await s.tender(ctx, mine, 400000);
			await s.stayPayment(ctx, onMine, 400000, { origin: 'pos', method: 'order', orderId: mine });
			// Paid by another customer: neither row is Mia's money.
			const byOther = await s.stay(ctx, mia, resortDay(-40), { amountPaid: 400000 });
			const theirs = await s.receipt(ctx, other, now - 39 * DAY, { total: 400000, receiptNumber: 2 });
			await s.line(ctx, theirs, { kind: 'booking', name: 'Stay', unitPrice: 400000, bookingId: byOther });
			await s.tender(ctx, theirs, 400000);
			await s.stayPayment(ctx, byOther, 400000, { origin: 'pos', method: 'order', orderId: theirs });
			// A bill with no payer that paid only this stay: the stay gets its share and the bill's other money.
			const payerless = await s.stay(ctx, mia, resortDay(-60), { amountPaid: 400000 });
			const nobody = await s.receipt(ctx, undefined, now - 59 * DAY, { total: 450000, receiptNumber: 3 });
			await s.line(ctx, nobody, { kind: 'booking', name: 'Stay', unitPrice: 400000, bookingId: payerless });
			await s.line(ctx, nobody, { name: 'Dinner', unitPrice: 50000 });
			await s.tender(ctx, nobody, 450000);
			await s.stayPayment(ctx, payerless, 400000, { origin: 'pos', method: 'order', orderId: nobody });
			return { onMine, mine, byOther, theirs, payerless, nobody };
		});
		const { rows } = await s.allRows(mia);
		expect(rows.find(row => row.key === seeded.onMine)).toMatchObject({ kind: 'stay', status: 'onBill', amount: null, paid: null, onBill: { orderId: seeded.mine, title: 'Receipt R-000001' } });
		expect(rows.find(row => row.key === seeded.mine)).toMatchObject({ kind: 'receipt', amount: 400000, paid: 400000, inSpend: true });
		expect(rows.find(row => row.key === seeded.byOther)).toMatchObject({ status: 'onBill', amount: null, paid: null, onBill: { orderId: seeded.theirs } });
		expect(rows.some(row => row.key === seeded.theirs)).toBe(false);
		expect(rows.find(row => row.key === seeded.payerless)).toMatchObject({ status: 'onBill', amount: null, paid: 450000, inSpend: true, onBill: { orderId: seeded.nobody } });
		await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: mia });
		const spend = (await s.t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', mia)).unique()))!.spend;
		expect(spend).toBe(850000);
		expect(rows.reduce((sum, row) => sum + (row.kind !== 'bill' && 'inSpend' in row && row.inSpend ? row.paid ?? 0 : 0), 0)).toBe(spend);
	});

	it('shows a deposit once: as Paid on its stay or visit, and taken off the open bill it sits on', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const seeded = await s.t.run(async ctx => {
			const bookingId = await s.stay(ctx, mia, resortDay(1), { checkOut: resortDay(4), nights: 3, subtotal: 3000000, total: 3000000, amountPaid: 1000000, confirmationCode: 'CONF-MIA' });
			await s.stayPayment(ctx, bookingId, 1000000);
			const start = resortMidnight(resortDay(0)) + 12 * 3_600_000; // Today, whatever the time: a booked visit is owed on its own day only.
			const appointmentId = await s.visit(ctx, start + 3_600_000, { reportCustomerId: mia, status: 'booked', amountPaid: 20000 });
			await s.visitPayment(ctx, appointmentId, 20000);
			return { bookingId, appointmentId };
		});
		const { orderId } = await s.owner.mutation(api.pos.commands.attach.attach, { bookingId: seeded.bookingId, customerId: mia });
		await s.owner.mutation(api.pos.commands.attach.attach, { orderId, appointmentId: seeded.appointmentId });
		const view = (await s.owner.query(api.pos.orders.getOrder, { orderId, view: 'checkout' }))!;
		const { rows } = await s.allRows(mia);
		const stay = rows.find(row => row.key === seeded.bookingId);
		const visit = rows.find(row => row.kind === 'visit');
		const bill = rows.find(row => row.key === orderId);
		expect(stay).toMatchObject({ kind: 'stay', status: 'onBill', amount: null, paid: 1000000, inSpend: true, onBill: { orderId } });
		expect(visit).toMatchObject({ kind: 'visit', status: 'onBill', amount: null, paid: 20000, inSpend: true, onBill: { orderId } });
		// The bill shows what is left after the deposit, none of it paid on the bill itself: Amount − Paid is what Checkout takes.
		expect(bill).toMatchObject({ kind: 'bill', amount: view.totals.due, paid: 0, deposits: 1000000, due: view.totals.due, inSpend: false });
		expect(view.totals.due).toBe(3000000 + 107000 - 1000000);
		// No baht is Paid on two rows: the rows' Paid adds up to what was taken, once.
		expect(rows.reduce((total, row) => total + (moneyOf(row)?.paid ?? 0), 0)).toBe(1000000 + 20000);
		await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: mia });
		const spend = (await s.t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', mia)).unique()))!.spend;
		expect(spend).toBe(1000000 + 20000);
		const unpaid = await s.unpaidOf(mia);
		expect(unpaid.total).toBe((bill as { amount: number }).amount);
	});

	it('names only a live bill: a stay or visit whose bill was voided is "Bill voided" and unbilled, not settled', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const now = Date.now();
		const seeded = await s.t.run(async ctx => {
			const stayId = await s.stay(ctx, mia, resortDay(-20), { amountPaid: 400000 });
			const voided = await s.receipt(ctx, mia, now - 19 * DAY, { total: 400000, status: 'void', voidUnreceived: true, receiptNumber: 4 });
			await s.line(ctx, voided, { kind: 'booking', name: 'Stay', unitPrice: 400000, bookingId: stayId });
			await s.stayPayment(ctx, stayId, 400000, { origin: 'pos', method: 'order', orderId: voided });
			const visitId = await s.visit(ctx, now - 2 * DAY, { reportCustomerId: mia });
			const voidBill = await s.receipt(ctx, mia, now - 2 * DAY, { status: 'void', voidUnreceived: true, receiptNumber: 5 });
			await s.line(ctx, voidBill, { kind: 'service', name: 'Massage', unitPrice: 107000, appointmentId: visitId });
			return { stayId, voided, visitId, voidBill };
		});
		const { rows } = await s.allRows(mia);
		expect(rows.find(row => row.key === seeded.stayId)).toMatchObject({ kind: 'stay', status: 'billVoided', onBill: null, amount: 400000, paid: 0 });
		expect(rows.find(row => row.kind === 'visit')).toMatchObject({ status: 'billVoided', onBill: null, amount: 107000, paid: 0 });
		expect(rows.find(row => row.key === seeded.voided)).toMatchObject({ kind: 'receipt', status: 'void', paid: null, inSpend: false });
	});

	it('shows a visit with a deposit and its balance paid at Checkout as on its bill, Paid being the deposit', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const now = Date.now();
		const seeded = await s.t.run(async ctx => {
			const visitId = await s.visit(ctx, now - 2 * DAY, { reportCustomerId: mia, amountPaid: 30000, paymentStatus: 'paid' });
			await s.visitPayment(ctx, visitId, 30000);
			const receiptId = await s.receipt(ctx, mia, now - 2 * DAY, { total: 77000, receiptNumber: 6 });
			await s.line(ctx, receiptId, { kind: 'service', name: 'Massage', unitPrice: 107000, appointmentId: visitId, deposit: 30000 });
			await s.tender(ctx, receiptId, 77000);
			return { visitId, receiptId };
		});
		const { rows } = await s.allRows(mia);
		expect(rows.find(row => row.kind === 'visit')).toMatchObject({ status: 'onBill', amount: null, paid: 30000, onBill: { orderId: seeded.receiptId, title: 'Receipt R-000006' } });
		expect(rows.find(row => row.key === seeded.receiptId)).toMatchObject({ kind: 'receipt', paid: 77000, inSpend: true });
		await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: mia });
		const spend = (await s.t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', mia)).unique()))!.spend;
		expect(spend).toBe(107000);
		expect(rows.reduce((total, row) => total + (moneyOf(row)?.inSpend ? moneyOf(row)?.paid ?? 0 : 0), 0)).toBe(spend);
	});

	it('lists open bills Unpaid leaves out under All only: other currencies and bills waiting on a check', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const seeded = await s.t.run(async ctx => {
			const due = await s.bill(ctx, mia, 50000);
			const usd = await s.bill(ctx, mia, 2000);
			await ctx.db.patch(usd, { currency: 'USD' });
			return { due, usd };
		});
		const all = (await s.allRows(mia)).rows;
		expect(all.find(row => row.key === seeded.usd)).toMatchObject({ kind: 'bill', currency: 'USD', inUnpaid: false });
		expect((await s.allRows(mia, 'unpaid')).rows.map(row => row.key)).toEqual([seeded.due]);
	});

	it('shows other currencies without counting them, as the Money card does', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		await s.t.run(async ctx => {
			const usd = await s.receipt(ctx, mia, Date.now() - DAY, { currency: 'USD', total: 5000 });
			await s.tender(ctx, usd, 5000);
		});
		const { rows } = await s.allRows(mia);
		expect(rows).toEqual([expect.objectContaining({ kind: 'receipt', currency: 'USD', amount: 5000, paid: 5000, inSpend: false })]);
	});

	it('pages across every source at one instant, each row once, none skipped', { timeout: 60_000 }, async () => {
		const instant = resortMidnight(resortDay(-3));
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(instant - 3_600_000);
		const s = await setup();
		const mia = await s.customer('Mia');
		// Another customer's bill first, so the order counter exists and the next order is the first row written at the instant.
		await s.t.run(async ctx => s.bill(ctx, await ctx.db.insert('customers', { name: 'Counter', createdBy: 'x', createdAt: 1, updatedAt: 1 }), 100));
		// The open bill's time is its `_creationTime`: insert it exactly at the instant every other row shares.
		vi.setSystemTime(instant);
		const billId = await s.t.run(ctx => s.bill(ctx, mia, 10000));
		await s.t.run(async ctx => {
			const day = resortTodayIso(instant);
			const times = Array.from({ length: 22 }, () => instant);
			for (let i = 0; i < 22; i++) {
				await s.stay(ctx, mia, day);
				await s.receipt(ctx, mia, instant);
				await s.visit(ctx, instant, { reportCustomerId: mia, status: i % 2 ? 'completed' : 'booked' });
			}
			await s.grant(ctx, mia, instant - 9 * DAY, times);
			await s.voucher(ctx, mia, instant - 8 * DAY, times);
			await s.voucher(ctx, mia, instant - 7 * DAY, times, true);
		});
		const all = await s.allRows(mia);
		expect(all.partial).toBe(false);
		const keys = all.rows.map(row => row.key);
		expect(new Set(keys).size).toBe(keys.length);
		const at = (rows: TransactionRow[]) => rows.filter(row => row.at === instant);
		// 22 stays, receipts, visits, package uses, voucher and credit entries, and the bill, all at the instant.
		expect(at(all.rows)).toHaveLength(22 * 6 + 1);
		expect(all.rows.find(row => row.key === billId)).toMatchObject({ kind: 'bill', at: instant });
		// The two sale receipts are earlier.
		expect(all.rows).toHaveLength(22 * 6 + 1 + 2);
		expect(all.pages).toBeGreaterThanOrEqual(7);
		for (const [kind, expected] of [['stays', ['stay']], ['spa', ['visit']], ['bills', ['bill', 'receipt']], ['credit', ['package', 'voucher', 'credit']], ['unpaid', ['bill']]] as const) {
			const filtered = await s.allRows(mia, kind);
			expect(filtered.partial).toBe(false);
			expect(filtered.rows.map(row => row.key)).toEqual(all.rows.filter(row => (expected as readonly string[]).includes(row.kind)).map(row => row.key));
		}
	});

	it('includes profiles merged in through the merge chain, naming them', async () => {
		const s = await setup();
		const kept = await s.customer('Mia');
		const middle = await s.customer('Mia B', { mergedInto: kept, mergedAt: 1, archivedAt: 1 });
		const first = await s.customer('Mia A', { mergedInto: middle, mergedAt: 1, archivedAt: 1 });
		const visitId = await s.t.run(async ctx => {
			const id = await s.visit(ctx, Date.now() - DAY, { attendeeId: first, amountPaid: 107000, paymentStatus: 'paid' });
			await s.visitPayment(ctx, id, 107000);
			return id;
		});
		const { rows } = await s.allRows(kept);
		expect(rows).toEqual([expect.objectContaining({ kind: 'visit', key: visitId, from: 'Mia A', paid: 107000, inSpend: true })]);
		expect((await s.payments(kept, 'visit', visitId)).payments).toEqual([expect.objectContaining({ type: 'payment', method: 'cash', amount: 107000 })]);
		// The middle profile's chain holds the first one too, but not the kept profile's own rows.
		expect((await s.payments(middle, 'visit', visitId)).payments).toHaveLength(1);
	});

	it("reads the kept profile's own rows first, so a merge tree that uses up the budget still shows them and says the page is partial", async () => {
		const s = await setup();
		const root = await s.customer('Kept');
		const receiptId = await s.t.run(async ctx => {
			const orderId = await s.receipt(ctx, root, Date.now() - DAY, { receiptNumber: 7 });
			await s.tender(ctx, orderId, 100000);
			const notes = 'x'.repeat(60_000);
			const alias = (into: Id<'customers'>, i: number) => ctx.db.insert('customers', { name: `Alias ${i}`, notes, revision: 1, mergedInto: into, mergedAt: 1, archivedAt: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			const first = await alias(root, 0);
			for (let i = 1; i < 75; i++) await alias(root, i);
			for (let i = 75; i < 150; i++) await alias(first, i);
			return orderId;
		});
		const args = { customerId: root, cursor: null, kind: null, today: resortDay(0) };
		const page = await s.owner.query(api.pos.customerHistory.customerTransactions, args);
		expect(page.partial).toBe(true);
		// The visit page doesn't open a customer whose profiles can't all be found, on this tab or any other.
		await expect(s.owner.query(api.pos.customerMoney.transactions, args)).rejects.toThrow('too many merged profiles');
		// Discovery spent the budget, so the receipt is listed with its money unread and never counted.
		expect(page.rows.find(row => row.key === receiptId)).toMatchObject({ kind: 'receipt', amount: 100000, paid: null, inSpend: false, status: 'unread' });
	});

	it("reads the money of the first rows when the budget ends among them, however many are read side by side", async () => {
		const s = await setup();
		const root = await s.customer('Kept');
		await s.t.run(async ctx => {
			// The merged profiles use over half of the budget; the receipts' rows are more than the rest of it.
			for (let i = 0; i < 80; i++) await ctx.db.insert('customers', { name: `Alias ${i}`, notes: 'x'.repeat(60_000), revision: 1, mergedInto: root, mergedAt: 1, archivedAt: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			for (let i = 0; i < 10; i++) {
				const orderId = await s.receipt(ctx, root, Date.now() - (i + 1) * DAY, { receiptNumber: i + 1 });
				for (let row = 0; row < 8; row++) await s.line(ctx, orderId, { name: 'y'.repeat(60_000), unitPrice: 12500 });
				await s.tender(ctx, orderId, 100000);
			}
		});
		const page = await s.owner.query(api.pos.customerHistory.customerTransactions, { customerId: root, cursor: null, kind: null, today: resortDay(0) });
		const status = page.rows.flatMap(row => row.kind === 'receipt' ? [row.status] : []);
		expect(status.slice(0, 4)).toEqual(['paid', 'paid', 'paid', 'paid']);
		expect(status).toContain('unread');
	});

	it('is for company-wide staff, and refuses a cursor from another view', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		await expect(s.manager.query(api.pos.customerHistory.customerTransactions, { customerId: mia, cursor: null, kind: null, today: resortDay(0) })).rejects.toThrow(COMPANY_WIDE);
		await expect(s.manager.query(api.pos.customerHistory.customerTransactionPayments, { customerId: mia, kind: 'receipt', id: 'x' })).rejects.toThrow(COMPANY_WIDE);
		await expect(s.t.query(api.pos.customerHistory.customerTransactions, { customerId: mia, cursor: null, kind: null, today: resortDay(0) })).rejects.toThrow();
		await expect(s.transactions(mia, null, null, 'tomorrow')).rejects.toThrow('Invalid date');
		// Transactions accept their own source names; the whole timeline still refuses them.
		const bill = `[1,1,"c-bill:${mia}"]`, booked = `[1,1,"d-report:booked:${mia}"]`;
		await expect(s.transactions(mia, bill)).resolves.toMatchObject({ rows: [] });
		await expect(s.transactions(mia, booked)).resolves.toMatchObject({ rows: [] });
		for (const cursor of [bill, booked]) await expect(s.owner.query(api.pos.customerHistory.customerTimeline, { customerId: mia, cursor })).rejects.toThrow('This page link is out of date');
	});
});

describe('trimming', () => {
	const head = { key: 'k', at: 1, from: null };
	const money = { currency: 'THB', amount: 1000, paid: 400, inSpend: true, status: 'deposit' as const, onBill: null };
	const rows: TransactionRow[] = [
		{ kind: 'stay', ...head, ...money, bookingId: 'b' as Id<'bookings'>, property: 'Villa', checkIn: '2026-12-01', checkOut: '2026-12-03', nights: 2, bookingStatus: 'confirmed', stayStatus: null },
		{ kind: 'bill', ...head, ...money, status: 'unpaid', inSpend: false, orderId: 'o' as Id<'orders'>, title: 'Order #4', due: 600, billState: 'due', inUnpaid: true },
		{ kind: 'receipt', ...head, ...money, status: 'paid', orderId: 'o' as Id<'orders'>, title: 'Receipt R-000001', voided: false, noMoneyReceived: false, refunded: 0 },
		{ kind: 'visit', ...head, ...money, appointmentId: 'a' as Id<'appointments'>, service: 'Massage', staff: 'Nok', visitStatus: 'completed' },
		{ kind: 'credit', ...head, change: 'issue', label: 'Credit', before: 0, after: 500, reason: null },
	];
	// No role has the Customers pages without money today, so the lens is built with directory and without money.
	const owner = customerLens({ role: 'owner', companyScope: true, capabilities: staffCapabilities('owner'), finance: false });
	const frontDesk = { ...owner, money: false };

	it('removes amount, paid and refunded entirely for a viewer without money, keeping what is due on open bills', () => {
		expect(frontDesk).toMatchObject({ directory: true, money: false });
		for (const row of rows) {
			const trimmed = trimTransaction(row, frontDesk);
			for (const field of ['amount', 'paid', 'refunded']) expect(field in trimmed).toBe(false);
			expect(JSON.parse(JSON.stringify(trimmed))).toEqual(trimmed);
		}
		expect(trimTransaction(rows[1], frontDesk)).toMatchObject({ kind: 'bill', due: 600, status: 'unpaid', inUnpaid: true });
		expect(trimTransaction(rows[0], frontDesk)).toMatchObject({ status: 'deposit', currency: 'THB' });
	});

	it("removes an open bill's due for a viewer without the lens's open bills", () => {
		const noDue = { ...owner, due: false };
		expect('due' in trimTransaction(rows[1], noDue)).toBe(false);
		expect(trimTransaction(rows[1], noDue)).toMatchObject({ kind: 'bill', amount: 1000, paid: 400 });
		expect(trimTransaction(rows[0], noDue)).toBe(rows[0]);
	});

	it('keeps every field for a viewer with money', () => {
		expect(owner.money).toBe(true);
		for (const row of rows) expect(trimTransaction(row, owner)).toBe(row);
	});
});

describe('payments under a row', () => {
	it("lists a row's payments and refunds, names voucher tenders only by method, and refuses rows of other customers", async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const other = await s.customer('Somebody else');
		const now = Date.now();
		const seeded = await s.t.run(async ctx => {
			const orderId = await s.receipt(ctx, mia, now - DAY, { total: 150000 });
			const lineId = await s.line(ctx, orderId, { unitPrice: 150000 });
			await s.tender(ctx, orderId, 100000);
			const voucherId = await s.voucher(ctx, mia, now - 30 * DAY, [now - 30 * DAY]);
			await ctx.db.insert('orderPayments', { orderId, method: 'voucher', voucherId, amount: 50000, idempotencyKey: `${orderId}:voucher`, createdBy: 'owner@example.com', createdAt: 2 });
			await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: 20000, currency: 'THB', reason: 'Cold soup', idempotencyKey: `refund:${orderId}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 3, businessDate: resortDay(0) });
			const bookingId = await s.stay(ctx, mia, resortDay(-5), { amountPaid: 120000 });
			await s.stayPayment(ctx, bookingId, 120000, { refunded: 20000, effectiveAt: 5 });
			await ctx.db.insert('bookingRefunds', { bookingId, amount: 20000, currency: 'THB', method: 'card', reason: 'Late check-in', context: 'credit', effectiveAt: 6, recordedAt: 6, recordedBy: 'seed', idempotencyKey: `r-${bookingId}`, netBefore: 120000, netAfter: 100000 });
			const theirStay = await s.stay(ctx, other, resortDay(-5));
			const theirVisit = await s.visit(ctx, now - DAY, { reportCustomerId: other });
			const theirBill = await s.bill(ctx, other, 1000);
			return { orderId, voucherId, bookingId, theirStay, theirVisit, theirBill };
		});
		const receipt = await s.payments(mia, 'receipt', seeded.orderId);
		expect(receipt.payments.map(row => [row.type, row.method, row.amount])).toEqual([['payment', 'cash', 100000], ['payment', 'voucher', 50000], ['refund', 'cash', 20000]]);
		expect(JSON.stringify(receipt)).not.toContain(seeded.voucherId);
		expect(receipt.more).toBe(false);
		const stay = await s.payments(mia, 'stay', seeded.bookingId);
		expect(stay.payments).toEqual([
			expect.objectContaining({ type: 'payment', method: 'card', amount: 120000, refunded: 20000, cancelled: false, onBill: null }),
			expect.objectContaining({ type: 'refund', method: 'card', amount: 20000, note: 'Late check-in' }),
		]);
		// Another customer's rows, and ids of the wrong table, are refused before their money is read.
		await expect(s.payments(mia, 'stay', seeded.theirStay)).rejects.toThrow(NOT_THEIRS);
		await expect(s.payments(mia, 'visit', seeded.theirVisit)).rejects.toThrow(NOT_THEIRS);
		await expect(s.payments(mia, 'bill', seeded.theirBill)).rejects.toThrow(NOT_THEIRS);
		await expect(s.payments(mia, 'stay', seeded.orderId)).rejects.toThrow(NOT_THEIRS);
		await expect(s.payments(mia, 'receipt', 'not-an-id')).rejects.toThrow(NOT_THEIRS);
		// A merged-in profile's chain doesn't reach the profile it went into.
		const alias = await s.customer('Mia old', { mergedInto: mia, mergedAt: 1, archivedAt: 1 });
		await expect(s.payments(alias, 'receipt', seeded.orderId)).rejects.toThrow(NOT_THEIRS);
	});

	it('names the receipt a refund came off under a stay or visit, as the row leaves it out of Paid', async () => {
		const s = await setup();
		const mia = await s.customer('Mia');
		const now = Date.now();
		const refund = { currency: 'THB', method: 'cash' as const, reason: 'Changed plans', effectiveAt: 9, recordedAt: 9, recordedBy: 'seed' };
		const seeded = await s.t.run(async ctx => {
			const bookingId = await s.stay(ctx, mia, resortDay(-10), { amountPaid: 400000, amountRefunded: 50000 });
			const orderId = await s.receipt(ctx, mia, now - 9 * DAY, { total: 400000, receiptNumber: 8 });
			await s.line(ctx, orderId, { kind: 'booking', name: 'Stay', unitPrice: 400000, bookingId });
			await s.tender(ctx, orderId, 400000);
			const paymentId = await s.stayPayment(ctx, bookingId, 400000, { origin: 'pos', method: 'order', orderId, refunded: 50000 });
			await ctx.db.insert('bookingRefunds', { ...refund, bookingId, paymentId, amount: 50000, context: 'credit', idempotencyKey: 'stay-refund', netBefore: 400000, netAfter: 350000 });
			const appointmentId = await s.visit(ctx, now - 2 * DAY, { reportCustomerId: mia, amountPaid: 30000, paymentStatus: 'paid' });
			await s.visitPayment(ctx, appointmentId, 30000);
			const visitReceipt = await s.receipt(ctx, mia, now - 2 * DAY, { total: 77000, receiptNumber: 9 });
			await s.line(ctx, visitReceipt, { kind: 'service', name: 'Massage', unitPrice: 107000, appointmentId, deposit: 30000 });
			await s.tender(ctx, visitReceipt, 77000);
			await ctx.db.insert('appointmentRefunds', { ...refund, appointmentId, orderId: visitReceipt, amount: 7000, idempotencyKey: 'visit-refund-bill', netBefore: 30000, netAfter: 30000 });
			await ctx.db.insert('appointmentRefunds', { ...refund, appointmentId, amount: 1000, idempotencyKey: 'visit-refund-loose', effectiveAt: 10, recordedAt: 10, netBefore: 30000, netAfter: 29000 });
			return { bookingId, orderId, appointmentId, visitReceipt };
		});
		const stay = await s.payments(mia, 'stay', seeded.bookingId);
		expect(stay.payments).toEqual([
			expect.objectContaining({ type: 'payment', amount: 400000, refunded: 50000, onBill: { orderId: seeded.orderId, title: 'Receipt R-000008' } }),
			expect.objectContaining({ type: 'refund', amount: 50000, onBill: { orderId: seeded.orderId, title: 'Receipt R-000008' } }),
		]);
		const visit = await s.payments(mia, 'visit', seeded.appointmentId);
		expect(visit.payments.map(row => [row.type, row.amount, row.onBill?.orderId ?? null, row.note])).toEqual([
			['payment', 30000, null, null],
			['refund', 7000, seeded.visitReceipt, 'Changed plans'],
			['refund', 1000, null, 'Changed plans · not taken off Paid'],
		]);
		// The receipt lists the refund taken off it.
		expect((await s.payments(mia, 'receipt', seeded.visitReceipt)).payments.map(row => [row.type, row.amount])).toEqual([['payment', 77000], ['refund', 7000]]);
		// The rows' Paid agree: the stay carries none of the receipt's money, the visit its deposit.
		const { rows } = await s.allRows(mia);
		expect(rows.find(row => row.key === seeded.bookingId)).toMatchObject({ status: 'onBill', paid: null });
		expect(rows.find(row => row.kind === 'visit')).toMatchObject({ status: 'onBill', paid: 30000 });
	});
});

/** A small deterministic generator (mulberry32), so every run builds the same 200 histories. */
function random(seed: number) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
	};
	const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
	const pick = <T>(items: readonly T[]) => items[int(0, items.length - 1)];
	/** A whole-baht amount in satang. */
	const money = (min: number, max: number) => int(min, max) * 100;
	return { next, int, pick, money, chance: (odds: number) => next() < odds };
}

describe('adds up', () => {
	it('Paid adds up to lifetime spend and open bills to Unpaid, on 200 seeded random histories', { timeout: 600_000 }, async () => {
		const s = await setup();
		const rng = random(20261220);
		const now = Date.now();
		const today = resortDay(0);
		const VISIT_STATUSES = ['booked', 'arrived', 'in_service', 'completed', 'cancelled', 'no_show'] as const;
		/** How many histories exercised each part of the rule, so the generator can't drift into testing nothing. */
		const seen = {
			spend: 0, unpaid: 0, payerless: 0, payerlessMany: 0, payerlessNoExtra: 0, split: 0, onBill: 0, merged: 0, mergedMoney: 0, refunded: 0, posRefund: 0,
			voided: 0, billVoided: 0, otherCurrency: 0, depositBill: 0,
		};
		for (let run = 0; run < 200; run++) {
			const mia = await s.customer(`Guest ${run}`);
			const other = await s.customer(`Payer ${run}`);
			const alias = rng.chance(0.3) ? await s.customer(`Guest ${run} old`, { mergedInto: mia, mergedAt: 1, archivedAt: 1 }) : null;
			/** What each open bill takes off for deposits paid on its stays. */
			const deposits = new Map<string, number>();
			const flags = new Set<keyof typeof seen>();
			await s.t.run(async ctx => {
				/**
				 * One receipt paying these stays' `shares` (each a stay payment on it, some partly refunded), plus
				 * `extra` non-room money; some receipts are voided, with or without money received.
				 */
				const onReceipt = async (payer: Id<'customers'> | undefined, stays: { bookingId: Id<'bookings'>; price: number; share: number }[], extra: number) => {
					const total = sum(stays.map(stay => stay.share)) + extra;
					const voided = rng.chance(0.15);
					if (voided) flags.add('voided');
					const orderId = await s.receipt(ctx, payer, now - rng.int(1, 300) * DAY, { total, ...(voided ? { status: 'void' as const, voidUnreceived: rng.chance(0.5) } : {}) });
					for (const stay of stays) {
						const deposit = stay.price - stay.share;
						await s.line(ctx, orderId, { kind: 'booking', name: 'Stay', unitPrice: stay.price, bookingId: stay.bookingId, ...(deposit ? { deposit } : {}) });
						const back = rng.chance(0.3) ? rng.money(0, stay.share / 200) : 0;
						if (back) flags.add('posRefund');
						await s.stayPayment(ctx, stay.bookingId, stay.share, { origin: 'pos', method: 'order', orderId, refunded: back });
					}
					if (extra) await s.line(ctx, orderId, { name: 'Dinner', unitPrice: extra });
					await s.tender(ctx, orderId, total);
					return orderId;
				};
				/** Direct payments on a stay (some cancelled, some partly refunded); returns what they took, gross and net of refunds. */
				const direct = async (bookingId: Id<'bookings'>, most: number, currency = 'THB') => {
					let paid = 0, refunded = 0, net = 0;
					for (let p = rng.int(1, 2); p > 0; p--) {
						const amount = rng.money(100, Math.max(100, most / 200));
						const back = rng.chance(0.3) ? rng.money(0, amount / 200) : 0;
						const cancelled = rng.chance(0.1);
						await s.stayPayment(ctx, bookingId, amount, { refunded: back, currency, origin: rng.pick(['online', 'manual'] as const), status: cancelled ? 'cancelled' : 'recorded' });
						paid += amount;
						refunded += back;
						if (!cancelled) net += amount - back;
					}
					return { paid, refunded, net };
				};
				// Stays: paid directly (with refunds), on Mia's bill, another payer's or one with no payer, partly
				// direct and partly on a bill, or on an open bill that takes their deposit off.
				for (let i = rng.int(0, 3); i > 0; i--) {
					const total = rng.money(1000, 9000);
					const checkIn = resortDay(rng.int(-300, 60));
					const status = rng.chance(0.15) ? 'cancelled' as const : 'confirmed' as const;
					const how = rng.pick(['direct', 'direct', 'mine', 'other', 'payerless', 'none', 'split', 'openBill'] as const);
					const bookingId = await s.stay(ctx, mia, checkIn, { total, subtotal: total, status });
					if (how === 'none') continue;
					if (how === 'direct') {
						const { paid, refunded, net } = await direct(bookingId, total);
						let older = 0;
						// An older refund of the stay itself, never more than what its payments kept.
						if (net >= 100 && rng.chance(0.2)) {
							older = rng.money(1, Math.min(50, Math.floor(net / 100)));
							await ctx.db.insert('bookingRefunds', { bookingId, amount: older, currency: 'THB', method: 'cash', reason: 'Old refund', context: 'cancellation', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', idempotencyKey: `old-${bookingId}`, netBefore: net, netAfter: net - older });
						}
						await ctx.db.patch(bookingId, { amountPaid: paid, amountRefunded: refunded + older });
						continue;
					}
					if (how === 'openBill') {
						// A deposit paid online, then the stay put on an open bill that takes it off (as attach does).
						const deposit = rng.chance(0.7) ? rng.money(100, total / 300) : 0;
						if (deposit) await s.stayPayment(ctx, bookingId, deposit);
						await ctx.db.patch(bookingId, { amountPaid: deposit });
						const extra = rng.chance(0.5) ? rng.money(50, 1000) : 0;
						const orderId = await insertFixture(ctx, 'orders', { customerId: mia, status: 'draft', hasItems: true, itemCount: extra ? 2 : 1, total: total + extra, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: now, updatedAt: now });
						await s.line(ctx, orderId, { kind: 'booking', name: 'Stay', unitPrice: total, bookingId, ...(deposit ? { deposit } : {}) });
						if (extra) await s.line(ctx, orderId, { unitPrice: extra });
						deposits.set(orderId, deposit);
						if (deposit) flags.add('depositBill');
						continue;
					}
					const payer = how === 'other' ? other : how === 'payerless' ? undefined : how === 'mine' ? mia : rng.pick([mia, other, undefined]);
					let share = total;
					if (how === 'split') {
						// A deposit paid directly, the rest on a bill that takes it off.
						share = total - rng.money(100, total / 200);
						await s.stayPayment(ctx, bookingId, total - share);
						flags.add('split');
					}
					const extra = rng.chance(0.5) ? rng.money(100, 2000) : 0;
					if (!payer && !extra) flags.add('payerlessNoExtra');
					await onReceipt(payer, [{ bookingId, price: total, share }], extra);
					await ctx.db.patch(bookingId, { amountPaid: total });
				}
				// A bill with no payer that paid several stays, some of them another guest's, with or without non-room money.
				if (rng.chance(0.3)) {
					const stays = [];
					for (let n = rng.int(2, 3); n > 0; n--) {
						const total = rng.money(1000, 5000);
						const bookingId = await s.stay(ctx, rng.chance(0.3) ? other : mia, resortDay(rng.int(-300, 60)), { total, subtotal: total, amountPaid: total, status: rng.chance(0.15) ? 'cancelled' : 'confirmed' });
						stays.push({ bookingId, price: total, share: total });
					}
					const extra = rng.chance(0.5) ? rng.money(100, 2000) : 0;
					await onReceipt(undefined, stays, extra);
					flags.add('payerlessMany');
					if (!extra) flags.add('payerlessNoExtra');
				}
				// Receipts Mia paid: some partly refunded, some voided with or without money received.
				for (let i = rng.int(0, 4); i > 0; i--) {
					const total = rng.money(100, 5000);
					const voided = rng.chance(0.15);
					const orderId = await s.receipt(ctx, mia, now - rng.int(0, 300) * DAY - rng.int(0, DAY), { total, ...(voided ? { status: 'void' as const, voidUnreceived: rng.chance(0.5) } : {}) });
					const lineId = await s.line(ctx, orderId, { unitPrice: total, kind: rng.pick(['extra', 'service'] as const) });
					const card = rng.chance(0.5) ? rng.money(0, total / 200) : 0;
					if (card) await s.tender(ctx, orderId, card, 'card');
					await s.tender(ctx, orderId, total - card);
					if (rng.chance(0.3)) {
						await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: voided ? total : rng.money(1, total / 100), currency: 'THB', reason: 'Refund', idempotencyKey: `refund:${orderId}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: today });
					}
				}
				// Visits of every status, Mia's or her merged-in profile's: some paid at the desk (partly refunded),
				// some on a bill (after a deposit or not), some on an open bill.
				for (let i = rng.int(0, 3); i > 0; i--) {
					const price = rng.money(500, 3000);
					const owner = alias && rng.chance(0.5) ? alias : mia;
					const status = rng.pick(VISIT_STATUSES);
					const end = now + rng.int(-200, 30) * DAY;
					const who = rng.chance(0.5) ? { attendeeId: owner } : { reportCustomerId: owner };
					const appointmentId = await s.visit(ctx, end, { ...who, status, price, paymentStatus: 'unpaid', amountPaid: 0 });
					const how = rng.pick(['desk', 'desk', 'receipt', 'openBill', 'none'] as const);
					const deposit = how === 'desk' || rng.chance(0.4) ? rng.money(100, price / 200) : 0;
					if (deposit) {
						const back = how === 'desk' && rng.chance(0.3) ? rng.money(0, deposit / 100) : 0;
						await s.visitPayment(ctx, appointmentId, deposit, back);
						await ctx.db.patch(appointmentId, { amountPaid: deposit, amountRefunded: back, paymentStatus: 'paid' });
					}
					if (how === 'receipt') {
						const orderId = await s.receipt(ctx, mia, end, { total: price - deposit });
						await s.line(ctx, orderId, { kind: 'service', name: 'Massage', unitPrice: price, appointmentId, ...(deposit ? { deposit } : {}) });
						await s.tender(ctx, orderId, price - deposit);
					} else if (how === 'openBill') {
						const orderId = await insertFixture(ctx, 'orders', { customerId: mia, status: 'draft', hasItems: true, itemCount: 1, total: price, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: now, updatedAt: now });
						await s.line(ctx, orderId, { kind: 'appointment', name: 'Massage', unitPrice: price, appointmentId });
						deposits.set(orderId, 0);
					}
				}
				// The merged-in profile's own receipts and stays: listed, never counted (spend reads the kept profile's).
				if (alias && rng.chance(0.6)) {
					const orderId = await s.receipt(ctx, alias, now - rng.int(1, 300) * DAY, { total: rng.money(100, 2000) });
					await s.tender(ctx, orderId, (await ctx.db.get(orderId))!.total);
					const total = rng.money(1000, 5000);
					const bookingId = await s.stay(ctx, alias, resortDay(rng.int(-300, 60)), { total, subtotal: total });
					const { paid, refunded } = await direct(bookingId, total);
					await ctx.db.patch(bookingId, { amountPaid: paid, amountRefunded: refunded });
					flags.add('mergedMoney');
				}
				// Money in another currency: shown, never counted.
				if (rng.chance(0.2)) {
					const usd = await s.receipt(ctx, mia, now - rng.int(1, 300) * DAY, { currency: 'USD', total: rng.money(10, 500) });
					await s.tender(ctx, usd, (await ctx.db.get(usd))!.total);
					const total = rng.money(100, 900);
					const bookingId = await s.stay(ctx, mia, resortDay(rng.int(-300, 60)), { total, subtotal: total, currency: 'USD' });
					const { paid, refunded } = await direct(bookingId, total, 'USD');
					await ctx.db.patch(bookingId, { amountPaid: paid, amountRefunded: refunded });
					const appointmentId = await s.visit(ctx, now - rng.int(1, 200) * DAY, { reportCustomerId: mia, currency: 'USD', price: 3000, amountPaid: 3000, paymentStatus: 'paid' });
					await ctx.db.insert('appointmentPayments', { appointmentId, amount: 3000, currency: 'USD', method: 'cash', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', idempotencyKey: `usd-${appointmentId}`, status: 'recorded', refunded: 0 });
					const bill = await insertFixture(ctx, 'orders', { customerId: mia, status: 'draft', hasItems: true, itemCount: 1, total: 2000, currency: 'USD', revision: 1, createdBy: 'owner@example.com', createdAt: now, updatedAt: now });
					await s.line(ctx, bill, { unitPrice: 2000, currency: 'USD' });
					deposits.set(bill, 0);
					flags.add('otherCurrency');
				}
				// Open bills of extras.
				for (let i = rng.int(0, 2); i > 0; i--) deposits.set(await s.bill(ctx, mia, rng.money(50, 3000), rng.int(1, 3)), 0);
				// Package and voucher changes carry no money of their own.
				if (rng.chance(0.2)) await s.voucher(ctx, mia, now - rng.int(1, 100) * DAY, [now - rng.int(1, 100) * DAY]);
			});
			await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: mia });
			const metrics = (await s.t.run(ctx => ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', mia)).unique()))!;
			const { rows, partial } = await s.allRows(mia, null, today);
			const unpaid = await s.unpaidOf(mia, today);
			const context = `history ${run}`;
			expect(partial, context).toBe(false);
			expect(metrics.partial, context).toBe(false);
			// Every row's Paid that counts, bills included, adds up to lifetime spend exactly: nothing clamped.
			const paid = roundMoney(rows.reduce((total, row) => total + (moneyOf(row)?.inSpend ? moneyOf(row)?.paid ?? 0 : 0), 0));
			expect(paid, context).toBe(metrics.spend);
			// No baht is Paid on two rows: with no payment in progress an open bill has none paid on it, and
			// shows what is left after the deposits its stays carry.
			const bills = rows.filter(row => row.kind === 'bill');
			expect(new Map(bills.map(row => [row.key, row.deposits])), context).toEqual(deposits);
			for (const row of bills) expect(row.paid, `${context} ${row.key}`).toBe(0);
			const owed = roundMoney(bills.reduce((total, row) => total + (row.inUnpaid ? (row.amount ?? 0) - (row.paid ?? 0) : 0), 0));
			expect(owed, context).toBe(unpaid.total);
			expect(bills.length, context).toBe(unpaid.bills.length);
			const statuses = new Set(rows.map(row => 'status' in row ? row.status : null));
			for (const flag of flags) seen[flag]++;
			if (metrics.spend > 0) seen.spend++;
			if (unpaid.total > 0) seen.unpaid++;
			if (rows.some(row => row.kind === 'stay' && row.onBill && row.paid)) seen.payerless++;
			if (statuses.has('onBill')) seen.onBill++;
			if (statuses.has('billVoided')) seen.billVoided++;
			if (rows.some(row => row.from !== null)) seen.merged++;
			if (statuses.has('partRefunded') || statuses.has('refunded')) seen.refunded++;
		}
		for (const [part, count] of Object.entries(seen)) expect(count, part).toBeGreaterThanOrEqual(10);
	});
});
