// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { inviteProblem, resolveCouponCode } from './marketing/model';
import { syncInviteCoupons } from './marketing/inviteCoupons';
import { commerceTermsOf, readCommerceSettings, readDefaultBranch } from './commerce/model';
import { issueReferralCredit, revokeReferralCredit } from './pos/model';
import { REFERRAL_CREDIT_LABEL } from './pos/private/referralCredit';
import schema from './schema';
import { ENROLLMENT_WORDING_VERSION } from './shared/guestProfileOptions';
import { INVITE_DEFAULT_OFFERS, inviteCodeCandidates, latinCodePrefix, type FriendOffer } from './shared/inviteOffers';
import { posCouponMessage, type PosCouponProblem } from './shared/posCoupons';
import { insertFixture } from './testing/completeFixture.test-support';
import { fixtureGuestTokenHash } from './testing/fixtures.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { takePayment, type Sale } from './testing/takePayment.test-support';

const modules = import.meta.glob('./**/*.ts');
const NOW = Date.parse('2026-11-07T10:00:00Z');
const DAY = 86_400_000;
const weekdays = [0, 1, 2, 3, 4, 5, 6];
let now = NOW;

beforeEach(() => {
	now = NOW;
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	vi.stubEnv('GUEST_INVITES_ENABLED', 'true');
	vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const identity = (name: string, email: string) => ({
	tokenIdentifier: `https://clerk.test|${name}`, subject: name, issuer: 'https://clerk.test', email, emailVerified: true,
});
/** A refused coupon, as every booking and POS path reports it. */
const refused = (attempt: Promise<unknown>, code: string) =>
	expect(attempt).rejects.toMatchObject({ data: { code: 'coupon_unavailable', problem: { code } } });
/** The same refusal when payment starts: the staff words only, as the pay panel shows them. */
const payRefused = (attempt: Promise<unknown>, problem: Extract<PosCouponProblem, { code: 'own_invite' | 'invite_needs_customer' }>['code']) =>
	expect(attempt).rejects.toMatchObject({ data: { code: 'coupon_unavailable', message: posCouponMessage({ code: problem }) } });
/** The linked customer's profile revision as the cashier reviewed it (as posCouponOrders.test.ts). */
const reviewedCustomer = (view: { customer: object | null }) =>
	view.customer && 'revision' in view.customer && typeof view.customer.revision === 'number' ? { expectedCustomerRevision: view.customer.revision } : {};

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	await owner.run(ctx => seedTestBranch(ctx));
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 450000, currency: 'THB', maxGuests: 2,
		bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const customer = (name: string, email: string, phone: string) => t.run(ctx => ctx.db.insert('customers', {
		name, email, emailNormalized: email, phone, phoneDigits: phone.replace(/\D/g, ''), revision: 0,
		createdBy: 'owner@example.com', createdAt: NOW - 400 * DAY, updatedAt: NOW - 400 * DAY,
	}));
	const pastStay = (customerId: Id<'customers'> | undefined, guest: { name: string; email: string; phone: string }, status: 'confirmed' | 'cancelled' = 'confirmed') =>
		t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: guest.name, guestPhone: guest.phone, guestEmail: guest.email, guests: 2, nights: 2,
			subtotal: 900000, discountAmount: 0, total: 900000, currency: 'THB', paymentStatus: 'paid', status, createdAt: NOW - 60 * DAY,
			confirmationCode: `PAST-${guest.name}-${status}`, checkIn: '2026-09-01', checkOut: '2026-09-03',
			...(customerId ? { customerId, customerLink: { source: 'staff' as const, at: NOW - 60 * DAY, by: 'owner@example.com' } } : {}),
		}));
	const mali = { name: 'Mali Srisuk', email: 'mali@example.com', phone: '+66 81 111 0000' };
	const maliId = await customer(mali.name, mali.email, mali.phone);
	const maliGuest = t.withIdentity(identity('mali', mali.email));
	expect(await maliGuest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
	const book = (guest: { name: string; email: string; phone: string }, couponCode: string, dates = { checkIn: '2026-11-20', checkOut: '2026-11-22' }) =>
		owner.mutation(api.bookings.commands.createBooking.createBooking, {
			propertySlug: 'villa', guestName: guest.name, guestPhone: guest.phone, guestEmail: guest.email, guests: 2, couponCode, notifyGuest: false, ...dates,
		});
	/** The guest booking form (source `web`): an unpaid hold that lapses. Signed in when `client` has an identity. */
	const webBook = (guest: { name: string; email: string; phone: string }, couponCode: string, dates = { checkIn: '2026-11-20', checkOut: '2026-11-22' }, client: Pick<typeof t, 'mutation'> = t) =>
		client.mutation(api.bookings.bookings.create, {
			propertySlug: 'villa', guestName: guest.name, guestPhone: guest.phone, guestEmail: guest.email, guests: 2, couponCode, ...dates,
		});
	const preview = (code: string, dates = { checkIn: '2026-11-20', checkOut: '2026-11-22' }) =>
		t.query(api.marketing.public.previewCoupon, { code, propertySlug: 'villa', ...dates });
	const booking = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!;
	const sync = (offers: readonly FriendOffer[], newGuest?: 'no_booking' | 'no_record') =>
		t.run(ctx => syncInviteCoupons(ctx, offers, 'owner@example.com', newGuest));
	const systemCoupons = () => t.run(async ctx => (await ctx.db.query('coupons').take(50)).filter(coupon => coupon.system === 'invite'));
	/** Mali's completed stay makes her eligible; returns her new code. */
	const inviter = async () => {
		await pastStay(maliId, mali);
		const made = await maliGuest.mutation(api.marketing.invites.ensureMine, {});
		return made!.code;
	};
	return { t, owner, propertyId, customer, pastStay, mali, maliId, maliGuest, book, webBook, preview, booking, sync, systemCoupons, inviter };
}

