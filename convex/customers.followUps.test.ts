// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import type { RegisteredQuery } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { bumpOrderCommerceRevision } from './commerce/private/orderRevision';
import { chaseQueue } from './pos/customerFollowUps';
import { ledgerRows, ownedBenefits, ownedList, LEDGER_ROWS, type LedgerRow } from './pos/private/customerLedger';
import { budgetedReads } from './pos/private/customerReads';
import { deleteDirectPanel, registerDirectPanel } from './pos/private/directPanels';
import { markCustomerValueStale } from './pos/private/customerValueQueue';
import { parseCursor } from './pos/private/customerTimeline';
import { readBudget, ReadBudgetExceeded } from './lib/readBudget';
import { resortMidnight, resortTodayIso } from './shared/time';
import { addDays } from './shared/dates';
import { sha256 } from './shared/displayTokens';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const today = () => resortTodayIso();
const day = (offset: number) => addDays(today(), offset);
const { saleSwitches, paymentsMode, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void saleSwitches;
void paymentsMode;

function handler<A extends Record<string, unknown>, R>(fn: RegisteredQuery<'public', A, R>): (ctx: QueryCtx, args: A) => R {
	return Reflect.get(fn, '_handler');
}

afterEach(() => { vi.restoreAllMocks(); });

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner', name: 'Mali' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	const create = (name: string, fields: { phone?: string; email?: string } = {}) => owner.mutation(api.pos.customers.createCustomer, { name, ...fields });
	const refresh = (customerId: Id<'customers'>) => t.mutation(internal.pos.customerFollowUps.refreshChaseOne, { customerId });
	const queue = (filter: 'all' | 'balances' | 'expiring' | 'followUps' = 'all') => owner.query(api.pos.customerFollowUps.chaseQueue, { filter, today: today(), paginationOpts: { numItems: 20, cursor: null } });
	const card = (customerId: Id<'customers'>) => owner.query(api.pos.customerFollowUps.customerChase, { customerId, today: today() });
	const row = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique());
	const settle = (customerId: Id<'customers'>) => t.run(async ctx => { const r = await ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique(); if (r) await ctx.db.patch(r._id, { stale: false }); });
	/** An open bill of one custom item for the customer. */
	const bill = async (customerId: Id<'customers'>, price = 60000) => {
		const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price } });
		await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		return orderId;
	};
	/** A voucher the customer owns with `left` of 1,000 baht, ending at the start of `endsOn` (so usable through the day before). */
	const voucher = async (ctx: MutationCtx, customerId: Id<'customers'>, endsOn: string, left = 100000, name = 'Spa gift') => {
		const orderId = await insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1 });
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'voucher', name, qty: 1, unitPrice: 100000, currency: 'THB', createdAt: 1 });
		const end = resortMidnight(endsOn);
		return await ctx.db.insert('vouchers', {
			faceValue: 100000, paidBalance: left, goodwillBalance: 0, status: 'active', branchId, customerId, name,
			source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: end, effectiveExpiresAt: end, revision: 1, settingsRevision, terms,
		});
	};
	const update = async (customerId: Id<'customers'>, item: { kind: 'balance' } | { kind: 'expiring' } | { kind: 'manual'; followUpId: Id<'followUps'> }, expected: number | null,
		action: { type: 'claim' } | { type: 'snooze'; until: string } | { type: 'outcome'; outcome: 'reached' | 'no_answer' | 'left_message' | 'paid' | 'not_interested' | 'other'; note?: string } | { type: 'done' }) =>
		owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId, item, action, expected: expected === null ? null : { taskId: await currentTaskId(customerId, item), revision: expected } });
	/** The task a screen showing this item would name: the manual one, else the derived item's open or snoozed task. */
	const currentTaskId = async (customerId: Id<'customers'>, item: { kind: 'balance' } | { kind: 'expiring' } | { kind: 'manual'; followUpId: Id<'followUps'> }) => {
		if (item.kind === 'manual') return item.followUpId;
		const task = await t.run(async ctx => (await ctx.db.query('followUps').collect()).find(row => row.customerId === customerId && row.kind === item.kind && row.status !== 'done'));
		return task!._id;
	};
	return { t, owner, manager, branchId, create, refresh, queue, card, row, settle, bill, voucher, update };
}

