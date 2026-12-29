// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const page = (numItems = 20, cursor: string | null = null) => ({ numItems, cursor });
const terms: NonNullable<Doc<'orderLines'>['saleSnapshot']>['terms'] = {
	preserveExpiredPackageValue: true, unusedFullRefundDays: 7, refundDueDays: { cashOrTransfer: 15, card: 45 },
	packageValidityDays: 180, voucherValidityDays: 365, allowSessionTransfer: true,
	packageSplit: 'voucherFaceValue', packageVatTiming: 'atSale', pointsVatTreatment: 'discount', pointsExpiryMonths: 12,
};

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	const create = (name: string, contact: { phone?: string; email?: string } = {}) => owner.mutation(api.pos.customers.createCustomer, { name, ...contact });
	const archive = (customerId: Id<'customers'>) => owner.mutation(api.pos.customers.setCustomerArchived, { customerId, archived: true, expectedRevision: 0 });
	const list = (query: string, archived = false, opts = page()) => owner.query(api.pos.customers.listCustomers, { query, archived, paginationOpts: opts });
	const money = (customerId: Id<'customers'>) => owner.query(api.pos.customers.customerMoney, { customerId });
	return { t, owner, manager, cashier, create, archive, list, money };
}

async function allPages(fetch: (cursor: string | null) => Promise<{ page: { _id: Id<'customers'> }[]; isDone: boolean; continueCursor: string }>) {
	const ids: Id<'customers'>[] = [];
	let cursor: string | null = null;
	for (let i = 0; i < 20; i++) {
		const result = await fetch(cursor);
		ids.push(...result.page.map(row => row._id));
		if (result.isDone) return ids;
		cursor = result.continueCursor;
	}
	throw new Error('Too many pages');
}

const paidOrder = (ctx: MutationCtx, customerId: Id<'customers'>, fields: Partial<Doc<'orders'>> = {}) =>
	insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1, ...fields });
const payment = (ctx: MutationCtx, orderId: Id<'orders'>, method: 'cash' | 'card', amount: number) =>
	ctx.db.insert('orderPayments', { orderId, method, amount, idempotencyKey: `${orderId}:${method}`, createdBy: 'owner@example.com', createdAt: 1 });

describe('Customers directory access', () => {
	it('is for company-wide staff only; branch managers, cashiers and signed-out callers are refused', async () => {
		const { t, manager, cashier, create, list, money } = await setup();
		const customerId = await create('Nicha Sutham', { phone: '081 234 4821', email: 'nicha@example.com' });
		const { page: rows } = await list('');
		expect(rows).toEqual([expect.objectContaining({ name: 'Nicha Sutham', contact: { kind: 'phone', last4: '4821' }, archived: false, mergedInto: null, value: expect.objectContaining({ tier: 'none', updating: true, vip: null }) })]);
		expect(JSON.stringify(rows)).not.toContain('nicha@example.com');
		expect(JSON.stringify(rows)).not.toContain('081');
		expect(await money(customerId)).toMatchObject({ posSpend: 0 });
		const args = { query: '', archived: false, paginationOpts: page() };
		await expect(manager.query(api.pos.customers.listCustomers, args)).rejects.toThrow('company-wide');
		await expect(manager.query(api.pos.customers.customerMoney, { customerId })).rejects.toThrow('company-wide');
		await expect(cashier.query(api.pos.customers.listCustomers, args)).rejects.toThrow('Not authorized');
		await expect(cashier.query(api.pos.customers.customerMoney, { customerId })).rejects.toThrow('Not authorized');
		await expect(t.query(api.pos.customers.listCustomers, args)).rejects.toThrow('Not authenticated');
	});

	it('checks page size and search length, and treats a one-letter search as no search', async () => {
		const { create, list } = await setup();
		await create('Ann');
		await expect(list('', false, page(51))).rejects.toThrow('Page size');
		await expect(list('a'.repeat(201))).rejects.toThrow('at most 200');
		expect((await list('z')).page.map(row => row.name)).toEqual(['Ann']);
	});
});