/** A spa desk: one therapist and a ฿1,200 massage; orders as in posCouponOrders.test.ts. */
async function spaDesk(s: Awaited<ReturnType<typeof setup>>) {
	const hours = { workingHours: weekdays.map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: [] };
	const nok = await s.owner.mutation(api.services.commands.createStaff.createStaff, { name: 'Nok', role: 'Therapist', color: '#abc', ...hours });
	const serviceId = await s.owner.mutation(api.services.commands.createService.createService, {
		slug: 'thai-massage', name: 'Thai massage', description: '', category: 'Massage', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [nok],
	});
	const view = (orderId: Id<'orders'>) => s.owner.query(api.pos.orders.getOrder, { orderId }).then(result => result!);
	const sale = async (customerId?: Id<'customers'>) => {
		const { orderId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
		if (customerId) await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
		return orderId;
	};
	const apply = (orderId: Id<'orders'>, code: string) => s.owner.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId, code });
	const pay = async (orderId: Id<'orders'>) => {
		const current = await view(orderId);
		const args: Sale = {
			...reviewedCustomer(current), orderId, idempotencyKey: `pay-${orderId}`, expectedRevision: current.order.revision,
			expectedDue: current.totals.due, tenders: current.totals.due ? [{ method: 'cash', amount: current.totals.due }] : [],
		};
		return takePayment(s.owner, args);
	};
	return { view, sale, apply, pay };
}

type Guest = { name: string; email: string; phone: string };

/**
 * A villa priced by range: a typed code rides the offer until staff set the final rate. Books online with
 * the code, takes the deposit at the desk and finalizes at ฿3,000 a night for 2 nights (direct ฿6,000).
 */
async function rangedStay(s: Awaited<ReturnType<typeof setup>>, guest: Guest, couponCode: string, dates = { checkIn: '2026-11-25', checkOut: '2026-11-27' }) {
	if (!await s.t.run(ctx => ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', 'ranged')).unique())) {
		const propertyId = await s.t.run(ctx => ctx.db.insert('properties', {
			slug: 'ranged', name: 'Ranged Villa', tagline: '', description: '', pricePerNight: 300000, currency: 'THB', maxGuests: 2,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}));
		await s.owner.mutation(api.catalog.properties.update, { propertyId, rangedPrice: { minimum: 300000, maximum: 450000, deposit: 50000, conditions: 'Pool access changes the nightly rate.' } });
	}
	const { bookingId, accessToken } = await s.t.mutation(api.bookings.bookings.create, {
		propertySlug: 'ranged', guestName: guest.name, guestPhone: guest.phone, guestEmail: guest.email, guests: 2, couponCode, ...dates,
	});
	const view = (await s.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken }))!;
	const offer = view.rangeOffer!;
	expect(offer.couponCode).toBe(couponCode);
	await s.owner.mutation(api.bookings.commands.recordPayment.recordPayment, {
		bookingId, expectedRevision: view.rangeRevision!, expectedAmount: offer.dueNow, method: 'cash', idempotencyKey: `deposit-${bookingId}`,
		rangeReview: { version: offer.version, locale: 'en' },
	});
	await s.owner.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
		bookingId, expectedRevision: (await s.booking(bookingId)).revision!, rate: 300000, condition: 'Standard access', offerVersion: offer.version,
	});
	return s.booking(bookingId);
}

/** The chat concierge's quote for a stay at the plain villa, with a code the guest typed in the conversation. */
async function chatQuote(s: Awaited<ReturnType<typeof setup>>, guest: Guest, couponCode: string) {
	const sessionId = await s.t.run(async ctx => {
		const id = await ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel: 'web', visitorPhone: guest.phone.replace(/\D/g, ''), createdAt: NOW });
		await ctx.db.insert('messages', { sessionId: id, role: 'user', content: `Please use coupon ${couponCode}`, timestamp: NOW });
		return id;
	});
	return s.t.mutation(internal.bookings.bookings.prepareChatBooking, {
		sessionId, propertySlug: 'villa', checkIn: '2026-11-20', checkOut: '2026-11-22', guests: 2, guestName: guest.name, guestPhone: guest.phone, couponCode,
	});
}

