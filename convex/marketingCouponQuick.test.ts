// @vitest-environment edge-runtime
import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { markBookingPaid } from './bookings/model';
import { listResultsRange, summarizeListResults } from './shared/marketingResults';
import { reportsOn } from './testing/reports.test-support';

const modules = import.meta.glob('./**/*.ts');
const rules = { benefit: { kind: 'percent' as const, percent: 1500 }, scope: 'accommodation' as const, minNights: 2, usageLimit: 40, terms: 'Two nights or more.' };

beforeEach(() => {
	vi.useFakeTimers();
	// UTC date is Dec 20, Bangkok date is Dec 21.
	vi.setSystemTime(new Date('2026-12-20T18:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

async function setup() {
	const t = await reportsOn(convexTest(schema, modules));
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	await t.run(ctx => ctx.db.insert('properties', {
		slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB',
		maxGuests: 4, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const save = (code: string, extra: Partial<typeof rules> & { bookFrom?: string; bookTo?: string; stayFrom?: string; stayTo?: string } = {}) =>
		admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...rules, ...extra, code }).then(result => result.couponId);
	const version = (couponId: Id<'coupons'>) => t.run(async ctx => {
		const coupon = (await ctx.db.get(couponId))!;
		return ctx.db.query('couponVersions').withIndex('by_coupon_and_version', q => q.eq('couponId', couponId).eq('version', coupon.currentVersion)).unique();
	});
	const change = (args: FunctionArgs<typeof api.marketing.commands.changeCouponEnd.changeCouponEnd>) => admin.mutation(api.marketing.commands.changeCouponEnd.changeCouponEnd, args);
	return { t, admin, save, version, change };
}

describe('changeCouponEnd', () => {
	it('extends from the close date, or from today once it has passed, as a new version with the other rules unchanged', async () => {
		const { t, save, version, change } = await setup();
		const live = await save('LONGSTAY15', { bookFrom: '2026-12-01', bookTo: '2026-12-31' });
		expect(await change({ couponId: live, change: { kind: 'extend', days: 7 } })).toEqual({ version: 2, bookTo: '2027-01-07', previousBookTo: '2026-12-31' });
		expect(await change({ couponId: live, change: { kind: 'extend', days: 30 }, expectedVersion: 2 })).toEqual({ version: 3, bookTo: '2027-02-06', previousBookTo: '2027-01-07' });
		const current = await version(live);
		expect(current).toMatchObject({ ...rules, bookFrom: '2026-12-01', bookTo: '2027-02-06', version: 3, createdByEmail: 'admin@example.com' });
		// Expired yesterday: the days count from today (Bangkok), so it runs again for the days chosen.
		const expired = await save('SONGKRAN', { bookTo: '2026-12-20' });
		expect(await change({ couponId: expired, change: { kind: 'extend', days: 7 } })).toMatchObject({ bookTo: '2026-12-28', previousBookTo: '2026-12-20' });
		const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_kind', q => q.eq('entityType', 'coupon').eq('entityId', live).eq('kind', 'version_added')).collect());
		expect(history.map(entry => entry.reason)).toEqual([undefined, 'Extended 7 days', 'Extended 30 days']);
		expect(history[1]).toMatchObject({ before: { ...rules, bookFrom: '2026-12-01', bookTo: '2026-12-31', version: 1 }, after: { ...rules, bookFrom: '2026-12-01', bookTo: '2027-01-07', version: 2 } });
		// The History tab lists the fields whose before and after differ: only these two.
		const { before, after } = history[1]! as { before: Record<string, unknown>; after: Record<string, unknown> };
		expect([...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])).sort()).toEqual(['bookTo', 'version']);
	});

	it('ends today in Asia/Bangkok, refusing a coupon that hasn’t opened or already closed', async () => {
		const { save, version, change } = await setup();
		const open = await save('OPENEND');
		expect(await change({ couponId: open, change: { kind: 'end_today' } })).toEqual({ version: 2, bookTo: '2026-12-21' });
		expect((await version(open))?.bookTo).toBe('2026-12-21');
		await expect(change({ couponId: open, change: { kind: 'end_today' } })).rejects.toMatchObject({ data: { code: 'coupon_already_ended' } });
		const later = await save('NEWYEAR', { bookFrom: '2026-12-30' });
		await expect(change({ couponId: later, change: { kind: 'end_today' } })).rejects.toMatchObject({ data: { code: 'coupon_not_started' } });
		await expect(change({ couponId: later, change: { kind: 'extend', days: 7 } })).rejects.toMatchObject({ data: { code: 'coupon_no_end' } });
	});

	it('won’t extend booking days once every stay date has passed', async () => {
		const { save, change } = await setup();
		const stayed = await save('LOYKRATHONG', { bookTo: '2026-12-31', stayFrom: '2026-11-01', stayTo: '2026-12-20' });
		await expect(change({ couponId: stayed, change: { kind: 'extend', days: 7 } })).rejects.toMatchObject({ data: { code: 'coupon_stay_ended' } });
		// The last stay night is today: still worth booking.
		const tonight = await save('TONIGHT', { bookTo: '2026-12-31', stayTo: '2026-12-21' });
		expect(await change({ couponId: tonight, change: { kind: 'extend', days: 7 } })).toMatchObject({ bookTo: '2027-01-07' });
	});

	it('undoes through the same command, only while nobody changed the coupon since', async () => {
		const { admin, save, version, change } = await setup();
		const couponId = await save('UNDO10', { bookTo: '2027-01-10' });
		const extended = await change({ couponId, change: { kind: 'extend', days: 30 } });
		expect(await change({ couponId, change: { kind: 'restore', bookTo: extended.previousBookTo }, expectedVersion: extended.version })).toMatchObject({ version: 3, bookTo: '2027-01-10' });
		const ended = await change({ couponId, change: { kind: 'end_today' } });
		await admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...rules, couponId, code: 'UNDO10', bookTo: '2026-12-21', usageLimit: 50 });
		await expect(change({ couponId, change: { kind: 'restore', bookTo: ended.previousBookTo }, expectedVersion: ended.version })).rejects.toMatchObject({ data: { code: 'coupon_changed' } });
		expect((await version(couponId))?.usageLimit).toBe(50);
		// No close date before: Undo clears it again.
		const open = await save('NOEND');
		const closed = await change({ couponId: open, change: { kind: 'end_today' } });
		// An Undo must say which version it undoes.
		await expect(change({ couponId: open, change: { kind: 'restore' } })).rejects.toMatchObject({ data: { code: 'expected_version_required' } });
		await change({ couponId: open, change: { kind: 'restore' }, expectedVersion: closed.version });
		expect((await version(open))?.bookTo).toBeUndefined();
		await expect(change({ couponId: open, change: { kind: 'restore', bookTo: '2026-02-30' }, expectedVersion: 3 })).rejects.toMatchObject({ data: { code: 'invalid_date_range' } });
	});

	it('needs the rights of an edit: marketers change drafts only, viewers nothing, archived coupons never', async () => {
		const { t, admin, save, change } = await setup();
		const draft = await save('DRAFT7', { bookTo: '2027-01-10' });
		const live = await save('LIVE7', { bookTo: '2027-01-10' });
		await admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: live, status: 'active' });
		for (const [email, role] of [['marketer@example.com', 'marketer'], ['viewer@example.com', 'viewer']] as const) {
			await admin.mutation(api.marketing.access.setGrant, { expectedGrant: null, email, role });
			await t.withIdentity({ emailVerified: true, email, tokenIdentifier: email }).mutation(api.marketing.access.claimInvite, {});
		}
		const marketer = t.withIdentity({ emailVerified: true, email: 'marketer@example.com', tokenIdentifier: 'marketer@example.com' });
		const viewer = t.withIdentity({ emailVerified: true, email: 'viewer@example.com', tokenIdentifier: 'viewer@example.com' });
		expect(await marketer.mutation(api.marketing.commands.changeCouponEnd.changeCouponEnd, { couponId: draft, change: { kind: 'extend', days: 7 } })).toMatchObject({ version: 2 });
		await expect(marketer.mutation(api.marketing.commands.changeCouponEnd.changeCouponEnd, { couponId: live, change: { kind: 'extend', days: 7 } })).rejects.toThrow('Marketers may edit drafts only');
		await expect(viewer.mutation(api.marketing.commands.changeCouponEnd.changeCouponEnd, { couponId: draft, change: { kind: 'end_today' } })).rejects.toThrow('Not authorized');
		await expect(t.mutation(api.marketing.commands.changeCouponEnd.changeCouponEnd, { couponId: draft, change: { kind: 'end_today' } })).rejects.toThrow('Not authenticated');
		await admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: live, status: 'archived' });
		await expect(change({ couponId: live, change: { kind: 'extend', days: 7 } })).rejects.toMatchObject({ data: { code: 'coupon_archived' } });
	});
});

