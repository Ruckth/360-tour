import { asTestOwner } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { reportsOn } from './testing/reports.test-support';

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-11-09T10:00:00Z');
const email = 'desk@example.com';
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

const stay = { propertySlug: 'pool-villa', guestName: 'Somchai', guestPhone: '+66812345678', checkIn: '2026-12-10', checkOut: '2026-12-12', guests: 2 };

async function setup() {
	const t = await reportsOn(convexTest(schema, modules));
	const propertyId = await t.run(ctx => ctx.db.insert('properties', { slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 4, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
	const admin = await asTestOwner(t, { emailVerified: true, email, tokenIdentifier: 'desk' });
	const history = (bookingId: Id<'bookings'>) => t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'booking').eq('entityId', bookingId)).collect());
	const get = (bookingId: Id<'bookings'>) => t.run(ctx => ctx.db.get(bookingId)) as Promise<Doc<'bookings'>>;
	/** A paid stay in the report range, inserted as another channel would have created it. */
	const paidStay = (patch: Partial<Doc<'bookings'>>) => t.run(async ctx => {
		const id = await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '+66811112222', checkIn: '2026-11-15', checkOut: '2026-11-16', guests: 2, nights: 1, subtotal: 100000, discountAmount: 0, total: 100000, currency: 'THB', paymentStatus: 'paid', paidAt: now, status: 'confirmed', createdAt: now, ...patch });
		await ctx.db.insert('bookingPayments', { bookingId: id, origin: 'manual', method: 'cash', currency: 'THB', amount: 100000, effectiveAt: now, recordedAt: now, recordedBy: email, status: 'recorded', refunded: 0 });
		return id;
	});
	/** A real campaign and link, as the touch a tracked web stay freezes. */
	const trackedTouch = async () => {
		const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Songkran', source: 'instagram', medium: 'social' });
		const linkId = await admin.mutation(api.marketing.commands.saveLink.saveLink, { campaignId, slug: 'ig-bio', name: 'Instagram bio', destination: { kind: 'home' }, entry: 'link' });
		return { linkId, campaignId, slug: 'ig-bio', campaignName: 'Songkran', source: 'instagram', medium: 'social', entry: 'link' as const };
	};
	return { t, admin, propertyId, history, get, paidStay, trackedTouch };
}

describe('New booking › Heard from', () => {
	it('saves the answer on the booking and returns it to the booking sheet', async () => {
		const s = await setup();
		const bookingId = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, idempotencyKey: 'heard-from-1', heardFrom: 'phone' });
		expect((await s.get(bookingId)).heardFrom).toBe('phone');
		expect(await s.admin.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ heardFrom: 'phone', marketingAttribution: null });
		const [created] = await s.history(bookingId);
		expect(created).toMatchObject({ kind: 'created', after: { heardFrom: 'phone', source: 'admin' } });
		// A retry with the same answer is the same booking; a different answer is a different request.
		expect(await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, idempotencyKey: 'heard-from-1', heardFrom: 'phone' })).toBe(bookingId);
		await expect(s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, idempotencyKey: 'heard-from-1', heardFrom: 'line' })).rejects.toThrow('already created with different details');
	});

	it('stays optional and leaves no answer when none is given', async () => {
		const s = await setup();
		const bookingId = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, idempotencyKey: 'heard-from-2' });
		expect((await s.get(bookingId)).heardFrom).toBeUndefined();
		expect((await s.admin.query(api.bookings.admin.getForAdmin, { bookingId }))?.heardFrom).toBeNull();
		expect((await s.history(bookingId))[0].after).not.toHaveProperty('heardFrom');
		// Older requests without the field keep their fingerprint.
		expect(await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, idempotencyKey: 'heard-from-2' })).toBe(bookingId);
	});

	it('refuses an unknown answer and anyone without booking rights', async () => {
		const s = await setup();
		await expect(s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, heardFrom: 'tiktok' as 'line' })).rejects.toThrow();
		await expect(s.t.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, heardFrom: 'phone' })).rejects.toThrow();
	});
});

