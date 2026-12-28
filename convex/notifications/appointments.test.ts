// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { MESSAGE_LANGUAGES } from '../shared/guestProfileOptions';
import { appointmentEvent } from '../shared/notifications/appointment';
import { at, config, spa } from '../testing/appointments.test-support';
import { closeResort, day, openResort } from '../testing/notifications.test-support';
import { APPOINTMENT_COPY } from './private/copy';

beforeEach(openResort);
afterEach(closeResort);

const commands = api.services.commands;
const seenOn = day(0);
const BOOKED = 'Your appointment on Thu, Nov 5, 2026 is booked';

describe('off, nothing about appointments changes', () => {
	it.each([
		['no settings row', undefined],
		['settings saved and sending off', { on: false }],
	])('%s: booking, moving and cancelling writes no message and schedules nothing', async (_name, row) => {
		const { t, desk, move, cancel, until, tick, jobs, mails } = await spa(row);
		const first = await desk(2, '14:00'), second = await desk(2, '16:00');
		await move(first, 3, '10:00');
		await cancel(second);
		await tick();
		await until(at(4, '12:00'));
		const scheduled = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
		expect([await jobs(), mails(), scheduled.filter((job) => job.name.startsWith('notifications/'))]).toEqual([[], [], scheduled.filter((job) => job.name === 'notifications/run:tick')]);
	});

	it('during maintenance nothing is made', async () => {
		const { desk, jobs } = await spa({});
		vi.stubEnv('ARCH_RESET_PAUSED', '1');
		// The desk's own commands refuse during maintenance; a write of the server's own still passes the hook.
		await desk(2, '14:00').catch(() => null);
		vi.stubEnv('ARCH_RESET_PAUSED', '');
		expect(await jobs()).toEqual([]);
	});
});

describe('one appointment', () => {
	it('is confirmed after a short wait, reminded the day before and two hours before', async () => {
		const { t, admin, desk, gathered, until, sent, mails, messages } = await spa({});
		const addOnId = await t.run((ctx) => ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: 30_000, currency: 'THB', durationMin: 15, categories: ['Spa'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 }));
		const id = await desk(2, '14:00', { addOnIds: [addOnId] });
		await admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, {
			appointmentId: id, expectedRevision: 0, guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com', notes: 'Bad back, private note',
		});
		expect(sent()).toEqual([]);
		await gathered();
		expect(sent()).toEqual([`0 12:05 ${BOOKED}`]);
		const [{ text, to }] = mails();
		expect(to).toBe('guest@example.com');
		for (const part of ['Hi Sample Guest,', 'Service: Thai massage', 'Day: Thu, Nov 5, 2026', 'Time: 14:00', 'Length: 75 min', 'Extras: Hot stones', 'Price: ฿1,800', 'Where: 1 Sample Road', 'Reply to this email']) expect(text).toContain(part);
		// A desk booking never named the therapist, and no link, note or other wording goes along.
		for (const part of ['Mali', 'private note', '/trip/', 'Koh Samui']) expect(text).not.toContain(part);
		await until(at(2, '15:00'), [8, 9, 10, 11, 12, 13, 14]);
		expect(sent()).toEqual([`0 12:05 ${BOOKED}`, '1 10:00 Reminder: your appointment on Thu, Nov 5, 2026', '2 12:00 Reminder: your appointment on Thu, Nov 5, 2026']);
		expect(await messages()).toEqual(['booked sent', 'remind sent', 'remind sent']);
	});

	it('tells a move once, and says nothing when only the therapist changes', async () => {
		const { desk, move, gathered, sent, mails, otherStaffId } = await spa({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 2, '14:00', otherStaffId);
		await gathered();
		expect(sent()).toHaveLength(1);
		await move(id, 3, '10:00', otherStaffId);
		await move(id, 3, '11:00', otherStaffId);
		await gathered();
		expect(sent().slice(1)).toEqual([expect.stringContaining('Your appointment has changed')]);
		expect(mails()[1].text).toContain('Time: 11:00');
		expect(mails()[1].text).toContain('Fri, Nov 6, 2026');
	});

	it('moved before the confirmation went: the confirmation says the new time, and no change', async () => {
		const { desk, move, gathered, mails, messages } = await spa({});
		const id = await desk(2, '14:00');
		await move(id, 2, '16:00');
		await gathered();
		expect([mails().map((mail) => mail.subject), await messages()]).toEqual([[BOOKED], ['booked sent']]);
		expect(mails()[0].text).toContain('Time: 16:00');
		expect(mails()[0].text).not.toContain('14:00');
	});

	it('cancelled before anything went out says nothing; cancelled later says it once, without the staff remark', async () => {
		const { desk, cancel, gathered, until, sent, mails, messages } = await spa({});
		await cancel(await desk(3, '14:00'));
		await gathered();
		expect([sent(), await messages()]).toEqual([[], ['booked skipped never_told']]);
		const id = await desk(2, '14:00');
		await gathered();
		await cancel(id);
		await gathered();
		await until(at(3, '12:00'));
		expect(sent().map((line) => line.slice(line.indexOf(' Y') + 1))).toEqual([BOOKED, 'Your appointment on Thu, Nov 5, 2026 is cancelled']);
		expect(mails()[1].text).not.toContain('remark');
	});

	it('brought back after the cancellation went, it is confirmed again', async () => {
		const { admin, desk, cancel, gathered, sent, appointmentRevision, settle } = await spa({});
		const id = await desk(2, '14:00');
		await gathered();
		await cancel(id);
		await gathered();
		await admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: id, expectedRevision: await appointmentRevision(id), status: 'booked', reason: 'Wrong one', effectiveAt: Date.now() });
		await settle();
		await gathered();
		expect(sent().map((line) => line.includes('cancelled') ? 'off' : 'booked')).toEqual(['booked', 'off', 'booked']);
	});
});

