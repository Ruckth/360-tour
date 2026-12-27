// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { spa } from '../testing/appointments.test-support';
import { closeResort, day, HOUR, openResort } from '../testing/notifications.test-support';
import { both, onWhatsapp } from '../testing/whatsapp.test-support';

/** What a guest was told of an appointment, when WhatsApp says it first and email is the next app. Meta is a fake: nothing leaves the test. */
beforeEach(openResort);
afterEach(closeResort);

const commands = api.services.commands, seenOn = day(0);
const NOT_THERE = { errors: [{ code: 131026 }] };
const kindOf = (words: string) => /remind/i.test(words) ? 'reminder' : /cancelled|dropped/.test(words) ? 'cancelled' : /changed|moved/.test(words) ? 'moved' : 'booked';

async function world() {
	const made = await onWhatsapp(await spa({ config: both() })), { admin, t } = made;
	const say = (appointmentId: Id<'appointments'>, on: boolean) => admin.mutation(commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId, on });
	return {
		...made, say,
		/** Booked at the desk, with a yes for WhatsApp. */
		visit: async (time: string, extra: Record<string, unknown> = {}) => { const id = await made.desk(2, time, extra); await say(id, true); return id; },
		/** That many minutes, with nothing but what the server scheduled. */
		wait: (minutes: number) => made.until(Date.now() + minutes * 60_000, []),
		restore: async (id: Id<'appointments'>) => {
			await admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: id, expectedRevision: await made.appointmentRevision(id), status: 'booked', reason: 'Wrong one', effectiveAt: Date.now() });
			await made.settle();
		},
		/** Until WhatsApp's try is made, but its message still waits to be handed over. */
		tried: async (minutes: number) => {
			await made.until(Date.now() + minutes * 60_000 - 1, []);
			vi.advanceTimersByTime(1);
			await t.finishInProgressScheduledFunctions();
			expect((await made.sends()).map((send) => send.state)).toEqual(['queued']);
		},
		/** What the guest got on each app: what it says, and the times it names. */
		texts: () => made.sent.filter((item) => item.text).map((item) => [kindOf(item.text!), ...(item.values.list.match(/\d\d:\d\d/g) ?? [])].join(' ')),
		mails: () => made.mails().map((mail) => [kindOf(mail.subject), ...(mail.text.match(/Time: \d\d:\d\d/g) ?? []).map((line) => line.slice(6))].join(' ')),
		lists: async () => {
			const { failed, unsure } = await admin.query(api.notifications.admin.problems, { seenOn });
			const times = (rows: typeof failed) => rows.map((row) => `${row.message}: ${'appointments' in row ? row.appointments!.map((item) => new Date(item.start + 7 * HOUR).toISOString().slice(11, 16)).join(', ') : ''}`);
			return { failed: times(failed), unsure: times(unsure) };
		},
	};
}

describe('the answer to a WhatsApp message is lost', () => {
	it('they may have it, so once it is cancelled they hear that, once, and the booking never goes by email', async () => {
		const { visit, cancel, wait, meta, receipt, texts, mails, messages } = await world();
		meta.does = 'lose';
		const id = await visit('14:00');
		await wait(6);
		expect(texts()).toEqual(['booked 14:00']);
		meta.does = 'accept';
		await cancel(id);
		await wait(6);
		await receipt(1, 'delivered');
		await wait(5 * 60);
		expect([texts(), mails(), await messages()]).toEqual([['booked 14:00', 'cancelled 14:00'], [], ['booked unsure', 'dropped sent']]);
	});

	it('Meta says later that it did not arrive: they never heard of it, so nothing is called off', async () => {
		const { visit, cancel, wait, meta, receipt, texts, mails, lists } = await world();
		meta.does = 'lose';
		const id = await visit('14:00');
		await wait(6);
		meta.does = 'accept';
		await cancel(id);
		await wait(1);
		await receipt(0, 'failed', NOT_THERE);
		await wait(5 * 60);
		// They know of it from booking it, so staff tell them.
		expect([texts(), mails(), await lists()]).toEqual([['booked 14:00'], [], { failed: ['dropped: 14:00'], unsure: [] }]);
	});
});

