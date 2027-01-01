// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { FIRST_PLACES } from '../shared/siteSettings';
import { at, clock, DATE, emptySpa, insertDay, NOW } from '../testing/spaDb.test-support';
import { bedless, CELL, dice, fits, randomDay, teams, type Dice, type PlainDay, type PlainGuest } from '../testing/spaDay.test-support';
import { createAppointmentRecord } from './model';

/**
 * A hard day at random, with the real functions: time off added, changed and taken away, one press that gives its
 * bookings to others, one booking that makes room, guests put on the waiting list and booked from it, moves,
 * cancellations and Undo, while guests book online in between. After every step the same plain questions, answered
 * five minutes at a time and with nothing of the real rules.
 */
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000, QUARTER = 15 * MIN, MIDNIGHT = at('00:00'), DAY: [number, number] = [MIDNIGHT, MIDNIGHT + 1440 * MIN];
const commands = api.services.commands;
type StaffId = Id<'staff'>;
type Visit = Doc<'appointments'>;
type State = { rows: Map<string, Visit>; off: Doc<'staffTimeOff'>[]; waiting: Doc<'spaWaiting'>[] };
/** What one save did: how to take it back, and how it was before. */
type Done = { what: string; key?: string } | { refused: string } | null;
/** A save that Undo can still take back, and who was in time off before it. */
type Saved = { what: string; key: string; before: State; after: State; inside: Set<string> };

const live = (row: Visit) => !['cancelled', 'no_show'].includes(row.status);
const cells = (from: number, to: number) => { const all: number[] = []; for (let now = from; now < to; now += CELL) all.push(now); return all; };
const awayAt = (state: State, staffId: string, moment: number) => state.off.some(one => one.staffId === staffId && one.start <= moment && moment < one.end);
/** In its therapist's time off, the turnaround too. */
const isInside = (state: State, row: Visit) => live(row) && cells(row.start, row.blockedUntil).some(moment => awayAt(state, row.staffId, moment));
const where = (row: Visit) => `${row._id} ${row.staffId} ${row.start} ${row.blockedUntil}`;
const plainOff = ({ staffId, start, end, label }: Doc<'staffTimeOff'>) => `${staffId} ${start} ${end} ${label}`;
const known = (row: Visit) => ({ ...row, revision: 0 });

let keys = 0;
const newKey = () => `hard-save-${++keys}`;