describe('several on one day are one message', () => {
	it('booked one after another: one confirmation and one reminder each time, listing all', async () => {
		const { desk, gathered, until, sent, mails, messages } = await spa({});
		await desk(2, '10:00');
		await gathered4();
		await desk(2, '15:00');
		await desk(2, '13:00');
		await gathered();
		await until(at(2, '18:00'), [8, 9, 10, 11, 12, 13, 14, 15]);
		expect(sent().map((line) => line.slice(0, line.indexOf(' ', 2) + 1) + line.split(': ')[0].split(' ').slice(2).join(' '))).toHaveLength(3);
		expect(mails().map((mail) => mail.subject)).toEqual(['Your appointments on Thu, Nov 5, 2026 are booked', 'Reminder: your appointments on Thu, Nov 5, 2026', 'Reminder: your appointments on Thu, Nov 5, 2026']);
		for (const mail of mails()) for (const time of ['10:00', '13:00', '15:00']) expect(mail.text).toContain(`Time: ${time}`);
		expect((await messages()).sort()).toEqual([
			'booked sent', 'booked skipped together', 'booked skipped together',
			'remind sent', 'remind sent', 'remind skipped together', 'remind skipped together', 'remind skipped together', 'remind skipped together',
		]);
		async function gathered4() {
			// Within the wait: the next one starts it again.
			await until(Date.now() + 4 * 60_000, []);
		}
	});

	it('one cancelled during the wait is left out; one moved to another day gets its own messages', async () => {
		const { desk, move, cancel, gathered, until, mails } = await spa({});
		const first = await desk(2, '10:00'), second = await desk(2, '13:00');
		await desk(2, '15:00');
		await cancel(first);
		await gathered();
		expect(mails()).toHaveLength(1);
		expect(mails()[0].text).toContain('Time: 13:00');
		expect(mails()[0].text).not.toContain('Time: 10:00');
		await move(second, 4, '13:00');
		await gathered();
		await until(at(4, '18:00'), [9, 10, 11, 13]);
		expect(mails().slice(1).map((mail) => [mail.subject, mail.text.match(/Time: \d\d:\d\d/g)])).toEqual([
			['Your appointment has changed', ['Time: 13:00']],
			['Reminder: your appointment on Thu, Nov 5, 2026', ['Time: 15:00']],
			['Reminder: your appointment on Thu, Nov 5, 2026', ['Time: 15:00']],
			['Reminder: your appointment on Sat, Nov 7, 2026', ['Time: 13:00']],
			['Reminder: your appointment on Sat, Nov 7, 2026', ['Time: 13:00']],
		]);
	});

	it('cancelling the first after its reminder was claimed for the day sends no second reminder', async () => {
		const { desk, cancel, gathered, until, mails } = await spa({});
		const first = await desk(3, '10:00');
		await desk(3, '13:00');
		await gathered();
		await until(at(2, '10:30'));
		await cancel(first);
		await gathered();
		await until(at(2, '18:00'), [11, 12, 14]);
		expect(mails().filter((mail) => mail.subject.startsWith('Reminder'))).toHaveLength(1);
	});

	it('one that changes while the email waits for another try is written again without it', async () => {
		const { desk, cancel, until, gathered, provider, mails } = await spa({});
		const first = await desk(2, '10:00');
		await desk(2, '13:00');
		provider.does = 'busy';
		await until(Date.now() + 6 * 60_000, []);
		await cancel(first);
		provider.does = 'accept';
		await until(Date.now() + 60 * 60_000, []);
		await gathered();
		const booked = mails().filter((mail) => mail.subject.includes('booked'));
		expect(booked).toHaveLength(1);
		expect(booked[0].text).not.toContain('Time: 10:00');
		expect(booked[0].text).toContain('Time: 13:00');
	});

	it('two guests on one day each get their own', async () => {
		const { desk, gathered, mails } = await spa({});
		await desk(2, '10:00');
		await desk(2, '13:00', { guestName: 'Other Guest', guestPhone: '+66810000002', guestEmail: 'other@example.com' });
		await gathered();
		expect(mails().map((mail) => [String(mail.to), mail.text.match(/Time: \d\d:\d\d/g)])).toEqual([['guest@example.com', ['Time: 10:00']], ['other@example.com', ['Time: 13:00']]]);
	});
});

