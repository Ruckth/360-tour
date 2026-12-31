// @vitest-environment edge-runtime
// What a stay saved on the calendar tells, and when: after the time for Undo, or never when it was taken back.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { closeResort, day, openResort, resort, start } from './testing/notifications.test-support';

beforeEach(openResort);
afterEach(closeResort);
const MINUTE = 60_000;
const { createBooking } = api.bookings.commands.createBooking, { editBooking } = api.bookings.commands.editBooking, { cancelStay } = api.bookings.commands.cancelStay, { undoStay } = api.bookings.commands.undoStay;

/** `on`: the owner started the messages of Settings; off, the emails go as they always did. */
async function calendar(on: boolean) {
	const world = await resort(on ? {} : undefined);
	const garden = await world.villa('garden');
	let presses = 0;
	const key = () => `press-number-${++presses}`;
	const book = async (fields = {}) => {
		const idempotencyKey = key();
		const id = await world.admin.mutation(createBooking, { propertySlug: 'villa', guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com', guests: 2, checkIn: day(10), checkOut: day(12), confirmed: true, idempotencyKey, undo: true, ...fields });
		await world.settle();
		return { id, key: idempotencyKey };
	};
	const move = async (id: Id<'bookings'>, change = {}) => {
		const undoKey = key(), { guestName, guestPhone, guestEmail, guests, checkIn, checkOut, revision = 0 } = await world.read(id);
		await world.admin.mutation(editBooking, { bookingId: id, guestName, guestPhone, guestEmail, guests, checkIn, checkOut, propertyId: garden, expectedRevision: revision, undoKey, ...change });
		await world.settle();
		return { key: undoKey };
	};
	const cancel = async (id: Id<'bookings'>, change = {}) => {
		const undoKey = key();
		await world.admin.mutation(cancelStay, { bookingId: id, expectedRevision: await world.revision(id), undoKey, ...change });
		await world.settle();
		return { key: undoKey };
	};
	const undo = async (press: { key: string }) => { await world.admin.mutation(undoStay, { key: press.key }); await world.settle(); };
	const pass = (minutes: number) => world.until(Date.now() + minutes * MINUTE);
	return { ...world, garden, book, move, cancel, undo, pass };
}

describe.each([['the messages of Settings on', true], ['them off, as it was before', false]] as const)('with %s', (_name, on) => {
	it('the guest hears of a new stay when the time for Undo is over, once, and of one taken back never', async () => {
		const { book, undo, pass, mails } = await calendar(on);
		const gone = await book();
		await pass(4);
		expect(mails()).toEqual([]);
		await undo(gone);
		await book();
		await pass(4);
		expect(mails()).toEqual([]);
		await pass(3);
		expect(mails()).toHaveLength(1);
		expect(mails()[0].at).toBeGreaterThanOrEqual(start + 9 * MINUTE);
		await pass(60);
		expect(mails()).toHaveLength(1);
	});

	it('a move and a cancellation wait as long, and go nowhere when taken back', async () => {
		const { book, move, cancel, undo, pass, mails, read } = await calendar(on);
		const { id } = await book();
		await pass(10);
		expect(mails()).toHaveLength(1);
		await undo(await move(id));
		await undo(await cancel(id));
		await pass(60);
		expect(mails()).toHaveLength(1);
		expect(await read(id)).toMatchObject({ status: 'confirmed', checkIn: day(10) });
		await move(id);
		expect(mails()).toHaveLength(1);
		await pass(6);
		expect(mails()).toHaveLength(2);
		await cancel(id);
		await pass(6);
		expect(mails()).toHaveLength(3);
	});

	it('nobody is told when that was switched off for this save, and nothing is told of a past stay', async () => {
		const { book, move, cancel, pass, mails } = await calendar(on);
		await book({ notifyGuest: false });
		await book({ checkIn: day(-4), checkOut: day(-2) });
		const { id } = await book({ checkIn: day(20), checkOut: day(22) });
		await pass(10);
		expect(mails()).toHaveLength(1);
		await move(id, { notifyGuest: false });
		await cancel(id, { notifyGuest: false });
		await pass(60);
		expect(mails()).toHaveLength(1);
	});

	it('a second save taken back leaves the message of the first as it was', async () => {
		const { book, move, cancel, undo, pass, mails } = await calendar(on);
		const { id } = await book();
		await pass(3);
		const dropped = await cancel(id);
		await pass(3);
		// Past the time of the first save, and still nobody hears of a stay that may be cancelled or not.
		expect(mails()).toEqual([]);
		await undo(dropped);
		await pass(6);
		expect(mails()).toHaveLength(1);
		await move(id);
		await pass(3);
		const longer = await move(id, { checkOut: day(13), notifyGuest: false });
		await pass(3);
		expect(mails()).toHaveLength(1);
		await undo(longer);
		await pass(60);
		expect(mails()).toHaveLength(2);
	});

	it('two saves in a row are told once, as the last one left it', async () => {
		const { book, move, pass, mails } = await calendar(on);
		const { id } = await book();
		await pass(10);
		await move(id);
		await pass(2);
		await move(id, { checkOut: day(13) });
		await pass(60);
		expect(mails()).toHaveLength(2);
	});

	it.each([['with Undo', {}], ['in the form, which has none', { undoKey: undefined }]] as const)('booked and changed a moment later %s: one confirmation, never a change before it', async (_how, how) => {
		const { book, move, pass, mails, provider } = await calendar(on);
		const { id } = await book();
		await pass(2);
		await move(id, { checkOut: day(13), ...how });
		await pass(60);
		expect(mails()).toHaveLength(1);
		expect(mails()[0].subject).toMatch(/confirmed/i);
		expect(provider.takes.filter(({ mail }) => /updated|changed/i.test(mail.subject))).toEqual([]);
	});

	it.each([['with Undo', {}], ['in the sheet, which has none', { undoKey: undefined }]] as const)('booked and cancelled a moment later %s: nobody hears of either', async (_how, how) => {
		const { t, book, cancel, pass, provider } = await calendar(on);
		const { id } = await book();
		await pass(2);
		await cancel(id, how);
		await pass(60);
		expect(provider.takes).toEqual([]);
		// Nor is it a failure for staff to look at.
		expect(await t.run(async ctx => (await ctx.db.query('guestEmailDeliveries').collect()).filter(({ state }) => state === 'failed'))).toEqual([]);
	});

	it('an address put right before anything went gets the confirmation, and the wrong one nothing', async () => {
		const { book, move, pass, provider } = await calendar(on);
		const { id } = await book();
		await pass(2);
		await move(id, { guestEmail: 'right@example.com', undoKey: undefined });
		await pass(60);
		const told = provider.takes.map(({ mail }) => mail).filter(({ to }) => !String(to).startsWith('owner'));
		expect(told.map(({ to }) => String(to))).toEqual(['right@example.com']);
		expect(told[0].subject).toMatch(/confirmed/i);
	});

	it('is not taken back once the message went out', async () => {
		const { t, book, undo, pass, mails, read } = await calendar(on);
		const press = await book();
		// The clock of the messages ran ahead: they went before the five minutes were over.
		await pass(5);
		const save = (await t.run(ctx => ctx.db.query('staySaves').first()))!;
		await t.run(ctx => ctx.db.patch(save._id, { savedAt: Date.now() - 4 * MINUTE }));
		expect(mails()).toHaveLength(1);
		await t.run(async ctx => {
			for (const job of await ctx.db.query('notificationJobs').collect()) await ctx.db.patch(job._id, { createdAt: Date.now() - 4 * MINUTE });
			for (const mail of await ctx.db.query('guestEmailDeliveries').collect()) await ctx.db.patch(mail._id, { createdAt: Date.now() - 4 * MINUTE });
		});
		await expect(undo(press)).rejects.toThrow('already told');
		expect((await read(press.id)).status).toBe('confirmed');
	});
});
