// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { BookedThrough } from './shared/bookedThrough';
import { secondBranch } from './testing/papers.test-support';
import { seedTestBranch } from './testing/staff.test-support';
import { airbnb, airbnbReserved } from './testing/siteCalendars.test-support';
import { setupSites } from './testing/siteStays.test-support';
import { day, hotel } from './testing/stayHand.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-05T05:00:00Z') }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function setup() {
	const sites = await setupSites(), { t, admin } = sites;
	const create = (checkIn: string, checkOut: string, more: { bookedThrough?: BookedThrough; agentName?: string; priceOverride?: { total: number; reason: string } } = {}) =>
		admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'garden', guestName: 'Dana', guestPhone: '', guests: 2, checkIn, checkOut, confirmed: true, ...more });
	const booking = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!;
	const edit = async (bookingId: Id<'bookings'>, more: { bookedThrough?: BookedThrough | null; agentName?: string } = {}) => {
		const { propertyId, checkIn, checkOut, guests, guestName, guestPhone, revision } = await booking(bookingId);
		await admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, checkIn, checkOut, guests, guestName, guestPhone, expectedRevision: revision, ...more });
	};
	const pay = async (bookingId: Id<'bookings'>) => {
		const { money, revision } = (await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!;
		await admin.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId, expectedRevision: revision, expectedAmount: money.owed, method: 'cash', idempotencyKey: `pay-${bookingId}` });
	};
	const report = async (from: string, to: string, propertyId?: Id<'properties'>) => (await admin.query(api.marketing.report.bookedThrough, { from, to, propertyId }))!;
	return { ...sites, create, booking, edit, pay, report };
}

