// @vitest-environment edge-runtime
// The calendar's saves of a stay and the way back right after: exactly what was there, or a refusal with the reason.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { appointment } from './testing/spaDb.test-support';
import { day, hotel, NOW } from './testing/stayHand.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });
const MINUTE = 60_000;
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);

/** With an extra for sale and a coupon for ฿2,000 off. */
async function desk() {
	const world = await hotel();
	const { couponId } = await world.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SAMPLE20', benefit: { kind: 'percent', percent: 2000 }, scope: 'accommodation', bookFrom: day(-1), bookTo: day(60), stayFrom: day(-1), stayTo: day(90), minNights: 1, usageLimit: 5, discountBudget: 9_000_000 });
	await world.admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
	const breakfast = await world.t.run(ctx => ctx.db.insert('stayAddOns', {
		name: 'Breakfast', description: '', price: 25_000, currency: 'THB', chargeUnit: 'per_guest_per_morning', vatProfile: 'standard', noticeHours: 0, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [],
		requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: 1, updatedAt: 1,
	}));
	const staff = async (role: 'manager' | 'cashier') => {
		const identity = { email: `${role}@example.com`, tokenIdentifier: `issuer|${role}`, emailVerified: true };
		await world.t.run(async ctx => {
			const branch = (await ctx.db.query('branches').first())!;
			await ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role, branchIds: [branch._id], displayName: null, createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' });
		});
		return world.t.withIdentity(identity);
	};
	return { ...world, breakfast, staff };
}
/** The booking as it is, without what every write counts. */
const without = (row: Record<string, unknown> | null, ...fields: string[]) => Object.fromEntries(Object.entries(row ?? {}).filter(([field]) => !['revision', ...fields].includes(field)));

