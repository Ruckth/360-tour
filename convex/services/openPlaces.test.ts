// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FunctionArgs } from 'convex/server';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { addDays } from '../shared/dates';
import { firstPlace, startsIn, teamAt } from '../shared/places';
import { FIRST_PLACES } from '../shared/siteSettings';
import { appointment, at, clock, DATE, emptySpa, insertDay, NOW } from '../testing/spaDb.test-support';
import { openPlaces } from './places';
import { bedless, dice, plainFirst, randomDay, teams, type PlainGuest } from '../testing/spaDay.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const HOUR = 60 * 60_000;
type StaffId = Id<'staff'>;

describe('the open places of a day', () => {
	it('says who can start when, joined, and which starts are short of a bed', async () => {
		const spa = await emptySpa({ beds: 2 });
		const [dao, mali] = [await spa.therapist('Dao', '12:00', '18:00'), await spa.therapist('Mali', '14:00', '18:00')];
		const nok = await spa.therapist('Nok', '09:00', '10:00');
		const serviceId = await spa.service('Thai massage', [dao, mali]), chairId = await spa.service('Foot massage', [dao, mali, nok], { usesBed: false });
		await appointment(spa.t, { staffId: dao, serviceId, start: at('14:30'), end: at('15:30'), blockedUntil: at('15:45') });
		await appointment(spa.t, { staffId: nok, serviceId, start: at('16:30'), blockedUntil: at('17:00') });
		const ask = async (people: Parameters<typeof places>[0]) => {
			const { days: [day], ...answer } = await places(people);
			const range = ({ first, last }: { first: number; last: number }) => `${clock(first)}-${clock(last)}`;
			return { ...answer, short: day.short.map(one => clock(one.start)), open: Object.fromEntries(day.therapists.map(one => [one.name, one.open.map(range)])) };
		};
		const places = (people: ({ serviceId: Id<'services'>; staffId?: StaffId } | { appointmentId: Id<'appointments'>; staffId?: StaffId })[]) => spa.admin.query(api.services.places.openPlaces, { people, dates: [DATE] });
		const two = await ask([{ serviceId }, { serviceId }]);
		// Both must be free at once; from 15:45 to 16:45 a third bed would be needed.
		expect(two).toMatchObject({ problem: null, beds: { have: 2, whenFull: 'warn' }, people: [{ occupyMs: 75 * 60_000, can: [dao, mali], usesBed: true }, {}] });
		expect(two.open).toEqual({ Dao: ['15:45-16:45'], Mali: ['15:45-16:45'] });
		expect(two.short).toEqual(['15:45', '16:00', '16:15', '16:30', '16:45']);
		expect((await ask([{ serviceId }])).open).toEqual({ Dao: ['12:00-13:15', '15:45-16:45'], Mali: ['14:00-16:45'] });
		expect((await ask([{ serviceId, staffId: mali }])).open).toEqual({ Mali: ['14:00-16:45'] });
		// One of them in a chair: nobody is short of a bed.
		expect(await ask([{ serviceId }, { serviceId: chairId }])).toMatchObject({ short: [], open: { Dao: ['15:45-16:45'], Mali: ['15:45-16:45'], Nok: [] } });
		await spa.setRules({ whenBedsFull: 'never' });
		expect(await ask([{ serviceId }, { serviceId }])).toMatchObject({ open: { Dao: [], Mali: [] }, short: two.short });
	});
	it('says what is wrong when these people fit nowhere', async () => {
		const spa = await emptySpa();
		const [dao, mali] = [await spa.therapist('Dao'), await spa.therapist('Mali')];
		const serviceId = await spa.service('Thai massage', [dao]), oldId = await spa.service('Old massage', [dao], { status: 'archived' }), nobodyId = await spa.service('Sauna', []);
		const goneId = await appointment(spa.t, { staffId: dao, serviceId, start: at('12:00'), blockedUntil: at('13:00'), status: 'cancelled' });
		const ask = (...people: ({ serviceId: Id<'services'>; durationMin?: number; staffId?: StaffId } | { appointmentId: Id<'appointments'> })[]) => spa.admin.query(api.services.places.openPlaces, { people, dates: [DATE] });
		expect(await ask({ serviceId }, { serviceId: oldId })).toMatchObject({ person: 1, problem: 'Service unavailable', days: [] });
		expect(await ask({ serviceId, durationMin: 75 })).toMatchObject({ person: 0, problem: 'This duration is no longer offered. Choose another length.' });
		expect(await ask({ serviceId, staffId: mali })).toMatchObject({ problem: "Mali doesn't perform Thai massage" });
		expect(await ask({ serviceId: nobodyId })).toMatchObject({ problem: 'Nobody performs Sauna' });
		expect(await ask({ appointmentId: goneId })).toMatchObject({ problem: 'This appointment cannot be rescheduled' });
		// A price that is agreed first, being paid online now: its move would be refused.
		const payingId = await appointment(spa.t, { staffId: dao, serviceId, start: at('12:00'), blockedUntil: at('13:00'), rangeOffer: { version: '1', serviceId, serviceSlug: 'thai', serviceName: 'Thai massage', durationMin: 60, start: at('12:00'), currency: 'THB', minimum: 1, maximum: 2, deposit: 1, dueNow: 1, conditions: '', cancellationPolicy: '' }, stripeCheckoutExpiresAt: NOW + 60_000 });
		expect(await ask({ appointmentId: payingId })).toMatchObject({ problem: 'The guest is paying online now. It can be moved once that is done.' });
		await spa.t.run(ctx => ctx.db.patch(payingId, { stripeCheckoutExpiresAt: NOW - 1 }));
		expect(await ask({ appointmentId: payingId })).toMatchObject({ problem: null });
		await expect(ask()).rejects.toThrow('Choose 1 to 4 people');
		await expect(ask(...Array.from({ length: 5 }, () => ({ serviceId })))).rejects.toThrow('Choose 1 to 4 people');
		for (const dates of [[], [DATE, addDays(DATE, 7)]]) await expect(spa.admin.query(api.services.places.openPlaces, { people: [{ serviceId }], dates })).rejects.toThrow('Choose');
	});
	it('leaves out what has passed, and keeps a moved booking with whoever has it', async () => {
		const spa = await emptySpa();
		const [dao, mali] = [await spa.therapist('Dao'), await spa.therapist('Mali')];
		const serviceId = await spa.service('Thai massage', [mali]);
		const appointmentId = await appointment(spa.t, { staffId: dao, serviceId, start: at('12:00'), blockedUntil: at('13:15') });
		vi.setSystemTime(at('11:20'));
		const { days: [day] } = await spa.admin.query(api.services.places.openPlaces, { people: [{ appointmentId }], dates: [DATE] });
		expect(day.therapists.map(one => [one.name, one.open.map(range => [clock(range.first), clock(range.last)])])).toEqual([['Mali', [['11:30', '19:45']]], ['Dao', [['11:30', '19:45']]]]);
	});
});

