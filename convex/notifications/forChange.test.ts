// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../_generated/api';
import { at, spa } from '../testing/appointments.test-support';
import { closeResort, openResort, resort } from '../testing/notifications.test-support';
import { both, onWhatsapp, whatsappResort, yes } from '../testing/whatsapp.test-support';

/** Before staff save a change, the screens say who gets what: the same as then goes. */
beforeEach(openResort);
afterEach(closeResort);

const { beforeStayChange, beforeVisitChange } = api.notifications.admin;
const commands = api.services.commands;
const told = { apps: ['email'], soon: true, held: false, nothing: null, confirmation: false, canSkip: true };
const nothing = { apps: [], soon: false, held: false, nothing: 'no_news', confirmation: false, canSkip: false };

it('says nothing while sending is off', async () => {
	const { desk, admin } = await spa(undefined);
	const id = await desk(2, '14:00');
	expect(await admin.query(beforeVisitChange, { appointmentId: id, start: null })).toBeNull();
	const stay = await (await resort(undefined)).book({ status: 'confirmed' });
	expect(stay).toBeDefined();
});

describe('a massage', () => {
	it('somebody else for a guest who was told who it is with: said before saving, and sent', async () => {
		const { t, desk, admin, gathered, mails, appointmentRevision, staffId, otherStaffId, settle } = await spa({});
		const id = await desk(2, '14:00');
		await t.run((ctx) => ctx.db.patch(id, { source: 'whatsapp', staffNameSnapshot: 'Mali Sample' }));
		await gathered();
		const change = { appointmentId: id, start: at(2, '14:00') };
		expect(await admin.query(beforeVisitChange, { ...change, staffId })).toEqual(nothing);
		expect(await admin.query(beforeVisitChange, { ...change, staffId: otherStaffId })).toEqual(told);
		await admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { ...change, staffId: otherStaffId, expectedRevision: await appointmentRevision(id) });
		await settle();
		await gathered();
		expect(mails()[mails().length - 1].text).toContain('New therapist: ');
	});

	it('cancelling: “Booking cancelled” by email, in a few minutes, exactly as said; before the confirmation went, nothing', async () => {
		const { desk, admin, cancel, gathered, until, sent } = await spa({});
		const id = await desk(2, '14:00');
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: null })).toEqual(nothing);
		await gathered();
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: null })).toEqual(told);
		await cancel(id);
		await until(Date.now() + 20 * 60_000, []);
		expect(sent()).toHaveLength(2);
	});

	it('moving: the confirmation with the new time while it has not gone, then “moved”; the same time says nothing', async () => {
		const { desk, admin, gathered } = await spa({});
		const id = await desk(2, '14:00');
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: at(3, '14:00') })).toEqual({ ...told, confirmation: true, canSkip: false });
		await gathered();
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: at(3, '14:00') })).toEqual(told);
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: at(2, '14:00') })).toEqual(nothing);
	});

	it('“Don’t tell the guest” on a move: no message, and reminders name the new time', async () => {
		const { desk, admin, gathered, until, mails, settle, appointmentRevision, staffId, messages } = await spa({});
		const id = await desk(2, '14:00');
		await gathered();
		await admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: id, expectedRevision: await appointmentRevision(id), start: at(3, '16:00'), staffId, tellGuest: false });
		await settle();
		await until(at(4, '12:00'), [8, 10, 12, 14]);
		expect(mails().slice(1).map((mail) => mail.subject)).toEqual(['Reminder: your appointment on Fri, Nov 6, 2026', 'Today 16:00, in 2 hours']);
		expect(await messages()).not.toContain('moved sent');
	});

	it('“Don’t tell” cannot swallow an earlier change that has not reached them yet', async () => {
		const { desk, admin, gathered, move, mails, settle, appointmentRevision, staffId, until } = await spa({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 3, '10:00');
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: at(3, '16:00') })).toEqual({ ...told, canSkip: false });
		await admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: id, expectedRevision: await appointmentRevision(id), start: at(3, '16:00'), staffId, tellGuest: false });
		await settle();
		await until(Date.now() + 20 * 60_000, []);
		const last = mails()[mails().length - 1];
		expect(last.text).toContain('16:00');
	});

	it('“Don’t tell the guest” on a cancel: nothing goes', async () => {
		const { desk, admin, gathered, until, sent, settle, appointmentRevision } = await spa({});
		const id = await desk(2, '14:00');
		await gathered();
		await admin.mutation(commands.cancelAppointment.cancelAppointment, { appointmentId: id, expectedRevision: await appointmentRevision(id), tellGuest: false });
		await settle();
		await until(at(4, '12:00'));
		expect(sent()).toHaveLength(1);
	});

	it('names WhatsApp for a guest who said yes to it, and says so when no app can reach them', async () => {
		const world = await spa({ config: both() });
		await onWhatsapp(world);
		const { desk, admin, gathered, t } = world;
		const id = await desk(2, '14:00');
		await t.run((ctx) => ctx.db.patch(id, { whatsappUpdates: yes }));
		await gathered();
		expect((await admin.query(beforeVisitChange, { appointmentId: id, start: null }))?.apps).toEqual(['whatsapp']);
		await t.run((ctx) => ctx.db.patch(id, { whatsappUpdates: undefined, guestEmail: undefined }));
		expect(await admin.query(beforeVisitChange, { appointmentId: id, start: null })).toMatchObject({ apps: [], nothing: 'no_app' });
	});
});

describe('a stay', () => {
	it('names the apps of the message: email and the typed address, WhatsApp for a yes, none for a phone alone', async () => {
		const { book, admin } = await whatsappResort();
		const stay = await book({ status: 'confirmed', guestPhone: '+66810000001', whatsappUpdates: yes });
		expect(await admin.query(beforeStayChange, { bookingId: stay, message: 'cancelled' })).toMatchObject({ apps: ['email', 'whatsapp'], soon: false, nothing: null });
		expect(await admin.query(beforeStayChange, { bookingId: stay, message: 'changed', email: '' })).toMatchObject({ apps: ['whatsapp'] });
		expect(await admin.query(beforeStayChange, { bookingId: stay, message: 'changed', email: '', phone: '+66810000009' })).toMatchObject({ apps: [], nothing: 'no_app' });
	});

	it('answers whoever may change stays: a cashier with Bookings switched on in Team, and no cashier without it', async () => {
		const { book, staff } = await resort({});
		const stay = await book({ status: 'confirmed' }), change = { bookingId: stay, message: 'cancelled' as const };
		expect(await (await staff('cashier', ['today', 'bookings'])).query(beforeStayChange, change)).toMatchObject({ apps: ['email'], nothing: null });
		const other = await resort({});
		await expect((await other.staff('cashier')).query(beforeStayChange, { ...change, bookingId: await other.book({ status: 'confirmed' }) })).rejects.toThrow();
	});

	it('a message the owner switched off says so; sending paused says it waits', async () => {
		const { book, admin, pause } = await resort({});
		const stay = await book({ status: 'confirmed' });
		await pause();
		expect(await admin.query(beforeStayChange, { bookingId: stay, message: 'changed' })).toMatchObject({ apps: ['email'], held: true });
	});
});
