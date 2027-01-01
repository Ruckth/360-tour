// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { giveAway, type GiveUnit } from '../shared/giveAway';
import type { Therapist } from '../shared/places';
import type { Range } from '../shared/schedule';
import { DAY_MS } from '../shared/time';
import { appointment, at, clock, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';
import { dice } from '../testing/spaDay.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000, commands = api.services.commands;
let keys = 0;
const newKey = () => `give-save-${++keys}`;

/** Dao, Mali, Nok and Ploy give Thai massage; only Dao and Nok give the oil massage. */
async function spa() {
	const it = await emptySpa(), names = ['Dao', 'Mali', 'Nok', 'Ploy'];
	const ids: Id<'staff'>[] = [];
	for (const name of names) ids.push(await it.therapist(name));
	const [dao, mali, nok, ploy] = ids, thai = await it.service('Thai massage', ids), oil = await it.service('Oil massage', [dao, nok]);
	const nameOf = (id: string | null) => id === null ? null : names[ids.indexOf(id as Id<'staff'>)];
	const book = (staffId: Id<'staff'>, start: string, guestName: string, extra: Partial<Doc<'appointments'>> = {}) => appointment(it.t, { staffId, serviceId: thai, start: at(start), end: at(start) + 60 * MIN, blockedUntil: at(start) + 75 * MIN, guestName, staffNameSnapshot: nameOf(staffId)!, serviceNameSnapshot: 'Thai massage', ...extra });
	const off = async (staffIds: Id<'staff'>[], from = '00:00', hours = 24) => { const key = newKey(); return { key, saved: await it.admin.mutation(commands.addTimeOff.addTimeOff, { key, staffIds, start: at(from), end: at(from) + hours * 60 * MIN, label: 'Time off' }) }; };
	const plan = async (staffIds?: Id<'staff'>[], from = DATE, to = from) => (await it.admin.query(api.services.cover.coverPlan, { from, to, staffIds })).rows;
	const says = (rows: Awaited<ReturnType<typeof plan>>) => rows.map(row => `${clock(row.start)} ${row.guestName} → ${nameOf(row.gives) ?? (row.asked ? 'ask' : 'nobody')}`);
	const give = (rows: Awaited<ReturnType<typeof plan>>, key = newKey()) => it.admin.mutation(commands.giveToOthers.giveToOthers, { key, people: rows.flatMap(row => row.gives ? [{ appointmentId: row.appointmentId, expectedRevision: row.revision, staffId: row.gives }] : []) });
	const all = () => it.t.run(async ctx => (await ctx.db.query('appointments').collect()).sort((a, b) => a.start - b.start || (a.guestName < b.guestName ? -1 : 1)).map(row => `${clock(row.start)} ${row.guestName} ${row.staffNameSnapshot} ${row.status}`));
	const undo = (key: string) => it.admin.mutation(commands.undoTogether.undoTogether, { key });
	const counted = async () => (await it.admin.query(api.services.cover.needsCover, { today: DATE })).rows.length;
	return { ...it, dao, mali, nok, ploy, thai, oil, nameOf, book, off, plan, says, give, all, undo, counted };
}

describe('somebody is off today and has bookings', () => {
	it('the list shows who takes each over, one press saves just that, and Undo gives back exactly what was there', async () => {
		const s = await spa();
		await s.book(s.dao, '10:00', 'Ken');
		await s.book(s.dao, '13:00', 'Lena', { askedStaffId: s.dao });
		await s.book(s.dao, '15:00', 'Oliver', { serviceId: s.oil });
		await s.book(s.nok, '10:00', 'Busy');
		const before = await s.all(), { key, saved } = await s.off([s.dao]);
		expect(saved[0].conflicts).toHaveLength(3);
		expect(await s.counted()).toBe(3);
		const plan = await s.plan([s.dao]);
		expect(s.says(plan)).toEqual(['10:00 Ken → Mali', '13:00 Lena → ask', '15:00 Oliver → Nok']);
		expect(plan[1]).toMatchObject({ could: [s.mali, s.nok, s.ploy], asked: true, phone: '+66810000001' });
		const gave = newKey();
		await s.give(plan, gave);
		expect(await s.all()).toEqual(['10:00 Busy Nok booked', '10:00 Ken Mali booked', '13:00 Lena Dao booked', '15:00 Oliver Nok booked']);
		expect(await s.counted()).toBe(1);
		// The same press once more, after a lost answer.
		await s.give(plan, gave);
		await s.undo(gave);
		expect(await s.all()).toEqual(before);
		expect(await s.counted()).toBe(3);
		await s.undo(key);
		expect([await s.counted(), await s.t.run(async ctx => (await ctx.db.query('staffTimeOff').collect()).length)]).toEqual([0, 0]);
	});
	it('another order than one after the other, when only that keeps everybody at their time', async () => {
		const s = await spa();
		// Mali is the first choice for Ken, but Ploy can take nobody else, and Nok is the only other one for the oil massage.
		await s.t.run(ctx => ctx.db.patch(s.thai, { staffIds: [s.dao, s.nok, s.ploy] }));
		await s.book(s.ploy, '12:00', 'Early', {});
		await s.book(s.dao, '11:00', 'Ken');
		await s.book(s.ploy, '09:00', 'First', { end: at('12:00'), blockedUntil: at('12:00') });
		await s.book(s.dao, '12:30', 'Oliver', { serviceId: s.oil });
		await s.off([s.dao]);
		expect(s.says(await s.plan())).toEqual(['11:00 Ken → Nok', '12:30 Oliver → Nok']);
	});
	it('people who came together are given together or not at all', async () => {
		const s = await spa();
		await s.book(s.dao, '10:00', 'Ann', { togetherId: 'pair', serviceId: s.oil });
		await s.book(s.ploy, '10:00', 'Ben', { togetherId: 'pair' });
		await s.book(s.nok, '10:00', 'Busy');
		await s.off([s.dao, s.ploy]);
		// Nobody else does Ann's massage, so Ben stays with her, though Mali is free.
		const plan = await s.plan();
		expect(s.says(plan)).toEqual(['10:00 Ann → nobody', '10:00 Ben → nobody']);
		expect(plan[1].could).toEqual([s.mali]);
	});
	it('whoever is off for some hours takes what comes after them, once their own booking has gone', async () => {
		const s = await spa();
		await s.t.run(ctx => ctx.db.patch(s.oil, { staffIds: [s.dao, s.nok] }));
		await s.book(s.dao, '11:30', 'Ken');
		await s.book(s.nok, '12:30', 'Oliver', { serviceId: s.oil });
		await s.off([s.dao], '10:00', 2.5);
		await s.off([s.nok], '12:00', 6);
		// Dao is back at 12:30, when Ken's place is with somebody else.
		const plan = await s.plan();
		expect(s.says(plan)).toEqual(['11:30 Ken → Mali', '12:30 Oliver → Dao']);
		await s.give(plan);
		expect(await s.counted()).toBe(0);
	});
	it('on each of the days somebody is away, over the end of the year too', async () => {
		const s = await spa(), day = at('10:00', '2026-12-31');
		for (let i = 0; i < 3; i++) await s.book(s.dao, '10:00', `Day ${i}`, { start: day + i * DAY_MS, end: day + i * DAY_MS + 60 * MIN, blockedUntil: day + i * DAY_MS + 75 * MIN });
		await s.admin.mutation(commands.addTimeOff.addTimeOff, { key: newKey(), staffIds: [s.dao], start: at('00:00', '2026-12-31'), end: at('00:00', '2027-01-03'), label: 'Leave' });
		const plan = await s.plan([s.dao], '2026-12-31', '2027-01-02');
		expect(plan.map(row => s.nameOf(row.gives))).toEqual(['Mali', 'Mali', 'Mali']);
		await expect(s.plan([s.dao], '2026-12-31', '2027-02-01')).rejects.toThrow('at most 31 days');
	});
});

describe('one press is refused as one', () => {
	async function two() {
		const s = await spa();
		const ken = await s.book(s.dao, '10:00', 'Ken'), oliver = await s.book(s.dao, '15:00', 'Oliver');
		await s.off([s.dao]);
		const plan = await s.plan(), before = await s.all();
		return { ...s, ken, oliver, planned: plan, before };
	}
	it('when a guest took one of the places meanwhile', async () => {
		const s = await two();
		await s.book(s.planned[1].gives!, '15:30', 'Online', { source: 'web' });
		await expect(s.give(s.planned)).rejects.toThrow('just taken');
		expect((await s.all()).filter(row => !row.includes('Online'))).toEqual(s.before);
	});
	it('when one was changed, is asked for, needs nobody or would be two at once for one therapist', async () => {
		const s = await two(), give = (people: { appointmentId: Id<'appointments'>; staffId: Id<'staff'>; expectedRevision?: number }[]) => s.admin.mutation(commands.giveToOthers.giveToOthers, { key: newKey(), people: people.map(one => ({ expectedRevision: 0, ...one })) });
		await expect(give([{ appointmentId: s.ken, staffId: s.mali, expectedRevision: 3 }])).rejects.toThrow('changed since');
		await s.t.run(ctx => ctx.db.patch(s.ken, { askedStaffId: s.dao }));
		await expect(give([{ appointmentId: s.ken, staffId: s.mali }])).rejects.toThrow('Ask them first');
		await expect(give([{ appointmentId: await s.book(s.nok, '12:00', 'Fine'), staffId: s.mali }])).rejects.toThrow('any more');
		const same = await s.book(s.dao, '15:30', 'Same time');
		await expect(give([{ appointmentId: s.oliver, staffId: s.mali }, { appointmentId: same, staffId: s.mali }])).rejects.toThrow('just taken');
		await expect(give([])).rejects.toThrow('1 to 40');
		expect((await s.all()).slice(0, 1)).toEqual(s.before.slice(0, 1));
	});
	it('Undo is refused once somebody new sits there, or the time off was changed', async () => {
		const s = await two(), key = newKey();
		await s.give(s.planned, key);
		await s.t.run(async ctx => { for (const row of await ctx.db.query('staffTimeOff').collect()) await ctx.db.delete(row._id); });
		await s.book(s.dao, '15:00', 'Newer');
		await expect(s.undo(key)).rejects.toThrow('Dao isn’t free at 15:00');
		const { key: added, saved: [{ timeOffId }] } = await s.off([s.nok]);
		await s.admin.mutation(commands.updateTimeOff.updateTimeOff, { key: newKey(), timeOffId: timeOffId!, start: at('10:00'), end: at('12:00'), label: 'Time off' });
		await expect(s.undo(added)).rejects.toThrow('changed since');
	});
	it('Undo of a cancellation puts nobody into time off that was added since, not outside the shift either', async () => {
		const s = await spa(), early = await s.book(s.dao, '04:00', 'Early'), late = await s.book(s.dao, '15:00', 'Late'), undos: string[] = [];
		for (const appointmentId of [early, late]) {
			undos.push(newKey());
			await s.admin.mutation(commands.cancelTogether.cancelTogether, { key: undos[undos.length - 1], tellGuest: false, people: [{ appointmentId, expectedRevision: 0 }] });
		}
		const { key } = await s.off([s.dao]), now = await s.all();
		await expect(s.undo(undos[0])).rejects.toThrow('Dao isn’t free at 04:00');
		await expect(s.undo(undos[1])).rejects.toThrow('Dao isn’t free at 15:00');
		expect(await s.all()).toEqual(now);
		await s.undo(key);
		for (const one of undos) await s.undo(one);
		expect(await s.all()).toEqual(['04:00 Early Dao booked', '15:00 Late Dao booked']);
	});
	it('time off that was taken away or made shorter comes back, unless somebody new is booked in it', async () => {
		const s = await two(), [row] = await s.t.run(ctx => ctx.db.query('staffTimeOff').collect()), removed = newKey(), shorter = newKey();
		await s.admin.mutation(commands.removeTimeOff.removeTimeOff, { key: removed, timeOffId: row._id });
		await s.undo(removed);
		const [again] = await s.t.run(ctx => ctx.db.query('staffTimeOff').collect());
		expect(again).toMatchObject({ staffId: s.dao, start: row.start, end: row.end, label: row.label });
		await s.admin.mutation(commands.updateTimeOff.updateTimeOff, { key: shorter, timeOffId: again._id, start: again.start, end: at('12:00'), label: again.label });
		await s.book(s.dao, '18:00', 'Newer');
		await expect(s.undo(shorter)).rejects.toThrow('Dao has a new booking in that time');
	});
});

describe('who takes over, against every way to do it', () => {
	type Visit = { key: string; from: string; start: number; end: number; can: string[] };
	/** The most visits that keep their time, by trying everything; a therapist who gives one away is free there. */
	const most = (visits: Visit[], free: Map<string, Range[]>): number => {
		let best = 0;
		const go = (i: number, takes: Visit[], by: string[]) => {
			if (i === visits.length) { best = Math.max(best, takes.length); return; }
			go(i + 1, takes, by);
			const one = visits[i];
			for (const who of one.can) if (free.get(who)!.some(([a, b]) => a <= one.start && one.end <= b) && !takes.some((other, j) => by[j] === who && other.start < one.end && other.end > one.start)) go(i + 1, [...takes, one], [...by, who]);
		};
		go(0, [], []);
		return best;
	};
	it('gives as many as can be given, and nobody twice', () => {
		for (let seed = 1; seed <= 300; seed++) {
			const roll = dice(seed), people = Array.from({ length: 2 + roll.upTo(3) }, (_, i) => `t${i}`);
			const day = people.map((id): Therapist => { const from = roll.upTo(10), to = from + 2 + roll.upTo(16), hole = from + 1 + roll.upTo(8); return { id, name: id, massages: roll.upTo(3), free: [[from, hole], [hole + 1 + roll.upTo(3), to]].filter(([a, b]) => a < b) as Range[] }; });
			const visits = Array.from({ length: 1 + roll.upTo(5) }, (_, i): Visit => { const start = roll.upTo(16); return { key: `v${i}`, from: 'off', start, end: start + 2 + roll.upTo(4), can: people.filter(() => roll.chance(0.7)) }; });
			const units = visits.map((one): GiveUnit => ({ key: one.key, start: one.start, people: [{ occupyMs: one.end - one.start, can: one.can, from: one.from, frees: [] }] }));
			const got = giveAway(units, day, { rule: roll.pick(['soonest', 'fill_gaps', 'fair_turns'] as const), shortestMs: 2 }), free = new Map(day.map(one => [one.id as string, [...one.free]]));
			const given = visits.filter(one => got.has(one.key));
			expect([seed, given.length]).toEqual([seed, most(visits, free)]);
			for (const [i, one] of given.entries()) {
				const who = got.get(one.key)![0];
				expect(one.can).toContain(who);
				expect(given.some((other, j) => j < i && got.get(other.key)![0] === who && other.start < one.end && other.end > one.start)).toBe(false);
			}
		}
	});
});