describe('Booked through', () => {
	it('is kept with a new booking, with the agent’s name on one line', async () => {
		const { create, booking, admin } = await setup();
		const id = await create('2030-01-10', '2030-01-12', { bookedThrough: 'agent', agentName: '  Sample \n  Travel ' });
		expect(await booking(id)).toMatchObject({ bookedThrough: 'agent', agentName: 'Sample Travel' });
		expect(await admin.query(api.bookings.admin.getForAdmin, { bookingId: id })).toMatchObject({ bookedThrough: 'agent', agentName: 'Sample Travel' });
		// Only an agent has a name.
		expect((await booking(await create('2030-01-12', '2030-01-13', { bookedThrough: 'phone', agentName: 'Sample Travel' }))).agentName).toBeUndefined();
	});

	it('changes in Edit booking with everything else, is cleared there, and an edit that leaves it out keeps it', async () => {
		const { create, booking, edit, admin } = await setup();
		const id = await create('2030-01-10', '2030-01-12');
		expect((await booking(id)).bookedThrough).toBeUndefined();
		await edit(id, { bookedThrough: 'agent', agentName: 'Sample Travel' });
		await edit(id);
		expect(await booking(id)).toMatchObject({ bookedThrough: 'agent', agentName: 'Sample Travel' });
		await edit(id, { bookedThrough: 'whatsapp' });
		expect(await booking(id)).toMatchObject({ bookedThrough: 'whatsapp' });
		expect((await booking(id)).agentName).toBeUndefined();
		await edit(id, { bookedThrough: null });
		expect((await booking(id)).bookedThrough).toBeUndefined();
		const history = await admin.query(api.bookings.admin.bookingHistory, { bookingId: id, paginationOpts: { numItems: 10, cursor: null } });
		expect(history.page.some(entry => (entry.after as { bookedThrough?: string } | undefined)?.bookedThrough === 'whatsapp')).toBe(true);
	});

	it('offers the agents typed before, each once, A to Z', async () => {
		const { create, admin, t } = await setup();
		for (const [index, agentName] of ['Sun Trips', 'Able Tours', 'sun trips', 'Sun Trips'].entries()) await create(`2030-02-1${index}`, `2030-02-1${index + 1}`, { bookedThrough: 'agent', agentName });
		expect((await admin.query(api.bookings.admin.listAgents, {})).map(name => name.toLowerCase())).toEqual(['able tours', 'sun trips']);
		// Whoever works at another branch has no stays to name one for.
		const elsewhere = { email: 'town@example.com', tokenIdentifier: 'issuer|town', emailVerified: true };
		await t.run(async ctx => {
			const branchId = await secondBranch(ctx, await seedTestBranch(ctx));
			await ctx.db.insert('staffGrants', { email: elsewhere.email, tokenIdentifier: elsewhere.tokenIdentifier, role: 'manager', branchIds: [branchId], displayName: null, createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' });
		});
		expect(await t.withIdentity(elsewhere).query(api.bookings.admin.listAgents, {})).toEqual([]);
	});

	it('says who agreed the price: the reason and the rights are the custom price’s own', async () => {
		const { create, booking } = await setup();
		const id = await create('2030-01-10', '2030-01-12', { bookedThrough: 'agent', agentName: 'Sample Travel', priceOverride: { total: 15_000, reason: 'Agreed with Sample Travel' } });
		expect(await booking(id)).toMatchObject({ total: 15_000, priceOverride: { total: 15_000, quotedTotal: 20_000, reason: 'Agreed with Sample Travel' } });
	});
});

describe('nights and money by it in the report', () => {
	it('counts another site’s guest once, also moved here to another villa, and under the villa they are in', async () => {
		const world = await hotel(), feed = await world.site(0), { admin, t, villas } = world;
		await feed([day(5), day(8)]);
		const [stay] = await t.run(ctx => ctx.db.query('icalStays').collect());
		const { bookingId } = await admin.mutation(api.bookings.calendar.siteGuests.addGuest, { stayId: stay._id, checkIn: stay.start, checkOut: stay.end, guestName: 'Dana', guestPhone: '', guests: 2, idempotencyKey: world.key() });
		const counted = async (propertyId?: Id<'properties'>) => (await admin.query(api.marketing.report.bookedThrough, { from: day(0), to: day(30), propertyId }))!.rows.map(row => [row.through, row.stays, row.nights]);
		expect(await counted()).toEqual([['airbnb', 1, 3]]);
		await world.edit(bookingId, { propertyId: villas[1] });
		expect(await counted()).toEqual([['airbnb', 1, 3]]);
		expect([await counted(villas[0]), await counted(villas[1])]).toEqual([[], [['airbnb', 1, 3]]]);
	});

	it('counts each stay that arrives in the dates once, with what was received less refunds; old bookings are not noted', async () => {
		const { create, pay, report, t, propertyId } = await setup();
		await pay(await create('2030-01-10', '2030-01-12', { bookedThrough: 'agent', agentName: 'Sample Travel' }));
		await create('2030-01-12', '2030-01-15', { bookedThrough: 'agent', agentName: 'sample travel' });
		await create('2030-01-15', '2030-01-16', { bookedThrough: 'line' });
		await create('2030-01-16', '2030-01-18');
		await create('2030-02-01', '2030-02-03', { bookedThrough: 'phone' });
		// A guest's own booking on our website says itself where it was made.
		const web = await create('2030-01-18', '2030-01-19');
		await t.run(ctx => ctx.db.patch(web, { source: 'web', bookedThrough: undefined }));
		const cancelled = await create('2030-01-19', '2030-01-20', { bookedThrough: 'phone' });
		await t.run(ctx => ctx.db.patch(cancelled, { status: 'cancelled' }));
		const { rows, otherMoney } = await report('2030-01-01', '2030-01-31');
		expect(rows).toHaveLength(4);
		expect(rows).toEqual(expect.arrayContaining([
			{ through: 'agent', agent: 'Sample Travel', stays: 2, nights: 5, received: 20_000 }, { through: 'line', stays: 1, nights: 1, received: 0 },
			{ through: null, stays: 1, nights: 2, received: 0 }, { through: 'direct', stays: 1, nights: 1, received: 0 },
		]));
		expect(otherMoney).toBe(0);
		expect((await report('2030-01-01', '2030-01-31', propertyId)).rows).toHaveLength(4);
		const other = await t.run(async ctx => { const { _id, _creationTime, ...villa } = (await ctx.db.get(propertyId))!; void _id; void _creationTime; return await ctx.db.insert('properties', { ...villa, slug: 'other' }); });
		expect((await report('2030-01-01', '2030-01-31', other)).rows).toEqual([]);
	});

	it('a stay of another site counts for that site by itself, once, with a guest or without, and with no money', async () => {
		const { connect, calendars, url, readAll, report, admin, t } = await setup();
		await connect('airbnb');
		calendars.set(url('airbnb'), airbnb(airbnbReserved('2030-01-10', '2030-01-13', 'A'), airbnbReserved('2030-01-20', '2030-01-22', 'B')));
		await readAll();
		const expected = { rows: [{ through: 'airbnb', stays: 2, nights: 5, received: 0 }], otherMoney: 0 };
		expect(await report('2030-01-01', '2030-01-31')).toEqual(expected);
		const [stay] = await t.run(ctx => ctx.db.query('icalStays').collect());
		await admin.mutation(api.bookings.calendar.siteGuests.addGuest, { stayId: stay._id, checkIn: '2030-01-10', checkOut: '2030-01-13', guestName: 'Dana', guests: 2, idempotencyKey: 'add-guest-1' });
		expect(await report('2030-01-01', '2030-01-31')).toEqual(expected);
	});

	it('someone who isn’t shown names sees the agents as one', async () => {
		const { create, t } = await setup();
		await create('2030-01-10', '2030-01-12', { bookedThrough: 'agent', agentName: 'Sample Travel' });
		await create('2030-01-12', '2030-01-13', { bookedThrough: 'agent', agentName: 'Able Tours' });
		for (const role of ['viewer', 'manager'] as const) {
			await t.run(ctx => ctx.db.insert('marketingGrants', { email: `${role}@example.com`, tokenIdentifier: role, role, createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' }));
		}
		const seenBy = async (who: string) => (await t.withIdentity({ emailVerified: true, email: `${who}@example.com`, tokenIdentifier: who }).query(api.marketing.report.bookedThrough, { from: '2030-01-01', to: '2030-01-31' }))!.rows;
		expect(await seenBy('viewer')).toEqual([{ through: 'agent', stays: 2, nights: 3, received: 0 }]);
		expect((await seenBy('manager')).map(row => row.agent).sort()).toEqual(['Able Tours', 'Sample Travel']);
	});
});