describe('a new stay', () => {
	it('is saved with its extras, notes, price and coupon in one go, and taken back with nothing left of it', async () => {
		const { t, book, undo, get, everything, breakfast } = await desk(), before = await everything();
		const saved = await book(0, day(3), day(5), { couponCode: 'SAMPLE20', extras: [{ stayAddOnId: breakfast, qty: 4 }], notes: ' 2 adults, 1 child ', heardFrom: 'google', expectedPrice: { total: 1_600_000, currency: 'THB' } });
		expect(await get(saved.id)).toMatchObject({ status: 'confirmed', total: 1_600_000, adminNotes: '2 adults, 1 child', heardFrom: 'google' });
		const now = await everything();
		expect(now.orderLines).toMatchObject([{ kind: 'stay_addon', qty: 4 }]);
		expect(now.coupons).toMatchObject([{ held: 1 }]);
		const bills = () => t.run(ctx => ctx.db.query('orders').collect());
		expect((await bills()).filter(bill => bill.hasItems)).toMatchObject([{ tripBookingId: saved.id, total: 100_000 }]);
		expect(await undo(saved)).toEqual({ offBill: [] });
		const left = await everything();
		expect({ ...left, coupons: left.coupons.map(coupon => ({ ...without(coupon, 'updatedAt', 'held', 'heldDiscount'), left: [coupon.held, coupon.heldDiscount] })), couponRedemptions: [] }).toEqual({ ...before, coupons: before.coupons.map(coupon => ({ ...without(coupon, 'updatedAt'), left: [0, 0] })) });
		// The bill of the extras is empty and names no stay, as after clearing one at the till: no list shows it. The stay's own is gone.
		expect(await bills()).toMatchObject([{ hasItems: false, total: 0 }]);
		expect((await bills())[0].tripBookingId).toBeUndefined();
		// Asked again, the answer is the same.
		expect(await undo(saved)).toEqual({ offBill: [] });
	});

	it('sent twice is one stay, with one row for Undo', async () => {
		const { t, admin, villas, book } = await desk();
		const { id, key } = await book(0, day(3), day(5));
		const again = await admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa-0', guestName: 'Sample Guest', guestPhone: '66911111111', guests: 2, checkIn: day(3), checkOut: day(5), confirmed: true, idempotencyKey: key, undo: true });
		expect([again, villas.length]).toEqual([id, 3]);
		expect(await t.run(ctx => ctx.db.query('staySaves').collect())).toHaveLength(1);
	});

	it('is refused whole when the price on the screen is not the price, when an extra can’t be sold, or without a key for Undo', async () => {
		const { admin, book, everything, breakfast, t } = await desk(), before = await everything();
		await expect(book(0, day(3), day(5), { expectedPrice: { total: 1_999_900, currency: 'THB' } })).rejects.toThrow(/price/i);
		await expect(book(0, day(3), day(5), { extras: [{ stayAddOnId: breakfast, qty: 0 }] })).rejects.toThrow();
		await t.run(ctx => ctx.db.patch(breakfast, { status: 'archived' }));
		await expect(book(0, day(3), day(5), { extras: [{ stayAddOnId: breakfast, qty: 1 }] })).rejects.toThrow();
		await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa-0', guestName: 'Sample Guest', guestPhone: '', guests: 2, checkIn: day(3), checkOut: day(5), confirmed: true, undo: true })).rejects.toThrow();
		await expect(book(0, day(3), day(5), { holdUntilPaid: true })).rejects.toThrow('Choose again');
		expect(await everything()).toEqual(before);
	});

	it('is taken back only by who saved it, within five minutes, and not when it was used since', async () => {
		const { t, admin, book, undo, pay, get, staff, breakfast } = await desk(), manager = await staff('manager');
		const first = await book(0, day(3), day(5));
		await expect(undo(first, manager)).rejects.toThrow('Too late to undo');
		later(5);
		await expect(undo(first)).rejects.toThrow('Too late to undo');
		const second = await book(1, day(3), day(5));
		await pay(second.id, 100_000);
		await expect(undo(second)).rejects.toThrow('changed since');
		const third = await book(0, day(8), day(9), { extras: [{ stayAddOnId: breakfast, qty: 2 }] });
		const order = (await t.run(ctx => ctx.db.query('orders').collect())).find(row => row.tripBookingId === third.id)!;
		await admin.mutation(api.pos.commands.addItem.addItem, { orderId: order._id, item: { kind: 'stay_addon', stayAddOnId: breakfast, qty: 1, tripBookingId: third.id } });
		await expect(undo(third)).rejects.toThrow('changed since');
		const fourth = await book(0, day(10), day(11));
		await appointment(t, { staffId: await t.run(ctx => ctx.db.insert('staff', { name: 'Dao', role: 'Therapist', color: '#abc', status: 'active', breaks: [], workingHours: [], createdAt: NOW, updatedAt: NOW })), serviceId: await t.run(ctx => ctx.db.insert('services', { slug: 'oil', name: 'Oil', description: '', category: 'Spa', price: 100, currency: 'THB', status: 'active', createdAt: NOW, updatedAt: NOW, staffIds: [], durationMin: 60, bufferMin: 0 })), start: NOW + 10 * 86_400_000, blockedUntil: NOW + 10 * 86_400_000 + 60 * MINUTE, bookingId: fourth.id });
		await expect(undo(fourth)).rejects.toThrow('changed since');
		for (const { id } of [first, second, third, fourth]) expect((await get(id))?.status).toBe('confirmed');
	});
});