describe('Customers directory search', () => {
	it('pages active and archived customers separately, newest first, with working cursors', async () => {
		const { create, archive, list } = await setup();
		const ids: Id<'customers'>[] = [];
		for (let i = 0; i < 5; i++) ids.push(await create(`Guest ${i}`));
		for (const customerId of ids.slice(0, 2)) await archive(customerId);
		const first = await list('', false, page(2));
		expect(first.page.map(row => row._id)).toEqual([ids[4], ids[3]]);
		expect(first.isDone).toBe(false);
		expect((await list('', false, page(2, first.continueCursor))).page.map(row => row._id)).toEqual([ids[2]]);
		expect((await list('', true)).page.map(row => row._id).sort()).toEqual(ids.slice(0, 2).sort());
	});

	it('finds an archived match behind more than 50 active matches, for phone, email and name', async () => {
		const { owner, create, archive, list } = await setup();
		const archived = await create('Ann Lee', { phone: '0812345678', email: 'ann@example.com' });
		await archive(archived);
		for (let i = 0; i < 51; i++) await create('Ann Lee', { phone: '0812345678', email: 'ann@example.com' });
		for (const query of ['0812345678', 'ANN@example.com']) {
			expect((await list(query, true, page(5))).page.map(row => row._id), query).toEqual([archived]);
			const active = await list(query, false, page(50));
			expect(active.page.length === 50 && active.page.every(row => !row.archived), query).toBe(true);
		}
		// Email pages its index; a phone can be stored in two digit forms, so it is one bounded page of exact matches.
		expect((await list('ANN@example.com', false, page(50))).isDone).toBe(false);
		expect((await list('0812345678', false, page(50))).isDone).toBe(true);
		expect(await allPages(cursor => list('Ann', true, page(20, cursor)))).toEqual([archived]);
		// Checkout's browse shares the search.
		const browse = await owner.query(api.pos.customers.browseCustomers, { query: '0812345678', archived: true, paginationOpts: page(5) });
		expect(browse.page.map(row => row._id)).toEqual([archived]);
	});

	it('marks merged profiles, which have no value row; the kept customer keeps one', async () => {
		const { t, owner, create, list } = await setup();
		const source = await create('Dup');
		const kept = await create('Kept');
		await t.run(async ctx => {
			await paidOrder(ctx, kept, { createdAt: 1234, updatedAt: 9999 });
			// Empty, void and discarded orders don't count as the last order.
			await paidOrder(ctx, kept, { status: 'draft', hasItems: false, itemCount: 0, total: 0, createdAt: 5000 });
			await paidOrder(ctx, kept, { status: 'void', createdAt: 6000 });
			await paidOrder(ctx, kept, { status: 'discarded', createdAt: 7000 });
		});
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-01' });
		expect((await list('', true)).page).toEqual([expect.objectContaining({ _id: source, archived: true, mergedInto: kept, value: null })]);
		expect((await list('', false)).page).toEqual([expect.objectContaining({ _id: kept, value: expect.objectContaining({ tier: 'none' }) })]);
	});
});

