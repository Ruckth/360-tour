// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { spa } from '../testing/appointments.test-support';
import { at, closeResort, day, HOUR, openResort } from '../testing/notifications.test-support';
import { both, onWhatsapp, whatsappResort, yes } from '../testing/whatsapp.test-support';

/** Booking messages on WhatsApp, from the engine's try to Meta's receipts. Meta is a fake: nothing leaves the test. */
const printed: unknown[][] = [];
beforeEach(() => {
	openResort();
	printed.length = 0;
	for (const kind of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, kind).mockImplementation((...words) => { printed.push(words); });
});
afterEach(() => { vi.restoreAllMocks(); closeResort(); });

const TRIP = '3 09:00 stay_trip_pickup_v1 en', TRIP_MAIL = 'Before your trip to Villa Sample';
/** A guest who said yes, and the message a week before arrival with Meta. */
async function tripSent(does?: Awaited<ReturnType<typeof whatsappResort>>['meta']['does']) {
	const world = await whatsappResort();
	const stay = await world.book({ status: 'confirmed', whatsappUpdates: yes });
	if (does) world.meta.does = does;
	await world.until(at(3, '09:00'));
	expect(world.texts()).toEqual([TRIP]);
	return { ...world, stay };
}

describe('a guest who said yes', () => {
	it('gets the approved text in their language, to the number they gave, and no email once it arrived', async () => {
		const { sent, sentMail, receipt, until, states } = await tripSent();
		expect(sent[0]).toMatchObject({ to: '66810000001', values: { name: 'Sample Guest', villa: 'Villa Sample', check_in: 'Fri, Nov 13, 2026' }, ours: expect.any(String) });
		await receipt(0, 'delivered');
		await until(at(4, '12:00'));
		expect([sentMail(), await states()]).toEqual([[], ['trip sent whatsapp:delivered']]);
		await receipt(0, 'read');
		expect(await states()).toEqual(['trip sent whatsapp:read']);
	});

	it.each([['de', 'stay_trip_pickup_v1 de', 'Fr., 13. Nov. 2026'], ['fr', 'stay_trip_pickup_v1 fr', 'ven. 13 nov. 2026']] as const)('reads %s in that language', async (guestLocale, text, date) => {
		const { book, until, texts, sent } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes, guestLocale });
		await until(at(3, '09:00'));
		expect([texts(), sent[0].values.check_in]).toEqual([[`3 09:00 ${text}`], date]);
	});

	it('a language we only noticed counts too, but one they chose comes first', async () => {
		const { book, until, texts } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes, noticedLocale: 'de' });
		await book({ status: 'confirmed', whatsappUpdates: yes, noticedLocale: 'de', guestLocale: 'fr', guestPhone: '+66810000002', guestEmail: 'other@example.com' });
		await until(at(3, '09:01'));
		expect(texts()).toEqual(['3 09:00 stay_trip_pickup_v1 de', '3 09:00 stay_trip_pickup_v1 fr']);
	});

	it('what must be in writing goes to both apps, together, with one My trip link', async () => {
		const { t, book, confirm, sent, mails, states, receipt } = await whatsappResort();
		await confirm(await book({ whatsappUpdates: yes }));
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({ text: 'stay_confirmed_link_v1', values: { total: '฿30,000', guests: '2' } });
		expect(sent[0].suffix).toMatch(/^[\w-]{20,}$/);
		expect(mails()).toHaveLength(1);
		expect(mails()[0].text).toContain(`https://resort.example/trip/${sent[0].suffix}`);
		await receipt(0, 'read');
		expect(await states()).toEqual(['confirmed sent email:sent whatsapp:read']);
		const grants = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
		expect(grants.map((grant) => [grant.scope, grant.revokedAt])).toEqual([['trip_view', undefined]]);
	});

	it('a part-paid stay is confirmed by email, which can say what is left; without an email WhatsApp still tells them', async () => {
		const { book, confirm, sent, mails } = await whatsappResort();
		await confirm(await book({ whatsappUpdates: yes, amountPaid: 500_000 }));
		expect(sent).toHaveLength(0);
		expect(mails()).toHaveLength(1);
		expect(mails()[0].text).toContain('We received ฿5,000');
		await confirm(await book({ whatsappUpdates: yes, amountPaid: 500_000, guestEmail: undefined, guestPhone: '+66810000002', checkIn: day(20), checkOut: day(23) }));
		expect(sent).toHaveLength(1);
	});

	it('a message without the link leaves the guest’s My trip page open', async () => {
		const { t, book, confirm, until, receipt, texts } = await whatsappResort();
		await confirm(await book({ whatsappUpdates: yes }));
		await receipt(0, 'delivered');
		await until(at(3, '09:00'));
		await receipt(1, 'delivered');
		expect(texts()[1]).toBe(TRIP);
		const open = (await t.run((ctx) => ctx.db.query('tripLinkGrants').collect())).filter((grant) => grant.revokedAt === undefined);
		expect(open).toHaveLength(1);
		expect(open[0]._creationTime).toBeLessThan(at(1, '00:00'));
	});

	it('nothing that waits for a set time goes at night', async () => {
		const { book, until, texts, sent } = await whatsappResort();
		await until(at(3, '20:30'), []);
		// Booked in the evening for in seven days: what is due now waits for the morning.
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(4, '12:00'));
		expect(sent.length).toBeGreaterThan(0);
		for (const line of texts()) expect(Number(line.split(' ')[1].slice(0, 2)), line).toBeGreaterThanOrEqual(8);
	});

	it('an appointment uses its own yes, or its stay’s when the number is the same', async () => {
		const world = await onWhatsapp(await spa({ config: both() })), { t, desk, gathered, texts, sent, book, sentMail, receipt } = world;
		const stay = await book({ status: 'confirmed', checkIn: day(1), checkOut: day(4), whatsappUpdates: yes });
		await desk(2, '14:00', { bookingId: stay });
		await gathered();
		expect(texts()).toEqual(['0 12:05 appointment_booked_v1 en']);
		expect(sent[0].values).toMatchObject({ day: 'Thu, Nov 5, 2026', list: '14:00 Thai massage, 60 min', address: '1 Sample Road' });
		await receipt(0, 'delivered');
		// Another number on the appointment: that person never said yes.
		const other = await desk(2, '16:00', { bookingId: stay, guestPhone: '+66810000002' });
		await gathered();
		expect(texts()).toHaveLength(1);
		expect(sentMail()).toEqual([expect.stringContaining('Your appointment on Thu, Nov 5, 2026 is booked')]);
		await world.admin.mutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId: other, on: true });
		await world.cancel(other);
		await gathered();
		expect(sent[sent.length - 1]).toMatchObject({ to: '66810000002', text: 'appointment_dropped_v1' });
		expect(await t.run((ctx) => ctx.db.query('notificationStops').collect())).toEqual([]);
	});
});

