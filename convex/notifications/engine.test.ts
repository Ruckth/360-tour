// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { tickPage } from './private/tick';
import { at, closeResort, config, day, HOUR, openResort, resort } from '../testing/notifications.test-support';

beforeEach(openResort);
afterEach(closeResort);

const DAYTIME = [8, 9, 10, 12, 14, 16, 18];

it('a stay from booking to goodbye: each message once, at its time, with a My trip link that is not kept', async () => {
	const { book, confirm, until, sent, mails, jobs, states, read, t } = await resort({}, { checksOut: true });
	const stay = await book();
	await confirm(stay);
	await until(at(16, '12:00'));
	expect(sent()).toEqual([
		'0 12:00 Your stay at Villa Sample is confirmed',
		'3 09:00 Before your trip to Villa Sample',
		'7 09:00 Your stay at Villa Sample is coming up',
		'10 09:00 Your arrival at Villa Sample',
		'12 18:00 Your check-out from Villa Sample',
		'15 10:00 Thank you for staying at Villa Sample',
	]);
	for (const mail of mails()) expect(mail).toMatchObject({ to: 'guest@example.com', from: '"Sample Resort" <stay@example.com>', reply_to: 'stay@example.com', text: expect.stringMatching(/resort\.example\/trip\/[\w-]{43}/) });
	expect(await states()).toEqual(['confirmed', 'trip', 'before', 'arrive', 'leave', 'after'].map((message) => `${message} sent email:sent`));
	const all = await jobs();
	expect(all.some((job) => job.tripLink !== undefined)).toBe(false);
	expect(await read(stay)).toMatchObject({ preArrivalEmailQueuedAt: at(7, '09:00'), reviewEmailQueuedAt: at(15, '10:00') });
	// Every message's link opens, whichever the guest taps.
	const grants = await t.run((ctx) => ctx.db.query('tripLinkGrants').collect());
	expect(grants.filter((grant) => grant.revokedAt === undefined).map((grant) => grant._id)).toEqual(all.map((job) => job.tripGrantId));
});

describe('the right message for when they booked', () => {
	it.each([
		['late the day before: what to know, then the arrival', at(9, '15:00'), ['9 15:00 Your stay at Villa Sample is confirmed', '9 18:00 Your stay at Villa Sample is coming up', '10 09:00 Your arrival at Villa Sample']],
		['on the day', at(10, '10:00'), ['10 10:00 Your stay at Villa Sample is confirmed', '10 12:00 Your arrival at Villa Sample']],
		['at night before the day: at once, the rest in the morning', at(9, '23:30'), ['9 23:30 Your stay at Villa Sample is confirmed', '10 09:00 Your arrival at Villa Sample']],
		['five days ahead', at(5, '16:00'), ['5 16:00 Your stay at Villa Sample is confirmed', '5 18:00 Before your trip to Villa Sample', '7 09:00 Your stay at Villa Sample is coming up', '10 09:00 Your arrival at Villa Sample']],
	])('booked %s', async (_name, booked, expected) => {
		const { book, confirm, until, sent } = await resort({});
		await until(booked, []);
		await confirm(await book());
		await until(at(11, '12:00'), DAYTIME);
		expect(sent()).toEqual(expected);
	});

	it('a stay written down after it ended, or entered without telling the guest, gets nothing', async () => {
		const { book, confirm, until, states, sent } = await resort({});
		await book({ status: 'confirmed', checkIn: day(-5), checkOut: day(-1), nights: 4 });
		await confirm(await book({ guestEmailsOff: true, checkIn: day(2), checkOut: day(4), nights: 2 }));
		await until(at(7, '12:00'));
		expect([sent(), await states()]).toEqual([[], []]);
	});

	it('payment is asked for only when the owner turned it on and money is due, once', async () => {
		const pay = config({ pay: { on: true, times: [{ n: 7, unit: 'day', at: '10:00' }] }, trip: { on: false, times: [{ n: 7, unit: 'day', at: '09:00' }] } });
		const { book, until, sent, mails } = await resort({ config: pay });
		await book({ status: 'confirmed', guestEmail: 'owes@example.com', amountPaid: 1_000_000 });
		await book({ status: 'confirmed', guestEmail: 'paid@example.com', paymentStatus: 'paid' });
		await until(at(4, '12:00'));
		expect(mails().map((mail) => String(mail.to))).toEqual(['owes@example.com']);
		expect(sent()).toEqual(['3 10:00 Payment for your stay at Villa Sample']);
		expect(mails()[0].text).toContain('฿20,000');
	});
});