describe('customer money', () => {
	it('counts money paid net of every refund record once, without voucher tenders or the stay share', async () => {
		const { t, create, money } = await setup();
		const customerId = await create('Spender');
		const other = await create('Someone else');
		await t.run(async ctx => {
			// Cash 1,000 with a 250 POS refund.
			const a = await paidOrder(ctx, customerId, { paidAt: Date.UTC(2026, 9, 1) });
			await payment(ctx, a, 'cash', 100000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId: a, kind: 'service', name: 'Massage', unitPrice: 100000, currency: 'THB', qty: 1, createdAt: 1 });
			await ctx.db.insert('orderRefunds', { orderId: a, lineId, method: 'cash', amount: 25000, currency: 'THB', reason: 'Late start', idempotencyKey: 'refund-1', createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: '2026-10-01' });
			// Card 500 plus a 200 voucher tender, with 100 paid out by a completed return.
			const b = await paidOrder(ctx, customerId, { paidAt: Date.UTC(2026, 10, 2), returnedTotal: 10000 });
			await payment(ctx, b, 'card', 50000);
			await ctx.db.insert('orderPayments', { orderId: b, method: 'voucher', amount: 20000, voucherId: await voucher(ctx, other, {}), idempotencyKey: `${b}:voucher`, createdBy: 'owner@example.com', createdAt: 1 });
			// Cash 300 from before stay payments were itemised, with a 30 refund recorded on the stay.
			const propertyId = await ctx.db.insert('properties', {
				slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 4,
				bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
			});
			const bookingId = await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '123', checkIn: '2026-10-01', checkOut: '2026-10-03', guests: 1, nights: 2, subtotal: 30000, discountAmount: 0, total: 30000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0 });
			const c = await paidOrder(ctx, customerId, { paidAt: 5, bookingId });
			await payment(ctx, c, 'cash', 30000);
			await ctx.db.insert('bookingRefunds', { bookingId, orderId: c, amount: 3000, currency: 'THB', method: 'cash', reason: 'Late check-in', context: 'credit', effectiveAt: 6, recordedAt: 6, recordedBy: 'owner@example.com', idempotencyKey: 'stay-refund', netBefore: 30000, netAfter: 27000 });
			// A voided receipt that kept its money still counts; one voided as never received doesn't.
			await payment(ctx, await paidOrder(ctx, customerId, { status: 'void', paidAt: 3 }), 'cash', 7000);
			await payment(ctx, await paidOrder(ctx, customerId, { status: 'void', paidAt: 4, voidUnreceived: true }), 'cash', 99900);
			// Not spend: an unpaid bill and someone else's order.
			await paidOrder(ctx, customerId, { status: 'draft', total: 30000, due: 20000 });
			await paidOrder(ctx, customerId, { status: 'draft', hasItems: false, itemCount: 0, total: 0, due: 0 });
			await payment(ctx, await paidOrder(ctx, other), 'cash', 500000);
		});
		const result = await money(customerId);
		// (1,000 − 250) + (500 − 100) + (300 − 30) + 70 from the voided receipt
		expect(result).toEqual({ posSpend: 149000, paidOrders: 3, lastPaidAt: Date.UTC(2026, 10, 2), receiptsCounted: 4, openBills: 1, moreOpenBills: false,
			partial: { olderOrders: false, refundRecords: false, otherCurrency: false, merging: false } });
	});

	it('says why a total is partial: older orders, capped refunds, other currencies and a running merge', async () => {
		const { t, owner, create, money } = await setup();
		const regular = await create('Regular');
		await t.run(async ctx => { for (let i = 0; i < 101; i++) await paidOrder(ctx, regular, { paidAt: i }); });
		expect(await money(regular)).toMatchObject({ paidOrders: 100, partial: { olderOrders: true, refundRecords: false } });

		// 101 newer voids where no money came in hide an older void that kept its payment.
		const voided = await create('Voided');
		await t.run(async ctx => {
			await payment(ctx, await paidOrder(ctx, voided, { status: 'void' }), 'cash', 5000);
			for (let i = 0; i < 101; i++) await paidOrder(ctx, voided, { status: 'void', voidUnreceived: true });
		});
		expect(await money(voided)).toMatchObject({ posSpend: 0, partial: { olderOrders: true } });

		const refunded = await create('Refunded');
		const traveller = await create('Traveller');
		await t.run(async ctx => {
			const orderId = await paidOrder(ctx, refunded);
			await payment(ctx, orderId, 'cash', 100000);
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Massage', unitPrice: 100000, currency: 'THB', qty: 1, createdAt: 1 });
			for (let i = 0; i < 21; i++) await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: 100, currency: 'THB', reason: 'Split', idempotencyKey: `refund-${i}`, createdBy: 'owner@example.com', createdByEmail: 'owner@example.com', createdAt: 2, businessDate: '2026-10-01' });
			await paidOrder(ctx, traveller, { currency: 'SGD' });
		});
		// The 21st refund row isn't read, so the total is marked partial rather than throwing.
		expect(await money(refunded)).toMatchObject({ posSpend: 98000, partial: { refundRecords: true } });
		expect(await money(traveller)).toMatchObject({ posSpend: 0, paidOrders: 1, partial: { otherCurrency: true } });

		const kept = await create('Kept');
		const source = await create('Source');
		await t.run(async ctx => { for (let i = 0; i < 101; i++) await paidOrder(ctx, source, { status: 'void' }); });
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-03' });
		expect(await money(kept)).toMatchObject({ partial: { merging: true } });
	});
});

