// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { at, config, spa } from '../testing/appointments.test-support';
import { closeResort, day, HOUR, openResort } from '../testing/notifications.test-support';
import { notifyAppointment } from './model';
import { ADAPTERS } from './private/apps';

/** The one rule for "booked", "moved" and "cancelled": what this guest last heard, against how the appointment is now. */
beforeEach(openResort);
afterEach(closeResort);

const commands = api.services.commands;
const seenOn = day(0);
const sample = { guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com' };
const other = { guestName: 'Other Guest', guestPhone: '+66810000002', guestEmail: 'other@example.com' };
const kindOf = (subject: string) => /^(Reminder|Today )/.test(subject) ? 'reminder' : subject.includes('cancelled') ? 'cancelled' : subject.includes('changed') ? 'moved' : 'booked';

async function world(...args: Parameters<typeof spa>) {
	const made = await spa(...args);
	const { admin, appointmentRevision, settle, t } = made;
	const fresh = async (id: Id<'appointments'>) => ({ appointmentId: id, expectedRevision: await appointmentRevision(id) });
	return {
		...made,
		restore: async (id: Id<'appointments'>) => {
			await admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { ...await fresh(id), status: 'booked', reason: 'Wrong one', effectiveAt: Date.now() });
			await settle();
		},
		details: async (id: Id<'appointments'>, guest: Partial<typeof sample>) => {
			await admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { ...await fresh(id), notes: '', ...sample, ...guest });
			await settle();
		},
		link: async (id: Id<'appointments'>, name: string) => {
			const customerId = await t.run((ctx) => ctx.db.insert('customers', { name, revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 }));
			await admin.mutation(commands.setAppointmentAttendee.setAppointmentAttendee, { ...await fresh(id), customerId, reason: 'Known guest' });
			await settle();
			return customerId;
		},
		merge: async (sourceId: Id<'customers'>, destinationId: Id<'customers'>) => {
			await admin.mutation(api.pos.customers.mergeCustomers, { sourceId, destinationId, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-profiles' });
			await settle();
		},
		/** That many minutes, with nothing but what the server scheduled. */
		wait: (minutes: number) => made.until(Date.now() + minutes * 60_000, []),
		/** Staff press Send again on the one email that failed. */
		again: async () => {
			const [row] = await admin.query(api.bookings.guestEmailDelivery.failed, { seenOn });
			await admin.mutation(api.bookings.guestEmailDelivery.resend, { id: row.id, providerChecked: true });
			await settle();
		},
		/** What the guests got: what it says, to whom, and the times it names. */
		heard: () => made.mails().map((mail) => [kindOf(mail.subject), ...(String(mail.to) === sample.guestEmail ? [] : [String(mail.to)]), ...(mail.text.match(/Time: \d\d:\d\d/g) ?? []).map((line) => line.slice(6))].join(' ')),
		/** Whom staff should contact: about what, and the times. */
		toCall: async () => (await admin.query(api.notifications.admin.problems, { seenOn })).failed.map((row) => `${row.message} ${row.reason ?? 'no app'}: ${'appointments' in row ? row.appointments!.map((item) => new Date(item.start + 7 * HOUR).toISOString().slice(11, 16)).join(', ') : ''}`),
	};
}

describe('what is sent, by what they last heard and how it is now', () => {
	it('nothing, and it is on: booked', async () => {
		const { desk, gathered, heard } = await world({});
		await desk(2, '14:00');
		await gathered();
		expect(heard()).toEqual(['booked 14:00']);
	});

	it('nothing, and it is off: nothing', async () => {
		const { desk, cancel, gathered, wait, heard, toCall } = await world({});
		const id = await desk(2, '14:00');
		await wait(2);
		await cancel(id);
		await gathered();
		expect([heard(), await toCall()]).toEqual([[], []]);
	});

	it('on, and it is on at the same time: nothing', async () => {
		const { desk, cancel, restore, move, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 2, '16:00');
		await wait(1);
		await cancel(id);
		await wait(1);
		await restore(id);
		await move(id, 2, '14:00');
		await gathered();
		expect(heard()).toEqual(['booked 14:00']);
	});

	it('on, and it is on at another time: moved, to that', async () => {
		const { desk, move, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 2, '16:00');
		await wait(2);
		await move(id, 2, '17:00');
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'moved 17:00']);
	});

	it('on, and it is off: cancelled, at the time they know', async () => {
		const { desk, move, cancel, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 3, '16:00');
		await wait(2);
		await cancel(id);
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'cancelled 14:00']);
	});

	it('off, and it is on: booked', async () => {
		const { desk, cancel, restore, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await cancel(id);
		await gathered();
		await restore(id);
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'cancelled 14:00', 'booked 14:00']);
	});

	it('off, and it is off: nothing', async () => {
		const { desk, cancel, restore, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await cancel(id);
		await gathered();
		await restore(id);
		await wait(2);
		await cancel(id);
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'cancelled 14:00']);
	});
});

