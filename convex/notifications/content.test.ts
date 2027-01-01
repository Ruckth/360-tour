// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { internal } from '../_generated/api';
import { GUEST_EMAIL_COPY } from '../bookings/model';
import type { Doc, Id } from '../_generated/dataModel';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../shared/guestProfileOptions';
import { STAY_MESSAGES, type StayMessage } from '../shared/notifications/types';
import { insertFixture } from '../testing/completeFixture.test-support';
import { at, closeResort, day, HOUR, openResort, resort, when } from '../testing/notifications.test-support';
import { notifyStay } from './model';
import { writeEmail } from './private/apps/email';
import { stayContent } from './private/content';
import { STAY_COPY } from './private/copy';
import { staySubject } from './private/subjects';

beforeEach(openResort);
afterEach(closeResort);

type World = Awaited<ReturnType<typeof resort>>;
const LINK = 'https://resort.example/trip/sample';
/** One message about this stay, as the email a guest would get. */
const email = async ({ t }: World, bookingId: Id<'bookings'>, message: StayMessage, more = true) => await t.run(async (ctx) => {
	const stay = (await ctx.db.get(bookingId))!, subject = await staySubject(ctx, stay);
	const content = await stayContent(ctx, message, subject, { locale: stay.guestLocale ?? 'en', link: LINK, more });
	return { ...(await writeEmail(ctx, 'guest@example.com', content))!, values: content.values };
});

const rangeOffer = {
	version: 'v1', propertyName: 'Villa Sample', propertySlug: 'villa', checkIn: day(10), checkOut: day(13), nights: 3, currency: 'THB',
	minimum: 800_000, maximum: 1_200_000, deposit: 100_000, minimumTotal: 2_400_000, maximumTotal: 3_600_000, dueNow: 300_000,
	conditions: 'Season', termsVersion: 't1', cancellationPolicy: 'Policy', directDiscountPercent: 0,
};

