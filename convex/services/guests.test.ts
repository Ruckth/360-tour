// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { resolveCommerceSettings } from '../commerce/model';
import { termsOf } from '../pos/private/paymentCommerce';
import { addDays } from '../shared/dates';
import { insertFixture } from '../testing/completeFixture.test-support';
import { appointment, at, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';
import { seedTestBranch } from '../testing/staff.test-support';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const YESTERDAY = addDays(DATE, -2);
const MINUTE = 60_000;

async function resort() {
	const spa = await emptySpa();
	const staffId = await spa.therapist('Mali'), serviceId = await spa.service('Thai massage', [staffId]), oilId = await spa.service('Oil massage', [staffId]);
	const branchId = await spa.t.run(ctx => seedTestBranch(ctx));
	const villa = (name: string) => spa.t.run(ctx => ctx.db.insert('properties', { slug: name.toLowerCase().replaceAll(' ', '-'), name, tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
	const customer = (name: string, more: Partial<Doc<'customers'>> = {}) => spa.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW, ...more, ...(more.phone ? { phoneDigits: more.phone.replace(/\D/g, ''), phoneLast4: more.phone.slice(-4) } : {}) }));
	let code = 0;
	const stay = (propertyId: Id<'properties'>, guestName: string, more: Partial<Doc<'bookings'>> = {}) => spa.t.run(ctx => insertFixture(ctx, 'bookings', { propertyId, guestName, guestPhone: '+66810000009', guests: 2, nights: 2, checkIn: DATE, checkOut: addDays(DATE, 2), subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: NOW, confirmationCode: `STAY-${++code}`, ...more }));
	const visit = (time: string, more: Partial<Doc<'appointments'>> = {}, date = YESTERDAY) => appointment(spa.t, { staffId, serviceId, start: at(time, date), end: at(time, date) + 60 * MINUTE, blockedUntil: at(time, date) + 75 * MINUTE, status: 'completed', ...more });
	const grant = (ownerId: Id<'customers'>, more: Partial<Doc<'sessionGrants'>> = {}, services = [serviceId]) => spa.t.run(async ctx => {
		const packageId = await ctx.db.insert('packages', { name: 'Thai', status: 'active', sort: 0, revision: 0 });
		const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: 'Thai', price: 1, validityDays: 365, allowTransfer: false, contents: [], estimatedSplit: [] });
		const orderId = await insertFixture(ctx, 'orders', { currency: 'THB', status: 'paid', itemCount: 1, hasItems: true, total: 1, revision: 1, paidAt: NOW, createdBy: 'admin@example.com', createdAt: NOW, updatedAt: NOW, vatVersion: 2 });
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'package', name: 'Thai', qty: 1, unitPrice: 1, currency: 'THB', createdAt: NOW });
		const expiresAt = NOW + 86_400_000;
		return await ctx.db.insert('sessionGrants', {
			ownerId, branchId, orderId, lineId, contentKey: 'thai', packageVersionId, total: 5, used: 2, paidUnits: 3, goodwillUnits: 0, returnedUnits: 0, paidShare: 1, expiresAt,
			issuedTerms: { expiresAt, serviceIds: services, durationMins: [60], allowTransfer: false }, settingsRevision: 0, terms: termsOf(resolveCommerceSettings(null)), grantServiceIds: [], revision: 0, ...more,
		});
	});
	const ask = (query = '', { by = spa.admin, date = DATE } = {}) => by.query(api.services.guests.guestsToBook, { query, date });
	return { ...spa, staffId, serviceId, oilId, branchId, villa, customer, stay, visit, grant, ask };
}

/** A manager with their own list, or of another branch; or a cashier. */
async function manager(spa: Awaited<ReturnType<typeof resort>>, { access, branch, role = 'manager' }: { access?: Doc<'staffGrants'>['customerAccess']; branch?: string; role?: 'manager' | 'cashier' }) {
	const email = `${[branch, ...access ?? []].filter(Boolean).join('-')}@example.com`;
	await spa.t.run(async ctx => {
		await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role, branchIds: [await seedTestBranch(ctx, branch)], ...(access ? { customerAccess: access } : {}), createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' });
	});
	return spa.t.withIdentity({ email, emailVerified: true, tokenIdentifier: email });
}

