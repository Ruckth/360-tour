// @vitest-environment edge-runtime
// A stay for a guest who was found at the desk: the screen knows only their name, the stay gets their own contact.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { day, hotel, NOW } from './testing/stayHand.test-support';
import { seedTestBranch } from './testing/staff.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function desk() {
	const world = await hotel();
	const customer = (fields: Partial<Doc<'customers'>> & { name: string }) => world.t.run(ctx => ctx.db.insert('customers', { createdBy: 'test', createdAt: 1, updatedAt: 1, ...fields }));
	/** A manager who books, and opens only customers with a visit today. */
	const today = async () => {
		const identity = { email: 'desk@example.com', tokenIdentifier: 'issuer|desk', emailVerified: true };
		await world.t.run(async ctx => {
			await ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'manager', branchIds: [await seedTestBranch(ctx)], displayName: null, customerAccess: ['book', 'money'], createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' });
		});
		return world.t.withIdentity(identity);
	};
	return { ...world, customer, today };
}

it('gets the phone, email and language of the guest’s profile, and is linked to it; Undo leaves the profile as it was', async () => {
	const { t, book, get, undo, everything, customer } = await desk();
	const customerId = await customer({ name: 'Maya Lin', phone: '+66811111111', phoneDigits: '66811111111', email: 'maya@example.com', emailNormalized: 'maya@example.com' });
	await t.run(ctx => ctx.db.insert('guestStayPreferences', { customerId, messageLanguage: 'fr', revision: 1, updatedAt: 1, updatedBy: 'test' }));
	const before = await everything(), saved = await book(0, day(3), day(5), { guestName: 'Maya Lin', guestPhone: '', found: true, customerId });
	expect(await get(saved.id)).toMatchObject({ guestPhone: '+66811111111', guestEmail: 'maya@example.com', guestLocale: 'fr', customerId });
	await undo(saved);
	expect(await everything()).toEqual(before);
});

it('is linked to whoever was chosen, also without a phone, and what was typed stays', async () => {
	const { book, get, undo, everything, customer } = await desk();
	const [first, second] = [await customer({ name: 'Sam Reed' }), await customer({ name: 'Sam Reed' })], before = await everything();
	const saved = await book(0, day(3), day(5), { guestName: 'Sam Reed', guestPhone: '', found: true, customerId: second });
	expect(await get(saved.id)).toMatchObject({ guestPhone: '', customerId: second });
	await undo(saved);
	expect(await everything()).toEqual(before);
	expect(await get((await book(0, day(3), day(5), { guestName: 'Sam Reed', guestPhone: '+66822222222', found: true, customerId: first })).id)).toMatchObject({ guestPhone: '+66822222222', found: true, customerId: first });
});

it('has the contact of the stay in their name, for a second villa', async () => {
	const { book, get } = await desk(), first = await book(0, day(0), day(5), { guestName: 'Maya Lin', guestPhone: '66811111111', guestEmail: 'maya@example.com', guestLocale: 'fr' });
	const same = await book(1, day(0), day(5), { guestName: 'Maya Lin', guestPhone: '', found: true, sameGuestAs: first.id });
	expect(await get(same.id)).toMatchObject({ guestPhone: '66811111111', guestEmail: 'maya@example.com', guestLocale: 'fr' });
	// Another name is another person: nothing of the first one is copied.
	expect(await get((await book(2, day(0), day(5), { guestName: 'Somebody Else', guestPhone: '', found: true, sameGuestAs: first.id })).id)).toMatchObject({ guestPhone: '' });
});

it('copies nothing somebody may not read: a customer without a visit today, or a stay of another day', async () => {
	const { book, get, today, customer } = await desk(), by = await today();
	const customerId = await customer({ name: 'Maya Lin', phone: '+66811111111', phoneDigits: '66811111111' });
	await expect(book(0, day(3), day(5), { guestName: 'Maya Lin', guestPhone: '', found: true, customerId }, by)).rejects.toThrow();
	const later = await book(1, day(10), day(12), { guestName: 'Sam Reed', guestPhone: '66822222222' });
	expect(await get((await book(0, day(3), day(5), { guestName: 'Sam Reed', guestPhone: '', found: true, sameGuestAs: later.id }, by)).id)).toMatchObject({ guestPhone: '' });
});

it('from the form, where phone and email can be read and emptied, an empty one stays empty', async () => {
	const { book, get, customer } = await desk(), customerId = await customer({ name: 'Maya Lin', email: 'maya@example.com', emailNormalized: 'maya@example.com' });
	const saved = await get((await book(0, day(3), day(5), { guestName: 'Maya Lin', guestPhone: '', customerId })).id);
	expect(saved).toMatchObject({ customerId, guestPhone: '' });
	expect(saved!.guestEmail).toBeUndefined();
});

it('sent twice is one stay, linked once', async () => {
	const { t, admin, customer } = await desk(), customerId = await customer({ name: 'Maya Lin', phone: '+66811111111', phoneDigits: '66811111111' });
	const send = () => admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa-0', guestName: 'Maya Lin', guestPhone: '', guests: 2, checkIn: day(3), checkOut: day(5), confirmed: true, idempotencyKey: 'the-same-press', undo: true, found: true, customerId });
	expect(await send()).toBe(await send());
	expect(await t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(1);
});
