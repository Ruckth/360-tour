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

/** A manager with their own list, or of another branch. */
async function manager(spa: Awaited<ReturnType<typeof resort>>, { access, branch }: { access?: Doc<'staffGrants'>['customerAccess']; branch?: string }) {
	const email = `${[branch, ...access ?? []].filter(Boolean).join('-')}@example.com`;
	await spa.t.run(async ctx => {
		await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role: 'manager', branchIds: [await seedTestBranch(ctx, branch)], ...(access ? { customerAccess: access } : {}), createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' });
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