describe('staff take a yes away', () => {
	/** An appointment without an answer of its own, on a stay whose guest said yes. */
	async function onStay() {
		const world = await onWhatsapp(await spa({ config: both() })), { admin } = world;
		const bookingId = await world.book({ status: 'confirmed', checkIn: day(1), checkOut: day(4), whatsappUpdates: yes }), appointmentId = await world.desk(2, '14:00', { bookingId });
		const { setAppointmentWhatsapp } = api.services.commands.setAppointmentWhatsapp, { setWhatsappUpdates } = api.bookings.commands.setWhatsappUpdates;
		return {
			...world, bookingId, appointmentId,
			onVisit: (on: boolean) => admin.mutation(setAppointmentWhatsapp, { appointmentId, on }), onBooking: (on: boolean) => admin.mutation(setWhatsappUpdates, { bookingId, on }),
			visit: () => admin.query(api.notifications.booking.whatsappSaid, { record: { appointmentId } }), stay: () => admin.query(api.notifications.booking.whatsappSaid, { record: { bookingId } }),
			row: () => world.t.run((ctx) => ctx.db.get(appointmentId)),
		};
	}

	it('a manager with Bookings switched off reads it in a massage, not on a stay', async () => {
		const { t, appointmentId, bookingId } = await onStay(), { whatsappSaid } = api.notifications.booking;
		const identity = { email: 'spa@example.com', tokenIdentifier: 'issuer|spa', emailVerified: true };
		await t.run(async (ctx) => ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'manager', branchIds: [(await ctx.db.query('branches').first())!._id], displayName: null, customerAccess: ['today', 'noBookings'], createdAt: 1, updatedAt: 1, updatedByEmail: 'desk@example.com' }));
		const spaManager = t.withIdentity(identity);
		expect(await spaManager.query(whatsappSaid, { record: { appointmentId } })).toMatchObject({ is: 'yes', ofStay: true });
		expect(await spaManager.query(whatsappSaid, { record: { bookingId } })).toBeNull();
	});

	it('from an appointment whose stay has one: nothing about it goes on WhatsApp, and everybody can see why', async () => {
		const { onVisit, visit, stay, row, gathered, texts, sentMail, cancel, appointmentId } = await onStay();
		expect(await visit()).toEqual({ is: 'yes', at: yes.at, byGuest: true, ofStay: true });
		await onVisit(false);
		expect((await row())?.whatsappRefused).toEqual({ at: Date.now(), by: 'desk@example.com' });
		expect([await visit(), await stay()]).toEqual([{ is: 'no', at: Date.now(), byGuest: false, ofStay: false }, { is: 'yes', at: yes.at, byGuest: true, ofStay: false }]);
		await gathered();
		expect([texts(), sentMail().length]).toEqual([[], 1]);
		// A second press changes nothing.
		const revision = (await row())?.revision;
		await onVisit(false);
		expect((await row())?.revision).toBe(revision);
		await cancel(appointmentId);
		await gathered();
		expect(texts()).toEqual([]);
	});

	it('a later yes on that appointment replaces the no; one on the stay does not', async () => {
		const { onVisit, onBooking, visit, row, gathered, texts } = await onStay();
		await onVisit(false);
		await onBooking(false);
		await onBooking(true);
		expect(await visit()).toMatchObject({ is: 'no' });
		await onVisit(true);
		expect(await row()).toMatchObject({ whatsappUpdates: { by: 'desk@example.com' } });
		expect(await row()).not.toHaveProperty('whatsappRefused');
		expect(await visit()).toMatchObject({ is: 'yes', byGuest: false, ofStay: false });
		await gathered();
		expect(texts()).toEqual(['0 12:05 appointment_booked_v1 en']);
	});

	it('from the stay: its appointments have none left either', async () => {
		const { onBooking, stay, visit, gathered, texts, bookingId, read } = await onStay();
		await onBooking(false);
		expect(await read(bookingId)).toMatchObject({ whatsappRefused: { by: 'desk@example.com' } });
		expect([await stay(), await visit()]).toMatchObject([{ is: 'no' }, { is: 'none' }]);
		await gathered();
		expect(texts()).toEqual([]);
	});
});

