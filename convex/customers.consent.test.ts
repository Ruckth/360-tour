// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { markCustomerValueStale } from './pos/private/customerValueQueue';
import { chaseRow } from './pos/private/customerChaseQueue';
import { isMonthDay, nextOccasion, occasionRanges } from './shared/customerConsent';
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
	const agree = (customerId: Id<'customers'>, channels: Channel[]) => owner.mutation(api.pos.customerConsent.recordConsent, { customerId, channels, source: 'in_person' });
	const withdraw = (customerId: Id<'customers'>, channel: Channel) => owner.mutation(api.pos.customerConsent.withdrawConsent, { customerId, channel, source: 'guest_message' });
	const consent = (customerId: Id<'customers'>) => owner.query(api.pos.customerConsent.customerConsent, { customerId });
	const events = () => t.run(ctx => ctx.db.query('customerConsents').collect());
	const tasks = (customerId?: Id<'customers'>) => t.run(async ctx => (await ctx.db.query('followUps').collect()).filter(task => task.kind === 'outreach' && (!customerId || task.customerId === customerId)));
	/** The nightly outreach run, to the end of its chain (and the To chase recomputes it queues). */
	const nightly = async () => {
		await t.mutation(internal.pos.customerOutreach.outreachNightly, {});
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	};
	const stay = (ctx: MutationCtx, customerId: Id<'customers'> | undefined, fields: Partial<Doc<'bookings'>> & { checkIn: string; checkOut: string }) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000,
		currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, ...(customerId ? { customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' } } : {}), ...fields,
	});
	/** A computed value row whose last visit was `daysAgo` days ago (366–730: Lapsed). */
	const lastVisit = (ctx: MutationCtx, customerId: Id<'customers'>, daysAgo: number) => ctx.db.insert('customerMetrics', {
		customerId, active: true, stale: false, computedAt: 1, spend: 0, basis: 0, partial: false, otherCurrency: false, tier: 'none', vip: false,
		stays: 1, autoStays: 0, lastStay: day(-daysAgo), quietFrom: day(-daysAgo), visitDays: 0, checkedIn: false, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0,
	});
	return { t, owner, manager, marketer, propertyId, create, agree, withdraw, consent, events, tasks, nightly, stay, lastVisit };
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
			['email', true, 'in_person', 'v1', 'Mali'], ['line', true, 'in_person', 'v1', 'Mali'], ['email', false, 'guest_message', 'v1', 'Mali'], ['email', true, 'in_person', 'v1', 'Mali'],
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
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: old, birthday: '03-14', anniversary: null });
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-old' });
		const events = await s.events();
		expect(events.every(event => event.customerId === kept)).toBe(true);
		expect(events).toHaveLength(4);
		const channels = Object.fromEntries((await s.consent(kept)).channels.map(entry => [entry.channel, entry.granted]));
		expect(channels).toMatchObject({ email: true, line: true, whatsapp: null });
		// Occasions the kept customer didn't have come with the merge.
		expect(await s.owner.query(api.pos.customerConsent.customerOccasions, { customerId: kept })).toEqual({ birthday: '03-14', anniversary: null });
	});
});

describe('occasions', () => {
	it('stores a month and day only, 29 Feb included, and refuses days that never exist', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		const set = (birthday: string | null, anniversary: string | null = null) => s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, birthday, anniversary });
		await set('02-29', '12-31');
		expect(await s.owner.query(api.pos.customerConsent.customerOccasions, { customerId: mia })).toEqual({ birthday: '02-29', anniversary: '12-31' });
		for (const bad of ['02-30', '04-31', '13-01', '00-10', '2-9', '1990-02-01']) await expect(set(bad)).rejects.toThrow('Choose a month and a day that exists.');
		await set(null, null);
		expect(await s.owner.query(api.pos.customerConsent.customerOccasions, { customerId: mia })).toEqual({ birthday: null, anniversary: null });
		// Audited apart from Checkout's customer edits, and without moving the revision they check.
		const history = await s.owner.query(api.settings.recordHistory.list, { entityType: 'customerOccasions', entityId: mia, paginationOpts: { numItems: 10, cursor: null } });
		expect(history.page).toHaveLength(2);
		expect((await s.t.run(ctx => ctx.db.get(mia)))?.revision ?? 0).toBe(0);
	});

	it('finds the next occurrence and the index ranges for a window, across New Year and 29 Feb', () => {
		expect(isMonthDay('02-29')).toBe(true);
		expect(isMonthDay('02-30')).toBe(false);
		expect(nextOccasion('02-29', '2027-02-20')).toBe('2027-02-28');
		expect(nextOccasion('02-29', '2028-02-20')).toBe('2028-02-29');
		expect(nextOccasion('01-05', '2026-12-28')).toBe('2027-01-05');
		expect(occasionRanges('2026-12-25')).toEqual([{ from: '12-25', to: '12-31' }, { from: '01-01', to: '01-08' }]);
		// In a year without 29 Feb, a window ending on 28 Feb includes 29 Feb birthdays.
		expect(occasionRanges('2027-02-14')).toEqual([{ from: '02-14', to: '02-29' }]);
		expect(occasionRanges('2028-02-14')).toEqual([{ from: '02-14', to: '02-28' }]);
	});
});

