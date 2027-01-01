// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { TransactionMetricsTracker } from 'convex-test/dist/transactionMetrics.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { addDays } from './shared/dates';
import { loyaltyRuleError, pointsFor } from './shared/loyalty';
import { markCustomerValueStale, schedulePointsSource } from './pos/model';
import { scheduleCustomerPoints } from './pos/private/loyaltyQueue';
import { writeBooking } from './bookings/private/money';
import { recordAppointmentChange } from './services/private/appointmentChanges';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const today = () => resortTodayIso();
const day = (offset: number) => addDays(today(), offset);
const RULE = { points: 1, perAmount: 10_000 }; // 1 point per ฿100

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('points rules', () => {
	it('awards an inferred stay only to a guest with matching email and name, or one confirmed by staff', async () => {
		const { t, customer, stay, programSince, sourceChanged, consistent } = await setup();
		const id = await customer('Nicha Sutham', 'nicha@example.com');
		await programSince(10);
		const booking = await stay(id, day(-4), day(-2));
		const key = `stay:${booking}`;
		await t.run(ctx => ctx.db.patch(booking, { customerLink: { source: 'auto', by: 'system', at: 1 }, guestEmail: 'nicha@example.com', guestName: 'Another guest' }));
		await sourceChanged(key);
		expect(await consistent(id)).toBe(0);
		await t.run(ctx => ctx.db.patch(booking, { guestName: 'Nicha Sutham' }));
		await sourceChanged(key);
		expect(await consistent(id)).toBeGreaterThan(0);
		await t.run(ctx => ctx.db.patch(booking, { guestEmail: undefined, guestEmailNormalized: undefined }));
		await sourceChanged(key);
		expect(await consistent(id)).toBe(0);
		await t.run(ctx => ctx.db.patch(booking, { customerLink: { source: 'staff', by: 'reception', at: 2 } }));
		await sourceChanged(key);
		expect(await consistent(id)).toBeGreaterThan(0);
	});

	it('awards whole steps of THB only and validates the rule', () => {
		expect(pointsFor(1_234_500, 'THB', RULE)).toBe(123);
		expect(pointsFor(9_999, 'THB', RULE)).toBe(0);
		expect(pointsFor(1_000_000, 'USD', RULE)).toBe(0);
		expect(pointsFor(-500, 'THB', RULE)).toBe(0);
		expect(loyaltyRuleError(RULE)).toBeNull();
		expect(loyaltyRuleError({ points: 0, perAmount: 10_000 })).toMatch(/whole points/);
		expect(loyaltyRuleError({ points: 1.5, perAmount: 10_000 })).toMatch(/whole points/);
		expect(loyaltyRuleError({ points: 1, perAmount: 50 })).toMatch(/at least ฿1/);
	});

});

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner', name: 'Mali' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'hill-villa', name: 'Hill Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const ids = await t.run(async ctx => ({
		serviceId: await ctx.db.insert('services', { slug: 'spa', name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 250_000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 }),
		staffId: await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 }),
	}));
	const customer = (name: string, email: string) => t.run(ctx => ctx.db.insert('customers', { name, email, emailNormalized: email, revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1 }));
	const stay = (customerId: Id<'customers'>, checkIn: string, checkOut: string, extra: { total?: number; currency?: string; status?: 'confirmed' | 'cancelled' } = {}) => t.run((ctx: MutationCtx) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 2, subtotal: extra.total ?? 1_234_500, discountAmount: 0, total: extra.total ?? 1_234_500,
		currency: extra.currency ?? 'THB', paymentStatus: 'paid', status: extra.status ?? 'confirmed', createdAt: 0, checkIn, checkOut,
		customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' },
	}));
	const service = (customerId: Id<'customers'>, end: number) => t.run((ctx: MutationCtx) => insertFixture(ctx, 'appointments', {
		...ids, attendeeId: customerId, start: end - 3_600_000, end, blockedUntil: end, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'completed',
		paymentStatus: 'paid', price: 250_000, currency: 'THB', confirmationCode: `APPT-${end}`, accessToken: 'test-only', createdAt: 1,
	}));
	/** A programme switched on `daysAgo` days ago (the owner endpoint always starts it now). */
	const programSince = (daysAgo: number, status: 'on' | 'off' = 'on') => t.run(async ctx => {
		const at = Date.now() - daysAgo * 86_400_000;
		const row = await ctx.db.query('loyaltyProgram').first();
		const fields = { key: 'default' as const, status, rule: RULE, activeFrom: at, activeFromDate: resortTodayIso(at), revision: (row?.revision ?? 0) + 1, updatedAt: at, updatedBy: 'owner@example.com' };
		if (row) await ctx.db.replace(row._id, fields);
		else await ctx.db.insert('loyaltyProgram', fields);
	});
	/** The nightly pass, or with `hourly` the short one. */
	const sweep = async (hourly = false) => {
		await t.mutation(internal.pos.loyalty.sweep, { phase: 'stays', cursor: null, ...(hourly ? {} : { full: true }) });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	};
	const ledger = (customerId: Id<'customers'>) => t.run(async ctx => ({
		entries: await ctx.db.query('pointsEntries').withIndex('by_customerId_and_at', q => q.eq('customerId', customerId)).collect(),
		account: await ctx.db.query('pointsAccounts').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique(),
	}));
	const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
	const customerChanged = async (...ids: Id<'customers'>[]) => {
		await t.run(ctx => scheduleCustomerPoints(ctx, ids));
		await drain();
	};
	const sourceChanged = async (...keys: string[]) => {
		await t.run(async ctx => {
			for (const key of keys) await schedulePointsSource(ctx, key);
		});
		await drain();
	};
	const expireNow = async (customerId: Id<'customers'>) => {
		await t.run(async ctx => {
			const account = (await ctx.db.query('pointsAccounts').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique())!;
			await ctx.db.patch(account._id, { expiresOn: day(-1) });
		});
		await t.mutation(internal.pos.loyalty.sweep, { phase: 'expiry', cursor: null });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	};
	/** The balance always equals the entries, and no account ever goes below zero. */
	const consistent = async (customerId: Id<'customers'>) => {
		const { entries, account } = await ledger(customerId);
		expect(entries.reduce((sum, entry) => sum + entry.points, 0)).toBe(account?.balance ?? 0);
		expect(account?.balance ?? 0).toBeGreaterThanOrEqual(0);
		return account?.balance ?? 0;
	};
	return { t, owner, manager, customer, stay, service, programSince, sweep, ledger, drain, customerChanged, sourceChanged, expireNow, consistent };
}