describe('a cancellation and the confirmation before it', () => {
	const subjects = (list: { subject: string; text: string }[]) => list.map((mail) => [mail.subject.includes('cancelled') ? 'off' : 'booked', mail.text.match(/Time: \d\d:\d\d/g)]);

	it('cancelled while the confirmation is tried again: it lists only what is still booked, and no cancellation follows', async () => {
		const { desk, cancel, until, provider, mails, messages } = await spa({});
		const first = await desk(2, '10:00');
		await desk(2, '13:00');
		provider.does = 'busy';
		await until(Date.now() + 5.5 * 60_000, []);
		await cancel(first);
		provider.does = 'accept';
		await until(Date.now() + 60 * 60_000, []);
		expect(subjects(mails())).toEqual([['booked', ['Time: 13:00']]]);
		expect(await messages()).toContain('dropped skipped never_told');
	});

	it('the only one, cancelled while its confirmation is tried again: nothing at all', async () => {
		const { desk, cancel, until, provider, mails } = await spa({});
		const only = await desk(2, '10:00');
		provider.does = 'busy';
		await until(Date.now() + 5.5 * 60_000, []);
		await cancel(only);
		provider.does = 'accept';
		await until(Date.now() + 60 * 60_000, []);
		expect(mails()).toEqual([]);
	});

	it('the one listed second, cancelled after the gathering and before its confirmation could go', async () => {
		const { desk, cancel, until, provider, mails } = await spa({});
		await desk(2, '10:00');
		const second = await desk(2, '13:00');
		provider.does = 'busy';
		await until(Date.now() + 5.5 * 60_000, []);
		await cancel(second);
		provider.does = 'accept';
		await until(Date.now() + 60 * 60_000, []);
		expect(subjects(mails())).toEqual([['booked', ['Time: 10:00']]]);
	});

	it('a try whose answer was lost may have arrived: then the cancellation is sent, after it', async () => {
		const { desk, cancel, until, provider, mails } = await spa({});
		const only = await desk(2, '10:00');
		provider.does = 'lose';
		await until(Date.now() + 5.5 * 60_000, []);
		await cancel(only);
		provider.does = 'accept';
		await until(Date.now() + 2 * 60 * 60_000, []);
		expect(subjects(mails()).map(([kind]) => kind)).toEqual(['booked', 'off']);
	});
});

