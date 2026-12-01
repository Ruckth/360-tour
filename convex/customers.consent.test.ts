// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { markCustomerValueStale } from './pos/private/customerValueQueue';
import { chaseRow } from './pos/private/customerChaseQueue';
import { isMonthDay, nextOccasion } from './shared/customerConsent';
import { orderFingerprint, type CheckoutApprovalRequest } from './pos/private/staffApprovalState';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const today = () => resortTodayIso();
const day = (offset: number) => addDays(today(), offset);
type Channel = 'email' | 'phone' | 'line' | 'whatsapp' | 'messenger';

// Scheduled work stays queued unless a test runs it.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner', name: 'Mali' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email: 'marketer@example.com', role: 'marketer' });
	const marketer = t.withIdentity({ emailVerified: true, email: 'marketer@example.com', tokenIdentifier: 'issuer|marketer' });
	await marketer.mutation(api.marketing.access.claimInvite, {});
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'pool-villa', name: 'Pool Villa 04', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const create = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
	const agree = (customerId: Id<'customers'>, channels: Channel[]) => owner.mutation(api.pos.customerConsent.recordConsent, { customerId, channels, source: 'in_person', wording: 'v1' });
	const withdraw = (customerId: Id<'customers'>, channel: Channel) => owner.mutation(api.pos.customerConsent.withdrawConsent, { customerId, channel, source: 'guest_message', wording: 'withdrawal-v1' });
	const consent = (customerId: Id<'customers'>) => owner.query(api.pos.customerConsent.customerConsent, { customerId });
	const events = () => t.run(ctx => ctx.db.query('customerConsents').collect());
	const tasks = (customerId?: Id<'customers'>) => t.run(async ctx => (await ctx.db.query('followUps').collect()).filter(task => task.kind === 'outreach' && (!customerId || task.customerId === customerId)));
	/** Recomputes the customer's To chase row now (what a hook's scheduled recompute does). */
	const refresh = (customerId: Id<'customers'>) => t.mutation(internal.pos.customerFollowUps.refreshChaseOne, { customerId });
	/** The profile card's outreach items. */
	const outreach = async (customerId: Id<'customers'>) => ((await owner.query(api.pos.customerFollowUps.customerChase, { customerId, today: today() }))?.items ?? []).filter(item => item.kind === 'outreach');
	const occasions = (customerId: Id<'customers'>) => owner.query(api.pos.customerConsent.customerOccasions, { customerId });
	const setOccasions = async (customerId: Id<'customers'>, birthday: string | null, anniversary: string | null = null) =>
		owner.mutation(api.pos.customerConsent.setOccasions, { customerId, expectedRevision: (await occasions(customerId))!.revision, birthday, anniversary });
	type Action = { type: 'claim' } | { type: 'snooze'; until: string } | { type: 'done' } | { type: 'outcome'; outcome: 'sent' | 'reached' | 'paid' | 'other'; channel?: Channel; note?: string };
	/** A write on an outreach item, sending the state the card shows now. */
	const act = async (customerId: Id<'customers'>, key: string, action: Action) => {
		const item = (await outreach(customerId)).find(entry => entry.key === key);
		const expected = item?.followUpId && item.revision !== null ? { taskId: item.followUpId, revision: item.revision } : null;
		return owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId, item: { kind: 'outreach', key }, expected, action });
	};
	/** The nightly audiences run, to the end of its chain. */
	const nightly = async () => {
		await t.mutation(internal.pos.customerOutreach.audiencesNightly, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	};
	const stay = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, fields: Partial<Doc<'bookings'>> & { checkIn: string; checkOut: string }) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000,
		currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, ...(customerId ? { customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' } } : {}), ...fields,
	});
	/** A computed value row whose last visit was `daysAgo` days ago (366–730: Lapsed). */
	const lastVisit = async (ctx: MutationCtx, customerId: Id<'customers'>, daysAgo: number, ref = `stay-${customerId}`) => {
		const fields = {
			customerId, active: true, stale: false, computedAt: 1, spend: 0, basis: 0, partial: false, otherCurrency: false, tier: 'none' as const, vip: false,
			stays: 1, autoStays: 0, lastStay: day(-daysAgo), quietFrom: day(-daysAgo), lastVisitRef: ref, visitDays: 0, checkedIn: false, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0,
		};
		// Creating a customer queues its value row; this one stands in for its computed result.
		const row = await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
		if (row) await ctx.db.replace(row._id, fields);
		else await ctx.db.insert('customerMetrics', fields);
	};
	return { t, owner, manager, marketer, branchId, propertyId, create, agree, withdraw, consent, events, tasks, refresh, outreach, occasions, setOccasions, act, nightly, stay, lastVisit };
}