describe('several appointments in one message', () => {
	/** Two on one day, on a stay whose guest said yes; one of them has an answer of its own. */
	async function two(settings = both()) {
		const world = await onWhatsapp(await spa({ config: settings })), { admin, t } = world;
		const bookingId = await world.book({ status: 'confirmed', checkIn: day(1), checkOut: day(6), whatsappUpdates: yes });
		const first = await world.desk(4, '14:00', { bookingId }), second = await world.desk(4, '16:00', { bookingId, staffId: world.otherStaffId });
		const say = (appointmentId: Id<'appointments'>, on: boolean) => admin.mutation(api.services.commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId, on });
		const tries = async () => (await t.run((ctx) => ctx.db.query('notificationJobs').collect())).filter((job) => job.covers && job.tries.length).map((job) => `${job.message} ${job.covers?.length} ${job.tries.map((item) => `${item.app}:${item.code ?? item.state}`).join(' ')}`);
		return { ...world, first, second, say, tries };
	}

	it('go on WhatsApp together when every one has a yes', async () => {
		const { gathered, texts, sent, sentMail, tries } = await two();
		await gathered();
		expect([texts(), sentMail(), await tries()]).toEqual([['0 12:05 appointment_booked_v1 en'], [], ['booked 2 whatsapp:sent']]);
		expect(sent[0].values.list).toMatch(/14:00.*16:00/);
	});

	it.each(['first', 'second'] as const)('the yes of the %s was taken away: the booking and the reminder go by email, whole', async (which) => {
		const world = await two(), { gathered, until, texts, mails, say, tries } = world;
		await say(world[which], false);
		await gathered();
		await until(at(4, '13:00'));
		expect([texts().filter((text) => text.includes('appointment')), await tries()]).toEqual([[], ['booked 2 whatsapp:no_yes email:sent', 'remind 2 whatsapp:no_yes email:sent']]);
		const about = mails().filter((mail) => mail.text.includes('Thai massage'));
		expect(about).toHaveLength(2);
		for (const mail of about) expect(mail.text).toMatch(/14:00[^]*16:00/);
	});

	it('taken away between the try and the send: that goes by email too', async () => {
		const { t, second, say, sends, until, texts, sentMail, tries } = await two();
		await until(at(0, '12:05') - 1, []);
		vi.advanceTimersByTime(1);
		await t.finishInProgressScheduledFunctions();
		expect(await sends()).toMatchObject([{ state: 'queued' }]);
		await say(second, false);
		await until(at(0, '12:06'), []);
		expect([texts(), sentMail().length, await tries()]).toEqual([[], 1, ['booked 2 whatsapp:no_yes email:sent']]);
	});

	it('one yes is for another number: email', async () => {
		const world = await two(), { t, second, gathered, texts, tries } = world;
		const customerId = await t.run((ctx) => ctx.db.insert('customers', { name: 'Sample Guest', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
		await t.run(async (ctx) => { for (const id of [world.first, second]) await ctx.db.patch(id, { attendeeId: customerId }); await ctx.db.patch(second, { guestPhone: '+66810000002', whatsappUpdates: { ...yes, by: 'staff' } }); });
		await gathered();
		expect([texts(), await tries()]).toEqual([[], ['booked 2 whatsapp:no_yes email:sent']]);
	});

	it('one becomes somebody else’s between the try and the send: the message goes again without it, and that one gets its own by email', async () => {
		const { t, second, until, texts, sent, mails, tries } = await two();
		await until(at(0, '12:05') - 1, []);
		vi.advanceTimersByTime(1);
		await t.finishInProgressScheduledFunctions();
		await t.run((ctx) => ctx.db.patch(second, { guestName: 'Other Guest', guestPhone: '+66810000009', guestEmail: 'other@example.com' }));
		await until(at(0, '12:20'), []);
		expect([texts(), sent[0].values.list, await tries()]).toEqual([['0 12:05 appointment_booked_v1 en'], expect.stringMatching(/^(?=.*14:00)(?!.*16:00)/), ['booked 1 whatsapp:rewrite whatsapp:sent', 'booked 1 whatsapp:no_yes email:sent']]);
		expect(mails().map((mail) => [mail.to, /16:00/.test(mail.text), /14:00/.test(mail.text)])).toEqual([['other@example.com', true, false]]);
	});

	it('the reminder finds one more that day once WhatsApp is chosen, and that guest took the yes for it away: the whole goes by email', async () => {
		const { desk, until, sends, tries, say, serviceId } = await two();
		await until(at(2, '09:00'));
		await say(await desk(4, '18:00', { serviceId }), false);
		await until(at(3, '10:10'));
		// Not even queued.
		expect([(await sends()).filter((send) => send.text.includes('remind')), (await tries()).pop()]).toEqual([[], 'remind 3 whatsapp:no_yes email:sent']);
	});
});

describe('nobody can tell whether it arrived', () => {
	/** A guest with a phone only: no other app can take over. */
	async function phoneOnly(change: Parameters<typeof both>[1] = {}, does: Awaited<ReturnType<typeof whatsappResort>>['meta']['does'] = 'accept') {
		const world = await whatsappResort({ config: both({}, change) }), { problems, contacted } = api.notifications.admin;
		const stay = await world.book({ status: 'confirmed', whatsappUpdates: yes, guestEmail: '' });
		world.meta.does = does;
		await world.until(at(3, '09:00'));
		const lists = async () => await world.admin.query(problems, { seenOn: day(3) });
		return { ...world, stay, lists, unsure: async () => (await lists()).unsure, contact: async () => await world.admin.mutation(contacted, { id: (await lists()).unsure[0].id }) };
	}

	it.each(['accept', 'lose'] as const)('staff are asked to contact them after the wait (%s), until a receipt says it did', async (does) => {
		const { stay, until, receipt, lists, unsure, states, texts } = await phoneOnly({}, does);
		await until(at(3, '09:29'), []);
		expect(await unsure()).toEqual([]);
		await until(at(3, '09:31'), []);
		expect(await lists()).toMatchObject({ failed: [], held: [], unsure: [{ message: 'trip', state: 'unsure', bookingId: stay, guestName: 'Sample Guest', phone: '+66810000001', contactAt: at(3, '09:30') }] });
		await until(at(4, '12:00'));
		expect([(await unsure()).length, texts()]).toEqual([1, [TRIP]]);
		// Meta has it now, which still doesn't say that the guest does.
		await receipt(0, 'sent');
		expect((await unsure()).length).toBe(1);
		await receipt(0, 'delivered');
		expect([await unsure(), await states()]).toEqual([[], ['trip sent whatsapp:delivered email:no_address']]);
	});

	it('also when no other app would have waited for it', async () => {
		const { until, unsure } = await phoneOnly({ waitMinutes: 0 });
		expect(await unsure()).toEqual([]);
		await until(at(3, '09:31'), []);
		expect(await unsure()).toMatchObject([{ contactAt: at(3, '09:30') }]);
	});

	it('nobody is asked about a message that is no reason to call, nor once the stay is cancelled', async () => {
		const { t, stay, book, cancel, until, receipt, unsure, states } = await phoneOnly();
		await receipt(0, 'delivered');
		await t.run((ctx) => ctx.db.patch(stay, { status: 'completed' }));
		const other = await book({ status: 'confirmed', whatsappUpdates: yes, guestEmail: '', guestPhone: '+66810000002', checkIn: day(4), checkOut: day(6) });
		await until(at(4, '12:00'));
		const listed = (await unsure()).map((row) => row.message);
		expect(await states()).toContain('arrive unsure email:no_address whatsapp:sent');
		expect(listed).not.toContain('arrive');
		await cancel(other);
		expect((await unsure()).filter((row) => row.message !== 'cancelled')).toEqual([]);
	});

	/** An appointment of a guest with a phone only, cancelled half an hour before it starts. */
	async function lastMinute(change: Parameters<typeof both>[1] = {}) {
		const world = await onWhatsapp(await spa({ config: both({}, change) })), { problems } = api.notifications.admin;
		const appointmentId = await world.desk(0, '14:00', { guestEmail: '' });
		await world.t.run((ctx) => ctx.db.patch(appointmentId, { whatsappUpdates: { ...yes, by: 'staff' } }));
		await world.until(at(0, '12:10'), []);
		await world.receipt(0, 'delivered');
		await world.until(at(0, '13:30'), []);
		await world.cancel(appointmentId);
		await world.until(at(0, '13:36'), []);
		expect(world.texts()).toEqual(['0 12:05 appointment_booked_v1 en', '0 13:35 appointment_dropped_v1 en']);
		return { ...world, appointmentId, lists: async () => await world.admin.query(problems, { seenOn: day(0) }) };
	}

	it('a last-minute one is on the list when it is of no more use, before the wait is over, and for a day', async () => {
		const { appointmentId, until, lists } = await lastMinute();
		await until(at(0, '13:59'), []);
		expect((await lists()).unsure).toEqual([]);
		await until(at(0, '14:00') + 1, []);
		expect((await lists()).unsure).toMatchObject([{ message: 'dropped', appointmentId, phone: '+66810000001', contactAt: at(0, '14:00') + 1, appointments: [{ start: at(0, '14:00') }] }]);
		await until(at(1, '13:00'), []);
		expect((await lists()).unsure).toHaveLength(1);
		await until(at(1, '14:01'), []);
		expect((await lists()).unsure).toEqual([]);
	});

	it.each([['delivered', {}, 0, 0], ['failed', { errors: [{ code: 131026 }] }, 0, 1]] as const)('and a late receipt says %s: it is off that list, and stays with staff only if it failed', async (status, more, unsure, failed) => {
		const { receipt, until, lists } = await lastMinute();
		await until(at(0, '14:10'), []);
		expect((await lists()).unsure).toHaveLength(1);
		await receipt(1, status, more);
		await until(at(0, '15:00'), []);
		expect([(await lists()).unsure.length, (await lists()).failed.length]).toEqual([unsure, failed]);
	});

	it('a wait as long as the time that is left: at the end of its use', async () => {
		const { until, lists } = await lastMinute({ waitMinutes: 120 });
		await until(at(0, '14:00') + 1, []);
		expect((await lists()).unsure).toMatchObject([{ message: 'dropped' }]);
	});

	it.each([['the owner stops sending', false, at(3, '09:30')], ['the owner turns this message off', true, at(3, '09:30')]] as const)('%s during the wait: at its end staff are still asked', async (_name, on, contactAt) => {
		const { t, stop, until, unsure, texts } = await phoneOnly();
		await until(at(3, '09:10'), []);
		if (on) await t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, { config: { ...row.config, messages: { ...row.config.messages, trip: { ...row.config.messages.trip!, on: false } } } }); });
		else await stop();
		await until(at(3, '09:29'), []);
		expect(await unsure()).toEqual([]);
		await until(at(3, '09:31'), []);
		expect([await unsure(), texts()]).toMatchObject([[{ message: 'trip', contactAt }], [TRIP]]);
	});

	it('stopped, and a receipt comes within the wait: nobody has to be asked', async () => {
		const { stop, receipt, until, lists } = await phoneOnly();
		await stop();
		await receipt(0, 'delivered');
		await until(at(3, '10:00'), []);
		expect(await lists()).toMatchObject({ unsure: [], failed: [] });
	});

	it.each([['arrived', true, 0], ['may not have arrived either', false, 1]] as const)('the reminder two hours before, when the one the day before %s: staff are asked once at most', async (_name, came, asked) => {
		const world = await onWhatsapp(await spa({ config: both() })), { admin, desk, t, until, receipt, texts, states } = world;
		const appointmentId = await desk(2, '14:00', { guestEmail: '' });
		await t.run((ctx) => ctx.db.patch(appointmentId, { whatsappUpdates: { ...yes, by: 'staff' } }));
		await until(at(0, '12:10'), []);
		await receipt(0, 'delivered');
		await until(at(1, '10:01'));
		if (came) await receipt(1, 'delivered');
		await until(at(2, '12:45'), [9, 10, 11, 12]);
		expect(texts().slice(1)).toEqual(['1 10:00 appointment_remind_v1 en', '2 12:00 appointment_remind_v1 en']);
		expect((await states()).filter((row) => row.startsWith('remind')).map((row) => row.split(' ')[1])).toEqual([came ? 'sent' : 'unsure', 'unsure']);
		expect((await admin.query(api.notifications.admin.problems, { seenOn: day(2) })).unsure).toHaveLength(asked);
	});

	it('the arrival message, when it stands in for "coming up": staff are asked about that one too', async () => {
		const world = await whatsappResort();
		await world.until(at(5, '08:00'));
		const stay = await world.book({ status: 'confirmed', whatsappUpdates: yes, guestEmail: '', checkIn: day(5), checkOut: day(7) });
		await world.until(at(5, '12:00'), [8, 9, 10, 11]);
		expect((await world.admin.query(api.notifications.admin.problems, { seenOn: day(5) })).unsure).toMatchObject([{ message: 'arrive', bookingId: stay }]);
	});

	it('it failed after all: then nobody told them, and it moves to the other list', async () => {
		const { until, receipt, lists } = await phoneOnly();
		await until(at(3, '10:00'), []);
		await receipt(0, 'failed', { errors: [{ code: 131026 }] });
		expect(await lists()).toMatchObject({ unsure: [], failed: [{ message: 'trip', contactAt: at(3, '10:00') }] });
	});

	it('once staff told them it leaves the list, and later news starts nothing', async () => {
		const { t, stay, until, receipt, lists, contact, sentMail, texts } = await phoneOnly();
		await until(at(3, '10:00'), []);
		await contact();
		expect(await lists()).toMatchObject({ unsure: [], failed: [] });
		await t.run((ctx) => ctx.db.patch(stay, { guestEmail: 'guest@example.com' }));
		await receipt(0, 'failed', { errors: [{ code: 131026 }] });
		await until(at(4, '12:00'));
		expect([await lists(), sentMail(), texts()]).toMatchObject([{ unsure: [], failed: [] }, [], [TRIP]]);
	});
});