describe('who never got a message but knows of the booking', () => {
	const cases: [string, Parameters<typeof spa>[0], boolean][] = [
		['booked before sending was on', { on: false }, true],
		['"booked" is switched off', { config: config({ booked: { on: false } }) }, false],
	];

	it.each(cases)('%s: moved away and back says nothing, a cancellation names the time they booked', async (_name, row, starts) => {
		const { start, desk, move, cancel, gathered, wait, heard } = await world(row);
		const id = await desk(2, '14:00');
		if (starts) await start();
		await gathered();
		await move(id, 2, '16:00');
		await wait(2);
		await move(id, 2, '14:00');
		await gathered();
		expect(heard()).toEqual([]);
		await move(id, 2, '16:00');
		await cancel(id);
		await gathered();
		expect(heard()).toEqual(['cancelled 14:00']);
	});

	it('told that it is off, and it is on again while "booked" is switched off: staff tell them', async () => {
		const { t, desk, cancel, restore, gathered, wait, heard, toCall } = await world({});
		const id = await desk(0, '14:00');
		await gathered();
		await cancel(id);
		await gathered();
		await t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, { config: config({ booked: { on: false } }) }); });
		await restore(id);
		await gathered();
		expect([heard(), await toCall()]).toEqual([['booked 14:00', 'cancelled 14:00'], ['booked off: 14:00']]);
		// Nobody looked in time: it still shows after the start, for a day.
		await wait(120);
		expect(await toCall()).toEqual(['booked off: 14:00']);
	});

	it('no app took the confirmation: staff tell them that it is off, once', async () => {
		const { desk, move, cancel, provider, gathered, heard, toCall } = await world({});
		const id = await desk(2, '14:00');
		provider.does = 'refuse';
		await gathered();
		provider.does = 'accept';
		await cancel(id);
		await gathered();
		await move(id, 2, '16:00');
		await gathered();
		expect([heard(), await toCall()]).toEqual([[], ['dropped unreached: 14:00']]);
	});
});

describe('what staff do counts too', () => {
	it('staff told them of the new time: a cancellation after it names that one', async () => {
		const { admin, desk, move, cancel, settle, provider, gathered, heard, toCall } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		provider.does = 'refuse';
		await move(id, 2, '16:00');
		await gathered();
		provider.does = 'accept';
		expect(await toCall()).toEqual(['moved no app: 16:00']);
		const { failed } = await admin.query(api.notifications.admin.problems, { seenOn });
		await admin.mutation(api.notifications.admin.contacted, { id: failed[0].id });
		await settle();
		await cancel(id);
		await gathered();
		expect([heard(), await toCall()]).toEqual([['booked 14:00', 'cancelled 16:00'], []]);
	});

	it('staff called about a reminder: the guest knows that time too', async () => {
		const { admin, desk, move, cancel, settle, until, provider, gathered, heard, toCall } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		provider.does = 'refuse';
		await move(id, 2, '16:00');
		await until(at(2, '12:00'));
		provider.does = 'accept';
		// One row: the reminder says the new time as well.
		expect(await toCall()).toEqual(['remind no app: 16:00']);
		const { failed } = await admin.query(api.notifications.admin.problems, { seenOn });
		await admin.mutation(api.notifications.admin.contacted, { id: failed[0].id });
		await settle();
		expect(await toCall()).toEqual([]);
		await cancel(id);
		await gathered();
		expect([heard(), await toCall()]).toEqual([['booked 14:00', 'cancelled 16:00'], []]);
	});

	it('they let a held confirmation go: the guest knows of the booking, and hears that it is off', async () => {
		const { admin, desk, cancel, pause, resume, settle, gathered, heard } = await world({});
		await pause();
		const id = await desk(2, '14:00');
		await gathered();
		const { held } = await admin.query(api.notifications.admin.problems, { seenOn });
		await admin.mutation(api.notifications.admin.decideHeld, { ids: held.map((row) => row.id), send: false });
		await settle();
		await resume();
		await cancel(id);
		await gathered();
		expect(heard()).toEqual(['cancelled 14:00']);
	});

	it('a guest with only a phone is on their list for what changes, not for the booking', async () => {
		const { desk, move, cancel, gathered, heard, toCall } = await world({});
		const id = await desk(2, '14:00', { guestEmail: undefined });
		await gathered();
		expect(await toCall()).toEqual([]);
		await move(id, 2, '16:00');
		await gathered();
		expect(await toCall()).toEqual(['moved no app: 16:00']);
		await cancel(id);
		await gathered();
		expect([heard(), await toCall()]).toEqual([[], ['dropped no app: 14:00']]);
	});
});

