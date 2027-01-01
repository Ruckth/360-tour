// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { wasUndone } from '../shared/appointmentWindow';
import { isLateCancel } from '../shared/staffPay/metrics';
import { appointment, at, clock, DATE, emptySpa, insertDay, NOW } from '../testing/spaDb.test-support';
import { bedless, dice, fits, randomDay, teams, type PlainGuest } from '../testing/spaDay.test-support';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { startsIn, teamAt } from '../shared/places';
import { FIRST_PLACES } from '../shared/siteSettings';
import { addDays } from '../shared/dates';
import { insertFixture } from '../testing/completeFixture.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const commands = api.services.commands;
const MINUTE = 60_000;
type StaffId = Id<'staff'>;
type AppointmentId = Id<'appointments'>;
let keys = 0;
const newKey = () => `test-save-${++keys}`;
const guest = { guestName: 'Sample Guest', guestPhone: '+66810000002' };
const SHORT = 'beds needed, you have 2';

async function spaOfFour(rules: Parameters<typeof emptySpa>[0] = {}) {
	const spa = await emptySpa(rules);
	const staff: StaffId[] = [];
	for (const name of ['Dao', 'Mali', 'Nok', 'Ploy']) staff.push(await spa.therapist(name));
	const serviceId = await spa.service('Thai massage', staff), longId = await spa.service('Oil massage', staff, { durationMin: 90 });
	const book = (time: string, people: Record<string, unknown>[], { key = newKey(), by = spa.admin, joins }: { key?: string; by?: typeof spa.admin; joins?: AppointmentId[] } = {}) =>
		by.mutation(commands.bookTogether.bookTogether, { key, start: at(time), ...(joins ? { joins } : {}), people: people.map(person => ({ serviceId, ...guest, ...person })) });
	const move = (time: string, people: { appointmentId: AppointmentId; revision: number; staffId: StaffId }[], { key = newKey(), tellGuest = false, by = spa.admin } = {}) =>
		by.mutation(commands.moveTogether.moveTogether, { key, start: at(time), tellGuest, people: people.map(({ appointmentId, revision, staffId }) => ({ appointmentId, expectedRevision: revision, staffId })) });
	const cancel = (people: { appointmentId: AppointmentId; revision: number }[], { key = newKey(), tellGuest = false, reason = 'Guest unwell' } = {}) =>
		spa.admin.mutation(commands.cancelTogether.cancelTogether, { key, tellGuest, reason, people: people.map(({ appointmentId, revision }) => ({ appointmentId, expectedRevision: revision })) });
	const undo = (key: string, by = spa.admin) => by.mutation(commands.undoTogether.undoTogether, { key });
	const row = (id: AppointmentId) => spa.t.run(async ctx => (await ctx.db.get(id))!);
	const all = () => spa.t.run(ctx => ctx.db.query('appointments').collect());
	const where = async (ids: readonly AppointmentId[]) => (await Promise.all(ids.map(row))).map(one => `${clock(one.start)} ${one.staffNameSnapshot}`);
	return { ...spa, staff, serviceId, longId, book, move, cancel, undo, row, all, where };
}