describe('the guest’s own clock', () => {
	it('at home a message comes in their morning, while it is day here too; at the resort, by the resort’s clock', async () => {
		const { book, until, sent } = await resort({});
		// New York is 12 hours behind in winter: nine there is night here, so it comes an hour earlier.
		await book({ status: 'confirmed', guestPhone: '+12125550100', guestTimeZone: 'America/New_York' });
		await until(at(13, '08:00'), [9, 18, 20, 21]);
		expect(sent()).toEqual([
			'3 20:00 Before your trip to Villa Sample',
			'7 20:00 Your stay at Villa Sample is coming up',
			'10 09:00 Your arrival at Villa Sample',
			'12 18:00 Your check-out from Villa Sample',
		]);
	});

	it.each([['America/New_York', '20:00', '10:00'], ['America/Los_Angeles', '20:00', '10:00'], ['America/New_York', '17:00', '14:00'], ['Pacific/Auckland', '16:00', '12:00'], ['Europe/London', '20:30', '11:30']])(
		'quiet hours of any width: it goes when staff were told it would (%s, %s to %s)', async (guestTimeZone, from, to) => {
			const world = await resort({ config: config({}, { quiet: { on: true, from, to } }) }, { checksOut: true }), { admin, book, until, tick, mails } = world;
			await until(at(1, '12:00'), []);
			const stay = await book({ status: 'confirmed', guestTimeZone });
			const { coming } = (await admin.query(api.notifications.admin.forSubject, { subjectType: 'stay', subjectId: stay, seenOn: day(1) }))!;
			const planned = coming!.map((row) => row.at!).sort((a, b) => a - b);
			expect(planned).toHaveLength(5);
			for (const time of planned) {
				// The tick is a few minutes late.
				await until(time + 7 * 60_000, []);
				await tick();
			}
			expect(mails().map((mail) => mail.at - 7 * 60_000)).toEqual(planned);
			for (const time of planned) {
				const clock = new Date(time + 7 * HOUR).toISOString().slice(11, 16);
				expect(clock >= to && clock < from, clock).toBe(true);
			}
		},
	);

	it('two hours pass between two messages to the same person, also about another stay', async () => {
		const { book, confirm, until, sent } = await resort({});
		await book({ status: 'confirmed', checkIn: day(4), checkOut: day(6), nights: 2 });
		await until(at(1, '08:00'));
		await confirm(await book({ checkIn: day(40), checkOut: day(42), nights: 2 }));
		await until(at(1, '12:00'));
		expect(sent()).toEqual(['0 18:00 Before your trip to Villa Sample', '1 08:00 Your stay at Villa Sample is confirmed', '1 10:00 Your stay at Villa Sample is coming up']);
	});
});

it('one person with five villas for one day: one “coming up” and one check-out reminder for all, the rest for each, at its time', async () => {
	const { book, villa, until, sent, mails, states } = await resort({}, { checksOut: true });
	for (const name of ['one', 'two', 'three', 'four', 'five']) await book({ propertyId: await villa(name), status: 'confirmed' });
	await until(at(16, '12:00'));
	const each = (line: string) => Array(5).fill(line);
	expect(sent()).toEqual([
		...each('3 09:00 Before your trip to Villa Sample'), '7 09:00 Your stay at Villa Sample, Villa Sample, Villa Sample, Villa Sample, Villa Sample is coming up',
		// Each still has money to pay, so each arrival message keeps its own.
		...each('10 09:00 Your arrival at Villa Sample'),
		'12 18:00 Your check-out from Villa Sample, Villa Sample, Villa Sample, Villa Sample, Villa Sample', ...each('15 10:00 Thank you for staying at Villa Sample'),
	]);
	const all = await states();
	expect(all.filter((state) => !state.endsWith('sent email:sent'))).toEqual([...Array(4).fill('before skipped together'), ...Array(4).fill('leave skipped together')]);
	const [first, second] = mails();
	expect(second.at - first.at).toBeGreaterThanOrEqual(250);
});