describe('the engine’s rules, for appointments', () => {
	const remind = (n: number, at: string, id = 'first') => config({ remind: { on: true, times: [{ id, n, unit: 'day', at }] } });

	it('a time the owner changes after the reminder went sends no second one', async () => {
		const { t, desk, until, mails } = await spa({ config: remind(1, '10:00') });
		await desk(2, '14:00');
		await until(at(1, '10:30'));
		await t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, { config: remind(1, '09:30', 'added') }); });
		await until(at(1, '13:00'), [11, 12]);
		expect(mails().filter((mail) => mail.subject.startsWith('Reminder'))).toHaveLength(1);
	});

	const reminders = <Mail extends { subject: string }>(list: Mail[]) => list.filter((mail) => mail.subject.startsWith('Reminder'));

	it('“1 hour before” goes once, through the real tick', async () => {
		const { desk, until, sent, mails } = await spa({ config: config({ remind: { on: true, times: [{ n: 1, unit: 'hour' }] } }) });
		await desk(2, '14:00');
		await until(at(2, '18:00'), [9, 10, 11, 12, 13, 14, 15]);
		expect(reminders(mails())).toHaveLength(1);
		expect(sent().filter((line) => line.includes('Reminder'))[0]).toMatch(/^2 13:0/);
	});

	it.each([
		['on one moment', ['10:00', '10:00']],
		['both missed in an outage', ['08:00', '10:30']],
	])('two reminder times %s go once', async (_case, times) => {
		const { t, desk, gathered, until, tick, mails, settle } = await spa({});
		await desk(2, '14:00');
		await gathered();
		// Written past the screen, which refuses two equal times.
		await t.run(async (ctx) => {
			const row = (await ctx.db.query('notificationSettings').first())!;
			await ctx.db.patch(row._id, { config: config({ remind: { on: true, times: [{ n: 1, unit: 'day', at: times[0] }, { n: 1, unit: 'day', at: times[1] }] } }) });
		});
		// Nothing runs from before the first time until after the second.
		vi.setSystemTime(at(1, '12:00'));
		await tick();
		await settle();
		await tick();
		await until(at(1, '18:00'), [13, 14]);
		expect(reminders(mails())).toHaveLength(1);
	});

	it.each(['18:00', '09:00'])('a reminder time changed to %s after it went does not go again', async (changed) => {
		const { t, desk, until, mails } = await spa({ config: remind(1, '10:00') });
		await desk(2, '14:00');
		await until(at(1, '10:30'));
		await t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, { config: remind(1, changed) }); });
		await until(at(1, '20:00'), [11, 18, 19]);
		expect(reminders(mails())).toHaveLength(1);
	});

	it('moved to later the same day, “2 hours before” goes again and the day before does not', async () => {
		const { desk, move, until, gathered, mails } = await spa({});
		const id = await desk(1, '10:00', {});
		await gathered();
		await until(at(1, '08:30'), [8]);
		await move(id, 1, '17:00');
		await until(at(1, '20:00'), [9, 14, 15, 16]);
		expect(reminders(mails()).map((mail) => mail.text.match(/Time: \d\d:\d\d/g))).toEqual([['Time: 10:00'], ['Time: 17:00']]);
	});

	it('a reminder left out because its stay was not told opens again when it is', async () => {
		const { t, admin, book, desk, until, pause, resume, settle, mails, messages } = await spa({ config: remind(1, '10:00') });
		const bookingId = await book({ status: 'confirmed', checkIn: day(1), checkOut: day(5), nights: 4, guestEmailsOff: false });
		await desk(3, '14:00', { bookingId });
		await until(Date.now() + 20 * 60_000, []);
		const mute = (guestEmailsOff: boolean) => t.run((ctx) => ctx.db.patch(bookingId, { guestEmailsOff }));
		await pause();
		await until(at(2, '10:30'));
		await mute(true);
		await resume();
		const { held } = await admin.query(api.notifications.admin.problems, { seenOn });
		// The muted stay's message is not on the list; sending what is held ends it for that reason.
		await admin.mutation(api.notifications.admin.decideHeld, { ids: held.length ? held.map((row) => row.id) : (await t.run((ctx) => ctx.db.query('notificationJobs').collect())).filter((job) => job.state === 'held').map((job) => job._id), send: true });
		await settle();
		expect(await messages()).toContain('remind skipped messages_off');
		await mute(false);
		await until(at(2, '13:00'), [11, 12]);
		expect(mails().filter((mail) => mail.subject.startsWith('Reminder'))).toHaveLength(1);
		expect(await messages()).toContain('remind sent');
	});

	it('a second confirmation for the same day is not held back by the hours between two messages', async () => {
		const { desk, gathered, sent } = await spa({});
		await desk(2, '10:00');
		await gathered();
		await desk(2, '15:00');
		await gathered();
		expect(sent().map((line) => line.split(' ')[1])).toEqual(['12:05', '12:25']);
	});

	it('a reminder that never went in time ends on the list with when to call', async () => {
		const { t, admin, desk, gathered, lose, tick, jobs } = await spa({ config: remind(1, '10:00') });
		await desk(2, '14:00');
		await gathered();
		vi.setSystemTime(at(1, '10:00'));
		await t.mutation(internal.notifications.run.tick, { page: { phase: 'appointment', cursor: null } });
		await lose();
		vi.setSystemTime(at(2, '14:30'));
		await tick();
		const job = (await jobs()).find((row) => row.message === 'remind')!;
		expect([job.state, job.reason, job.contactAt !== undefined, job.tries]).toEqual(['failed', 'too_late', true, []]);
		const { failed } = await admin.query(api.notifications.admin.problems, { seenOn });
		expect(failed.map((row) => [row.message, row.phone])).toEqual([['remind', '+66810000001']]);
	});
});