describe('points lifecycle', () => {
	it('lets only the settings capability configure the programme, starting it now', async () => {
		const { owner, manager, t } = await setup();
		expect(await manager.query(api.pos.loyalty.program, {})).toEqual({ program: null, canEdit: false });
		await expect(manager.mutation(api.pos.loyalty.setProgram, { expectedRevision: 0, status: 'on', rule: RULE })).rejects.toThrow();
		await expect(owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 0, status: 'on', rule: { points: 1, perAmount: 1 } })).rejects.toThrow('at least ฿1');
		const before = Date.now();
		expect(await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 0, status: 'on', rule: RULE })).toEqual({ revision: 1 });
		await expect(owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 0, status: 'off', rule: RULE })).rejects.toThrow('Someone changed');
		const program = (await owner.query(api.pos.loyalty.program, {})).program!;
		expect(program.activeFrom).toBeGreaterThanOrEqual(before);
		// Changing the rule while on keeps the start; off then on starts again.
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 1, status: 'on', rule: { points: 2, perAmount: 10_000 } });
		expect((await owner.query(api.pos.loyalty.program, {})).program!.activeFrom).toBe(program.activeFrom);
		expect(await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'loyaltyProgram')).collect())).toHaveLength(2);
	});

	it('earns nothing without a programme or for stays finished before it started', async () => {
		const { customer, stay, sweep, ledger, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await stay(id, day(-6), day(-4));
		await sweep();
		expect((await ledger(id)).entries).toHaveLength(0);
		await programSince(3);
		await sweep();
		expect((await ledger(id)).entries).toHaveLength(0);
		await programSince(10, 'off');
		await sweep();
		expect((await ledger(id)).entries).toHaveLength(0);
	});

	it('earns once for a finished THB stay and service, reverses a refund, and keeps the balance equal to its entries', async () => {
		const { t, customer, stay, service, sweep, ledger, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(10);
		const stayId = await stay(id, day(-4), day(-2));
		await stay(id, day(-4), day(-2), { currency: 'USD' });
		await stay(id, day(1), day(3)); // not finished
		await stay(id, day(-5), day(-3), { status: 'cancelled' });
		await service(id, Date.now() - 86_400_000);
		await sweep();
		await sweep(); // idempotent
		let { entries, account } = await ledger(id);
		expect(entries.map(entry => [entry.kind, entry.points, entry.label]).sort()).toEqual([['earned', 123, 'Stay · Hill Villa'], ['earned', 25, 'Spa']].sort());
		expect(account).toMatchObject({ balance: 148, earned: 148, lastEarnedOn: day(-1) });
		expect(account!.expiresOn! > today()).toBe(true);
		expect(entries.find(entry => entry.kind === 'earned' && entry.bookingId === stayId)?.basis).toMatchObject({ amount: 1_234_500, rule: RULE });

		await t.run(ctx => ctx.db.patch(stayId, { amountRefunded: 634_500 }));
		await sweep();
		({ entries, account } = await ledger(id));
		expect(entries.filter(entry => entry.kind === 'reversed').map(entry => entry.points)).toEqual([-63]);
		expect(account!.balance).toBe(85);
		expect(entries.reduce((sum, entry) => sum + entry.points, 0)).toBe(account!.balance);
	});

	it('moves points when staff re-link the stay to another guest', async () => {
		const { t, customer, stay, sweep, ledger, programSince } = await setup();
		const a = await customer('Nicha', 'nicha@example.com');
		const b = await customer('Somchai', 'somchai@example.com');
		await programSince(10);
		const stayId = await stay(a, day(-4), day(-2), { total: 500_000 });
		await sweep();
		await t.run(ctx => ctx.db.patch(stayId, { customerId: b }));
		await sweep();
		expect((await ledger(a)).account).toMatchObject({ balance: 0, reversed: 50, expiresOn: null });
		expect((await ledger(b)).account).toMatchObject({ balance: 50, earned: 50 });
	});

	it('uses the revision active at completion when the sweep runs after multiple rule changes', async () => {
		const { owner, customer, service, sweep, ledger } = await setup();
		const start = Date.now();
		const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
		const id = await customer('Nicha', 'nicha@example.com');
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 0, status: 'on', rule: RULE });
		await service(id, start - 1);
		await service(id, start + 60_000);
		clock.mockReturnValue(start + 120_000);
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 1, status: 'off', rule: RULE });
		await service(id, start + 150_000);
		await sweep();
		expect((await ledger(id)).account).toMatchObject({ balance: 25 });
		clock.mockReturnValue(start + 180_000);
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 2, status: 'on', rule: { ...RULE, points: 2 } });
		await service(id, start + 240_000);
		clock.mockReturnValue(start + 300_000);
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: 3, status: 'on', rule: { ...RULE, points: 3 } });
		await service(id, start + 360_000);
		clock.mockReturnValue(start + 420_000);
		await sweep();
		expect((await ledger(id)).entries.map(entry => [entry.points, entry.basis?.programRevision])).toEqual([[25, 1], [50, 3], [75, 4]]);
	});

	it('hourly re-checks the last 2 days only; the nightly pass goes over 30 days, page by page', async () => {
		const { t, customer, stay, service, sweep, ledger, programSince } = await setup();
		const fresh = await customer('Nicha', 'nicha@example.com'), older = await customer('Olan', 'olan@example.com');
		await programSince(60);
		await stay(fresh, day(-3), day(-1), { total: 500_000 });
		await service(fresh, Date.now() - 86_400_000);
		await stay(older, day(-12), day(-10), { total: 500_000 });
		for (let i = 0; i < 101; i++) await service(older, Date.now() - 20 * 86_400_000 - i * 1_000);
		const reads = vi.spyOn(TransactionMetricsTracker.prototype, 'trackRead');
		await sweep(true);
		const hourly = reads.mock.calls.length;
		expect((await ledger(fresh)).account).toMatchObject({ balance: 75 });
		expect((await ledger(older)).account).toBeNull();
		reads.mockClear();
		await sweep();
		const nightly = reads.mock.calls.length;
		reads.mockRestore();
		expect((await ledger(older)).account).toMatchObject({ balance: 50 + 101 * 25 });
		expect(hourly).toBeLessThan(60);
		expect(nightly).toBeGreaterThan(hourly * 4);
		// A continuation stays the same kind of pass.
		const jobs = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
		const kinds = jobs.filter(job => job.name.includes('loyalty')).map(job => job.args[0].full === true);
		expect(kinds.lastIndexOf(false)).toBeLessThan(kinds.indexOf(true));
	});

	it('keeps the original clock bounds for each continuation of a paginated sweep', async () => {
		const { t, customer, service, programSince } = await setup();
		const now = Date.now();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(10);
		for (let i = 0; i < 101; i++) await service(id, now - i * 1_000);
		await t.mutation(internal.pos.loyalty.sweep, { phase: 'services', cursor: null, sweepAt: now });
		const jobs = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
		expect(jobs.find(job => job.name.includes('loyalty') && job.args[0].phase === 'services')?.args[0]).toMatchObject({
			phase: 'services', cursor: expect.any(String), sweepAt: now,
		});
	});

	it('does not revisit old points sources on ordinary POS customer-value updates', async () => {
		const { t, customer, stay, ledger, programSince, drain, sourceChanged } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(120);
		const old = await stay(id, day(-70), day(-68), { total: 500_000 });
		await t.run(ctx => markCustomerValueStale(ctx, [id]));
		await drain();
		expect((await ledger(id)).entries).toEqual([]);
		await sourceChanged(`stay:${old}`);
		expect((await ledger(id)).account).toMatchObject({ balance: 50, lastEarnedOn: day(-68) });
	});

	it('keeps a later rate change from re-pricing earlier points', async () => {
		const { t, customer, stay, sweep, ledger, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(10);
		await stay(id, day(-4), day(-2), { total: 500_000 });
		await sweep();
		await t.run(async ctx => {
			const row = (await ctx.db.query('loyaltyProgram').first())!;
			await ctx.db.patch(row._id, { rule: { points: 10, perAmount: 10_000 }, revision: row.revision + 1 });
		});
		await sweep();
		expect((await ledger(id)).account!.balance).toBe(50);
	});

	it('ends the whole balance after its last day and shows the history to its own guest only', async () => {
		const { t, customer, stay, sweep, ledger, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		const other = await customer('Somchai', 'somchai@example.com');
		await programSince(10);
		const stayId = await stay(id, day(-4), day(-2), { total: 500_000 });
		await sweep();
		const nicha = t.withIdentity({ tokenIdentifier: 'clerk|nicha', subject: 'nicha', email: 'nicha@example.com', emailVerified: true });
		const somchai = t.withIdentity({ tokenIdentifier: 'clerk|somchai', subject: 'somchai', email: 'somchai@example.com', emailVerified: true });
		await nicha.mutation(api.pos.guestAccount.claim, {});
		await somchai.mutation(api.pos.guestAccount.claim, {});
		const page = await nicha.query(api.pos.guestAccount.points, { paginationOpts: { numItems: 25, cursor: null } });
		expect(page).toMatchObject({ summary: { program: 'on', balance: 50, earned: 50, earnRule: { points: 1, perAmount: 10_000, currency: 'THB' } }, isDone: true });
		expect(page!.entries).toMatchObject([{ kind: 'earned', points: 50, bookingKey: `stay:${stayId}` }]);
		const detail = await nicha.query(api.pos.guestAccount.booking, { key: `stay:${stayId}` });
		expect(detail!.points).toMatchObject([{ kind: 'earned', points: 50 }]);
		expect((await somchai.query(api.pos.guestAccount.points, { paginationOpts: { numItems: 25, cursor: null } }))!.entries).toEqual([]);
		expect(await somchai.query(api.pos.guestAccount.booking, { key: `stay:${stayId}` })).toBeNull();

		await t.run(async ctx => {
			const account = (await ctx.db.query('pointsAccounts').withIndex('by_customerId', q => q.eq('customerId', id)).unique())!;
			await ctx.db.patch(account._id, { expiresOn: day(-1) });
		});
		await sweep();
		const { entries, account } = await ledger(id);
		expect(entries.map(entry => [entry.kind, entry.points])).toEqual([['earned', 50], ['expired', -50]]);
		expect(account).toMatchObject({ balance: 0, expired: 50, expiresOn: null });
		// The expired points are not re-earned by the next run.
		await sweep();
		expect((await ledger(id)).entries).toHaveLength(2);
		expect((await ledger(other)).entries).toHaveLength(0);
	});
});