describe('another guest', () => {
	it('who gets the appointment hears that it is booked, and nothing of what the first was told', async () => {
		const { desk, details, cancel, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await details(id, other);
		await gathered();
		await cancel(id);
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'booked other@example.com 14:00', 'cancelled other@example.com 14:00']);
	});

	it('is one with another customer, not the same one with a phone put right', async () => {
		const { desk, details, link, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		await link(id, 'Saved Guest');
		await gathered();
		await details(id, { guestPhone: '+66810000009' });
		await gathered();
		expect(heard()).toEqual(['booked 14:00']);
		await link(id, 'Second Saved Guest');
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'booked 14:00']);
	});

	it('an address put right after the email was refused gets the confirmation', async () => {
		const { desk, details, provider, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		provider.does = 'refuse';
		await gathered();
		provider.does = 'accept';
		await details(id, { guestEmail: 'right@example.com' });
		await gathered();
		expect(heard()).toEqual(['booked right@example.com 14:00']);
	});
});

describe('staff put the appointment on another customer profile', () => {
	/** On a first profile, whose guest got the confirmation. */
	async function linked() {
		const made = await world({}), id = await made.desk(2, '14:00'), first = await made.link(id, 'Saved Guest');
		await made.gathered();
		return { ...made, id, first };
	}

	it('with the same phone and email: no second confirmation', async () => {
		const { id, link, gathered, heard, toCall } = await linked();
		await link(id, 'Saved Guest Two');
		await gathered();
		expect([heard(), await toCall()]).toEqual([['booked 14:00'], []]);
	});

	it('with the same phone and email, and cancelled before the wait is over: called off, once', async () => {
		const { id, link, cancel, wait, gathered, heard, toCall } = await linked();
		await link(id, 'Saved Guest Two');
		await wait(2);
		await cancel(id);
		await gathered();
		await wait(30);
		expect([heard(), await toCall()]).toEqual([['booked 14:00', 'cancelled 14:00'], []]);
	});

	it('that the first was merged into, with another email: no second confirmation, and called off once', async () => {
		const { id, first, link, merge, details, cancel, wait, gathered, heard } = await linked();
		const second = await link(id, 'Saved Guest Two');
		await details(id, { guestEmail: 'new@example.com' });
		await merge(first, second);
		await gathered();
		expect(heard()).toEqual(['booked 14:00']);
		await wait(2);
		await cancel(id);
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'cancelled new@example.com 14:00']);
	});

	it('that was never merged with the first, with another email: another guest', async () => {
		const { id, link, details, gathered, heard } = await linked();
		await link(id, 'Saved Guest Two');
		await details(id, { guestEmail: 'new@example.com' });
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'booked new@example.com 14:00']);
	});

	it.each([[false, ['booked 14:00', 'booked other@example.com 14:00']], [true, ['booked 14:00']]])('with another phone and email: another guest, as before (cancelled within the wait: %s)', async (cancelled, expected) => {
		const { id, link, details, cancel, wait, gathered, heard } = await linked();
		await link(id, 'Saved Guest Two');
		await details(id, other);
		await wait(2);
		if (cancelled) await cancel(id);
		await gathered();
		expect(heard()).toEqual(expected);
	});

	it.each([['before', '09:00'], ['after', '20:00']])('%s the reminder of the day before: that one and the one two hours before still go once', async (_name, time) => {
		const { id, link, until, heard } = await linked();
		await until(at(1, time));
		await link(id, 'Saved Guest Two');
		await until(at(2, '14:30'), [8, 9, 10, 11, 12, 13, 14]);
		expect(heard()).toEqual(['booked 14:00', 'reminder 14:00', 'reminder 14:00']);
	});
});