describe('the backup', () => {
	/** Every class of Meta's errors (shared/metaErrors.ts), and what a try keeps of it. */
	it.each([
		[131026, 'not_on_app'], [131030, 'not_on_app'], [131050, 'guest_stopped'], [131047, 'not_allowed'], [130429, 'busy'], [131056, 'busy'], [131016, 'busy'], [190, 'no_access'], [10, 'no_access'],
		[131049, 'held_back'], [368, 'held_back'], [130472, 'held_back'], [131031, 'account_problem'], [131042, 'account_problem'], [100, 'text_refused'], [132001, 'text_refused'], [132015, 'text_refused'], [999999, 'refused'],
	])('Meta refuses with %i: the email goes at once, and WhatsApp is not tried again', async (code, kept) => {
		const { book, until, meta, sent, sentMail, states, stops } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes });
		meta.does = { code };
		await until(at(3, '09:00'));
		expect([sent, sentMail()]).toEqual([[], [`3 09:00 ${TRIP_MAIL}`]]);
		meta.does = 'accept';
		await until(at(4, '12:00'));
		expect([sent, await states()]).toEqual([[], [`trip sent whatsapp:${kept} email:sent`]]);
		expect((await stops()).map((stop) => stop.address)).toEqual(code === 131050 ? ['66810000001'] : []);
	});

	it('a receipt says it failed: the email goes at once', async () => {
		const { receipt, sentMail, states } = await tripSent();
		await receipt(0, 'failed', { errors: [{ code: 131026, title: 'Private words of the provider' }] });
		expect([sentMail(), await states()]).toEqual([[`3 09:00 ${TRIP_MAIL}`], ['trip sent whatsapp:not_on_app email:sent']]);
	});

	it('no receipt within the wait time: the email goes, and a late receipt only changes what we know', async () => {
		const { receipt, sent, sentMail, states, until } = await tripSent();
		await until(at(3, '09:29'), []);
		expect(sentMail()).toEqual([]);
		await until(at(3, '09:31'), []);
		expect(sentMail()).toEqual([`3 09:30 ${TRIP_MAIL}`]);
		await receipt(0, 'delivered');
		await receipt(0, 'delivered');
		await receipt(0, 'failed', { errors: [{ code: 131026 }] });
		await until(at(4, '12:00'));
		expect([sent.length, sentMail().length, await states()]).toEqual([1, 1, ['trip sent whatsapp:delivered email:sent']]);
	});

	it('a late failure after the email starts nothing either', async () => {
		const { receipt, sent, sentMail, states, until } = await tripSent();
		await until(at(3, '09:31'), []);
		await receipt(0, 'failed', { errors: [{ code: 131026 }] });
		await until(at(4, '12:00'));
		expect([sent.length, sentMail().length, await states()]).toEqual([1, 1, ['trip sent whatsapp:not_on_app email:sent']]);
	});

	it.each(['lose', 'down'] as const)('Meta’s answer is lost (%s): it may have arrived, so it is never sent again', async (does) => {
		const { book, until, meta, texts, sentMail, states } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes });
		meta.does = does;
		await until(at(3, '09:00'));
		expect([sentMail(), await states()]).toEqual([[], ['trip trying whatsapp:no_answer']]);
		meta.does = 'accept';
		await until(at(4, '12:00'));
		expect(texts()).toEqual(does === 'lose' ? [TRIP] : []);
		expect([sentMail(), await states()]).toEqual([[`3 09:30 ${TRIP_MAIL}`], ['trip sent whatsapp:no_answer email:sent']]);
	});

	it('the answer was lost, but a receipt comes: then it did arrive, and no email goes', async () => {
		const { receipt, until, sentMail, states, sends } = await tripSent('lose');
		await receipt(0, 'delivered');
		await until(at(4, '12:00'));
		expect([sentMail(), await states()]).toEqual([[], ['trip sent whatsapp:delivered']]);
		expect(await sends()).toMatchObject([{ providerMessageId: 'wamid.test1' }]);
	});

	it('the worker dies before or after it takes the message: before, the email goes at once; after, only when the wait is over', async () => {
		for (const [taken, code, mailed] of [[false, 'not_started', '3 09:02'], [true, 'no_answer', '3 09:30']] as const) {
			closeResort(); openResort();
			const { t, book, until, states, sentMail, texts } = await whatsappResort();
			await book({ status: 'confirmed', whatsappUpdates: yes });
			await until(at(3, '08:59'), []);
			await t.mutation(internal.notifications.run.tick, {});
			vi.advanceTimersByTime(60_000);
			const jobs = await t.run((ctx) => ctx.db.query('notificationJobs').collect());
			await t.mutation(internal.notifications.run.tick, {});
			const [job] = jobs.length ? jobs : await t.run((ctx) => ctx.db.query('notificationJobs').collect());
			await t.mutation(internal.notifications.run.step, { jobId: job._id });
			// The send that was scheduled is lost.
			const sendId = await t.run(async (ctx) => {
				for (const item of await ctx.db.system.query('_scheduled_functions').collect()) if (item.name.includes('whatsapp:send') && item.state.kind === 'pending') await ctx.scheduler.cancel(item._id);
				return (await ctx.db.query('whatsappSends').first())!._id;
			});
			if (taken) expect(await t.mutation(internal.notifications.whatsapp.claim, { sendId })).toMatchObject({ to: '66810000001' });
			await until(at(3, '12:00'), []);
			expect([texts(), await states()]).toEqual([[], [`trip sent whatsapp:${code} email:sent`]]);
			expect(sentMail()).toEqual([`${mailed} ${TRIP_MAIL}`]);
		}
	});
});