describe('the yes is taken back between WhatsApp’s try and its send', () => {
	it('email says it, once, and only that counts', async () => {
		const { visit, say, tried, wait, cancel, texts, mails } = await world();
		const id = await visit('14:00');
		await tried(5);
		await say(id, false);
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([[], ['booked 14:00']]);
		await cancel(id);
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([[], ['booked 14:00', 'cancelled 14:00']]);
	});

	it('and email fails too: nothing was told, so moved it is booked at its new time', async () => {
		const { visit, say, tried, wait, move, provider, texts, mails } = await world();
		const id = await visit('14:00');
		await tried(5);
		await say(id, false);
		provider.does = 'refuse';
		await wait(60);
		expect([texts(), mails()]).toEqual([[], []]);
		provider.does = 'accept';
		await move(id, 2, '16:00');
		await wait(60);
		expect([texts(), mails()]).toEqual([[], ['booked 16:00']]);
	});
});

describe('Meta took it, and says later that it did not arrive', () => {
	it('before anything else was due: email says it at once, and once', async () => {
		const { visit, wait, receipt, texts, mails } = await world();
		await visit('14:00');
		await wait(6);
		await receipt(0, 'failed', NOT_THERE);
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([['booked 14:00'], ['booked 14:00']]);
	});

	it('it was moved meanwhile: the look at it says booked, not moved', async () => {
		const { visit, wait, move, receipt, texts, mails } = await world();
		const id = await visit('14:00');
		await wait(6);
		await move(id, 2, '16:00');
		await wait(1);
		await receipt(0, 'failed', NOT_THERE);
		await wait(6);
		await receipt(1, 'delivered');
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([['booked 14:00', 'booked 16:00'], []]);
	});

	it('the email that followed left one of the two out: that one is told after all', async () => {
		const { visit, otherStaffId, wait, move, receipt, texts, mails } = await world();
		const first = await visit('14:00');
		await visit('17:00', { staffId: otherStaffId });
		await wait(6);
		expect(texts()).toEqual(['booked 14:00 17:00']);
		// Away and back again within the few minutes a change waits: just then the wait for WhatsApp is over.
		await wait(27);
		await move(first, 2, '15:00');
		await wait(3);
		expect(mails()).toEqual(['booked 17:00']);
		await move(first, 2, '14:00');
		await wait(30);
		expect([texts().length, mails().length]).toEqual([1, 1]);
		await receipt(0, 'failed', NOT_THERE);
		await wait(1);
		await receipt(1, 'delivered');
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([['booked 14:00 17:00', 'booked 14:00'], ['booked 17:00']]);
	});
});

describe('a message is on its way when Meta says that the one before it did not arrive', () => {
	it('moved: nothing shows that it came either, so email says it when the wait is over', async () => {
		const { visit, wait, move, receipt, texts, mails } = await world();
		const id = await visit('14:00');
		await wait(6);
		await move(id, 2, '16:00');
		await wait(6);
		await receipt(0, 'failed', NOT_THERE);
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([['booked 14:00', 'moved 16:00'], ['moved 16:00']]);
	});

	it('booked again at another time, after a cancellation: email says that one', async () => {
		const { visit, wait, move, cancel, restore, receipt, texts, mails } = await world();
		const id = await visit('14:00');
		await wait(6);
		await receipt(0, 'delivered');
		await cancel(id);
		await wait(6);
		await restore(id);
		await move(id, 2, '16:00');
		await wait(6);
		await receipt(1, 'failed', NOT_THERE);
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([['booked 14:00', 'cancelled 14:00', 'booked 16:00'], ['booked 16:00']]);
	});

	it('moved and then cancelled: they know the first time, so email names that one', async () => {
		const { visit, wait, move, cancel, receipt, texts, mails } = await world();
		const id = await visit('14:00');
		await wait(6);
		await receipt(0, 'delivered');
		await move(id, 2, '16:00');
		await wait(6);
		await cancel(id);
		await wait(6);
		await receipt(1, 'failed', NOT_THERE);
		await wait(5 * 60);
		expect([texts(), mails()]).toEqual([['booked 14:00', 'moved 16:00', 'cancelled 16:00'], ['cancelled 14:00']]);
	});

	it('cancelled: email says so when the wait is over, and staff have nothing to do', async () => {
		const { visit, wait, cancel, receipt, texts, mails, lists } = await world();
		const id = await visit('14:00');
		await wait(6);
		await cancel(id);
		await wait(6);
		await receipt(0, 'failed', NOT_THERE);
		await wait(5 * 60);
		expect([texts(), mails(), await lists()]).toEqual([['booked 14:00', 'cancelled 14:00'], ['cancelled 14:00'], { failed: [], unsure: [] }]);
	});
});