describe('never twice', () => {
	it('two ticks at once, a tick again, and a step again make one message', async () => {
		const { t, book, until, settle, tick, sent, states, jobs } = await resort({});
		await book({ status: 'confirmed' });
		await until(at(3, '09:00'), []);
		await Promise.all([t.mutation(internal.notifications.run.tick, {}), t.mutation(internal.notifications.run.tick, {})]);
		await settle();
		await tick();
		const [job] = await jobs();
		await t.mutation(internal.notifications.run.step, { jobId: job._id });
		await t.mutation(internal.notifications.run.step, { jobId: job._id });
		await settle();
		expect([sent(), await states()]).toEqual([['3 09:00 Before your trip to Villa Sample'], ['trip sent email:sent']]);
	});

	it('a step run twice while the email is on its way starts no second one', async () => {
		const { t, book, until, settle, sent, jobs } = await resort({});
		await book({ status: 'confirmed' });
		await until(at(3, '09:00'), []);
		await t.mutation(internal.notifications.run.tick, {});
		while (!(await jobs()).length) await t.finishInProgressScheduledFunctions();
		const [job] = await jobs();
		await Promise.all([1, 2, 3].map(() => t.mutation(internal.notifications.run.step, { jobId: job._id })));
		await settle();
		expect(sent()).toHaveLength(1);
		expect(await t.run((ctx) => ctx.db.query('guestEmailDeliveries').collect())).toHaveLength(1);
	});

	it('what the scheduler lost goes with a later tick', async () => {
		const { book, admin, lose, until, sent, states } = await resort({});
		const stay = await book();
		await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: stay, action: 'confirm' });
		await lose();
		expect(await states()).toEqual(['confirmed due']);
		await until(at(0, '14:00'), [13, 14]);
		expect(sent()).toEqual(['0 13:00 Your stay at Villa Sample is confirmed']);
	});

	it('no answer from the provider: it may have arrived, so nothing goes again, and My trip links keep working', async () => {
		const { book, confirm, provider, until, sent, states, t } = await resort({});
		provider.does = 'lose';
		await confirm(await book());
		await until(at(0, '20:00'), [13, 14, 15, 16, 17, 18, 19]);
		provider.does = 'accept';
		await until(at(1, '12:00'));
		expect(sent()).toEqual(['0 12:00 Your stay at Villa Sample is confirmed']);
		expect(await states()).toEqual(['confirmed unsure email:no_response']);
		expect((await t.run((ctx) => ctx.db.query('tripLinkGrants').collect())).map((grant) => grant.revokedAt)).toEqual([undefined]);
	});

	it('an answer that never comes back to the job ends it as unsure after two hours', async () => {
		const { book, confirm, provider, lose, until, sent, states, t } = await resort({});
		provider.does = 'busy';
		await confirm(await book());
		// The outbox row is gone, so nothing will report on it.
		await lose();
		await t.run(async (ctx) => { for (const row of await ctx.db.query('guestEmailDeliveries').collect()) await ctx.db.delete(row._id); });
		provider.does = 'accept';
		await until(at(0, '16:00'), [13, 14, 15]);
		expect([sent(), await states()]).toEqual([[], ['confirmed unsure email:no_answer']]);
	});
});

