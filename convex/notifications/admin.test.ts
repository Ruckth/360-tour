// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { spa } from '../testing/appointments.test-support';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';

beforeEach(openResort);
afterEach(closeResort);

const { admin: desk } = api.notifications;
const { guestEmailDelivery: outbox } = api.bookings;
const seenOn = day(0);
const firstPage = { numItems: 20, cursor: null };

describe('upcoming', () => {
	it('says who gets what in the next 7 days, also before Start, and what does not go with why', async () => {
		const { admin, book, villa } = await resort();
		const stay = await book({ status: 'confirmed', checkIn: day(8), checkOut: day(9), nights: 1 });
		await book({ propertyId: await villa('late'), status: 'confirmed', checkIn: day(0), checkOut: day(3), guestName: 'Late Guest', createdAt: at(0, '11:00') });
		await book({ propertyId: await villa('far'), status: 'confirmed', checkIn: day(30), checkOut: day(33) });
		await book({ propertyId: await villa('quiet'), status: 'confirmed', checkIn: day(5), checkOut: day(6), guestEmailsOff: true });
		const { page, isDone } = await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn });
		expect(isDone).toBe(true);
		expect(page).toEqual([
			{ bookingId: expect.anything(), person: expect.any(String), guestName: 'Late Guest', checkIn: day(0), checkOut: day(3), messages: [
				{ message: 'trip', at: null, planned: at(0, '13:00'), note: 'other_goes', instead: 'arrive' },
				{ message: 'before', at: null, planned: at(0, '13:00'), note: 'other_goes', instead: 'arrive' },
				{ message: 'arrive', at: at(0, '13:00'), planned: at(0, '13:00'), note: 'booked_late', instead: null },
			] },
			{ bookingId: stay, person: expect.any(String), guestName: 'Sample Guest', checkIn: day(8), checkOut: day(9), messages: [
				{ message: 'trip', at: at(1, '09:00'), planned: at(1, '09:00'), note: null, instead: null },
				{ message: 'before', at: at(5, '09:00'), planned: at(5, '09:00'), note: null, instead: null },
			] },
		]);
		const leaving = await admin.query(desk.upcoming, { about: 'departure', paginationOpts: firstPage, seenOn });
		expect(leaving.page.map(({ guestName, messages }) => [guestName, messages!.map(({ message, at: time }) => [message, time])])).toEqual([['Late Guest', [['leave', at(2, '18:00')], ['after', at(5, '10:00')]]]]);
	});

	it('comes in pages, and shows nothing to someone without the bookings desk', async () => {
		const { admin, book, villa, staff } = await resort({});
		for (let i = 0; i < 5; i++) await book({ propertyId: await villa(`villa-${i}`), status: 'confirmed', checkIn: day(5), checkOut: day(7), nights: 2, guestName: `Guest ${i}` });
		const first = await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: { numItems: 3, cursor: null }, seenOn });
		const second = await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: { numItems: 3, cursor: first.continueCursor }, seenOn });
		expect([first.isDone, second.isDone, ...first.page, ...second.page].map((row) => typeof row === 'boolean' ? row : row.guestName)).toEqual([false, true, 'Guest 0', 'Guest 1', 'Guest 2', 'Guest 3', 'Guest 4']);
		expect((await (await staff('manager', undefined, 'shop')).query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn })).page).toEqual([]);
		await expect((await staff('cashier')).query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn })).rejects.toThrow('Not authorized');
	});

	it('leaves out what today’s email already said', async () => {
		const { admin, book, until, start } = await resort();
		await book({ status: 'confirmed', checkIn: day(4), checkOut: day(6), nights: 2 });
		await until(at(1, '12:00'));
		await start();
		const { page } = await admin.query(desk.upcoming, { about: 'arrival', paginationOpts: firstPage, seenOn: day(1) });
		expect(page[0].messages!.map(({ message, note }) => [message, note])).toEqual([['arrive', null]]);
	});
});

