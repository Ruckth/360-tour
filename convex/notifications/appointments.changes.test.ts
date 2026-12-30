// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { at, config, spa } from '../testing/appointments.test-support';
import { closeResort, day, openResort } from '../testing/notifications.test-support';
import { APPOINTMENT_COPY } from './private/copy';
import { appointmentPage } from './private/appointments';

/** What can happen between a message being made and it reaching the guest, and after it did. */
beforeEach(openResort);
afterEach(closeResort);

const commands = api.services.commands;
const seenOn = day(0);
const times = (text: string) => text.match(/Time: \d\d:\d\d/g)?.map((line) => line.slice(6)) ?? [];
const kinds = (list: { subject: string; text: string }[]) => list.map((mail) => [mail.subject.includes('cancelled') ? 'off' : mail.subject.includes('changed') ? 'moved' : 'booked', ...times(mail.text)]);
const other = { guestName: 'Other Guest', guestPhone: '+66810000002', guestEmail: 'other@example.com' };

async function world(...args: Parameters<typeof spa>) {
	const made = await spa(...args);
	const { admin, appointmentRevision, settle } = made;
	const restore = async (id: Id<'appointments'>) => {
		await admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: id, expectedRevision: await appointmentRevision(id), status: 'booked', reason: 'Wrong one', effectiveAt: Date.now() });
		await settle();
	};
	const details = async (id: Id<'appointments'>, guest: { guestName: string; guestPhone: string; guestEmail?: string }) => {
		await admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId: id, expectedRevision: await appointmentRevision(id), notes: '', ...guest });
		await settle();
	};
	/** A little past the wait for more of the same day. */
	const wait = (minutes: number) => made.until(Date.now() + minutes * 60_000, []);
	return { ...made, restore, details, wait };
}

describe('a cancellation after an earlier one', () => {
	it('is sent again when the guest was told in between that it is on, and each only once', async () => {
		const { desk, cancel, restore, gathered, mails } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		for (let round = 0; round < 2; round++) {
			await cancel(id);
			await gathered();
			await restore(id);
			await gathered();
		}
		expect(kinds(mails()).map(([kind]) => kind)).toEqual(['booked', 'off', 'booked', 'off', 'booked']);
	});

	it('is sent when the earlier one was a mistake taken back before it went', async () => {
		const { desk, cancel, restore, gathered, wait, mails } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await cancel(id);
		await wait(1);
		await restore(id);
		await wait(60);
		expect(mails()).toHaveLength(1);
		await cancel(id);
		await gathered();
		expect(kinds(mails()).map(([kind]) => kind)).toEqual(['booked', 'off']);
	});
});

describe('one listed in another one’s message', () => {
	it.each([
		['the phone was corrected', async (w: Awaited<ReturnType<typeof world>>, id: Id<'appointments'>) => w.details(id, { guestName: 'Sample Guest', guestPhone: '+66810000009', guestEmail: 'guest@example.com' })],
		['it was linked to a customer', async (w: Awaited<ReturnType<typeof world>>, id: Id<'appointments'>) => w.t.run(async (ctx) => {
			const customerId = await ctx.db.insert('customers', { name: 'Saved Guest', revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 });
			await ctx.db.patch(id, { attendeeId: customerId });
		})],
	])('is still cancelled aloud after %s', async (_name, change) => {
		const w = await world({});
		await w.desk(2, '10:00');
		const second = await w.desk(2, '13:00');
		await w.gathered();
		await change(w, second);
		await w.cancel(second);
		await w.gathered();
		expect(kinds(w.mails())).toEqual([['booked', '10:00', '13:00'], ['off', '13:00']]);
	});

	const seen = (list: { to: string; text: string }[]) => list.map((mail) => [String(mail.to), times(mail.text), mail.text.includes('Other Guest'), mail.text.includes('Sample Guest')]);

	it.each([
		['the listed one', 1, '10:00', '13:00'],
		['the job’s own', 0, '13:00', '10:00'],
	])('%s goes to another guest while the email waits: each is told only of their own', async (_name, moved, kept, given) => {
		const { desk, details, wait, provider, mails } = await world({});
		const ids = [await desk(2, '10:00'), await desk(2, '13:00')];
		provider.does = 'busy';
		await wait(5.5);
		await details(ids[moved], other);
		provider.does = 'accept';
		await wait(60);
		expect(seen(mails()).sort()).toEqual([['guest@example.com', [kept], false, true], ['other@example.com', [given], true, false]]);
	});

	it('the listed one goes to another guest after the email failed: sent again, it is left out', async () => {
		const { admin, desk, details, gathered, provider, mails, settle } = await world({});
		await desk(2, '10:00');
		const second = await desk(2, '13:00');
		provider.does = 'refuse';
		await gathered();
		await details(second, other);
		const [row] = await admin.query(api.bookings.guestEmailDelivery.failed, { seenOn });
		provider.does = 'accept';
		await admin.mutation(api.bookings.guestEmailDelivery.resend, { id: row.id });
		await settle();
		await gathered();
		expect(seen(mails()).sort()).toEqual([['guest@example.com', ['10:00'], false, true], ['other@example.com', ['13:00'], true, false]]);
	});

	it('the job’s own goes to another address after the email failed: the old one is not sent again', async () => {
		const { admin, desk, details, gathered, provider } = await world({});
		const first = await desk(2, '10:00');
		await desk(2, '13:00');
		provider.does = 'refuse';
		await gathered();
		await details(first, other);
		const [row] = await admin.query(api.bookings.guestEmailDelivery.failed, { seenOn });
		expect(row.canResend).toBe(false);
	});
});