describe('To chase queue', () => {
	it('lists balances, expiring instruments and follow-ups, one row per customer, overdue first, then today, then upcoming', async () => {
		const s = await setup();
		const [mia, ben, cai, dee, eve] = [await s.create('Mia'), await s.create('Ben'), await s.create('Cai'), await s.create('Dee'), await s.create('Eve')];
		const miaBill = await s.bill(mia, 60000);
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: ben, title: 'Call about the airport transfer', due: today(), assignToMe: true });
		// Overdue: a follow-up whose day has passed.
		await s.t.run(async ctx => { const task = (await ctx.db.query('followUps').collect())[0]; await ctx.db.patch(task._id, { due: day(-1), openDue: day(-1) }); });
		await s.t.run(async ctx => {
			await s.voucher(ctx, cai, day(6));
			// Ends in a month: not to chase yet.
			await s.voucher(ctx, dee, day(30));
		});
		await s.bill(eve);
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: eve, archived: true, expectedRevision: 0 });
		for (const id of [mia, ben, cai, dee, eve]) await s.refresh(id);

		const all = await s.queue('all');
		expect(all.page.map(row => row.name)).toEqual(['Ben', 'Mia', 'Cai']);
		expect(all.page.map(row => row.item.dueState)).toEqual(['overdue', 'today', 'upcoming']);
		expect(all.page[0].item).toMatchObject({ kind: 'manual', reason: 'Call about the airport transfer', owner: 'Mali', mine: true, revision: 0 });
		expect(all.page[1].item).toMatchObject({ kind: 'balance', reason: 'Checkout balance', amount: 60000, billId: miaBill, owner: null, revision: null });
		expect(all.page[2].item).toMatchObject({ kind: 'expiring', reason: 'Spa gift ends', date: day(5), due: day(5) });
		expect((await s.queue('balances')).page.map(row => row.name)).toEqual(['Mia']);
		expect((await s.queue('expiring')).page.map(row => row.name)).toEqual(['Cai']);
		expect((await s.queue('followUps')).page.map(row => row.name)).toEqual(['Ben']);
		// Dee's voucher enters the 14-day window on its own day, when the nightly chain recomputes the row.
		expect((await s.row(dee))?.refreshOn).toBe(day(29 - 14));
		expect(await s.owner.query(api.pos.customerFollowUps.chaseDueCount, { today: today() })).toEqual({ count: 2, more: false });
	});

	it('is served by one index range of To chase rows: no customer scan, one paginate', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.bill(mia);
		await s.refresh(mia);
		const tables = await s.owner.run(async ctx => {
			const seen: string[] = [];
			let paginate = 0;
			const query = ctx.db.query.bind(ctx.db);
			vi.spyOn(ctx.db, 'query').mockImplementation(((table: Parameters<typeof query>[0]) => {
				seen.push(table);
				const range = query(table);
				const wrap = <T extends object>(target: T): T => new Proxy(target, { get(object, property, receiver) {
					const value = Reflect.get(object, property, receiver);
					if (typeof value !== 'function') return value;
					return (...args: unknown[]) => { if (property === 'paginate') paginate++; const out = value.apply(object, args); return out && typeof out === 'object' && typeof (out as { then?: unknown }).then !== 'function' ? wrap(out) : out; };
				} });
				return wrap(range);
			}) as typeof ctx.db.query);
			const result = await handler(chaseQueue)(ctx, { filter: 'all', today: today(), paginationOpts: { numItems: 20, cursor: null } });
			vi.restoreAllMocks();
			expect(result.page).toHaveLength(1);
			expect(paginate).toBe(1);
			return seen;
		});
		// Besides the caller's own staff grant: To chase rows and their follow-ups only, never a customer range.
		expect(new Set(tables)).toEqual(new Set(['staffGrants', 'customerChase', 'followUps']));
	});

	it('marks the row stale from every hook: draft edits, payer links, discards, archive and value hooks, instrument changes', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		const orderId = await s.bill(mia);
		await s.refresh(mia);
		const expectStale = async (customerId: Id<'customers'>, action: () => Promise<unknown>) => {
			await s.settle(customerId);
			await action();
			expect((await s.row(customerId))?.stale).toBe(true);
		};
		await expectStale(mia, () => s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Cake', price: 10000 } }));
		await expectStale(ben, () => s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: ben }));
		const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
		await expectStale(ben, () => s.owner.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, expectedRevision: order.revision, idempotencyKey: 'discard-1' }));
		await expectStale(ben, () => s.t.run(ctx => markCustomerValueStale(ctx, [ben])));
		// Selling, using, returning or voiding a package or voucher bumps its order's commerce revision: its payer is queued.
		const sold = await s.t.run(ctx => insertFixture(ctx, 'orders', { customerId: mia, status: 'paid', hasItems: true, itemCount: 1, total: 1, currency: 'THB', revision: 1, createdBy: 'o', createdAt: 1, updatedAt: 1, paidAt: 1 }));
		await expectStale(mia, () => s.t.run(ctx => bumpOrderCommerceRevision(ctx, [sold])));
		await expectStale(mia, () => s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: mia, archived: true, expectedRevision: 0 }));
		// Each mark schedules one recompute; once it runs, the row is fresh.
		await s.refresh(mia);
		expect(await s.row(mia)).toMatchObject({ stale: false, active: false });
	});

	it('drops a balance once its bill is no longer owed, and an instrument once it is used up, closing their tasks', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const orderId = await s.bill(mia);
		const voucherId = await s.t.run(ctx => s.voucher(ctx, mia, day(3)));
		await s.refresh(mia);
		await s.update(mia, { kind: 'balance' }, null, { type: 'claim' });
		await s.update(mia, { kind: 'expiring' }, null, { type: 'claim' });
		const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
		await s.owner.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, expectedRevision: order.revision, idempotencyKey: 'discard-2' });
		await s.t.run(ctx => ctx.db.patch(voucherId, { paidBalance: 0 }));
		await s.refresh(mia);
		expect(await s.card(mia)).toMatchObject({ items: [] });
		const tasks = await s.t.run(ctx => ctx.db.query('followUps').collect());
		expect(tasks.map(task => [task.kind, task.status, task.doneBy])).toEqual([['balance', 'done', 'system'], ['expiring', 'done', 'system']]);
		const history = await s.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'customerFollowUp')).collect());
		expect(history.filter(entry => entry.kind === 'cleared')).toHaveLength(2);
	});
});