describe('Booking › Source › Heard from', () => {
	it('sets, changes and clears the answer, one history row each, without touching the revision', async () => {
		const s = await setup();
		const bookingId = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
		const revision = (await s.get(bookingId)).revision;
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: 'walk_in' });
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: 'walk_in' });
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: 'friend' });
		expect((await s.get(bookingId)).heardFrom).toBe('friend');
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: null });
		const booking = await s.get(bookingId);
		expect(booking.heardFrom).toBeUndefined();
		expect(booking.revision).toBe(revision);
		const changes = (await s.history(bookingId)).filter(row => row.kind === 'heard_from');
		expect(changes.map(row => [row.actor, row.before, row.after])).toEqual([
			[email, { heardFrom: null }, { heardFrom: 'walk_in' }],
			[email, { heardFrom: 'walk_in' }, { heardFrom: 'friend' }],
			[email, { heardFrom: 'friend' }, { heardFrom: null }],
		]);
		// A note started before the answer was set still saves against the revision it began from.
		await s.admin.mutation(api.bookings.commands.updateNotes.updateNotes, { bookingId, notes: 'Called from Bangkok', expectedRevision: revision });
	});

	it('works on chat and cancelled stays, but never over a tracked link', async () => {
		const s = await setup();
		const chat = await s.paidStay({ source: 'line' });
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId: chat, heardFrom: 'instagram' });
		expect((await s.get(chat)).heardFrom).toBe('instagram');
		const cancelled = await s.paidStay({ source: 'admin', status: 'cancelled' });
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId: cancelled, heardFrom: 'phone' });
		expect((await s.get(cancelled)).heardFrom).toBe('phone');
		// A direct web visit has an attribution snapshot but no link, so staff may still record an answer.
		const direct = await s.paidStay({ source: 'web', marketingAttribution: { model: 'last_touch_30d@1', evidence: 'tracked', capturedAt: now } });
		await s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId: direct, heardFrom: 'google' });
		const tracked = await s.paidStay({ source: 'web', marketingAttribution: { model: 'last_touch_30d@1', evidence: 'current_link', last: await s.trackedTouch(), capturedAt: now } });
		await expect(s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId: tracked, heardFrom: 'phone' })).rejects.toThrow('tracked link');
		expect((await s.get(tracked)).heardFrom).toBeUndefined();
	});

	it('refuses anyone without booking rights and a missing booking', async () => {
		const s = await setup();
		const bookingId = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, stay);
		await expect(s.t.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: 'phone' })).rejects.toThrow();
		const stranger = s.t.withIdentity({ emailVerified: true, email: 'guest@example.com', tokenIdentifier: 'guest' });
		await expect(stranger.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: 'phone' })).rejects.toThrow();
		await s.t.run(ctx => ctx.db.delete(bookingId));
		await expect(s.admin.mutation(api.bookings.commands.setHeardFrom.setHeardFrom, { bookingId, heardFrom: 'phone' })).rejects.toThrow('Booking not found');
	});
});

describe('Marketing report › Told staff', () => {
	it('files answered untracked stays apart, with their answer, and never moves a tracked stay', async () => {
		const s = await setup();
		const link = await s.trackedTouch();
		const ids = [
			await s.paidStay({ source: 'admin', heardFrom: 'phone' }),
			await s.paidStay({ source: 'admin' }),
			await s.paidStay({ source: 'line', heardFrom: 'friend' }),
			await s.paidStay({ source: 'line' }),
			await s.paidStay({ source: 'web', heardFrom: 'google' }),
			await s.paidStay({ source: 'web' }),
			// Written directly, past the command's guard: a tracked link still wins.
			await s.paidStay({ source: 'web', heardFrom: 'walk_in', marketingAttribution: { model: 'last_touch_30d@1', evidence: 'tracked', last: link, first: link, capturedAt: now } }),
		];
		const report = await s.admin.query(api.marketing.report.getReport, { from: '2026-11-09', to: '2026-11-09', basis: 'cohort' });
		const byId = new Map(report.sales.map(sale => [sale.id, sale]));
		expect(ids.map(id => [byId.get(id)?.bucket, byId.get(id)?.heardFrom, byId.get(id)?.channel])).toEqual([
			['told', 'phone', 'admin'],
			['staff', undefined, 'admin'],
			['told', 'friend', 'messaging'],
			['messaging', undefined, 'messaging'],
			['told', 'google', 'web'],
			['unknown', undefined, 'web'],
			['tracked', undefined, 'web'],
		]);
		// Money is the stay's own, whichever row it lands in.
		expect(ids.map(id => byId.get(id)?.collected)).toEqual(Array(7).fill(100000));
		expect(byId.get(ids[6])).toMatchObject({ evidence: 'tracked', last: { linkId: link.linkId } });
	});
});