describe('profile reads', () => {
	it("dates the last payment from paid orders only, and treats another table's id as not found", async () => {
		const { t, owner, create, money } = await setup();
		const customerId = await create('Guest');
		const orderId = await t.run(async ctx => {
			await payment(ctx, await paidOrder(ctx, customerId, { paidAt: 100 }), 'cash', 1000);
			// A later void that kept its money counts in spend, but isn't one of the "paid orders".
			await payment(ctx, await paidOrder(ctx, customerId, { status: 'void', paidAt: 200 }), 'cash', 500);
			return await paidOrder(ctx, customerId, { status: 'draft' });
		});
		expect(await money(customerId)).toMatchObject({ posSpend: 1500, paidOrders: 1, lastPaidAt: 100 });
		expect(await owner.query(api.pos.customers.getCustomer, { customerId: orderId })).toBeNull();
		expect(await owner.query(api.pos.customers.getCustomer, { customerId: 'not-an-id' })).toBeNull();
	});
});

describe('open bills', () => {
	it("lists open bills with Checkout's bill total, finds one behind more than 50 empty orders, and counts 20+", async () => {
		const { t, owner, create } = await setup();
		const customerId = await create('Guest');
		const first = await t.run(async ctx => {
			const id = await paidOrder(ctx, customerId, { status: 'draft', total: 4500, due: 1000 });
			for (let i = 0; i < 51; i++) await paidOrder(ctx, customerId, { status: 'draft', hasItems: false, itemCount: 0, total: 0 });
			return id;
		});
		const bills = await owner.query(api.pos.customers.customerOpenBills, { customerId, paginationOpts: page(2) });
		expect(bills).toMatchObject({ isDone: true, page: [{ _id: first, total: 4500, currency: 'THB' }] });
		expect(bills.page[0]).not.toHaveProperty('due');
		expect(await owner.query(api.pos.customers.customerMoney, { customerId })).toMatchObject({ openBills: 1, moreOpenBills: false });
		await t.run(async ctx => { for (let i = 0; i < 20; i++) await paidOrder(ctx, customerId, { status: 'draft' }); });
		expect(await owner.query(api.pos.customers.customerMoney, { customerId })).toMatchObject({ openBills: 20, moreOpenBills: true });
	});

	it('keeps reactive end cursors but caps rows read, splitting a page that spans more than the cap', async () => {
		const { t, owner, create } = await setup();
		const customerId = await create('Guest');
		await t.run(async ctx => { for (let i = 0; i < 25; i++) await paidOrder(ctx, customerId, { status: 'draft', createdAt: i, updatedAt: i }); });
		const bills = (opts: { numItems: number; cursor: string | null; endCursor?: string; maximumRowsRead?: number }) =>
			owner.query(api.pos.customers.customerOpenBills, { customerId, paginationOpts: opts });
		const orders = (opts: { numItems: number; cursor: string | null; endCursor?: string; maximumRowsRead?: number }) =>
			owner.query(api.pos.customers.listCustomerOrders, { customerId, paginationOpts: opts });
		// A normal page works as before.
		const first = await bills(page(10));
		expect(first.page).toHaveLength(10);
		expect(first.pageStatus ?? null).toBeNull();
		// An end cursor within the cap returns exactly that range, so reactive pages stay contiguous.
		expect((await bills({ numItems: 1, cursor: null, endCursor: first.continueCursor })).page).toHaveLength(10);
		// An end cursor spanning 24 bills reads at most 20, even when the client asks for more, and asks for a split.
		const second = await bills({ numItems: 10, cursor: first.continueCursor });
		const near = await bills({ numItems: 4, cursor: second.continueCursor });
		const wide = await bills({ numItems: 1, cursor: null, endCursor: near.continueCursor, maximumRowsRead: 1000 });
		expect(wide.page).toHaveLength(20);
		expect(wide.pageStatus).toBe('SplitRequired');
		expect(wide.splitCursor).toBeTruthy();

		// Orders: the same, with its 50-row cap.
		await t.run(async ctx => { for (let i = 25; i < 55; i++) await paidOrder(ctx, customerId, { status: 'paid', createdAt: i, updatedAt: i }); });
		const o1 = await orders(page(20));
		const o2 = await orders({ numItems: 20, cursor: o1.continueCursor });
		const o3 = await orders({ numItems: 14, cursor: o2.continueCursor });
		expect(o1.pageStatus ?? null).toBeNull();
		const spanning = await orders({ numItems: 1, cursor: null, endCursor: o3.continueCursor, maximumRowsRead: 1000 });
		expect(spanning.page).toHaveLength(50);
		expect(spanning.pageStatus).toBe('SplitRequired');
		expect(spanning.splitCursor).toBeTruthy();
	});

	it("keeps Checkout's orders-list amounts and marks empty orders", async () => {
		const { t, owner, manager, create } = await setup();
		const customerId = await create('Guest');
		await t.run(async ctx => {
			const elsewhere = await seedTestBranch(ctx, 'other-branch');
			await paidOrder(ctx, customerId, { status: 'draft', total: 7000, due: 5000, stockBranchId: elsewhere });
			await paidOrder(ctx, customerId, { status: 'draft', hasItems: false, itemCount: 0, total: 0 });
		});
		const orders = async (as: typeof owner) => (await as.query(api.pos.customers.listCustomerOrders, { customerId, paginationOpts: page() })).page;
		expect((await orders(owner)).map(row => [row.total, row.empty])).toEqual([[0, true], [7000, false]]);
		expect((await orders(manager)).map(row => [row.empty, row.canOpen])).toEqual([[true, true], [false, false]]);
		expect((await orders(owner))[0]).not.toHaveProperty('due');
	});
});