describe('who a massage is for', () => {
	it('lists guests staying that day by villa, without a word typed, and nobody else', async () => {
		const spa = await resort();
		const [ten, two] = [await spa.villa('Villa 10'), await spa.villa('Villa 2')];
		await spa.customer('Earlier Guest');
		await spa.stay(ten, 'Anna Sample');
		await spa.stay(two, 'Ben Sample');
		await spa.stay(two, 'Gone Sample', { checkIn: addDays(DATE, -3), checkOut: addDays(DATE, -1) });
		await spa.stay(two, 'Later Sample', { checkIn: addDays(DATE, 1), checkOut: addDays(DATE, 3) });
		await spa.stay(two, 'Cancelled Sample', { status: 'cancelled' });
		const found = await spa.ask();
		expect(found.stays.map(one => [one.name, one.villaName, one.customerId, one.last, one.sessions])).toEqual([['Ben Sample', 'Villa 2', null, null, []], ['Anna Sample', 'Villa 10', null, null, []]]);
		expect([found.before, found.more]).toEqual([[], false]);
		// The day the calendar shows decides, not today.
		expect((await spa.ask('', { date: addDays(DATE, 3) })).stays.map(one => one.name)).toEqual(['Later Sample']);
		expect((await spa.ask('villa 10')).stays.map(one => one.name)).toEqual(['Anna Sample']);
	});
	it('finds a guest before every villa whose name has the same letters', async () => {
		const spa = await resort();
		for (let i = 1; i <= 22; i++) await spa.stay(await spa.villa(`Villa ${i}`), i === 22 ? 'Victor Sample' : `Guest ${i}`, { checkOut: addDays(DATE, i === 22 ? 5 : 2) });
		const { stays, more } = await spa.ask('vi');
		expect([stays[0].name, stays.length, more]).toEqual(['Victor Sample', 20, true]);
		const attach = await spa.admin.query(api.bookings.admin.searchAttachableStays, { query: 'vi', date: DATE });
		expect([attach.stays[0].guestName, attach.stays.length, attach.limited]).toEqual(['Victor Sample', 20, true]);
		expect((await spa.ask('villa 22')).stays.map(one => one.name)).toEqual(['Victor Sample']);
	});
	it('says there are more than it lists', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		for (let i = 0; i < 21; i++) await spa.stay(villa, `Guest ${i}`);
		const found = await spa.ask();
		expect([found.stays.length, found.more]).toEqual([20, true]);
	});
	it('finds earlier guests by name or phone after those staying, each once, and never a whole phone number', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		const maya = await spa.customer('Maya Sample', { phone: '+66810004821' });
		const other = await spa.customer('Maya Other', { phone: '+66810007777', email: 'maya@example.com' });
		await spa.customer('Maya Archived', { archivedAt: NOW });
		await spa.stay(villa, 'Maya Sample', { customerId: maya });
		const found = await spa.ask('maya');
		expect(found.stays.map(one => [one.name, one.customerId])).toEqual([['Maya Sample', maya]]);
		expect(found.before.map(one => [one.name, one.customerId, one.contact])).toEqual([['Maya Other', other, { kind: 'phone', last4: '7777' }]]);
		expect((await spa.ask('7777')).before.map(one => one.name)).toEqual(['Maya Other']);
		expect(JSON.stringify([found, await spa.ask()])).not.toMatch(/8100|maya@/);
	});
	it('says the last massage that took place, and the sessions left that can be used here now', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		const maya = await spa.customer('Maya Sample'), old = await spa.customer('Maya S', { archivedAt: NOW, mergedInto: maya });
		const addOnId = await spa.t.run(ctx => ctx.db.insert('serviceAddOns', { name: 'Hot stones', durationMin: 15, price: 1, currency: 'THB', status: 'active', categories: [], serviceIds: [], createdAt: NOW, updatedAt: NOW }));
		await spa.visit('10:00', { attendeeId: maya });
		await spa.visit('15:00', { attendeeId: old, serviceId: spa.oilId, serviceDurationMin: 90, addOns: [{ addOnId, name: 'Hot stones', minutes: 15, price: 1 }] });
		await spa.visit('17:00', { attendeeId: maya, status: 'no_show' });
		await spa.visit('18:00', { attendeeId: maya, status: 'cancelled' });
		await spa.visit('12:00', { attendeeId: maya, status: 'booked' }, DATE);
		await spa.grant(maya);
		await spa.grant(old, { paidUnits: 1, goodwillUnits: 1 }, [spa.oilId]);
		const elsewhere = await spa.t.run(ctx => seedTestBranch(ctx, 'other-branch'));
		await spa.grant(maya, { branchId: elsewhere });
		await spa.grant(maya, { paidUnits: 0 });
		await spa.grant(maya, { expiresAt: NOW - 1 });
		await spa.stay(villa, 'Maya Sample', { customerId: old });
		const [guest] = (await spa.ask()).stays;
		expect(guest).toMatchObject({
			// A stay still linked to the merged profile books for the kept one.
			customerId: maya,
			last: { serviceId: spa.oilId, service: 'Oil massage', minutes: 90, addOnIds: [addOnId], staffId: spa.staffId, therapist: 'Mali', start: at('15:00', YESTERDAY) },
		});
		expect(guest.sessions).toEqual([{ serviceIds: [spa.serviceId], minutes: [60], left: 3 }, { serviceIds: [spa.oilId], minutes: [60], left: 2 }]);
	});
	it('knows the last massage of a guest without a profile from their stay, not from somebody they came with', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		const bookingId = await spa.stay(villa, 'Maya Sample', { checkIn: addDays(DATE, -3) });
		await spa.visit('10:00', { bookingId, guestName: 'maya sample ' });
		await spa.visit('16:00', { bookingId, guestName: 'Tom Sample', serviceId: spa.oilId });
		expect((await spa.ask()).stays[0].last).toMatchObject({ service: 'Thai massage', start: at('10:00', YESTERDAY) });
	});
	it('leaves out anybody being erased, and offers no profile that is archived', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		const leaving = await spa.customer('Maya Leaving', { erasingAt: NOW }), archived = await spa.customer('Maya Archived', { archivedAt: NOW });
		await spa.stay(villa, 'Maya Leaving', { customerId: leaving });
		await spa.stay(villa, 'Maya Archived', { customerId: archived });
		const found = await spa.ask('maya');
		expect(found.stays.map(one => [one.name, one.customerId])).toEqual([['Maya Archived', null]]);
		expect(found.before).toEqual([]);
		expect((await spa.ask('STAY-1')).stays).toEqual([]);
	});
	it('answers each person by their rights', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		const [here, away] = [await spa.customer('Maya Here'), await spa.customer('Maya Away')];
		await spa.stay(villa, 'Maya Later', { customerId: away, checkIn: addDays(DATE, 1), checkOut: addDays(DATE, 3) });
		await appointment(spa.t, { staffId: spa.staffId, serviceId: spa.serviceId, start: at('12:00', addDays(DATE, -1)), blockedUntil: at('13:15', addDays(DATE, -1)), attendeeId: here });
		const today = await manager(spa, { access: ['book', 'money'] }), noBooking = await manager(spa, { access: ['money'] });
		// Only guests with a visit today are theirs: others show by name on a stay, without their profile.
		const found = await spa.ask('maya', { by: today, date: addDays(DATE, 1) });
		expect(found.before.map(one => one.name)).toEqual(['Maya Here']);
		expect(found.stays.map(one => [one.name, one.customerId, one.last])).toEqual([['Maya Later', null, null]]);
		await expect(spa.ask('', { by: noBooking })).rejects.toThrow('Not authorized');
		const elsewhere = await manager(spa, { branch: 'other-branch' });
		expect(await spa.ask('maya', { by: elsewhere })).toEqual({ stays: [], before: [], more: false });
	});
});

