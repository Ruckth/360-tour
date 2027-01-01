// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { addDays } from '../shared/dates';
import { insertFixture } from '../testing/completeFixture.test-support';
import { appointment, at, clock, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';
import { seedTestBranch } from '../testing/staff.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000, commands = api.services.commands, waiting = api.services.waiting;
let keys = 0;
const newKey = () => `wait-save-${++keys}`;
type StaffId = Id<'staff'>;

/** Mali and Dao give Thai massage, only Mali the oil massage. */
async function spa() {
	const it = await emptySpa(), dao = await it.therapist('Dao'), mali = await it.therapist('Mali');
	const thai = await it.service('Thai massage', [dao, mali]), oil = await it.service('Oil massage', [mali], { durationMin: 90 });
	const nameOf = (id?: string | null) => id === dao ? 'Dao' : id === mali ? 'Mali' : null;
	const book = (staffId: StaffId, start: string, guestName: string, extra: Partial<Doc<'appointments'>> = {}) => appointment(it.t, { staffId, serviceId: thai, start: at(start), end: at(start) + 60 * MIN, blockedUntil: at(start) + 75 * MIN, guestName, staffNameSnapshot: nameOf(staffId)!, serviceNameSnapshot: 'Thai massage', serviceDurationMin: 60, ...extra });
	const wait = async (guestName: string, more: Partial<Parameters<typeof keep>[0]> = {}) => { const key = newKey(); await keep({ key, guestName, serviceId: thai, durationMin: 60, people: 1, date: DATE, ...more }); return key; };
	const keep = (args: { key: string; guestName: string; guestPhone?: string; customerId?: Id<'customers'>; bookingId?: Id<'bookings'>; serviceId: Id<'services'>; durationMin: number; people: number; date: string; time?: 'before12' | 'after12' | 'after15' | 'after17'; staffId?: StaffId; notes?: string }, by = it.admin) => by.mutation(waiting.keepOnList, args);
	const list = (today = DATE, by = it.admin) => by.query(waiting.waitingList, { today });
	const names = async (today = DATE) => (await list(today)).map(row => row.guestName);
	const fits = async (...freed: [StaffId, string, string][]) => (await it.admin.query(waiting.fitsNow, { freed: freed.map(([staffId, from, to]) => ({ staffId, from: at(from), to: at(to) })) })).map(one => `${one.guestName} ${clock(one.start)} ${nameOf(one.staffId)}`);
	const undo = (key: string) => it.admin.mutation(commands.undoTogether.undoTogether, { key });
	const all = () => it.t.run(async ctx => (await ctx.db.query('appointments').collect()).sort((a, b) => a.start - b.start).map(row => `${clock(row.start)} ${row.guestName} ${row.staffNameSnapshot} ${row.status}`));
	return { ...it, dao, mali, thai, oil, nameOf, book, wait, keep, list, names, fits, undo, all };
}
/** The account Mali reads her own massages with. */
async function therapist(s: Awaited<ReturnType<typeof spa>>) {
	const person = await other(s.t, 'cashier', { access: ['care', 'treat'] });
	await s.admin.mutation(api.services.intake.setFulfillmentAccount, { staffId: s.mali, email: 'cashier-care-treat@example.com' });
	return person;
}
/** Somebody else of the team, of this branch or another. */
async function other(t: Awaited<ReturnType<typeof spa>>['t'], role: 'manager' | 'cashier', { branch, access }: { branch?: string; access?: Doc<'staffGrants'>['customerAccess'] } = {}) {
	const email = `${[role, branch, ...access ?? []].filter(Boolean).join('-')}@example.com`;
	await t.run(async ctx => {
		await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role, branchIds: [await seedTestBranch(ctx, branch)], ...(access ? { customerAccess: access } : {}), createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' });
	});
	return t.withIdentity({ email, emailVerified: true, tokenIdentifier: email });
}

describe('the waiting list', () => {
	it('keeps somebody until they are booked from it, and gives them back with Undo', async () => {
		const s = await spa(), key = await s.wait('Anna', { guestPhone: '+66810000021', time: 'after12', staffId: s.mali, people: 2, notes: 'Any oil' });
		const [row] = await s.list();
		expect(row).toMatchObject({ guestName: 'Anna', phone: '+66810000021', service: 'Thai massage', minutes: 60, people: 2, date: DATE, time: 'after12', staffId: s.mali, notes: 'Any oil', createdBy: 'admin@example.com', createdAt: NOW, mayBook: true, offered: true });
		// The same save once more after a lost answer keeps one.
		await s.keep({ key, guestName: 'Anna', guestPhone: '+66810000021', serviceId: s.thai, durationMin: 60, people: 2, date: DATE, time: 'after12', staffId: s.mali, notes: 'Any oil' });
		expect(await s.names()).toEqual(['Anna']);
		const book = { key: newKey(), start: at('14:00'), people: [{ guestName: 'Anna', guestPhone: '+66810000021', serviceId: s.thai, staffId: s.mali, askedStaffId: s.mali }], waitingId: row._id };
		const [booked] = await s.admin.mutation(commands.bookTogether.bookTogether, book);
		expect(await s.names()).toEqual([]);
		expect(await s.admin.mutation(commands.bookTogether.bookTogether, book)).toMatchObject([{ appointmentId: booked.appointmentId }]);
		// A colleague who had the list open can't book the same guest again.
		await expect(s.admin.mutation(commands.bookTogether.bookTogether, { ...book, key: newKey(), start: at('16:00') })).rejects.toThrow('booked from the waiting list already');
		await expect(s.undo(key)).rejects.toThrow('was booked from the waiting list since');
		await s.undo(book.key);
		expect([await s.names(), await s.all()]).toEqual([['Anna'], ['14:00 Anna Mali cancelled']]);
		// A refused booking takes nobody off.
		await s.book(s.mali, '14:00', 'Online');
		await expect(s.admin.mutation(commands.bookTogether.bookTogether, { ...book, key: newKey() })).rejects.toThrow('just taken');
		expect(await s.names()).toEqual(['Anna']);
		const off = newKey();
		await s.admin.mutation(waiting.takeOffList, { key: off, waitingId: row._id });
		expect(await s.names()).toEqual([]);
		await s.undo(off);
		await s.undo(off);
		expect(await s.names()).toEqual(['Anna']);
		await s.undo(key);
		expect([await s.names(), await s.t.run(ctx => ctx.db.query('spaWaiting').collect())]).toEqual([[], []]);
	});
	it('takes them off with a booking from the form with every field as well, and Undo gives them back', async () => {
		const s = await spa();
		await s.wait('Anna', { staffId: s.mali });
		const [{ _id: waitingId }] = await s.list(), undoKey = newKey();
		const form = { undoKey, guestName: 'Anna', guestPhone: '', serviceId: s.thai, staffId: s.mali, askedStaffId: s.mali, start: at('14:00'), waitingId };
		const booked = await s.admin.mutation(commands.createAppointment.createAppointment, form);
		expect([await s.names(), await s.all()]).toEqual([[], ['14:00 Anna Mali booked']]);
		expect((await s.admin.mutation(commands.createAppointment.createAppointment, form)).appointmentId).toBe(booked.appointmentId);
		await expect(s.admin.mutation(commands.createAppointment.createAppointment, { ...form, undoKey: newKey(), start: at('16:00') })).rejects.toThrow('booked from the waiting list already');
		await s.undo(undoKey);
		expect([await s.names(), await s.all()]).toEqual([['Anna'], ['14:00 Anna Mali cancelled']]);
	});
	it('refuses what could never be booked, and a day that has passed', async () => {
		const s = await spa(), tries: [object, string][] = [
			[{ guestName: '  ' }, 'needs a name'], [{ people: 5 }, 'Choose 1 to 4'], [{ people: 0 }, 'Choose 1 to 4'], [{ date: addDays(DATE, -2) }, 'This day has passed'], [{ date: '2026-02-31' }, 'YYYY-MM-DD'],
			[{ durationMin: 45 }, 'no longer offered'], [{ serviceId: s.oil, durationMin: 90, staffId: s.dao }, "Dao doesn't perform Oil massage"], [{ notes: 'x'.repeat(2001) }, 'at most 2000'],
		];
		for (const [more, says] of tries) await expect(s.wait('Anna', more), says).rejects.toThrow(says);
		expect(await s.t.run(ctx => ctx.db.query('spaWaiting').collect())).toEqual([]);
	});
	it('drops out of view once the day has passed, also over the end of the year, and is deleted after 30 days', async () => {
		vi.setSystemTime(at('20:00', '2026-12-30'));
		const s = await spa(), eve = '2026-12-31', newYear = '2027-01-01';
		for (const [name, date] of [['Anna', eve], ['Ben', newYear], ['Cleo', '2027-01-02']]) await s.wait(name, { date });
		expect(await s.names('2026-12-30')).toEqual(['Anna', 'Ben', 'Cleo']);
		expect(await s.names(eve)).toEqual(['Anna', 'Ben', 'Cleo']);
		expect(await s.names(newYear)).toEqual(['Ben', 'Cleo']);
		await expect(s.wait('Late', { date: '2026-12-29' })).rejects.toThrow('This day has passed');
		const clean = async (date: string) => { vi.setSystemTime(at('03:30', date)); await s.t.mutation(internal.services.maintenance.cleanWaiting, {}); return (await s.t.run(ctx => ctx.db.query('spaWaiting').collect())).map(row => row.guestName); };
		expect(await clean('2027-01-30')).toEqual(['Anna', 'Ben', 'Cleo']);
		expect(await clean('2027-01-31')).toEqual(['Ben', 'Cleo']);
		await s.wait('Dan', { date: '2027-03-01' });
		const dan = (await s.list('2027-01-31')).find(row => row.guestName === 'Dan')!;
		await s.admin.mutation(waiting.takeOffList, { key: newKey(), waitingId: dan._id });
		// Off the list, and deleted the next night: until then there is Undo.
		expect([await s.names('2027-01-31'), await clean('2027-01-31'), await clean('2027-02-01')]).toEqual([[], ['Ben', 'Cleo', 'Dan'], ['Cleo']]);
	});
});

describe('who fits now', () => {
	it('names who waits longest first, at the time that came free', async () => {
		const s = await spa();
		await s.wait('Anna', { guestPhone: '1' });
		vi.advanceTimersByTime(1000);
		await s.wait('Ben');
		await s.wait('Another day', { date: addDays(DATE, 1) });
		// Everybody full until Mali's 14:00 is cancelled.
		for (const start of ['09:00', '10:15', '11:30', '12:45', '14:00', '15:15', '16:30', '17:45']) for (const who of [s.dao, s.mali]) await s.book(who, start, `${start} guest`);
		for (const who of [s.dao, s.mali]) await s.book(who, '19:00', 'Long', { end: at('21:00'), blockedUntil: at('21:00') });
		expect(await s.fits([s.mali, '14:00', '15:15'])).toEqual([]);
		const gone = (await s.t.run(ctx => ctx.db.query('appointments').collect())).find(row => row.staffId === s.mali && row.start === at('14:00'))!;
		await s.admin.mutation(commands.cancelTogether.cancelTogether, { key: newKey(), tellGuest: false, people: [{ appointmentId: gone._id, expectedRevision: 0 }] });
		expect(await s.fits([s.mali, '14:00', '15:15'])).toEqual(['Anna 14:00 Mali', 'Ben 14:00 Mali']);
	});
	it('keeps to the time of day, the therapist, the massage, all of the people, and the beds', async () => {
		const s = await spa();
		await s.wait('Evening', { time: 'after17' });
		await s.wait('For Dao', { staffId: s.dao });
		await s.wait('Oil', { serviceId: s.oil, durationMin: 90 });
		expect(await s.fits([s.mali, '14:00', '15:15'])).toEqual(['Oil 14:00 Mali']);
		expect(await s.fits([s.dao, '14:00', '15:15'])).toEqual(['For Dao 14:00 Dao']);
		expect(await s.fits([s.mali, '16:30', '17:45'])).toEqual(['Evening 17:00 Mali', 'Oil 16:30 Mali']);
		await s.t.run(async ctx => { for (const row of await ctx.db.query('spaWaiting').collect()) await ctx.db.delete(row._id); });
		await s.wait('Two', { people: 2 });
		expect(await s.fits([s.mali, '14:00', '15:15'])).toEqual(['Two 14:00 Mali']);
		await s.book(s.dao, '14:30', 'Busy');
		// Dao is free again at 15:45, when Mali's time has gone to others; before, both end by 14:30.
		expect(await s.fits([s.mali, '14:00', '15:15'])).toEqual(['Two 13:15 Mali']);
		await s.setRules({ beds: 1, whenBedsFull: 'warn' });
		expect(await s.fits([s.mali, '14:00', '15:15'])).toEqual([]);
	});
	it('looks at every day of leave that is taken away, and at nothing that is over', async () => {
		const s = await spa(), later = addDays(DATE, 2);
		await s.wait('Later', { date: later });
		vi.advanceTimersByTime(1000);
		await s.wait('Today');
		vi.setSystemTime(at('12:10'));
		expect(await s.admin.query(waiting.fitsNow, { freed: [{ staffId: s.mali, from: at('00:00'), to: at('00:00', addDays(DATE, 3)) }] })).toMatchObject([{ guestName: 'Later', start: at('09:00', later) }, { guestName: 'Today', start: at('12:15') }]);
		vi.setSystemTime(at('20:30'));
		expect(await s.fits([s.mali, '09:00', '20:30'])).toEqual([]);
	});
});

describe('instead of a booking', () => {
	it('cancels and keeps them on the list in one save, and Undo takes both back', async () => {
		const s = await spa(), anna = await s.book(s.mali, '14:00', 'Anna', { askedStaffId: s.mali, notes: 'Quiet room', guestPhone: '+66810000022' }), ben = await s.book(s.dao, '14:00', 'Ben');
		const before = await s.t.run(ctx => Promise.all([ctx.db.get(anna), ctx.db.get(ben)])), key = newKey();
		const args = { key, tellGuest: false, waits: { time: 'after15' as const }, people: [anna, ben].map(appointmentId => ({ appointmentId, expectedRevision: 0 })) };
		await s.admin.mutation(commands.cancelTogether.cancelTogether, args);
		await s.admin.mutation(commands.cancelTogether.cancelTogether, args);
		expect(await s.list()).toMatchObject([{ guestName: 'Anna', people: 2, time: 'after15', staffId: s.mali, notes: 'Quiet room', phone: '+66810000022', date: DATE }]);
		await s.undo(key);
		expect(await s.names()).toEqual([]);
		const after = await s.t.run(ctx => Promise.all([ctx.db.get(anna), ctx.db.get(ben)]));
		expect(after.map(row => ({ ...row, revision: undefined }))).toEqual(before.map(row => ({ ...row, revision: undefined })));
	});
	it('forgets the therapist they asked for while that one is away', async () => {
		const s = await spa(), anna = await s.book(s.mali, '14:00', 'Anna', { askedStaffId: s.mali });
		await s.admin.mutation(commands.addTimeOff.addTimeOff, { key: 'waiting-off-1', staffIds: [s.mali], start: at('00:00'), end: at('00:00') + 1440 * MIN, label: 'Time off' });
		await s.admin.mutation(commands.cancelTogether.cancelTogether, { key: newKey(), tellGuest: false, waits: {}, people: [{ appointmentId: anna, expectedRevision: 0 }] });
		const [row] = await s.list();
		expect([row.guestName, row.staffId, row.time]).toEqual(['Anna', undefined, undefined]);
	});
});

describe('who may', () => {
	it('is refused for a therapist, somebody with Checkout only, a stranger, and sees and saves nothing at another branch', async () => {
		const s = await spa(), key = await s.wait('Anna', { guestPhone: '+66810000021' }), [{ _id: waitingId }] = await s.list();
		const args = { key: newKey(), guestName: 'Eve', serviceId: s.thai, durationMin: 60, people: 1, date: DATE };
		const people = [await therapist(s), await other(s.t, 'cashier'), s.t.withIdentity({ email: 'nobody@example.com', emailVerified: true, tokenIdentifier: 'nobody' })];
		for (const person of people) {
			await expect(s.list(DATE, person as never)).rejects.toThrow();
			await expect(person.query(waiting.fitsNow, { freed: [] })).rejects.toThrow();
			await expect(person.query(api.services.guests.waitingGuest, { waitingId })).rejects.toThrow();
			await expect(person.mutation(waiting.keepOnList, args)).rejects.toThrow();
			await expect(person.mutation(waiting.takeOffList, { key: newKey(), waitingId })).rejects.toThrow();
		}
		const away = await other(s.t, 'manager', { branch: 'city' });
		expect([await s.list(DATE, away as never), await away.query(waiting.fitsNow, { freed: [{ staffId: s.mali, from: at('09:00'), to: at('12:00') }] }), await away.query(api.services.guests.waitingGuest, { waitingId })]).toEqual([[], [], null]);
		await expect(away.mutation(waiting.keepOnList, { ...args, key: newKey() })).rejects.toThrow('Not authorized');
		await expect(away.mutation(waiting.takeOffList, { key: newKey(), waitingId })).rejects.toThrow('Not authorized');
		await expect(away.mutation(commands.undoTogether.undoTogether, { key })).rejects.toThrow();
		expect(await s.names()).toEqual(['Anna']);
	});
	it('shows the phone and the note only to somebody who may see them on a booking of that day', async () => {
		const s = await spa();
		await s.wait('Anna', { guestPhone: '+66810000021', notes: 'Knee' });
		vi.setSystemTime(at('08:00'));
		await s.wait('Later', { guestPhone: '+66810000023', notes: 'Back', date: addDays(DATE, 1) });
		const noBook = await other(s.t, 'manager', { access: ['money'] }), today = await other(s.t, 'manager', { access: ['book', 'money'] });
		await expect(s.list(DATE, noBook as never)).rejects.toThrow();
		const seen = (await s.list(DATE, today as never)).map(({ guestName, phone, notes, mayBook }) => ({ guestName, phone, notes, mayBook }));
		expect(seen).toEqual([{ guestName: 'Anna', phone: '+66810000021', notes: 'Knee', mayBook: true }, { guestName: 'Later', phone: undefined, notes: undefined, mayBook: false }]);
		const [, later] = await s.list();
		expect(await today.query(api.services.guests.waitingGuest, { waitingId: later._id })).toBeNull();
	});
});

describe('whose it is', () => {
	const customer = (s: Awaited<ReturnType<typeof spa>>, name: string, more: Partial<Doc<'customers'>> = {}) => s.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW, ...more, ...(more.phone ? { phoneDigits: more.phone.replace(/\D/g, ''), phoneLast4: more.phone.slice(-4) } : {}) }));
	it('goes into the bar as they would be found there: a guest with a profile, one of a stay, and one who was typed', async () => {
		const s = await spa(), anna = await customer(s, 'Anna', { phone: '+66810000031' });
		const villa = await s.t.run(ctx => ctx.db.insert('properties', { slug: 'villa-1', name: 'Villa 1', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
		const stay = await s.t.run(ctx => insertFixture(ctx, 'bookings', { propertyId: villa, guestName: 'Ben', guestPhone: '+66810000032', guests: 2, nights: 2, checkIn: DATE, checkOut: addDays(DATE, 2), subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: NOW, confirmationCode: 'STAY-1' }));
		await s.wait('Anna', { customerId: anna });
		await s.wait('Ben', { bookingId: stay });
		await s.wait('Cleo', { guestPhone: '+66810000033' });
		const rows = await s.list(), guest = (i: number) => s.admin.query(api.services.guests.waitingGuest, { waitingId: rows[i]._id });
		expect(rows.map(row => row.phone)).toEqual(['+66810000031', '+66810000032', '+66810000033']);
		expect(await guest(0)).toMatchObject({ name: 'Anna', customerId: anna, stay: null, phone: '', contact: { kind: 'phone', last4: '0031' } });
		expect(await guest(1)).toMatchObject({ name: 'Ben', customerId: null, stay: { bookingId: stay, villaName: 'Villa 1', checkIn: DATE } });
		expect(await guest(2)).toMatchObject({ name: 'Cleo', customerId: null, stay: null, phone: '+66810000033' });
		await s.t.run(ctx => ctx.db.patch(stay, { status: 'cancelled' }));
		expect(await guest(1)).toMatchObject({ stay: null });
	});
	it('is the kept customer’s after two profiles were put together', async () => {
		const s = await spa(), old = await customer(s, 'Anna S', { phone: '+66810000031' }), kept = await customer(s, 'Anna Sample', { phone: '+66810000041' });
		await s.wait('Anna S', { customerId: old });
		await s.admin.mutation(api.pos.customers.mergeCustomers, { sourceId: old, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: 'merge-anna-1' });
		const [row] = await s.list();
		expect(row).toMatchObject({ guestName: 'Anna S', phone: '+66810000041' });
		const found = await s.admin.query(api.services.guests.waitingGuest, { waitingId: row._id });
		expect(found).toMatchObject({ customerId: kept });
		// Booked for the kept one, which a merged profile would be refused for.
		const [booked] = await s.admin.mutation(commands.bookTogether.bookTogether, { key: newKey(), start: at('14:00'), waitingId: row._id, people: [{ guestName: 'Anna S', guestPhone: '', serviceId: s.thai, staffId: s.mali, customerId: found!.customerId! }] });
		expect(await s.t.run(ctx => ctx.db.get(booked.appointmentId))).toMatchObject({ attendeeId: kept, guestPhone: '+66810000041' });
	});
	it('leaves the list while somebody is being erased', async () => {
		const s = await spa(), anna = await customer(s, 'Anna');
		await s.wait('Anna', { customerId: anna });
		const [{ _id }] = await s.list();
		await s.t.run(ctx => ctx.db.patch(anna, { erasingAt: NOW }));
		expect([await s.names(), await s.admin.query(api.services.guests.waitingGuest, { waitingId: _id })]).toEqual([[], null]);
		// Nor is anybody told to book them when time comes free.
		expect(await s.fits([s.mali, '09:00', '12:00'])).toEqual([]);
		await expect(s.wait('Anna', { customerId: anna })).rejects.toThrow();
	});
});

describe('the therapist somebody asked for', () => {
	it('is kept from the bar, survives a move and a correction takes it off; an old booking says nothing', async () => {
		const s = await spa(), key = newKey();
		const [{ appointmentId }] = await s.admin.mutation(commands.bookTogether.bookTogether, { key, start: at('14:00'), people: [{ guestName: 'Anna', guestPhone: '', serviceId: s.thai, staffId: s.mali, askedStaffId: s.mali }] });
		const now = () => s.t.run(ctx => ctx.db.get(appointmentId));
		await s.admin.mutation(commands.moveTogether.moveTogether, { key: newKey(), start: at('15:00'), tellGuest: false, people: [{ appointmentId, expectedRevision: 0, staffId: s.dao }] });
		expect(await now()).toMatchObject({ staffId: s.dao, askedStaffId: s.mali, revision: 1 });
		const ask = (expectedRevision: number, staffId: StaffId | null, by = s.admin) => by.mutation(commands.setAskedFor.setAskedFor, { appointmentId, expectedRevision, staffId });
		await expect(ask(0, null)).rejects.toThrow('changed');
		await expect(ask(1, null, await other(s.t, 'cashier') as never)).rejects.toThrow();
		await expect(ask(1, null, await therapist(s) as never)).rejects.toThrow();
		await ask(1, null);
		expect((await now())!.askedStaffId).toBeUndefined();
		await ask(2, s.dao);
		expect(await now()).toMatchObject({ askedStaffId: s.dao, staffId: s.dao, start: at('15:00') });
		const { page } = await s.admin.query(api.services.admin.listAppointmentHistoryPage, { appointmentId, paginationOpts: { numItems: 10, cursor: null } });
		expect(page.flatMap(entry => entry.changes).filter(change => change.field === 'askedFor')).toMatchObject([{ from: null, to: 'Dao' }, { from: 'Mali', to: null }]);
		const old = await s.book(s.mali, '18:00', 'Old');
		expect((await s.t.run(ctx => ctx.db.get(old)))!.askedStaffId).toBeUndefined();
	});
});