describe('never wrong', () => {
	/** A message that is due at 09:00 but waits for two hours after another one to the same person. */
	const waiting = async () => {
		const world = await resort({});
		const stay = await world.book({ status: 'confirmed' });
		await world.until(at(7, '08:30'), [9]);
		await world.confirm(await world.book({ checkIn: day(60), checkOut: day(62), nights: 2 }));
		await world.until(at(7, '09:00'), [9]);
		expect((await world.states()).slice(-1)).toEqual(['before due']);
		return { ...world, stay };
	};

	it('cancelled between due and send: only the cancellation goes', async () => {
		const { stay, cancel, until, sent, states } = await waiting();
		await cancel(stay);
		await until(at(12, '12:00'));
		expect(sent().slice(2)).toEqual(['7 09:00 Your booking at Villa Sample is cancelled']);
		expect((await states()).slice(2)).toEqual(['before skipped cancelled', 'cancelled sent email:sent']);
	});

	it('moved between due and send: the old one never goes, the new date gets its own', async () => {
		const { stay, edit, until, sent, states } = await waiting();
		await edit(stay, { checkIn: day(12), checkOut: day(15) });
		await until(at(9, '12:00'));
		expect(sent().slice(2)).toEqual(['7 09:00 Your booking at Villa Sample was updated', '7 18:00 Before your trip to Villa Sample', '9 09:00 Your stay at Villa Sample is coming up']);
		expect((await states()).slice(2)).toEqual(['before skipped moved', 'changed sent email:sent', 'trip sent email:sent', 'before sent email:sent']);
	});

	it('moved after it went: the new date gets a new one', async () => {
		const { book, edit, until, sent } = await resort({});
		const stay = await book({ status: 'confirmed', checkIn: day(3), checkOut: day(5), nights: 2 });
		await until(at(1, '12:00'));
		await edit(stay, { checkIn: day(8), checkOut: day(10) });
		await until(at(9, '12:00'));
		expect(sent()).toEqual([
			'0 18:00 Your stay at Villa Sample is coming up',
			'1 12:00 Your booking at Villa Sample was updated', '1 18:00 Before your trip to Villa Sample',
			'5 09:00 Your stay at Villa Sample is coming up', '8 09:00 Your arrival at Villa Sample',
		]);
	});

	it('moved to tomorrow: what to know for tomorrow follows today', async () => {
		const { book, edit, until, sent } = await resort({});
		const stay = await book({ status: 'confirmed', checkIn: day(20), checkOut: day(23) });
		await until(at(1, '12:00'));
		await edit(stay, { checkIn: day(2), checkOut: day(5) });
		await until(at(2, '12:00'), DAYTIME);
		expect(sent()).toEqual(['1 12:00 Your booking at Villa Sample was updated', '1 14:00 Your stay at Villa Sample is coming up', '2 09:00 Your arrival at Villa Sample']);
	});

	it('a changed email address: the waiting email goes to the new one only', async () => {
		const { book, confirm, provider, edit, until, mails, states } = await resort({});
		provider.does = 'busy';
		const stay = await book();
		await confirm(stay);
		await edit(stay, { checkIn: day(10), checkOut: day(13), guestEmail: 'new@example.com' });
		provider.does = 'accept';
		await until(at(0, '14:00'), [13]);
		expect(new Set(mails().map((mail) => String(mail.to)))).toEqual(new Set(['new@example.com']));
		expect((await states())[0]).toBe('confirmed sent email:recipient_changed email:sent');
	});

	it('two changes in a row tell the guest once, with the last details', async () => {
		const { book, confirm, admin, guest, revision, until, sent, mails, states } = await resort({});
		const stay = await book();
		await confirm(stay);
		const change = async (checkIn: string, checkOut: string) => await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: stay, ...guest, checkIn, checkOut, expectedRevision: await revision(stay) });
		await change(day(20), day(23));
		await change(day(21), day(24));
		await until(at(0, '13:00'));
		expect(sent()).toEqual(['0 12:00 Your stay at Villa Sample is confirmed', '0 12:00 Your booking at Villa Sample was updated']);
		expect(mails()[1].text).toContain('Tue, Nov 24, 2026');
		expect(await states()).toEqual(['confirmed sent email:sent', 'changed skipped replaced', 'changed sent email:sent']);
	});

	it('messages turned off on the stay: nothing more goes', async () => {
		const off = await waiting();
		await off.t.run((ctx) => ctx.db.patch(off.stay, { guestEmailsOff: true }));
		await off.until(at(12, '12:00'));
		expect([off.sent().length, (await off.states()).slice(2)]).toEqual([2, ['before skipped messages_off']]);
	});

	it('a deleted booking takes its messages with it', async () => {
		const { stay, t, admin, cancel, until, sent, jobs } = await waiting();
		await cancel(stay);
		await t.run((ctx) => ctx.db.patch(stay, { cancelledAt: 1 }));
		await admin.mutation(api.bookings.commands.deleteBookings.deleteBookings, { bookingIds: [stay] });
		expect((await jobs()).filter((job) => job.subjectId === stay)).toEqual([]);
		await until(at(12, '12:00'));
		expect(sent()).toHaveLength(3);
	});

	it('an erased customer gets nothing more', async () => {
		const { stay, t, until, sent, states } = await waiting();
		await t.run(async (ctx) => {
			const customerId = await ctx.db.insert('customers', { name: 'Erased', erasedAt: 1, createdBy: 'x', createdAt: 1, updatedAt: 1 });
			await ctx.db.patch(stay, { customerId });
		});
		await until(at(12, '12:00'));
		expect([sent().length, (await states()).slice(2)]).toEqual([2, ['before skipped erased']]);
	});
});

