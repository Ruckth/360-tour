// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '../_generated/api';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';

/** A message that was skipped for how the booking was then, and is due again when it is so no more. */
beforeEach(openResort);
afterEach(closeResort);

const { settings, admin: desk } = api.notifications;
const SOON = 'Your stay at Villa Sample is coming up', UPDATED = 'Your booking at Villa Sample was updated';
const HERE = { checkIn: day(10), checkOut: day(13) }, AWAY = { checkIn: day(20), checkOut: day(23) };
const only = config({ trip: { on: false, times: [{ n: 7, unit: 'day', at: '09:00' }] }, arrive: { on: false, times: [{ n: 0, unit: 'day', at: '09:00' }] } });

/** "Coming up" came due in a pause, and is held. */
async function held() {
	const world = await resort({ config: only });
	const stay = await world.book({ status: 'confirmed' });
	await world.pause();
	await world.until(at(7, '09:30'), [9]);
	await world.resume();
	const [job] = await world.jobs();
	expect(await world.states()).toEqual(['before held paused']);
	const decide = async (send: boolean) => { await world.admin.mutation(desk.decideHeld, { ids: [job._id], send }); await world.settle(); };
	const soon = () => world.sent().filter((line) => line.endsWith(SOON));
	return { ...world, stay, job, decide, soon };
}

it('a stay that moves away and back gets the message it had not got yet, once', async () => {
	const { stay, edit, decide, until, soon, states, t, job } = await held();
	await edit(stay, AWAY);
	await decide(true);
	expect((await states())[0]).toBe('before skipped moved');
	// An app was left out before: it has its turn again, and the new try its own email.
	await t.run((ctx) => ctx.db.patch(job._id, { tries: [{ app: 'email', at: at(7, '09:30'), state: 'skipped', code: 'no_address' }] }));
	await edit(stay, HERE);
	await until(at(9, '12:00'));
	expect(soon()).toEqual([`7 18:00 ${SOON}`]);
	expect((await states())[0]).toBe('before sent email:reopened email:sent');
	expect((await t.run((ctx) => ctx.db.query('guestEmailDeliveries').collect())).filter((row) => row.jobId === job._id).map((row) => row.tryIndex)).toEqual([1]);
});

it('not when staff chose to skip it, and not when it went before the stay moved', async () => {
	const skipped = await held();
	await skipped.decide(false);
	await skipped.edit(skipped.stay, AWAY);
	await skipped.edit(skipped.stay, HERE);
	await skipped.until(at(9, '12:00'));
	expect(skipped.soon()).toEqual([]);
	closeResort();
	openResort();
	const { book, edit, until, sent } = await resort({ config: only });
	const stay = await book({ status: 'confirmed' });
	await until(at(7, '12:00'));
	await edit(stay, AWAY);
	await edit(stay, HERE);
	await until(at(9, '12:00'));
	expect(sent()).toEqual([`7 09:00 ${SOON}`, `7 12:00 ${UPDATED}`, `7 12:00 ${UPDATED}`]);
});

it('cancelled and opened again, or turned off and on again by the owner: it goes too', async () => {
	const { stay, admin, cancel, revision, settle, decide, until, soon } = await held();
	await cancel(stay);
	await decide(true);
	await admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: stay, expectedRevision: await revision(stay), confirmed: true, reason: 'Coming after all' });
	await settle();
	await until(at(9, '12:00'));
	expect(soon()).toEqual([`7 18:00 ${SOON}`]);
	closeResort();
	openResort();
	const world = await held();
	const turn = async (on: boolean) => {
		const { config: now, revision: seen } = await world.admin.query(settings.get, {});
		await world.admin.mutation(settings.save, { expectedRevision: seen, config: { ...now, messages: { ...now.messages, before: { ...now.messages.before, on } } } });
	};
	await turn(false);
	await world.decide(true);
	expect(await world.states()).toEqual(['before skipped off']);
	await turn(true);
	await world.until(at(9, '12:00'));
	expect(world.soon()).toEqual([`7 10:00 ${SOON}`]);
});