describe('the flight question for a ride nobody said the way of', () => {
	it.each([
		['the arrival day', 1, true],
		['the check-out day', 4, false],
		['a day in the middle of the stay', 3, false],
	])('on %s', async (_name, days, asks) => {
		const { book, service, desk, gathered, mails } = await world({});
		const bookingId = await book({ status: 'confirmed', checkIn: day(1), checkOut: day(4), nights: 3, guestEmailsOff: false });
		const serviceId = await service('airport-transfer', 'Airport transfer', { price: 80_000 });
		await desk(days, '14:00', { serviceId, bookingId });
		await gathered();
		const ride = mails().find((mail) => mail.text.includes('Airport transfer'))!;
		expect(ride.text.includes(APPOINTMENT_COPY.en.words.askFlight)).toBe(asks);
	});
});

describe('the last reminder', () => {
	const reminders = <Mail extends { subject: string }>(list: Mail[]) => list.filter((mail) => /^(Reminder: your appointment|Today )/.test(mail.subject));

	it.each([[5, '10:00'], [5, '10:30'], [2, '10:30']])('goes although another email just went (day %i, %s)', async (days, time) => {
		const { book, desk, until, mails } = await world({});
		const bookingId = await book({ status: 'confirmed', checkIn: day(2), checkOut: day(5), nights: 3, guestEmailsOff: false });
		await desk(days, time, { bookingId });
		await until(at(days, '12:00'), [7, 8, 9, 10, 11]);
		expect(reminders(mails())).toHaveLength(2);
	});

	it('that no app takes puts nobody on the list when an earlier one reached them', async () => {
		const { admin, desk, until, provider, mails, jobs } = await world({});
		await desk(2, '14:00');
		await until(at(1, '12:00'));
		provider.does = 'refuse';
		await until(at(2, '15:00'), [9, 11, 12, 13]);
		expect(reminders(mails())).toHaveLength(1);
		expect((await jobs()).filter((job) => job.message === 'remind').map((job) => [job.state, job.reason])).toEqual([['sent', undefined], ['skipped', 'reminded']]);
		expect((await admin.query(api.notifications.admin.problems, { seenOn })).failed).toEqual([]);
	});
});