describe('a contact that changes while the email is on its way', () => {
	it('a phone put right between two attempts counts, also when no answer ever came', async () => {
		const { desk, details, provider, wait, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		provider.does = 'lose';
		await wait(5);
		await details(id, { guestPhone: '+66810000009' });
		await wait(30);
		provider.does = 'accept';
		await details(id, { guestPhone: '+66810000009', guestEmail: 'new@example.com' });
		await gathered();
		expect(heard()).toEqual(['booked 14:00']);
	});

	it('a customer linked after the attempt that may have arrived has not heard it through that one', async () => {
		const { desk, details, link, provider, wait, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		provider.does = 'lose';
		await wait(5);
		provider.does = 'busy';
		await link(id, 'Saved Guest');
		await wait(30);
		provider.does = 'accept';
		await details(id, other);
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'booked other@example.com 14:00']);
	});

	it('Send again turns out to be for somebody else by then: they get their own', async () => {
		const { desk, move, details, again, provider, wait, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await details(id, { guestEmail: 'new@example.com' });
		provider.does = 'busy';
		await move(id, 2, '16:00');
		await wait(20);
		await again();
		await details(id, { guestEmail: 'new@example.com', guestPhone: '+66810000009' });
		provider.does = 'accept';
		await wait(20);
		expect(heard()).toEqual(['booked 14:00', 'booked new@example.com 16:00']);
	});

	it('nobody took what came of it: a later customer has not heard it through the one before', async () => {
		const { desk, move, cancel, link, details, again, provider, wait, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		provider.does = 'lose';
		await move(id, 2, '16:00');
		await wait(30);
		await again();
		await cancel(id);
		await link(id, 'Saved Guest');
		await wait(30);
		await link(id, 'Saved Guest Two');
		await details(id, { guestEmail: 'new@example.com' });
		await wait(30);
		expect(heard().filter((text) => text.startsWith('cancelled'))).toEqual(['cancelled 16:00', 'cancelled new@example.com 16:00']);
	});


	it('the address it went to still counts when its answer never came', async () => {
		const { desk, details, provider, wait, gathered, heard } = await world({});
		const id = await desk(2, '14:00');
		provider.does = 'lose';
		await wait(5);
		await details(id, { guestEmail: 'typo@example.com' });
		provider.does = 'accept';
		await wait(2);
		await details(id, { guestPhone: '+66810000009' });
		await gathered();
		expect(heard()).toEqual(['booked 14:00']);
	});
});

describe('an app beside email', () => {
	afterEach(() => { delete ADAPTERS.whatsapp; });

	it('that declines in the end told nobody, and is asked with all that the message lists', async () => {
		const asked: (number | undefined)[] = [];
		ADAPTERS.whatsapp = {
			id: 'whatsapp', tells: true, ready: async () => ({ ok: true }), start: async () => ({ code: 'no_yes' }),
			reach: async (_ctx, job, person) => { asked.push(job.covers?.length); return { ok: true, to: person.phone ?? '' }; },
		};
		const { desk, gathered, heard, jobs } = await world({ config: config({}, { allowed: { whatsapp: true, email: true, line: false } }) });
		await desk(2, '14:00');
		await desk(2, '16:00');
		await gathered();
		const [job] = (await jobs()).filter((item) => item.state === 'sent');
		expect([asked, heard(), job.tries.map((item) => item.code ?? item.state), job.told?.map((item) => item.by)]).toEqual([[2], ['booked 14:00 16:00'], ['no_yes', 'sent'], [1, 1]]);
	});
});

describe('what the audits found', () => {
	it.each(['accept', 'busy'] as const)('B1: a cancelled one whose time is corrected before the message went is still called off (%s)', async (does) => {
		const { desk, cancel, move, provider, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await cancel(id);
		await wait(2);
		provider.does = does;
		await move(id, 2, '12:00');
		await wait(6);
		provider.does = 'accept';
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'cancelled 14:00']);
	});

	it.each([['waits', 0], ['is being retried', 6]])('B2: cancelled again while the first cancellation %s and it was booked again in between: called off', async (_name, minutes) => {
		const { desk, move, cancel, restore, provider, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 2, '16:00');
		await gathered();
		if (minutes) provider.does = 'busy';
		await cancel(id);
		await wait(minutes || 4);
		await restore(id);
		await wait(3);
		await cancel(id);
		provider.does = 'accept';
		await gathered();
		expect(heard()).toEqual(['booked 14:00', 'moved 16:00', 'cancelled 16:00']);
	});

	it.each(['accept', 'busy', 'refuse'] as const)('B3: a cancellation taken back makes no second confirmation (%s)', async (does) => {
		const { desk, move, cancel, restore, provider, gathered, wait, heard } = await world({});
		const id = await desk(2, '14:00');
		await move(id, 2, '16:00');
		await gathered();
		provider.does = does;
		await cancel(id);
		await wait(does === 'accept' ? 1 : 6);
		await restore(id);
		provider.does = 'accept';
		await gathered();
		expect(heard()).toEqual(['booked 16:00']);
	});

	it('S1: Send again takes nothing away from what a listed one was told: it is still called off', async () => {
		const { desk, cancel, again, provider, gathered, wait, heard } = await world({});
		await desk(2, '10:00');
		const second = await desk(2, '13:00');
		provider.does = 'lose';
		await gathered();
		provider.does = 'accept';
		await cancel(second);
		await wait(1);
		await again();
		await gathered();
		expect(heard()).toEqual(['booked 10:00 13:00', 'booked 10:00', 'cancelled 13:00']);
	});

	it.each([['its phone was corrected', { guestPhone: '+66810000009' }, 'booked 13:00'], ['it went to another guest', other, 'booked other@example.com 13:00']])('S2: a listed one is confirmed by itself when %s and the one that carried it is cancelled', async (_name, change, expected) => {
		const { desk, details, cancel, provider, gathered, wait, heard } = await world({});
		const first = await desk(2, '10:00'), second = await desk(2, '13:00');
		provider.does = 'busy';
		await wait(6);
		await details(second, change);
		await cancel(first);
		provider.does = 'accept';
		await gathered();
		expect(heard()).toEqual([expected]);
	});

	it('N1: a cancellation does not wait for a reminder that was put off to the morning', async () => {
		const { desk, move, cancel, until, tick, wait, heard, jobs } = await world({ config: config({ booked: { on: false }, remind: { on: true, times: [{ n: 1, unit: 'day', at: '20:30' }] } }) });
		const id = await desk(2, '14:00'), later = await desk(4, '10:00');
		await until(at(1, '19:45'), []);
		await move(later, 4, '11:00');
		await until(at(1, '20:30'), []);
		await tick();
		// Too close to the message before it.
		const reminder = (await jobs()).find((job) => job.message === 'remind')!;
		expect([reminder.state, reminder.tries, reminder.nextAt > at(2, '06:00')]).toEqual(['due', [], true]);
		await cancel(id);
		await wait(8);
		expect(heard()).toEqual(['moved 11:00', 'cancelled 14:00']);
	});
});

describe('a guest who was told who their therapist is', () => {
	/** Booked in chat, so the confirmation named the therapist; then the desk gives it to somebody else. */
	async function reassigned(source: 'whatsapp' | 'admin') {
		const world = await spa({});
		const id = await world.desk(2, '14:00');
		await world.t.run((ctx) => ctx.db.patch(id, { source, staffNameSnapshot: 'Mali Sample' }));
		await world.gathered();
		const before = world.mails().length;
		const appointment = (await world.t.run((ctx) => ctx.db.get(id)))!;
		await world.t.run(async (ctx) => {
			await ctx.db.patch(id, { staffNameSnapshot: 'Dao Sample', revision: (appointment.revision ?? 0) + 1 });
			await notifyAppointment(ctx, id, appointment);
		});
		await world.gathered();
		return { world, sent: world.mails().slice(before) };
	}

	it('hears when somebody else will be there', async () => {
		const { sent } = await reassigned('whatsapp');
		expect(sent).toHaveLength(1);
		expect(sent[0].text).toContain('New therapist: Dao (was Mali)');
		expect(sent[0].text).not.toContain('New time');
	});

	it('a guest the desk booked was told no name, so hears nothing of it', async () => {
		expect((await reassigned('admin')).sent).toEqual([]);
	});
});