describe('when email does not work', () => {
	it('staff are asked to contact the guest, in daytime for both', async () => {
		const { book, confirm, provider, until, states, jobs } = await resort({});
		provider.does = 'refuse';
		await until(at(0, '22:00'), []);
		await confirm(await book({ guestTimeZone: 'Europe/Berlin' }));
		await until(at(0, '22:30'), []);
		expect(await states()).toEqual(['confirmed failed email:refused']);
		// 08:00 in Berlin is 14:00 at the resort.
		expect((await jobs())[0].contactAt).toBe(at(1, '14:00'));
	});

	it('no email address: they are called; no way to reach them at all: nobody is asked to', async () => {
		const { book, confirm, states } = await resort({});
		await confirm(await book({ guestEmail: undefined }));
		await confirm(await book({ guestEmail: undefined, guestPhone: '', checkIn: day(20), checkOut: day(22), nights: 2 }));
		expect(await states()).toEqual(['confirmed failed email:no_address', 'confirmed skipped no_contact email:no_address']);
	});

	it('nothing goes during maintenance, and everything after it', async () => {
		const { book, until, sent } = await resort({});
		await book({ status: 'confirmed' });
		vi.stubEnv('ARCH_RESET_PAUSED', '1');
		await until(at(3, '12:00'));
		expect(sent()).toEqual([]);
		vi.stubEnv('ARCH_RESET_PAUSED', '0');
		await until(at(3, '14:00'), [13]);
		expect(sent()).toEqual(['3 13:00 Before your trip to Villa Sample']);
	});
});