describe('rides', () => {
	it('get no thank-you, and are not listed in the one for a treatment', async () => {
		const { admin, service, desk, gathered, until, mails, appointmentRevision, settle } = await world({ config: config({ thanks: { on: true, times: [{ n: 1, unit: 'day', at: '10:00' }] } }) });
		const serviceId = await service('airport-transfer', 'Airport transfer', { price: 80_000 });
		const ids = [await desk(1, '10:00', { serviceId }), await desk(1, '13:00'), await desk(1, '15:00', { serviceId, ...other })];
		await gathered();
		await until(at(1, '15:30'), [9, 10, 12, 15]);
		for (const id of ids) {
			for (const status of ['arrived', 'in_service', 'completed'] as const) await admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status, expectedRevision: await appointmentRevision(id) });
		}
		await settle();
		await until(at(3, '12:00'), [9, 10, 11]);
		const thanks = mails().filter((mail) => mail.subject === 'Thank you for your visit');
		expect(thanks.map((mail) => [String(mail.to), mail.text.includes('Airport')])).toEqual([['guest@example.com', false]]);
	});
});

describe('moved away and back before the message went', () => {
	it('says nothing', async () => {
		const { desk, move, gathered, mails, messages } = await world({});
		const id = await desk(2, '14:00');
		await gathered();
		await move(id, 2, '16:00');
		await move(id, 2, '14:00');
		await gathered();
		expect([kinds(mails()).length, await messages()]).toEqual([1, ['booked sent', 'moved skipped unchanged']]);
	});
});

describe('booked again at the time of a cancellation that still waits', () => {
	it('the cancellation goes first', async () => {
		const { desk, cancel, gathered, wait, mails, otherStaffId } = await world({});
		const old = await desk(2, '14:00');
		await gathered();
		await desk(2, '14:00', { staffId: otherStaffId });
		await wait(1);
		await cancel(old);
		await wait(30);
		expect(kinds(mails()).map(([kind]) => kind)).toEqual(['booked', 'off', 'booked']);
	});
});

describe('a deposit taken back before the cancellation', () => {
	it('who was told it is on still hears that it is off', async () => {
		const { t, service, desk, cancel, gathered, mails, appointment, appointmentRevision, admin, settle } = await world({});
		const serviceId = await service('aroma-sample', 'Aroma massage', { price: 90_000, rangedPrice: { minimum: 90_000, maximum: 120_000, deposit: 30_000, conditions: 'Oil.' } });
		const id = await desk(2, '14:00', { serviceId });
		const { rangeOffer } = await appointment(id);
		await admin.mutation(commands.recordAppointmentDeposit.recordAppointmentDeposit, { appointmentId: id, expectedRevision: await appointmentRevision(id), offerVersion: rangeOffer!.version, method: 'cash', idempotencyKey: 'sample-deposit-1' });
		await settle();
		await gathered();
		await t.run((ctx) => ctx.db.patch(id, { amountPaid: 0, paymentStatus: 'unpaid' }));
		await cancel(id);
		await gathered();
		expect(kinds(mails()).map(([kind]) => kind)).toEqual(['booked', 'off']);
	});
});

describe('one pass of the tick', () => {
	it('reads each day once, however many are on it', async () => {
		const { t, desk, gathered } = await world({});
		for (const [days, time] of [[1, '10:00'], [1, '12:00'], [1, '14:00'], [2, '10:00'], [2, '12:00']] as const) await desk(days, time);
		await gathered();
		vi.setSystemTime(at(0, '18:00'));
		let reads = 0;
		await t.run(async (ctx) => {
			const row = (await ctx.db.query('notificationSettings').first())!;
			const db = new Proxy(ctx.db, {
				get(target, key) {
					const value = Reflect.get(target, key) as unknown;
					if (key !== 'query') return typeof value === 'function' ? value.bind(target) : value;
					return (table: 'appointments') => {
						const query = target.query(table);
						if (table !== 'appointments') return query;
						return new Proxy(query, {
							get: (inner, name) => name === 'withIndex'
								? (index: 'by_start', range: never) => { const ranged = inner.withIndex(index, range); return new Proxy(ranged, { get: (q, method) => { if (method === 'take') reads++; const found = Reflect.get(q, method) as (...given: unknown[]) => unknown; return found.bind(q); } }); }
								: (Reflect.get(inner, name) as (...given: unknown[]) => unknown).bind(inner),
						});
					};
				},
			});
			await appointmentPage({ ...ctx, db } as unknown as MutationCtx, { config: row.config as never, policy: { checkInTime: '14:00', checkOutTime: '12:00' } as never, since: row.since }, { from: day(0), to: day(4) }, null, Date.now(), 0);
		});
		expect(reads).toBe(2);
	});
});