it.each([['its worker is lost', ['whatsapp:send', 'whatsapp:settle']], ['everything planned is lost', ['']]] as const)('%s: what the message said goes once nobody waits for it any more', async (_name, lost) => {
	const world = await whatsappResort(), { t, book, until, sends, states } = world;
	await book({ status: 'confirmed', whatsappUpdates: yes });
	await until(at(3, '08:30'), []);
	await t.mutation(internal.notifications.run.step, { jobId: await dueNow(world) });
	await t.run(async (ctx) => { for (const item of await ctx.db.system.query('_scheduled_functions').collect()) if (item.state.kind === 'pending' && lost.some((name) => item.name.includes(name))) await ctx.scheduler.cancel(item._id); });
	expect(await sends()).toMatchObject([{ state: 'queued', filled: { values: { name: 'Sample Guest' } } }]);
	await until(at(3, '14:00'), [9, 10, 11, 12, 13]);
	expect((await sends())[0]).not.toHaveProperty('filled');
	expect(await states()).toEqual(['trip sent whatsapp:no_answer email:sent']);
});

describe('one message is handed over once', () => {
	it('a second worker, a second step and a second tick find nothing to do', async () => {
		const { t, sends, texts, tick, until } = await tripSent();
		const [send] = await sends();
		expect(await t.mutation(internal.notifications.whatsapp.claim, { sendId: send._id })).toBeNull();
		await t.action(internal.notifications.whatsapp.send, { sendId: send._id });
		await t.mutation(internal.notifications.run.step, { jobId: send.jobId });
		await tick();
		await until(at(3, '09:20'), []);
		expect(texts()).toEqual([TRIP]);
	});

	it('the owner stops or pauses between the engine’s try and the send: it doesn’t go', async () => {
		for (const [button, state] of [['stop', 'trip skipped stopped whatsapp:off'], ['pause', 'trip held paused whatsapp:paused']] as const) {
			closeResort(); openResort();
			const world = await whatsappResort(), { t, book, until, texts, sentMail, states } = world;
			await book({ status: 'confirmed', whatsappUpdates: yes });
			await until(at(3, '08:30'), []);
			const jobId = await dueNow(world);
			await t.mutation(internal.notifications.run.step, { jobId });
			await world[button]();
			await until(at(3, '12:00'), []);
			expect([texts(), sentMail(), await states()]).toEqual([[], [], [state]]);
		}
	});

	it('a booking cancelled between the two: only the cancellation goes', async () => {
		const world = await whatsappResort(), { t, book, until, texts, cancel } = world;
		const stay = await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '08:30'), []);
		await t.mutation(internal.notifications.run.step, { jobId: await dueNow(world) });
		await cancel(stay);
		await until(at(3, '12:00'), []);
		expect(texts()).toEqual(['3 09:00 stay_cancelled_v1 en']);
	});
});