describe.each(MESSAGE_LANGUAGES)('in %s', (guestLocale) => {
	it('every message is complete, in that language and only about this booking', async () => {
		const world = await resort({}), stay = await world.book({ status: 'confirmed', guestLocale, amountPaid: 1_000_000, accessToken: 'pay-token' });
		const english = await world.book({ status: 'confirmed', guestLocale: 'en', amountPaid: 1_000_000, accessToken: 'pay-token' });
		for (const message of STAY_MESSAGES) {
			const mail = await email(world, stay, message);
			for (const part of [mail.subject, mail.text, mail.html]) expect(part, message).not.toMatch(/\{\w+\}|undefined|\[object|NaN/);
			expect(`${mail.subject} ${mail.text}`, message).toContain('Villa Sample');
			expect(mail.html, message).toContain(`lang="${guestLocale}"`);
			if (guestLocale === 'en') expect(mail.text, message).not.toMatch(/offer|discount|% off|invite|coupon/i);
			else expect((await email(world, english, message)).subject, message).not.toBe(mail.subject);
		}
		expect((await email(world, stay, 'pay')).text).toContain((await email(world, stay, 'pay')).values.amountDue);
	});

	it('the final price of a stay with a price range says so when the code took nothing off, and nothing else does', async () => {
		const world = await resort({}), final = { rate: 1_000_000, condition: 'Low season', by: 'desk@example.com', at: at(0, '12:00') };
		const priced = (rangeFinal: Doc<'bookings'>['rangeFinal']) => world.book({ status: 'confirmed', guestLocale, amountPaid: 500_000, accessToken: 'pay-token', rangeOffer: { ...rangeOffer, couponCode: 'SPA10' }, rangeFinal });
		const [expired, better, used] = [await priced({ ...final, couponNotUsed: { code: 'sold_out' } }), await priced({ ...final, couponNotUsed: { code: 'direct_better' } }), await priced({ ...final, couponApplied: true })];
		const lines = Object.values(GUEST_EMAIL_COPY[guestLocale].codeNotUsed).map((line) => line.replace('{code}', 'SPA10'));
		const said = async (bookingId: Id<'bookings'>, message: StayMessage) => { const { text } = await email(world, bookingId, message); return lines.map((line) => text.includes(line)); };
		expect([await said(expired, 'changed'), await said(better, 'changed'), await said(used, 'changed')]).toEqual([[true, false], [false, true], [false, false]]);
		// Paid in full by the deposit, the final price is told by the confirmation.
		expect([await said(better, 'confirmed'), await said(better, 'arrive')]).toEqual([[false, true], [false, false]]);
	});

	it('the check-out message gives the free late check-out that the Terms promise, and none when the usual time is that late', async () => {
		const world = await resort({}), leave = async (checkOutLocal: string) => await email(world, await world.book({ status: 'confirmed', guestLocale, policySnapshot: { policyRevision: 1, cancellationText: null, checkInLocal: '15:00', checkOutLocal, at: at(0, '12:00') } }), 'leave');
		const [early, late] = [await leave('11:00'), await leave('14:00')], promise = STAY_COPY[guestLocale].leave.late.replace('{time}', '14:00');
		expect([early.text.includes('11:00'), early.text.includes(promise), early.values.lateCheckOutTime]).toEqual([true, true, '14:00']);
		expect([late.text.includes('14:00'), late.text.includes(promise), late.values.lateCheckOutTime]).toEqual([true, false, '']);
	});

	it.each(['confirmed', 'changed'] as const)('the %s message says when the door opens and closes, and where it is', async (message) => {
		const world = await resort({}), { text } = await email(world, await world.book({ status: 'confirmed', guestLocale: 'en' }), message);
		for (const line of ['Check-in is from 14:00 on Fri, Nov 13, 2026.', 'Check-out is by 11:00 on Mon, Nov 16, 2026.', 'Your direct booking includes free late check-out until 14:00.', 'Address: 1 Sample Road', 'Contact: +66 81 000 0000 · stay@example.com']) expect(text).toContain(line);
	});

	/** The words of every email about these stays, sent the way the app sends them today or by the engine. */
	const words = async (engine: boolean) => {
		const { t, book, confirm, cancel, edit, settle, mails } = await resort(engine ? {} : undefined);
		const change = async (bookingId: Id<'bookings'>) => {
			if (engine) await t.run((ctx) => notifyStay(ctx, bookingId, 'changed'));
			else await t.mutation(internal.bookings.emails.sendBookingUpdated, { bookingId });
			await settle();
		};
		const stay = await book({ guestLocale });
		await confirm(stay);
		await edit(stay, { checkIn: day(11), checkOut: day(14) });
		await cancel(stay);
		const ranged = { guestLocale, rangeOffer, accessToken: 'pay-token', status: 'confirmed', amountPaid: 500_000 } as const satisfies Partial<Doc<'bookings'>>;
		await change(await book({ ...ranged }));
		await change(await book({ ...ranged, checkIn: day(20), checkOut: day(23), rangeFinal: { rate: 1_000_000, condition: 'Low season', by: 'desk@example.com', at: at(0, '12:00') } }));
		// Cancelled because the villa was gone when the payment came in, and paid back.
		const refunded = await book({ ...ranged, status: 'cancelled', cancelledBy: 'system:stripe', paymentStatus: 'refunded', amountRefunded: 500_000, cancellationEmailQueuedAt: at(0, '12:00') });
		if (engine) await t.run((ctx) => notifyStay(ctx, refunded, 'cancelled'));
		else await t.mutation(internal.bookings.emails.sendCancellation, { bookingId: refunded });
		await settle();
		const same = (text: string) => text.replace(/\/trip\/[\w-]{43}/g, '/trip/<token>').replace(/bookingId=[^&"\s]+/g, 'bookingId=<id>');
		return mails().map((mail) => ({ subject: mail.subject, lines: same(mail.text).split('\n').filter(Boolean) }));
	};

	it('says all that today’s emails say, but for the line on what follows', async () => {
		const today = await words(false);
		closeResort();
		openResort();
		const engine = await words(true);
		expect(engine.map((mail) => mail.subject)).toEqual(today.map((mail) => mail.subject));
		const gone = today.map((mail, index) => mail.lines.filter((line) => !engine[index].lines.includes(line)));
		expect(gone.map((lines) => lines.length)).toEqual([1, 0, 0, 0, 0, 0]);
	});
});

describe('for this guest', () => {
	/** A ride booked for this stay, at that hour, with the flight they gave. */
	const ride = async ({ t }: World, bookingId: Id<'bookings'>, start: number, answers?: { airport: boolean; flight?: string }) => await t.run(async (ctx) => {
		const serviceId = await ctx.db.insert('services', {
			slug: 'airport-transfer', name: 'Airport ride', description: '', category: 'Transfer', durationMin: 60, bufferMin: 0, price: 1000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1,
		});
		const staffId = await ctx.db.insert('staff', { name: 'Driver', role: 'Driver', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
		const appointmentId = await insertFixture(ctx, 'appointments', {
			serviceId, staffId, bookingId, start, end: start + HOUR, blockedUntil: start + HOUR, guestName: 'Sample Guest', guestPhone: '', price: 1000, currency: 'THB', paymentStatus: 'unpaid', status: 'booked', source: 'admin', confirmationCode: 'RIDE', accessToken: 'ride', createdAt: 1,
		});
		if (answers) await ctx.db.insert('appointmentIntakeAnswers', { appointmentId, subject: 'activity', revision: 1, snapshot: { revision: 'r', fields: [] }, bookingAnswers: answers });
	});
	const THREE = { checkIn: day(10), checkOut: day(13), nights: 3 }, TWO = { checkIn: day(10), checkOut: day(12), nights: 2 };
	const CARD = 'https://tdac.immigration.go.th';

	it.each<[string, { guestLocale?: MessageLanguage }, boolean]>([
		['from abroad', { guestLocale: 'de' }, true], ['who never chose a language', {}, true], ['whose language is Thai', { guestLocale: 'th' }, false],
	])('someone %s and the arrival card', async (_name, fields, expected) => {
		const world = await resort({}), stay = await world.book({ status: 'confirmed', ...THREE, ...fields });
		expect((await email(world, stay, 'before')).text.includes(CARD)).toBe(expected);
		// Only in the message three days ahead: a week ahead it is too early to fill in.
		for (const message of ['confirmed', 'trip', 'arrive', 'leave', 'after'] as const) expect((await email(world, stay, message)).text, message).not.toContain(CARD);
	});

	it('a free pick-up is offered from three nights; without a ride nobody is promised a driver', async () => {
		const world = await resort({});
		const long = await email(world, await world.book({ status: 'confirmed', ...THREE }), 'trip'), short = await email(world, await world.book({ status: 'confirmed', ...TWO }), 'trip');
		expect(long.text).toContain('free airport pick-up');
		expect(short.text).not.toMatch(/pick-up|flight/);
		expect(long.text + short.text).not.toContain('driver');
	});

	it.each<[string, number, { airport: boolean; flight?: string } | undefined, RegExp | null]>([
		['on arrival day without a flight', at(10, '13:00'), undefined, /Your airport ride is booked\. What is your flight number/],
		['on arrival day with one', at(10, '13:00'), { airport: true, flight: 'AB 123' }, null],
		['on arrival day, from the station', at(10, '13:00'), { airport: false }, null],
		['after midnight, for a late flight', at(11, '00:30'), undefined, /Your airport ride is booked\. What is your flight number/],
		['after midnight with a flight: the pick-up is not offered again', at(11, '00:30'), { airport: true, flight: 'AB 123' }, null],
		['only for the way back', at(12, '09:00'), undefined, null],
		['only for the way back, after one night', at(11, '09:00'), undefined, null],
	])('a ride %s', async (name, start, answers, question) => {
		const world = await resort({}), nights = name.endsWith('one night') ? { checkIn: day(10), checkOut: day(11), nights: 1 } : name.startsWith('after midnight') ? THREE : TWO;
		const stay = await world.book({ status: 'confirmed', ...nights });
		await ride(world, stay, start, answers);
		for (const message of ['trip', 'before'] as const) {
			const { text } = await email(world, stay, message);
			if (question) expect(text).toMatch(question);
			else expect(text).not.toMatch(/flight|driver/);
		}
	});

	it('someone Thai with nothing to arrange gets no message a week ahead; once they book a ride it asks for the flight', async () => {
		const { t, book, until, sent, jobs } = await resort({});
		const none = await book({ status: 'confirmed', guestLocale: 'th', ...TWO });
		await until(at(5, '12:00'));
		expect(sent()).toEqual([]);
		await ride({ t } as World, none, at(10, '13:00'));
		await until(at(7, '12:00'));
		expect((await jobs()).map(({ message, due }) => [message, when(due)])).toEqual([['trip', '5 18:00'], ['before', '7 09:00']]);
		expect(sent()).toHaveLength(2);
	});

	it('check-in and check-out times are the ones they booked with', async () => {
		const world = await resort({});
		const stay = await world.book({ status: 'confirmed', policySnapshot: { policyRevision: 1, cancellationText: null, checkInLocal: '16:30', checkOutLocal: '10:15', at: at(0, '12:00') } });
		expect((await email(world, stay, 'arrive')).text).toContain('Check-in is from 16:30');
		expect((await email(world, stay, 'before')).text).toContain('Check-in is from 16:30');
		expect((await email(world, stay, 'leave')).text).toContain('Check-out is by 10:15');
		expect((await email(world, stay, 'leave')).text).toContain('Your direct booking includes free late check-out until 14:00.');
	});

	it('a confirmation says that more follows only when it does', async () => {
		const world = await resort({}), stay = await world.book({ status: 'confirmed' });
		expect((await email(world, stay, 'confirmed', true)).text).toContain('We will write to you again before you arrive.');
		for (const more of [true, false]) expect((await email(world, stay, 'confirmed', more)).text).not.toContain('a few days before');
		expect((await email(world, stay, 'confirmed', false)).text).not.toContain('write to you again');
	});
});

it('brings a picture of the villa, and none of a stand-in, for a villa without one or for a message about two villas', async () => {
	const world = await resort({}), stay = await world.book({ status: 'confirmed' }), other = await world.book({ status: 'confirmed', propertyId: await world.villa('villa-two') });
	const photo = (images: string[], two = false) => world.t.run(async (ctx) => {
		const mine = (await ctx.db.get(stay))!;
		await ctx.db.patch(mine.propertyId, { images });
		return (await stayContent(ctx, 'before', await staySubject(ctx, mine), { locale: 'en', link: LINK, more: true, ...(two ? { also: [(await ctx.db.get(other))!] } : {}) })).photo ?? null;
	});
	expect([await photo(['/garden-image.webp', '/villas/one.webp', '/villas/two.webp']), await photo(['/garden-image.webp']), await photo([]), await photo(['/villas/one.webp'], true)]).toEqual(['/villas/one.webp', null, null, null]);
});