describe('follow-ups', () => {
	it('claims, snoozes and logs outcomes against the item, refusing a write made from a stale screen', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		await s.bill(mia);
		await s.bill(ben);
		await s.refresh(mia);
		await s.refresh(ben);
		expect(await s.update(mia, { kind: 'balance' }, null, { type: 'claim' })).toEqual({ revision: 1 });
		// Another tab still shows the unclaimed balance.
		await expect(s.update(mia, { kind: 'balance' }, null, { type: 'claim' })).rejects.toThrow('Someone changed this. Review it again.');
		await expect(s.update(mia, { kind: 'balance' }, 1, { type: 'done' })).rejects.toThrow('clears itself');
		await s.update(mia, { kind: 'balance' }, 1, { type: 'snooze', until: day(2) });
		let rows = (await s.queue('all')).page;
		expect(rows.map(row => row.name)).toEqual(['Ben', 'Mia']);
		expect(rows[1].item).toMatchObject({ owner: 'Mali', mine: true, snoozedUntil: day(2), due: day(2), dueState: 'upcoming', revision: 2 });
		await expect(s.update(mia, { kind: 'balance' }, 2, { type: 'outcome', outcome: 'other' })).rejects.toThrow('Add a note');
		await s.update(mia, { kind: 'balance' }, 2, { type: 'outcome', outcome: 'no_answer', note: 'Rang twice' });
		rows = (await s.queue('all')).page;
		// Logging an outcome wakes the snoozed item: due again from its bill.
		expect(rows.find(row => row.name === 'Mia')!.item).toMatchObject({ snoozedUntil: null, dueState: 'today', lastOutcome: { kind: 'no_answer', note: 'Rang twice', by: 'Mali' } });
		// A manual follow-up from the profile, done when finished.
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: ben, title: 'Send the villa photos', due: day(1), assignToMe: false });
		const manual = (await s.card(ben))!.items.find(item => item.kind === 'manual')!;
		expect(manual).toMatchObject({ reason: 'Send the villa photos', due: day(1), owner: null, revision: 0 });
		await s.update(ben, { kind: 'manual', followUpId: manual.followUpId! }, 0, { type: 'done' });
		expect((await s.card(ben))!.items.map(item => item.kind)).toEqual(['balance']);
		const history = await s.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'customerFollowUp')).collect());
		expect(history.map(entry => entry.kind)).toEqual(['claim', 'snooze', 'outcome:no_answer', 'created', 'done']);
		expect(history[2].after).toMatchObject({ outcome: 'no_answer', note: 'Rang twice' });
	});

	it('moves follow-ups to the kept customer on merge, closing a duplicate derived task', async () => {
		const s = await setup();
		const [old, kept] = [await s.create('Mia old'), await s.create('Mia')];
		await s.bill(old);
		await s.bill(kept);
		await s.refresh(old);
		await s.refresh(kept);
		await s.update(old, { kind: 'balance' }, null, { type: 'claim' });
		await s.update(kept, { kind: 'balance' }, null, { type: 'claim' });
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: old, title: 'Ask about the late check-out', due: today(), assignToMe: false });
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-old-kept' });
		const tasks = await s.t.run(ctx => ctx.db.query('followUps').collect());
		expect(tasks.every(task => task.customerId === kept)).toBe(true);
		expect(tasks.filter(task => task.kind === 'balance').map(task => task.status).sort()).toEqual(['done', 'open']);
		expect(await s.row(old)).toBeNull();
		await s.refresh(kept);
		const card = (await s.card(kept))!;
		expect(card.items.map(item => [item.kind, item.amount])).toEqual([['balance', 120000], ['manual', null]]);
		await expect(s.update(old, { kind: 'balance' }, null, { type: 'claim' })).rejects.toThrow('merged');
	});

	it('never sends a voucher or package id to the screen', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const voucherId = await s.t.run(ctx => s.voucher(ctx, mia, day(4)));
		await s.refresh(mia);
		const shown = JSON.stringify([await s.queue('all'), await s.queue('expiring'), await s.card(mia)]);
		expect(shown).toContain('Spa gift ends');
		expect(shown).not.toContain(voucherId);
	});

	it('is for company-wide staff with the customers capability only', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const refused = 'Customers is open to company-wide staff only';
		await expect(s.manager.query(api.pos.customerFollowUps.chaseQueue, { filter: 'all', today: today(), paginationOpts: { numItems: 20, cursor: null } })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerFollowUps.customerChase, { customerId: mia, today: today() })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerFollowUps.chaseDueCount, { today: today() })).rejects.toThrow(refused);
		await expect(s.manager.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: mia, title: 'Call', due: today(), assignToMe: true })).rejects.toThrow(refused);
		await expect(s.manager.query(api.pos.customerLinks.customerConversations, { customerId: mia })).rejects.toThrow(refused);
		await expect(s.manager.query(api.settings.recordHistory.list, { entityType: 'customerFollowUp', paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow(refused);
	});
});