/** The message a week before arrival, written and due at 09:00, with nothing of it started yet. */
async function dueNow({ t }: Pick<Awaited<ReturnType<typeof whatsappResort>>, 't'>): Promise<Id<'notificationJobs'>> {
	vi.setSystemTime(at(3, '09:00'));
	await t.mutation(internal.notifications.run.tick, {});
	return (await t.run((ctx) => ctx.db.query('notificationJobs').first()))!._id;
}

describe('never without a yes, never a text that isn’t approved', () => {
	it.each([
		['no yes', {}, 'no_yes'],
		['no number', { whatsappUpdates: yes, guestPhone: '' }, 'no_phone'],
		['a number that can’t be read', { whatsappUpdates: yes, guestPhone: '12' }, 'no_phone'],
		['Thai: no Thai text is approved', { whatsappUpdates: yes, guestLocale: 'th' as const }, 'no_text'],
	])('%s: the email goes as always', async (_name, guest, code) => {
		const { book, until, sent, states } = await whatsappResort();
		await book({ status: 'confirmed', ...guest });
		await until(at(3, '09:00'));
		expect([sent, await states()]).toEqual([[], [`trip sent whatsapp:${code} email:sent`]]);
	});

	it('a Thai guest with no email gets our Thai text once Meta approved it, with the flight question and no arrival card', async () => {
		const { book, until, texts, sent } = await whatsappResort(undefined, ['th']);
		await book({ status: 'confirmed', whatsappUpdates: yes, guestLocale: 'th', guestEmail: undefined });
		await until(at(3, '09:00'));
		expect(texts()).toEqual(['3 09:00 stay_trip_pickup_v1 th']);
		expect([sent[0].values.check_in, sent[0].suffix]).toEqual(['ศุกร์ 13 พ.ย. 2569', undefined]);
		await until(at(7, '09:00'));
		expect(texts().slice(1)).toEqual(['7 09:00 stay_before_pickup_v1 th']);
	});

	it('approved in English only: a German guest gets their German email, not English on WhatsApp', async () => {
		const { book, until, sent, sentMail, states, texts } = await whatsappResort(undefined, ['en']);
		await book({ status: 'confirmed', whatsappUpdates: yes, guestLocale: 'de' });
		await until(at(3, '09:00'));
		expect([sent, await states()]).toEqual([[], ['trip sent whatsapp:no_text email:sent']]);
		expect(sentMail()[0]).not.toContain(TRIP_MAIL);
		await book({ status: 'confirmed', whatsappUpdates: yes, checkIn: day(20), checkOut: day(22), guestPhone: '+66810000005' });
		await until(at(13, '09:00'));
		expect(texts()).toEqual(['13 09:00 stay_trip_pickup_v1 en']);
	});

	it.each([
		['its words at Meta are not ours', { components: [{ type: 'BODY', text: 'Hello {{name}}, book now and save 20%.' }] }],
		['it is still waiting', { status: 'PENDING' }],
		['Meta refused it', { status: 'REJECTED', rejected_reason: 'PROMOTIONAL' }],
		['Meta paused it', { status: 'PAUSED' }],
		['Meta calls it marketing', { category: 'MARKETING' }],
	])('%s: the email goes instead', async (_name, change) => {
		const { book, until, meta, sent, states } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes });
		meta.templates = meta.templates.map((template) => String(template.name).startsWith('stay_trip') ? { ...template, ...change } : template);
		await until(at(3, '09:00'));
		expect([sent, await states()]).toEqual([[], ['trip sent whatsapp:no_text email:sent']]);
	});

	it('the number changed after the yes: the new number never said yes', async () => {
		const { book, edit, until, sent, states } = await whatsappResort();
		const stay = await book({ status: 'confirmed', whatsappUpdates: yes });
		await edit(stay, { checkIn: day(10), checkOut: day(13), guestPhone: '+66810000009' });
		await until(at(3, '09:00'));
		expect(sent).toEqual([]);
		expect((await states()).slice(-1)).toEqual(['trip sent whatsapp:no_yes email:sent']);
	});

	it('the yes is taken back between the engine’s try and the send', async () => {
		const world = await whatsappResort(), { t, admin, book, until, sent, states } = world;
		const bookingId = await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '08:30'), []);
		await t.mutation(internal.notifications.run.step, { jobId: await dueNow(world) });
		await admin.mutation(api.bookings.commands.setWhatsappUpdates.setWhatsappUpdates, { bookingId, on: false });
		await until(at(3, '09:01'), []);
		expect([sent, await states()]).toEqual([[], ['trip sent whatsapp:no_yes email:sent']]);
	});

	it('Meta hasn’t told us about our texts for two days: WhatsApp waits, email goes', async () => {
		const { t, book, until, sent, states } = await whatsappResort();
		await book({ status: 'confirmed', whatsappUpdates: yes });
		await until(at(3, '08:00'), []);
		await t.run(async (ctx) => { const row = (await ctx.db.query('whatsappSetup').first())!; await ctx.db.patch(row._id, { readAt: Date.now() - 49 * HOUR }); });
		await until(at(3, '09:00'), [9]);
		expect([sent, await states()]).toEqual([[], ['trip sent whatsapp:texts_not_read email:sent']]);
	});
});