describe('invite codes', () => {
	it('makes a code from the Latin first name plus 2–3 characters, else GUEST plus 4', () => {
		const fixed = () => 0;
		expect(latinCodePrefix('Mali Srisuk')).toBe('MALI');
		expect(latinCodePrefix('Zoë')).toBe('ZOE');
		expect(latinCodePrefix('Alexandria Smith')).toBe('ALEXAN');
		expect(latinCodePrefix('มะลิ')).toBe('');
		expect(inviteCodeCandidates('Mali Srisuk', fixed).slice(0, 5)).toEqual(['MALIAA', 'MALIAA', 'MALIAA', 'MALIAA', 'MALIAAA']);
		expect(inviteCodeCandidates('มะลิ', fixed)[0]).toBe('GUESTAAAA');
		const random = (() => { let index = 0; return () => (index++ * 0.37) % 1; })();
		for (const code of inviteCodeCandidates('Mali', random)) expect(code).toMatch(/^(MALI[A-Z2-9]{2,3}|GUEST[A-Z2-9]{4})$/);
	});

	it('offers a code only after a completed stay, once, and shows it with the friend offers', async () => {
		const s = await setup();
		expect(await s.t.withIdentity(identity('stranger', 'nobody@example.com')).query(api.marketing.invites.mine, {})).toBeNull();
		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).toMatchObject({ enabled: true, eligible: false, reason: 'no_completed_stay', opens: 0 });
		expect(await s.maliGuest.mutation(api.marketing.invites.ensureMine, {})).toBeNull();
		// A cancelled stay is not a visit; an upcoming one isn't completed yet.
		await s.pastStay(s.maliId, s.mali, 'cancelled');
		expect(await s.maliGuest.mutation(api.marketing.invites.ensureMine, {})).toBeNull();

		const code = await s.inviter();
		expect(code).toMatch(/^MALI[A-Z2-9]{2,3}$/);
		expect(await s.maliGuest.mutation(api.marketing.invites.ensureMine, {})).toEqual({ code, path: `/i/${code}` });
		expect(await s.t.run(ctx => ctx.db.query('referralInviters').collect())).toHaveLength(1);
		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).toMatchObject({
			enabled: true, eligible: true, code, path: `/i/${code}`, opens: 0, firstName: 'Mali',
			terms: { who: 'stayed', bookWithinDays: 30, reward: { kind: 'fixed', amount: 50_000 } },
			share: { channels: ['line', 'whatsapp', 'messenger', 'copy', 'qr'] },
			offers: [
				{ category: 'stays', benefit: { kind: 'fixed', amount: 50_000 }, minimum: { kind: 'nights', nights: 2 } },
				{ category: 'spa', benefit: { kind: 'percent', bps: 1500 }, minimum: { kind: 'none' } },
			],
		});
	});

	it('resolves a link to the first name and offers only; paused, unknown and system codes resolve to nothing', async () => {
		const s = await setup();
		const code = await s.inviter();
		const found = await s.t.query(api.marketing.invites.resolve, { code: code.toLowerCase() });
		// Plus how long the friend has to book and the share buttons; nothing about Mali but her first name.
		expect(Object.keys(found!).sort()).toEqual(['bookWithinDays', 'channels', 'firstName', 'offers']);
		expect(found!.firstName).toBe('Mali');
		expect(await s.t.query(api.marketing.invites.resolve, { code: 'NOPE42' })).toBeNull();
		expect(await s.t.query(api.marketing.invites.resolve, { code: '__invite_stays' })).toBeNull();

		const { rows } = await s.owner.query(api.marketing.invites.listInviters, {});
		expect(rows).toMatchObject([{ code, status: 'active', label: 'Mali Srisuk' }]);
		await expect(s.owner.mutation(api.marketing.invites.setInviterStatus, { inviterId: rows[0]._id, status: 'paused' })).rejects.toThrow(/reason/);
		await s.owner.mutation(api.marketing.invites.setInviterStatus, { inviterId: rows[0]._id, status: 'paused', reason: 'Shared on a coupon site' });
		expect(await s.t.query(api.marketing.invites.resolve, { code })).toBeNull();
		expect(await s.preview(code)).toMatchObject({ couponStatus: 'invalid', problem: { code: 'not_found' } });
		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).toMatchObject({ eligible: false, reason: 'paused' });
		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).not.toHaveProperty('code');
	});

	it('counts human opens under a per-code rate limit; bots and unknown codes count nothing', async () => {
		const s = await setup();
		const code = await s.inviter();
		await s.t.mutation(api.marketing.invites.recordOpen, { code, bot: true });
		await s.t.mutation(api.marketing.invites.recordOpen, { code: 'NOPE42', bot: false });
		for (let index = 0; index < 125; index++) await s.t.mutation(api.marketing.invites.recordOpen, { code, bot: false });
		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).toMatchObject({ opens: 120 });
		now += 61_000;
		await s.t.mutation(api.marketing.invites.recordOpen, { code, bot: false });
		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).toMatchObject({ opens: 121 });
	});
});