describe('outreach tasks', () => {
	it('makes a review request once per completed stay, only with consent, for 14 days after check-out', async () => {
		const s = await setup();
		const [mia, ben, cai] = [await s.create('Mia'), await s.create('Ben'), await s.create('Cai')];
		await s.agree(mia, ['email', 'line']);
		await s.agree(cai, ['email']);
		const miaStay = await s.t.run(async ctx => {
			const id = await s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-2) });
			// No consent: no task. Cancelled, in house or long past: not a completed stay in the window.
			await s.stay(ctx, ben, { checkIn: day(-5), checkOut: day(-2) });
			await s.stay(ctx, cai, { checkIn: day(-5), checkOut: day(-2), status: 'cancelled' });
			await s.stay(ctx, cai, { checkIn: day(-2), checkOut: day(1) });
			await s.stay(ctx, cai, { checkIn: day(-30), checkOut: day(-20) });
			return id;
		});
		await s.nightly();
		await s.nightly();
		const made = await s.tasks();
		expect(made).toHaveLength(1);
		expect(made[0]).toMatchObject({ customerId: mia, trigger: 'review_request', sourceKey: `review_request:${miaStay}`, title: 'Pool Villa 04', aboutDate: day(-2), due: today(), outreachUntil: day(12), status: 'open' });
		// It shows in To chase under Outreach, with the channels the guest agreed to.
		const queue = await s.owner.query(api.pos.customerFollowUps.chaseQueue, { filter: 'outreach', today: today(), paginationOpts: { numItems: 20, cursor: null } });
		expect(queue.page.map(row => row.name)).toEqual(['Mia']);
		expect(queue.page[0].item).toMatchObject({ kind: 'outreach', reason: 'Review request · Pool Villa 04', trigger: 'review_request', channels: ['email', 'line'], dueState: 'today' });
		expect((await s.owner.query(api.pos.customerFollowUps.customerChase, { customerId: mia, today: today() }))?.items.map(item => item.kind)).toEqual(['outreach']);
	});

	it('logs an outreach outcome only on a channel with active consent at that moment', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email', 'line']);
		await s.t.run(ctx => s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-1) }));
		await s.nightly();
		const [task] = await s.tasks(mia);
		const log = (revision: number, channel?: Channel) => s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, {
			customerId: mia, item: { kind: 'outreach', followUpId: task._id }, expected: { taskId: task._id, revision }, action: { type: 'outcome', outcome: 'sent', ...(channel ? { channel } : {}) },
		});
		await expect(log(0)).rejects.toThrow('Choose the channel you used.');
		await expect(log(0, 'whatsapp')).rejects.toThrow("hasn't agreed to marketing by WhatsApp");
		await s.withdraw(mia, 'line');
		await expect(log(0, 'line')).rejects.toThrow("hasn't agreed to marketing by LINE");
		expect(await log(0, 'email')).toEqual({ revision: 1 });
		expect((await s.t.run(ctx => ctx.db.get(task._id)))?.lastOutcome).toMatchObject({ kind: 'sent', channel: 'email', by: 'Mali' });
		// "Sent" and a channel are for outreach only.
		await s.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId: mia, title: 'Call back', due: today(), assignToMe: false });
		const manual = (await s.t.run(ctx => ctx.db.query('followUps').collect())).find(row => row.kind === 'manual')!;
		await expect(s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId: mia, item: { kind: 'manual', followUpId: manual._id }, expected: { taskId: manual._id, revision: 0 }, action: { type: 'outcome', outcome: 'sent' } }))
			.rejects.toThrow('Choose what happened.');
		// Outreach can be marked done.
		await s.owner.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId: mia, item: { kind: 'outreach', followUpId: task._id }, expected: { taskId: task._id, revision: 1 }, action: { type: 'done' } });
		const done = await s.t.run(ctx => ctx.db.get(task._id));
		expect(done?.status).toBe('done');
		// Out of the open and expiry index ranges.
		expect([done?.outreachUntil, done?.openDue]).toEqual([undefined, undefined]);
	});

	it('makes a return offer once per lapse (keyed by the last visit), only for Lapsed guests with consent', async () => {
		const s = await setup();
		const [lapsed, drifting, lost, quiet] = [await s.create('Lapsed'), await s.create('Drifting'), await s.create('Lost'), await s.create('Quiet')];
		for (const id of [lapsed, drifting, lost]) await s.agree(id, ['whatsapp']);
		await s.t.run(async ctx => {
			await s.lastVisit(ctx, lapsed, 400);
			await s.lastVisit(ctx, drifting, 200);
			await s.lastVisit(ctx, lost, 800);
			await s.lastVisit(ctx, quiet, 400);
		});
		await s.nightly();
		await s.nightly();
		const made = await s.tasks();
		expect(made.map(task => [task.customerId, task.trigger, task.sourceKey, task.outreachUntil])).toEqual([[lapsed, 'return_offer', `return_offer:${day(-400)}`, day(30)]]);
	});

	it('makes a birthday or anniversary task 14 days ahead, once a year, only with consent', async () => {
		const s = await setup();
		const [mia, ben, cai] = [await s.create('Mia'), await s.create('Ben'), await s.create('Cai')];
		const md = (offset: number) => day(offset).slice(5);
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, birthday: md(10), anniversary: md(14) });
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: ben, birthday: md(3), anniversary: null });
		// Beyond the window: no task yet.
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: cai, birthday: md(20), anniversary: null });
		await s.agree(mia, ['email']);
		await s.agree(cai, ['email']);
		await s.nightly();
		await s.nightly();
		const made = await s.tasks();
		expect(made.map(task => [task.customerId, task.trigger, task.sourceKey, task.outreachUntil]).sort()).toEqual([
			[mia, 'anniversary', `anniversary:${day(14)}`, day(14)], [mia, 'birthday', `birthday:${day(10)}`, day(10)],
		].sort());
	});

	it('closes outreach past its last day, and on a withdrawal only once no consented channel is left', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await s.agree(mia, ['email', 'line']);
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, birthday: day(5).slice(5), anniversary: null });
		await s.nightly();
		const [task] = await s.tasks(mia);
		await s.withdraw(mia, 'email');
		expect((await s.tasks(mia))[0].status).toBe('open');
		await s.withdraw(mia, 'line');
		expect((await s.tasks(mia))[0]).toMatchObject({ _id: task._id, status: 'done', doneBy: 'system' });
		expect((await s.t.run(ctx => chaseRow(ctx, mia)))?.outreachDue).toBeUndefined();
		const history = await s.owner.query(api.settings.recordHistory.list, { entityType: 'customerFollowUp', entityId: task._id, paginationOpts: { numItems: 10, cursor: null } });
		expect(history.page.map(row => row.kind)).toContain('consent_withdrawn');

		// Past its last useful day, the nightly run closes it.
		const ben = await s.create('Ben');
		await s.agree(ben, ['email']);
		await s.t.run(ctx => s.stay(ctx, ben, { checkIn: day(-5), checkOut: day(-1) }));
		await s.nightly();
		const [review] = await s.tasks(ben);
		await s.t.run(ctx => ctx.db.patch(review._id, { outreachUntil: day(-1) }));
		await s.nightly();
		expect((await s.tasks(ben))).toMatchObject([{ status: 'done' }]);
	});

	it('runs in bounded steps: pages of 50, and stops partial at the call limit', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			for (let n = 0; n < 60; n++) {
				const customerId = await ctx.db.insert('customers', { name: `Guest ${n}`, birthday: day(4).slice(5), createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
				await ctx.db.insert('customerConsents', { customerId, channel: 'email', granted: true, source: 'written_form', wording: 'v1', at: 1, by: 'owner@example.com', byName: 'Mali' });
			}
		});
		const steps: string[] = [];
		await s.t.mutation(internal.pos.customerOutreach.outreachNightly, {});
		// Step by step: each call handles one page and schedules the next.
		for (let n = 0; n < 20; n++) {
			const pending = await s.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending' && job.name.includes('outreachStep')));
			if (!pending.length) break;
			const [job] = pending;
			const args = job.args[0] as { step: string };
			steps.push(args.step);
			await s.t.run(ctx => ctx.scheduler.cancel(job._id));
			await s.t.mutation(internal.pos.customerOutreach.outreachStep, job.args[0] as never);
		}
		// Birthdays took two pages of at most 50.
		expect(steps.filter(step => step === 'birthday')).toHaveLength(2);
		expect((await s.tasks()).length).toBe(60);
		const snapshot = await s.marketer.query(api.pos.customerOutreach.audiences, {});
		expect(snapshot?.audiences.find(row => row.audience === 'birthday')).toMatchObject({ any: 60 });
		expect(snapshot?.partial).toBe(false);

		// At the call limit the run finishes, marked partial.
		const snapshotId = await s.t.run(ctx => ctx.db.insert('outreachAudiences', { date: today(), status: 'building', startedAt: Date.now(), partial: false, counts: {} }));
		await s.t.mutation(internal.pos.customerOutreach.outreachStep, { snapshotId, step: 'review', part: 0, cursor: null, calls: 400 });
		expect(await s.t.run(ctx => ctx.db.get(snapshotId))).toMatchObject({ status: 'ready', partial: true });
	});
});