describe('customer money within transaction limits (heavy receipts)', { timeout: 120_000 }, () => {
	it('stays under Convex limits with heavy receipts (three record types at their caps) and marks them partial', async () => {
		// Default Convex per-transaction limits enforced.
		const t = convexTest({ schema, modules, transactionLimits: true });
		const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
		const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: 'Heavy' });
		const bookingId = await t.run(async ctx => {
			const propertyId = await ctx.db.insert('properties', {
				slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 4,
				bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
			});
			return await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '123', checkIn: '2026-10-01', checkOut: '2026-10-03', guests: 1, nights: 2, subtotal: 30000, discountAmount: 0, total: 30000, currency: 'THB', paymentStatus: 'pending', status: 'confirmed', createdAt: 0 });
		});
		// 101 receipts, each one past the cap in payments, stay payment records and POS refunds, with
		// record text near its real maximum, so bytes read are realistic too (16 MiB limit).
		const long = (label: string, size: number) => `${label} `.padEnd(size, 'x');
		for (let batch = 0; batch < 101; batch += 10) {
			await t.run(async ctx => {
				for (let i = batch; i < Math.min(batch + 10, 101); i++) {
					const orderId = await paidOrder(ctx, customerId, { paidAt: i, customerSnapshot: { name: long('Customer', 120), phone: '+66 81 234 5678', email: `${long('guest', 180)}@example.com` } });
					const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Massage', unitPrice: 100000, currency: 'THB', qty: 1, createdAt: 1 });
					for (let row = 0; row < 21; row++) {
						await ctx.db.insert('orderPayments', { orderId, method: 'cash', amount: 100, idempotencyKey: `${orderId}:${row}`, createdBy: 'seed', createdAt: 1 });
						await ctx.db.insert('orderRefunds', { orderId, lineId, method: 'cash', amount: 1, currency: 'THB', reason: long('Split refund', 1000), idempotencyKey: `${orderId}:refund:${row}`, createdBy: 'seed', createdByEmail: 'seed', createdAt: 2, businessDate: '2026-10-01' });
						await ctx.db.insert('bookingPayments', { bookingId, orderId, origin: 'pos', method: 'order', amount: 10, currency: 'THB', effectiveAt: 1, recordedAt: 1, recordedBy: 'seed', refunded: 0, status: 'recorded', note: long('Stay payment', 1000) });
					}
				}
			});
		}
		const result = await owner.query(api.pos.customers.customerMoney, { customerId });
		expect(result).toMatchObject({ receiptsCounted: 100, partial: { olderOrders: true, refundRecords: true } });
	});
});