it('no number, message, key or word of Meta’s is printed or stored', async () => {
	const { t, receipt, until, meta, book, says } = await tripSent();
	await receipt(0, 'failed', { errors: [{ code: 131026, title: 'Private words of the provider', message: 'Private words about +66810000001' }] });
	meta.does = { code: 190 };
	await book({ status: 'confirmed', whatsappUpdates: yes, checkIn: day(11), checkOut: day(12), guestPhone: '+66810000005' });
	await until(at(4, '12:00'));
	meta.does = 'accept';
	await says('Stop.');
	const output = printed.map((words) => words.map((word) => word instanceof Error ? `${word.message} ${word.stack}` : typeof word === 'string' ? word : JSON.stringify(word)).join(' ')).join('\n');
	for (const secret of ['6681000000', 'test-token', 'Private words', 'Sample Guest', '/trip/', 'wamid.']) expect(output).not.toContain(secret);
	const kept = await t.run(async (ctx) => JSON.stringify([await ctx.db.query('notificationJobs').collect(), await ctx.db.query('whatsappSends').collect(), await ctx.db.query('whatsappSetup').collect(), await ctx.db.query('notificationStops').collect()]));
	for (const secret of ['test-token', 'Private words', 'Sample Guest', 'Villa Sample', '/trip/']) expect(kept).not.toContain(secret);
	expect(kept).not.toContain('"filled":{');
	// What a scheduled step is given shows in the dashboard: ids only.
	const steps = (await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((job) => /^notifications\/|guestStop|guestEmailDelivery/.test(job.name));
	expect(steps.some((job) => job.name.includes('guestStop'))).toBe(true);
	expect(JSON.stringify(steps.map((job) => job.args))).not.toMatch(/6681|Sample|token/);
});