describe('audiences and access', () => {
	it('gives Marketing counts per consented channel only: no names, contacts or ids', async () => {
		const s = await setup();
		const [mia, ben] = [await s.create('Mia Secret'), await s.create('Ben Hidden')];
		await s.owner.mutation(api.pos.customers.updateCustomer, { customerId: mia, expectedRevision: 0, name: 'Mia Secret', phone: '+66 81 111 2222', email: 'mia@example.com' });
		await s.agree(mia, ['email', 'line']);
		await s.agree(ben, ['line']);
		await s.t.run(async ctx => { await s.stay(ctx, mia, { checkIn: day(-5), checkOut: day(-1) }); await s.stay(ctx, ben, { checkIn: day(-6), checkOut: day(-3) }); });
		expect(await s.marketer.query(api.pos.customerOutreach.audiences, {})).toBeNull();
		await s.nightly();
		const result = await s.marketer.query(api.pos.customerOutreach.audiences, {});
		const review = result?.audiences.find(row => row.audience === 'review_request');
		expect(review).toEqual({ audience: 'review_request', any: 2, channels: [{ channel: 'email', count: 1 }, { channel: 'phone', count: 0 }, { channel: 'line', count: 2 }, { channel: 'whatsapp', count: 0 }, { channel: 'messenger', count: 0 }] });
		const text = JSON.stringify(result);
		for (const secret of [mia, ben, 'Mia Secret', 'Ben Hidden', 'mia@example.com', '2222']) expect(text).not.toContain(secret);
		expect(Object.keys(result!).sort()).toEqual(['audiences', 'computedAt', 'date', 'partial']);
		// Staff without a Marketing grant don't get it; Marketing doesn't get Customers' consent or occasions.
		await expect(s.manager.query(api.pos.customerOutreach.audiences, {})).rejects.toThrow();
		await expect(s.marketer.query(api.pos.customerConsent.customerConsent, { customerId: mia })).rejects.toThrow();
		await expect(s.marketer.query(api.pos.customerConsent.customerOccasions, { customerId: mia })).rejects.toThrow();
	});

	it('keeps consent and occasions from branch-scoped staff', async () => {
		const s = await setup();
		const mia = await s.create('Mia');
		await expect(s.manager.query(api.pos.customerConsent.customerConsent, { customerId: mia })).rejects.toThrow();
		await expect(s.manager.query(api.pos.customerConsent.customerOccasions, { customerId: mia })).rejects.toThrow();
		await expect(s.manager.mutation(api.pos.customerConsent.recordConsent, { customerId: mia, channels: ['email'], source: 'in_person' })).rejects.toThrow();
		await expect(s.manager.mutation(api.pos.customerConsent.withdrawConsent, { customerId: mia, channel: 'email', source: 'in_person' })).rejects.toThrow();
		await expect(s.manager.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, birthday: '01-01', anniversary: null })).rejects.toThrow();
		await expect(s.manager.query(api.settings.recordHistory.list, { entityType: 'customerOccasions', entityId: mia, paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow();
		// Checkout's shared customer read never carries them.
		await s.owner.mutation(api.pos.customerConsent.setOccasions, { customerId: mia, birthday: '01-01', anniversary: null });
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