// addItem loads most of Checkout, which is slow on a busy machine.
describe("Checkout's ?customer= payer", { timeout: 30_000 }, () => {
	const extra = { kind: 'extra' as const, name: 'Water', price: 5000 };
	const ordersOf = (t: Awaited<ReturnType<typeof setup>>['t']) => t.run(ctx => ctx.db.query('orders').collect());

	it('links the payer in the same write that starts the order, and ignores it for an existing order', async () => {
		const { t, owner, create } = await setup();
		const customerId = await create('Payer');
		const other = await create('Other');
		const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: extra, customerId });
		expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ customerId, hasItems: true });
		const audit = await t.run(ctx => ctx.db.query('orderAudit').withIndex('by_orderId_and_at', q => q.eq('orderId', orderId)).collect());
		expect(audit).toEqual([expect.objectContaining({ kind: 'customer_linked', customerId, note: 'Payer' })]);
		// A second tap joins the order it started; a payer given with an existing order changes nothing.
		await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: extra, customerId: other });
		expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ customerId, itemCount: 2 });
		expect(await ordersOf(t)).toHaveLength(1);
	});

	it('refuses archived and merged payers without creating an order', async () => {
		const { t, owner, create, archive } = await setup();
		const archived = await create('Gone');
		await archive(archived);
		const source = await create('Dup');
		const kept = await create('Kept');
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-05' });
		await expect(owner.mutation(api.pos.commands.addItem.addItem, { item: extra, customerId: archived })).rejects.toThrow('Restore this customer');
		await expect(owner.mutation(api.pos.commands.createOrder.createOrder, { customerId: source })).rejects.toThrow('merged');
		expect(await ordersOf(t)).toEqual([]);
	});

	it("previews the payer's name, or why they can't be linked", async () => {
		const { owner, cashier, create, archive } = await setup();
		const customerId = await create('Payer');
		const archived = await create('Gone');
		await archive(archived);
		expect(await cashier.query(api.pos.customers.payerPreview, { customerId })).toEqual({ customerId, name: 'Payer', problem: null });
		expect(await owner.query(api.pos.customers.payerPreview, { customerId: archived })).toMatchObject({ name: null, problem: expect.stringContaining('Restore this customer') });
		expect(await owner.query(api.pos.customers.payerPreview, { customerId: 'k17notacustomer1' })).toMatchObject({ problem: 'Customer not found' });
	});
});

