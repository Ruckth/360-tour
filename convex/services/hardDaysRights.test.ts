// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { appointment, at, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';
import { seedTestBranch } from '../testing/staff.test-support';

/**
 * Who may do what on a hard day: exactly who may do the same one by one. Each new function is held against the older
 * one it stands next to, so a change of who may move, book or take time off changes both.
 */
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000, commands = api.services.commands;
const NOBODY = /Not authorized|sign in|Unauthenticated|access/i;
let keys = 0;
const newKey = () => `rights-save-${++keys}`;
type Access = Doc<'staffGrants'>['customerAccess'];

async function day() {
	const spa = await emptySpa(), dao = await spa.therapist('Dao'), mali = await spa.therapist('Mali');
	const serviceId = await spa.service('Thai massage', [dao, mali]);
	const book = (staffId: Id<'staff'>, start: string, guestName: string) => appointment(spa.t, { staffId, serviceId, start: at(start), end: at(start) + 60 * MIN, blockedUntil: at(start) + 75 * MIN, guestName, staffNameSnapshot: 'Dao', serviceNameSnapshot: 'Thai massage' });
	const ken = await book(dao, '10:00', 'Ken'), lena = await book(dao, '13:00', 'Lena');
	await spa.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: dao, start: at('09:00'), end: at('12:00'), label: 'Sick' }));
	const person = async (name: string, role: 'manager' | 'cashier', access?: Access, branch?: string) => {
		const email = `${name}@example.com`;
		await spa.t.run(async ctx => { await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role, branchIds: [await seedTestBranch(ctx, branch)], ...(access ? { customerAccess: access } : {}), createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' }); });
		return spa.t.withIdentity({ email, emailVerified: true, tokenIdentifier: email }) as never as typeof spa.admin;
	};
	return { ...spa, dao, mali, serviceId, ken, lena, person };
}
type Day = Awaited<ReturnType<typeof day>>;
/** What each new function is asked, and the older one with the same rights. */
const PAIRS: Record<string, [(s: Day, by: Day['admin']) => Promise<unknown>, (s: Day, by: Day['admin']) => Promise<unknown>]> = {
	'who needs cover, as the calendar': [(s, by) => by.query(api.services.cover.needsCover, { today: DATE }), (s, by) => by.query(api.services.admin.rescheduleOptions, { appointmentId: s.ken, date: DATE })],
	'who can take them over, as the calendar': [(s, by) => by.query(api.services.cover.coverPlan, { from: DATE, to: DATE }), (s, by) => by.query(api.services.admin.rescheduleOptions, { appointmentId: s.ken, date: DATE })],
	'giving them away, as a move': [
		(s, by) => by.mutation(commands.giveToOthers.giveToOthers, { key: newKey(), people: [{ appointmentId: s.ken, expectedRevision: 0, staffId: s.mali }] }),
		(s, by) => by.mutation(commands.moveTogether.moveTogether, { key: newKey(), start: at('14:30'), tellGuest: false, people: [{ appointmentId: s.lena, expectedRevision: 0, staffId: s.mali }] }),
	],
	'ways out of a full day, as the free places': [
		(s, by) => by.query(api.services.places.waysOut, { people: [{ serviceId: s.serviceId }], date: DATE, from: at('09:00'), to: at('21:00'), all: true }),
		(s, by) => by.query(api.services.places.openPlaces, { people: [{ serviceId: s.serviceId }], dates: [DATE] }),
	],
	'a therapist’s day, as the times of a move': [(s, by) => by.query(api.services.admin.dayForMove, { appointmentId: s.ken, staffId: s.mali, date: DATE }), (s, by) => by.query(api.services.admin.rescheduleOptions, { appointmentId: s.ken, date: DATE })],
	'who was asked for, as a booking': [
		(s, by) => by.mutation(commands.setAskedFor.setAskedFor, { appointmentId: s.lena, expectedRevision: 0, staffId: s.dao }),
		(s, by) => by.mutation(commands.bookTogether.bookTogether, { key: newKey(), start: at('16:00'), people: [{ serviceId: s.serviceId, staffId: s.mali, guestName: 'Eve', guestPhone: '' }] }),
	],
};
const ok = (asked: Promise<unknown>) => asked.then(() => 'yes', (error: Error) => NOBODY.test(error.message) ? 'refused' : error.message);

describe('who may, on a hard day', () => {
	it.each(Object.entries(PAIRS))('%s: a manager, one of another branch, one without "Book", a therapist, Checkout only and a stranger', async (_, [now, older]) => {
		const team = async (s: Day) => {
			const therapist = await s.person('therapist', 'cashier', ['care', 'treat']);
			await s.admin.mutation(api.services.intake.setFulfillmentAccount, { staffId: s.mali, email: 'therapist@example.com' });
			return {
				manager: await s.person('manager', 'manager'), elsewhere: await s.person('elsewhere', 'manager', undefined, 'city'), noBook: await s.person('nobook', 'manager', ['money']),
				therapist, checkout: await s.person('checkout', 'cashier'), stranger: s.t.withIdentity({ email: 'nobody@example.com', emailVerified: true, tokenIdentifier: 'nobody' }) as never as Day['admin'],
			};
		};
		const answers = async (ask: typeof now) => {
			const said: Record<string, string> = {};
			for (const who of ['manager', 'elsewhere', 'noBook', 'therapist', 'checkout', 'stranger'] as const) { const s = await day(); said[who] = await ok(ask(s, (await team(s))[who])); }
			return said;
		};
		const said = await answers(now);
		expect(said).toEqual(await answers(older));
		expect(said).toMatchObject({ manager: 'yes', therapist: 'refused', checkout: 'refused', stranger: 'refused' });
	});
	it('a refused person changes nothing', async () => {
		const s = await day(), checkout = await s.person('checkout', 'cashier'), rows = () => s.t.run(async ctx => [await ctx.db.query('appointments').collect(), await ctx.db.query('appointmentSaves').collect(), await ctx.db.query('staffTimeOff').collect()]);
		const before = await rows();
		for (const [ask] of Object.values(PAIRS)) await expect(ask(s, checkout)).rejects.toThrow();
		await expect(checkout.mutation(commands.addTimeOff.addTimeOff, { key: newKey(), staffIds: [s.dao], start: at('00:00'), end: at('12:00'), label: 'Sick' })).rejects.toThrow();
		expect(await rows()).toEqual(before);
	});
});