describe('marketing consent', () => {
	it('starts Not asked on every channel, appends events, and takes each channel from its latest one', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		expect((await s.consent(mia)).channels.map(entry => entry.granted)).toEqual([null, null, null, null, null]);
		expect(await s.agree(mia, ['email', 'line'])).toEqual({ changed: 2 });
		// Already agreed: no new event.
		expect(await s.agree(mia, ['email'])).toEqual({ changed: 0 });
		const before = await s.events();
		await s.withdraw(mia, 'email');
		await s.agree(mia, ['email']);
		const after = await s.events();
		expect(after).toHaveLength(4);
		// Append-only: earlier events are unchanged.
		for (const event of before) expect(after.find(row => row._id === event._id)).toEqual(event);
		expect(after.map(row => [row.channel, row.granted, row.source, row.wording, row.byName])).toEqual([
			['email', true, 'in_person', 'v1', 'Mali'], ['line', true, 'in_person', 'v1', 'Mali'], ['email', false, 'guest_message', 'withdrawal-v1', 'Mali'], ['email', true, 'in_person', 'v1', 'Mali'],
		]);
		const card = await s.consent(mia);
		expect(card.channels.find(entry => entry.channel === 'email')).toMatchObject({ granted: true, source: 'in_person', by: 'Mali', wording: 'v1' });
		expect(card.channels.find(entry => entry.channel === 'whatsapp')).toMatchObject({ granted: null, at: null });
		// Newest first.
		expect(card.history.map(row => [row.channel, row.granted])).toEqual([['email', true], ['email', false], ['line', true], ['email', true]]);
		expect(card.wording.version).toBe('v1');
	});

	it('refuses an empty choice, a merged profile, and a grant on an archived one (a withdrawal still records)', async () => {
		const s = await setup();
		const [mia, ben, kept] = [await s.create('Mia'), await s.create('Ben'), await s.create('Kept')];
		await expect(s.agree(mia, [])).rejects.toThrow('Choose at least one channel.');
		// The wording the screen showed must still be the current one.
		await expect(s.owner.mutation(api.pos.customerConsent.recordConsent, { customerId: mia, channels: ['email'], source: 'in_person', wording: 'v0' })).rejects.toThrow('The consent wording changed. Reopen it.');
		await s.agree(ben, ['email']);
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: ben, archived: true, expectedRevision: 0 });
		await expect(s.agree(ben, ['line'])).rejects.toThrow('Restore this customer');
		expect(await s.withdraw(ben, 'email')).toEqual({ changed: 1 });
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: mia, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-mia' });
		await expect(s.agree(mia, ['email'])).rejects.toThrow('merged');
	});

	it('follows a merge to the kept customer, with the latest event per channel winning', async () => {
		const s = await setup();
		const [old, kept] = [await s.create('Old'), await s.create('Kept')];
		await s.agree(kept, ['email']);
		await s.withdraw(kept, 'email');
		await s.agree(old, ['line']);
		// The merged profile's email grant is later than the kept one's withdrawal.
		await s.agree(old, ['email']);
		await s.setOccasions(old, '03-14');
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-old' });
		const events = await s.events();
		expect(events.every(event => event.customerId === kept)).toBe(true);
		expect(events).toHaveLength(4);
		const channels = Object.fromEntries((await s.consent(kept)).channels.map(entry => [entry.channel, entry.granted]));
		expect(channels).toMatchObject({ email: true, line: true, whatsapp: null });
		// Occasions the kept customer didn't have come with the merge.
		expect(await s.occasions(kept)).toMatchObject({ birthday: '03-14', anniversary: null });
	});
});

describe('occasions', () => {
	it('stores a month and day only, 29 Feb included, and refuses days that never exist', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.setOccasions(mia, '02-29', '12-31');
		expect(await s.occasions(mia)).toEqual({ birthday: '02-29', anniversary: '12-31', revision: 1 });
		for (const bad of ['02-30', '04-31', '13-01', '00-10', '2-9', '1990-02-01']) await expect(s.setOccasions(mia, bad)).rejects.toThrow('Choose a month and a day that exists.');
		await s.setOccasions(mia, null, null);
		expect(await s.occasions(mia)).toEqual({ birthday: null, anniversary: null, revision: 2 });
		// Audited apart from Checkout's customer edits, and without moving the revision they check.
		const history = await s.owner.query(api.settings.recordHistory.list, { entityType: 'customerOccasions', entityId: mia, paginationOpts: { numItems: 10, cursor: null } });
		expect(history.page).toHaveLength(2);
		expect((await s.t.run(ctx => ctx.db.get(mia)))?.revision ?? 0).toBe(0);
	});

	it('refuses an edit made from an older form, so two edits never overwrite each other', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, expectedRevision: 0, birthday: '05-01', anniversary: null });
		// A second form opened before that save still holds revision 0.
		await expect(s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, expectedRevision: 0, birthday: '06-01', anniversary: null })).rejects.toThrow('Someone changed this. Review it again.');
		expect(await s.occasions(mia)).toMatchObject({ birthday: '05-01' });
		// A profile edit Checkout shares can't write an old birthday back: it doesn't carry occasions.
		await s.owner.mutation(api.pos.customers.updateCustomer, { customerId: mia, expectedRevision: 0, name: 'Mia Chen' });
		expect(await s.occasions(mia)).toMatchObject({ birthday: '05-01', revision: 1 });
	});

	it("leaves a pending Checkout approval's fingerprint alone when occasions change", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const orderId = await s.t.run(ctx => insertFixture(ctx, 'orders', { customerId: mia, status: 'draft', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 }));
		const payload = { kind: 'discount' } as unknown as CheckoutApprovalRequest['payload'];
		const fingerprint = () => s.t.run(ctx => orderFingerprint(ctx, orderId, payload));
		const before = await fingerprint();
		await s.setOccasions(mia, '05-01', '09-09');
		expect(await fingerprint()).toBe(before);
		// Other customer fields still count, in the existing format.
		await s.t.run(ctx => ctx.db.patch(mia, { notes: 'Changed' }));
		expect(await fingerprint()).not.toBe(before);
	});

	it('finds the next occurrence, 29 Feb falling on 28 Feb in other years', () => {
		expect(isMonthDay('02-29')).toBe(true);
		expect(isMonthDay('02-30')).toBe(false);
		expect(nextOccasion('02-29', '2027-02-20')).toBe('2027-02-28');
		expect(nextOccasion('02-29', '2028-02-20')).toBe('2028-02-29');
		expect(nextOccasion('01-05', '2026-12-28')).toBe('2027-01-05');
	});
});