describe('chat and review links', () => {
	const chat = (ctx: MutationCtx, fields: Partial<Doc<'conversations'>>) => ctx.db.insert('conversations', { channel: 'whatsapp', createdAt: Date.now(), adminSearchText: [fields.visitorId, fields.visitorPhone, fields.visitorEmail].filter(Boolean).join(' '), ...fields });

	it('never links a chat by itself: a WhatsApp number that is exactly one customer’s phone is only a one-tap suggestion', async () => {
		const s = await setup();
		const mia = await s.create('Mia', { phone: '081 234 5678' });
		await s.create('Ben', { phone: '+44 20 7946 0958' });
		const ids = await s.t.run(async ctx => {
			// The same UK number saved with its trunk zero kept: a second candidate, so no suggestion at all.
			await ctx.db.insert('customers', { name: 'Zed', phone: '+44 (0)20 7946 0958', phoneDigits: '4402079460958', revision: 0, createdBy: 'o', createdAt: 1, updatedAt: 1 });
			return {
				whatsapp: await chat(ctx, { visitorId: 'whatsapp:66812345678', visitorPhone: '66812345678' }),
				typed: await chat(ctx, { channel: 'web', visitorPhone: '0812345678', visitorEmail: 'mia@example.com' }),
				shared: await chat(ctx, { visitorId: 'whatsapp:442079460958', visitorPhone: '442079460958' }),
				line: await chat(ctx, { channel: 'line', visitorId: 'line:U123' }),
			};
		});
		const read = (conversationId: Id<'conversations'>) => s.owner.query(api.pos.customerLinks.conversationCustomer, { conversationId });
		expect(await read(ids.whatsapp)).toMatchObject({ customer: null, suggestion: { _id: mia, name: 'Mia' } });
		for (const id of [ids.typed, ids.shared, ids.line]) expect((await read(id))?.suggestion).toBeNull();
		expect((await s.owner.query(api.pos.customerLinks.chatSuggestions, { customerId: mia })).map(chat => chat._id)).toEqual([ids.whatsapp]);
		// Nothing is linked until staff tap Link, which writes a normal audited staff link.
		expect(await s.t.run(async ctx => (await ctx.db.query('conversations').collect()).filter(chat => chat.customerId))).toEqual([]);
		await s.owner.mutation(api.pos.customerLinks.linkConversation, { conversationId: ids.whatsapp, customerId: mia, expected: { customerId: null, source: null } });
		expect(await read(ids.whatsapp)).toMatchObject({ link: { customerId: mia, source: 'staff' }, customer: { name: 'Mia' }, suggestion: null });
		// The profile offers the typed web chat to link by hand.
		const choices = await s.owner.query(api.pos.customerLinks.conversationChoices, { customerId: mia });
		expect(choices.map(choice => choice._id)).toEqual([ids.typed]);
	});

	it('lets staff link and unlink chats and reviews, audited, refusing a stale screen; reviews never link by author name', async () => {
		const s = await setup();
		const mia = await s.create('Mia', { phone: '0812345678' });
		const ids = await s.t.run(async ctx => {
			const propertyId = await ctx.db.insert('properties', {
				slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
			});
			return {
				chat: await chat(ctx, { visitorId: 'whatsapp:66812345678', visitorPhone: '66812345678' }),
				review: await ctx.db.insert('reviews', { propertyId, authorName: 'Mia', authorCity: '', authorCountry: '', authorAvatarUrl: '', rating: 5, title: 'Lovely stay', body: '', date: '2026-11-20', verified: true }),
			};
		});
		// No automatic link from a review's author name.
		expect((await s.owner.query(api.pos.customerLinks.customerReviews, { customerId: mia })).items).toEqual([]);
		const none = { customerId: null, source: null };
		await s.owner.mutation(api.pos.customerLinks.linkConversation, { conversationId: ids.chat, customerId: mia, expected: none });
		await expect(s.owner.mutation(api.pos.customerLinks.unlinkConversation, { conversationId: ids.chat, expected: none })).rejects.toThrow('changed');
		await s.owner.mutation(api.pos.customerLinks.linkReview, { reviewId: ids.review, customerId: mia, expected: none });
		expect((await s.owner.query(api.pos.customerLinks.customerReviews, { customerId: mia })).items).toMatchObject([{ rating: 5, date: '2026-11-20', status: 'verified', property: 'Pool Villa' }]);
		// Both show on the timeline, as their own sources.
		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId: mia, cursor: null });
		expect(timeline.events.map(event => event.kind).filter(kind => kind === 'chat' || kind === 'review').sort()).toEqual(['chat', 'review']);
		expect(parseCursor(JSON.stringify([1, 1, `h-chat:${mia}`]))).toMatchObject({ source: `h-chat:${mia}` });
		expect(parseCursor(JSON.stringify([1, 1, `i-review:${mia}`]))).toMatchObject({ source: `i-review:${mia}` });
		expect(() => parseCursor(JSON.stringify([1, 1, `h-chats:${mia}`]))).toThrow('out of date');
		const staff = { customerId: mia, source: 'staff' as const };
		await s.owner.mutation(api.pos.customerLinks.unlinkConversation, { conversationId: ids.chat, expected: staff });
		await s.owner.mutation(api.pos.customerLinks.unlinkReview, { reviewId: ids.review, expected: { customerId: mia, source: 'staff' } });
		// Once staff decided, the number no longer suggests anyone.
		expect(await s.owner.query(api.pos.customerLinks.conversationCustomer, { conversationId: ids.chat })).toMatchObject({ customer: null, suggestion: null });
		const audit = await s.t.run(async ctx => [
			...await ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'conversationCustomer')).collect(),
			...await ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'reviewCustomer')).collect(),
		]);
		expect(audit.map(entry => [entry.entityType, entry.kind, entry.actor])).toEqual([
			['conversationCustomer', 'linked', 'owner@example.com'], ['conversationCustomer', 'unlinked', 'owner@example.com'],
			['reviewCustomer', 'linked', 'owner@example.com'], ['reviewCustomer', 'unlinked', 'owner@example.com'],
		]);
	});
});