describe('held until paid', () => {
	it('keeps its nights until the time to pay by from Settings, and gives them back when nobody paid', async () => {
		const { t, admin, book, get, everything, open, looksFree } = await desk();
		await admin.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 60 } });
		const before = await everything();
		const { id } = await book(0, day(3), day(5), { confirmed: false, holdUntilPaid: true });
		expect(await get(id)).toMatchObject({ status: 'pending', unpaidHoldExpiresAt: NOW + 60 * MINUTE });
		expect(looksFree(await open(day(0), day(9)), 0, day(4), day(6))).toBe(false);
		await expect(book(0, day(4), day(6))).rejects.toThrow();
		later(59);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: id, expectedRevision: 0 });
		expect((await get(id))?.status).toBe('pending');
		later(1);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: id, expectedRevision: 0 });
		expect((await get(id))?.status).toBe('cancelled');
		expect((await everything()).nights).toEqual(before.nights);
	});

	it('that nobody paid takes its extras off their bill, and leaves what else is on it', async () => {
		const { t, admin, book, get, breakfast } = await desk();
		const bills = async () => (await t.run(ctx => ctx.db.query('orders').collect())).filter(bill => bill.hasItems);
		const extras = [{ stayAddOnId: breakfast, qty: 4 }], alone = await book(0, day(3), day(5), { confirmed: false, holdUntilPaid: true, extras }), mixed = await book(1, day(3), day(5), { confirmed: false, holdUntilPaid: true, extras });
		const { _id } = (await bills()).find(bill => bill.tripBookingId === mixed.id)!;
		await admin.mutation(api.pos.commands.addItem.addItem, { orderId: _id, item: { kind: 'extra', name: 'Parasol', price: 30_000 } });
		later(60 * 24);
		await t.mutation(internal.bookings.maintenance.expirePending, {});
		expect(await Promise.all([alone, mixed].map(async ({ id }) => (await get(id))!.status))).toEqual(['cancelled', 'cancelled']);
		expect(await bills()).toMatchObject([{ _id, total: 30_000 }]);
	});

	it('is never let go once there is money on it, once it is confirmed, and one only written down is never let go at all', async () => {
		const { t, admin, book, get, pay } = await desk();
		const paid = await book(0, day(3), day(5), { confirmed: false, holdUntilPaid: true }), confirmed = await book(1, day(3), day(5), { confirmed: false, holdUntilPaid: true }), noted = await book(2, day(3), day(5), { confirmed: false });
		await pay(paid.id, 100_000);
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: confirmed.id, action: 'confirm' });
		later(60 * 24 * 40);
		for (const { id } of [paid, confirmed, noted]) await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: id, expectedRevision: 0 });
		await t.mutation(internal.bookings.maintenance.expirePending, {});
		expect(await Promise.all([paid, confirmed, noted].map(async ({ id }) => (await get(id))!.status))).toEqual(['pending', 'confirmed', 'pending']);
	});

	it('is still held for as long as before after a change of the stay and its Undo', async () => {
		const { t, villas, book, edit, undo, get, everything } = await desk();
		const { id } = await book(0, day(3), day(5), { confirmed: false, holdUntilPaid: true }), before = await everything(), until = (await get(id))!.unpaidHoldExpiresAt!;
		const moved = await edit(id, { propertyId: villas[1] });
		expect((await everything()).nights).toEqual([`${villas[1]} ${day(3)} booked ${id}`, `${villas[1]} ${day(4)} booked ${id}`]);
		await undo(moved);
		expect((await everything()).nights).toEqual(before.nights);
		vi.setSystemTime(until);
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: id, expectedRevision: 0 });
		expect((await get(id))?.status).toBe('cancelled');
	});
});

