// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { oneMove, type Movable } from '../shared/giveAway';
import { fitsAt, type Person, type Therapist } from '../shared/places';
import type { Range } from '../shared/schedule';
import { appointment, at, clock, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';
import { dice } from '../testing/spaDay.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000, commands = api.services.commands;
let keys = 0;
const newKey = () => `room-save-${++keys}`;
const guest = { guestName: 'Maya', guestPhone: '+66810000002' };
type StaffId = Id<'staff'>;

/** Only Mali gives the oil massage; Mali and Dao give the Thai massage. Anna is with Mali at 14:00. */
async function full() {
	const it = await emptySpa(), dao = await it.therapist('Dao'), mali = await it.therapist('Mali');
	const thai = await it.service('Thai massage', [dao, mali]), oil = await it.service('Oil massage', [mali], { durationMin: 90, options: [{ durationMin: 60, price: 900 }, { durationMin: 90, price: 1200 }] } as never);
	const nameOf = (id?: string | null) => id === dao ? 'Dao' : id === mali ? 'Mali' : null;
	const book = (staffId: StaffId, start: string, guestName: string, extra: Partial<Doc<'appointments'>> = {}) => appointment(it.t, { staffId, serviceId: thai, start: at(start), end: at(start) + 60 * MIN, blockedUntil: at(start) + 75 * MIN, guestName, staffNameSnapshot: nameOf(staffId)!, serviceNameSnapshot: 'Thai massage', ...extra });
	const ways = (people: Record<string, unknown>[], near?: string, all = false, wish = { from: 0, to: 24 }) => it.admin.query(api.services.places.waysOut, { people: people as never, date: DATE, near: near ? at(near) : undefined, all, ...wish });
	const all = () => it.t.run(async ctx => (await ctx.db.query('appointments').collect()).sort((a, b) => a.start - b.start || (a.guestName < b.guestName ? -1 : 1)).map(row => `${clock(row.start)} ${row.guestName} ${row.staffNameSnapshot} ${row.status}`));
	const undo = (key: string) => it.admin.mutation(commands.undoTogether.undoTogether, { key });
	const said = (room: Awaited<ReturnType<typeof ways>>['room']) => room && `${room.guestName} ${nameOf(room.from)} to ${nameOf(room.to)}, then ${clock(room.start)} with ${room.staffIds.map(nameOf).join(' and ')}`;
	return { ...it, dao, mali, thai, oil, nameOf, book, ways, all, undo, said };
}
const roomOf = (room: { appointmentId: Id<'appointments'>; revision: number; to: StaffId }) => ({ appointmentId: room.appointmentId, expectedRevision: room.revision, staffId: room.to });

describe('one other booking makes room', () => {
	it('is found for the wanted time, done in the one save, and both are taken back with one Undo', async () => {
		const s = await full();
		await s.book(s.mali, '14:00', 'Anna');
		const before = await s.all(), { room, shorter, next } = await s.ways([{ serviceId: s.oil, durationMin: 90 }], '14:00');
		expect([s.said(room), shorter, next]).toEqual(['Anna Mali to Dao, then 14:00 with Mali', null, null]);
		const key = newKey(), args = { key, start: room!.start, people: [{ ...guest, serviceId: s.oil, durationMin: 90, staffId: room!.staffIds[0] }], makeRoom: roomOf(room!) };
		const booked = await s.admin.mutation(commands.bookTogether.bookTogether, args);
		expect(booked).toHaveLength(1);
		// Sent again after a lost answer.
		expect(await s.admin.mutation(commands.bookTogether.bookTogether, args)).toEqual(booked);
		expect(await s.all()).toEqual(['14:00 Anna Dao booked', '14:00 Maya Mali booked']);
		await s.undo(key);
		expect(await s.all()).toEqual(['14:00 Anna Mali booked', '14:00 Maya Mali cancelled']);
		expect(before).toEqual(['14:00 Anna Mali booked']);
	});
	it('also for a booking that moves, even into the place the other one goes to', async () => {
		const s = await full();
		const anna = await s.book(s.mali, '14:00', 'Anna'), ben = await s.book(s.dao, '14:00', 'Ben');
		const key = newKey(), before = await s.all();
		await s.admin.mutation(commands.moveTogether.moveTogether, { key, start: at('14:00'), tellGuest: false, people: [{ appointmentId: ben, expectedRevision: 0, staffId: s.mali }], makeRoom: { appointmentId: anna, expectedRevision: 0, staffId: s.dao } });
		expect(await s.all()).toEqual(['14:00 Anna Dao booked', '14:00 Ben Mali booked']);
		await s.undo(key);
		expect(await s.all()).toEqual(before);
	});
	it('never somebody who asked for their therapist, is paying online, has come, or is in time off; nor two bookings', async () => {
		const wants = [{ serviceId: 'oil' }];
		const tries: [string, (s: Awaited<ReturnType<typeof full>>) => Promise<unknown>][] = [
			['asked', s => s.book(s.mali, '14:00', 'Anna', { askedStaffId: s.mali })],
			['paying', s => s.book(s.mali, '14:00', 'Anna', { stripeCheckoutExpiresAt: NOW + 20 * MIN, stripeCheckoutSessionId: 'cs_1' })],
			['started', s => s.book(s.mali, '14:00', 'Anna', { status: 'in_service' })],
			['away', async s => { await s.book(s.mali, '14:00', 'Anna'); await s.admin.mutation(commands.addTimeOff.addTimeOff, { key: 'make-room-off-1', staffIds: [s.mali], start: at('13:00'), end: at('17:00'), label: 'Time off' }); }],
			['two in the way', async s => { await s.book(s.mali, '13:45', 'Anna', { end: at('14:15'), blockedUntil: at('14:15') }); await s.book(s.mali, '14:30', 'Ben'); }],
			['the other is busy', async s => { await s.book(s.mali, '14:00', 'Anna'); await s.book(s.dao, '14:30', 'Ben'); }],
		];
		for (const [what, make] of tries) {
			const s = await full();
			await make(s);
			expect((await s.ways(wants.map(() => ({ serviceId: s.oil, durationMin: 90 })), '14:00')).room, what).toBeNull();
		}
	});
	it('is refused, and nothing is saved, once something changed or when it isn’t in the way', async () => {
		const s = await full(), people = [{ ...guest, serviceId: s.oil, durationMin: 90, staffId: s.mali }];
		const anna = await s.book(s.mali, '14:00', 'Anna', { revision: 3 }), late = await s.book(s.mali, '19:00', 'Late'), paying = await s.book(s.mali, '16:30', 'Pays', { askedStaffId: s.mali });
		const save = (makeRoom: object, start = '14:00') => s.admin.mutation(commands.bookTogether.bookTogether, { key: newKey(), start: at(start), people, makeRoom: makeRoom as never });
		const before = await s.all();
		await expect(save({ appointmentId: anna, expectedRevision: 2, staffId: s.dao })).rejects.toThrow('changed');
		await expect(save({ appointmentId: late, expectedRevision: 0, staffId: s.dao })).rejects.toThrow('just taken');
		await expect(save({ appointmentId: late, expectedRevision: 0, staffId: s.dao }, '10:00')).rejects.toThrow('can’t make room here');
		await expect(save({ appointmentId: paying, expectedRevision: 0, staffId: s.dao }, '16:30')).rejects.toThrow('asked for their therapist');
		await expect(save({ appointmentId: anna, expectedRevision: 3, staffId: s.mali })).rejects.toThrow('can’t make room here');
		await s.book(s.dao, '14:30', 'Online', { source: 'web' });
		await expect(save({ appointmentId: anna, expectedRevision: 3, staffId: s.dao })).rejects.toThrow('just taken');
		expect((await s.all()).filter(row => !row.includes('Online'))).toEqual(before);
		// Who books but may not move anything there can’t either.
		const other = s.t.withIdentity({ email: 'nobody@example.com', emailVerified: true, tokenIdentifier: 'nobody' });
		await expect(other.mutation(commands.bookTogether.bookTogether, { key: newKey(), start: at('14:00'), people, makeRoom: { appointmentId: anna, expectedRevision: 3, staffId: s.dao } })).rejects.toThrow();
		await expect(other.query(api.services.places.waysOut, { people: [{ serviceId: s.oil }], date: DATE, from: 0, to: 24, all: true })).rejects.toThrow();
	});
	it('finds one whenever there is one, and only ones that are, on 400 days made up at random', () => {
		let found = 0, none = 0;
		for (let seed = 1; seed <= 400; seed++) {
			const roll = dice(seed * 733), ids = ['a', 'b', 'c', 'd'], LONG = 16;
			/** Who has what from when to when, in quarter hours. */
			const taken: { who: string; from: number; to: number; can: string[] }[] = [];
			for (let i = 0; i < 9; i++) {
				const who = roll.pick(ids), from = roll.upTo(LONG - 3), to = from + roll.pick([2, 3, 4]);
				if (to <= LONG && taken.every(one => one.who !== who || one.to <= from || one.from >= to)) taken.push({ who, from, to, can: ids.filter(id => id !== who && roll.chance(0.6)) });
			}
			const freeOf = (id: string, without = -1, extra?: { from: number; to: number }): Range[] => {
				const free: Range[] = [];
				for (let q = 0; q < LONG; q++) {
					if (taken.some((one, i) => i !== without && one.who === id && one.from <= q && q < one.to) || (extra && extra.from <= q && q < extra.to)) continue;
					const last = free[free.length - 1];
					if (last?.[1] === q) last[1] = q + 1; else free.push([q, q + 1]);
				}
				return free;
			};
			const day = ids.map((id): Therapist => ({ id, name: id, massages: 0, free: freeOf(id) }));
			const people: Person[] = Array.from({ length: roll.pick([1, 1, 2]) }, () => ({ occupyMs: roll.pick([3, 4]), can: ids.filter(() => roll.chance(0.6)) }));
			const starts = Array.from({ length: LONG }, (_, i) => i), others = taken.map(({ who, from, to, can }, i): Movable => ({ key: String(i), from: who, start: from, occupyMs: to - from, can, frees: [[from, to]] }));
			// Every way, by hand: this one goes there, then everybody has somebody else.
			const teams = (start: number, free: (id: string) => Range[]) => {
				const able = people.map(person => ids.filter(id => person.can.includes(id) && fitsAt({ free: free(id) }, start, person.occupyMs)));
				return able.length === 1 ? able[0].length > 0 : able[0].some(a => able[1].some(b => a !== b));
			};
			const plain = starts.find(start => !teams(start, id => freeOf(id)) && taken.some((one, i) => one.can.some(to => fitsAt({ free: freeOf(to) }, one.from, one.to - one.from) && teams(start, id => freeOf(id, i, id === to ? one : undefined)))));
			const room = oneMove(people, day, others, starts.filter(start => !teams(start, id => freeOf(id))), { rule: 'soonest', shortestMs: 2 });
			expect(room?.start, `day ${seed}`).toBe(plain);
			if (!room) { none++; continue; }
			found++;
			const one = taken[Number(room.key)], after = (id: string) => freeOf(id, Number(room.key), id === room.to ? one : undefined);
			expect(one.can).toContain(room.to);
			expect(fitsAt({ free: freeOf(room.to) }, one.from, one.to - one.from) && new Set(room.staffIds).size === people.length && room.staffIds.every((id, i) => people[i].can.includes(id) && fitsAt({ free: after(id) }, room.start, people[i].occupyMs)), `day ${seed}`).toBe(true);
		}
		expect(found > 60 && none > 60, JSON.stringify({ found, none })).toBe(true);
	});
});

describe('the other ways out of a full day', () => {
	it('a shorter length with its price, and the next day with places, at the time of day that was wanted', async () => {
		const s = await full();
		// Mali’s whole day, but for 75 minutes at 11:00.
		await s.book(s.mali, '09:00', 'Early', { end: at('11:00'), blockedUntil: at('11:00'), askedStaffId: s.mali });
		await s.book(s.mali, '12:15', 'Long', { end: at('21:00'), blockedUntil: at('21:00'), askedStaffId: s.mali });
		const ways = await s.ways([{ serviceId: s.oil, durationMin: 90 }], undefined, true);
		expect(ways).toMatchObject({ room: null, shorter: { durationMin: 60, price: 900, left: 1 }, next: { date: '2026-09-26' } });
		expect((await s.ways([{ serviceId: s.oil, durationMin: 90 }], undefined, true, { from: 15, to: 24 })).shorter).toBeNull();
		// Nobody works for two weeks: no next day.
		await s.admin.mutation(commands.addTimeOff.addTimeOff, { staffIds: [s.mali], start: at('00:00', '2026-09-26'), end: at('00:00', '2026-10-26'), label: 'Leave' });
		expect((await s.ways([{ serviceId: s.oil, durationMin: 90 }], undefined, true)).next).toBeNull();
	});
	it('a booking becomes shorter and moves in one save, at the price that was shown, and Undo gives its length and price back', async () => {
		const s = await full(), maya = await s.book(s.mali, '14:00', 'Maya', { serviceId: s.oil, serviceNameSnapshot: 'Oil massage', end: at('15:30'), blockedUntil: at('15:45'), serviceDurationMin: 90, price: 1200, amountPaid: 0 });
		const row = () => s.t.run(async ctx => (await ctx.db.get(maya))!), before = await row();
		const move = (key: string, shorter: { durationMin: number; price: number }, start = '16:00', expectedRevision = 0) => s.admin.mutation(commands.moveTogether.moveTogether, { key, start: at(start), tellGuest: false, people: [{ appointmentId: maya, expectedRevision, staffId: s.mali, shorter }] });
		await expect(move(newKey(), { durationMin: 60, price: 800 })).rejects.toThrow('The price changed');
		await expect(move(newKey(), { durationMin: 90, price: 1200 })).rejects.toThrow('Choose a shorter length');
		const key = newKey();
		await move(key, { durationMin: 60, price: 900 });
		expect(await row()).toMatchObject({ start: at('16:00'), end: at('17:00'), blockedUntil: at('17:15'), serviceDurationMin: 60, price: 900, revision: 1 });
		await s.undo(key);
		const known = (one: Doc<'appointments'>) => ({ ...one, revision: undefined, holdExpiresAt: undefined });
		expect(known(await row())).toEqual(known(before));
		// At its own time too.
		await move(newKey(), { durationMin: 60, price: 900 }, '14:00', 2);
		expect(await row()).toMatchObject({ start: at('14:00'), end: at('15:00'), price: 900 });
		await s.t.run(ctx => ctx.db.patch(maya, { paymentStatus: 'paid', amountPaid: 900 }));
		await expect(move(newKey(), { durationMin: 45, price: 1 }, '16:00', 3)).rejects.toThrow();
	});
});