describe('the phone and email a booking takes over', () => {
	const commands = api.services.commands, today = addDays(DATE, -1);
	/** A manager who sees only today's guests, a stay that begins tomorrow and a massage of somebody else. */
	async function ownList() {
		const spa = await resort(), secondId = await spa.therapist('Nok');
		await spa.t.run(ctx => ctx.db.patch(spa.serviceId, { staffIds: [spa.staffId, secondId] }));
		const profileId = await spa.customer('Later Sample', { phone: '+4915100000001', email: 'later@example.com' });
		const bookingId = await spa.stay(await spa.villa('Hill Villa'), 'Later Sample', { guestPhone: '+4915100000001', guestEmail: 'later@example.com', guestLocale: 'de' });
		const strangerId = await appointment(spa.t, { staffId: spa.staffId, serviceId: spa.serviceId, start: at('14:00'), blockedUntil: at('15:15'), guestName: 'Stranger', guestPhone: '+66810009999', guestEmail: 'stranger@example.com' });
		const by = await manager(spa, { access: ['book', 'money'] });
		const book = (who: typeof by, person: Record<string, unknown>, joins?: Id<'appointments'>[]) => who.mutation(commands.bookTogether.bookTogether, { key: `contact-${JSON.stringify([person, joins]).length}-${who === by}`, start: at(joins ? '14:00' : '16:00'), ...(joins && { joins }), people: [{ serviceId: spa.serviceId, guestName: 'Later Sample', guestPhone: '', ...person }] });
		/** What is on it, and what this manager reads once it is a visit of today. */
		const kept = async (appointmentId: Id<'appointments'>) => {
			const row = (await spa.t.run(ctx => ctx.db.get(appointmentId)))!;
			await spa.t.run(ctx => ctx.db.patch(appointmentId, { start: at('10:00', today), end: at('11:00', today), blockedUntil: at('11:15', today) }));
			const seen = (await by.query(api.services.admin.listSchedule, { from: at('00:00', today), to: at('00:00', today) + 24 * 60 * MINUTE })).appointments.find(one => one._id === appointmentId);
			return { on: [row.guestPhone, row.guestEmail, row.guestLocale], seen: [seen?.guestPhone, seen?.guestEmail] };
		};
		return { ...spa, by, book, kept, profileId, bookingId, strangerId, secondId };
	}
	it('comes from a stay for somebody who may read it, and from nowhere for a manager who may not', async () => {
		const spa = await ownList();
		const [mine] = await spa.book(spa.by, { bookingId: spa.bookingId });
		expect(await spa.kept(mine.appointmentId)).toEqual({ on: ['', undefined, undefined], seen: ['', undefined] });
		const [owners] = await spa.book(spa.admin, { bookingId: spa.bookingId });
		expect((await spa.kept(owners.appointmentId)).on).toEqual(['+4915100000001', 'later@example.com', 'de']);
	});
	it('adds nobody to a booking this manager may not open, so takes over nothing from it', async () => {
		const spa = await ownList();
		await expect(spa.book(spa.by, { guestName: 'Friend' }, [spa.strangerId])).rejects.toThrow();
		const [added] = await spa.book(spa.admin, { guestName: 'Friend' }, [spa.strangerId]);
		expect((await spa.kept(added.appointmentId)).on.slice(0, 2)).toEqual(['+66810009999', 'stranger@example.com']);
	});
	it('books no profile that is not theirs', async () => {
		const spa = await ownList();
		await expect(spa.book(spa.by, { customerId: spa.profileId })).rejects.toThrow();
		expect((await spa.t.run(ctx => ctx.db.query('appointments').collect())).map(row => row.guestName)).toEqual(['Stranger']);
	});
	it('is the same from the form for another start: the chosen guest and their contact, read by the same rules', async () => {
		const spa = await ownList();
		const form = (who: typeof spa.by, more: Record<string, unknown>) => who.mutation(commands.createAppointment.createAppointment, { serviceId: spa.serviceId, staffId: spa.staffId, start: at('17:15'), guestName: 'Later Sample', guestPhone: '', ...more });
		await expect(form(spa.by, { customerId: spa.profileId, found: true })).rejects.toThrow();
		const made = await form(spa.admin, { customerId: spa.profileId, found: true });
		const row = (await spa.t.run(ctx => ctx.db.get(made.appointmentId)))!;
		expect([row.attendeeId, row.guestPhone, row.guestEmail, made.rule]).toEqual([spa.profileId, '+4915100000001', 'later@example.com', null]);
		// What was typed stays, and so does a phone that was left empty for a guest nobody looked up.
		const stay = { bookingId: spa.bookingId };
		const others = [
			await form(spa.admin, { customerId: spa.profileId, found: true, start: at('10:15'), guestPhone: '+66810000077' }), await form(spa.admin, { ...stay, start: at('12:15') }),
			await form(spa.admin, { ...stay, found: true, start: at('19:15'), guestLocale: 'fr' }), await form(spa.by, { ...stay, found: true, staffId: spa.secondId }),
		];
		expect(await spa.t.run(async ctx => Promise.all(others.map(async one => { const { guestPhone, guestLocale } = (await ctx.db.get(one.appointmentId))!; return `${guestPhone} ${guestLocale ?? '-'}`; })))).toEqual(['+66810000077 -', ' -', '+4915100000001 fr', ' -']);
		// Work that is done already, too.
		const done = await form(spa.admin, { customerId: spa.profileId, found: true, start: at('09:07', addDays(DATE, -3)) });
		expect(await spa.t.run(ctx => ctx.db.get(done.appointmentId))).toMatchObject({ status: 'completed', attendeeId: spa.profileId, guestPhone: '+4915100000001' });
	});
});

