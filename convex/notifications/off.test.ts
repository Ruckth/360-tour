// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../shared/guestProfileOptions';
import { configFrom } from '../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../shared/siteSettings';
import { DAY_MS } from '../shared/time';
import { insertFixture } from '../testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

/**
 * The rule that makes notifications safe to merge: with no settings row, or with sending off, every guest
 * email is the one the app sent before the engine existed: same moment, sender, subject, words, look and
 * provider key. The snapshot was recorded from that code (17fece086) and must never be updated to pass.
 */

const modules = import.meta.glob('/convex/**/*.ts');
/** 12:00 at the resort. */
const start = Date.UTC(2026, 10, 3, 5);
const HOUR = 3_600_000;
const day = (offset: number) => new Date(start + offset * DAY_MS).toISOString().slice(0, 10);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(start);
	for (const [name, value] of Object.entries({
		RESEND_API_KEY: 're_test_only', EMAIL_FROM: 'stay@example.com', OWNER_NOTIFICATION_EMAIL: 'owner@example.com',
		SITE_URL: 'https://resort.example', GUEST_TRIP_VIEW_ENABLED: 'true',
	})) vi.stubEnv(name, value);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

/** Random parts and database ids, which differ between runs, replaced by their name. */
const steady = (value: string) => value.replace(/\/trip\/[A-Za-z0-9_-]{43}/g, '/trip/<token>').replace(/bookingId=[^&"\s]+/g, 'bookingId=<id>')
	.replace(/\d+;?bookings/g, '<id>').replace(/:[0-9a-f]{8}$/, ':<random>');
async function digest(value: string) {
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
	return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Two emails of one moment reach the provider in either order: by time, then by address. */
const inOrder = (mails: unknown[]) => [...(mails as { at: string; to: string }[])].sort((a, b) => a.at.localeCompare(b.at) || String(a.to).localeCompare(String(b.to)));

/** `off`: what the settings row says, when there is one. */
type Off = 'no row' | 'stopped';

async function setup(off: Off) {
	const mails: unknown[] = [];
	vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
		const { html, text, ...head } = JSON.parse(String(init?.body)) as Record<string, string>;
		// Its place in the list is where it came in: two mails of one moment must not swap while they are hashed.
		const mail: Record<string, string> = { at: new Date(Date.now()).toISOString(), ...head, text: steady(text), key: steady(new Headers(init?.headers).get('Idempotency-Key') ?? '') }, count = mails.push(mail);
		mail.html = await digest(steady(html));
		return new Response(JSON.stringify({ id: `email-${count}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
	}));
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { email: 'desk@example.com', emailVerified: true, tokenIdentifier: 'issuer|desk' });
	const propertyId = await t.run(async (ctx) => {
		await seedTestBranch(ctx);
		await ctx.db.insert('siteSettings', {
			key: 'default', businessName: 'Sample Resort', address: '1 Sample Road', contactEmail: 'stay@example.com', contactPhone: '+66 81 000 0000',
			updatedAt: start, updatedByEmail: 'desk@example.com',
		});
		return await ctx.db.insert('properties', {
			slug: 'villa', name: 'Villa Sample', tagline: '', description: '', pricePerNight: 1_000_000, currency: 'THB', maxGuests: 4,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		});
	});
	// Stopped again after it ran, with settings of its own.
	if (off === 'stopped') await t.run(async (ctx) => {
		const config = configFrom(undefined, { ...BOOKING_RULE_DEFAULTS, preArrivalDaysBefore: 1, reviewDaysAfter: 5 });
		await ctx.db.insert('notificationSettings', { key: 'default', on: false, since: start - DAY_MS, config, revision: 4, updatedAt: start, updatedBy: 'desk@example.com' });
	});
	const book = (fields: Partial<Doc<'bookings'>> = {}) => t.run((ctx) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Sample Guest', guestEmail: 'guest@example.com', guestPhone: '+66810000001', checkIn: day(10), checkOut: day(13),
		guests: 2, nights: 3, subtotal: 3_000_000, discountAmount: 0, total: 3_000_000, currency: 'THB', paymentStatus: 'pending', status: 'pending',
		createdAt: start, source: 'web', ...fields,
	}));
	/** Lets time pass; only what the server scheduled runs. */
	const wait = async (ms = 1) => {
		for (let step = 0; step < 4; step += 1) {
			vi.advanceTimersByTime(step === 0 ? ms : 1);
			await t.finishInProgressScheduledFunctions();
		}
	};
	/** The daily lifecycle cron: 09:00 at the resort on that day. */
	const morning = async (offset: number) => {
		vi.setSystemTime(Date.parse(`${day(offset)}T02:00:00Z`));
		// The desk checked out whoever has left: a review request goes only to a guest who came.
		await t.run(async (ctx) => {
			for (const stay of await ctx.db.query('bookings').collect()) if (stay.status === 'confirmed' && stay.checkOut <= day(offset)) await ctx.db.patch(stay._id, { stayStatus: 'checked_out' });
		});
		for (const kind of ['preArrival', 'review'] as const) await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind });
		await t.mutation(internal.notifications.run.tick, {});
		await wait();
	};
	const revision = async (bookingId: Id<'bookings'>) => (await t.run((ctx) => ctx.db.get(bookingId)))!.revision ?? 0;
	/** The engine itself did nothing at all. */
	const idle = async () => expect(await t.run((ctx) => ctx.db.query('notificationJobs').collect())).toEqual([]);
	return { t, admin, propertyId, mails, book, wait, morning, revision, idle };
}

const rangeOffer = {
	version: 'v1', propertyName: 'Villa Sample', propertySlug: 'villa', checkIn: day(10), checkOut: day(13), nights: 3, currency: 'THB',
	minimum: 800_000, maximum: 1_200_000, deposit: 100_000, minimumTotal: 2_400_000, maximumTotal: 3_600_000, dueNow: 300_000,
	conditions: 'Season', termsVersion: 't1', cancellationPolicy: 'Policy', directDiscountPercent: 0,
};

/** One stay from booking to review, then a second one cancelled, through the real staff commands. */
async function wholeStay(locale: MessageLanguage | undefined, off: Off) {
	const { admin, propertyId, mails, book, wait, morning, revision, idle } = await setup(off);
	const stay = { propertyId, guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com' };
	const bookingId = await book({ guestLocale: locale });
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'markPaid' });
	await wait();
	await wait(HOUR);
	await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, ...stay, checkIn: day(11), checkOut: day(14), guests: 3, expectedRevision: await revision(bookingId) });
	await wait();
	for (const offset of [7, 8, 9, 14, 15, 16]) await morning(offset);
	const second = await book({ guestLocale: locale, checkIn: day(30), checkOut: day(32), nights: 2 });
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: second, action: 'confirm' });
	await wait();
	await wait(HOUR);
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: second, action: 'cancel', reason: 'Asked to' });
	await wait();
	await idle();
	return inOrder(mails);
}

it.each(MESSAGE_LANGUAGES)('a stay from booking to review sends today’s emails at today’s times (%s)', async (locale) => {
	expect(await wholeStay(locale, 'no row')).toMatchSnapshot();
});

it('a stay without a language gets English', async () => {
	expect(await wholeStay(undefined, 'no row')).toMatchSnapshot();
});

/** Stays with a price range: open, final, and cancelled with the money back. */
async function rangedStays(guestLocale: MessageLanguage, off: Off) {
	const { t, mails, book, wait, idle } = await setup(off);
	const ranged = { guestLocale, rangeOffer, accessToken: 'pay-token', status: 'confirmed', amountPaid: 500_000 } as const;
	const open = await book({ ...ranged });
	await t.mutation(internal.bookings.emails.sendBookingUpdated, { bookingId: open });
	await wait();
	const priced = await book({ ...ranged, rangeFinal: { rate: 1_000_000, condition: 'Low season', by: 'desk@example.com', at: start }, checkIn: day(20), checkOut: day(23) });
	await t.mutation(internal.bookings.emails.sendBookingUpdated, { bookingId: priced });
	await wait();
	const refunded = await book({
		...ranged, status: 'cancelled', cancelledBy: 'system:stripe', paymentStatus: 'refunded', amountRefunded: 500_000, cancellationEmailQueuedAt: start,
	});
	await t.mutation(internal.bookings.emails.sendCancellation, { bookingId: refunded });
	await wait();
	await idle();
	return inOrder(mails);
}

it.each(['en', 'de', 'th'] as const)('a stay with a price range keeps its price, pay link and refund lines (%s)', async (guestLocale) => {
	expect(await rangedStays(guestLocale, 'no row')).toMatchSnapshot();
});

/** A stay moved after its email, one booked late and reopened, and one entered without telling the guest. */
async function oddStays(off: Off) {
	const { admin, propertyId, mails, book, wait, morning, revision, idle } = await setup(off);
	const stay = { propertyId, guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com', guests: 2 };
	// Moved after the pre-arrival email went: today no second one follows.
	const moved = await book({ checkIn: day(3), checkOut: day(5), nights: 2, status: 'confirmed' });
	await morning(1);
	await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: moved, ...stay, checkIn: day(6), checkOut: day(8), expectedRevision: await revision(moved) });
	await wait();
	for (const offset of [2, 3, 4, 5]) await morning(offset);
	// Booked after 09:00 the day before.
	const late = await book({ checkIn: day(10), checkOut: day(12), nights: 2 });
	vi.setSystemTime(Date.parse(`${day(9)}T08:00:00Z`));
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: late, action: 'confirm' });
	await wait();
	await morning(10);
	// Cancelled, then opened again.
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: late, action: 'cancel' });
	await wait();
	await admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: late, expectedRevision: await revision(late), confirmed: true, reason: 'Coming after all' });
	await wait();
	// Recorded without telling the guest.
	const quiet = await book({ checkIn: day(20), checkOut: day(22), nights: 2, guestEmailsOff: true });
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: quiet, action: 'markPaid' });
	await wait();
	for (const offset of [17, 18, 23]) await morning(offset);
	await idle();
	return inOrder(mails);
}

it('a booking made late, moved, reopened or told not to email behaves as today', async () => {
	expect(await oddStays('no row')).toMatchSnapshot();
});

it.each<[string, (off: Off) => Promise<unknown[]>]>([
	...(['en', 'de', 'th'] as const).flatMap((locale): [string, (off: Off) => Promise<unknown[]>][] => [
		[`a whole stay (${locale})`, (off) => wholeStay(locale, off)], [`price ranges (${locale})`, (off) => rangedStays(locale, off)],
	]),
	['late, moved and reopened', oddStays],
])('with the engine stopped and settings saved, the very same emails: %s', async (_name, run) => {
	const today = await run('no row');
	vi.useRealTimers();
	vi.useFakeTimers();
	vi.setSystemTime(start);
	expect(today.length).toBeGreaterThan(0);
	expect(await run('stopped')).toEqual(today);
});