describe('points corrections', () => {
	it('earns, reverses and re-earns stays and services finished long before the 30-day sweep, through the change hooks', async () => {
		const { t, customer, stay, service, programSince, sweep, sourceChanged, drain, ledger, consistent } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(200);
		const stayId = await stay(id, day(-92), day(-90), { total: 500_000 });
		const visitId = await service(id, Date.now() - 80 * 86_400_000);
		await sweep();
		expect((await ledger(id)).entries).toHaveLength(0); // older than the sweep looks
		await sourceChanged(`stay:${stayId}`, `service:${visitId}`);
		expect(await consistent(id)).toBe(75);
		await t.run(async ctx => {
			const booking = (await ctx.db.get(stayId))!;
			await writeBooking(ctx, booking, { amountRefunded: 500_000, paymentStatus: 'refunded' }, { actor: 'owner', kind: 'cancelled' });
		});
		await drain();
		expect(await consistent(id)).toBe(25);
		await t.run(async ctx => {
			const appointment = (await ctx.db.get(visitId))!;
			await recordAppointmentChange(ctx, appointment, { status: 'cancelled' }, { actor: 'owner', kind: 'cancelled' });
		});
		await drain();
		expect(await consistent(id)).toBe(0);
		// A corrected refund gives the points back, counted from their first earning date.
		await t.run(ctx => ctx.db.patch(stayId, { amountRefunded: 0, paymentStatus: 'paid' }));
		await sourceChanged(`stay:${stayId}`);
		await sourceChanged(`stay:${stayId}`); // idempotent
		expect(await consistent(id)).toBe(50);
		const { entries, account } = await ledger(id);
		expect(entries.map(entry => entry.kind)).toEqual(['earned', 'earned', 'reversed', 'reversed', 'earned']);
		expect(account!.lastEarnedOn).toBe(resortTodayIso(Date.now() - 80 * 86_400_000));
	});

	it('never takes a post-expiry refund out of later, unrelated earnings', async () => {
		const { t, customer, stay, sweep, sourceChanged, expireNow, ledger, consistent, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(20);
		const first = await stay(id, day(-10), day(-8), { total: 500_000 });
		await sweep();
		await expireNow(id);
		expect(await consistent(id)).toBe(0);
		await stay(id, day(-4), day(-2), { total: 300_000 });
		await sweep();
		expect(await consistent(id)).toBe(30);
		await t.run(ctx => ctx.db.patch(first, { amountRefunded: 500_000, paymentStatus: 'refunded' }));
		await sourceChanged(`stay:${first}`);
		await sweep();
		expect(await consistent(id)).toBe(30);
		// Undoing that refund does not award the ended points again.
		await t.run(ctx => ctx.db.patch(first, { amountRefunded: 0, paymentStatus: 'paid' }));
		await sourceChanged(`stay:${first}`);
		expect(await consistent(id)).toBe(30);
		expect((await ledger(id)).entries.filter(entry => entry.kind === 'reversed')).toHaveLength(0);
	});

	it('cannot transfer overdue points while the expiry sweep is still pending', async () => {
		const { t, customer, stay, sweep, sourceChanged, ledger, consistent, programSince } = await setup();
		const a = await customer('Nicha', 'nicha@example.com');
		const b = await customer('Somchai', 'somchai@example.com');
		await programSince(20);
		const original = await stay(a, day(-10), day(-8), { total: 500_000 });
		await stay(b, day(-4), day(-2), { total: 300_000 });
		await sweep();
		await t.run(async ctx => {
			const account = (await ctx.db.query('pointsAccounts').withIndex('by_customerId', q => q.eq('customerId', a)).unique())!;
			await ctx.db.patch(account._id, { expiresOn: day(-1) });
			await ctx.db.patch(original, { customerId: b });
		});
		await sourceChanged(`stay:${original}`);
		expect([await consistent(a), await consistent(b)]).toEqual([0, 30]);
		expect((await ledger(a)).entries.map(entry => [entry.kind, entry.points])).toEqual([['earned', 50], ['expired', -50]]);
	});

	it('moves only live points on a re-link: points that ended under the first guest are not awarded again', async () => {
		const { t, customer, stay, sweep, sourceChanged, expireNow, consistent, programSince } = await setup();
		const a = await customer('Nicha', 'nicha@example.com');
		const b = await customer('Somchai', 'somchai@example.com');
		await programSince(20);
		const ended = await stay(a, day(-10), day(-8), { total: 500_000 });
		await sweep();
		await expireNow(a);
		const live = await stay(a, day(-4), day(-2), { total: 300_000 });
		await sweep();
		for (const stayId of [ended, live]) await t.run(ctx => ctx.db.patch(stayId, { customerId: b }));
		await sourceChanged(`stay:${ended}`, `stay:${live}`);
		expect([await consistent(a), await consistent(b)]).toEqual([0, 30]);
		// And back again: the same 30 return; the ended 50 never do.
		for (const stayId of [ended, live]) await t.run(ctx => ctx.db.patch(stayId, { customerId: a }));
		await sourceChanged(`stay:${ended}`, `stay:${live}`);
		expect([await consistent(a), await consistent(b)]).toEqual([30, 0]);
	});

	it('keeps points earned before the programme was switched off and on, and still corrects them', async () => {
		const { owner, t, customer, stay, sweep, sourceChanged, consistent, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(20);
		const stayId = await stay(id, day(-4), day(-2), { total: 500_000 });
		await sweep();
		const { program } = await owner.query(api.pos.loyalty.program, {});
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: program!.revision, status: 'off', rule: RULE });
		await owner.mutation(api.pos.loyalty.setProgram, { expectedRevision: program!.revision + 1, status: 'on', rule: { points: 5, perAmount: 10_000 } });
		await sweep();
		await sourceChanged(`stay:${stayId}`);
		expect(await consistent(id)).toBe(50); // not dropped, not re-priced
		await t.run(ctx => ctx.db.patch(stayId, { amountRefunded: 200_000 }));
		await sourceChanged(`stay:${stayId}`);
		expect(await consistent(id)).toBe(30); // the first rule, on what is still paid
		// A stay finished while the programme was off never earns.
		await stay(id, day(-1), day(0), { total: 500_000 });
		await sweep();
		expect(await consistent(id)).toBe(30);
	});

	it('requires company-wide staff to merge a verified service attendee, including an existing alias', async () => {
		const { owner, manager, customer, service, drain } = await setup();
		const original = await customer('Nicha', 'nicha.old@example.com');
		const aliasOwner = await customer('Nicha K', 'nicha@example.com');
		const next = await customer('Nicha K new record', 'nicha.new@example.com');
		await service(original, Date.now() - 86_400_000);
		const first = { sourceId: original, destinationId: aliasOwner, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: `merge-${original}` };
		await expect(manager.mutation(api.pos.customers.mergeCustomers, first)).rejects.toThrow('needs an owner');
		await owner.mutation(api.pos.customers.mergeCustomers, first);
		await drain();
		await expect(manager.mutation(api.pos.customers.mergeCustomers, {
			...first, sourceId: aliasOwner, destinationId: next, sourceRevision: 1, idempotencyKey: `merge-${aliasOwner}`,
		})).rejects.toThrow('needs an owner');
	});

	it('moves a merged guest\'s historic points to the kept customer, keeping their end date', async () => {
		const { owner, customer, stay, service, customerChanged, drain, ledger, consistent, programSince } = await setup();
		const merged = await customer('Nicha', 'nicha.old@example.com');
		const kept = await customer('Nicha K', 'nicha@example.com');
		await programSince(400);
		await stay(merged, day(-200), day(-198), { total: 500_000 });
		await service(merged, Date.now() - 150 * 86_400_000);
		await customerChanged(merged);
		expect(await consistent(merged)).toBe(75);
		const lastEarnedOn = (await ledger(merged)).account!.lastEarnedOn;
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: merged, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: `merge-${merged}` });
		await drain(); // runs the merge batches and what they queue
		expect([await consistent(merged), await consistent(kept)]).toEqual([0, 75]);
		expect((await ledger(kept)).account).toMatchObject({ lastEarnedOn });
		await customerChanged(merged, kept);
		expect([await consistent(merged), await consistent(kept)]).toEqual([0, 75]);
	});

	it('stays correct however long a source\'s history grows', async () => {
		const { t, customer, stay, sweep, consistent, programSince } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		await programSince(20);
		const stayId = await stay(id, day(-4), day(-2), { total: 500_000 });
		await sweep();
		// More entries than the old per-source read limit (50), which silently stopped correcting.
		for (let flip = 0; flip < 60; flip++) {
			await t.run(ctx => ctx.db.patch(stayId, { amountRefunded: flip % 2 ? 0 : 500_000, paymentStatus: flip % 2 ? 'paid' : 'refunded' }));
			await sweep();
		}
		expect(await consistent(id)).toBe(50); // 60 flips end paid
		expect((await t.run(ctx => ctx.db.query('pointsEntries').collect())).length).toBe(61);
		await t.run(ctx => ctx.db.patch(stayId, { amountRefunded: 500_000, paymentStatus: 'refunded' }));
		await sweep();
		expect(await consistent(id)).toBe(0);
	});
});