describe('booking people who come together', () => {
	it('books each their own massage and therapist, as the screen marks them, in the order asked', async () => {
		const spa = await spaOfFour();
		await appointment(spa.t, { staffId: spa.staff[0], serviceId: spa.serviceId, start: at('09:00'), blockedUntil: at('10:15') });
		const people = [{ serviceId: spa.longId }, {}, { guestName: 'Friend' }];
		const booked = await spa.book('14:00', people);
		// Dao has a massage already that day, so the others come first.
		expect(await spa.where(booked.map(one => one.appointmentId))).toEqual(['14:00 Mali', '14:00 Nok', '14:00 Ploy']);
		expect(booked).toMatchObject([{ staffId: spa.staff[1], start: at('14:00'), revision: 0, rule: null }, {}, {}]);
		const rows = await Promise.all(booked.map(one => spa.row(one.appointmentId)));
		expect(rows.map(one => [one.serviceNameSnapshot, one.guestName, one.guestPhone, one.end - one.start, one.source, one.createdBy])).toEqual([
			['Oil massage', 'Sample Guest', guest.guestPhone, 90 * MINUTE, 'admin', 'admin@example.com'],
			['Thai massage', 'Sample Guest', guest.guestPhone, 60 * MINUTE, 'admin', 'admin@example.com'],
			['Thai massage', 'Friend', guest.guestPhone, 60 * MINUTE, 'admin', 'admin@example.com'],
		]);
		expect(booked[0].confirmationCode).toBe(rows[0].confirmationCode);
		// Each has its own bill, as one booked alone.
		expect(await spa.t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(3);
	});
	it('brings the phone, email and language of a guest who was found, and keeps what was typed', async () => {
		const spa = await spaOfFour();
		const { customerId, stayId } = await spa.t.run(async ctx => {
			const customerId = await ctx.db.insert('customers', { name: 'Maya Sample', phone: '+66810000005', email: 'maya@example.com', createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW });
			const propertyId = await ctx.db.insert('properties', { slug: 'hill-villa', name: 'Hill Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
			const stayId = await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Stay Sample', guestPhone: '+4915100000001', guestEmail: 'stay@example.com', guestLocale: 'de', guests: 2, nights: 2, checkIn: DATE, checkOut: addDays(DATE, 2), subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: NOW, confirmationCode: 'STAY-1' });
			await ctx.db.insert('guestStayPreferences', { customerId, messageLanguage: 'fr', revision: 1, updatedAt: NOW, updatedBy: 'guest' });
			return { customerId, stayId };
		});
		const none = { guestPhone: '' };
		const booked = await spa.book('14:00', [
			{ ...none, guestName: 'Stay Sample', bookingId: stayId }, { ...none, guestName: 'Friend', bookingId: stayId },
			{ ...none, guestName: 'Maya Sample', customerId }, { guestName: 'Maya Sample', customerId, guestPhone: '+66810000006' },
		]);
		const rows = await Promise.all(booked.map(one => spa.row(one.appointmentId)));
		expect(rows.map(one => [one.guestPhone, one.guestEmail, one.guestLocale])).toEqual([
			['+4915100000001', 'stay@example.com', 'de'], ['+4915100000001', 'stay@example.com', 'de'], ['+66810000005', 'maya@example.com', 'fr'], ['+66810000006', undefined, undefined],
		]);
		// Somebody added later is told together with those who are there.
		const [later] = await spa.book('16:00', [{ guestName: 'Maya Sample', customerId, ...none }]);
		const [friend] = await spa.book('16:00', [{ guestName: 'Friend', ...none }], { joins: [later.appointmentId] });
		expect((await spa.row(friend.appointmentId)).guestPhone).toBe('+66810000005');
	});
	it('answers the massage’s own question about pressure in the same save, or saves nothing', async () => {
		const spa = await spaOfFour();
		await spa.t.run(ctx => ctx.db.insert('intakeProfileRevisions', { target: `service:${spa.serviceId}`, preferences: { pressure: 'optional' }, effectiveAt: NOW, publishedBy: 'admin@example.com' }));
		const answers = async (id: AppointmentId) => (await spa.admin.query(api.services.intake.appointmentDetails, { appointmentId: id }))?.beforeServiceAnswers;
		const [soft, quiet] = await spa.book('14:00', [{ pressure: 'Gentle' }, {}]);
		expect([await answers(soft.appointmentId), await answers(quiet.appointmentId)]).toEqual([{ pressure: 'Gentle' }, undefined]);
		expect(await spa.admin.query(api.services.intake.bookingFields, { serviceId: spa.serviceId })).toMatchObject({ answers: true });
		await expect(spa.book('16:00', [{ pressure: 'Very hard' }])).rejects.toThrow('Enter a valid answer');
		await expect(spa.book('16:00', [{ serviceId: spa.longId, pressure: 'Gentle' }])).rejects.toThrow('This massage doesn’t ask for the pressure');
		// Their list opens bookings and money, and nothing guests say about their body.
		const email = 'desk@example.com';
		await spa.t.run(async ctx => { await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role: 'manager', branchIds: [await seedTestBranch(ctx)], customerAccess: ['book', 'money', 'openAll'], createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' }); });
		const by = spa.t.withIdentity({ email, emailVerified: true, tokenIdentifier: email });
		expect(await by.query(api.services.intake.bookingFields, { serviceId: spa.serviceId })).toMatchObject({ answers: false });
		await expect(spa.book('16:00', [{ pressure: 'Gentle' }], { by })).rejects.toThrow('Not authorized');
		await spa.book('16:00', [{}], { by });
		expect(await spa.all()).toHaveLength(3);
	});
	it('books all of them or none, and says why', async () => {
		const spa = await spaOfFour();
		const [dao, mali] = spa.staff;
		await appointment(spa.t, { staffId: mali, serviceId: spa.serviceId, start: at('14:00'), blockedUntil: at('15:15') });
		const refusals: [Promise<unknown>, string][] = [
			[spa.book('14:00', [{ staffId: dao }, { staffId: mali }]), 'That time was just taken'],
			[spa.book('14:00', [{}, {}, {}, {}]), 'That time was just taken'],
			[spa.book('10:00', [{ staffId: dao }, { staffId: dao }]), 'Choose a different therapist for each person'],
			[spa.book('10:00', [{}, { expectedPrice: 1 }]), 'The price changed'],
			[spa.book('10:00', [{}, { durationMin: 75 }]), 'no longer offered'],
			[spa.book('20:15', [{ staffId: dao }, { staffId: spa.staff[2] }]), 'Dao’s shift ends at 21:00'],
			[spa.book('10:00', []), 'Choose 1 to 4 people'],
			[spa.book('10:00', [{}, {}, {}, {}, {}]), 'Choose 1 to 4 people'],
			[spa.book('10:07', [{}]), '15-minute'],
		];
		for (const [save, message] of refusals) await expect(save).rejects.toThrow(message);
		expect(await spa.all()).toHaveLength(1);
		expect(await spa.t.run(ctx => ctx.db.query('appointmentSaves').collect())).toEqual([]);
	});
	it('asked again after a lost answer: the same bookings, not new ones; the key serves nothing else', async () => {
		const spa = await spaOfFour();
		const other = await asTestOwner(spa.t, { emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
		const key = newKey(), people = [{}, { serviceId: spa.longId }];
		const first = await spa.book('14:00', people, { key });
		expect(await spa.book('14:00', people, { key })).toEqual(first);
		expect(await spa.all()).toHaveLength(2);
		for (const again of [spa.book('14:15', people, { key }), spa.book('14:00', [people[0]], { key }), spa.book('14:00', people, { key, by: other })]) await expect(again).rejects.toThrow('This was saved already with other details');
		// Two tabs, one key, the same moment: one of the two answers comes from the other's save.
		const same = newKey(), [a, b] = await Promise.all([spa.book('16:00', [{}], { key: same }), spa.book('16:00', [{}], { key: same })]);
		expect(a[0].appointmentId).toBe(b[0].appointmentId);
		expect(await spa.all()).toHaveLength(3);
	});
	it('counts a bed for each: with “Don’t allow” two people get two or nothing, also when somebody saves at the same moment', async () => {
		const spa = await spaOfFour({ beds: 2, whenBedsFull: 'never' });
		const [dao, mali, nok, ploy] = spa.staff;
		await spa.book('12:00', [{}]);
		await expect(spa.book('12:30', [{}, {}])).rejects.toThrow(SHORT);
		const saves = await Promise.allSettled([spa.book('14:00', [{ staffId: dao }, { staffId: mali }]), spa.book('14:00', [{ staffId: nok }, { staffId: ploy }])]);
		expect(saves.map(save => save.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(await spa.all()).toHaveLength(3);
		await spa.setRules({ whenBedsFull: 'warn' });
		await spa.book('14:00', [{ }, { }]);
	});
	it('links the guest who was chosen, with the right that takes, and books nothing without it', async () => {
		const spa = await spaOfFour();
		const customerId = await spa.t.run(ctx => ctx.db.insert('customers', { name: 'Sample Guest', phone: guest.guestPhone, createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW }));
		const key = newKey(), people = [{ customerId }, {}];
		const booked = await spa.book('14:00', people, { key });
		expect(await Promise.all(booked.map(async one => (await spa.row(one.appointmentId)).attendeeId))).toEqual([customerId, undefined]);
		expect(booked.map(one => one.revision)).toEqual([1, 0]);
		expect(await spa.book('14:00', people, { key })).toEqual(booked);
		const goneId = await spa.t.run(async ctx => { const id = await ctx.db.insert('customers', { name: 'Gone', createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW }); await ctx.db.delete(id); return id; });
		await expect(spa.book('16:00', [{}, { customerId: goneId }])).rejects.toThrow();
		expect(await spa.all()).toHaveLength(2);
	});
});

describe('the mark on people who came together', () => {
	const marks = async (spa: Awaited<ReturnType<typeof spaOfFour>>, ids: readonly AppointmentId[]) => (await Promise.all(ids.map(spa.row))).map(one => one.togetherId);
	it('is one random mark for two or more, none for somebody alone, and says nothing about them', async () => {
		const spa = await spaOfFour();
		const pair = await spa.book('14:00', [{}, {}]), other = await spa.book('16:00', [{}, {}]), [alone] = await spa.book('18:00', [{}]);
		const [a, b] = await marks(spa, pair.map(one => one.appointmentId)), [c] = await marks(spa, other.map(one => one.appointmentId));
		expect(a).toMatch(/^[0-9a-f-]{36}$/);
		expect([b === a, c === a, (await spa.row(alone.appointmentId)).togetherId]).toEqual([true, false, undefined]);
		expect(pair.map(one => one.revision)).toEqual([0, 0]);
	});
	it('goes to somebody who is added, and to an older booking that had none; Undo takes back just that', async () => {
		const spa = await spaOfFour();
		const [first] = await spa.book('14:00', [{}]), key = newKey(), joins = [first.appointmentId];
		const [added] = await spa.book('14:00', [{}], { key, joins });
		const [mark, same] = await marks(spa, [first.appointmentId, added.appointmentId]);
		expect(mark).toBeTruthy();
		expect(same).toBe(mark);
		// It is no change of the booking: somebody who has it open can still save.
		expect((await spa.row(first.appointmentId)).revision).toBeUndefined();
		await spa.undo(key);
		expect(await marks(spa, joins)).toEqual([undefined]);
		// Added again, then a third: taking the third back leaves the two together.
		const [again] = await spa.book('14:00', [{}], { joins }), third = newKey();
		await spa.book('14:00', [{}], { key: third, joins: [first.appointmentId, again.appointmentId] });
		await spa.undo(third);
		const [one, two] = await marks(spa, [first.appointmentId, again.appointmentId]);
		expect([Boolean(one), one === two]).toEqual([true, true]);
	});
	it('stays when somebody else joined since, although the first added one is taken back', async () => {
		const spa = await spaOfFour();
		const [first] = await spa.book('14:00', [{}]), key = newKey();
		await spa.book('14:00', [{}], { key, joins: [first.appointmentId] });
		const [third] = await spa.book('14:00', [{}], { joins: [first.appointmentId] });
		await spa.undo(key);
		const [one, two] = await marks(spa, [first.appointmentId, third.appointmentId]);
		expect([Boolean(one), one === two]).toEqual([true, true]);
	});
	it('adds nobody to a booking that moved, went, or is of another group, nor a fifth person', async () => {
		const spa = await spaOfFour();
		const pair = await spa.book('14:00', [{}, {}]), [apart] = await spa.book('14:00', [{}]), more = await spa.book('16:00', [{}, {}]);
		const ids = pair.map(one => one.appointmentId), changed = 'The booking you are adding to was changed';
		await spa.t.run(ctx => ctx.db.patch(apart.appointmentId, { togetherId: 'another' }));
		await expect(spa.book('14:00', [{}], { joins: [ids[0], apart.appointmentId] })).rejects.toThrow(changed);
		await expect(spa.book('14:00', [{}], { joins: [more[0].appointmentId] })).rejects.toThrow(changed);
		await spa.t.run(ctx => ctx.db.patch(apart.appointmentId, { status: 'cancelled' }));
		await expect(spa.book('14:00', [{}], { joins: [apart.appointmentId] })).rejects.toThrow(changed);
		await expect(spa.book('14:00', [{}, {}, {}], { joins: ids })).rejects.toThrow('Choose 1 to 4 people');
	});
});

describe('moving people who came together', () => {
	it('moves them all at once, also into each other’s place, with one history line each', async () => {
		const spa = await spaOfFour();
		const [dao, mali, nok] = spa.staff;
		const booked = await spa.book('14:00', [{ staffId: dao }, { staffId: mali }]), ids = booked.map(one => one.appointmentId);
		const swapped = await spa.move('14:30', [{ ...booked[0], staffId: mali }, { ...booked[1], staffId: dao }]);
		expect(await spa.where(ids)).toEqual(['14:30 Mali', '14:30 Dao']);
		expect(swapped).toMatchObject([{ appointmentId: ids[0], staffId: mali, start: at('14:30'), revision: 1 }, { revision: 1 }]);
		// Only one of them to another therapist: the other is left as it is.
		const one = await spa.move('14:30', [swapped[0], { ...swapped[1], staffId: nok }]);
		expect(await spa.where(ids)).toEqual(['14:30 Mali', '14:30 Nok']);
		expect(one.map(row => row.revision)).toEqual([1, 2]);
		const history = await spa.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', ids[0])).collect());
		expect(history.map(entry => entry.kind)).toEqual(['created', 'rescheduled']);
	});
	it('moves all of them or none, and says why', async () => {
		const spa = await spaOfFour();
		const [dao, mali, nok, ploy] = spa.staff;
		const booked = await spa.book('14:00', [{ staffId: dao }, { staffId: mali }]);
		const [later] = await spa.book('17:00', [{ staffId: nok }]);
		const [goneId] = [await appointment(spa.t, { staffId: ploy, serviceId: spa.serviceId, start: at('14:00'), blockedUntil: at('15:00'), status: 'cancelled' })];
		const refusals: [Promise<unknown>, string][] = [
			[spa.move('17:00', [booked[0], { ...booked[1], staffId: nok }]), 'That time was just taken'],
			[spa.move('15:00', [booked[0], { ...booked[1], staffId: dao }]), 'Choose a different therapist'],
			[spa.move('15:00', [booked[0], { ...booked[0], staffId: mali }]), 'Choose each booking once'],
			[spa.move('15:00', [booked[0], later]), 'Only people who start together move together'],
			[spa.move('14:00', booked), 'Nothing to change'],
			[spa.move('15:00', [booked[0], { ...booked[1], revision: 7 }]), 'changed since you opened it'],
			[spa.move('15:00', [{ appointmentId: goneId, revision: 0, staffId: ploy }]), 'cannot be rescheduled'],
			[spa.move('15:00', []), 'Choose 1 to 4 people'],
			[spa.move('20:30', booked), 'shift ends'],
		];
		for (const [save, message] of refusals) await expect(save).rejects.toThrow(message);
		expect(await spa.where(booked.map(one => one.appointmentId))).toEqual(['14:00 Dao', '14:00 Mali']);
		expect((await spa.all()).filter(one => one.revision)).toEqual([]);
	});
	it('asked again after a lost answer it moves nothing twice', async () => {
		const spa = await spaOfFour();
		const booked = await spa.book('14:00', [{}, {}]), key = newKey();
		const first = await spa.move('15:00', booked, { key });
		expect(await spa.move('15:00', booked, { key })).toEqual(first);
		expect(first.map(one => one.revision)).toEqual([1, 1]);
		await expect(spa.move('15:15', booked, { key })).rejects.toThrow('This was saved already');
	});
	it('needs a bed for each only where they had none, with “Don’t allow”', async () => {
		const spa = await spaOfFour({ beds: 3, whenBedsFull: 'never' });
		const booked = await spa.book('14:00', [{}, {}]);
		await spa.book('15:30', [{}, {}]);
		// Until 15:15 in their own two beds; from 15:30 one of them would have none.
		await spa.move('14:15', booked);
		await expect(spa.move('14:30', booked.map(one => ({ ...one, revision: 1 })))).rejects.toThrow('4 beds needed, you have 3 (15:30 to 15:45)');
	});
});

describe('taking it back right after', () => {
	it('cancels what was booked, all of it, once, and it never counts as a late cancel', async () => {
		const spa = await spaOfFour();
		const key = newKey(), booked = await spa.book('09:00', [{}, {}], { key });
		const undone = await spa.undo(key);
		expect(undone.map(one => one.status)).toEqual(['cancelled', 'cancelled']);
		const rows = await Promise.all(booked.map(one => spa.row(one.appointmentId)));
		expect(rows.map(one => [one.cancelledBy, wasUndone(one)])).toEqual([['admin@example.com', true], ['admin@example.com', true]]);
		expect([isLateCancel(rows[0], 48), isLateCancel({ ...rows[0], undone: undefined }, 48)]).toEqual([false, true]);
		// A second press, or a lost answer: the same, and nothing more in the history.
		expect(await spa.undo(key)).toEqual(undone);
		await spa.book('09:00', [{}, {}, {}, {}]);
	});
	it('is no cancellation of the guest anywhere: the calendar’s lists, the customer’s page, their account, their chat and the stay', async () => {
		const spa = await spaOfFour();
		const { customerId, stayId, sessionId } = await spa.t.run(async ctx => {
			const customerId = await ctx.db.insert('customers', { name: 'Sample Guest', phone: guest.guestPhone, email: 'guest@example.com', emailNormalized: 'guest@example.com', createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW });
			const propertyId = await ctx.db.insert('properties', { slug: 'hill-villa', name: 'Hill Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
			const stayId = await insertFixture(ctx, 'bookings', { propertyId, customerId, guestName: 'Sample Guest', guestPhone: guest.guestPhone, guests: 2, nights: 2, checkIn: DATE, checkOut: addDays(DATE, 2), subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: NOW, confirmationCode: 'STAY-1' });
			const sessionId = await ctx.db.insert('conversations', { channel: 'whatsapp', visitorPhone: guest.guestPhone, createdAt: NOW });
			return { customerId, stayId, sessionId };
		});
		const account = spa.t.withIdentity({ tokenIdentifier: 'https://clerk.test|guest', subject: 'guest', issuer: 'https://clerk.test', email: 'guest@example.com', emailVerified: true });
		await account.mutation(api.pos.guestAccount.claim, {});
		const key = newKey(), [slip] = await spa.book('14:00', [{ customerId, bookingId: stayId }], { key });
		await spa.undo(key);
		const [real] = await spa.book('16:00', [{ customerId, bookingId: stayId }]);
		await spa.admin.mutation(commands.cancelAppointment.cancelAppointment, { appointmentId: real.appointmentId, expectedRevision: real.revision, reason: 'Guest unwell' });
		const search = async (query: string) => (await spa.admin.query(api.services.admin.searchAppointments, { query })).results.map(one => one._id);
		const lists = {
			next: [(await spa.admin.query(api.services.admin.nextAppointment, { from: at('13:00'), includeCancelled: true })).appointment?._id],
			search: await search('Sample Guest'),
			customer: (await spa.admin.query(api.pos.customerHistory.customerTransactions, { customerId, cursor: null, kind: null, today: DATE })).rows.flatMap(one => one.kind === 'visit' ? [one.key] : []),
			stay: (await spa.admin.query(api.bookings.admin.stayAppointments, { bookingId: stayId })).appointments.map(one => one._id),
			chat: (await spa.t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId })).map(one => one.appointmentId),
		};
		for (const [list, ids] of Object.entries(lists)) expect(ids, list).toEqual([real.appointmentId]);
		const mine = await account.query(api.pos.guestAccount.bookings, { today: DATE });
		expect([...mine!.current, ...mine!.past].filter(row => row.kind === 'service')).toHaveLength(1);
		expect((await account.query(api.pos.guestAccount.bookingHistory, { kind: 'service', paginationOpts: { cursor: null, numItems: 10 } })).page).toHaveLength(1);
		// Its own reference still finds it, with its history.
		expect(await search(slip.confirmationCode)).toContain(slip.appointmentId);
	});
	it('puts what was moved back exactly where it was', async () => {
		const spa = await spaOfFour();
		const [dao, mali, nok, ploy] = spa.staff;
		const booked = await spa.book('14:00', [{ staffId: dao }, { staffId: mali }]), ids = booked.map(one => one.appointmentId), key = newKey();
		const plain = ({ revision, ...one }: Doc<'appointments'>) => ({ ...one, revision: typeof revision });
		const before = (await Promise.all(ids.map(spa.row))).map(one => ({ ...plain(one), revision: 'number' }));
		await spa.move('17:30', [{ ...booked[0], staffId: nok }, { ...booked[1], staffId: ploy }], { key });
		const undone = await spa.undo(key);
		expect((await Promise.all(ids.map(spa.row))).map(plain)).toEqual(before);
		expect(undone.map(one => one.revision)).toEqual([2, 2]);
		expect(await spa.undo(key)).toEqual(undone);
	});
	it('is refused when one of them was changed since, too late, or by somebody else', async () => {
		const spa = await spaOfFour();
		const other = await asTestOwner(spa.t, { emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
		const [one, two, three] = [newKey(), newKey(), newKey()];
		const [first, second] = await spa.book('14:00', [{}, {}], { key: one });
		await spa.admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: second.appointmentId, status: 'arrived' });
		await expect(spa.undo(one)).rejects.toThrow('this booking was changed since');
		expect((await spa.row(first.appointmentId)).status).toBe('booked');
		const booked = await spa.book('17:00', [{}], { key: two });
		await expect(spa.undo(two, other)).rejects.toThrow('Too late to undo');
		await expect(spa.undo(newKey())).rejects.toThrow('Too late to undo');
		await spa.move('18:00', booked, { key: three });
		vi.setSystemTime(NOW + 11 * MINUTE);
		await expect(spa.undo(three)).rejects.toThrow('Too late to undo');
	});
	it('is refused when something newer is in the old place: a booking, time off, a break, or the last bed', async () => {
		const spa = await spaOfFour({ beds: 2, whenBedsFull: 'never' });
		const [dao, mali, nok] = spa.staff;
		const away = async () => {
			const booked = await spa.book('14:00', [{ staffId: dao }]), key = newKey();
			await spa.move('17:00', booked, { key });
			return { key, id: booked[0].appointmentId };
		};
		const clear = async ({ id }: { id: AppointmentId }) => spa.t.run(ctx => ctx.db.patch(id, { status: 'cancelled' }));
		const booking = await away();
		const [newer] = await spa.book('14:30', [{ staffId: dao }]);
		await expect(spa.undo(booking.key)).rejects.toThrow('Can’t undo: Dao isn’t free at 14:00 any more.');
		expect(await spa.where([booking.id])).toEqual(['17:00 Dao']);
		await clear({ id: newer.appointmentId });
		await spa.undo(booking.key);
		await clear(booking);
		const off = await away();
		const timeOffId = await spa.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: dao, start: at('14:45'), end: at('15:00'), label: 'Dentist' }));
		await expect(spa.undo(off.key)).rejects.toThrow('Dao isn’t free at 14:00');
		await spa.t.run(ctx => ctx.db.delete(timeOffId));
		await clear(off);
		const break_ = await away();
		await spa.t.run(ctx => ctx.db.insert('staffDays', { staffId: dao, date: DATE, shifts: [{ start: '09:00', end: '21:00' }], breaks: [{ start: '14:00', end: '14:30', label: 'Lunch' }], updatedAt: NOW }));
		await expect(spa.undo(break_.key)).rejects.toThrow('Dao isn’t free at 14:00');
		await spa.t.run(async ctx => { for (const day of await ctx.db.query('staffDays').collect()) await ctx.db.delete(day._id); });
		await clear(break_);
		const bed = await away();
		await spa.book('14:00', [{ staffId: mali }, { staffId: nok }]);
		await expect(spa.undo(bed.key)).rejects.toThrow('Can’t undo: the beds are full at 14:00 now.');
		await spa.setRules({ whenBedsFull: 'warn' });
		await spa.undo(bed.key);
	});
	it('goes back to a place that broke a rule already before, when nothing newer is there', async () => {
		const spa = await spaOfFour({ beds: 1, whenBedsFull: 'warn' });
		const [dao, mali] = spa.staff;
		// Off the grid, past the end of the shift, and one bed too few: an older save, or a guest's.
		const id = await appointment(spa.t, { staffId: dao, serviceId: spa.serviceId, start: at('20:10'), end: at('21:10'), blockedUntil: at('21:25'), staffNameSnapshot: 'Dao' });
		await appointment(spa.t, { staffId: mali, serviceId: spa.serviceId, start: at('20:00'), blockedUntil: at('21:00') });
		await spa.setRules({ whenBedsFull: 'never' });
		const key = newKey();
		await spa.move('12:00', [{ appointmentId: id, revision: 0, staffId: dao }], { key });
		await spa.undo(key);
		expect(await spa.where([id])).toEqual(['20:10 Dao']);
	});
	it('cancels people together for one reason, keeps what was paid, and Undo makes them what they were', async () => {
		const spa = await spaOfFour(), key = newKey();
		const booked = await spa.book('14:00', [{}, {}]), ids = booked.map(one => one.appointmentId);
		await spa.admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: ids[1], status: 'arrived' });
		await spa.t.run(ctx => ctx.db.patch(ids[0], { paymentStatus: 'paid', amountPaid: 100, paidAt: NOW }));
		// `statusStep` undoes one tap at one revision, so like the revision it doesn't come back.
		const plain = ({ revision, ...one }: Doc<'appointments'>) => ({ ...one, statusStep: undefined, revision: typeof revision });
		const before = (await Promise.all(ids.map(spa.row))).map(one => ({ ...plain(one), revision: 'number' }));
		const people = [booked[0], { ...booked[1], revision: 1 }];
		const cancelled = await spa.cancel(people, { key });
		expect(cancelled.map(one => one.status)).toEqual(['cancelled', 'cancelled']);
		expect(await Promise.all(ids.map(spa.row))).toMatchObject([
			{ cancelledBy: 'admin@example.com', cancellationReason: 'Guest unwell', paymentStatus: 'paid', amountPaid: 100 }, { cancellationReason: 'Guest unwell' },
		]);
		// A lost answer: asked again it is the same one.
		expect(await spa.cancel(people, { key })).toEqual(cancelled);
		expect((await spa.undo(key)).map(one => one.status)).toEqual(['booked', 'arrived']);
		expect((await Promise.all(ids.map(spa.row))).map(plain)).toEqual(before);
		expect((await spa.undo(key)).map(one => one.revision)).toEqual([2, 3]);
		// Checkout finds the one that isn't paid again, on one bill.
		const orderId = await spa.admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId: ids[1] });
		const lines = await spa.t.run(ctx => ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', ids[1])).collect());
		expect(lines).toHaveLength(1);
		expect(orderId).toBeTruthy();
	});
	it('books a cancelled one again and keeps the tie, but not one that still stands', async () => {
		const spa = await spaOfFour(), [first] = await spa.book('14:00', [{}]);
		await expect(spa.book('16:00', [{ rebookedFromId: first.appointmentId }])).rejects.toThrow('Only cancelled or no-show appointments can be booked again');
		await spa.cancel([first]);
		const [again] = await spa.book('16:00', [{ rebookedFromId: first.appointmentId }]);
		expect(await spa.row(again.appointmentId)).toMatchObject({ status: 'booked', rebookedFromId: first.appointmentId });
	});
	it('cancels all or none, and leaves alone what somebody changed', async () => {
		const spa = await spaOfFour(), booked = await spa.book('14:00', [{ guestName: 'Maya' }, { guestName: 'Friend' }]);
		await expect(spa.cancel([booked[0], booked[0]])).rejects.toThrow('Choose each booking once');
		await expect(spa.cancel([booked[0], { ...booked[1], revision: 4 }])).rejects.toThrow('changed since you opened it');
		await expect(spa.cancel([])).rejects.toThrow('Choose 1 to 4 people');
		for (const status of ['arrived', 'in_service'] as const) await spa.admin.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: booked[1].appointmentId, status });
		await expect(spa.cancel([booked[0], { ...booked[1], revision: 2 }])).rejects.toThrow('Friend can’t be cancelled any more');
		expect((await spa.row(booked[0].appointmentId)).status).toBe('booked');
	});
	it('gives a cancelled one back only while its place is free, nothing was changed and a bed is there', async () => {
		const spa = await spaOfFour({ beds: 1, whenBedsFull: 'never' }), [dao, mali] = spa.staff;
		const gone = async () => {
			const booked = await spa.book('14:00', [{ staffId: dao }]), key = newKey();
			await spa.cancel(booked, { key });
			return key;
		};
		const taken = await gone(), [newer] = await spa.book('14:30', [{ staffId: dao }]);
		await expect(spa.undo(taken)).rejects.toThrow('Can’t undo: Dao isn’t free at 14:00 any more.');
		await spa.cancel([newer]);
		await spa.undo(taken);
		await spa.t.run(async ctx => { for (const row of await ctx.db.query('appointments').collect()) await ctx.db.patch(row._id, { status: 'cancelled' }); });
		const bed = await gone();
		await spa.book('14:00', [{ staffId: mali }]);
		await expect(spa.undo(bed)).rejects.toThrow('Can’t undo: the beds are full at 14:00 now.');
	});
	it('gives none back to a stay that was cancelled since, and one to a stay that was cancelled before', async () => {
		const spa = await spaOfFour(), stayId = await spa.t.run(async ctx => insertFixture(ctx, 'bookings', {
			propertyId: await ctx.db.insert('properties', { slug: 'hill-villa', name: 'Hill Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }), guestName: 'Sample Guest', guestPhone: guest.guestPhone, guests: 2, nights: 2, checkIn: DATE, checkOut: addDays(DATE, 2),
			subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: NOW, confirmationCode: 'STAY-1',
		}));
		const stay = (more: Partial<Doc<'bookings'>>) => spa.t.run(ctx => ctx.db.patch(stayId, more));
		const [first] = await spa.book('14:00', [{ bookingId: stayId }]), key = newKey();
		await spa.cancel([first], { key });
		vi.setSystemTime(Date.now() + MINUTE);
		await stay({ status: 'cancelled', cancelledAt: Date.now() });
		await expect(spa.undo(key)).rejects.toThrow('the stay was cancelled since');
		expect((await spa.row(first.appointmentId)).status).toBe('cancelled');
		await stay({ cancelledAt: NOW - MINUTE });
		await spa.undo(key);
		expect((await spa.row(first.appointmentId)).status).toBe('booked');
	});
	it('counts a real cancellation, whatever reason somebody typed', async () => {
		const spa = await spaOfFour(), key = newKey(), [slip] = await spa.book('09:00', [{}], { key });
		await spa.undo(key);
		const words = (await spa.row(slip.appointmentId)).cancellationReason, [real] = await spa.book('11:00', [{ guestName: 'Real Guest' }]);
		await spa.cancel([real], { reason: words });
		const row = await spa.row(real.appointmentId);
		expect([row.cancellationReason, isLateCancel(row, 48)]).toEqual([words, true]);
		expect((await spa.admin.query(api.services.admin.searchAppointments, { query: 'Real Guest' })).results).toHaveLength(1);
	});
	it('forgets a save after an hour', async () => {
		const spa = await spaOfFour();
		await spa.book('14:00', [{}]);
		vi.setSystemTime(NOW + 50 * MINUTE);
		await spa.book('16:00', [{}]);
		vi.setSystemTime(NOW + 61 * MINUTE);
		expect(await spa.t.mutation(internal.services.maintenance.cleanAppointmentSaves, {})).toBe(1);
		expect(await spa.t.run(ctx => ctx.db.query('appointmentSaves').collect())).toHaveLength(1);
	});
});

describe('the bill of a cancelled massage that is taken back', () => {
	const till = api.pos.commands;
	async function billed(more: Record<string, unknown> = {}) {
		const spa = await spaOfFour(), addOnId = await spa.t.run(ctx => ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: 200, currency: 'THB', durationMin: 0, categories: [], serviceIds: [spa.serviceId], status: 'active', createdAt: NOW, updatedAt: NOW }));
		const [one, two] = await spa.book('14:00', [{ guestName: 'Maya', ...more }, { guestName: 'Friend', addOnIds: [addOnId], ...more }]);
		const { orderId } = await spa.admin.mutation(till.openOrderForLink.openOrderForLink, { appointmentId: one.appointmentId }) as { orderId: Id<'orders'> };
		if ((await spa.t.run(ctx => ctx.db.query('orderLines').collect())).length < 3) await spa.admin.mutation(till.attach.attach, { orderId, appointmentId: two.appointmentId });
		const bill = () => spa.t.run(async ctx => {
			const { total, due, itemCount, hasItems, appointmentId, bookingId, customerId } = (await ctx.db.get(orderId))!;
			const rows = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect()).map(({ kind, name, detail, unitPrice, catalogUnitPrice, discount, priceOverride, appointmentId, addOnAppointmentId, serviceAddOnId, serviceId, staffId, startAt, durationMin }) => ({ kind, name, detail, unitPrice, catalogUnitPrice, discount, priceOverride, appointmentId, addOnAppointmentId, serviceAddOnId, serviceId, staffId, startAt, durationMin }));
			return { total, due, itemCount, hasItems, appointmentId, bookingId, customerId, rows: rows.sort((a, b) => a.name.localeCompare(b.name) || (a.appointmentId ?? '').localeCompare(b.appointmentId ?? '')) };
		});
		const line = (id: AppointmentId) => spa.t.run(async ctx => (await ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', id)).first())!);
		return { ...spa, one, two, orderId, bill, line };
	}
	it('is what it was: the row, its add-on and what the till had changed', async () => {
		const spa = await billed(), key = newKey();
		await spa.admin.mutation(till.updateLine.updateLine, { lineId: (await spa.line(spa.two.appointmentId))._id, discount: { type: 'percent', value: 10 } });
		await spa.admin.mutation(till.overrideLinePrice.overrideLinePrice, { lineId: (await spa.line(spa.one.appointmentId))._id, price: 700, note: 'Agreed on the phone' });
		const before = await spa.bill();
		expect(before.rows).toHaveLength(3);
		await spa.cancel([spa.two], { key });
		expect((await spa.bill()).rows).toHaveLength(1);
		expect(await spa.undo(key)).toMatchObject([{ status: 'booked', offBill: false }]);
		expect(await spa.bill()).toEqual(before);
		// Asked again, not put on twice.
		await spa.undo(key);
		expect(await spa.bill()).toEqual(before);
		const both = newKey();
		await spa.cancel([{ ...spa.one }, { ...spa.two, revision: 2 }], { key: both });
		expect(await spa.bill()).toMatchObject({ rows: [], total: 0, appointmentId: spa.one.appointmentId });
		await spa.undo(both);
		expect(await spa.bill()).toEqual(before);
	});
	it('stays as it is by now, and the answer says so: paid meanwhile, or another guest’s', async () => {
		const water = { kind: 'extra' as const, name: 'Water', unitPrice: 20, catalogUnitPrice: 20, currency: 'THB', qty: 1, createdAt: NOW };
		for (const change of ['paid', 'payer', 'next guest'] as const) {
			const spa = await billed(), key = newKey(), gone = change === 'next guest' ? [spa.one, spa.two] : [spa.two];
			await spa.cancel(gone, { key });
			await spa.t.run(async ctx => {
				if (change === 'next guest') await ctx.db.insert('orderLines', { orderId: spa.orderId, ...water });
				else await ctx.db.patch(spa.orderId, change === 'paid' ? { status: 'paid' } : { customerId: await ctx.db.insert('customers', { name: 'Other', createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW }) });
			});
			const before = await spa.bill(), answer = gone.map(() => ({ status: 'booked', offBill: true }));
			expect(await spa.undo(key), change).toMatchObject(answer);
			expect(await spa.bill(), change).toEqual(before);
			expect(await spa.undo(key), change).toMatchObject(answer);
		}
	});
	it('is on it again although somebody else’s row was there all along, and one was added since', async () => {
		const spa = await billed(), key = newKey(), before = await spa.bill();
		await spa.cancel([spa.two], { key });
		await spa.admin.mutation(till.addItem.addItem, { orderId: spa.orderId, item: { kind: 'extra', name: 'Water', price: 20 } });
		expect(await spa.undo(key)).toMatchObject([{ offBill: false }]);
		expect((await spa.bill()).total).toBe(before.total + 20);
	});
	it('is no question for a massage that was on none', async () => {
		const spa = await spaOfFour(), key = newKey(), [one] = await spa.book('14:00', [{}]);
		await spa.cancel([one], { key });
		expect(await spa.undo(key)).toMatchObject([{ offBill: false }]);
		expect(await spa.t.run(ctx => ctx.db.query('orderLines').collect())).toEqual([]);
	});
});

describe('random work on days made up at random', () => {
	const DAY: [number, number] = [at('00:00'), at('00:00') + 1440 * MINUTE];
	it('saves every place that is offered and no other; nobody overlaps, people stay together, Undo gives back what was there', async () => {
		const count = { booked: 0, moved: 0, cancelled: 0, undone: 0, refused: 0, groups: 0 };
		for (let seed = 1; seed <= 40; seed++) {
			const roll = dice(seed * 911), spa = await emptySpa();
			const { day, bedServiceId } = await insertDay(spa.t, roll, randomDay(roll, DAY[0], roll.pick([0, 0, 2, 3, 4])));
			const everybody = day.people.map(person => person.id as StaffId), never = roll.chance(0.5);
			await spa.setRules({ beds: day.beds, whenBedsFull: never ? 'never' : 'warn', firstPlace: roll.pick(FIRST_PLACES) });
			await spa.t.run(ctx => ctx.db.patch(bedServiceId, { status: 'active', staffIds: everybody }));
			const kinds: { serviceId: Id<'services'>; guest: PlainGuest }[] = [];
			for (const [i, durationMin] of [45, 60, 90].entries()) {
				const usesBed = i !== 1, can = everybody.filter(() => roll.chance(0.85));
				kinds.push({ serviceId: await spa.service(`Massage ${durationMin}`, can, { durationMin, bufferMin: 15, usesBed }), guest: { ms: (durationMin + 15) * MINUTE, can, bed: usesBed } });
			}
			/** Groups made here: always the same start. */
			const groups: AppointmentId[][] = [];
			const rows = async () => new Map((await spa.t.run(ctx => ctx.db.query('appointments').collect())).map(row => [row._id, row]));
			for (let step = 0; step < 8; step++) {
				const before = await rows(), key = newKey();
				const moving = groups.length && roll.chance(0.5) ? roll.pick(groups) : null;
				const chosen = Array.from({ length: roll.pick([1, 1, 2, 2, 3]) }, () => roll.pick(kinds));
				if (moving && roll.chance(0.25)) {
					await spa.admin.mutation(commands.cancelTogether.cancelTogether, { key, tellGuest: false, people: moving.map(appointmentId => ({ appointmentId, expectedRevision: before.get(appointmentId)!.revision ?? 0 })) });
					count.cancelled++;
					const known = (row: Doc<'appointments'>) => ({ ...row, revision: 0 });
					if (roll.chance(0.6)) {
						await spa.admin.mutation(commands.undoTogether.undoTogether, { key });
						for (const [id, row] of await rows()) expect(known(row)).toEqual(known(before.get(id)!));
					} else {
						groups.splice(groups.indexOf(moving), 1);
						day.bookings = day.bookings.filter(row => !moving.includes(row.id as AppointmentId));
					}
					continue;
				}
				const without: string[] = moving ?? [];
				const guests = moving ? moving.map((id): PlainGuest => {
					const row = before.get(id)!, kind = kinds.find(one => one.serviceId === row.serviceId)!;
					return { ...kind.guest, can: [...new Set([...kind.guest.can, row.staffId])] };
				}) : chosen.map(one => one.guest);
				const asked = await spa.admin.query(api.services.places.openPlaces, { people: moving ? moving.map(appointmentId => ({ appointmentId })) : chosen.map(({ serviceId }) => ({ serviceId })), dates: [DATE] });
				if (asked.problem !== null) continue;
				const [today] = asked.days, starts = startsIn(today.therapists.flatMap(one => one.open));
				const save = (start: number, team: StaffId[]) => moving
					? spa.admin.mutation(commands.moveTogether.moveTogether, { key, start, tellGuest: false, people: moving.map((appointmentId, i) => ({ appointmentId, expectedRevision: before.get(appointmentId)!.revision ?? 0, staffId: team[i] })) })
					: spa.admin.mutation(commands.bookTogether.bookTogether, { key, start, people: chosen.map(({ serviceId }, i) => ({ serviceId, staffId: team[i], ...guest })) });
				if (roll.chance(0.3) || !starts.length) {
					// Somewhere that is not offered: refused, and nothing is touched.
					const start = DAY[0] + 15 * MINUTE * roll.upTo(96), team = guests.map(() => roll.pick(everybody));
					const free = teams(day, guests, start, without).some(one => one.join() === team.join()) && !(never && bedless(day, guests, start, without).length);
					if (free) continue;
					await expect(save(start, team), `day ${seed} step ${step} ${clock(start)}`).rejects.toThrow();
					expect(await rows()).toEqual(before);
					count.refused++;
					continue;
				}
				const start = roll.pick(starts), tapped = roll.pick(today.therapists.filter(one => one.open.some(range => range.first <= start && start <= range.last)));
				const team = teamAt(asked.people, today.therapists, start, asked.choosing, tapped.id)!.staffIds;
				if (moving && moving.every((id, i) => before.get(id)!.start === start && before.get(id)!.staffId === team[i])) continue;
				const saved = await save(start, team);
				expect(saved.map(one => [one.start, one.staffId]), `day ${seed} step ${step}`).toEqual(team.map(staffId => [start, staffId]));
				count[moving ? 'moved' : 'booked']++;
				if (team.length > 1) count.groups++;
				if (roll.chance(0.4)) {
					await spa.admin.mutation(commands.undoTogether.undoTogether, { key });
					count.undone++;
					const after = await rows(), known = (row: Doc<'appointments'>) => ({ ...row, revision: 0 });
					for (const [id, row] of before) expect(known(after.get(id)!)).toEqual(known(row));
					expect([...after.values()].filter(row => !before.has(row._id)).every(row => row.status === 'cancelled')).toBe(true);
				} else if (!moving) groups.push(saved.map(one => one.appointmentId));
				// The day as it is now, for the plain rule, which must find everybody where nobody else is.
				const now = await rows();
				for (const group of groups) {
					day.bookings = day.bookings.filter(row => !group.includes(row.id as AppointmentId));
					for (const id of group) {
						const row = now.get(id)!, kind = kinds.find(one => one.serviceId === row.serviceId)!;
						expect(fits(day, row.staffId, row.start, row.blockedUntil - row.start), `${row.staffNameSnapshot} ${clock(row.start)} on day ${seed}`).toBe(true);
						day.bookings.push({ id, who: row.staffId, from: row.start, to: row.blockedUntil, bed: kind.guest.bed });
					}
					expect(new Set(group.map(id => now.get(id)!.start)).size).toBe(1);
				}
			}
		}
		expect(count.booked > 60 && count.moved > 30 && count.cancelled > 15 && count.undone > 40 && count.refused > 30 && count.groups > 40, JSON.stringify(count)).toBe(true);
	}, 120_000);
});