it('a tick reads the stays a message can be due for, and nothing else; off, one row', async () => {
	const world = await resort({}), { t, villa, book, guest } = world;
	const dates = [day(-2), day(-1), day(0), day(1), day(3), day(5), day(8), day(40), day(80)];
	for (let i = 0; i < 200; i++) {
		const checkIn = dates[i % dates.length], nights = 3, checkOut = new Date(Date.parse(checkIn) + nights * 86_400_000).toISOString().slice(0, 10);
		await book({ propertyId: i < 3 ? await villa(`villa-${i}`) : guest.propertyId, status: 'confirmed', guestEmail: `guest${i}@example.com`, guestPhone: '', checkIn, checkOut, nights, createdAt: at(-60, '10:00') });
	}
	const reads = async (phase: 'arrival' | 'departure') => await t.run(async (ctx) => {
		let used = 0, cursor: string | null = null;
		for (;;) {
			const before = await ctx.meta.getTransactionMetrics(), next: Awaited<ReturnType<typeof tickPage>> = await tickPage(ctx, { phase, cursor }, at(0, '05:00'));
			used += (await ctx.meta.getTransactionMetrics()).documentsRead.used - before.documentsRead.used;
			if (next?.phase !== phase) return used;
			cursor = next.cursor;
		}
	});
	const measured = { arrival: await reads('arrival'), departure: await reads('departure'), off: 0 };
	await t.run(async (ctx) => { const row = await ctx.db.query('notificationSettings').first(); await ctx.db.patch(row!._id, { on: false }); });
	measured.off = await reads('arrival');
	expect(measured).toEqual({ arrival: 114, departure: 70, off: 1 });
});

it('a tick keeps to its dates from page to page, also when the owner saves other times in between', async () => {
	const { t, book } = await resort({}), night = { nights: 2, status: 'confirmed', guestPhone: '', guestEmail: undefined } as const;
	for (let i = 0; i < 101; i++) await book({ ...night, checkIn: day(5), checkOut: day(7) });
	const dates = { from: day(0), to: day(9) };
	const next = await t.run((ctx) => tickPage(ctx, { phase: 'arrival', cursor: null }));
	expect(next).toEqual({ phase: 'arrival', cursor: expect.any(String), dates });
	await t.run(async (ctx) => { const row = await ctx.db.query('notificationSettings').first(); await ctx.db.patch(row!._id, { config: config({ trip: { on: true, times: [{ n: 30, unit: 'day', at: '09:00' }] } }) }); });
	expect(await t.run((ctx) => tickPage(ctx, next!))).toEqual({ phase: 'departure', cursor: null });
});

it('many that are due at once start one by one, also from page to page', async () => {
	const { t, book } = await resort({ since: at(-9, '12:00') });
	for (let i = 0; i < 101; i++) await book({ status: 'confirmed', guestEmail: `guest${i}@example.com`, guestPhone: '', checkIn: day(5), checkOut: day(7), nights: 2, createdAt: at(-9, '12:00') });
	const next = await t.run((ctx) => tickPage(ctx, { phase: 'arrival', cursor: null }));
	expect(next).toMatchObject({ phase: 'arrival', made: 100 });
	expect(await t.run((ctx) => tickPage(ctx, next!))).toEqual({ phase: 'departure', cursor: null, made: 101 });
	const starts = (await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).map((step) => step.scheduledTime - at(0, '12:00'));
	expect(starts).toEqual(Array.from({ length: 101 }, (_, i) => i * 250));
});

it('goes through 120 stays page by page, a few emails a second', async () => {
	const { t, book, until, tick, mails } = await resort({});
	// More than one page, but only every fourth has somewhere to write to, on both pages: sending is the slow part.
	for (let i = 0; i < 120; i++) await book({ status: 'confirmed', guestEmail: i % 4 ? undefined : `guest${i}@example.com`, guestPhone: i % 4 ? '' : `+6681${String(1_000_000 + i)}`, checkIn: day(3 + (i % 5)), checkOut: day(9), nights: 3 });
	await until(at(0, '18:00'), []);
	await tick();
	await until(at(0, '18:05'), []);
	const seconds = new Map<number, number>();
	for (const mail of mails()) seconds.set(Math.floor(mail.at / 1000), (seconds.get(Math.floor(mail.at / 1000)) ?? 0) + 1);
	expect(Math.max(...seconds.values())).toBeLessThan(10);
	expect(new Set(mails().map((mail) => String(mail.to))).size).toBe(mails().length);
	const states = (await t.run((ctx) => ctx.db.query('notificationJobs').collect())).map((job) => job.reason ?? job.state);
	expect([mails().length, states.filter((state) => state === 'sent').length, states.filter((state) => state === 'no_contact').length]).toEqual([30, 30, 90]);
});
