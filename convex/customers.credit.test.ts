// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { checkFundingVouchers } from './pos/private/paymentAttempt';
import { availableRecoveryVouchers } from './pos/private/paymentRecovery';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resortTodayIso } from './shared/time';

const modules = import.meta.glob('./**/*.ts');
const { saleSwitches, paymentsMode, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void paymentsMode;

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [branchId] });
	await cashier.mutation(api.auth.staffAccess.claimInvite, {});
	const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
	let keys = 0;
	const adjust = (customerId: Id<'customers'>, change: 'add' | 'remove', amount: number, extra: { clientKey?: string; reasonText?: string; who?: typeof owner } = {}) =>
		(extra.who ?? owner).mutation(api.pos.customerCredit.adjustCredit, {
			customerId, branchId, change, amount, reasonCode: 'serviceRecovery', reasonText: extra.reasonText ?? 'Spa was late', clientKey: extra.clientKey ?? `key-${++keys}`,
		});
	const balances = (customerId: Id<'customers'>) => owner.query(api.pos.customerHistory.customerBalances, { customerId, today: resortTodayIso(Date.now()) });
	const accounts = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('vouchers')
		.withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customerId).eq('source.kind', 'credit')).collect());
	const merge = (sourceId: Id<'customers'>, destinationId: Id<'customers'>, sourceRevision = 0, destinationRevision = 0) =>
		owner.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision, destinationRevision, reason: 'Same guest', idempotencyKey: `merge-${sourceId}-${destinationId}` });
	return { t, owner, manager, cashier, branchId, create, adjust, balances, accounts, merge };
}

