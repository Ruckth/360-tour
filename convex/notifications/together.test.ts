// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { at, spa } from '../testing/appointments.test-support';
import { closeResort, openResort } from '../testing/notifications.test-support';

/** What guests hear of massages booked, moved and taken back in one go. */
beforeEach(openResort);
afterEach(closeResort);

const commands = api.services.commands;

async function together() {
	const world = await spa({});
	const { admin, settle, serviceId, staffId, otherStaffId, appointmentRevision } = world;
	const guest = { guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com' };
	const book = async (days: number, time: string, key: string) => {
		const booked = await admin.mutation(commands.bookTogether.bookTogether, { key, start: at(days, time), people: [{ serviceId, staffId, ...guest }, { serviceId, staffId: otherStaffId, ...guest }] });
		await settle();
		return booked.map(one => one.appointmentId);
	};
	const move = async (ids: Id<'appointments'>[], days: number, time: string, key: string, tellGuest: boolean) => {
		const people = await Promise.all(ids.map(async (appointmentId, i) => ({ appointmentId, expectedRevision: await appointmentRevision(appointmentId), staffId: [staffId, otherStaffId][i] })));
		await admin.mutation(commands.moveTogether.moveTogether, { key, start: at(days, time), tellGuest, people });
		await settle();
	};
	const cancel = async (ids: Id<'appointments'>[], key: string, tellGuest: boolean) => {
		const people = await Promise.all(ids.map(async appointmentId => ({ appointmentId, expectedRevision: await appointmentRevision(appointmentId) })));
		await admin.mutation(commands.cancelTogether.cancelTogether, { key, tellGuest, reason: 'Guest unwell', people });
		await settle();
	};
	const undo = async (key: string) => { await admin.mutation(commands.undoTogether.undoTogether, { key }); await settle(); };
	const subjects = () => world.mails().map(mail => mail.subject);
	return { ...world, book, move, cancel, undo, subjects };
}

it('two booked together are one message; taken back at once, there is none', async () => {
	const { book, undo, gathered, subjects } = await together();
	await book(2, '14:00', 'booking-one');
	await gathered();
	expect(subjects()).toHaveLength(1);
	await book(3, '14:00', 'booking-two');
	await undo('booking-two');
	await gathered();
	expect(subjects()).toHaveLength(1);
});

it('a move is told only with the tick, and then once for both', async () => {
	const { book, move, gathered, subjects, mails } = await together();
	const ids = await book(2, '14:00', 'booking-one');
	await gathered();
	await move(ids, 2, '16:00', 'move-one', false);
	await gathered();
	expect(subjects()).toHaveLength(1);
	await move(ids, 3, '17:00', 'move-two', true);
	await gathered();
	expect(subjects()).toHaveLength(2);
	expect(mails()[1].text).toContain('17:00');
});

it('a move that was told and is taken back: nothing before the message went, the old time again after it', async () => {
	const { book, move, undo, gathered, subjects, mails, until } = await together();
	const ids = await book(2, '14:00', 'booking-one');
	await gathered();
	await move(ids, 2, '16:00', 'move-one', true);
	await undo('move-one');
	await gathered();
	expect(subjects()).toHaveLength(1);
	await move(ids, 2, '16:00', 'move-two', true);
	await until(Date.now() + 7 * 60_000, []);
	expect(subjects()).toHaveLength(2);
	await undo('move-two');
	await gathered();
	expect(subjects()).toHaveLength(3);
	expect(mails()[2].text).toContain('14:00');
});

it('a quiet move that is taken back says nothing either, and reminders name the old time', async () => {
	const { book, move, undo, until, subjects } = await together();
	const ids = await book(2, '14:00', 'booking-one');
	await until(Date.now() + 20 * 60_000, []);
	await move(ids, 2, '16:00', 'move-one', false);
	await undo('move-one');
	await until(at(2, '13:30'), [8, 10, 12, 14]);
	expect(subjects().slice(1)).toEqual(['Reminder: your appointments on Thu, Nov 5, 2026', 'Today 14:00, in 2 hours']);
});

it('a quiet cancellation that is taken back says nothing, and the reminders still come', async () => {
	const { book, cancel, undo, until, subjects } = await together();
	const ids = await book(2, '14:00', 'booking-one');
	await until(Date.now() + 20 * 60_000, []);
	await cancel(ids, 'cancel-one', false);
	await undo('cancel-one');
	await until(at(2, '13:30'), [8, 10, 12, 14]);
	expect(subjects().slice(1)).toEqual(['Reminder: your appointments on Thu, Nov 5, 2026', 'Today 14:00, in 2 hours']);
});

it('a quiet cancellation taken back before the guest heard of the booking: they hear of it once', async () => {
	const { book, cancel, undo, gathered, subjects, mails } = await together();
	const ids = await book(2, '14:00', 'booking-one');
	await cancel(ids, 'cancel-one', false);
	await undo('cancel-one');
	await gathered();
	expect(subjects()).toHaveLength(1);
	expect(mails()[0].text).toContain('14:00');
});

it('a cancellation that was told and is taken back: the guest hears that it stands again', async () => {
	const { book, cancel, undo, gathered, subjects, mails, until } = await together();
	const ids = await book(2, '14:00', 'booking-one');
	await gathered();
	await cancel(ids, 'cancel-one', true);
	await until(Date.now() + 7 * 60_000, []);
	expect(subjects()).toHaveLength(2);
	await undo('cancel-one');
	await gathered();
	expect(subjects()).toHaveLength(3);
	expect(mails()[2].text).toContain('14:00');
});