describe('a changed stay', () => {
	it.each([
		['another villa', { villa: 1 }], ['one more night', { checkOut: day(6) }], ['other days', { checkIn: day(8), checkOut: day(10) }], ['a price agreed', { priceOverride: { total: 700_000, reason: 'Friend of the house' } }],
		['another villa at the old price', { villa: 2, priceOverride: { total: 1_600_000, reason: 'Kept the price' } }], ['fewer guests', { guests: 1 }],
	] as const)('goes back to exactly what it was: %s', async (_name, change) => {
		const { villas, book, edit, undo, get, everything, pay } = await desk();
		const { id } = await book(0, day(3), day(5), { couponCode: 'SAMPLE20' });
		await pay(id, 300_000);
		const before = await get(id), world = await everything(), { villa, ...fields } = change as typeof change & { villa?: number };
		later(20);
		const saved = await edit(id, { ...fields, ...(villa === undefined ? {} : { propertyId: villas[villa] }) });
		expect(saved.undo).toBe(true);
		expect(without(await get(id))).not.toEqual(without(before));
		await undo(saved);
		expect(without(await get(id))).toEqual(without(before));
		const now = await everything();
		expect({ ...now, bookings: [], coupons: [], couponRedemptions: [] }).toEqual({ ...world, bookings: [], coupons: [], couponRedemptions: [] });
		expect(now.coupons.map(coupon => without(coupon, 'updatedAt'))).toEqual(world.coupons.map(coupon => without(coupon, 'updatedAt')));
		expect(now.couponRedemptions.map(row => without(row, 'updatedAt'))).toEqual(world.couponRedemptions.map(row => without(row, 'updatedAt')));
	});

	it('takes registered guests back to a villa whose register this person may open, out of one they may not', async () => {
		const { t, villas, book, edit, undo, get } = await desk(), identity = { email: 'desk@example.com', tokenIdentifier: 'issuer|desk', emailVerified: true };
		await t.run(async ctx => {
			const branch = (await ctx.db.query('branches').first())!;
			await ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'manager', branchIds: [branch._id], displayName: null, registrationPropertyIds: [villas[0]], createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' });
		});
		const by = t.withIdentity(identity), { id } = await book(0, day(3), day(5));
		const guest = await t.run(ctx => ctx.db.insert('stayingGuests', { bookingId: id, propertyId: villas[0], number: 1, status: 'pending', revision: 0, hasDocumentNumber: false, addRequestId: 'r1' }));
		const saved = await edit(id, { propertyId: villas[1], moveGuests: true }, by);
		await undo(saved, by);
		expect((await get(id))?.propertyId).toBe(villas[0]);
		expect((await t.run(ctx => ctx.db.get(guest)))?.propertyId).toBe(villas[0]);
	});

	it('with an agreed price goes back to that price, its reason, and who set it', async () => {
		const { book, edit, undo, get } = await desk();
		const { id } = await book(0, day(3), day(6), { priceOverride: { total: 2_100_000, reason: 'Long guest' } }), before = await get(id);
		const saved = await edit(id, { checkOut: day(5), priceOverride: null });
		expect((await get(id))?.priceOverride).toBeUndefined();
		await undo(saved);
		expect(without(await get(id))).toEqual(without(before));
	});

	it.each(['a new stay', 'a closed night', 'a guest of another site'])('stays as it is when its old nights were taken since by %s', async who => {
		const { villas, book, edit, undo, get, block, site, everything } = await desk(), read = await site(0);
		const { id } = await book(0, day(3), day(5)), saved = await edit(id, { propertyId: villas[1] });
		if (who === 'a new stay') await book(0, day(4), day(6));
		else if (who === 'a closed night') await block(0, day(4), day(5));
		else await read([day(4), day(6)]);
		const now = await everything(), stay = await get(id);
		await expect(undo(saved)).rejects.toThrow('its old nights were taken since');
		expect([await everything(), await get(id)]).toEqual([now, stay]);
	});

	it('that what came in now covers is paid, and owes the rest again with Undo', async () => {
		const { book, pay, edit, undo, get } = await desk(), { id } = await book(0, day(3), day(5));
		await pay(id, 1_000_000);
		const before = await get(id);
		expect(before).toMatchObject({ status: 'confirmed', paymentStatus: 'pending' });
		const shorter = await edit(id, { checkOut: day(4) });
		expect(await get(id)).toMatchObject({ total: 1_000_000, paymentStatus: 'paid', paidAt: NOW, amountPaid: 1_000_000, receiptNumber: expect.any(String) });
		await undo(shorter);
		expect(without(await get(id), 'receiptNumber')).toEqual(without(before, 'receiptNumber'));
		// A price the money doesn't reach stays open.
		await edit(id, { guests: 1 });
		expect((await get(id))!.paymentStatus).toBe('pending');
	});

	it('goes back over a night another site had closed there before already', async () => {
		const { villas, book, edit, undo, get, site, everything } = await desk(), read = await site(0);
		const { id } = await book(0, day(3), day(5));
		await read([day(4), day(6)]);
		const before = await everything(), saved = await edit(id, { propertyId: villas[1] });
		await undo(saved);
		expect((await get(id))?.propertyId).toBe(villas[0]);
		expect((await everything()).nights).toEqual(before.nights);
	});

	it('can’t be taken back when money went back, or the guest became another one', async () => {
		const { book, edit, undo } = await desk();
		const { id } = await book(0, day(3), day(5)), renamed = await edit(id, { guestName: 'Another Guest', checkOut: day(6) });
		expect(renamed.undo).toBe(false);
		await expect(undo(renamed)).rejects.toThrow('Too late to undo');
	});
});