describe('who gets nothing', () => {
	it('a walk-in without contact, a visit written down afterwards, and one that has begun', async () => {
		const { desk, gathered, until, jobs, mails } = await spa({});
		await desk(2, '14:00', { guestName: '', guestPhone: '', guestEmail: undefined });
		await desk(-1, '14:00');
		await desk(0, '12:00');
		await gathered();
		await until(at(3, '12:00'));
		expect([await jobs(), mails()]).toEqual([[], []]);
	});

	it('entered for a stay that is not told: nothing', async () => {
		const { book, desk, gathered, until, mails } = await spa({});
		const bookingId = await book({ status: 'confirmed', checkIn: day(1), checkOut: day(4), guestEmailsOff: true });
		await desk(2, '14:00', { bookingId });
		await gathered();
		await until(at(3, '12:00'));
		expect(mails().filter((mail) => mail.text.includes('Thai massage'))).toEqual([]);
	});

	it('no email address: only reminders, changes and cancellations land in "Contact these guests"', async () => {
		const { admin, desk, move, gathered, until, mails, messages } = await spa({});
		const problems = async () => (await admin.query(api.notifications.admin.problems, { seenOn })).failed.map((row) => [row.message, row.phone, 'appointments' in row ? row.appointments.length : 0]);
		const id = await desk(3, '14:00', { guestEmail: undefined });
		await gathered();
		expect([await messages(), await problems()]).toEqual([['booked failed'], []]);
		await move(id, 3, '16:00');
		await gathered();
		expect(await problems()).toEqual([['moved', '+66810000001', 1]]);
		await until(at(2, '11:00'));
		expect((await problems()).map(([message]) => message).sort()).toEqual(['moved', 'remind']);
		expect(mails()).toEqual([]);
	});

	it('a ranged appointment only once its deposit is in; an expired hold says nothing', async () => {
		const { t, admin, service, desk, gathered, until, mails, jobs, appointment, appointmentRevision, settle } = await spa({});
		const ranged = await service('aroma-sample', 'Aroma massage', { price: 90_000, rangedPrice: { minimum: 90_000, maximum: 120_000, deposit: 30_000, conditions: 'Oil.' } });
		const held = await desk(2, '10:00', { serviceId: ranged });
		await gathered();
		expect([await jobs(), mails()]).toEqual([[], []]);
		await until(Date.now() + 60 * 60_000, []);
		await t.mutation(internal.services.maintenance.expirePendingHolds, {});
		await settle();
		await gathered();
		expect([(await appointment(held)).status, await jobs(), mails()]).toEqual(['cancelled', [], []]);
		const paid = await desk(2, '14:00', { serviceId: ranged });
		const { rangeOffer } = await appointment(paid);
		await admin.mutation(commands.recordAppointmentDeposit.recordAppointmentDeposit, {
			appointmentId: paid, expectedRevision: await appointmentRevision(paid), offerVersion: rangeOffer!.version, method: 'cash', idempotencyKey: 'sample-deposit-1',
		});
		await settle();
		await gathered();
		expect(mails().map((mail) => mail.subject)).toEqual([BOOKED]);
		// No price while the range is open.
		expect(mails()[0].text).not.toContain('Price:');
	});

	it('a package session counts as paid: covering a held appointment books it', () => {
		const held = { status: 'booked', start: at(2, '10:00'), amountPaid: 0, rangeOffer: {} } as unknown as Parameters<typeof appointmentEvent>[0];
		expect(appointmentEvent(held, { ...held, coverage: {} as never })).toBe('booked');
		// Whether the guest of a lapsed hold hears anything depends on whether they were ever told: the test above.
		expect(appointmentEvent(held, { ...held, status: 'cancelled' })).toBe('dropped');
	});

	it('payment, refund and staff notes send nothing new', async () => {
		const { admin, desk, gathered, mails, appointmentRevision, settle } = await spa({});
		const id = await desk(2, '14:00');
		await gathered();
		await admin.mutation(commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: id, method: 'cash', expectedRevision: await appointmentRevision(id), idempotencyKey: 'sample-payment-1' });
		await admin.mutation(commands.updateAppointmentTurnaround.updateAppointmentTurnaround, { appointmentId: id, expectedRevision: await appointmentRevision(id), turnaroundMin: 15 });
		await settle();
		await gathered();
		expect(mails()).toHaveLength(1);
	});

	it('sends the thank-you only when the owner turned it on, after a visit that happened', async () => {
		const on = config({ thanks: { on: true, times: [{ n: 1, unit: 'day', at: '10:00' }] } });
		const { admin, desk, gathered, until, mails, appointmentRevision, settle } = await spa({ config: on });
		const came = await desk(1, '10:00'), gone = await desk(1, '12:00', { guestPhone: '+66810000002', guestEmail: 'other@example.com' });
		await gathered();
		await until(at(1, '12:30'), [9, 10, 12]);
		for (const status of ['arrived', 'in_service', 'completed'] as const) await admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: came, status, expectedRevision: await appointmentRevision(came) });
		await admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: gone, status: 'no_show', expectedRevision: await appointmentRevision(gone) });
		await settle();
		await until(at(3, '12:00'), [9, 10, 11]);
		expect(mails().filter((mail) => mail.subject === 'Thank you for your visit').map((mail) => String(mail.to))).toEqual(['guest@example.com']);
	});
});

