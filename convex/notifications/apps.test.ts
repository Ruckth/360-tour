// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Id } from '../_generated/dataModel';
import type { TryState } from '../shared/notifications/rules';
import { at, closeResort, config, day, openResort, resort } from '../testing/notifications.test-support';
import { finishTry } from './model';
import { ADAPTERS } from './private/apps';
import type { AppAdapter } from './private/apps/adapter';

/** A second app beside email that only writes down what it is given. The real WhatsApp: whatsapp.test.ts. */
const starts: { job: Id<'notificationJobs'>; index: number; to: string; link: string | null }[] = [];
const other: AppAdapter = {
	id: 'whatsapp', tells: true,
	ready: async () => ({ ok: true }),
	reach: async (_ctx, _job, person) => person.phone ? { ok: true, to: person.phone } : { ok: false, code: 'no_phone' },
	start: async (_ctx, job, to, content) => { starts.push({ job: job._id, index: job.tries.length - 1, to, link: content.link }); },
};

const real = ADAPTERS.whatsapp;
beforeEach(() => { openResort(); starts.length = 0; ADAPTERS.whatsapp = other; });
afterEach(() => { closeResort(); ADAPTERS.whatsapp = real; });

const both = () => config({}, { allowed: { whatsapp: true, email: true, line: false } });
/** The arrival message a week ahead has gone to the first app. */
async function onItsWay() {
	const world = await resort({ config: both() }), { t, book, until, settle } = world;
	const stay = await book({ status: 'confirmed' });
	await until(at(3, '09:00'));
	expect(starts).toMatchObject([{ index: 0, to: '+66810000001', link: expect.stringContaining('/trip/') }]);
	const hears = async (state: Exclude<TryState, 'sending'>, code?: string) => {
		await t.run((ctx) => finishTry(ctx, starts[0].job, starts[0].index, { state, ...(code ? { code } : {}) }));
		await settle();
	};
	const links = () => t.run(async (ctx) => (await ctx.db.query('tripLinkGrants').collect()).map((grant) => grant.revokedAt === undefined));
	return { ...world, stay, hears, links };
}

it('the next app goes only after the first one failed, with the same My trip link', async () => {
	const { hears, sent, mails, states, links } = await onItsWay();
	expect(sent()).toEqual([]);
	await hears('failed', 'not_on_app');
	expect(sent()).toEqual(['3 09:00 Before your trip to Villa Sample']);
	expect(mails()[0].text).toContain(starts[0].link);
	expect([await states(), await links()]).toEqual([['trip sent whatsapp:not_on_app email:sent'], [true]]);
});

it('or when the first one doesn’t show that it arrived within the wait time', async () => {
	const { hears, until, sent, states } = await onItsWay();
	await hears('sent');
	await until(at(3, '09:29'), []);
	expect([sent(), await states()]).toEqual([[], ['trip trying whatsapp:sent']]);
	await until(at(3, '09:31'), []);
	expect(sent()).toEqual(['3 09:30 Before your trip to Villa Sample']);
	// News that comes later changes what we know, and sends nothing.
	await hears('read');
	expect(await states()).toEqual(['trip sent whatsapp:read email:sent']);
	expect([starts.length, sent().length]).toEqual([1, 1]);
});

it('not once it arrived; news twice, late or in the wrong order changes nothing', async () => {
	const { hears, until, sent, states } = await onItsWay();
	await hears('delivered');
	await hears('sent');
	await hears('failed', 'late');
	await until(at(4, '12:00'));
	expect([sent(), await states()]).toEqual([[], ['trip sent whatsapp:delivered']]);
});

it('no answer from the app: it may have arrived, so it is not used again; email tells them after the wait', async () => {
	const { until, sent, states } = await onItsWay();
	await until(at(3, '10:30'), []);
	expect(sent()).toEqual([]);
	await until(at(3, '14:00'), [11, 12, 13]);
	expect([starts.length, sent().length]).toEqual([1, 1]);
	expect(await states()).toEqual(['trip sent whatsapp:no_answer email:sent']);
});

it('a booking cancelled before the next app’s turn: that one doesn’t go', async () => {
	const { stay, hears, cancel, until, sent, states } = await onItsWay();
	await hears('sent');
	await cancel(stay);
	await until(at(3, '12:00'), []);
	expect(sent()).toEqual(['3 09:00 Your booking at Villa Sample is cancelled']);
	expect((await states())[0]).toBe('trip unsure whatsapp:sent');
});

it('Stop while the first app has not answered: nothing else goes for it', async () => {
	const { hears, stop, until, sent, states } = await onItsWay();
	await stop();
	await hears('failed', 'not_on_app');
	await until(at(4, '12:00'));
	expect([sent(), await states()]).toEqual([[], ['trip skipped stopped whatsapp:not_on_app']]);
});

it('someone without a phone gets the email at once; what must be in writing goes to both', async () => {
	const { book, confirm, sent, states } = await resort({ config: both() });
	await confirm(await book({ guestPhone: '' }));
	expect(await states()).toEqual(['confirmed sent email:sent whatsapp:no_phone']);
	await confirm(await book({ checkIn: day(20), checkOut: day(22), nights: 2 }));
	expect(sent()).toHaveLength(2);
	expect(starts).toHaveLength(1);
});