describe('a stay that leaves early', () => {
	it('is charged the nights slept at the agreed price, and Undo gives the stay, its price and its massages back', async () => {
		const { t, admin, book, edit, undo, get, everything } = await desk();
		const { id } = await book(0, day(0), day(4), { priceOverride: { total: 2_000_000, reason: 'Friend of the house' } });
		await admin.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: id, expectedRevision: (await get(id))!.revision ?? 0, status: 'checked_in' });
		const staffId = await t.run(ctx => ctx.db.insert('staff', { name: 'Dao', role: 'Therapist', color: '#abc', status: 'active', breaks: [], workingHours: [], createdAt: NOW, updatedAt: NOW }));
		const serviceId = await t.run(ctx => ctx.db.insert('services', { slug: 'oil', name: 'Oil', description: '', category: 'Spa', price: 100, currency: 'THB', status: 'active', createdAt: NOW, updatedAt: NOW, staffIds: [staffId], durationMin: 60, bufferMin: 0 }));
		const start = NOW + 3 * 86_400_000, visit = await appointment(t, { staffId, serviceId, start, blockedUntil: start + 60 * MINUTE, bookingId: id });
		const before = await get(id), world = await everything();
		const row = (await t.run(ctx => ctx.db.get(visit)))!;
		const saved = await edit(id, { checkOut: day(1), priceOverride: { total: 500_000, reason: 'Friend of the house' }, leavingEarly: { reason: 'Flight changed', visits: [{ appointmentId: visit, expectedRevision: row.revision ?? 0 }] } });
		expect(await get(id)).toMatchObject({ checkOut: day(1), nights: 1, total: 500_000 });
		expect((await t.run(ctx => ctx.db.get(visit)))?.status).toBe('cancelled');
		expect(saved.undo).toBe(true);
		await undo(saved);
		expect(without(await get(id))).toEqual(without(before));
		const now = await everything();
		expect(now.nights).toEqual(world.nights);
		expect(now.appointments.map(one => without(one, 'updatedAt'))).toEqual(world.appointments.map(one => without(one, 'updatedAt')));
	});
});