async function work(seed: number, steps: number, count: Record<string, number>) {
	const roll: Dice = dice(seed * 733), spa = await emptySpa(), said = (step: number) => `day ${seed} step ${step}`;
	let made = randomDay(roll, MIDNIGHT, roll.pick([0, 0, 2, 3, 4]));
	while (made.people.length < 3) made = randomDay(roll, MIDNIGHT, made.beds);
	// One day, busy but not full: what lies days later goes, some of the rest too, and everybody works that day.
	made.people = made.people.map(person => person.works.length === 3 ? person : { ...person, works: [person.works[0], person.works[0].map(one => one + 1440 * MIN) as [number, number], person.works[1]] });
	made.bookings = made.bookings.filter(row => row.from < DAY[1] && roll.chance(0.6));
	for (let n = made.people.length * 2; n > 0; n--) {
		const who = roll.pick(made.people).id, from = MIDNIGHT + QUARTER * (36 + roll.upTo(44)), ms = MIN * roll.pick([60, 75, 90]);
		if (fits(made, who, from, ms)) made.bookings.push({ id: `more${n}`, who, from, to: from + ms, bed: roll.chance(0.8) });
	}
	const { day: first, bedServiceId } = await insertDay(spa.t, roll, made);
	const everybody = first.people.map(person => person.id as StaffId), never = roll.chance(0.5);
	await spa.setRules({ beds: first.beds, whenBedsFull: never ? 'never' : 'warn', firstPlace: roll.pick(FIRST_PLACES) });
	// What was there can be given to some of the others as well.
	const kinds = new Map<string, PlainGuest & { serviceId: Id<'services'>; minutes: number }>();
	const oldCan = everybody.filter(() => roll.chance(0.7));
	await spa.t.run(ctx => ctx.db.patch(bedServiceId, { status: 'active', staffIds: oldCan }));
	kinds.set(bedServiceId, { serviceId: bedServiceId, minutes: 60, ms: 60 * MIN, can: oldCan, bed: true });
	for (const [i, minutes] of [45, 60, 90].entries()) {
		const usesBed = i !== 1, can = everybody.filter(() => roll.chance(0.85)), serviceId = await spa.service(`Massage ${minutes}`, can, { durationMin: minutes, bufferMin: 15, usesBed });
		kinds.set(serviceId, { serviceId, minutes, ms: (minutes + 15) * MIN, can, bed: usesBed });
	}
	// One massage only one of them gives: that one is soon taken.
	const only = [roll.pick(everybody)], rare = await spa.service('Oil massage', only, { durationMin: 60, bufferMin: 15 });
	kinds.set(rare, { serviceId: rare, minutes: 60, ms: 75 * MIN, can: only, bed: true });
	const sold = [...kinds.values()].slice(1);
	// Some of the guests asked for whom they have.
	await spa.t.run(async ctx => { for (const row of await ctx.db.query('appointments').collect()) if (roll.chance(0.2)) await ctx.db.patch(row._id, { askedStaffId: row.staffId }); });

	const read = async (): Promise<State> => {
		const { rows, ...others } = await spa.t.run(async ctx => ({ rows: await ctx.db.query('appointments').collect(), off: await ctx.db.query('staffTimeOff').collect(), waiting: await ctx.db.query('spaWaiting').collect() }));
		return { rows: new Map(rows.map(row => [row._id as string, row])), ...others };
	};
	const bedOf = (row: Visit) => kinds.get(row.serviceId)?.bed ?? false;
	const plain = (state: State): PlainDay => ({
		beds: first.beds, people: first.people.map(person => ({ ...person, off: state.off.filter(one => one.staffId === person.id).map(one => [one.start, one.end] as [number, number]) })),
		bookings: [...state.rows.values()].filter(live).map(row => ({ id: row._id, who: row.staffId, from: row.start, to: row.blockedUntil, bed: bedOf(row) })),
	});
	const bedsUsed = (state: State, moment: number) => [...state.rows.values()].filter(row => live(row) && bedOf(row) && row.start <= moment && moment < row.blockedUntil).length;
	const closed = (day: PlainDay, guests: PlainGuest[], start: number, without: string[] = []) => never && bedless(day, guests, start, without).length > 0;
	/** A start where this team is free by the plain rule, or null. */
	const openPlace = (state: State, guests: PlainGuest[], without: string[] = []) => {
		const day = plain(state);
		for (let tries = 0; tries < 30; tries++) {
			const start = MIDNIGHT + QUARTER * roll.upTo(96), free = teams(day, guests, start, without);
			if (free.length && !closed(day, guests, start, without)) return { start, team: roll.pick(free) as StaffId[] };
		}
		return null;
	};
	/** A guest books online: exactly where somebody is free, and never in time off. */
	const online = async (state: State, want?: { start: number; staffId: StaffId }) => {
		const kind = roll.pick(sold), place = want ?? { start: MIDNIGHT + QUARTER * roll.upTo(96), staffId: roll.pick(everybody) };
		if (!kind.can.includes(place.staffId)) return false;
		const day = plain(state), free = fits(day, place.staffId, place.start, kind.ms), full = bedless(day, [kind], place.start).length > 0;
		const booked = await spa.t.run(ctx => createAppointmentRecord(ctx, { serviceId: kind.serviceId, staffId: place.staffId, start: place.start, source: 'web', guestName: 'Online', guestPhone: '+66810000009' })).then(() => true, () => false);
		if (!free || (full && never)) expect(booked, `online ${clock(place.start)}`).toBe(false);
		else if (!full) expect(booked, `online ${clock(place.start)}`).toBe(true);
		count[booked ? 'online' : 'onlineRefused']++;
		return booked;
	};
	const people = (rows: Visit[]) => rows.map(row => ({ appointmentId: row._id, expectedRevision: row.revision ?? 0 }));
	/** Everybody who came with this one and is still at the same time. */
	const groupOf = (state: State, row: Visit) => row.togetherId ? [...state.rows.values()].filter(one => live(one) && one.togetherId === row.togetherId && one.start === row.start) : [row];
	const movable = (state: State) => [...state.rows.values()].filter(row => ['booked', 'arrived'].includes(row.status) && row.start >= MIDNIGHT);

	/** Some hours off: often right from the end of one of their massages, or up to where its turnaround begins, so that only minutes are shared. */
	const hours = (state: State, staffId: string) => {
		const theirs = movable(state).filter(row => row.staffId === staffId && row.start < DAY[1]), one = theirs.length && roll.chance(0.7) ? roll.pick(theirs) : null, long = QUARTER * (1 + roll.upTo(20));
		if (!one) { const start = MIDNIGHT + QUARTER * (36 + roll.upTo(40)); return { start, end: start + long }; }
		if (roll.chance(0.6)) return { start: one.end, end: one.end + long };
		const end = roll.pick([one.start, one.start + CELL, one.end]);
		return { start: end - long, end };
	};

	const STEPS: Record<string, (state: State, step: number) => Promise<Done>> = {
		/** One is away all day, another for the hours around one of their massages, which can begin with one of the first. */
		async twoOff(state) {
			const day = plain(state), pairs = movable(state).filter(row => row.start < DAY[1]).flatMap(row => movable(state).filter(one => one.staffId !== row.staffId && one.start === row.start && one.blockedUntil <= row.end).map(one => [one, row]));
			if (state.off.length > 2) return null;
			let all: string, some: Visit;
			if (pairs.length) { const [one, row] = roll.pick(pairs); [all, some] = [one.staffId, row]; }
			else {
				// Somebody is booked beside one who is there, short enough to fit before the other's time off.
				const beside = movable(state).filter(row => row.start < DAY[1] && row.end - row.start >= 60 * MIN), short = sold[0], row = beside.length ? roll.pick(beside) : null;
				const who = row && short.can.find(one => one !== row.staffId && fits(day, one, row.start, short.ms) && !closed(day, [short], row.start));
				if (!row || !who) return null;
				await spa.admin.mutation(commands.bookTogether.bookTogether, { key: newKey(), start: row.start, people: [{ serviceId: short.serviceId, staffId: who as StaffId, guestName: 'Beside', guestPhone: '' }] });
				[all, some] = [who, row];
			}
			await spa.admin.mutation(commands.addTimeOff.addTimeOff, { staffIds: [some.staffId], start: some.end, end: some.end + QUARTER * 4, label: 'Time off' });
			await spa.admin.mutation(commands.addTimeOff.addTimeOff, { staffIds: [all as StaffId], start: MIDNIGHT, end: DAY[1], label: 'Time off' });
			return { what: 'twoOff' };
		},
		async off(state) {
			// Never so many away that nobody is left to take anything over.
			const staffIds = state.off.length > 2 ? [] : everybody.filter((_, i) => i < 2 && roll.chance(0.6)), key = newKey();
			if (!staffIds.length) return null;
			await spa.admin.mutation(commands.addTimeOff.addTimeOff, { key, staffIds, ...(roll.chance(0.5) ? { start: MIDNIGHT, end: DAY[1] } : hours(state, staffIds[0])), label: 'Time off' });
			return { what: 'off', key };
		},
		async changeOff(state) {
			if (!state.off.length) return null;
			const one = roll.pick(state.off), key = newKey();
			await spa.admin.mutation(commands.updateTimeOff.updateTimeOff, { key, timeOffId: one._id, ...hours(state, one.staffId), label: one.label });
			return { what: 'changeOff', key };
		},
		async takeAway(state) {
			if (!state.off.length) return null;
			const key = newKey();
			await spa.admin.mutation(commands.removeTimeOff.removeTimeOff, { key, timeOffId: roll.pick(state.off)._id });
			return { what: 'takeAway', key };
		},
		async cover(state, step) {
			const { rows } = await spa.admin.query(api.services.cover.coverPlan, { from: DATE, to: DATE }), day = plain(state), giving = rows.filter(row => row.gives);
			// Who could take each one over, by the plain rule, with everybody else where they are.
			for (const row of rows) {
				const visit = state.rows.get(row.appointmentId)!, can = kinds.get(visit.serviceId)?.can ?? [];
				expect([...row.could].sort(), said(step)).toEqual(can.filter(who => who !== visit.staffId && fits(day, who, visit.start, visit.blockedUntil - visit.start)).sort());
				if (visit.askedStaffId === visit.staffId) expect(row.gives, said(step)).toBeNull();
			}
			// One press gives a guest and whoever came along, or neither.
			for (const row of rows) if (row.togetherId) expect(new Set(rows.filter(one => one.togetherId === row.togetherId && one.start === row.start).map(one => one.gives === null)).size, said(step)).toBe(1);
			if (!giving.length) {
				expect(rows.filter(row => !row.asked && !row.togetherId && row.could.length), said(step)).toEqual([]);
				return null;
			}
			const key = newKey(), args = { key, people: giving.map(row => ({ appointmentId: row.appointmentId, expectedRevision: row.revision, staffId: row.gives! })) };
			const give = () => spa.admin.mutation(commands.giveToOthers.giveToOthers, args);
			if (roll.chance(0.3)) {
				const one = roll.pick(giving);
				if (await online(state, { start: one.start, staffId: one.gives! })) {
					const now = await read();
					await expect(give(), said(step)).rejects.toThrow();
					expect(await read(), said(step)).toEqual(now);
					return { refused: 'cover' };
				}
			}
			await give();
			const after = await read();
			for (const row of giving) expect(after.rows.get(row.appointmentId), said(step)).toMatchObject({ staffId: row.gives, start: row.start });
			if (roll.chance(0.3)) { await give(); expect(await read(), 'the same press once more').toEqual(after); }
			return { what: 'cover', key };
		},
		async room(state, step) {
			const kind = roll.chance(0.75) ? kinds.get(rare)! : roll.pick(sold), day = plain(state), taken = Array.from({ length: 12 }, () => MIDNIGHT + QUARTER * (36 + roll.upTo(44))).filter(time => !teams(day, [kind], time).length);
			let room = null, near = 0;
			for (near of taken.slice(0, 4)) if (room ??= (await spa.admin.query(api.services.places.waysOut, { people: [{ serviceId: kind.serviceId }], date: DATE, near, from: 0, to: 24, all: false })).room) break;
			if (!room) return null;
			const other = state.rows.get(room.appointmentId)!;
			expect([other.askedStaffId === other.staffId, other.status === 'in_service', room.start], said(step)).toEqual([false, false, near]);
			const key = newKey(), save = () => spa.admin.mutation(commands.bookTogether.bookTogether, {
				key, start: room.start, people: [{ serviceId: kind.serviceId, staffId: room.staffIds[0], guestName: 'Roomy', guestPhone: '' }], makeRoom: { appointmentId: room.appointmentId, expectedRevision: room.revision, staffId: room.to },
			});
			if (roll.chance(0.3) && await online(state, { start: other.start, staffId: room.to })) {
				const now = await read();
				await expect(save(), said(step)).rejects.toThrow();
				expect(await read(), said(step)).toEqual(now);
				return { refused: 'room' };
			}
			await save();
			expect((await read()).rows.get(room.appointmentId), said(step)).toMatchObject({ staffId: room.to, start: other.start });
			return { what: 'room', key };
		},
		async book(state, step) {
			const guests = Array.from({ length: roll.pick([1, 1, 2, 2, 3]) }, () => roll.pick(sold)), place = openPlace(state, guests), key = newKey();
			const save = (start: number, team: StaffId[]) => spa.admin.mutation(commands.bookTogether.bookTogether, { key, start, people: guests.map(({ serviceId }, i) => ({ serviceId, staffId: team[i], guestName: 'Booked', guestPhone: '', ...(roll.chance(0.3) ? { askedStaffId: team[i] } : {}) })) });
			if (roll.chance(0.3) || !place) {
				// Somewhere that isn't free, time off too: refused, and nothing is touched.
				const start = MIDNIGHT + QUARTER * roll.upTo(96), team = guests.map(() => roll.pick(everybody)), day = plain(state);
				if (teams(day, guests, start).some(one => one.join() === team.join()) && !closed(day, guests, start)) return null;
				await expect(save(start, team), said(step)).rejects.toThrow();
				expect(await read(), said(step)).toEqual(state);
				return { refused: 'book' };
			}
			await save(place.start, place.team);
			return { what: 'book', key };
		},
		async move(state, step) {
			const all = movable(state);
			if (!all.length) return null;
			const those = groupOf(state, roll.pick(all));
			if (those.length > 4 || those.some(row => !['booked', 'arrived'].includes(row.status))) return null;
			const ids = those.map(row => row._id as string), guests = those.map((row): PlainGuest => ({ ms: row.blockedUntil - row.start, can: [...new Set([...kinds.get(row.serviceId)?.can ?? [], row.staffId])], bed: bedOf(row) }));
			const place = openPlace(state, guests, ids);
			if (!place || those.every((row, i) => row.start === place.start && row.staffId === place.team[i])) return null;
			// The old bookings' massage isn't sold any more, so only its own therapist keeps it.
			if (those.some((row, i) => !kinds.get(row.serviceId) && place.team[i] !== row.staffId)) return null;
			const key = newKey();
			await spa.admin.mutation(commands.moveTogether.moveTogether, { key, start: place.start, tellGuest: false, people: people(those).map((one, i) => ({ ...one, staffId: place.team[i] })) });
			const after = await read();
			expect(ids.map(id => [after.rows.get(id)!.start, after.rows.get(id)!.staffId]), said(step)).toEqual(place.team.map(staffId => [place.start, staffId]));
			return { what: 'move', key };
		},
		async cancel(state) {
			const all = movable(state), mine = all.filter(row => sold.some(kind => kind.serviceId === row.serviceId));
			if (!all.length) return null;
			const those = groupOf(state, roll.pick(mine.length && roll.chance(0.7) ? mine : all)).filter(row => ['booked', 'arrived'].includes(row.status)).slice(0, 4), key = newKey(), waits = roll.chance(0.5) && those.every(row => kinds.has(row.serviceId) && row.serviceId !== bedServiceId);
			await spa.admin.mutation(commands.cancelTogether.cancelTogether, { key, tellGuest: false, people: people(those), ...(waits ? { waits: {} } : {}) });
			return { what: waits ? 'cancelWaits' : 'cancel', key };
		},
		async wait(state) {
			if (state.waiting.length > 6) return null;
			const kind = roll.pick(sold), key = newKey();
			await spa.admin.mutation(api.services.waiting.keepOnList, { key, guestName: `Waits ${key}`, serviceId: kind.serviceId, durationMin: kind.minutes, people: roll.pick([1, 1, 2]), date: DATE, ...(roll.chance(0.3) ? { staffId: roll.pick(everybody) } : {}) }).catch(() => null);
			return (await read()).waiting.length > state.waiting.length ? { what: 'wait', key } : null;
		},
		async fromList(state, step) {
			const freed = everybody.map(staffId => ({ staffId, from: MIDNIGHT, to: DAY[1] })), named = await spa.admin.query(api.services.waiting.fitsNow, { freed });
			if (!named.length) return null;
			const fit = roll.pick(named), row = state.waiting.find(one => one._id === fit.waitingId)!, kind = kinds.get(row.serviceId)!;
			expect(row.goneAt, said(step)).toBeUndefined();
			if (row.staffId) expect(fit.staffId, said(step)).toBe(row.staffId);
			const day = plain(state), team = teams(day, Array.from({ length: row.people }, () => kind), fit.start).find(one => one[0] === fit.staffId);
			expect(team, `${said(step)}: ${row.people} at ${clock(fit.start)}`).toBeDefined();
			const key = newKey();
			await spa.admin.mutation(commands.bookTogether.bookTogether, { key, start: fit.start, waitingId: row._id, people: team!.map(staffId => ({ serviceId: row.serviceId, staffId: staffId as StaffId, guestName: row.guestName, guestPhone: '' })) });
			expect((await read()).waiting.find(one => one._id === row._id), said(step)).toMatchObject({ booked: true });
			return { what: 'fromList', key };
		},
		async guest(state) { return await online(state) ? { what: 'guest' } : null; },
	};
	const ORDER = ['off', 'off', 'twoOff', 'twoOff', 'changeOff', 'takeAway', 'cover', 'cover', 'cover', 'room', 'room', 'room', 'book', 'book', 'move', 'cancel', 'wait', 'fromList', 'guest'];

	/** Bookings that were already there when their therapist's time off was saved over them. */
	let inside = new Set<string>();
	const start = await read();
	for (const row of start.rows.values()) if (isInside(start, row)) inside.add(where(row));
	/** The plain questions. `before`: how it was before the save that is there now, or was taken back. `full`: as many beds as Undo may use again. */
	const look = async (before: State, what: string, step: number, full = 0) => {
		const now = await read(), rows = [...now.rows.values()].filter(live), at_ = `${said(step)} after ${what}`;
		for (const staffId of everybody) {
			const theirs = rows.filter(row => row.staffId === staffId).sort((a, b) => a.start - b.start);
			theirs.forEach((row, i) => { if (i) expect(row.start, `${at_}: two at once at ${clock(row.start)}`).toBeGreaterThanOrEqual(theirs[i - 1].blockedUntil); });
		}
		// Time off is saved over who is there; nobody else gets into it.
		if (['off', 'twoOff', 'changeOff'].includes(what)) for (const row of rows) { if (isInside(now, row) && (before.rows.has(row._id) || row.guestName === 'Beside')) inside.add(where(row)); }
		for (const row of rows) if (isInside(now, row)) expect(inside.has(where(row)), `${at_}: new in time off at ${clock(row.start)}`).toBe(true);
		inside = new Set([...inside].filter(one => rows.some(row => where(row) === one && isInside(now, row))));
		// Only what somebody does with that booking itself moves a guest who asked for their therapist.
		if (['cover', 'room', 'off', 'twoOff', 'changeOff', 'takeAway', 'guest', 'book', 'wait', 'fromList'].includes(what)) {
			for (const row of before.rows.values()) if (live(row) && row.askedStaffId === row.staffId) expect(known(now.rows.get(row._id)!), `${at_}: asked for theirs`).toEqual(known(row));
		}
		// Who came together is together.
		for (const row of before.rows.values()) {
			const group = groupOf(before, row);
			if (row.togetherId && live(row) && group.length > 1) expect(new Set(group.map(one => now.rows.get(one._id)!).filter(live).map(one => one.start)).size, `${at_}: together`).toBeLessThanOrEqual(1);
		}
		if (never && first.beds) for (const moment of cells(DAY[0], DAY[1])) expect(bedsUsed(now, moment), `${at_}: beds at ${clock(moment)}`).toBeLessThanOrEqual(Math.max(first.beds, bedsUsed(before, moment), full));
		// Who needs somebody else, counted a second time.
		const need = rows.filter(row => ['booked', 'arrived'].includes(row.status) && isInside(now, row)).map(row => row._id).sort();
		const { rows: counted, more } = await spa.admin.query(api.services.cover.needsCover, { today: '2026-09-24' });
		expect([counted.map(row => row.appointmentId).sort(), more], at_).toEqual([need, false]);
		count.needed += need.length;
		const list = await spa.admin.query(api.services.waiting.waitingList, { today: DATE });
		expect(list.map(row => row._id).sort(), at_).toEqual(now.waiting.filter(row => row.goneAt === undefined).map(row => row._id).sort());
		return now;
	};
	let last = '';
	const saves: Saved[] = [];
	/** Undo of a save after others: either all it changed is as before it and nothing else moves, or nothing at all does. */
	const undoOld = async (step: number) => {
		const [save] = saves.splice(roll.upTo(saves.length), 1);
		// Sometimes the therapist is back meanwhile, and somebody new is in the place one of them left.
		const left = ['cover', 'room', 'move'].includes(save.what) && roll.chance(0.6) ? [...save.before.rows.values()].find(row => live(row) && row.start >= MIDNIGHT && row.start < DAY[1] && where(row) !== where(save.after.rows.get(row._id)!)) : undefined;
		if (left) {
			for (const off of (await read()).off) if (off.staffId === left.staffId) await spa.admin.mutation(commands.removeTimeOff.removeTimeOff, { timeOffId: off._id });
			if (await online(await read(), { start: left.start, staffId: left.staffId })) count.inPlace++;
		}
		const now = await read(), text = `${said(step)} late Undo of ${save.what}`;
		const undone = await spa.admin.mutation(commands.undoTogether.undoTogether, { key: save.key }).then(() => true, () => false), after = await read();
		count[undone ? 'undoneLate' : 'undoRefusedLate']++;
		if (!undone) { expect(after, text).toEqual(now); return; }
		for (const [id, row] of now.rows) {
			const was = save.before.rows.get(id), then = save.after.rows.get(id);
			if (!then || (was && JSON.stringify(known(was)) === JSON.stringify(known(then)))) expect(after.rows.get(id), text).toEqual(row);
			else if (was) expect(known(after.rows.get(id)!), text).toEqual(known(was));
			else expect(after.rows.get(id)!.status, text).toBe('cancelled');
		}
		const less = (from: string[], those: string[]) => { const rest = [...from]; for (const one of those) { const i = rest.indexOf(one); if (i >= 0) rest.splice(i, 1); } return rest; };
		const [was, then] = [save.before.off.map(plainOff), save.after.off.map(plainOff)];
		expect(after.off.map(plainOff).sort(), text).toEqual([...less(now.off.map(plainOff), less(then, was)), ...less(was, then)].sort());
		for (const one of save.inside) inside.add(one);
		// Time off comes back over the same guests, also over one who was moved to another time with the same therapist since.
		for (const row of after.rows.values()) if (['takeAway', 'changeOff'].includes(save.what) && [...save.inside].some(one => one.startsWith(`${row._id} ${row.staffId} `))) inside.add(where(row));
		await look(now, 'undo', step, Math.max(...cells(DAY[0], DAY[1]).map(moment => bedsUsed(save.before, moment))));
	};
	for (let step = 0; step < steps; step++) {
		// Right after somebody is off, their bookings are mostly given away.
		if (saves.length && roll.chance(0.25)) await undoOld(step);
		const before = await read(), insideBefore = new Set(inside), what: string = ['off', 'twoOff', 'changeOff'].includes(last) && roll.chance(0.7) ? 'cover' : roll.pick(ORDER), done = await STEPS[what](before, step);
		last = what;
		if (!done) continue;
		if ('refused' in done) { count.refused++; await look(before, 'guest', step); continue; }
		count[done.what] = (count[done.what] ?? 0) + 1;
		await look(before, done.what === 'cancelWaits' ? 'cancel' : done.what, step);
		if (!done.key || !roll.chance(what === 'off' ? 0.15 : 0.4)) { if (done.key) saves.push({ what: done.what, key: done.key, before, after: await read(), inside: insideBefore }); continue; }
		const saved = await read(), left = [...before.rows.values()].filter(row => live(row) && row.start >= MIDNIGHT && (where(row) !== where(saved.rows.get(row._id)!) || !live(saved.rows.get(row._id)!)));
		// Somebody books online before Undo is tapped, often right where one of them was, or where the time off was.
		const gone = before.off.find(one => !saved.off.some(other => plainOff(other) === plainOff(one)));
		const place = left.length ? { start: left[0].start, staffId: left[0].staffId } : gone && { start: Math.ceil(gone.start / QUARTER) * QUARTER, staffId: gone.staffId };
		const between = roll.chance(0.4) && await online(saved, roll.chance(0.8) ? place : undefined), now = await read();
		const undone = await spa.admin.mutation(commands.undoTogether.undoTogether, { key: done.key }).then(() => true, () => false);
		if (!undone) {
			// Somebody is in the old place by now: nothing at all is taken back.
			expect([between, await read()], `${said(step)} Undo of ${done.what}`).toEqual([true, now]);
			count.undoRefused++;
			await look(before, done.what === 'cancelWaits' ? 'cancel' : done.what, step);
			continue;
		}
		count.undone++;
		const after = await read();
		for (const [id, row] of before.rows) expect(known(after.rows.get(id)!), `${said(step)} Undo of ${done.what}`).toEqual(known(row));
		const newer = [...after.rows.values()].filter(row => !before.rows.has(row._id) && live(row));
		expect(newer.map(row => row.guestName), `${said(step)} Undo of ${done.what}`).toEqual(between ? ['Online'] : []);
		expect([after.off.map(plainOff).sort(), after.waiting], `${said(step)} Undo of ${done.what}`).toEqual([before.off.map(plainOff).sort(), before.waiting]);
		inside = insideBefore;
		await look(before, 'guest', step);
	}
}

describe('random work on hard days', () => {
	it.each([0, 1, 2, 3])('everybody has one guest at a time, nobody new gets into time off, and Undo gives back what was there (%i)', async part => {
		const count: Record<string, number> = Object.fromEntries(['off', 'twoOff', 'changeOff', 'takeAway', 'cover', 'room', 'book', 'move', 'cancel', 'cancelWaits', 'wait', 'fromList', 'guest', 'online', 'onlineRefused', 'refused', 'undone', 'undoRefused', 'undoneLate', 'undoRefusedLate', 'inPlace', 'needed'].map(name => [name, 0]));
		for (let seed = 1; seed <= 14; seed++) await work(part * 100 + seed, 40, count);
		// Every kind of save came by, each in every part.
		expect(Object.entries(count).filter(([, times]) => times < 1), JSON.stringify(count)).toEqual([]);
	}, 120_000);
});