it('a massage paid with a package session has it again when its cancellation is taken back', async () => {
	const spa = await resort(), ownerId = await spa.customer('Maya Sample'), grantId = await spa.grant(ownerId), commands = api.services.commands;
	const [one] = await spa.admin.mutation(commands.bookTogether.bookTogether, { key: 'session-1', start: at('14:00'), people: [{ serviceId: spa.serviceId, guestName: 'Maya Sample', guestPhone: '', customerId: ownerId }] });
	const { orderId } = await spa.admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId: one.appointmentId }) as { orderId: Id<'orders'> };
	const bill = () => spa.t.run(async ctx => {
		const { total, creditBranchId } = (await ctx.db.get(orderId))!, line = await ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', one.appointmentId)).first();
		return { total, creditBranchId, line: line && [line.coverage ?? null, line.unitPrice, line.catalogUnitPrice], id: line?._id };
	});
	await spa.admin.mutation(api.pos.packages.useSession, { lineId: (await bill()).id!, grantId });
	const before = await bill();
	expect(before).toMatchObject({ total: 0, creditBranchId: spa.branchId, line: [{ grantId }, 0, 0] });
	await spa.admin.mutation(commands.cancelTogether.cancelTogether, { key: 'session-2', tellGuest: false, people: [{ appointmentId: one.appointmentId, expectedRevision: one.revision }] });
	expect(await bill()).toMatchObject({ line: null });
	await spa.admin.mutation(commands.undoTogether.undoTogether, { key: 'session-2' });
	const { total, creditBranchId, line } = before;
	expect(await bill()).toMatchObject({ total, creditBranchId, line });
});