describe('the guest’s clock, stay and language', () => {
	it('says whose time it is while they may still be abroad, and uses the stay’s days once they are here', async () => {
		const { book, desk, gathered, until, mails, sent } = await spa({});
		const bookingId = await book({ status: 'confirmed', checkIn: day(5), checkOut: day(9), nights: 4, guestPhone: '+12125550100', guestTimeZone: 'America/New_York', guestEmailsOff: false });
		await desk(7, '14:00', { bookingId, guestPhone: '+12125550100' });
		await gathered();
		await until(at(8, '12:00'), [8, 9, 10, 11, 12, 20, 21]);
		const texts = mails().filter((mail) => mail.text.includes('Thai massage'));
		expect(texts.map((mail) => mail.text.includes('Time: 14:00 (Koh Samui time)'))).toEqual([true, false, false]);
		// During the stay the reminder goes by the resort's clock.
		expect(sent().filter((line) => line.includes('Reminder'))).toEqual(['6 10:00 Reminder: your appointment on Tue, Nov 10, 2026', '7 12:00 Reminder: your appointment on Tue, Nov 10, 2026']);
		// The villa, its dates and its total are the stay confirmation's to say.
		for (const mail of texts) for (const part of ['Villa Sample', 'Check-in', '฿30,000']) expect(mail.text.split('Sample Resort')[0]).not.toContain(part);
	});

	it.each([
		['the appointment’s own chosen', { guestLocale: 'ja', noticedLocale: 'ko' }, { guestLocale: 'de' }, 'ja'],
		['the appointment’s own noticed', { noticedLocale: 'ko' }, { guestLocale: 'de' }, 'ko'],
		['the stay’s chosen', {}, { guestLocale: 'de', noticedLocale: 'ru' }, 'de'],
		['the stay’s noticed', {}, { noticedLocale: 'ru' }, 'ru'],
		['the customer’s saved', {}, {}, 'fr'],
		['English', {}, undefined, 'en'],
	] as const)('one step of the language: %s', async (_step, own, stay, expected) => {
		const { t, book, desk, gathered, jobs } = await spa({});
		const customerId = await t.run((ctx) => ctx.db.insert('customers', { name: 'Saved Guest', revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 }));
		await t.run((ctx) => ctx.db.insert('guestStayPreferences', { customerId, messageLanguage: 'fr', revision: 1, updatedAt: 1, updatedBy: 'desk@example.com' }));
		const bookingId = stay ? await book({ status: 'confirmed', checkIn: day(1), checkOut: day(9), nights: 8, customerId, guestEmailsOff: false, ...stay }) : undefined;
		const id = await desk(2, '10:00', bookingId ? { bookingId } : {});
		await t.run((ctx) => ctx.db.patch(id, own));
		await gathered();
		expect((await jobs()).find((job) => job.subjectType === 'appointment')?.locale).toBe(expected);
	});

	it('writes in the appointment’s language, else the stay’s, else the one the customer saved, else English', async () => {
		const { t, book, desk, gathered, mails } = await spa({});
		const customerId = await t.run((ctx) => ctx.db.insert('customers', { name: 'Saved Guest', revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 }));
		await t.run((ctx) => ctx.db.insert('guestStayPreferences', { customerId, messageLanguage: 'fr', revision: 1, updatedAt: 1, updatedBy: 'desk@example.com' }));
		const bookingId = await book({ status: 'confirmed', checkIn: day(1), checkOut: day(9), nights: 8, guestLocale: 'de', customerId, guestEmailsOff: false });
		const saved = await desk(2, '10:00', { guestPhone: '+66810000002', guestEmail: 'saved@example.com' });
		await t.run((ctx) => ctx.db.patch(saved, { attendeeId: customerId }));
		await desk(3, '10:00', { bookingId });
		await desk(4, '10:00', { bookingId, guestLocale: 'ja' });
		await desk(5, '10:00', { guestPhone: '+66810000003', guestEmail: 'plain@example.com' });
		await gathered();
		const subjects = mails().filter((mail) => /massage|Thai/.test(mail.text)).map((mail) => mail.subject);
		expect(subjects).toEqual([
			APPOINTMENT_COPY.fr.one.booked.subject.split('{date}')[0], APPOINTMENT_COPY.de.one.booked.subject.split('{date}')[0],
			APPOINTMENT_COPY.ja.one.booked.subject.split('{date}')[1], 'Your appointment on ',
		].map((part) => expect.stringContaining(part)));
	});

	it.each(MESSAGE_LANGUAGES)('every message is written in %s', async (locale) => {
		const copy = APPOINTMENT_COPY[locale];
		const { desk, move, cancel, gathered, until, mails } = await spa({});
		const id = await desk(2, '14:00', { guestLocale: locale });
		await gathered();
		await move(id, 2, '16:00');
		await gathered();
		await until(at(1, '10:30'));
		await cancel(id);
		await gathered();
		expect(mails().map((mail) => mail.subject.length > 0 && !mail.subject.includes('{'))).toEqual([true, true, true, true]);
		for (const mail of mails()) expect(mail.text).not.toMatch(/\{\w+\}/);
		expect(mails()[2].html).toContain(`lang="${locale}"`);
		expect(mails()[2].text).toContain(copy.words.service);
	});
});