describe('Customers 3b leftovers', () => {
	it('keeps the instruments read before the budget stops part way through a merge chain', async () => {
		const s = await setup();
		const [a, b] = [await s.create('A'), await s.create('B')];
		await s.t.run(async ctx => { await s.voucher(ctx, a, day(40)); await s.voucher(ctx, b, day(40)); });
		await s.t.run(async ctx => {
			const owned = ownedList();
			let steps = 0;
			const read = { ...budgetedReads(ctx, () => {}), next() { if (steps++ === 1) throw new ReadBudgetExceeded(); } };
			const owners = [{ _id: a, name: 'A', merged: false }, { _id: b, name: 'B', merged: true }];
			await expect(ownedBenefits(ctx, owners, read, Date.now(), owned)).rejects.toThrow(ReadBudgetExceeded);
			expect(owned.vouchers.map(item => item.owner.name)).toEqual(['A']);
		});
	});

	it('stops the ledger at 8,000 rows and says so', async () => {
		const s = await setup();
		const a = await s.create('A');
		const voucherId = await s.t.run(ctx => s.voucher(ctx, a, day(40)));
		await s.t.run(async ctx => {
			const voucher = (await ctx.db.get(voucherId))!;
			// A spent budget: rows are built without their reads, as when a long merge chain used it up.
			readBudget(ctx).documents = Number.MAX_SAFE_INTEGER;
			const rows: LedgerRow[] = [];
			const cut = await ledgerRows(ctx, { grants: [], vouchers: Array.from({ length: LEDGER_ROWS + 1 }, () => ({ voucher, owner: { _id: a, name: 'A', merged: false } })) }, budgetedReads(ctx, () => {}), Date.now(), rows);
			expect(cut).toBe(true);
			expect(rows).toHaveLength(LEDGER_ROWS);
		});
	});
});