describe('what comes with a guest picked in a form', () => {
	const file = (by: Awaited<ReturnType<typeof manager>>, args: { name: string; customerId?: Id<'customers'>; bookingId?: Id<'bookings'> }) => by.query(api.services.guests.guestContact, args);
	it('gives the phone, email and language of the profile, or of the stay under that name', async () => {
		const spa = await resort(), villa = await spa.villa('Villa 1');
		const maya = await spa.customer('Maya Sample', { phone: '+66810004821', email: 'maya@example.com', emailNormalized: 'maya@example.com' });
		expect(await file(spa.admin, { name: 'Maya Sample', customerId: maya })).toEqual({ phone: '+66810004821', email: 'maya@example.com' });
		const bookingId = await spa.stay(villa, 'Ben Sample', { guestPhone: '+66810000222', guestEmail: 'ben@example.com', guestLocale: 'de', customerId: maya });
		expect(await file(spa.admin, { name: 'Ben Sample', bookingId })).toEqual({ phone: '+66810000222', email: 'ben@example.com', language: 'de', customerId: maya });
		// A companion on the stay is not the person it is booked under.
		expect(await file(spa.admin, { name: 'Tom Sample', bookingId })).toEqual({ phone: '', email: '' });
	});
	it('tells nobody what they could not read on their own booking, and nothing of someone being erased', async () => {
		const spa = await resort();
		const maya = await spa.customer('Maya Sample', { phone: '+66810004821' });
		expect(await file(await manager(spa, { branch: 'other-branch' }), { name: 'Maya Sample', customerId: maya })).toEqual({ phone: '', email: '' });
		// Someone who opens only today's customers, and this one has no visit today.
		expect(await file(await manager(spa, { access: ['book'] }), { name: 'Maya Sample', customerId: maya })).toEqual({ phone: '', email: '' });
		await expect(file(await manager(spa, { access: ['openAll'] }), { name: 'Maya Sample', customerId: maya })).rejects.toThrow('Not authorized');
		const leaving = await spa.customer('Maya Leaving', { phone: '+66810005555', erasingAt: NOW });
		expect(await file(spa.admin, { name: 'Maya Leaving', customerId: leaving })).toEqual({ phone: '', email: '' });
	});
});