describe('an airport ride', () => {
	const ride = async (answers: Record<string, unknown>) => {
		const world = await spa({});
		const rideId = await world.service('airport-transfer', 'Airport transfer', { price: 80_000 });
		const id = await world.desk(2, '14:00', { serviceId: rideId });
		await world.t.run((ctx) => ctx.db.insert('appointmentIntakeAnswers', {
			appointmentId: id, subject: 'activity', revision: 1, bookingAnswers: answers as never,
			snapshot: { revision: 'sample', fields: [] } as never,
		}));
		await world.gathered();
		return world;
	};

	it('says pick-up and the flight number we have, never the other answers', async () => {
		const { mails } = await ride({ airport: true, flight: 'XX 123', seat: 'Private health detail' });
		const [{ subject, text }] = mails();
		expect(subject).toBe('Your pick-up on Thu, Nov 5, 2026 is booked');
		expect(text).toContain('Pick-up: Airport transfer');
		expect(text).toContain('Flight: XX 123');
		for (const part of ['Private health', 'What is your flight', 'With:', 'Length:', 'Where:']) expect(text).not.toContain(part);
	});

	it('asks for the flight number when there is none', async () => {
		const { mails } = await ride({ airport: true });
		expect(mails()[0].text).toContain(APPOINTMENT_COPY.en.words.askFlight);
	});
});

