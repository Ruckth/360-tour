// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Doc } from '../_generated/dataModel';
import { at, closeResort, day, openResort, resort } from '../testing/notifications.test-support';
import { removeNotifications } from './model';

/** One guest with two villas on the same dates: one reminder that names both. Each booking keeps its own record. */
beforeEach(openResort);
afterEach(closeResort);

async function twoVillas(second: Partial<Doc<'bookings'>> = {}) {
	const world = await resort({});
	const other = await world.villa('villa-two');
	await world.t.run((ctx) => ctx.db.patch(other, { name: 'Villa Two' }));
	const paid = { status: 'confirmed' as const, paymentStatus: 'paid' as const, amountPaid: 3_000_000 };
	const first = await world.book(paid), next = await world.book({ ...paid, propertyId: other, ...second });
	const about = async (message: string) => (await world.jobs()).filter((job) => job.message === message).map((job) => [job.subjectId === first ? 'one' : 'two', job.state, job.reason ?? '']).sort();
	return { ...world, first, next, about };
}
describe('two villas, one guest, the same dates', () => {
	it('“coming up” is one email that names both, with all the guests; both bookings have their record', async () => {
		const world = await twoVillas();
		await world.until(at(7, '12:00'));
		const sent = world.mails().filter((mail) => mail.text.includes('Guests: 4'));
		expect(sent).toHaveLength(1);
		expect(sent[0].text).toMatch(/Villa: Villa Sample, Villa Two|Villa: Villa Two, Villa Sample/);
		expect((await world.about('before')).map(([, state, reason]) => `${state} ${reason}`.trim()).sort()).toEqual(['sent', 'skipped together']);
	});

	it('a retry after a lost answer is still one email', async () => {
		const world = await twoVillas();
		await world.until(at(6, '18:00'));
		const before = world.mails().length;
		world.provider.does = 'lose';
		await world.until(at(7, '09:30'), [9]);
		world.provider.does = 'accept';
		await world.until(at(7, '18:00'));
		expect(new Set(world.mails().slice(before).map((mail) => mail.key)).size).toBe(1);
	});

	it('one cancelled before its day is left out, and the other is told as usual', async () => {
		const world = await twoVillas();
		await world.until(at(5, '12:00'));
		await world.cancel(world.first);
		await world.until(at(7, '12:00'));
		const sent = world.mails().filter((mail) => mail.text.includes('Villa Two') && mail.text.includes('Guests: 2') && !/cancel/i.test(mail.subject));
		expect(sent.length).toBeGreaterThan(0);
		expect(world.mails().filter((mail) => mail.text.includes('Guests: 4'))).toEqual([]);
	});

	it('the booking that was to speak for both is cancelled while its email waits: the other still gets its own', async () => {
		const world = await twoVillas();
		await world.until(at(6, '18:00'));
		world.provider.does = 'busy';
		await world.until(at(7, '09:01'), [9]);
		const lead = (await world.jobs()).find((job) => job.message === 'before' && job.alsoStays)!;
		await world.cancel(lead.subjectId === world.first ? world.first : world.next);
		world.provider.does = 'accept';
		await world.until(at(8, '12:00'));
		const other = (await world.jobs()).find((job) => job.message === 'before' && job._id !== lead._id)!;
		expect([other.state, other.reason]).toEqual(['sent', undefined]);
		expect(world.mails().filter((mail) => mail.text.includes('Guests: 2') && /coming up/.test(mail.subject))).toHaveLength(1);
	});

	it.each([['another contact', { guestEmail: 'friend@example.com' }], ['other dates', { checkOut: day(14), nights: 4 }]])('%s: each its own', async (_name, second) => {
		const world = await twoVillas(second);
		await world.until(at(7, '12:00'));
		expect((await world.about('before')).map(([, state]) => state)).toEqual(['sent', 'sent']);
	});

	it('money still owed for one: its arrival message stays its own, with its own page to pay', async () => {
		const world = await twoVillas({ paymentStatus: 'pending', amountPaid: 0 });
		await world.until(at(10, '12:00'), [9, 12]);
		expect((await world.about('arrive')).map(([, state]) => state)).toEqual(['sent', 'sent']);
	});

	/** The reminder that names both is planned and its email waits for another try. */
	async function waiting() {
		const world = await twoVillas();
		await world.until(at(6, '18:00'));
		world.provider.does = 'busy';
		await world.until(at(7, '09:01'), [9]);
		const lead = (await world.jobs()).find((job) => job.message === 'before' && job.alsoStays)!;
		expect(lead.subjectId).toBe(world.first);
		const theirs = (mail: { subject: string; text: string }) => /coming up/.test(mail.subject) && mail.text.includes('Guests: 2');
		return { ...world, lead, theirs };
	}

	it('the first one cancelled then: the second is told on its own', async () => {
		const world = await waiting();
		await world.cancel(world.first);
		world.provider.does = 'accept';
		await world.until(at(8, '12:00'));
		expect((await world.about('before')).filter(([which]) => which === 'two')).toEqual([['two', 'sent', '']]);
		expect(world.mails().filter(world.theirs).map((mail) => mail.text.includes('Villa Two'))).toEqual([true]);
	});

	it('the first one moved then: the second is told on its own, and the first on its new date', async () => {
		const world = await waiting();
		await world.edit(world.first, { checkIn: day(12), checkOut: day(15) });
		world.provider.does = 'accept';
		await world.until(at(8, '12:00'));
		expect(world.mails().filter(world.theirs).map((mail) => mail.text.includes('Villa Two'))).toEqual([true]);
		await world.until(at(9, '12:00'));
		expect(world.mails().filter(world.theirs).map((mail) => mail.text.includes('Check-in: Sun, Nov 15, 2026'))).toEqual([false, true]);
		expect(world.mails().filter((mail) => mail.text.includes('Guests: 4'))).toEqual([]);
	});

	it('the first booking deleted while the email waits: the second is still told', async () => {
		const world = await waiting();
		await world.t.run(async (ctx) => { await removeNotifications(ctx, 'stay', world.first); await ctx.db.delete(world.first); });
		world.provider.does = 'accept';
		await world.until(at(10, '08:00'));
		expect((await world.jobs()).filter((job) => job.message === 'before').map((job) => [job.state, job.reason])).toEqual([['sent', undefined]]);
	});

	it('Stop after a reminder that named both: the daily email repeats neither', async () => {
		const world = await twoVillas();
		await world.until(at(7, '09:30'), [9]);
		expect((await world.jobs()).find((job) => job.message === 'before' && job.alsoStays)?.state).toBe('sent');
		const before = world.mails().length;
		await world.stop();
		await world.until(at(9, '12:00'), [9]);
		expect(world.mails().slice(before).map((mail) => mail.subject)).toEqual([]);
	});
});
