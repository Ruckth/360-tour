// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { at, closeResort, config, day, HOUR, openResort, resort } from '../testing/notifications.test-support';

/** Where bookings hands over to the engine: what staff do on a stay, with sending on. */
beforeEach(openResort);
afterEach(closeResort);

const { updateBooking } = api.bookings.commands.updateBooking;
const { resendBookingEmails } = api.bookings.commands.resendBookingEmails;
const { reopenBooking } = api.bookings.commands.reopenBooking;
const seenOn = day(0);
const CONFIRMED = 'Your stay at Villa Sample is confirmed', CANCELLED = 'Your booking at Villa Sample is cancelled', UPDATED = 'Your booking at Villa Sample was updated';

type World = Awaited<ReturnType<typeof resort>>;
const toOwner = ({ t }: World) => t.run(async (ctx) => (await ctx.db.query('guestEmailDeliveries').collect()).filter((row) => row.kind === 'owner_confirmed').map((row) => row.state));
const shown = async ({ admin }: World, bookingId: Id<'bookings'>) => (await admin.query(api.bookings.admin.getForAdmin, { bookingId, seenOn }))!.confirmationDeliveries;

it('a paid or confirmed stay is confirmed once, and the owner still gets their own email', async () => {
	const world = await resort({}), { admin, book, villa, settle, sent, states } = world;
	const paid = await book();
	await admin.mutation(updateBooking, { bookingId: paid, action: 'markPaid' });
	await settle();
	const confirmed = await book({ propertyId: await villa('other'), guestEmail: 'other@example.com', guestPhone: '' });
	await world.confirm(confirmed);
	await admin.mutation(updateBooking, { bookingId: confirmed, action: 'markPaid' });
	await settle();
	expect([sent(), await states(), await toOwner(world)]).toEqual([[`0 12:00 ${CONFIRMED}`, `0 12:00 ${CONFIRMED}`], ['confirmed sent email:sent', 'confirmed sent email:sent'], ['sent', 'sent']]);
});

it('a language we only noticed: new messages are written in it, today’s emails are not', async () => {
	const languages = async (row?: object) => {
		openResort();
		const { book, confirm, until, mails } = await resort(row);
		await confirm(await book({ noticedLocale: 'fr' }));
		await until(at(9, '12:00'));
		return mails().map((mail) => mail.html.match(/lang="([\w-]+)"/)![1]);
	};
	expect(await languages({})).toEqual(['fr', 'fr', 'fr']);
	expect(await languages()).toEqual(['en', 'en']);
});

it('cancelled, opened again and cancelled again: each is told once', async () => {
	const { admin, book, confirm, cancel, revision, settle, sent } = await resort({});
	const stay = await book();
	await confirm(stay);
	await cancel(stay);
	await admin.mutation(reopenBooking, { bookingId: stay, expectedRevision: await revision(stay), confirmed: true, reason: 'Coming after all' });
	await settle();
	await cancel(stay);
	expect(sent()).toEqual([CONFIRMED, CANCELLED, CONFIRMED, CANCELLED].map((subject) => `0 12:00 ${subject}`));
});

it('an unpaid hold that runs out says nothing, as today', async () => {
	const { t, book, until, sent, states } = await resort({});
	const stay = await book({ unpaidHoldExpiresAt: Date.now() + HOUR });
	await until(at(0, '14:00'), []);
	await t.mutation(internal.bookings.maintenance.expirePending, {});
	await until(at(0, '15:00'), []);
	expect((await t.run((ctx) => ctx.db.get(stay)))!.status).toBe('cancelled');
	expect([sent(), await states()]).toEqual([[], []]);
});

it('an edit the guest sees tells them; notes and prices for staff do not', async () => {
	const { admin, book, confirm, edit, until, sent, settle, revision } = await resort({});
	const stay = await book();
	await confirm(stay);
	await until(at(0, '15:00'), []);
	await admin.mutation(api.bookings.commands.updateNotes.updateNotes, { bookingId: stay, notes: 'Likes the quiet side', expectedRevision: await revision(stay) });
	await settle();
	expect(sent()).toHaveLength(1);
	await edit(stay, { checkIn: day(11), checkOut: day(14) });
	expect(sent()).toEqual([`0 12:00 ${CONFIRMED}`, `0 15:00 ${UPDATED}`]);
});

it('the booking sheet shows how the confirmation went, and sends it again when it failed', async () => {
	const world = await resort({}), { admin, book, confirm, provider, until, settle, sent, states } = world;
	provider.does = 'refuse';
	const stay = await book();
	await confirm(stay);
	expect(await shown(world, stay)).toMatchObject([{ recipient: 'guest', status: 'queued' }, { recipient: 'owner' }]);
	await until(at(0, '13:00'), []);
	const [guest] = await shown(world, stay);
	expect(guest).toMatchObject({ status: 'failed', issue: 'The email provider refused it. Try again later.' });
	provider.does = 'accept';
	await admin.mutation(resendBookingEmails, { bookingId: stay, recipient: 'guest', expectedGeneration: guest.generation, expectedAttempt: guest.attempt });
	await settle();
	expect([sent(), await states()]).toEqual([[`0 13:00 ${CONFIRMED}`], ['confirmed sent email:sent']]);
	expect((await shown(world, stay))[0].status).toBe('accepted');
	// Once it went, another press sends nothing.
	await admin.mutation(resendBookingEmails, { bookingId: stay });
	await settle();
	expect(sent()).toHaveLength(1);
});

it('a corrected address is confirmed to by hand, to the new address only', async () => {
	const world = await resort({}), { admin, t, book, confirm, mails, settle } = world;
	const stay = await book();
	await confirm(stay);
	await t.run((ctx) => ctx.db.patch(stay, { guestEmail: 'new@example.com', guestEmailNormalized: 'new@example.com' }));
	const [guest] = await shown(world, stay);
	await admin.mutation(resendBookingEmails, { bookingId: stay, recipient: 'guest', expectedGeneration: guest.generation, expectedAttempt: guest.attempt });
	await settle();
	expect(mails().map((mail) => String(mail.to))).toEqual(['guest@example.com', 'new@example.com']);
});

it('a confirmation the engine still holds is not sent a second time by hand', async () => {
	const world = await resort({}), { admin, book, confirm, pause, settle, sent } = world;
	await pause();
	const stay = await book();
	await confirm(stay);
	expect((await shown(world, stay))[0]).toEqual({ recipient: 'guest', status: 'queued' });
	await admin.mutation(resendBookingEmails, { bookingId: stay });
	await settle();
	expect(sent()).toEqual([]);
});

it('a message the owner turned off is not sent, also not as today’s email', async () => {
	const { book, confirm, edit, until, sent, states } = await resort({ config: config({ confirmed: { on: false }, changed: { on: false } }) });
	const stay = await book();
	await confirm(stay);
	await edit(stay, { checkIn: day(20), checkOut: day(23) });
	await until(at(1, '12:00'));
	expect([sent(), await states()]).toEqual([[], ['confirmed skipped off', 'changed skipped off']]);
});