describe('what staff see', () => {
	it('upcoming and one appointment show what goes and when, without contacts', async () => {
		const { admin, desk, gathered, until } = await spa({});
		const first = await desk(3, '10:00'), second = await desk(3, '13:00');
		await gathered();
		const { page } = await admin.query(api.notifications.admin.upcoming, { about: 'appointment', paginationOpts: { numItems: 20, cursor: null }, seenOn });
		expect(page.map((row) => ['appointmentId' in row ? row.appointmentId : null, row.messages!.map(({ message, at: time, note }) => [message, time, note])])).toEqual([
			[first, [['remind', at(2, '10:00'), null], ['remind', at(3, '08:00'), null]]],
			[second, [['remind', null, 'together'], ['remind', null, 'together']]],
		]);
		await until(at(2, '10:30'));
		const view = (await admin.query(api.notifications.admin.forSubject, { subjectType: 'appointment', subjectId: second, seenOn }))!;
		expect(view.messages.map(({ message, state, reason }) => [message, state, reason])).toEqual([['booked', 'skipped', 'together'], ['remind', 'skipped', 'together']]);
		expect(JSON.stringify([page, view])).not.toMatch(/example\.com|\+66/);
	});

	it('a failed email about an appointment is listed with the guest, and can be sent again', async () => {
		const { admin, staff, desk, gathered, provider, mails, settle } = await spa({});
		provider.does = 'refuse';
		await desk(2, '14:00');
		await gathered();
		await gathered();
		const [row] = await admin.query(api.bookings.guestEmailDelivery.failed, { seenOn });
		expect(row).toMatchObject({ guestName: 'Sample Guest', recipient: 'guest@example.com', canResend: true });
		const [hidden] = await (await staff('manager', [])).query(api.bookings.guestEmailDelivery.failed, { seenOn });
		expect(hidden.recipient).toBe('the guest');
		provider.does = 'accept';
		await admin.mutation(api.bookings.guestEmailDelivery.resend, { id: row.id });
		await settle();
		expect(mails().map((mail) => mail.subject)).toEqual([BOOKED]);
	});

	it('paused: the message waits for staff, and one send covers the day', async () => {
		const { admin, desk, gathered, pause, resume, mails, settle } = await spa({});
		await pause();
		await desk(2, '10:00');
		await desk(2, '13:00');
		await gathered();
		expect(mails()).toEqual([]);
		await resume();
		const { held } = await admin.query(api.notifications.admin.problems, { seenOn });
		await admin.mutation(api.notifications.admin.decideHeld, { ids: held.map((row) => row.id), send: true });
		await settle();
		expect(mails()).toHaveLength(1);
		expect(mails()[0].text).toContain('Time: 10:00');
		expect(mails()[0].text).toContain('Time: 13:00');
	});
});