describe('credit adjustments', () => {
	it('adds credit with a reason: one account at the branch, audited, on the ledger, Balances and timeline, and a retry replays', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		expect(await s.adjust(customerId, 'add', 50000, { clientKey: 'first' })).toEqual({ balance: 50000 });
		// The same request again: the same answer, nothing written twice.
		expect(await s.adjust(customerId, 'add', 50000, { clientKey: 'first' })).toEqual({ balance: 50000 });
		expect(await s.adjust(customerId, 'add', 20000)).toEqual({ balance: 70000 });

		const [account, ...others] = await s.accounts(customerId);
		expect(others).toHaveLength(0);
		expect(account).toMatchObject({
			source: { kind: 'credit' }, branchId: s.branchId, customerId, paidBalance: 0, goodwillBalance: 70000,
			status: 'active', effectiveExpiresAt: null, issuedExpiresAt: null, revision: 2,
		});
		expect(account.activeCodeId).toBeUndefined();
		const stored = await s.t.run(async ctx => ({
			audit: await ctx.db.query('commerceAdjustments').collect(),
			entries: await ctx.db.query('voucherEntries').collect(),
		}));
		expect(stored.audit).toHaveLength(2);
		expect(stored.audit[0]).toMatchObject({ targetType: 'voucher', targetId: account._id, kind: 'addGoodwill', goodwillFaceValueDelta: 50000, reasonCode: 'serviceRecovery', reasonText: 'Spa was late', actorLabel: 'owner@example.com' });
		expect(stored.entries.map(entry => [entry.kind, entry.before.goodwill, entry.after.goodwill])).toEqual([['edit', 0, 50000], ['edit', 50000, 70000]]);

		const ledger = await s.balances(customerId);
		expect(ledger.items).toEqual([expect.objectContaining({ kind: 'credit', id: 'credit:0', label: 'Credit', branch: 'Koh Samui', balance: 70000, state: 'active', validThrough: null, expiringSoon: false })]);
		expect(ledger.summary).toMatchObject({ creditBalance: 70000, voucherBalance: 0, instruments: 1 });
		// No account id reaches the browser.
		expect(JSON.stringify(ledger)).not.toContain(account._id);

		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null });
		const credit = timeline.events.filter(event => event.kind === 'credit');
		expect(credit).toEqual([
			expect.objectContaining({ label: 'Credit · Koh Samui', change: 'edit', before: 50000, after: 70000, reason: 'Spa was late' }),
			expect.objectContaining({ label: 'Credit · Koh Samui', change: 'edit', before: 0, after: 50000 }),
		]);
		expect(JSON.stringify(timeline)).not.toContain(account._id);
	});

	it('removes only adjusted credit, never more than is there', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await expect(s.adjust(customerId, 'remove', 100)).rejects.toThrow(/no adjusted credit/);
		await s.adjust(customerId, 'add', 30000);
		// Credit bought at Checkout (4c-b) sits in the paid balance; it is refunded there, not removed.
		await s.t.run(async ctx => {
			const [account] = await ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customerId).eq('source.kind', 'credit')).collect();
			await ctx.db.patch(account._id, { paidBalance: 100000, faceValue: 100000 });
		});
		await expect(s.adjust(customerId, 'remove', 30001)).rejects.toThrow(/Only credit added by an adjustment/);
		expect(await s.adjust(customerId, 'remove', 30000)).toEqual({ balance: 100000 });
		const options = await s.owner.query(api.pos.customerCredit.creditOptions, { customerId });
		expect(options).toEqual({ branches: [{ branchId: s.branchId, name: 'Koh Samui', balance: 100000 }], selected: { branchId: s.branchId, balance: 100000, removable: 0, partial: false }, partial: false, usable: false });
		await expect(s.adjust(customerId, 'add', 0)).rejects.toThrow();
		await expect(s.adjust(customerId, 'add', 100, { reasonText: '  ' })).rejects.toThrow(/describe/);
	});

	it('replays an exact retry and refuses the same key with a different change, amount or reason', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await s.adjust(customerId, 'add', 50000, { clientKey: 'k1' });
		expect(await s.adjust(customerId, 'add', 50000, { clientKey: 'k1' })).toEqual({ balance: 50000 });
		await expect(s.adjust(customerId, 'add', 60000, { clientKey: 'k1' })).rejects.toMatchObject({ data: { code: 'ADJUSTMENT_KEY_CONFLICT' } });
		await expect(s.adjust(customerId, 'remove', 50000, { clientKey: 'k1' })).rejects.toMatchObject({ data: { code: 'ADJUSTMENT_KEY_CONFLICT' } });
		await expect(s.adjust(customerId, 'add', 50000, { clientKey: 'k1', reasonText: 'Something else' })).rejects.toMatchObject({ data: { code: 'ADJUSTMENT_KEY_CONFLICT' } });
		expect((await s.accounts(customerId))[0].goodwillBalance).toBe(50000);
	});

	it('shows recorded credit as available only once Checkout can take a payment', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		const settingsId = await s.t.run(ctx => ctx.db.insert('commerceSettings', {
			...resolveCommerceSettings(null), key: 'default', paymentsMode: 'attempts',
			saleSwitches: { ...saleSwitches, credit: 'everyone' }, cutover: { pausedAt: 1, actor: 'owner' },
		}));
		expect((await s.balances(customerId)).summary.creditUsable).toBe(false);
		expect((await s.owner.query(api.pos.customerCredit.creditOptions, { customerId })).usable).toBe(false);
		await s.t.run(ctx => ctx.db.patch(settingsId, { cutover: { pausedAt: 1, activatedAt: 2, actor: 'owner' } }));
		expect((await s.balances(customerId)).summary.creditUsable).toBe(true);
	});

	it('is for company-wide managers and owners only, on a live profile', async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await expect(s.adjust(customerId, 'add', 100, { who: s.manager })).rejects.toThrow(/company-wide/);
		await expect(s.adjust(customerId, 'add', 100, { who: s.cashier })).rejects.toThrow();
		await expect(s.cashier.query(api.pos.customerCredit.creditOptions, { customerId })).rejects.toThrow();
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId, expectedRevision: 0, archived: true });
		await expect(s.adjust(customerId, 'add', 100)).rejects.toThrow(/Restore this profile/);
		expect(await s.accounts(customerId)).toHaveLength(0);
	});
});