describe('friend offers on the coupon path', () => {
	it('resolves ordinary coupons first, then active inviters; system codes are never typeable', async () => {
		const s = await setup();
		const code = await s.inviter();
		const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, {
			code: 'SPA500', benefit: { kind: 'fixed', amount: 50_000 }, scope: 'services', terms: 'Spa only.',
		});
		// A code is never both (saveCoupon refuses an inviter's code), but if one were, the coupon wins.
		await expect(s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code, benefit: { kind: 'fixed', amount: 100 }, scope: 'services' }))
			.rejects.toThrow(/code/i);
		await s.t.run(ctx => ctx.db.insert('referralInviters', { customerId: s.maliId, code: 'SPA500', status: 'active', opens: 0, createdAt: NOW, updatedAt: NOW }));
		const resolved = await s.t.run(async ctx => ({
			coupon: await resolveCouponCode(ctx, ' spa500 ', 'items'),
			invite: await resolveCouponCode(ctx, code.toLowerCase(), 'stay'),
			system: await resolveCouponCode(ctx, '__invite_stays', 'stay'),
			unknown: await resolveCouponCode(ctx, 'NOPE42', 'stay'),
		}));
		expect(resolved.coupon).toEqual({ coupon: expect.objectContaining({ _id: couponId }) });
		expect(resolved.invite).toEqual({ coupon: expect.objectContaining({ code: '__invite_stays' }), invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' } });
		expect(resolved.system).toBeNull();
		expect(resolved.unknown).toBeNull();
		expect(await s.preview('__invite_stays')).toMatchObject({ couponStatus: 'invalid', problem: { code: 'not_found' } });
		await refused(s.book({ name: 'Nok', email: 'nok@example.com', phone: '+66 82 222 3333' }, '__INVITE_STAYS'), 'not_found');

		// Hidden from the Coupons admin and pickers, still in the table.
		const listed = await s.owner.query(api.marketing.queries.listCoupons, {});
		expect(listed.map(row => row.code)).toEqual(['SPA500']);
		expect(await s.systemCoupons()).toHaveLength(2);
	});

	it('never assigns a friend-offer system coupon to a partner', async () => {
		const s = await setup();
		await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
		const campaignId = await s.owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
		const affiliateId = await s.owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: 'Anna', slug: 'anna', campaignId, contactEmail: 'anna@example.com' });
		for (const coupon of await s.systemCoupons()) {
			await expect(s.owner.mutation(api.marketing.commands.assignCoupon.assignCoupon, { affiliateId, couponId: coupon._id }))
				.rejects.toMatchObject({ data: { code: 'coupon_not_found' } });
		}
		expect((await s.systemCoupons()).map(coupon => coupon.affiliateId)).toEqual([undefined, undefined]);
	});

	it('counts invite refusals under the friend offer with their own reasons', async () => {
		const s = await setup();
		const code = await s.inviter();
		await s.t.mutation(api.marketing.report.noteCouponRefusal, { code: code.toLowerCase(), problem: 'own_invite', surface: 'booking' });
		await s.owner.mutation(api.marketing.report.noteCouponRefusal, { code, problem: 'invite_used', surface: 'pos' });
		// Unknown codes and typed system codes stay unknown.
		await s.t.mutation(api.marketing.report.noteCouponRefusal, { code: 'NOPE42', problem: 'not_new_guest', surface: 'booking' });
		await s.t.mutation(api.marketing.report.noteCouponRefusal, { code: '__invite_stays', problem: 'sold_out', surface: 'booking' });
		const offer = Object.fromEntries((await s.systemCoupons()).map(coupon => [coupon.inviteCategory, coupon._id]));
		expect(await s.owner.query(api.marketing.report.couponRefusals, { couponId: offer.stays })).toMatchObject({
			total: 1, byProblem: [{ problem: 'own_invite', count: 1 }], bySurface: [{ surface: 'booking', count: 1 }],
		});
		expect(await s.owner.query(api.marketing.report.couponRefusals, { couponId: offer.spa })).toMatchObject({
			total: 1, byProblem: [{ problem: 'invite_used', count: 1 }], bySurface: [{ surface: 'pos', count: 1 }],
		});
		const unknown = await s.t.run(ctx => ctx.db.query('couponRefusalDays').withIndex('by_couponId_and_day', q => q.eq('couponId', undefined)).take(10));
		expect(unknown).toMatchObject([{ problem: 'not_found', surface: 'booking', count: 2 }]);
	});

	it('books a stay with an invite: friend offer price, invite code on the stay, a hold on the system coupon', async () => {
		const s = await setup();
		const code = await s.inviter();
		const nok = { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' };
		expect(await s.preview(code.toLowerCase())).toMatchObject({ couponStatus: 'applied', couponDiscount: 50_000, total: 850_000 });
		// The stays offer needs two nights.
		expect(await s.preview(code, { checkIn: '2026-11-20', checkOut: '2026-11-21' })).toMatchObject({ couponStatus: 'invalid', problem: { code: 'min_nights', minNights: 2 } });
		await refused(s.book(nok, code, { checkIn: '2026-11-20', checkOut: '2026-11-21' }), 'min_nights');

		const bookingId = await s.book(nok, code.toLowerCase());
		const stay = await s.booking(bookingId);
		expect(stay).toMatchObject({ subtotal: 900_000, discountAmount: 50_000, total: 850_000 });
		expect(stay.promotion).toMatchObject({ code, discount: 50_000, invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' } });
		const [stays] = await s.systemCoupons();
		const redemption = await s.t.run(ctx => ctx.db.get(stay.promotion!.redemptionId!));
		expect(redemption).toMatchObject({ couponId: stays._id, state: 'held', discount: 50_000 });
	});

	it('reopens a cancelled friend-offer stay only while the guest may still use the offer', async () => {
		const s = await setup();
		const code = await s.inviter();
		const nok = { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' };
		const cancel = async (bookingId: Id<'bookings'>) => s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, {
			bookingId, expectedRevision: (await s.booking(bookingId)).revision ?? 0, reason: 'Guest cancelled', notifyGuest: false,
		});
		const reopen = async (bookingId: Id<'bookings'>) => s.owner.mutation(api.bookings.commands.reopenBooking.reopenBooking, {
			bookingId, expectedRevision: (await s.booking(bookingId)).revision!, confirmed: false, reason: 'Guest returned', notifyGuest: false,
		});
		const redemption = (bookingId: Id<'bookings'>) => s.t.run(async ctx => ctx.db.get((await ctx.db.get(bookingId))!.promotion!.redemptionId));

		const first = await s.book(nok, code);
		await cancel(first);
		// Nothing else took the offer: the stay reopens at its invite price.
		await reopen(first);
		expect(await redemption(first)).toMatchObject({ state: 'held' });
		await cancel(first);
		const second = await s.book(nok, code, { checkIn: '2026-12-01', checkOut: '2026-12-03' });
		expect((await s.booking(second)).promotion).toMatchObject({ code, invite: { code } });
		await refused(reopen(first), 'not_new_guest');
		expect(await s.booking(first)).toMatchObject({ status: 'cancelled' });
		expect(await redemption(first)).toMatchObject({ state: 'released' });
	});

	it('lets a friend retry once their own unpaid online hold has lapsed, not while it still holds', async () => {
		const s = await setup();
		const code = await s.inviter();
		const nok = { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' };
		const later = { checkIn: '2026-12-01', checkOut: '2026-12-03' };
		const abandoned = await s.webBook(nok, code);
		await refused(s.webBook(nok, code, later), 'not_new_guest');
		// The hold has run out; expiry hasn't swept it yet.
		now += 2 * DAY;
		expect(await s.booking(abandoned.bookingId)).toMatchObject({ status: 'pending', paymentStatus: 'pending' });
		const retry = await s.webBook(nok, code, later);
		expect((await s.booking(retry.bookingId)).promotion).toMatchObject({ code, invite: { code } });
	});

	it('treats a signed-in guest online as the POS treats the order customer: their own record is not an earlier one', async () => {
		const s = await setup();
		const code = await s.inviter();
		const dao = { name: 'Dao New', email: 'dao@example.com', phone: '+66 85 555 6666' };
		const daoGuest = s.t.withIdentity(identity('dao', dao.email));
		expect(await daoGuest.mutation(api.pos.guestEnrollment.enroll, { name: dao.name, agreement: ENROLLMENT_WORDING_VERSION })).toMatchObject({ status: 'linked', created: true });
		// Anonymous, the sign-up record is someone already known (the default `no_record` rule).
		await refused(s.webBook(dao, code), 'not_new_guest');
		const { bookingId } = await s.webBook(dao, code, undefined, daoGuest);
		expect((await s.booking(bookingId)).promotion).toMatchObject({ code, invite: { code } });

		// A signed-in guest with an earlier stay is still not new.
		const lek = { name: 'Lek Back', email: 'lek@example.com', phone: '+66 83 333 4444' };
		const lekId = await s.customer(lek.name, lek.email, lek.phone);
		await s.pastStay(lekId, lek);
		const lekGuest = s.t.withIdentity(identity('lek', lek.email));
		expect(await lekGuest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
		await refused(s.webBook(lek, code, { checkIn: '2026-12-01', checkOut: '2026-12-03' }, lekGuest), 'not_new_guest');
	});

	it('refuses the inviter, returning guests (both new-guest modes) and a second friend offer', async () => {
		const s = await setup();
		const code = await s.inviter();
		// own_invite: the inviter's email or phone.
		await refused(s.book(s.mali, code), 'own_invite');
		await refused(s.book({ ...s.mali, name: 'Mali', email: 'other@example.com' }, code), 'own_invite');

		// not_new_guest: an earlier stay that wasn't cancelled, in both modes.
		const returning = { name: 'Lek', email: 'lek@example.com', phone: '+66 83 333 4444' };
		await s.pastStay(undefined, returning);
		await refused(s.book(returning, code), 'not_new_guest');
		// A guest with a customer record but no stay: refused under `no_record` (the default), welcome under `no_booking`.
		const known = { name: 'Pim', email: 'pim@example.com', phone: '+66 84 444 5555' };
		const pimId = await s.customer(known.name, known.email, known.phone);
		await refused(s.book(known, code), 'not_new_guest');
		await s.sync(INVITE_DEFAULT_OFFERS, 'no_booking');
		await refused(s.book(returning, code), 'not_new_guest');
		expect(await s.preview(code)).toMatchObject({ couponStatus: 'applied' });

		// invite_used: Pim's paid spa receipt used a friend offer, so her stay can't use another.
		const desk = await spaDesk(s);
		const orderId = await desk.sale(pimId);
		expect(await desk.apply(orderId, code)).toMatchObject({ code, discount: 18_000 });
		await desk.pay(orderId);
		await refused(s.book(known, code), 'invite_used');
		// The rule is bounded and per guest: a stranger still can.
		const problem = await s.t.run(async ctx => inviteProblem(ctx, {
			invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' },
			guest: { emailNormalized: 'new@example.com', phoneDigits: '66899999999' }, version: { newGuest: 'no_record', onePerGuest: true },
		}));
		expect(problem).toBeNull();
	});

	it('knows the inviter by phone however the Thai number is written', async () => {
		const s = await setup();
		const code = await s.inviter(); // Mali's profile phone: +66 81 111 0000
		const asMali = (phone: string) => ({ name: 'M', email: `m${phone.replace(/\D/g, '')}@example.com`, phone });
		await refused(s.book(asMali('081 111 0000'), code), 'own_invite');
		await refused(s.book(asMali('66811110000'), code), 'own_invite');
		await s.t.run(ctx => ctx.db.patch(s.maliId, { phone: '081-111-0000', phoneDigits: '0811110000' }));
		await refused(s.book(asMali('+66 81 111 0000'), code), 'own_invite');
		const check = (phoneDigits: string) => s.t.run(ctx => inviteProblem(ctx, {
			invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' },
			guest: { emailNormalized: 'new@example.com', phoneDigits }, version: { newGuest: 'no_record', onePerGuest: true },
		}));
		expect(await check('66811110000')).toEqual({ code: 'own_invite' });
		expect(await check('0811110001')).toBeNull();
	});

	it('sets a ranged stay\'s final price with the friend offer, or the direct price when the guest can\'t use it', async () => {
		const s = await setup();
		const code = await s.inviter();
		const friend = await rangedStay(s, { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' }, code);
		expect(friend).toMatchObject({ subtotal: 600_000, discountAmount: 50_000, total: 550_000 });
		expect(friend.promotion).toMatchObject({ code, discount: 50_000, invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' } });
		// The deposit is money taken, so the use counts at once.
		expect(await s.t.run(ctx => ctx.db.get(friend.promotion!.redemptionId))).toMatchObject({ state: 'consumed', discount: 50_000 });

		// The inviter's own code is left off, like any code that doesn't apply.
		const own = await rangedStay(s, s.mali, code, { checkIn: '2026-12-05', checkOut: '2026-12-07' });
		expect(own).toMatchObject({ subtotal: 600_000, discountAmount: 0, total: 600_000 });
		expect(own.promotion).toBeUndefined();
	});

	it('quotes the stays friend offer in chat and books it with the invite', async () => {
		const s = await setup();
		const code = await s.inviter();
		const quote = await chatQuote(s, { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' }, code);
		expect(quote).toMatchObject({ total: 850_000, discountAmount: 50_000, coupon: { code, status: 'applied', discount: 50_000 } });
		const confirmed = await s.t.mutation(api.bookings.bookings.confirmProposal, { token: quote.confirmToken });
		if (confirmed.needsReview) throw new Error('Expected a confirmed booking');
		expect((await s.booking(confirmed.bookingId)).promotion).toMatchObject({ code, discount: 50_000, invite: { customerId: s.maliId, code, via: 'typed' } });
	});

	it('applies the spa offer to a POS order, keeps the invite code through refresh and payment, and refuses the inviter', async () => {
		const s = await setup();
		const code = await s.inviter();
		const desk = await spaDesk(s);
		const friendId = await s.customer('Nok Friend', 'nok@example.com', '+66 82 222 3333');
		const orderId = await desk.sale(friendId);
		expect(await desk.apply(orderId, code.toLowerCase())).toMatchObject({ code, discount: 18_000 });
		expect((await desk.view(orderId)).order.promotion).toMatchObject({ code, invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' } });
		await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Water', price: 10_000 } }); // refreshOrder
		expect((await desk.view(orderId)).promotion).toMatchObject({ code, discount: 18_000, problem: null });
		await desk.pay(orderId);
		const paid = await desk.view(orderId);
		expect(paid.order.promotion).toMatchObject({ code, invite: { code }, redemptionId: expect.any(String) });
		const spa = (await s.systemCoupons()).find(coupon => coupon.inviteCategory === 'spa')!;
		expect(spa).toMatchObject({ used: 1, discountGranted: 18_000 });

		const own = await desk.sale(s.maliId);
		await refused(desk.apply(own, code), 'own_invite');
		// Applied for a friend, then the inviter linked instead: the order shows it and payment refuses.
		const daoId = await s.customer('Dao Friend', 'dao@example.com', '+66 85 555 6666');
		const late = await desk.sale(daoId);
		expect(await desk.apply(late, code)).toMatchObject({ code, discount: 18_000 });
		await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: late, customerId: s.maliId });
		expect((await desk.view(late)).promotion).toMatchObject({ code, discount: 0, problem: { code: 'own_invite' } });
		await payRefused(desk.pay(late), 'own_invite');
		expect((await desk.view(late)).order.status).not.toBe('paid');
	});

	it('keeps the friend offer an open order holds when the offer is removed or invites go off; guest rules still apply', async () => {
		const s = await setup();
		const code = await s.inviter();
		const desk = await spaDesk(s);
		const nokOrder = await desk.sale(await s.customer('Nok Friend', 'nok@example.com', '+66 82 222 3333'));
		const daoOrder = await desk.sale(await s.customer('Dao Friend', 'dao@example.com', '+66 85 555 6666'));
		for (const orderId of [nokOrder, daoOrder]) expect(await desk.apply(orderId, code)).toMatchObject({ code, discount: 18_000 });

		// The owner removes the spa offer: a new sale can't use it...
		await s.sync(INVITE_DEFAULT_OFFERS.filter(offer => offer.category !== 'spa'));
		await refused(desk.apply(await desk.sale(await s.customer('Pim Friend', 'pim@example.com', '+66 84 444 5555')), code), 'not_active');
		// ...but orders that hold it keep their price (the frozen version), through a change and at payment.
		await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId: nokOrder, item: { kind: 'extra', name: 'Water', price: 10_000 } });
		expect((await desk.view(nokOrder)).promotion).toMatchObject({ code, discount: 18_000, problem: null });
		await s.sync([]); // invites off
		await desk.pay(nokOrder);
		expect((await desk.view(nokOrder)).order).toMatchObject({ status: 'paid', promotion: { code, discount: 18_000 } });

		// The guest rules still apply to a held offer: the inviter linked instead is refused at payment.
		await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: daoOrder, customerId: s.maliId });
		expect((await desk.view(daoOrder)).promotion).toMatchObject({ code, discount: 0, problem: { code: 'own_invite' } });
		await payRefused(desk.pay(daoOrder), 'own_invite');
	});

	it('refuses a friend offer on a walk-in sale or a profile with no phone or email, at apply and at payment', async () => {
		const s = await setup();
		const code = await s.inviter();
		const desk = await spaDesk(s);
		// No one to check: not even the inviter could be told apart from a friend.
		await refused(desk.apply(await desk.sale(), code), 'invite_needs_customer');
		const nameless = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Walk-in', revision: 0, createdBy: 'owner@example.com', createdAt: NOW, updatedAt: NOW }));
		await refused(desk.apply(await desk.sale(nameless), code), 'invite_needs_customer');

		// Applied for a friend, then the profile removed: the order shows why and payment refuses.
		const friendId = await s.customer('Dao Friend', 'dao@example.com', '+66 85 555 6666');
		const orderId = await desk.sale(friendId);
		expect(await desk.apply(orderId, code)).toMatchObject({ code, discount: 18_000 });
		await s.owner.mutation(api.pos.commands.unlinkCustomer.unlinkCustomer, { orderId });
		expect((await desk.view(orderId)).promotion).toMatchObject({ discount: 0, problem: { code: 'invite_needs_customer' } });
		await payRefused(desk.pay(orderId), 'invite_needs_customer');
		// Payment re-checks even when the stored order looks fine.
		await s.t.run(async ctx => {
			const order = (await ctx.db.get(orderId))!;
			await ctx.db.patch(orderId, { promotion: { ...order.promotion!, discount: 18_000, problem: undefined } });
		});
		await payRefused(desk.pay(orderId), 'invite_needs_customer');
		expect((await desk.view(orderId)).order.status).not.toBe('paid');
	});

	it('picks the larger saving when spa and dining are both offered on one order', async () => {
		const s = await setup();
		const code = await s.inviter();
		await s.sync([...INVITE_DEFAULT_OFFERS, { id: 'dining', category: 'dining', benefit: { kind: 'percent', bps: 1000 }, minimum: { kind: 'none' } }]);
		const pick = (lines: { kind: 'service' | 'product'; amount: number }[]) =>
			s.t.run(async ctx => (await resolveCouponCode(ctx, code, 'items', { lines }))?.coupon.inviteCategory);
		expect(await pick([{ kind: 'service', amount: 120_000 }])).toBe('spa');
		expect(await pick([{ kind: 'service', amount: 120_000 }, { kind: 'product', amount: 300_000 }])).toBe('dining');
	});

	it('syncs one system coupon per category with a new version only when the offer changes', async () => {
		const s = await setup();
		await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
		expect(await s.t.mutation(internal.marketing.invites.ensureDefaults, {})).toBe(false);
		const versions = () => s.t.run(async ctx => {
			const rows = [];
			for (const coupon of (await ctx.db.query('coupons').take(50)).filter(row => row.system)) {
				rows.push(...await ctx.db.query('couponVersions').withIndex('by_coupon_and_version', q => q.eq('couponId', coupon._id)).collect());
			}
			return rows;
		});
		expect(await versions()).toEqual([
			expect.objectContaining({ version: 1, scope: 'accommodation', benefit: { kind: 'fixed', amount: 50_000 }, minNights: 2, newGuest: 'no_record', onePerGuest: true }),
			expect.objectContaining({ version: 1, scope: 'services', eligibleKinds: ['service', 'addon'], benefit: { kind: 'percent', percent: 1500 }, newGuest: 'no_record', onePerGuest: true }),
		]);
		await s.sync(INVITE_DEFAULT_OFFERS);
		expect(await versions()).toHaveLength(2);

		const richer: FriendOffer[] = [{ ...INVITE_DEFAULT_OFFERS[0], benefit: { kind: 'fixed', amount: 80_000 } },
			{ id: 'dining', category: 'dining', benefit: { kind: 'percent', bps: 1000 }, minimum: { kind: 'spend', amount: 100_000 } }];
		await s.sync(richer);
		const byCategory = Object.fromEntries((await s.systemCoupons()).map(coupon => [coupon.inviteCategory, coupon]));
		expect(byCategory.stays).toMatchObject({ status: 'active', currentVersion: 2 });
		expect(byCategory.spa).toMatchObject({ status: 'paused', currentVersion: 1 });
		expect(byCategory.dining).toMatchObject({ status: 'active', currentVersion: 1, code: '__invite_dining' });
		expect(await versions()).toEqual(expect.arrayContaining([
			expect.objectContaining({ couponId: byCategory.stays._id, version: 2, benefit: { kind: 'fixed', amount: 80_000 } }),
			expect.objectContaining({ couponId: byCategory.dining._id, eligibleKinds: ['product'], minEligibleSubtotal: 100_000 }),
		]));
		// Offering spa again, unchanged, reactivates version 1.
		await s.sync([...richer, INVITE_DEFAULT_OFFERS[1]]);
		expect((await s.systemCoupons()).find(coupon => coupon.inviteCategory === 'spa')).toMatchObject({ status: 'active', currentVersion: 1 });
	});
});

describe('either switch off', () => {
	// Invites go live only when rewards can be recorded: GUEST_INVITES_ENABLED and AFFILIATE_PROGRAMME_ENABLED.
	it.each(['GUEST_INVITES_ENABLED', 'AFFILIATE_PROGRAMME_ENABLED'])('%s off behaves exactly as today: invite codes are unknown, coupons unchanged, guest endpoints inert', async (name) => {
		const s = await setup();
		const code = await s.inviter();
		const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, {
			code: 'STAY10', benefit: { kind: 'percent', percent: 1000 }, scope: 'accommodation', terms: 'Stays only.',
		});
		await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
		vi.stubEnv(name, 'false');

		expect(await s.maliGuest.query(api.marketing.invites.mine, {})).toEqual({ enabled: false });
		expect(await s.maliGuest.mutation(api.marketing.invites.ensureMine, {})).toBeNull();
		expect(await s.t.query(api.marketing.invites.resolve, { code })).toBeNull();
		await s.t.mutation(api.marketing.invites.recordOpen, { code, bot: false });
		expect((await s.t.run(ctx => ctx.db.query('referralInviters').first()))!.opens).toBe(0);
		expect(await s.owner.query(api.marketing.invites.programmeSummary, { period: 'month' })).toMatchObject({ enabled: false, opened: 0 });

		expect(await s.preview(code)).toMatchObject({ couponStatus: 'invalid', problem: { code: 'not_found' } });
		await refused(s.book({ name: 'Nok', email: 'nok@example.com', phone: '+66 82 222 3333' }, code), 'not_found');
		const bookingId = await s.book({ name: 'Nok', email: 'nok@example.com', phone: '+66 82 222 3333' }, ' stay10 ');
		const stay = await s.booking(bookingId);
		expect(stay.promotion).toMatchObject({ code: 'STAY10', discount: 90_000 });
		expect(stay.promotion).not.toHaveProperty('invite');
		const desk = await spaDesk(s);
		await refused(desk.apply(await desk.sale(), code), 'not_found');
		const quote = await chatQuote(s, { name: 'Lek', email: 'lek@example.com', phone: '+66 83 333 4444' }, code);
		expect(quote).toMatchObject({ total: 900_000, discountAmount: 0, coupon: { code, status: 'invalid', problem: { code: 'not_found' } } });
		const ranged = await rangedStay(s, { name: 'Pim', email: 'pim@example.com', phone: '+66 84 444 5555' }, code);
		expect(ranged).toMatchObject({ discountAmount: 0, total: 600_000 });
		expect(ranged.promotion).toBeUndefined();
	});
});

describe('referral credit', () => {
	it('issues expiring resort credit once per credit, shows it in the Wallet and revokes what is left', async () => {
		const s = await setup();
		const creditId = await s.t.run(ctx => ctx.db.insert('affiliateCredits', {
			sourceKey: 'booking:test', snapshot: { capturedAt: NOW, candidates: [], flags: [] }, state: 'approved',
			eligibleNet: 1_000_000, approvedNet: 1_000_000, eligible: true, revision: 1, createdAt: NOW, updatedAt: NOW,
		}));
		const expiresAt = NOW + 180 * DAY;
		const issue = (changes: { expiresAt?: number; amount?: number } = {}) => s.t.run(async ctx => {
			const branch = await readDefaultBranch(ctx);
			const settings = await readCommerceSettings(ctx);
			return issueReferralCredit(ctx, {
				customerId: s.maliId, amount: 30_000, expiresAt, creditId, actor: 'system:test', ...changes,
				commerce: { branchId: branch!._id, settingsRevision: settings.revision, terms: commerceTermsOf(settings) },
			});
		});
		await expect(issue({ expiresAt: NOW - 1 })).rejects.toThrow(/expire in the future/);
		await expect(issue({ amount: -1 })).rejects.toThrow();
		const voucherId = await issue();
		expect(await issue()).toBe(voucherId);
		expect(await s.t.run(ctx => ctx.db.get(voucherId))).toMatchObject({
			faceValue: 30_000, paidBalance: 0, goodwillBalance: 30_000, effectiveExpiresAt: expiresAt, status: 'active',
			customerId: s.maliId, name: REFERRAL_CREDIT_LABEL, source: { kind: 'referral', creditId },
		});
		const wallet = () => s.maliGuest.query(api.pos.guestAccount.wallet, { today: '2026-11-07' }).then(view => view!.items);
		expect(await wallet()).toEqual([expect.objectContaining({ kind: 'voucher', label: 'Resort credit · from invites', balance: 30_000, state: 'active', expiresAt })]);

		now = expiresAt + 1;
		expect(await wallet()).toEqual([expect.objectContaining({ label: REFERRAL_CREDIT_LABEL, state: 'expired' })]);
		now = NOW;

		await expect(s.t.run(ctx => revokeReferralCredit(ctx, { voucherId, actor: 'owner@example.com', reason: '  ' }))).rejects.toThrow(/reason/);
		expect(await s.t.run(ctx => revokeReferralCredit(ctx, { voucherId, actor: 'owner@example.com', reason: 'Friend stay refunded' }))).toBe(30_000);
		expect(await s.t.run(ctx => revokeReferralCredit(ctx, { voucherId, actor: 'owner@example.com', reason: 'Again' }))).toBe(0);
		expect(await s.t.run(ctx => ctx.db.get(voucherId))).toMatchObject({ goodwillBalance: 0, status: 'revoked' });
		const entries = await s.t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q => q.eq('voucherId', voucherId)).collect());
		expect(entries.map(entry => [entry.kind, entry.after.goodwill])).toEqual([['issue', 30_000], ['revoke', 0]]);
	});
});