describe('outreach, worked out from the source records', () => {
	it('shows a review request for a stay completed in the last 14 days, only with consent, until a done key', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		const [recent, old] = await s.t.run(async ctx => [
			await s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-2) }),
			await s.stay(ctx, mia, { checkIn: day(-30), checkOut: day(-20) }),
			await s.stay(ctx, mia, { checkIn: day(-1), checkOut: day(2) }),
			await s.stay(ctx, ben, { checkIn: day(-5), checkOut: day(-2) }),
		]);
		void old;
		await s.refresh(mia);
		await s.refresh(ben);
		// No consent: nothing.
		expect(await s.outreach(mia)).toEqual([]);
		await s.agree(mia, ['email', 'line']);
		await s.refresh(mia);
		const [item] = await s.outreach(mia);
		expect(await s.outreach(mia)).toHaveLength(1);
		expect(item).toMatchObject({ key: `review:${recent}`, reason: 'Review request · Pool Villa 04', trigger: 'review_request', channels: ['email', 'line'], due: day(-2), dueState: 'overdue', until: day(12), followUpId: null, revision: null });
		// The row comes back for the in-house stay's end and this window's end.
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.refreshOn).toBe(day(3));
		const queue = await s.owner.query(api.pos.customerFollowUps.chaseQueue, { filter: 'outreach', today: today(), paginationOpts: { numItems: 20, cursor: null } });
		expect(queue.page.map(row => [row.name, row.item.key])).toEqual([['Mia', `review:${recent}`]]);
		// Done: gone at once, and the key never comes back.
		await s.act(mia, item.key, { type: 'done' });
		expect(await s.outreach(mia)).toEqual([]);
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.outreachDue).toBeUndefined();
		await s.refresh(mia);
		expect(await s.outreach(mia)).toEqual([]);
	});

	it('moves a review request and its staff state with a relinked stay; a done request stays the record', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		for (const id of [mia, ben]) await s.agree(id, ['email']);
		const [first, second] = await s.t.run(async ctx => [await s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-2) }), await s.stay(ctx, mia, { checkIn: day(-9), checkOut: day(-6) })]);
		await s.refresh(mia);
		await s.act(mia, `review:${first}`, { type: 'claim' });
		await s.act(mia, `review:${second}`, { type: 'done' });
		// Both stays were Ben's all along.
		await s.t.run(async ctx => { for (const id of [first, second]) await ctx.db.patch(id, { customerId: ben }); });
		await s.refresh(mia);
		await s.refresh(ben);
		expect(await s.outreach(mia)).toEqual([]);
		const items = await s.outreach(ben);
		expect(items.map(item => [item.key, item.owner])).toEqual([[`review:${first}`, 'Mali']]);
		expect((await s.tasks()).find(task => task.sourceKey === `review:${first}`)?.customerId).toBe(ben);
	});

	it('shows a return offer for the first 30 days of being Lapsed, and drops it when the guest comes back', async () => {
		const s = await setup();
		const [lapsed, late, drifting] = [await s.create('Lapsed'), await s.create('Late'), await s.create('Drifting')];
		for (const id of [lapsed, late, drifting]) await s.agree(id, ['whatsapp']);
		await s.t.run(async ctx => {
			// Lapsed 4 days ago (last visit 370 days ago); lapsed 34 days ago; not lapsed yet (lapses in 6 days).
			await s.lastVisit(ctx, lapsed, 370);
			await s.lastVisit(ctx, late, 400);
			await s.lastVisit(ctx, drifting, 360);
		});
		for (const id of [lapsed, late, drifting]) await s.refresh(id);
		// Addressed as `return`: the record behind the last visit stays on the server.
		expect((await s.outreach(lapsed)).map(item => [item.key, item.due, item.until])).toEqual([['return', day(-4), day(25)]]);
		expect(JSON.stringify(await s.outreach(lapsed))).not.toContain(`stay-${lapsed}`);
		expect(await s.outreach(late)).toEqual([]);
		expect(await s.outreach(drifting)).toEqual([]);
		expect((await s.t.run(ctx => chaseRow(ctx, drifting)))?.refreshOn).toBe(day(6));
		// A stay booked: no longer Lapsed, so no return offer.
		await s.t.run(async ctx => {
			const row = await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', lapsed)).unique();
			await ctx.db.patch(row!._id, { heldIn: day(10), heldOut: day(12) });
		});
		await s.refresh(lapsed);
		expect(await s.outreach(lapsed)).toEqual([]);
	});

	it('follows occasion edits: one item a year, moved by a correction, gone when cleared or done', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email']);
		const md = (offset: number) => day(offset).slice(5);
		await s.setOccasions(mia, md(20));
		await s.refresh(mia);
		expect(await s.outreach(mia)).toEqual([]);
		// Not yet: the row comes back when the 14-day window opens.
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.refreshOn).toBe(day(6));
		await s.setOccasions(mia, md(10));
		await s.refresh(mia);
		const [item] = await s.outreach(mia);
		expect(item).toMatchObject({ key: `occasion:birthday:${day(10).slice(0, 4)}`, trigger: 'birthday', date: day(10), until: day(10) });
		await s.act(mia, item.key, { type: 'claim' });
		// A correction keeps the same item (same year) and its owner; no duplicate.
		await s.setOccasions(mia, md(8));
		await s.refresh(mia);
		expect((await s.outreach(mia)).map(entry => [entry.key, entry.date, entry.owner])).toEqual([[item.key, day(8), 'Mali']]);
		await s.setOccasions(mia, null);
		await s.refresh(mia);
		expect(await s.outreach(mia)).toEqual([]);
		await s.setOccasions(mia, md(8));
		await s.refresh(mia);
		await s.act(mia, item.key, { type: 'done' });
		// Done for this year, even after another correction.
		await s.setOccasions(mia, md(9));
		await s.refresh(mia);
		expect(await s.outreach(mia)).toEqual([]);
	});

	it('logs an outcome only on a channel with active consent now, and snoozes no later than the last useful day', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email', 'line']);
		const stay = await s.t.run(ctx => s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-1) }));
		await s.refresh(mia);
		const key = `review:${stay}`;
		await expect(s.act(mia, key, { type: 'outcome', outcome: 'sent' })).rejects.toThrow('Choose the channel you used.');
		await expect(s.act(mia, key, { type: 'outcome', outcome: 'sent', channel: 'whatsapp' })).rejects.toThrow("hasn't agreed to marketing by WhatsApp");
		await expect(s.act(mia, key, { type: 'outcome', outcome: 'paid', channel: 'email' })).rejects.toThrow('Choose what happened.');
		await s.withdraw(mia, 'line');
		// Refused at once, before any recompute.
		await expect(s.act(mia, key, { type: 'outcome', outcome: 'sent', channel: 'line' })).rejects.toThrow("hasn't agreed to marketing by LINE");
		expect(await s.act(mia, key, { type: 'outcome', outcome: 'sent', channel: 'email' })).toEqual({ revision: 1 });
		expect((await s.tasks(mia))[0].lastOutcome).toMatchObject({ kind: 'sent', channel: 'email', by: 'Mali' });
		// The review window ends 13 days from now.
		await expect(s.act(mia, key, { type: 'snooze', until: day(14) })).rejects.toThrow("isn't useful after that");
		expect(await s.act(mia, key, { type: 'snooze', until: day(13) })).toEqual({ revision: 2 });
		// "Sent" and a channel are for outreach only.
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: mia, title: 'Call back', due: today(), assignToMe: false });
		const manual = (await s.t.run(ctx => ctx.db.query('followUps').collect())).find(row => row.kind === 'manual')!;
		await expect(s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId: mia, item: { kind: 'manual', followUpId: manual._id }, expected: { taskId: manual._id, revision: 0 }, action: { type: 'outcome', outcome: 'sent' } }))
			.rejects.toThrow('Choose what happened.');
	});

	it('leaves nothing actionable after a withdrawal, however many open items there were (25+)', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email']);
		const stays = await s.t.run(async ctx => {
			const ids = [];
			for (let n = 0; n < 26; n++) ids.push(await s.stay(ctx, mia, { checkIn: day(-3 - n % 10), checkOut: day(-2 - n % 10) }));
			// Staff state on every stay's review request, as if each had been claimed.
			for (const id of ids) await ctx.db.insert('followUps', { customerId: mia, kind: 'outreach', trigger: 'review_request', sourceKey: `review:${id}`, aboutDate: day(-2), outreachUntil: day(12), status: 'open', ownerEmail: 'owner@example.com', ownerName: 'Mali', revision: 1, createdAt: 1, createdBy: 'owner@example.com' });
			return ids;
		});
		await s.refresh(mia);
		expect((await s.outreach(mia)).length).toBeGreaterThan(0);
		await s.withdraw(mia, 'email');
		// Gone from the card and the queue at once, before the recompute runs.
		expect(await s.outreach(mia)).toEqual([]);
		expect((await s.owner.query(api.pos.customerFollowUps.chaseQueue, { filter: 'outreach', today: today(), paginationOpts: { numItems: 20, cursor: null } })).page).toEqual([]);
		for (const id of stays) {
			await expect(s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId: mia, item: { kind: 'outreach', key: `review:${id}` }, expected: null, action: { type: 'outcome', outcome: 'sent', channel: 'email' } }))
				.rejects.toThrow("hasn't agreed to marketing on any channel now");
		}
	});

	it.each([
		{ consentCount: 75, credit: false, nextStage: null },
		{ consentCount: 76, credit: false, nextStage: 'consent' },
		{ consentCount: 75, credit: true, nextStage: 'credit' },
	])('shares a 100-row merge budget between orders, $consentCount consents, and credit ($credit)', async ({ consentCount, credit, nextStage }) => {
		const s = await setup();
		const sourceId = await s.create('Old');
		const destinationId = await s.create('Kept');
		await s.agree(sourceId, ['email']);
		if (credit) await s.owner.mutation(api.pos.customerCredit.adjustCredit, {
			customerId: sourceId, branchId: s.branchId, change: 'add', amount: 100, reasonCode: 'serviceRecovery', reasonText: 'Delayed service', clientKey: 'merge-credit',
		});
		await s.t.run(async ctx => {
			for (let i = 0; i < 25; i++) await insertFixture(ctx, 'orders', {
				customerId: sourceId, status: 'draft', hasItems: true, itemCount: 1, total: 100, currency: 'THB',
				revision: 1, createdBy: 'owner@example.com', createdAt: i, updatedAt: i,
			});
			const event = (await ctx.db.query('customerConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', sourceId)).first())!;
			const { customerId, channel, granted, source, wording, by, byName } = event;
			for (let i = 1; i < consentCount; i++) await ctx.db.insert('customerConsents', { customerId, channel, granted, source, wording, by, byName, at: event.at + i });
		});
		await s.owner.mutation(api.pos.customers.mergeCustomers, {
			sourceId, destinationId, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-consent-stage',
		});
		const job = await s.t.run(async ctx => (await ctx.db.query('customerMergeJobs')
			.withIndex('by_sourceId', q => q.eq('sourceId', sourceId)).unique())!);
		expect(job.movedOrders).toBe(25);
		expect((await s.events()).filter(row => row.customerId === destinationId)).toHaveLength(75);
		if (nextStage) {
			expect(job).toMatchObject({ status: 'running', stage: nextStage });
			await s.owner.mutation(api.pos.customers.resumeCustomerMerge, { sourceId });
			expect(await s.t.run(ctx => ctx.db.get(job._id))).toMatchObject({ status: 'completed', movedOrders: 25 });
		} else {
			expect(job.status).toBe('completed');
		}
		if (credit) expect(await s.t.run(ctx => ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId',
			q => q.eq('customerId', destinationId).eq('source.kind', 'credit')).first())).toBeTruthy();
		expect((await s.events()).filter(row => row.customerId === destinationId)).toHaveLength(consentCount);
	});

	it('holds outreach while a merge into the customer runs, then works it out against the final consent', async () => {
		const s = await setup();
		const [kept, old] = [await s.create('Kept'), await s.create('Old')];
		await s.agree(kept, ['email']);
		const stay = await s.t.run(ctx => s.stay(ctx, kept, { checkIn: day(-5), checkOut: day(-1) }));
		const jobId = await s.t.run(ctx => ctx.db.insert('customerMergeJobs', {
			sourceId: old, destinationId: kept, reason: 'Same guest', actor: 'owner@example.com', status: 'running', movedOrders: 0, movedBookings: 0, createdAt: 1, updatedAt: 1,
			before: { sourceId: old, destinationId: kept, source: { name: 'Old' }, destination: { name: 'Kept' } },
		}));
		await s.refresh(kept);
		expect(await s.outreach(kept)).toEqual([]);
		await expect(s.act(kept, `review:${stay}`, { type: 'claim' })).rejects.toThrow('A merge into this customer is still running.');
		await s.t.run(ctx => ctx.db.patch(jobId, { status: 'completed' }));
		await s.refresh(kept);
		expect((await s.outreach(kept)).map(item => item.key)).toEqual([`review:${stay}`]);
	});

	it('refuses branch staff one way whether the profile holds stays, consent or occasions', async () => {
		const s = await setup();
		const [mia, kept, ben, cai, dee] = [await s.create('Mia'), await s.create('Kept'), await s.create('Ben'), await s.create('Cai'), await s.create('Dee')];
		await s.agree(mia, ['email']);
		await s.setOccasions(ben, '01-02');
		await s.t.run(ctx => s.stay(ctx, cai, { checkIn: day(-5), checkOut: day(-2) }));
		const revision = async (id: Id<'customers'>) => (await s.t.run(ctx => ctx.db.get(id)))?.revision ?? 0;
		const merge = async (sourceId: Id<'customers'>) => s.manager.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId: kept, sourceRevision: await revision(sourceId), destinationRevision: await revision(kept), reason: 'Same guest', idempotencyKey: `merge-${sourceId}` });
		const refusals = [];
		for (const sourceId of [mia, ben, cai]) refusals.push(await merge(sourceId).then(() => 'merged', (error: Error) => error.message));
		// The same words for all three: nothing tells branch staff which kind the profile holds.
		expect(new Set(refusals.map(message => message.replace(/^.*?(This merge)/s, '$1').split('\n')[0])).size).toBe(1);
		for (const message of refusals) expect(message).toContain('This merge needs an owner.');
		// A profile with none of them merges as before.
		await merge(dee);
		// Company-wide staff with Customers merge it.
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: mia, destinationId: kept, sourceRevision: await revision(mia), destinationRevision: await revision(kept), reason: 'Same guest', idempotencyKey: 'merge-mia-owner' });
		await expect(s.manager.mutation(api.pos.customers.resumeCustomerMerge, { sourceId: ben })).rejects.toThrow();
	});

	it('comes back the day after a booked check-out, for the next stay and one arriving today', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		for (const id of [mia, ben]) await s.agree(id, ['email']);
		await s.t.run(async ctx => {
			await s.stay(ctx, mia, { checkIn: day(3), checkOut: day(6) });
			await s.stay(ctx, mia, { checkIn: day(20), checkOut: day(22) });
			await s.stay(ctx, ben, { checkIn: day(0), checkOut: day(2) });
		});
		await s.refresh(mia);
		await s.refresh(ben);
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.refreshOn).toBe(day(7));
		expect((await s.t.run(ctx => chaseRow(ctx, ben)))?.refreshOn).toBe(day(3));
	});

	it('lists every eligible review (no cap): 7 recent stays and 2 occasions', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email']);
		await s.t.run(async ctx => { for (let n = 0; n < 7; n++) await s.stay(ctx, mia, { checkIn: day(-3 - n), checkOut: day(-2 - n) }); });
		await s.setOccasions(mia, day(5).slice(5), day(9).slice(5));
		await s.refresh(mia);
		const items = await s.outreach(mia);
		expect(items.filter(item => item.trigger === 'review_request')).toHaveLength(7);
		expect(items.filter(item => item.trigger === 'birthday' || item.trigger === 'anniversary')).toHaveLength(2);
	});

	it("moves a corrected occasion's deadline instead of expiring it on the old date, and keeps a snooze within it", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email']);
		const md = (offset: number) => day(offset).slice(5);
		await s.setOccasions(mia, md(2));
		await s.refresh(mia);
		const [item] = await s.outreach(mia);
		await s.act(mia, item.key, { type: 'claim' });
		// As if 2 March had passed: the task still carries that deadline when the date is corrected to 8 March.
		const [task] = await s.tasks(mia);
		await s.t.run(ctx => ctx.db.patch(task._id, { outreachUntil: day(-1) }));
		await s.setOccasions(mia, md(8));
		await s.refresh(mia);
		expect(await s.t.run(ctx => ctx.db.get(task._id))).toMatchObject({ status: 'open', outreachUntil: day(8) });
		expect((await s.outreach(mia)).map(entry => [entry.key, entry.until, entry.owner])).toEqual([[item.key, day(8), 'Mali']]);
		// Corrected earlier than a snooze: the snooze is brought back to the new last day.
		await s.act(mia, item.key, { type: 'snooze', until: day(7) });
		await s.setOccasions(mia, md(4));
		await s.refresh(mia);
		expect(await s.t.run(ctx => ctx.db.get(task._id))).toMatchObject({ status: 'snoozed', snoozeUntil: day(4), outreachUntil: day(4) });
	});

	it('keeps a key done when a merge brings an open task for it, with both histories', async () => {
		const s = await setup();
		const [old, kept] = [await s.create('Old'), await s.create('Kept')];
		const birthday = day(5).slice(5);
		for (const id of [old, kept]) { await s.agree(id, ['email']); await s.setOccasions(id, birthday); await s.refresh(id); }
		const key = (await s.outreach(old))[0].key;
		await s.act(old, key, { type: 'done' });
		await s.act(kept, key, { type: 'claim' });
		const revision = async (id: Id<'customers'>) => (await s.t.run(ctx => ctx.db.get(id)))?.revision ?? 0;
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: await revision(old), destinationRevision: await revision(kept), reason: 'Same guest', idempotencyKey: 'merge-done-key' });
		await s.refresh(kept);
		expect(await s.outreach(kept)).toEqual([]);
		const tasks = await s.tasks(kept);
		expect(tasks).toHaveLength(2);
		for (const task of tasks) {
			const history = await s.owner.query(api.settings.recordHistory.list, { entityType: 'customerFollowUp', entityId: task._id, paginationOpts: { numItems: 10, cursor: null } });
			expect(history.page.length).toBeGreaterThan(0);
		}
	});

	it("keeps a return offer when the last stay's dates are corrected, and refuses its outcome while visits are being recomputed", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email']);
		await s.t.run(ctx => s.lastVisit(ctx, mia, 370, 'stay-a'));
		await s.refresh(mia);
		await s.act(mia, 'return', { type: 'claim' });
		// The stay's check-out corrected two days earlier: same record, same offer, same owner.
		await s.t.run(ctx => s.lastVisit(ctx, mia, 372, 'stay-a'));
		await s.refresh(mia);
		expect((await s.outreach(mia)).map(item => [item.key, item.owner])).toEqual([['return', 'Mali']]);
		expect((await s.tasks(mia)).map(task => task.sourceKey)).toEqual(['return:stay-a']);
		await s.t.run(async ctx => { const row = await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', mia)).unique(); await ctx.db.patch(row!._id, { stale: true }); });
		await expect(s.act(mia, 'return', { type: 'outcome', outcome: 'sent', channel: 'email' })).rejects.toThrow("visits are being updated");
	});

	it('requeues To chase when a value recompute changes the last visit', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.refresh(mia);
		await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: mia });
		await s.refresh(mia);
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.stale).toBe(false);
		await s.t.run(ctx => s.stay(ctx, mia, { checkIn: day(-9), checkOut: day(-6) }));
		await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: mia });
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.stale).toBe(true);
	});

	it("keeps outreach out of Today's due-now count", async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email']);
		await s.t.run(ctx => s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-1) }));
		await s.refresh(mia);
		expect(await s.outreach(mia)).toHaveLength(1);
		expect(await s.owner.query(api.pos.customerFollowUps.chaseDueCount, { today: today() })).toEqual({ count: 0, more: false });
		const dueNow = () => s.owner.query(api.pos.customerFollowUps.chaseQueue, { filter: 'dueNow', today: today(), paginationOpts: { numItems: 20, cursor: null } });
		// The view Today links to lists what it counts: nothing yet.
		expect((await dueNow()).page).toEqual([]);
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: mia, title: 'Call back', due: today(), assignToMe: false });
		// A follow-up due later isn't due now.
		const ben = await s.create('Ben');
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: ben, title: 'Send photos', due: day(3), assignToMe: false });
		expect(await s.owner.query(api.pos.customerFollowUps.chaseDueCount, { today: today() })).toEqual({ count: 1, more: false });
		const listed = (await dueNow()).page;
		expect(listed.map(row => [row.name, row.item.kind, row.item.reason])).toEqual([['Mia', 'manual', 'Call back']]);
	});

	it("records a refusal on a channel never asked, so a merge bringing an older grant can't make it Agreed", async () => {
		const s = await setup();
		const [old, kept] = [await s.create('Old'), await s.create('Kept')];
		await s.agree(old, ['email']);
		// The kept profile's guest said no to email (never asked before).
		expect(await s.withdraw(kept, 'email')).toEqual({ changed: 1 });
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-refusal' });
		expect((await s.consent(kept)).channels.find(entry => entry.channel === 'email')).toMatchObject({ granted: false, wording: 'withdrawal-v1' });
	});

	it('always records a withdrawal, so a newer grant a merge brings later cannot outrank it', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		expect(await s.withdraw(mia, 'email')).toEqual({ changed: 1 });
		expect(await s.withdraw(mia, 'email')).toEqual({ changed: 1 });
		expect((await s.events()).map(event => [event.granted, event.wording])).toEqual([[false, 'withdrawal-v1'], [false, 'withdrawal-v1']]);
		await expect(s.owner.mutation(api.pos.customerConsent.withdrawConsent, { customerId: mia, channel: 'email', source: 'in_person', wording: 'v1' })).rejects.toThrow('The consent wording changed. Reopen it.');
	});
});