describe('days made up at random, in the database', () => {
	const DAY: [number, number] = [at('00:00'), at('00:00') + 24 * HOUR];
	const quarters = Array.from({ length: 96 }, (_, i) => DAY[0] + i * 15 * 60_000);
	it('finds the plain rule’s places for one to four people, new and moved, and its first one', async () => {
		let places = 0, short = 0, moved = 0, together = 0;
		for (let seed = 1; seed <= 80; seed++) {
			const roll = dice(seed * 131);
			const spa = await emptySpa();
			const { day, bedServiceId } = await insertDay(spa.t, roll, randomDay(roll, DAY[0], roll.pick([0, 1, 2, 2, 3, 4])));
			const everybody = day.people.map(person => person.id as StaffId);
			const whenBedsFull = roll.pick(['warn', 'warn_hide_online', 'never'] as const), rule = roll.pick(FIRST_PLACES);
			await spa.setRules({ beds: day.beds, whenBedsFull, firstPlace: rule });
			// The bookings of the day are of a service everybody does, so moving one is a real choice.
			await spa.t.run(ctx => ctx.db.patch(bedServiceId, { status: 'active', staffIds: everybody, bufferMin: 10 }));
			const shortest = [70];
			const without: string[] = [], guests: PlainGuest[] = [];
			const people: ({ serviceId: Id<'services'>; staffId?: StaffId } | { appointmentId: Id<'appointments'>; staffId?: StaffId })[] = [];
			for (let i = roll.pick([1, 1, 2, 2, 3, 4]); i > 0; i--) {
				const booking = roll.chance(0.35) ? day.bookings.find(row => row.bed && !without.includes(row.id) && row.from >= DAY[0]) : undefined;
				const wish = roll.chance(0.2) ? roll.pick(everybody) : undefined;
				if (booking) {
					without.push(booking.id);
					guests.push({ ms: booking.to - booking.from, can: wish ? [wish] : everybody, bed: true });
					people.push({ appointmentId: booking.id as Id<'appointments'>, ...(wish ? { staffId: wish } : {}) });
					continue;
				}
				const can = everybody.filter(id => id === wish || roll.chance(0.8)), durationMin = roll.pick([45, 60, 90]), bufferMin = roll.pick([0, 15, 30]), usesBed = roll.chance(0.8);
				if (!can.length) continue;
				shortest.push(durationMin + bufferMin);
				guests.push({ ms: 60_000 * (durationMin + bufferMin), can: wish ? [wish] : can, bed: usesBed });
				people.push({ serviceId: await spa.service(`Massage ${i}`, can, { durationMin, bufferMin, usesBed }), ...(wish ? { staffId: wish } : {}) });
			}
			if (!people.length) continue;
			const answer = await spa.admin.query(api.services.places.openPlaces, { people, dates: [DATE] });
			if (answer.problem !== null) throw new Error(`day ${seed}: ${answer.problem}`);
			const [today] = answer.days, at = (start: number) => `day ${seed} ${clock(start)}`;
			expect(answer.choosing).toEqual({ rule, shortestMs: Math.min(...shortest) * 60_000 });
			const offered: number[] = [];
			for (const start of quarters) {
				const all = teams(day, guests, start, without), full = bedless(day, guests, start, without).length > 0;
				const allowed = full && whenBedsFull === 'never' ? [] : all;
				const open = today.therapists.filter(one => one.open.some(range => range.first <= start && start <= range.last)).map(one => one.id);
				expect([...open].sort(), at(start)).toEqual([...new Set(allowed.flat())].sort());
				expect(today.short.some(one => one.start === start), `beds, ${at(start)}`).toBe(full && all.length > 0);
				if (allowed.length) offered.push(start);
				places += open.length;
				if (full && all.length) short++;
				// A place that was tapped: that therapist is in the team, and everybody has somebody.
				const tapped = open.length ? roll.pick(open) : undefined;
				if (tapped) expect(allowed).toContainEqual(teamAt(answer.people, today.therapists, start, answer.choosing, tapped)!.staffIds);
			}
			const starts = startsIn(today.therapists.flatMap(one => one.open));
			expect(starts).toEqual(offered);
			const plain = plainFirst(day, guests, offered, rule, Math.min(...shortest) * 60_000, DAY, without);
			expect(firstPlace(answer.people, today.therapists, starts, answer.choosing), `first, day ${seed}, ${rule}`).toEqual(plain && { start: plain.start, staffIds: plain.team });
			if (without.length) moved++;
			if (guests.length > 1 && offered.length) together++;
		}
		expect([places > 4_000, short > 250, moved > 20, together > 25], `${places} ${short} ${moved} ${together}`).toEqual([true, true, true, true]);
	}, 120_000);
});