describe('phone lookups', () => {
	it('find a Thai number stored in any common shape from any other shape', async () => {
		const { owner, list } = await setup();
		// The same number five ways: local, international, 00 prefix, and with the "(0)" kept.
		const stored = ['0812345678', '+66 81 234 5678', '0066812345678', '+66 (0)81 234 5678', '00660812345678'];
		const ids: Id<'customers'>[] = [];
		for (const [index, phone] of stored.entries()) ids.push(await owner.run(ctx => ctx.db.insert('customers', { name: `Guest ${index}`, phone, phoneDigits: phone.replace(/\D/g, ''), createdBy: 'seed', createdAt: index, updatedAt: index })));
		for (const typed of [...stored, '081.234.5678']) {
			expect((await list(typed)).page.map(row => row._id).sort(), typed).toEqual([...ids].sort());
			expect((await owner.query(api.pos.customers.contactMatches, { phone: typed, email: '' })).map(row => row._id).sort(), typed).toEqual([...ids].sort());
		}
	});

	it('match a stored phone however it was typed, in the directory, Checkout and the duplicate check', async () => {
		const { owner, create, list } = await setup();
		const local = await create('Local', { phone: '0812345678' });
		const international = await create('International', { phone: '+66 81 234 5679' });
		for (const typed of ['081.234.5678', '081 234 5678', '+66 81 234 5678']) {
			expect((await list(typed)).page.map(row => row._id), typed).toEqual([local]);
			expect((await owner.query(api.pos.customers.searchCustomers, { query: typed })).map(row => row._id), typed).toEqual([local]);
			expect((await owner.query(api.pos.customers.contactMatches, { phone: typed, email: '' })).map(row => row._id), typed).toEqual([local]);
		}
		expect((await list('0812345679')).page.map(row => row._id)).toEqual([international]);
		// Text that isn't a phone (an email or name with digits in it) doesn't pull in phone matches.
		expect(await owner.query(api.pos.customers.searchCustomers, { query: 'guest0812345678@mail.com' })).toEqual([]);
		const matches = await owner.query(api.pos.customers.contactMatches, { phone: '', email: 'nobody' });
		expect(matches).toEqual([]);
	});

	it("find a guest by the last digits in Checkout's and the attendee search, and say when there are more", async () => {
		const { owner, cashier, create } = await setup();
		const id = await create('Ending Guest', { phone: '+66 81 234 4821' });
		for (const typed of ['4821', '44821', '34 4821']) {
			expect((await owner.query(api.pos.customers.searchCustomers, { query: typed })).map(row => row._id), typed).toEqual([id]);
		}
		// As in the customer list, a cashier who types only digits sees no contact.
		const [masked] = await cashier.query(api.pos.customers.searchCustomers, { query: '4821' });
		expect(masked).toMatchObject({ _id: id, contact: { kind: 'phone', last4: '4821' } });
		expect(JSON.stringify(masked)).not.toContain('812344821');
		for (let index = 0; index < 25; index++) await create(`Common Name ${index}`);
		// One past the 20 a picker shows: there are more.
		expect(await owner.query(api.pos.customers.searchCustomers, { query: 'Common' })).toHaveLength(21);
	});
});

async function voucher(ctx: MutationCtx, customerId: Id<'customers'>, fields: Partial<Doc<'vouchers'>>) {
	const branchId = await seedTestBranch(ctx);
	const orderId = await paidOrder(ctx, customerId, { status: 'void' });
	const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'service', name: 'Voucher', unitPrice: 5000, currency: 'THB', qty: 1, createdAt: 1 });
	return await ctx.db.insert('vouchers', {
		source: { kind: 'sale', lineId, orderId }, faceValue: 5000, paidBalance: 4000, goodwillBalance: 1000, issuedExpiresAt: null, effectiveExpiresAt: null,
		status: 'active', branchId, revision: 1, settingsRevision: 1, terms, customerId, ...fields,
	});
}