describe('Phase 4a audit fixes', () => {
	const property = (ctx: MutationCtx) => ctx.db.insert('properties', {
		slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	});
	const followUp = (s: Awaited<ReturnType<typeof setup>>, customerId: Id<'customers'>) => s.t.run(async ctx => (await ctx.db.query('followUps').collect()).find(task => task.customerId === customerId && task.kind === 'balance')!);

	it("never shows a linked review, or its customer link, on the public villa pages (W9 retired the review editor)", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const { propertyId, reviewId } = await s.t.run(async ctx => {
			const propertyId = await property(ctx);
			return { propertyId, reviewId: await ctx.db.insert('reviews', { propertyId, authorName: 'Mia', authorCity: '', authorCountry: '', authorAvatarUrl: '', rating: 5, title: 'Lovely', body: '', date: '2026-11-20', verified: true }) };
		});
		await s.owner.mutation(api.pos.customerLinks.linkReview, { reviewId, customerId: mia, expected: { customerId: null, source: null } });
		const villa = await s.t.query(api.catalog.publicProperties.getBySlug, { slug: 'pool-villa' });
		expect(villa).toMatchObject({ villa: { _id: propertyId, reviewCount: 0, averageRating: null }, reviews: [] });
		const featured = await s.t.query(api.catalog.publicProperties.featuredReviews, {});
		expect(featured).toEqual([]);
		for (const response of [villa, featured]) {
			expect(JSON.stringify(response)).not.toContain(reviewId);
			expect(JSON.stringify(response)).not.toContain(mia);
			expect(JSON.stringify(response)).not.toContain('owner@example.com');
		}
	});

	it('keeps a claimed balance with its owner while its bill waits for approval, and brings it back when the request is rejected', async () => {
		const s = await setup();
		const cashier = s.t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
		await s.owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [s.branchId] });
		await cashier.mutation(api.auth.staffAccess.claimInvite, {});
		const mia = await s.create('Mia');
		const { orderId, lineId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 60000 } });
		await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: mia });
		await s.refresh(mia);
		await s.update(mia, { kind: 'balance' }, null, { type: 'claim' });
		const { requestId } = await cashier.mutation(api.pos.staffApprovals.create, { orderId, reason: 'Regular guest', payload: { kind: 'discount', lineId, discount: { type: 'percent', value: 2000 } } });
		expect((await s.row(mia))?.stale).toBe(true);
		await s.refresh(mia);
		// Blocked for now: not in the queue, but the task stays open with its owner.
		expect((await s.card(mia))!.items).toEqual([]);
		expect(await followUp(s, mia)).toMatchObject({ status: 'open', ownerName: 'Mali' });
		await s.owner.mutation(api.pos.staffApprovals.reject, { requestId });
		await s.refresh(mia);
		expect((await s.card(mia))!.items).toMatchObject([{ kind: 'balance', owner: 'Mali', mine: true, revision: 1 }]);
	});

	it('marks the row stale when a payment swap ends a payment in progress, and the nightly run also recomputes the least recently computed rows', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		const orderId = await s.bill(mia);
		const tabKey = 'tab-key-for-the-swap-test';
		const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
		const attemptId = await s.t.run(async ctx => {
			const id = await ctx.db.insert('paymentAttempts', {
				orderId, key: 'attempt-swap', fingerprint: 'f', status: 'collecting', owner: 'owner@example.com', tillId: 'till-1', ownerToken: 'issuer|owner', ownerTab: await sha256(tabKey), ownerRevision: 0, createdAt: 1, updatedAt: 1,
				reviewedRequest: { revision: order.revision, due: 60000, customers: [], vouchers: [], businessDate: today(), settingsRevision: 0 },
				legs: [{ key: 'card-1', method: 'card', amount: 60000, state: 'planned' }],
			});
			await ctx.db.patch(orderId, { activeAttemptId: id });
			return id;
		});
		await s.refresh(mia);
		await s.owner.mutation(api.pos.commands.recoverPaymentAttempt.beginPaymentSwap, { attemptId, tillId: 'till-1', ownerRevision: 0, tabKey, expectedRevision: order.revision });
		expect((await s.t.run(ctx => ctx.db.get(attemptId)))?.status).toBe('refused');
		expect((await s.row(mia))?.stale).toBe(true);
		// Rolling: with nothing queued or date-due, the least recently computed row is claimed first.
		await s.refresh(mia);
		await s.refresh(ben);
		await s.t.run(async ctx => {
			for (const [id, computedAt] of [[mia, 2000], [ben, 1000]] as const) {
				const row = (await ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', id)).unique())!;
				await ctx.db.patch(row._id, { computedAt, refreshOn: undefined });
			}
		});
		expect(await s.t.mutation(internal.pos.customerFollowUps.refreshChaseNext, { rolling: 1, before: Date.now() })).toEqual({ refreshed: true });
		expect((await s.row(ben))?.refreshOn).toBe(day(1));
		expect((await s.row(mia))?.refreshOn).toBeUndefined();
	});

	it("dates a bill that charges a stay by the stay's check-out, even when the cart's header names no booking", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const bookingId = await s.t.run(async ctx => {
			const propertyId = await property(ctx);
			const id = await insertFixture(ctx, 'bookings', {
				propertyId, guestName: 'Mia', guestPhone: '+66 81 234 5678', checkIn: day(-1), checkOut: day(3), guests: 2, nights: 4, subtotal: 400000, discountAmount: 0,
				total: 400000, currency: 'THB', amountPaid: 0, paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'CONF-MIA', createdAt: Date.now(),
			});
			// The booking's own empty order, as one made with the booking.
			await insertFixture(ctx, 'orders', { bookingId: id, status: 'draft', hasItems: false, itemCount: 0, total: 0, due: 0, currency: 'THB', revision: 0, createdBy: 'o', createdAt: 1, updatedAt: 1 });
			return id;
		});
		const cart = await s.bill(mia);
		await s.owner.mutation(api.pos.commands.attach.attach, { orderId: cart, bookingId });
		expect((await s.t.run(ctx => ctx.db.get(cart)))?.bookingId).toBeUndefined();
		await s.refresh(mia);
		expect((await s.card(mia))!.items).toMatchObject([{ kind: 'balance', billId: cart, due: day(3), dueState: 'upcoming' }]);
	});

	it('leaves a bill that owes nothing (a comped item) out of the queue, its amount and the Today count', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const { orderId, lineId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Welcome drink', price: 15000 } });
		await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: mia });
		await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, discount: { type: 'percent', value: 10000 } });
		await s.refresh(mia);
		expect(await s.row(mia)).toMatchObject({ balance: 0, bills: 0 });
		expect((await s.queue('balances')).page).toEqual([]);
		expect(await s.owner.query(api.pos.customerFollowUps.chaseDueCount, { today: today() })).toEqual({ count: 0, more: false });
	});

	it('reads open follow-ups soonest first, so merging 25 into 26 never hides the one due today', async () => {
		const s = await setup();
		const [old, kept] = [await s.create('Mia old'), await s.create('Mia')];
		for (let i = 0; i < 26; i++) await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: kept, title: `Later ${i}`, due: day(10), assignToMe: false });
		for (let i = 0; i < 24; i++) await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: old, title: `Soon ${i}`, due: day(5), assignToMe: false });
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: old, title: 'Call before check-in', due: today(), assignToMe: false });
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-51' });
		await s.refresh(kept);
		const card = (await s.card(kept))!;
		expect(card.items[0]).toMatchObject({ reason: 'Call before check-in', dueState: 'today' });
		expect(card.items).toHaveLength(10);
		expect(card).toMatchObject({ more: 40, moreCapped: true });
		expect((await s.queue('followUps')).page[0].item).toMatchObject({ reason: 'Call before check-in', dueState: 'today' });
		expect((await s.row(kept))?.followUpDue).toBe(today());
	});
});