describe('credit and merges', () => {
	it("folds the merged profile's credit into the kept customer's account at that branch", async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		await s.adjust(kept, 'add', 20000);
		await s.adjust(source, 'add', 30000);
		const [sourceAccount] = await s.accounts(source);
		await s.merge(source, kept);

		expect(await s.accounts(source)).toHaveLength(0);
		const after = await s.accounts(kept);
		expect(after.map(account => [account._id === sourceAccount._id, account.goodwillBalance])).toEqual([[false, 50000], [true, 0]]);
		const ledger = await s.balances(kept);
		expect(ledger.items).toEqual([expect.objectContaining({ kind: 'credit', balance: 50000, from: null })]);
		expect(ledger.summary.creditBalance).toBe(50000);
		const entries = await s.t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q => q.eq('voucherId', sourceAccount._id)).collect());
		expect(entries[entries.length - 1]).toMatchObject({ kind: 'transfer', before: { paid: 0, goodwill: 30000 }, after: { paid: 0, goodwill: 0 } });
		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId: kept, cursor: null });
		expect(timeline.events.filter(event => event.kind === 'credit' && event.change === 'transfer').map(event => 'after' in event && event.after)).toEqual(expect.arrayContaining([0, 50000]));
	});

	it('moves the account whole when the kept customer has none at that branch', async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		await s.adjust(source, 'add', 30000);
		await s.merge(source, kept);
		const [account] = await s.accounts(kept);
		expect(account).toMatchObject({ customerId: kept, goodwillBalance: 30000 });
		expect((await s.balances(kept)).summary.creditBalance).toBe(30000);
	});
});

describe('credit primary account', () => {
	const options = (s: Awaited<ReturnType<typeof setup>>, customerId: Id<'customers'>) =>
		s.owner.query(api.pos.customerCredit.creditOptions, { customerId, branchId: s.branchId });

	it('adds to the primary after a merge folds ฿300 into ฿500, and the dialog and server agree on what can be removed', async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		await s.adjust(kept, 'add', 50000);
		await s.adjust(source, 'add', 30000);
		await s.merge(source, kept);
		expect(await s.adjust(kept, 'add', 10000)).toEqual({ balance: 90000 });
		const [primary, emptied] = await s.accounts(kept);
		expect([primary.goodwillBalance, emptied.goodwillBalance]).toEqual([90000, 0]);
		expect((await options(s, kept)).selected).toEqual({ branchId: s.branchId, balance: 90000, removable: 90000, partial: false });

		// A later refund to the emptied account (4c-b) counts in the branch total but adjustments stay on the primary.
		await s.t.run(ctx => ctx.db.patch(emptied._id, { goodwillBalance: 20000 }));
		expect((await options(s, kept)).selected).toEqual({ branchId: s.branchId, balance: 110000, removable: 90000, partial: false });
		await expect(s.adjust(kept, 'remove', 90001)).rejects.toThrow(/Only credit added by an adjustment/);
		expect(await s.adjust(kept, 'remove', 90000)).toEqual({ balance: 20000 });
		expect((await s.accounts(kept)).map(account => account.goodwillBalance)).toEqual([0, 20000]);
	});

	it("keeps the older account primary when the merged profile's account is older", async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		await s.adjust(source, 'add', 30000);
		await s.adjust(kept, 'add', 50000);
		const [older] = await s.accounts(source);
		await s.merge(source, kept);
		const [primary, emptied] = await s.accounts(kept);
		expect(primary._id).toBe(older._id);
		expect([primary.goodwillBalance, emptied.goodwillBalance]).toEqual([80000, 0]);
		expect(await s.adjust(kept, 'add', 10000)).toEqual({ balance: 90000 });
		expect((await s.accounts(kept))[0].goodwillBalance).toBe(90000);
	});
});

describe('credit merge access', () => {
	it('needs an owner (company-wide Customers access) to merge a profile holding credit', async () => {
		const s = await setup();
		const kept = await s.create('Mia');
		const source = await s.create('Mia old');
		const plain = await s.create('Mia spare');
		await s.adjust(source, 'add', 30000);
		const merge = (from: Id<'customers'>) => s.manager.mutation(api.pos.customers.mergeCustomers, {
			sourceId: from, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: `merge-${from}`,
		});
		await expect(merge(source)).rejects.toThrow('This merge needs an owner.');
		expect(await s.accounts(source)).toHaveLength(1);
		// A profile without credit (or other Customers data) still merges at Checkout's access.
		await expect(merge(plain)).resolves.toMatchObject({ replayed: false });
	});
});

