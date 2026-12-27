// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';
import { UNPAID_START } from './pos/private/customerDirectory';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { takePayment } from './testing/takePayment.test-support';

const TODAY = resortTodayIso();
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

const views = ['inHouse', 'arriving', 'lapsed', 'vip', 'byLastStay', 'bySpend'] as const;

async function setup() {
	const t = convexTest(schema, import.meta.glob('./**/*.ts'));
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	await t.run(ctx => seedTestBranch(ctx));
	const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
	type Result = { page: { _id: Id<'customers'> }[]; isDone: boolean; continueCursor: string };
	const all = async (read: (cursor: string | null) => Promise<Result>) => {
		const ids: Id<'customers'>[] = [];
		let cursor: string | null = null;
		for (;;) {
			const result = await read(cursor);
			ids.push(...result.page.map(row => row._id));
			if (result.isDone) break;
			cursor = result.continueCursor;
		}
		expect(new Set(ids).size).toBe(ids.length);
		return ids;
	};
	const list = (archived: boolean, unpaid: boolean) => all(cursor => owner.query(api.pos.customers.listCustomers, {
		query: '', archived, today: TODAY, paginationOpts: { numItems: 3, cursor }, ...(unpaid ? { filters: { unpaid } } : {}),
	}));
	const view = (name: (typeof views)[number], unpaid: boolean) => all(cursor => owner.query(api.pos.customerValue.listCustomerValues, {
		view: name, today: TODAY, paginationOpts: { numItems: 3, cursor }, ...(unpaid ? { filters: { unpaid } } : {}),
	}));
	return { t, owner, drain, list, view };
}

/** Real bills, payments, clears and archiving; each view with Has unpaid must be the unfiltered view narrowed to who owes. */
it('lists exactly who owes, in each view’s own order, and no one once they have paid', { timeout: 120_000 }, async () => {
	const s = await setup();
	let seed = 9;
	const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
	const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
	const customers: Id<'customers'>[] = [];
	for (let i = 0; i < 24; i++) customers.push(await s.owner.mutation(api.pos.customers.createCustomer, { name: `Guest ${i}` }));
	const bills = new Map<Id<'orders'>, Id<'customers'>>();
	for (let i = 0; i < 30; i++) {
		const customerId = pick(customers);
		const { orderId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 100 * (i + 1) } });
		await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		bills.set(orderId, customerId);
	}
	await s.drain();
	for (const orderId of bills.keys()) {
		if (random() >= 0.35) continue;
		const { order, totals } = (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
		await takePayment(s.owner, { orderId, idempotencyKey: `pay-${orderId}`, expectedDue: totals.due, expectedRevision: order.revision, expectedCustomerRevision: (await s.t.run(ctx => ctx.db.get(bills.get(orderId)!)))!.revision ?? 0, tenders: [{ method: 'cash', amount: totals.due }], effectiveAt: Date.now() });
	}
	await s.drain();
	// Archiving leaves the to-chase row's `active` behind until its recompute: left undrained for some of them.
	for (const customerId of customers.filter(() => random() < 0.25)) {
		const revision = (await s.t.run(ctx => ctx.db.get(customerId)))!.revision ?? 0;
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId, archived: true, expectedRevision: revision });
	}
	// Where each value view puts them.
	await s.t.run(async ctx => {
		for (const row of await ctx.db.query('customerMetrics').collect()) await ctx.db.patch(row._id, {
			vip: random() < 0.6, spend: pick([1, 2, 3]) * 1000, lastStay: pick([addDays(TODAY, -3), addDays(TODAY, -9), undefined]),
			quietFrom: pick([addDays(TODAY, -400), addDays(TODAY, -500), addDays(TODAY, -20)]), nextIn: pick([TODAY, undefined]),
			houseUntil: pick([TODAY, addDays(TODAY, 2), undefined]), checkedIn: true,
		});
	});

	const owing = async () => {
		const drafts = await s.t.run(ctx => ctx.db.query('orders').collect());
		return new Set(drafts.filter(order => order.status === 'draft' && order.due > 0).map(order => order.customerId!));
	};
	const check = async (label: string) => {
		const expected = await owing();
		for (const archived of [false, true]) {
			expect(await s.list(archived, true), `${label} all ${archived}`).toEqual((await s.list(archived, false)).filter(id => expected.has(id)));
		}
		for (const name of views) expect(await s.view(name, true), `${label} ${name}`).toEqual((await s.view(name, false)).filter(id => expected.has(id)));
	};
	// The fixture must mean something: several views hold several who owe, over more than one page.
	const expected = await owing();
	expect((await s.list(false, true)).length).toBeGreaterThan(5);
	expect((await s.view('bySpend', true)).length).toBeGreaterThan(5);
	expect(expected.size).toBeLessThan(customers.length);
	await check('billed');
	await s.drain();
	await check('recomputed');
});

it('scans the view after all when very many owe, and still lists each once', { timeout: 60_000 }, async () => {
	const s = await setup();
	await s.t.run(async ctx => {
		for (let i = 0; i < UNPAID_START + 5; i++) {
			const customerId = await ctx.db.insert('customers', { name: `Guest ${i}`, revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i });
			await ctx.db.insert('customerChase', { customerId, active: true, stale: false, computedAt: 1, partial: false, balance: 100, bills: 1, balanceFrom: TODAY, balanceDue: TODAY, expiring: 0, followUps: 0 });
		}
	});
	const page = await s.owner.query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, filters: { unpaid: true }, paginationOpts: { numItems: 20, cursor: null } });
	expect(page.page).toHaveLength(20);
	expect(page.continueCursor.startsWith('unpaid:')).toBe(false);
});