describe('a week with ten therapists', () => {
	/** Ten therapists, eight massages each a day, for nine days: a full spa. */
	async function fullWeek(beds: number) {
		const spa = await emptySpa({ beds, whenBedsFull: 'never' });
		const staff: StaffId[] = [];
		for (let i = 0; i < 10; i++) staff.push(await spa.therapist(`Therapist ${i}`));
		const serviceId = await spa.service('Thai massage', staff);
		for (let day = -1; day < 8; day++) {
			const date = addDays(DATE, day);
			for (const [i, staffId] of staff.entries()) for (let n = 0; n < 8; n++) {
				const start = at('09:00', date) + n * 80 * 60_000 + i * 5 * 60_000;
				await appointment(spa.t, { staffId, serviceId, start, end: start + HOUR, blockedUntil: start + 75 * 60_000 });
			}
		}
		const week = Array.from({ length: 7 }, (_, day) => addDays(DATE, day));
		return { ...spa, staff, serviceId, week };
	}
	it('answers the same for a day alone and in the week, and reads each day once', async () => {
		for (const beds of [0, 8]) {
			const { admin, serviceId, week } = await fullWeek(beds);
			const people = [{ serviceId }, { serviceId }];
			const ask = (dates: string[]) => admin.query(api.services.places.openPlaces, { people, dates });
			const whole = await ask(week);
			const [open, others] = [await ask([week[2]]), await ask(week.filter(date => date !== week[2]))];
			expect(open.days).toEqual([whole.days[2]]);
			expect(others.days).toEqual(whole.days.filter(day => day.date !== week[2]));
			expect(whole.days.every(day => day.rostered && day.therapists.length === 10)).toBe(true);
		}
	}, 60_000);
	it('stays small in what it reads', async () => {
		const handler: (ctx: QueryCtx, args: FunctionArgs<typeof api.services.places.openPlaces>) => Promise<unknown> = Reflect.get(openPlaces, '_handler');
		for (const beds of [0, 8]) {
			const { admin, serviceId, week } = await fullWeek(beds);
			// The open day, then the six others, each with the day before, for work that runs past midnight.
			for (const [dates, documents, kilobytes] of [[[week[0]], 180, 100], [week.slice(1), 580, 320]] as const) {
				const [read, bytes, queries] = await admin.run(async ctx => {
					const before = await ctx.meta.getTransactionMetrics();
					await handler(ctx, { people: [{ serviceId }, { serviceId }], dates: [...dates] });
					const after = await ctx.meta.getTransactionMetrics();
					return [after.documentsRead.used - before.documentsRead.used, Math.round((after.bytesRead.used - before.bytesRead.used) / 1000), after.databaseQueries.used - before.databaseQueries.used];
				});
				expect(read).toBeLessThanOrEqual(documents);
				expect(bytes).toBeLessThanOrEqual(kilobytes);
				expect(queries).toBeLessThanOrEqual(76);
			}
		}
	}, 60_000);
});