describe('setCouponStatus expectedStatus (Undo)', () => {
	it('resumes a paused coupon only while it is still paused', async () => {
		const { t, admin, save } = await setup();
		const couponId = await save('PAUSE15');
		const set = (args: { status: 'active' | 'paused' | 'archived'; expectedStatus?: 'active' | 'paused' }) => admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, ...args });
		await set({ status: 'active' });
		await set({ status: 'paused', expectedStatus: 'active' });
		await set({ status: 'active', expectedStatus: 'paused' });
		await set({ status: 'paused' });
		await set({ status: 'archived' });
		await expect(set({ status: 'active', expectedStatus: 'paused' })).rejects.toMatchObject({ data: { code: 'coupon_changed' } });
		expect((await t.run(ctx => ctx.db.get(couponId)))?.status).toBe('archived');
	});
});

describe('listResults coupons', () => {
	it('uses the Dashboard’s “Last 30 days”: the 30 full Bangkok days before today', () => {
		expect(listResultsRange('2026-12-21')).toEqual({ from: '2026-11-21', to: '2026-12-20' });
		expect(listResultsRange('2027-03-01')).toEqual({ from: '2027-01-30', to: '2027-02-28' });
	});

	it('matches the Dashboard’s coupon totals for the last 30 days', async () => {
		const { t, admin, save } = await setup();
		const couponId = await save('VILLA15');
		const other = await save('OTHER15');
		for (const id of [couponId, other]) await admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: id, status: 'active' });
		const book = (checkIn: string, checkOut: string) => t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66811112222', checkIn, checkOut, guests: 2, couponCode: 'VILLA15' });
		// Booked on Dec 15 (Bangkok): inside the window.
		vi.setSystemTime(new Date('2026-12-15T03:00:00Z'));
		const { bookingId } = await book('2027-01-05', '2027-01-07');
		await t.run(ctx => markBookingPaid(ctx, bookingId, 'test'));
		// An unpaid hold isn't a sale yet.
		await book('2027-01-10', '2027-01-12');
		// Booked and paid today (Dec 21): after the window, which ends yesterday.
		vi.setSystemTime(new Date('2026-12-20T18:00:00Z'));
		const today = await book('2027-01-20', '2027-01-22');
		await t.run(ctx => markBookingPaid(ctx, today.bookingId, 'test'));
		const range = listResultsRange('2026-12-21');
		const result = await admin.query(api.marketing.listResults.listResults, range);
		const report = await admin.query(api.marketing.report.getReport, { ...range, basis: 'cohort' });
		const sales = report.sales.filter(sale => sale.coupon?.couponId === couponId);
		// Only the Dec 15 stay: today's is after the window (a range through today would show both).
		expect(sales.map(sale => sale.paid)).toEqual([true]);
		const throughToday = await admin.query(api.marketing.report.getReport, { from: '2026-11-21', to: '2026-12-21', basis: 'cohort' });
		expect(throughToday.sales.filter(sale => sale.coupon?.couponId === couponId && sale.paid)).toHaveLength(2);
		expect(result).toEqual({
			from: '2026-11-21', to: '2026-12-20', truncated: false, ready: true, behind: 0,
			campaigns: [], links: [],
			coupons: [{ id: couponId, bookings: 1, net: sales.reduce((sum, sale) => sum + sale.collected - sale.refunded, 0) }],
		});
		expect(result.coupons[0].net).toBe(170000);
		expect(result.coupons.find(entry => entry.id === other)).toBeUndefined();
		await expect(t.query(api.marketing.listResults.listResults, range)).rejects.toThrow('Not authenticated');
	});

	it('counts paid stays only, nets checkout orders too, and keeps untracked staff sales with a coupon', () => {
		const a = 'a' as Id<'coupons'>;
		const b = 'b' as Id<'coupons'>;
		const sale = (couponId: Id<'coupons'> | undefined, paid: boolean, collected: number, refunded = 0, kind: 'stay' | 'order' = 'stay', bucket: 'tracked' | 'staff' = 'staff') => ({
			id: `s-${couponId}-${collected}-${kind}`, label: 'Guest', channel: bucket === 'staff' ? 'admin' as const : 'web' as const, bucket, customPrice: false, createdDay: '2026-12-15',
			kind, paid, collected, refunded, discount: 0, ...(couponId ? { coupon: { couponId, code: couponId } } : {}),
		});
		expect(summarizeListResults({
			from: '2026-11-21', to: '2026-12-20', basis: 'cohort', truncated: false,
			sales: [
				sale(a, true, 90000), sale(a, true, 50000, 20000), sale(a, false, 0),
				// A paid checkout order: in the net, not in the stay count (as on the Dashboard's "Paid").
				sale(a, true, 30000, 0, 'order'),
				sale(b, true, 1000), sale(undefined, true, 5000),
			],
		}).coupons).toEqual([{ id: a, bookings: 2, net: 150000 }, { id: b, bookings: 1, net: 1000 }]);
	});
});