it('the email is corrected before a cancellation goes, and the phone after it: still the same guest, so email follows', async () => {
	const { admin, visit, appointment, appointmentRevision, cancel, wait, receipt, texts, mails } = await world();
	const id = await visit('14:00');
	const correct = async (change: object) => {
		const { guestName, guestPhone, guestEmail } = await appointment(id);
		await admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId: id, expectedRevision: await appointmentRevision(id), guestName, guestPhone, guestEmail, notes: '', ...change });
	};
	await wait(6);
	await receipt(0, 'delivered');
	await correct({ guestEmail: 'guest3@example.com' });
	await cancel(id);
	await wait(6);
	await correct({ guestPhone: '+66 81 000 0011' });
	await wait(5 * 60);
	expect([texts(), mails()]).toEqual([['booked 14:00', 'cancelled 14:00'], ['cancelled 14:00']]);
});

it('put on another customer profile while a cancellation may still arrive: the same phone and email, so email follows', async () => {
	const { admin, t, visit, appointmentRevision, cancel, wait, receipt, texts, mails } = await world();
	const id = await visit('14:00');
	const link = async (name: string) => {
		const customerId = await t.run((ctx) => ctx.db.insert('customers', { name, revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 }));
		await admin.mutation(commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId: id, expectedRevision: await appointmentRevision(id), customerId, reason: 'Known guest' });
	};
	await link('Saved Guest');
	await wait(6);
	await receipt(0, 'delivered');
	await cancel(id);
	await wait(6);
	await link('Saved Guest Two');
	await wait(5 * 60);
	expect([texts(), mails()]).toEqual([['booked 14:00', 'cancelled 14:00'], ['cancelled 14:00']]);
});

it('one of two in a message is moved between the try and the send: one message, with the new time', async () => {
	const { visit, otherStaffId, tried, wait, move, receipt, texts, mails } = await world();
	await visit('14:00');
	const second = await visit('16:00', { staffId: otherStaffId });
	await tried(5);
	await move(second, 2, '17:00', otherStaffId);
	await wait(16);
	expect(texts()).toEqual(['booked 14:00 17:00']);
	await receipt(0, 'delivered');
	await wait(5 * 60);
	expect([texts(), mails()]).toEqual([['booked 14:00 17:00'], []]);
});

it('staff told a guest whose message may not have arrived: that counts, whatever Meta says later', async () => {
	const { admin, visit, cancel, restore, wait, receipt, texts, mails, lists } = await world();
	const id = await visit('14:00', { guestEmail: '' });
	await wait(6);
	await receipt(0, 'delivered');
	await cancel(id);
	await wait(40);
	expect(await lists()).toEqual({ failed: [], unsure: ['dropped: 14:00'] });
	await admin.mutation(api.notifications.admin.contacted, { id: (await admin.query(api.notifications.admin.problems, { seenOn })).unsure[0].id });
	await receipt(1, 'failed', NOT_THERE);
	await wait(60);
	expect([texts(), mails(), await lists()]).toEqual([['booked 14:00', 'cancelled 14:00'], [], { failed: [], unsure: [] }]);
	// They know it is off, so on again is news.
	await restore(id);
	await wait(6);
	expect(texts()).toEqual(['booked 14:00', 'cancelled 14:00', 'booked 14:00']);
});