describe('audiences and access', () => {
	/** A computed To chase row with outreach due and the channels agreed. */
	const row = (ctx: MutationCtx, customerId: Id<'customers'>, triggers: ('review_request' | 'birthday')[], channels: Channel[], expiring = false) => ctx.db.insert('customerChase', {
		customerId, active: true, stale: false, computedAt: 1, partial: false, balance: 0, bills: 0, expiring: expiring ? 1 : 0, followUps: 0, channels,
		outreachItems: triggers.map((trigger, n) => ({ key: `${trigger}:${n}`, trigger, aboutDate: day(0), from: day(0), until: day(5) })),
		outreachOpen: triggers.length ? triggers.map(trigger => ({ trigger, due: day(0) })) : undefined,
		outreachDue: triggers.length ? day(0) : undefined, ...(expiring ? { expiringFrom: day(3), expiringDue: day(3) } : {}),
	});

	it('counts each customer once per audience and channel, from the To chase rows, with no names or ids', async () => {
		const s = await setup();
		const ids = await s.t.run(async ctx => {
			const made = [];
			for (let n = 0; n < 7; n++) made.push(await ctx.db.insert('customers', { name: `Secret ${n}`, email: `guest${n}@example.com`, createdBy: 'x', createdAt: 1, updatedAt: 1 }));
			// A group lead with two villas: one customer in the review audience.
			for (const [n, id] of made.entries()) await row(ctx, id, n < 6 ? ['review_request', 'review_request'] : ['birthday'], n < 5 ? ['email', 'line'] : ['line'], n === 0);
			return made;
		});
		expect(await s.marketer.query(api.pos.customerOutreach.audiences, {})).toBeNull();
		await s.nightly();
		const result = (await s.marketer.query(api.pos.customerOutreach.audiences, {}))!;
		const byAudience = Object.fromEntries(result.audiences.map(entry => [entry.audience, entry]));
		expect(byAudience.review_request.any).toEqual({ kind: 'count', value: 6 });
		expect(byAudience.review_request.channels.find(cell => cell.channel === 'email')?.count).toEqual({ kind: 'count', value: 5 });
		expect(byAudience.review_request.channels.find(cell => cell.channel === 'line')?.count).toEqual({ kind: 'count', value: 6 });
		expect(byAudience.review_request.channels.find(cell => cell.channel === 'whatsapp')?.count).toEqual({ kind: 'count', value: 0 });
		// Fewer than 5: never an exact small count, and no total beside it.
		expect(byAudience.birthday.channels.find(cell => cell.channel === 'line')?.count).toEqual({ kind: 'fewer' });
		expect(byAudience.birthday.any).toEqual({ kind: 'withheld' });
		expect(byAudience.expiring.any).toEqual({ kind: 'withheld' });
		const text = JSON.stringify(result);
		for (const secret of [...ids, 'Secret', 'example.com']) expect(text).not.toContain(secret);
		expect(Object.keys(result).sort()).toEqual(['audiences', 'computedAt', 'date', 'partial']);
	});

	it('counts outreach not done and due on the snapshot date, in step with staff state', async () => {
		const s = await setup();
		const [mia, ben, cai] = [await s.create('Mia'), await s.create('Ben'), await s.create('Cai')];
		for (const id of [mia, ben, cai]) {
			await s.agree(id, ['email']);
			await s.t.run(ctx => s.stay(ctx, id, { checkIn: day(-5), checkOut: day(-1) }));
			await s.refresh(id);
		}
		// Ben's is done, Cai's snoozed past tonight: only Mia's counts.
		await s.act(ben, (await s.outreach(ben))[0].key, { type: 'done' });
		await s.act(cai, (await s.outreach(cai))[0].key, { type: 'snooze', until: day(3) });
		await s.nightly();
		const counts = (await s.t.run(ctx => ctx.db.query('outreachAudiences').collect()))[0].counts;
		expect(counts.review_request).toMatchObject({ any: 1, email: 1 });
	});

	it('withholds a total whenever one of its channel counts is under 5', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			for (let n = 0; n < 8; n++) await row(ctx, await ctx.db.insert('customers', { name: `G${n}`, createdBy: 'x', createdAt: 1, updatedAt: 1 }), ['review_request'], n < 2 ? ['whatsapp'] : ['email']);
		});
		await s.nightly();
		const review = (await s.marketer.query(api.pos.customerOutreach.audiences, {}))!.audiences.find(entry => entry.audience === 'review_request')!;
		expect(review.channels.find(cell => cell.channel === 'email')?.count).toEqual({ kind: 'count', value: 6 });
		expect(review.channels.find(cell => cell.channel === 'whatsapp')?.count).toEqual({ kind: 'fewer' });
		expect(review.any).toEqual({ kind: 'withheld' });
	});

	it('pages in bounded calls, keeps its place on the snapshot, and stops a stage partial at its call limit', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			for (let n = 0; n < 150; n++) await row(ctx, await ctx.db.insert('customers', { name: `G${n}`, createdBy: 'x', createdAt: 1, updatedAt: 1 }), ['review_request'], ['email']);
		});
		await s.t.mutation(internal.pos.customerOutreach.audiencesNightly, {});
		const snapshot = async () => (await s.t.run(ctx => ctx.db.query('outreachAudiences').collect()))[0];
		const step = async () => {
			const [job] = await s.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(entry => entry.state.kind === 'pending'));
			await s.t.run(ctx => ctx.scheduler.cancel(job._id));
			await s.t.mutation(internal.pos.customerOutreach.audiencesStep, job.args[0] as { snapshotId: Id<'outreachAudiences'> });
		};
		await step();
		// One page of 100 rows in customer order counted; the cursor is kept on the snapshot.
		expect(await snapshot()).toMatchObject({ status: 'building', stage: 'rows', stageCalls: 1 });
		expect((await snapshot()).cursor).toBeTruthy();
		expect((await snapshot()).counts.review_request.email).toBe(100);
		await step();
		expect(await snapshot()).toMatchObject({ status: 'ready', partial: false });
		expect((await snapshot()).counts.review_request.email).toBe(150);
		// A stage that used its calls moves on, and the snapshot says it may be low.
		const id = await s.t.run(ctx => ctx.db.insert('outreachAudiences', { date: day(1), status: 'building', startedAt: 1, partial: false, counts: {}, stage: 'rows', cursor: null, stageCalls: 200 }));
		await s.t.mutation(internal.pos.customerOutreach.audiencesStep, { snapshotId: id });
		expect(await s.t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'ready', partial: true });
	});

	it('keeps audiences from staff without Marketing, and consent from Marketing', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await expect(s.manager.query(api.pos.customerOutreach.audiences, {})).rejects.toThrow();
		await expect(s.marketer.query(api.pos.customerConsent.customerConsent, { customerId: mia })).rejects.toThrow();
		await expect(s.marketer.query(api.pos.customerConsent.customerOccasions, { customerId: mia })).rejects.toThrow();
	});

	it('keeps consent and occasions from branch-scoped staff', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await expect(s.manager.query(api.pos.customerConsent.customerConsent, { customerId: mia })).rejects.toThrow();
		await expect(s.manager.query(api.pos.customerConsent.customerOccasions, { customerId: mia })).rejects.toThrow();
		await expect(s.manager.mutation(api.pos.customerConsent.recordConsent, { customerId: mia, channels: ['email'], source: 'in_person', wording: 'v1' })).rejects.toThrow();
		await expect(s.manager.mutation(api.pos.customerConsent.withdrawConsent, { customerId: mia, channel: 'email', source: 'in_person', wording: 'withdrawal-v1' })).rejects.toThrow();
		await expect(s.manager.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, expectedRevision: 0, birthday: '01-01', anniversary: null })).rejects.toThrow();
		await expect(s.manager.query(api.settings.recordHistory.list, { entityType: 'customerOccasions', entityId: mia, paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow();
		// Checkout's shared customer read never carries them.
		await s.setOccasions(mia, '01-01');
		const shared = await s.owner.query(api.pos.customers.getCustomer, { customerId: mia });
		expect(JSON.stringify(shared)).not.toContain('01-01');
	});
});

