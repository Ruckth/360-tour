// @vitest-environment edge-runtime
// Front desk whom the owner gave "Bookings" but no massages: everything the villa calendar's bar and a stay's card ask
// the moment they open. One refused question takes the whole page away.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { day, hotel, NOW, TODAY } from './testing/stayHand.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

async function desk() {
	const world = await hotel(), identity = { email: 'desk@example.com', tokenIdentifier: 'issuer|desk', emailVerified: true };
	await world.t.run(async ctx => {
		const branch = (await ctx.db.query('branches').first())!;
		await ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'cashier', branchIds: [branch._id], displayName: null, customerAccess: ['today', 'bookings'], createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' });
	});
	return { ...world, by: world.t.withIdentity(identity) };
}

it('front desk without massages opens the bar and a stay’s card, and books', async () => {
	const { by, book } = await desk(), { capabilities } = await by.query(api.auth.staffAccess.myAccess, {});
	expect(capabilities).toMatchObject({ bookings: true, checkout: true, operations: false });
	expect(await by.query(api.bookings.calendar.openStays.openStays, { from: day(0), to: day(20) })).toHaveLength(3);
	expect((await by.query(api.bookings.stayAddOns.listStayAddOns, {})).items).toBeInstanceOf(Array);
	expect(await by.query(api.pos.guestProfileOptions.savedMessageLanguage, { phone: '+66810000001' })).toBeNull();
	const { id } = await book(0, day(3), day(5), {}, by);
	expect(await by.query(api.notifications.admin.beforeStayChange, { bookingId: id, message: 'changed' })).toBeNull();
	expect((await by.query(api.bookings.admin.getForAdmin, { bookingId: id }))?._id).toBe(id);
});

it('looking a guest up by name stays with those who book massages: the screen doesn’t ask', async () => {
	const { by } = await desk();
	await expect(by.query(api.services.guests.guestsToBook, { query: '', date: TODAY })).rejects.toThrow('Not authorized');
});