describe('a stay booked for a guest picked from the saved ones', () => {
	const book = async (spa: Awaited<ReturnType<typeof resort>>, by: Awaited<ReturnType<typeof manager>>, customerId?: Id<'customers'>) => {
		await spa.villa('Villa 1');
		return await by.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa-1', guestName: 'Maya Sample', guestPhone: '', checkIn: addDays(DATE, 5), checkOut: addDays(DATE, 7), guests: 2, confirmed: false, ...(customerId ? { customerId } : {}) });
	};
	it('is linked to their profile, also when a phone or email would not say who', async () => {
		const spa = await resort();
		const maya = await spa.customer('Maya Sample');
		const id = await book(spa, spa.admin, maya);
		const stay = await spa.t.run(ctx => ctx.db.get(id));
		expect([stay?.customerId, stay?.customerLink?.source]).toEqual([maya, 'staff']);
	});
	it('refuses a profile this person may not open, and books nothing', async () => {
		const spa = await resort();
		const maya = await spa.customer('Maya Sample');
		await expect(book(spa, await manager(spa, { access: ['book'] }), maya)).rejects.toThrow('isn\'t open to you');
		expect(await spa.t.run(ctx => ctx.db.query('bookings').take(2))).toEqual([]);
	});
	it('front desk books villas, but links no profile: they can link none anywhere else', async () => {
		const spa = await resort(), other = await resort(), who = { access: ['today', 'bookings'], role: 'cashier' } satisfies Parameters<typeof manager>[1];
		const maya = await spa.customer('Maya Sample');
		await expect(book(spa, await manager(spa, who), maya)).rejects.toThrow('Not authorized');
		expect(await spa.t.run(ctx => ctx.db.query('bookings').take(2))).toEqual([]);
		const id = await book(other, await manager(other, who));
		expect((await other.t.run(ctx => ctx.db.get(id)))?.customerId).toBeUndefined();
	});
});

describe('one customer, from their own page', () => {
	it('with their last massage and the sessions left, and the contact masked; the profile kept after a merge', async () => {
		const spa = await resort(), kept = await spa.customer('Anna Sample', { phone: '+66810000041' }), old = await spa.customer('A. Sample', { mergedInto: kept });
		await spa.visit('10:00', { attendeeId: old, serviceId: spa.oilId, serviceNameSnapshot: 'Oil massage' });
		await spa.grant(kept);
		const ask = (customerId: Id<'customers'>, by = spa.admin) => by.query(api.services.guests.savedGuest, { customerId });
		const found = await ask(old);
		expect(found).toMatchObject({ customerId: kept, name: 'Anna Sample', contact: { kind: 'phone', last4: '0041' }, last: { serviceId: spa.oilId, minutes: 60 }, sessions: [{ left: 3 }] });
		expect(JSON.stringify(found)).not.toContain('66810000041');
	});
	it('nobody that takes no new visit, and nobody for who may not open or book them', async () => {
		const spa = await resort(), open = await spa.customer('Anna Sample'), archived = await spa.customer('Old Sample', { archivedAt: NOW }), leaving = await spa.customer('Going Sample', { erasingAt: NOW });
		const ask = (customerId: Id<'customers'>, by = spa.admin) => by.query(api.services.guests.savedGuest, { customerId });
		expect([await ask(archived), await ask(leaving), (await ask(open))?.name]).toEqual([null, null, 'Anna Sample']);
		await expect(ask(open, await manager(spa, { access: ['money', 'openAll'] }) as never)).rejects.toThrow('Not authorized');
		await expect(ask(open, await manager(spa, { access: ['care', 'book'], role: 'cashier' }) as never)).rejects.toThrow();
		expect(await ask(open, await manager(spa, { branch: 'city' }) as never)).toBeNull();
		// Only today's customers: somebody without a visit today stays closed.
		const today = await manager(spa, { access: ['book'] }) as never;
		expect(await ask(open, today)).toBeNull();
		await spa.visit('10:00', { attendeeId: open, status: 'booked' }, DATE);
		vi.setSystemTime(at('08:00'));
		expect((await ask(open, today))?.name).toBe('Anna Sample');
	});
});