describe('4a leftovers', () => {
	it('leaves To chase alone when the value operator job marks rows without scheduling', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.t.run(async ctx => { const row = await chaseRow(ctx, mia); if (row) await ctx.db.delete(row._id); });
		await s.t.run(ctx => markCustomerValueStale(ctx, [mia], false));
		expect(await s.t.run(ctx => chaseRow(ctx, mia))).toBeNull();
		await s.t.run(ctx => markCustomerValueStale(ctx, [mia]));
		expect(await s.t.run(ctx => chaseRow(ctx, mia))).toMatchObject({ stale: true });
	});

	it("doesn't claim a row a hook marked moments ago; claims it once 10 s have passed, and unscheduled marks at once", async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia'), await s.create('Ben')];
		await s.t.run(async ctx => {
			for (const id of [mia, ben]) { const row = await chaseRow(ctx, id); await ctx.db.patch(row!._id, { stale: false, computedAt: 5 }); }
			await ctx.db.patch((await chaseRow(ctx, mia))!._id, { stale: true, staleAt: Date.now() });
		});
		expect(await s.t.mutation(internal.pos.customerFollowUps.refreshChaseNext, {})).toEqual({ refreshed: false });
		await s.t.run(async ctx => ctx.db.patch((await chaseRow(ctx, mia))!._id, { staleAt: Date.now() - 11_000 }));
		expect(await s.t.mutation(internal.pos.customerFollowUps.refreshChaseNext, {})).toEqual({ refreshed: true });
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.stale).toBe(false);
		// The operator job's marks (staleAt 0) are the chain's straight away.
		await s.t.mutation(internal.pos.customerFollowUps.writeChaseRows, { cursor: null });
		expect((await s.t.run(ctx => chaseRow(ctx, ben)))).toMatchObject({ stale: true, staleAt: 0 });
	});

	it('skips rows a hook marked moments ago on the refresh-date and rolling paths too, and comes back when they can be claimed', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.t.run(async ctx => ctx.db.patch((await chaseRow(ctx, mia))!._id, { stale: true, staleAt: Date.now(), refreshOn: day(-1), computedAt: 5 }));
		expect(await s.t.mutation(internal.pos.customerFollowUps.refreshChaseNext, { rolling: 5, before: Date.now() })).toEqual({ refreshed: false });
		// The chain is scheduled again for when the row can be claimed.
		const pending = await s.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending' && job.name.includes('refreshChaseNext')));
		expect(pending).toHaveLength(1);
		expect(pending[0].scheduledTime - Date.now()).toBeGreaterThan(9_000);
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.stale).toBe(true);
	});

	it('filters review choices to one villa', async () => {
		const s = await setup();
		const other = await s.t.run(ctx => ctx.db.insert('properties', {
			slug: 'garden', name: 'Garden Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}));
		await s.t.run(async ctx => {
			for (const [propertyId, n] of [[s.propertyId, 1], [other, 2], [s.propertyId, 3]] as const) {
				await ctx.db.insert('reviews', { propertyId, authorName: `Guest ${n}`, authorCity: '', authorCountry: '', authorAvatarUrl: '', rating: 5, title: `Review ${n}`, body: '', date: `2026-10-0${n}`, verified: true });
			}
		});
		const all = await s.owner.query(api.pos.customerLinks.reviewChoices, { cursor: null });
		expect(all.page.map(row => row.title)).toEqual(['Review 3', 'Review 2', 'Review 1']);
		expect(all.villas.map(villa => villa.name)).toEqual(['Garden Villa', 'Pool Villa 04']);
		const pool = await s.owner.query(api.pos.customerLinks.reviewChoices, { cursor: null, propertyId: s.propertyId });
		expect(pool.page.map(row => row.title)).toEqual(['Review 3', 'Review 1']);
	});
});
