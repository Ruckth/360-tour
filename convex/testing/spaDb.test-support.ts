import { convexTest, type TestConvex } from 'convex-test';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import type { BookingRules } from '../shared/siteSettings';
import { resortDateTime, resortLocalParts } from '../shared/time';
import { insertFixture } from './completeFixture.test-support';
import type { Dice, PlainDay } from './spaDay.test-support';
import { asTestOwner } from './staff.test-support';

/** A spa in the test database, for the rules about places and beds. */
export const DATE = '2026-09-25';
export const NOW = Date.parse('2026-09-24T07:00:00+07:00');
export const at = (time: string, date = DATE) => resortDateTime(date, time);
export const clock = (instant: number) => resortLocalParts(instant).time;
const WEEK = [0, 1, 2, 3, 4, 5, 6];
const modules = import.meta.glob('../**/*.ts');
type T = TestConvex<typeof schema>;

export async function emptySpa(rules?: Partial<BookingRules>) {
	const t = convexTest({ schema, modules, transactionLimits: {} });
	const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
	const setRules = (bookingRules: Partial<BookingRules>) => admin.mutation(api.settings.settings.update, { bookingRules });
	if (rules) await setRules(rules);
	const therapist = (name: string, start = '09:00', end = '21:00') => t.run(ctx => ctx.db.insert('staff', {
		name, role: 'Therapist', color: '#abc', status: 'active', breaks: [], createdAt: NOW, updatedAt: NOW, workingHours: WEEK.map(weekday => ({ weekday, start, end })),
	}));
	const service = (name: string, staffIds: Id<'staff'>[], extra: Partial<Doc<'services'>> = {}) => t.run(ctx => ctx.db.insert('services', {
		slug: name.toLowerCase().replaceAll(' ', '-'), name, description: 'Sample', category: 'Spa', durationMin: 60, bufferMin: 15, price: 150_000, currency: 'THB', status: 'active', createdAt: NOW, updatedAt: NOW, staffIds, ...extra,
	}));
	return { t, admin, setRules, therapist, service };
}

type Row = Partial<Doc<'appointments'>> & Pick<Doc<'appointments'>, 'staffId' | 'serviceId' | 'start' | 'blockedUntil'>;
let code = 0;
/** An appointment as an older save, or a guest, could have left it. */
export const appointment = (t: T, row: Row) => t.run(ctx => insertFixture(ctx, 'appointments', {
	end: row.blockedUntil, guestName: 'Sample Guest', guestPhone: '+66810000001', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 150_000, currency: 'THB',
	confirmationCode: `SVC-T${++code}`, accessToken: `token-${code}`, createdAt: NOW, ...row,
}));

/**
 * Puts a day made up at random in the database, and answers it with the database's own ids. Between its
 * bookings lie rows that hold nobody: cancelled ones, no-shows and unpaid holds that ran out.
 */
export async function insertDay(t: T, roll: Dice, day: PlainDay): Promise<{ day: PlainDay; bedServiceId: Id<'services'>; floorServiceId: Id<'services'> }> {
	const ids = new Map<string, string>();
	return await t.run(async ctx => {
		for (const person of day.people) {
			const [from, to] = person.works[0].map(clock) as [string, string];
			const hours = { start: from, end: to === '00:00' ? '24:00' : to };
			const staffId = await ctx.db.insert('staff', { name: person.name, role: 'Therapist', color: '#abc', status: 'active', breaks: [], createdAt: NOW, updatedAt: NOW, workingHours: WEEK.map(weekday => ({ weekday, ...hours })) });
			if (person.works.length === 2) await ctx.db.insert('staffDays', { staffId, date: DATE, shifts: [], breaks: [], updatedAt: NOW });
			for (const [start, end] of person.off) await ctx.db.insert('staffTimeOff', { staffId, start, end, label: 'Off' });
			ids.set(person.id, staffId);
		}
		const service = { description: '', category: 'Spa', price: 100, currency: 'THB', status: 'archived' as const, createdAt: NOW, updatedAt: NOW, staffIds: [], durationMin: 60, bufferMin: 0 };
		const bedServiceId = await ctx.db.insert('services', { ...service, slug: 'old-bed', name: 'On a bed' });
		const floorServiceId = await ctx.db.insert('services', { ...service, slug: 'old-floor', name: 'In a chair', usesBed: false });
		const put = async (who: string, from: number, to: number, bed: boolean, extra: Partial<Doc<'appointments'>> = {}) => insertFixture(ctx, 'appointments', {
			staffId: ids.get(who) as Id<'staff'>, serviceId: bed ? bedServiceId : floorServiceId, start: from, blockedUntil: to, end: roll.chance(0.5) ? to : to - 5 * 60_000,
			guestName: 'Sample Guest', guestPhone: '', source: 'admin', status: roll.pick(['booked', 'booked', 'arrived', 'in_service', 'completed'] as const), paymentStatus: 'unpaid', price: 100, currency: 'THB',
			confirmationCode: `SVC-R${++code}`, accessToken: `random-${code}`, createdAt: NOW, ...extra,
		});
		const bookings = [];
		for (const row of day.bookings) bookings.push({ ...row, who: ids.get(row.who)!, id: await put(row.who, row.from, row.to, row.bed) });
		for (let i = 0; i < 4; i++) {
			const from = at('10:00') + 15 * 60_000 * roll.upTo(30);
			await put(roll.pick(day.people).id, from, from + 90 * 60_000, true, { status: roll.pick(['cancelled', 'no_show'] as const) });
		}
		return { day: { ...day, people: day.people.map(person => ({ ...person, id: ids.get(person.id)! })), bookings }, bedServiceId, floorServiceId };
	});
}