describe('credit in Checkout history', () => {
	it("opens no Checkout History for credit (staff or guest), while a gift voucher's still opens", async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await s.adjust(customerId, 'add', 50000);
		const [credit] = await s.accounts(customerId);
		const voucherId = await s.t.run(async ctx => {
			const orderId = await insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 50000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1 });
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'voucher', name: 'Gift voucher', qty: 1, unitPrice: 50000, currency: 'THB', createdAt: 1 });
			const id = await ctx.db.insert('vouchers', {
				faceValue: 50000, paidBalance: 50000, goodwillBalance: 0, status: 'active', branchId: s.branchId,
				source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: null, effectiveExpiresAt: null, revision: 0, settingsRevision, terms,
			});
			await ctx.db.insert('voucherEntries', { voucherId: id, kind: 'issue', sourceKey: `issue:${id}`, createdAt: 1, actor: 'owner', guestFact: 'Voucher purchased', before: { paid: 0, goodwill: 0 }, after: { paid: 50000, goodwill: 0 } });
			return id;
		});
		const paginationOpts = { numItems: 10, cursor: null };
		for (const who of [s.owner, s.cashier]) {
			expect(await who.query(api.commerce.history.staffPage, { target: { targetType: 'voucher', targetId: credit._id }, paginationOpts })).toMatchObject({ page: [], isDone: true });
			expect(await who.query(api.commerce.history.guestPage, { target: { targetType: 'voucher', targetId: credit._id }, paginationOpts })).toMatchObject({ page: [], isDone: true });
		}
		expect((await s.cashier.query(api.commerce.history.staffPage, { target: { targetType: 'voucher', targetId: voucherId }, paginationOpts })).page).toHaveLength(1);
	});
});

describe('credit spend safety', () => {
	it("refuses a credit account given by id as funding, at start and in recovery, while an ordinary voucher still funds", async () => {
		const s = await setup();
		const customerId = await s.create('Mia');
		await s.adjust(customerId, 'add', 50000);
		const [credit] = await s.accounts(customerId);
		await s.t.run(async ctx => {
			const branch = (await ctx.db.get(s.branchId))!;
			const orderId = await insertFixture(ctx, 'orders', { customerId, status: 'draft', hasItems: true, itemCount: 1, total: 10000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
			const order = (await ctx.db.get(orderId))!;
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 1, unitPrice: 10000, currency: 'THB', createdAt: 1 });
			const lines = [(await ctx.db.get(lineId))!];
			const voucherId = await ctx.db.insert('vouchers', {
				faceValue: 50000, paidBalance: 50000, goodwillBalance: 0, status: 'active', branchId: s.branchId,
				source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: null, effectiveExpiresAt: null, revision: 0, settingsRevision, terms,
			});
			const now = Date.now();
			await expect(checkFundingVouchers(ctx, order, lines, [{ voucherId, paid: 10000, goodwill: 0 }], false, now, branch)).resolves.toHaveLength(1);
			await expect(checkFundingVouchers(ctx, order, lines, [{ voucherId: credit._id, paid: 0, goodwill: 10000 }], false, now, branch))
				.rejects.toMatchObject({ data: { code: 'voucher_changed' } });
			// Recovery works out its balance from the vouchers it finds still available: credit is refused first, never counted.
			await expect(availableRecoveryVouchers(ctx, [{ voucherId, paid: 10000, goodwill: 0 }], s.branchId, now)).resolves.toHaveLength(1);
			await expect(availableRecoveryVouchers(ctx, [{ voucherId, paid: 10000, goodwill: 0 }, { voucherId: credit._id, paid: 0, goodwill: 30000 }], s.branchId, now))
				.rejects.toMatchObject({ data: { code: 'voucher_changed' } });
		});
	});
});