describe('Phase 4a audit fixes, round 2', () => {
	const linkedChat = async (s: Awaited<ReturnType<typeof setup>>, customerId: Id<'customers'>) => {
		const id = await s.t.run(ctx => ctx.db.insert('conversations', {
			channel: 'web', visitorName: 'Mia', createdAt: 1, messageCount: 1, latestMessageAt: 2_000, adminSortAt: 2_000, lastSeenAt: 2_000, adminSearchText: 'mia',
		}));
		await s.owner.mutation(api.pos.customerLinks.linkConversation, { conversationId: id, customerId, expected: { customerId: null, source: null } });
		return id;
	};

	it("keeps a chat's customer link out of Chats' inbox and chat detail for a branch manager", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const sessionId = await linkedChat(s, mia);
		const list = await s.manager.query(api.messaging.adminChat.listSessions, { status: 'all', paginationOpts: { numItems: 10, cursor: null } });
		expect(list.sessions.map(session => session._id)).toContain(sessionId);
		const detail = await s.manager.query(api.messaging.adminChat.getSessionDetail, { sessionId });
		for (const payload of [list, detail]) {
			const text = JSON.stringify(payload);
			expect(text).not.toContain('customerLink');
			expect(text).not.toContain(mia);
			expect(text).not.toContain('owner@example.com');
		}
	});

	it('pages review choices with fixed cursors, so a newer review added while browsing never drops a row', async () => {
		const s = await setup();
		const propertyId = await s.t.run(ctx => ctx.db.insert('properties', {
			slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}));
		const review = (ctx: MutationCtx, n: number, date: string) => ctx.db.insert('reviews', { propertyId, authorName: `Guest ${n}`, authorCity: '', authorCountry: '', authorAvatarUrl: '', rating: 5, title: `Review ${n}`, body: '', date, verified: true });
		await s.t.run(async ctx => { for (let n = 0; n < 15; n++) await review(ctx, n, `2026-10-${String(n + 1).padStart(2, '0')}`); });
		const choices = (cursor: string | null) => s.owner.query(api.pos.customerLinks.reviewChoices, { cursor });
		const first = await choices(null);
		expect(first.page).toHaveLength(10);
		// A newer review arrives while staff look at page one; Older then follows that page's own cursor.
		await s.t.run(ctx => review(ctx, 99, '2026-11-25'));
		const firstAgain = await choices(null);
		const second = await choices(firstAgain.continueCursor);
		const seen = [...firstAgain.page, ...second.page].map(row => row.title);
		expect(new Set(seen).size).toBe(16);
		// The page staff already moved to keeps its rows: nothing slides off it.
		expect((await choices(first.continueCursor)).page.map(row => row.title)).toEqual(['Review 4', 'Review 3', 'Review 2', 'Review 1', 'Review 0']);
	});

	it('keeps a claimed expiry with its owner while the voucher is paused, and brings it back when resumed', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const voucherId = await s.t.run(ctx => s.voucher(ctx, mia, day(5)));
		await s.refresh(mia);
		await s.update(mia, { kind: 'expiring' }, null, { type: 'claim' });
		await s.t.run(ctx => ctx.db.patch(voucherId, { pause: { startedAt: Date.now() } }));
		await s.refresh(mia);
		expect((await s.card(mia))!.items).toEqual([]);
		const task = await s.t.run(async ctx => (await ctx.db.query('followUps').collect()).find(row => row.kind === 'expiring')!);
		expect(task).toMatchObject({ status: 'open', ownerName: 'Mali' });
		await s.t.run(ctx => ctx.db.patch(voucherId, { pause: undefined }));
		await s.refresh(mia);
		expect((await s.card(mia))!.items).toMatchObject([{ kind: 'expiring', owner: 'Mali', mine: true, followUpId: task._id }]);
	});

	it("marks the payer's row stale when a direct pay panel is registered or reconciled away", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const orderId = await s.bill(mia);
		await s.refresh(mia);
		const tillId = await s.t.run(ctx => ctx.db.insert('tills', { key: 'payment' }));
		const panel = { tillId, panelKey: 'card-1', orderId, actor: 'issuer|owner', openedAt: 1 };
		await s.t.run(ctx => registerDirectPanel(ctx, panel));
		expect((await s.row(mia))?.stale).toBe(true);
		await s.refresh(mia);
		// reconcileDirectPanel ("Nothing taken", paymentCutover.ts) removes the panel through deleteDirectPanel.
		await s.t.run(async ctx => deleteDirectPanel(ctx, (await ctx.db.query('directPaymentPanels').first())!));
		expect((await s.row(mia))?.stale).toBe(true);
	});

	it('refuses a write meant for a task since replaced, a snooze before the current due date, and a suggestion that no longer matches', async () => {
		const s = await setup();
		const mia = await s.create('Mia', { phone: '081 234 5678' });
		const orderId = await s.bill(mia);
		await s.refresh(mia);
		await s.update(mia, { kind: 'balance' }, null, { type: 'claim' });
		const old = await s.t.run(async ctx => (await ctx.db.query('followUps').collect())[0]);
		// The bill goes, the task closes; a new bill brings a new task at the same revision.
		const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
		await s.owner.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, expectedRevision: order.revision, idempotencyKey: 'discard-r2' });
		await s.refresh(mia);
		await s.bill(mia);
		await s.refresh(mia);
		await s.update(mia, { kind: 'balance' }, null, { type: 'claim' });
		const outcome = { type: 'outcome' as const, outcome: 'reached' as const };
		await expect(s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId: mia, item: { kind: 'balance' }, expected: { taskId: old._id, revision: 1 }, action: outcome }))
			.rejects.toThrow('Someone changed this. Review it again.');
		// Snooze: after today and after when it is due now.
		await s.update(mia, { kind: 'balance' }, 1, { type: 'snooze', until: day(3) });
		await expect(s.update(mia, { kind: 'balance' }, 2, { type: 'snooze', until: day(2) })).rejects.toThrow('after the current due date');
		// A suggestion tapped after a second profile took the same number links nobody.
		const chat = await s.t.run(ctx => ctx.db.insert('conversations', { channel: 'whatsapp', visitorId: 'whatsapp:66812345678', visitorPhone: '66812345678', createdAt: 1, adminSearchText: '' }));
		expect((await s.owner.query(api.pos.customerLinks.conversationCustomer, { conversationId: chat }))?.suggestion?._id).toBe(mia);
		await s.create('Mia (work)', { phone: '+66 81 234 5678' });
		await expect(s.owner.mutation(api.pos.customerLinks.confirmChatSuggestion, { conversationId: chat, customerId: mia })).rejects.toThrow('This match changed');
		expect((await s.t.run(ctx => ctx.db.get(chat)))?.customerId).toBeUndefined();
	});

	it('keeps a balance claim open while a payment is still collecting with nothing left to take', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const orderId = await s.bill(mia);
		await s.refresh(mia);
		await s.update(mia, { kind: 'balance' }, null, { type: 'claim' });
		const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
		await s.t.run(async ctx => {
			const id = await ctx.db.insert('paymentAttempts', {
				orderId, key: 'attempt-zero', fingerprint: 'f', status: 'collecting', owner: 'o', tillId: 'till', ownerRevision: 0, createdAt: 1, updatedAt: 1,
				reviewedRequest: { revision: order.revision, due: 60000, customers: [], vouchers: [], businessDate: today(), settingsRevision: 0 },
				legs: [{ key: 'cash-1', method: 'cash', amount: 60000, state: 'taken' }],
			});
			await ctx.db.patch(orderId, { activeAttemptId: id });
		});
		await s.refresh(mia);
		expect((await s.card(mia))!.items).toEqual([]);
		expect(await s.t.run(async ctx => (await ctx.db.query('followUps').collect())[0])).toMatchObject({ status: 'open', ownerName: 'Mali' });
	});
});