describe('a cancelled stay', () => {
	it.each([[true, 0], [true, 300_000], [false, 0]])('is there again as it was, with its nights, money, coupon and bill (confirmed %s, ฿ paid in satang %i)', async (confirmed, paid) => {
		const { book, cancel, undo, get, everything, pay } = await desk();
		const { id } = await book(0, day(3), day(5), confirmed ? { couponCode: 'SAMPLE20' } : { confirmed: false, holdUntilPaid: true });
		if (paid) await pay(id, paid);
		const before = await get(id), world = await everything();
		const saved = await cancel(id, { reason: 'Guest unwell' });
		expect(saved.undo).toBe(true);
		expect((await everything()).nights).toEqual([]);
		await undo(saved);
		expect(without(await get(id), 'confirmationEmailsQueuedAt')).toEqual(without(before, 'confirmationEmailsQueuedAt'));
		const now = await everything();
		expect([now.nights, now.bookingPayments]).toEqual([world.nights, world.bookingPayments]);
		expect(now.couponRedemptions.map(row => [row.state, row.discount])).toEqual(world.couponRedemptions.map(row => [row.state, row.discount]));
		expect(now.coupons.map(coupon => without(coupon, 'updatedAt'))).toEqual(world.coupons.map(coupon => without(coupon, 'updatedAt')));
	});

	it('brings its massages back with it', async () => {
		const { t, book, cancel, undo, everything } = await desk();
		const { id } = await book(0, day(3), day(5)), start = NOW + 4 * 86_400_000;
		const staffId = await t.run(ctx => ctx.db.insert('staff', { name: 'Dao', role: 'Therapist', color: '#abc', status: 'active', breaks: [], workingHours: [], createdAt: NOW, updatedAt: NOW }));
		const serviceId = await t.run(ctx => ctx.db.insert('services', { slug: 'oil', name: 'Oil', description: '', category: 'Spa', price: 100, currency: 'THB', status: 'active', createdAt: NOW, updatedAt: NOW, staffIds: [staffId], durationMin: 60, bufferMin: 0 }));
		const visit = await appointment(t, { staffId, serviceId, start, blockedUntil: start + 60 * MINUTE, bookingId: id }), before = await everything();
		const saved = await cancel(id, { visits: [{ appointmentId: visit, expectedRevision: 0 }] });
		expect((await everything()).appointments).toMatchObject([{ status: 'cancelled' }]);
		await undo(saved);
		const now = await everything();
		expect(now.nights).toEqual(before.nights);
		expect(now.appointments.map(one => without(one, 'updatedAt'))).toEqual(before.appointments.map(one => without(one, 'updatedAt')));
	});

	it('is the same customer’s again, also when the phone would lead to somebody else by now', async () => {
		const { t, book, cancel, undo, get } = await desk();
		const customer = (name: string) => t.run(ctx => ctx.db.insert('customers', { name, phone: '+66911111111', phoneDigits: '66911111111', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
		const maya = await customer('Sample Guest'), { id } = await book(0, day(3), day(5)), before = await get(id);
		expect(before).toMatchObject({ customerId: maya, customerLink: { source: 'auto' } });
		await customer('Other Guest');
		const saved = await cancel(id);
		expect((await get(id))?.customerId).toBeUndefined();
		await undo(saved);
		expect(await get(id)).toMatchObject({ customerId: maya, customerLink: before!.customerLink });
		expect((await get(id))?.customerLinkReview).toBeUndefined();
		// Archived in between: then the contact rule has the say.
		const again = await cancel(id);
		await t.run(ctx => ctx.db.patch(maya, { archivedAt: Date.now() }));
		await undo(again);
		expect((await get(id))?.customerId).not.toBe(maya);
	});

	it('is not there again over a newer stay, nor when money went back', async () => {
		const { book, cancel, undo, get, pay, key } = await desk();
		const first = await book(0, day(3), day(5)), saved = await cancel(first.id);
		await book(0, day(4), day(5));
		await expect(undo(saved)).rejects.toThrow('its old nights were taken since');
		expect((await get(first.id))?.status).toBe('cancelled');
		const second = await book(1, day(3), day(5));
		await pay(second.id, 100_000);
		const refunded = await cancel(second.id, { refunds: [{ amount: 100_000, currency: 'THB', method: 'transfer', reason: 'Guest unwell', idempotencyKey: key() }] });
		expect(refunded.undo).toBe(false);
		await expect(undo(refunded)).rejects.toThrow('Too late to undo');
	});

	it('asked twice, the cancellation and its Undo each count once', async () => {
		const { admin, book, get, t } = await desk();
		const { id } = await book(0, day(3), day(5)), press = { bookingId: id, expectedRevision: (await get(id))!.revision ?? 0, undoKey: 'cancel-press-1' };
		const { cancelStay } = api.bookings.commands.cancelStay, { undoStay } = api.bookings.commands.undoStay;
		expect(await admin.mutation(cancelStay, press)).toEqual({ replayed: false, undo: true });
		expect(await admin.mutation(cancelStay, press)).toEqual({ replayed: true, undo: true });
		await expect(admin.mutation(cancelStay, { ...press, reason: 'Other' })).rejects.toThrow('saved already with other details');
		await admin.mutation(undoStay, { key: press.undoKey });
		const back = await get(id);
		await admin.mutation(undoStay, { key: press.undoKey });
		expect(await get(id)).toEqual(back);
		vi.setSystemTime(NOW + 61 * MINUTE);
		expect(await t.mutation(internal.bookings.maintenance.cleanStaySaves, {})).toBe(2);
	});
});

describe('from the card of a stay', () => {
	it('closes nights in several villas at once and opens them all again, or none when one of them changed since', async () => {
		const { admin, villas, everything, book } = await desk(), { addDateBlocks } = api.bookings.calendar.addDateBlocks, { removeDateBlock } = api.bookings.calendar.removeDateBlock, { updateDateBlock } = api.bookings.calendar.updateDateBlock;
		await book(0, day(3), day(5));
		const before = await everything(), range = { start: day(5), end: day(7), reason: 'Repairs' };
		const close = async () => (await admin.mutation(addDateBlocks, { propertyIds: villas, ...range })).map(({ blockId, propertyId }) => ({ blockId: blockId!, expected: { propertyId, ...range } }));
		const [first, ...also] = await close();
		expect((await everything()).nights).toHaveLength(before.nights.length + 6);
		await admin.mutation(removeDateBlock, { ...first, also });
		expect(await everything()).toEqual(before);
		// Asked again there is nothing left to take back.
		await admin.mutation(removeDateBlock, { ...first, also });
		const [one, ...others] = await close();
		await admin.mutation(updateDateBlock, { blockId: others[1].blockId, propertyId: villas[2], start: day(5), end: day(8), reason: 'Repairs' });
		const now = await everything();
		await expect(admin.mutation(removeDateBlock, { ...one, also: others })).rejects.toThrow('This block changed');
		expect(await everything()).toEqual(now);
	});

	it('books a massage once for one press, and Undo takes it off the stay again', async () => {
		const { t, admin, book, get } = await desk(), { id } = await book(0, day(3), day(5)), stay = await get(id);
		const staffId = await t.run(ctx => ctx.db.insert('staff', { name: 'Dao', role: 'Therapist', color: '#abc', status: 'active', breaks: [], workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '09:00', end: '18:00' })), createdAt: NOW, updatedAt: NOW }));
		const serviceId = await t.run(ctx => ctx.db.insert('services', { slug: 'oil', name: 'Oil', description: '', category: 'Spa', price: 100_000, currency: 'THB', status: 'active', createdAt: NOW, updatedAt: NOW, staffIds: [staffId], durationMin: 60, bufferMin: 0 }));
		const visits = () => t.run(ctx => ctx.db.query('appointments').collect());
		const press = { serviceId, staffId, start: NOW + 4 * 86_400_000, guestName: 'Sample Guest', guestPhone: '66911111111', bookingId: id, undoKey: 'massage-press-1' };
		const { createAppointment } = api.services.commands.createAppointment, saved = await admin.mutation(createAppointment, press);
		expect(await admin.mutation(createAppointment, press)).toEqual(saved);
		expect(await visits()).toMatchObject([{ status: 'booked', bookingId: id }]);
		await expect(admin.mutation(createAppointment, { ...press, guestName: 'Another Guest' })).rejects.toThrow();
		await admin.mutation(api.services.commands.undoTogether.undoTogether, { key: press.undoKey });
		expect(await visits()).toMatchObject([{ status: 'cancelled' }]);
		expect(await get(id)).toEqual(stay);
		// The therapist is free at that time again.
		await admin.mutation(createAppointment, { ...press, undoKey: 'massage-press-2' });
		expect((await visits()).filter(visit => visit.status === 'booked')).toHaveLength(1);
	});
});