describe('one booking', () => {
	it('shows what went out, on which app, what did not and what is still to come: no message, link or contact', async () => {
		const { admin, book, until, confirm, start } = await resort();
		const stay = await book();
		await confirm(stay);
		await start();
		await until(at(7, '12:00'));
		const view = (await admin.query(desk.forSubject, { subjectType: 'stay', subjectId: stay, seenOn: day(7) }))!;
		expect(view).toMatchObject({ on: true, paused: false, messagesOff: false, emails: [{ kind: 'stay_confirmed', state: 'sent', at: at(0, '12:00') }] });
		expect(view.messages.map(({ message, state, tries }) => [message, state, tries.map((item) => [item.app, item.state])])).toEqual([['trip', 'sent', [['email', 'sent']]], ['before', 'sent', [['email', 'sent']]]]);
		expect(view.coming!.map(({ message, at: time }) => [message, time])).toEqual([['arrive', at(10, '09:00')], ['leave', at(12, '18:00')], ['after', at(15, '10:00')]]);
		expect(JSON.stringify(view)).not.toMatch(/example\.com|\+66|trip\//);
	});

	it('is closed to people without the bookings desk', async () => {
		const { book, staff } = await resort({});
		const stay = await book();
		expect(await (await staff('manager', undefined, 'shop')).query(desk.forSubject, { subjectType: 'stay', subjectId: stay, seenOn })).toBeNull();
	});
});

describe('guests no app reached', () => {
	const unreached = async () => {
		const world = await resort({});
		world.provider.does = 'refuse';
		const stay = await world.book();
		await world.confirm(stay);
		await world.until(at(0, '12:30'), []);
		world.provider.does = 'accept';
		return { ...world, stay };
	};
	type World = Awaited<ReturnType<typeof unreached>>;
	const failed = async (who: Pick<World['admin'], 'query'>) => (await who.query(desk.problems, { seenOn })).failed;

	it('are listed with why and when to contact them, until someone did', async () => {
		const { admin, stay } = await unreached();
		const [row, ...more] = await failed(admin);
		expect(more).toEqual([]);
		expect(row).toMatchObject({ message: 'confirmed', bookingId: stay, guestName: 'Sample Guest', phone: '+66810000001', email: 'guest@example.com', contactAt: at(0, '12:07'), tries: [{ app: 'email', state: 'failed', code: 'refused' }] });
		expect((await admin.query(desk.problems, { seenOn, heldOnly: true })).failed).toEqual([]);
		await admin.mutation(desk.contacted, { id: row.id });
		expect(await failed(admin)).toEqual([]);
		await expect(admin.mutation(desk.contacted, { id: row.id })).resolves.toBeNull();
	});

	it('keep their phone and email from people who may not see them', async () => {
		const { staff } = await unreached();
		expect(await failed(await staff('manager', []))).toMatchObject([{ guestName: 'Sample Guest', phone: null, email: null }]);
	});

	it('are for the bookings desk only', async () => {
		const { admin, staff } = await unreached();
		const [{ id }] = await failed(admin), elsewhere = await staff('manager', undefined, 'shop');
		expect(await failed(elsewhere)).toEqual([]);
		await expect(elsewhere.mutation(desk.contacted, { id })).rejects.toThrow('Messages unavailable');
		await expect(elsewhere.mutation(desk.decideHeld, { ids: [id], send: true })).rejects.toThrow('Messages unavailable');
		await expect((await staff('cashier')).mutation(desk.contacted, { id })).rejects.toThrow('Not authorized');
	});

	it('leave the list when the booking is cancelled', async () => {
		const { admin, stay, cancel } = await unreached();
		await cancel(stay);
		expect(await failed(admin)).toEqual([]);
	});

	it('leave it when staff send the email again: written anew, with a link that works', async () => {
		const { t, admin, stay, mails, settle, states } = await unreached();
		const row = (await admin.query(outbox.failed, { seenOn })).find(({ kind }) => kind === 'notification')!;
		expect(row).toMatchObject({ kind: 'notification', message: 'confirmed', bookingId: stay, canResend: true });
		await t.run((ctx) => ctx.db.patch(stay, { guests: 4 }));
		await admin.mutation(outbox.resend, { id: row.id });
		await settle();
		expect(mails()).toHaveLength(1);
		expect(mails()[0].text).toMatch(/Guests: 4[\s\S]*resort\.example\/trip\/[\w-]{43}/);
		expect(await states()).toEqual(['confirmed sent email:sent']);
		expect([await failed(admin), (await admin.query(outbox.failed, { seenOn })).filter(({ kind }) => kind === 'notification')]).toEqual([[], []]);
		const rows = await t.run((ctx) => ctx.db.query('guestEmailDeliveries').collect());
		expect(rows.some((delivery) => delivery.envelope !== undefined)).toBe(false);
	});

	it('are not sent the email again once it is no use', async () => {
		const { admin, stay, cancel } = await unreached();
		const row = (await admin.query(outbox.failed, { seenOn })).find(({ kind }) => kind === 'notification')!;
		await cancel(stay);
		await expect(admin.mutation(outbox.resend, { id: row.id })).rejects.toThrow('no longer needs this email');
	});
});

it('says when more messages are held than it lists, and shows those once the first are decided on', async () => {
	const { t, admin, book, jobs } = await resort({});
	const stay = await book({ status: 'confirmed' });
	await t.run(async (ctx) => {
		for (let i = 0; i < 105; i++) await ctx.db.insert('notificationJobs', {
			key: `trip:stay:${stay}:${i}:x`, message: 'trip', audience: 'guest', subjectType: 'stay', subjectId: stay, version: day(10), person: 'x', locale: 'en', due: at(0, '12:00'), state: 'held', reason: 'paused', tries: [], nextAt: at(9, '12:00') + i, createdAt: at(0, '12:00'),
		});
	});
	const list = async () => { const { held, more } = await admin.query(desk.problems, { seenOn }); return [held.length, more]; };
	expect(await list()).toEqual([50, { failed: false, unsure: false, stuck: false, held: true }]);
	// The Settings card asks for this list alone.
	expect(await admin.query(desk.problems, { seenOn, heldOnly: true })).toEqual(await admin.query(desk.problems, { seenOn }));
	await admin.mutation(desk.decideHeld, { ids: (await jobs()).slice(0, 50).map((job) => job._id), send: false });
	expect(await list()).toEqual([50, { failed: false, unsure: false, stuck: false, held: true }]);
	await admin.mutation(desk.decideHeld, { ids: (await jobs()).slice(50, 100).map((job) => job._id), send: false });
	expect(await list()).toEqual([5, { failed: false, unsure: false, stuck: false, held: false }]);
});

describe('a test message', () => {
	it('goes to the person’s own email with sample data and no guest’s link, a few times a minute', async () => {
		const { admin, book, mails } = await resort();
		await book({ guestName: 'Real Guest', status: 'confirmed' });
		const messages = ['confirmed', 'pay', 'trip', 'before', 'arrive'] as const;
		for (const message of messages) expect(await admin.action(desk.sendTest, { message })).toEqual({ ok: true, code: null });
		expect(mails().map((mail) => [String(mail.to), mail.subject.startsWith('[Test] ')])).toEqual(messages.map(() => ['desk@example.com', true]));
		expect(JSON.stringify(mails())).not.toMatch(/Real Guest|\/trip\/|bookingId/);
		await expect(admin.action(desk.sendTest, { message: 'after' })).rejects.toThrow();
		vi.advanceTimersByTime(61_000);
		expect(await admin.action(desk.sendTest, { message: 'after', locale: 'th' })).toEqual({ ok: true, code: null });
	});

	it('sends a sample of each appointment message too, with nobody’s data', async () => {
		const { admin, mails } = await spa({ config: config() });
		const messages = ['booked', 'remind', 'thanks', 'moved', 'dropped'] as const;
		for (const message of messages) expect(await admin.action(desk.sendTest, { message })).toEqual({ ok: true, code: null });
		expect(mails().map((mail) => [String(mail.to), mail.subject.startsWith('[Test] '), mail.text.includes('Sample Guest')])).toEqual(messages.map(() => ['desk@example.com', true, true]));
		expect(mails()[0].text).toContain('Service: Thai massage');
	});

	it('says so when email is not set up or the provider refuses, without the provider’s words', async () => {
		const { admin, provider } = await resort({ config: config() });
		provider.does = 'refuse';
		expect(await admin.action(desk.sendTest, { message: 'confirmed' })).toEqual({ ok: false, code: 'not_sent' });
		vi.stubEnv('RESEND_API_KEY', '');
		expect(await admin.action(desk.sendTest, { message: 'confirmed' })).toEqual({ ok: false, code: 'not_set_up' });
	});
});
