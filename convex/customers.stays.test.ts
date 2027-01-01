// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { insertFixture } from './testing/completeFixture.test-support';
import { orderFingerprint } from './pos/private/staffApprovalState';
import { linkReviewQueue } from './bookings/guestLinks';
import { markBookingPaid } from './bookings/private/stays';
import type { RegisteredQuery } from 'convex/server';
import type { MutationCtx, QueryCtx } from './_generated/server';

// Convex hides _handler from its public declaration; tests call it with a real local DB to watch its reads.
function handler<A extends Record<string, unknown>, R>(fn: RegisteredQuery<'public', A, R>): (ctx: QueryCtx, args: A) => R {
	return Reflect.get(fn, '_handler');
}

/** Counts paginate() calls through any query chain built from ctx.db.query: production Convex allows one per query function. */
function countPaginate(ctx: QueryCtx) {
	let calls = 0;
	const query = ctx.db.query.bind(ctx.db);
	const wrap = <T extends object>(target: T): T => new Proxy(target, {
		get(object, property, receiver) {
			const value = Reflect.get(object, property, receiver);
			if (typeof value !== 'function') return value;
			return (...args: unknown[]) => {
				if (property === 'paginate') calls++;
				const out = value.apply(object, args);
				return out && typeof out === 'object' && typeof (out as { then?: unknown }).then !== 'function' ? wrap(out) : out;
			};
		},
	});
	vi.spyOn(ctx.db, 'query').mockImplementation(((table: Parameters<typeof query>[0]) => wrap(query(table))) as typeof ctx.db.query);
	return () => calls;
}
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const page = (numItems = 20, cursor: string | null = null) => ({ numItems, cursor });
const isoInDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** The resort (UTC+7) business date, as the review queue's caller sends it. */
const TODAY = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
type State = { customerId: Id<'customers'> | null; source: 'auto' | 'staff' | null; review: boolean };
/** A link state as a screen would send it back. */
const st = (customerId: Id<'customers'> | null, source: State['source'] = null, review = false): State => ({ customerId, source, review });
const NONE = st(null);
const REVIEW = st(null, null, true);
afterEach(() => { vi.useRealTimers(); });

async function setup() {
	const t = convexTest(schema, modules);
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
		bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	const create = (name: string, contact: { phone?: string; email?: string } = {}) => owner.mutation(api.pos.customers.createCustomer, { name, ...contact });
	let day = 10;
	const book = (guest: { guestPhone: string; guestEmail?: string; guestName?: string }) => {
		day += 5;
		return owner.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'pool-villa', guestName: 'Guest', checkIn: isoInDays(day), checkOut: isoInDays(day + 2), guests: 2, confirmed: true, notifyGuest: false, ...guest });
	};
	const booking = (bookingId: Id<'bookings'>) => t.run(async ctx => (await ctx.db.get(bookingId))!);
	/** The three link fields, with absent ones as null. */
	const link = (bookingId: Id<'bookings'>) => booking(bookingId).then(b => ({ customerId: b.customerId ?? null, source: b.customerLink?.source ?? null, review: b.customerLinkReview ?? null }));
	const history = (bookingId: Id<'bookings'>) => t.run(ctx => ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'bookingCustomer').eq('entityId', bookingId)).collect());
	/** Both Stays ranges (upcoming soonest first, then earlier latest first), as the profile shows them. */
	const stays = async (customerId: Id<'customers'>) => {
		const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
		const [upcoming, earlier] = await Promise.all((['upcoming', 'earlier'] as const).map(range => owner.query(api.bookings.guestLinks.customerStays, { customerId, range, today, paginationOpts: page() })));
		return { page: [...upcoming.page, ...earlier.page] };
	};
	const edit = (bookingId: Id<'bookings'>, guest: { guestPhone: string; guestEmail?: string }) => booking(bookingId).then(b => owner.mutation(api.bookings.commands.editBooking.editBooking, {
		bookingId, propertyId: b.propertyId, checkIn: b.checkIn, checkOut: b.checkOut, guests: b.guests, guestName: b.guestName, ...guest,
	}));
	return { t, owner, manager, cashier, propertyId, create, book, booking, link, history, stays, edit };
}

describe('Guest link: the contact rule', () => {
	it('links a new booking to the one customer whose phone matches in another stored form, with provenance and history', async () => {
		const { create, book, booking, history, stays } = await setup();
		const customerId = await create('Nicha', { phone: '081 234 5678' });
		const bookingId = await book({ guestPhone: '+66812345678' });
		expect(await booking(bookingId)).toMatchObject({ customerId, customerLink: { source: 'auto', by: 'owner@example.com' } });
		expect((await booking(bookingId)).customerLinkReview).toBeUndefined();
		expect(await history(bookingId)).toEqual([expect.objectContaining({ kind: 'linked', before: { customerId: null, source: null, review: null, linkedAt: null, linkedBy: null }, after: expect.objectContaining({ customerId, source: 'auto', review: null, linkedBy: 'owner@example.com' }) })]);
		expect((await stays(customerId)).page).toEqual([expect.objectContaining({ _id: bookingId, propertyName: 'Pool Villa', status: 'confirmed', stayStatus: null, link: expect.objectContaining({ source: 'auto' }) })]);
	});

	it('links by email alone, and leaves a booking unlinked with no review when nobody matches', async () => {
		const { create, book, booking, link, history } = await setup();
		const customerId = await create('Ann', { email: 'ann@example.com' });
		const byEmail = await book({ guestPhone: '0899999999', guestEmail: 'ANN@example.com' });
		expect((await booking(byEmail)).customerId).toBe(customerId);
		const none = await book({ guestPhone: '0811111111' });
		expect(await link(none)).toEqual({ customerId: null, source: null, review: null });
		expect(await history(none)).toEqual([]);
	});

	it('sends a shared phone, and a phone and email naming different customers, to review instead of linking', async () => {
		const { create, book, booking, link, owner } = await setup();
		const first = await create('Ann', { phone: '0812345678' });
		const second = await create('Ann Lee', { phone: '+66 81 234 5678' });
		const shared = await book({ guestPhone: '0812345678' });
		expect(await link(shared)).toEqual({ customerId: null, source: null, review: 'pending' });

		const byPhone = await create('Bee', { phone: '0822222222' });
		const byEmail = await create('Cee', { email: 'cee@example.com' });
		const conflict = await book({ guestPhone: '0822222222', guestEmail: 'cee@example.com' });
		expect(await link(conflict)).toEqual({ customerId: null, source: null, review: 'pending' });

		// Same customer by phone and by email is one match, not a conflict.
		const both = await create('Dee', { phone: '0833333333', email: 'dee@example.com' });
		expect((await booking(await book({ guestPhone: '0833333333', guestEmail: 'dee@example.com' }))).customerId).toBe(both);

		const queue = await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10) });
		expect(queue.page.map(row => row._id).sort()).toEqual([shared, conflict].sort());
		const candidates = (id: Id<'bookings'>) => queue.page.find(row => row._id === id)!.candidates.map(c => c._id).sort();
		expect(candidates(shared)).toEqual([first, second].sort());
		expect(candidates(conflict)).toEqual([byPhone, byEmail].sort());
		expect(JSON.stringify(queue.page[0].candidates)).not.toMatch(/0812345678|cee@example/);
	});

	it('ignores archived and merged customers', async () => {
		const { owner, create, book, booking, link } = await setup();
		const archived = await create('Old', { phone: '0812345678' });
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
		const source = await create('Dup', { phone: '0844444444' });
		const kept = await create('Kept', { phone: '0812345678' });
		// No orders or stays to move, so the merge completes at once.
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-ignore' });
		expect((await booking(await book({ guestPhone: '0812345678' }))).customerId).toBe(kept);
		expect(await link(await book({ guestPhone: '0844444444' }))).toEqual({ customerId: null, source: null, review: null });
	});

	it('re-runs on a contact change, but never changes a staff link or a staff unlink', async () => {
		const { owner, create, book, booking, link, history, edit } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		const bee = await create('Bee', { phone: '0822222222' });
		const bookingId = await book({ guestPhone: '0812345678' });
		expect((await booking(bookingId)).customerId).toBe(ann);
		await edit(bookingId, { guestPhone: '0822222222' });
		expect(await booking(bookingId)).toMatchObject({ customerId: bee, customerLink: { source: 'auto' } });
		await edit(bookingId, { guestPhone: '0899999999' });
		expect((await booking(bookingId)).customerId).toBeUndefined();

		await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: ann, expected: NONE });
		await edit(bookingId, { guestPhone: '0822222222' });
		expect(await booking(bookingId)).toMatchObject({ customerId: ann, customerLink: { source: 'staff' } });

		await expect(owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(bee, 'staff') })).rejects.toThrow('changed');
		// Same customer, but a different decision than the screen showed, is a change too.
		await expect(owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(ann, 'auto') })).rejects.toThrow('changed');
		await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(ann, 'staff') });
		await edit(bookingId, { guestPhone: '0812345678' });
		expect(await link(bookingId)).toEqual({ customerId: null, source: 'staff', review: null });
		expect((await history(bookingId)).map(row => row.kind)).toEqual(['linked', 'linked', 'unlinked', 'linked', 'unlinked']);
	});

	it('lets staff resolve a review by confirming a candidate or leaving it unlinked, refusing archived profiles', async () => {
		const { owner, create, book, link } = await setup();
		const first = await create('Ann', { phone: '0812345678' });
		await create('Ann Lee', { phone: '0812345678' });
		const confirm = await book({ guestPhone: '0812345678' });
		const leave = await book({ guestPhone: '0812345678' });
		await expect(owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: confirm, customerId: first, expected: NONE })).rejects.toThrow('changed');
		await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: confirm, customerId: first, expected: REVIEW });
		expect(await link(confirm)).toEqual({ customerId: first, source: 'staff', review: null });
		expect((await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: leave, expected: REVIEW })).state).toEqual(st(null, 'staff'));
		// A stale tab that still shows the review can't link a stay another tab left unlinked.
		await expect(owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: leave, customerId: first, expected: REVIEW })).rejects.toThrow('changed');
		expect(await link(leave)).toEqual({ customerId: null, source: 'staff', review: null });
		expect((await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10) })).page).toEqual([]);

		const archived = await create('Gone');
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
		await expect(owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: leave, customerId: archived, expected: st(null, 'staff') })).rejects.toThrow('Restore this customer before linking it.');
	});
});

describe('Guest link: review undo and international phones', () => {
	it('Undo restores a resolved review exactly and puts it back in the queue, with its own history row', async () => {
		const { owner, create, book, link, history } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		await create('Ann Lee', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		const linked = await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: ann, expected: REVIEW });
		expect(linked).toMatchObject({ state: st(ann, 'staff'), customer: { _id: ann, name: 'Ann', contact: { kind: 'phone', last4: '5678' } } });
		expect(await owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: linked.changeId! })).toEqual({ state: REVIEW });
		expect(await link(bookingId)).toEqual({ customerId: null, source: null, review: 'pending' });
		expect((await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10) })).page.map(row => row._id)).toEqual([bookingId]);
		expect((await history(bookingId)).map(row => row.kind)).toEqual(['review', 'linked', 'undone']);
	});

	it('Undo keeps provenance: an auto link comes back auto, an untouched stay comes back undecided', async () => {
		const { owner, create, book, booking, link } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		const auto = await book({ guestPhone: '0812345678' });
		const original = (await booking(auto)).customerLink;
		const unlinked = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: auto, expected: st(ann, 'auto') });
		await owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: auto, changeId: unlinked.changeId! });
		expect((await booking(auto)).customerLink).toEqual(original);

		const untouched = await book({ guestPhone: '0899999999' });
		const left = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: untouched, expected: NONE });
		expect(left.state).toEqual(st(null, 'staff'));
		await owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: untouched, changeId: left.changeId! });
		expect(await link(untouched)).toEqual({ customerId: null, source: null, review: null });
	});

	it('refuses an Undo that is no longer the latest change (A→B→A), and one whose earlier customer was archived', async () => {
		const { owner, create, book } = await setup();
		const a = await create('Ann', { phone: '0812345678' });
		const b = await create('Bee');
		const bookingId = await book({ guestPhone: '0812345678' });
		const toB = await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: b, expected: st(a, 'auto') });
		const backToA = await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId: a, expected: st(b, 'staff') });
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: toB.changeId! })).rejects.toThrow('changed again');
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: b, archived: true, expectedRevision: 0 });
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: backToA.changeId! })).rejects.toThrow('Restore Bee first.');
	});

	it('auto-links only on the same canonical number: a New Caledonian +687 doesn\'t match a Thai 687…', async () => {
		const { create, book, link } = await setup();
		await create('Thai guest', { phone: '687751234' });
		expect(await link(await book({ guestPhone: '+687751234' }))).toEqual({ customerId: null, source: null, review: 'pending' });
		// A lone candidate that confirms by exact email still links, whatever its phone.
		const byEmail = await create('Mia', { phone: '687751234', email: 'mia@example.com' });
		expect((await link(await book({ guestPhone: '+33612345678', guestEmail: 'mia@example.com' }))).customerId).toBe(byEmail);
	});

	it('matches a profile stored as 0044… from +44…, and sends it to review when the email names someone else', async () => {
		const { create, book, link } = await setup();
		const uk = await create('Oliver', { phone: '0044 20 7946 0958' });
		expect(await link(await book({ guestPhone: '+442079460958' }))).toEqual({ customerId: uk, source: 'auto', review: null });
		const bare = await create('Amelia', { phone: '447911123456' });
		expect((await link(await book({ guestPhone: '+447911123456' }))).customerId).toBe(bare);
		await create('Coordinator', { email: 'coordinator@example.com' });
		expect(await link(await book({ guestPhone: '+442079460958', guestEmail: 'coordinator@example.com' }))).toEqual({ customerId: null, source: null, review: 'pending' });
	});
});

describe('Review queue bounds', () => {
	it('serves fixed pages of 10 whatever the client asks, ignoring an end cursor, and counts up to 100', async () => {
		const { t, owner, propertyId } = await setup();
		await t.run(async ctx => {
			for (let i = 0; i < 101; i++) await insertFixture(ctx, 'bookings', {
				propertyId, guestName: `Guest ${i}`, guestPhone: `09${String(i).padStart(8, '0')}`, checkIn: `2027-01-${String(1 + (i % 28)).padStart(2, '0')}`, checkOut: '2027-02-01', guests: 1, nights: 1,
				subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'pending', status: 'confirmed', createdAt: 1, customerLinkReview: 'pending',
			});
		});
		const first = await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(50) });
		expect(first.page).toHaveLength(10);
		const wide = await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: { numItems: 50, cursor: null, endCursor: first.continueCursor } });
		expect(wide.page).toHaveLength(10);
		const second = await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10, first.continueCursor) });
		expect(second.page).toHaveLength(10);
		expect(second.page.some(row => first.page.some(seen => seen._id === row._id))).toBe(false);
		expect(await owner.query(api.bookings.guestLinks.linkReviewCount, {})).toEqual({ count: 100, more: true });
	});
});

describe('Link a stay suggestions', () => {
	it('leaves out the profile\'s own stays before capping at 10, and names a stay\'s current customer', async () => {
		const { t, owner, propertyId, create } = await setup();
		const nicha = await create('Nicha', { phone: '0812345678' });
		const other = await create('Bee', { phone: '0899999999' });
		const insert = (checkIn: string, extra: Record<string, unknown> = {}) => t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Nicha', guestPhone: '+66812345678', checkIn, checkOut: '2028-12-31', guests: 1, nights: 1,
			subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'completed', createdAt: 1, ...extra,
		}));
		const own = { customerId: nicha, customerLink: { source: 'staff' as const, at: 1, by: 'owner@example.com' } };
		// The 12 newest stays are already hers; older matches must still be offered.
		for (let i = 0; i < 12; i++) await insert(`2028-02-${String(10 + i).padStart(2, '0')}`, own);
		const older = [await insert('2027-03-01'), await insert('2027-03-02')];
		const taken = await insert('2027-03-03', { customerId: other, customerLink: { source: 'auto', at: 1, by: 'system' } });
		const rows = await owner.query(api.bookings.guestLinks.staySuggestions, { customerId: nicha });
		expect(rows.map(row => row._id)).toEqual([taken, older[1], older[0]]);
		expect(rows[0]).toMatchObject({ currentCustomer: { _id: other, name: 'Bee', contact: { kind: 'phone', last4: '9999' } }, link: { source: 'auto' }, state: st(other, 'auto') });
		// Moving it from the other customer sends the state shown, and it leaves the suggestions.
		await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: taken, customerId: nicha, expected: rows[0].state });
		expect((await owner.query(api.bookings.guestLinks.staySuggestions, { customerId: nicha })).map(row => row._id)).toEqual([older[1], older[0]]);
		// A stay staff unlinked is an explicit decision: it isn't offered again.
		await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: taken, expected: st(nicha, 'staff') });
		expect((await owner.query(api.bookings.guestLinks.staySuggestions, { customerId: nicha })).map(row => row._id)).toEqual([older[1], older[0]]);
		for (let i = 0; i < 12; i++) await insert(`2026-04-${String(10 + i).padStart(2, '0')}`);
		expect(await owner.query(api.bookings.guestLinks.staySuggestions, { customerId: nicha })).toHaveLength(10);
	});
});

describe('Contact edits', () => {
	it('re-runs only for a different guest: a reformat after a merge keeps the stay on the kept customer', async () => {
		const { owner, create, book, booking, edit, history } = await setup();
		const source = await create('Dup', { phone: '0812345678' });
		const kept = await create('Kept', { phone: '0899999999' });
		const bookingId = await book({ guestPhone: '0812345678' });
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-reformat' });
		expect((await booking(bookingId)).customerId).toBe(kept);
		await edit(bookingId, { guestPhone: '+66 81 234 5678' });
		expect((await booking(bookingId)).customerId).toBe(kept);
		expect((await history(bookingId)).map(row => row.kind)).toEqual(['linked', 'merged']);
		// An auto link whose customer still confirms the new contact is kept on a real change too.
		const both = await create('Both', { phone: '0877777777', email: 'both@example.com' });
		const second = await book({ guestPhone: '0877777777' });
		await edit(second, { guestPhone: '0877777777', guestEmail: 'both@example.com' });
		expect((await booking(second)).customerId).toBe(both);
	});
});

describe('Archiving a merge\'s kept customer', () => {
	it('is refused while a merge into it is running, and allowed once it completes', async () => {
		const { t, owner, create } = await setup();
		const source = await create('Dup');
		const kept = await create('Kept');
		await t.run(async ctx => {
			for (let i = 0; i < 101; i++) await insertFixture(ctx, 'orders', { customerId: source, status: 'paid', hasItems: true, itemCount: 1, total: 100, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: i });
		});
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-archive' });
		await expect(owner.mutation(api.pos.customers.setCustomerArchived, { customerId: kept, archived: true, expectedRevision: 1 })).rejects.toThrow('Finish the merge into this customer first.');
		const jobId = (await owner.query(api.pos.customers.getCustomer, { customerId: source }))!.mergeProgress!._id;
		await t.mutation(internal.pos.customers.continueMerge, { jobId });
		expect((await owner.query(api.pos.customers.getCustomer, { customerId: source }))?.mergeProgress).toMatchObject({ status: 'completed', movedOrders: 101 });
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: kept, archived: true, expectedRevision: 1 });
	});
});

describe('Link change pointer and Undo guards', () => {
	it('points the booking at its latest link change from every writer', async () => {
		const { t, owner, propertyId, create, book, booking } = await setup();
		const latest = async (bookingId: Id<'bookings'>) => (await t.run(ctx => ctx.db.query('recordChanges')
			.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'bookingCustomer').eq('entityId', bookingId)).order('desc').first()))!._id;
		const expectPointer = async (bookingId: Id<'bookings'>) => expect((await booking(bookingId)).customerLinkChangeId).toBe(await latest(bookingId));
		const ann = await create('Ann', { phone: '0812345678' });
		const kept = await create('Kept');
		const auto = await book({ guestPhone: '0812345678' });
		await expectPointer(auto);
		const unlinked = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: auto, expected: st(ann, 'auto') });
		expect((await booking(auto)).customerLinkChangeId).toBe(unlinked.changeId);
		const undone = await owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: auto, changeId: unlinked.changeId! });
		expect(undone.state).toEqual(st(ann, 'auto'));
		await expectPointer(auto);
		const linked = await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: auto, customerId: ann, expected: st(ann, 'auto') });
		expect((await booking(auto)).customerLinkChangeId).toBe(linked.changeId);
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: ann, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-pointer' });
		expect((await booking(auto)).customerId).toBe(kept);
		await expectPointer(auto);
		const old = await t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Old guest', guestPhone: '0899999999', checkIn: '2025-01-01', checkOut: '2025-01-02', guests: 1, nights: 1,
			subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'paid', status: 'completed', createdAt: 1,
		}));
		await create('Old', { phone: '0899999999' });
		await t.mutation(internal.bookings.guestLinks.linkExistingBookings, { cursor: null });
		await expectPointer(old);
	});

	it('refuses Undo once the guest on the stay changed, and names the kept customer of a merged one', async () => {
		const { owner, create, book, edit } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		const unlinked = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(ann, 'auto') });
		// Staff decisions survive a contact edit, so the unlink stays the latest change.
		await edit(bookingId, { guestPhone: '0822222222' });
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: unlinked.changeId! })).rejects.toThrow('The guest on this stay changed since; link it again instead.');

		const bee = await create('Bee', { phone: '0833333333' });
		const kept = await create('Bee Lee');
		const second = await book({ guestPhone: '0833333333' });
		const off = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: second, expected: st(bee, 'auto') });
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: bee, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-undo-copy' });
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: second, changeId: off.changeId! })).rejects.toThrow('Bee was merged into Bee Lee; link the stay there instead.');
	});

	it('rejects an incomplete history snapshot before writing anything', async () => {
		const { t, owner, create, book, booking } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		const { changeId } = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(ann, 'auto') });
		await t.run(ctx => ctx.db.patch(changeId!, { before: { customerId: ann, source: 'auto', review: null, linkedAt: null, linkedBy: null } }));
		const before = await booking(bookingId);
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: changeId! })).rejects.toThrow('can’t be undone');
		expect(await booking(bookingId)).toEqual(before);
	});
});

describe('Final round guards', () => {
	it('refuses Undo after the guest is renamed on the same organizer phone', async () => {
		const { owner, create, book, booking } = await setup();
		const alice = await create('Alice', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678', guestName: 'Alice' });
		const { changeId } = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(alice, 'auto') });
		const b = await booking(bookingId);
		await owner.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId: b.propertyId, checkIn: b.checkIn, checkOut: b.checkOut, guests: b.guests, guestName: '  bob ', guestPhone: b.guestPhone });
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: changeId! })).rejects.toThrow('The guest on this stay changed since');
	});

	it('reads phones typed with Unicode hyphens and spaces: they auto-link, and Undo survives that reformat', async () => {
		const { owner, create, book, link, edit } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		expect((await link(await book({ guestPhone: '081\u2011234\u20115678' }))).customerId).toBe(ann);
		const bookingId = await book({ guestPhone: '0812345678' });
		const { changeId } = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(ann, 'auto') });
		await edit(bookingId, { guestPhone: '081\u2011234\u00a05678' });
		await owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId: changeId! });
		expect(await link(bookingId)).toEqual({ customerId: ann, source: 'auto', review: null });
	});

	it('skips cancelled bookings and lapsed holds, at creation and in the existing-bookings job', async () => {
		const { t, propertyId, create, link } = await setup();
		await create('Ann', { phone: '0812345678' });
		const fixture = (status: 'cancelled' | 'pending' | 'confirmed', extra: Record<string, unknown> = {}) => t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Ann', guestPhone: '0812345678', checkIn: '2027-01-01', checkOut: '2027-01-02', guests: 1, nights: 1,
			subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'pending', createdAt: 1, status, ...extra,
		}));
		const cancelled = await fixture('cancelled');
		const lapsed = await fixture('pending', { source: 'web', unpaidHoldExpiresAt: 1 });
		const live = await fixture('confirmed', { source: 'admin' });
		await t.mutation(internal.bookings.guestLinks.linkExistingBookings, { cursor: null });
		expect((await link(cancelled)).customerId).toBeNull();
		expect((await link(lapsed)).customerId).toBeNull();
		expect((await link(live)).source).toBe('auto');
	});

	it('orders the review queue: check-in today or later soonest first, then earlier stays newest first, across pages', async () => {
		const { t, owner, propertyId } = await setup();
		const days = [-3, 5, -1, 0, 2];
		const ids = new Map<number, Id<'bookings'>>();
		for (const day of days) ids.set(day, await t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: `Guest ${day}`, guestPhone: '0899999999', checkIn: new Date(Date.parse(TODAY) + day * 86_400_000).toISOString().slice(0, 10), checkOut: '2030-01-01',
			guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'pending', status: 'confirmed', createdAt: 1, customerLinkReview: 'pending',
		})));
		const order: Id<'bookings'>[] = [];
		let cursor: string | null = null;
		for (let i = 0; i < 10; i++) {
			const result: { page: { _id: Id<'bookings'> }[]; isDone: boolean; continueCursor: string } = await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(2, cursor) });
			order.push(...result.page.map(row => row._id));
			if (result.isDone) break;
			cursor = result.continueCursor;
		}
		expect(order).toEqual([0, 2, 5, -1, -3].map(day => ids.get(day)));
		await expect(owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10, 'not-a-cursor') })).rejects.toThrow('The list has changed since. Open it again.');
	});

	it('says why a merge batch stopped, and finishes once the kept customer is restored', async () => {
		const { t, owner, create } = await setup();
		const source = await create('Dup');
		const kept = await create('Kept');
		await t.run(async ctx => {
			for (let i = 0; i < 101; i++) await insertFixture(ctx, 'orders', { customerId: source, status: 'paid', hasItems: true, itemCount: 1, total: 100, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: i });
		});
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-stopped' });
		// Archived by a manual write despite the refusal: the next batch stops and says why.
		await t.run(ctx => ctx.db.patch(kept, { archivedAt: 5 }));
		const jobId = (await owner.query(api.pos.customers.getCustomer, { customerId: source }))!.mergeProgress!._id;
		await t.mutation(internal.pos.customers.continueMerge, { jobId });
		expect((await owner.query(api.pos.customers.getCustomer, { customerId: source }))?.mergeProgress).toMatchObject({ status: 'running', movedOrders: 100, stopped: 'kept_archived' });
		expect(await owner.mutation(api.pos.customers.resumeCustomerMerge, { sourceId: source })).toEqual({ stopped: 'Merge stopped: the kept customer is archived. Restore it, then Resume merge.' });
		await t.run(ctx => ctx.db.patch(kept, { archivedAt: undefined }));
		await owner.mutation(api.pos.customers.resumeCustomerMerge, { sourceId: source });
		const done = (await owner.query(api.pos.customers.getCustomer, { customerId: source }))?.mergeProgress;
		expect(done).toMatchObject({ status: 'completed', movedOrders: 101 });
		expect(done?.stopped).toBeUndefined();
	});
});

describe('Booking lifecycle and the contact rule', () => {
	const pendingReview = { customerLinkReview: 'pending' as const };
	it('an online hold under review that expires leaves the queue and the count', async () => {
		const { t, owner, propertyId, create, link } = await setup();
		await create('Ann', { phone: '0812345678' });
		await create('Ann Lee', { phone: '0812345678' });
		const bookingId = await t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Ann', guestPhone: '0812345678', checkIn: '2027-03-01', checkOut: '2027-03-02', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1,
			currency: 'THB', paymentStatus: 'pending', status: 'pending', source: 'web', unpaidHoldExpiresAt: 1, createdAt: 1, ...pendingReview,
		}));
		expect(await owner.query(api.bookings.guestLinks.linkReviewCount, {})).toEqual({ count: 1, more: false });
		await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: 0 });
		expect(await link(bookingId)).toEqual({ customerId: null, source: null, review: null });
		expect(await owner.query(api.bookings.guestLinks.linkReviewCount, {})).toEqual({ count: 0, more: false });
		expect((await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10) })).page).toEqual([]);
	});

	it('a staff cancel clears a pending review and an auto link but keeps a staff link; reopen re-runs the rule', async () => {
		const { owner, create, book, booking, link, history } = await setup();
		const cancel = async (bookingId: Id<'bookings'>) => owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: (await booking(bookingId)).revision ?? 0, reason: 'Guest cancelled', notifyGuest: false });
		const ann = await create('Ann', { phone: '0812345678' });
		const auto = await book({ guestPhone: '0812345678' });
		const staff = await book({ guestPhone: '0812345678' });
		await owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: staff, customerId: ann, expected: st(ann, 'auto') });
		await create('Ann Lee', { phone: '0822222222' });
		await create('Ann Two', { phone: '0822222222' });
		const review = await book({ guestPhone: '0822222222' });
		expect((await link(review)).review).toBe('pending');
		for (const id of [auto, staff, review]) await cancel(id);
		expect(await link(auto)).toEqual({ customerId: null, source: null, review: null });
		expect(await link(review)).toEqual({ customerId: null, source: null, review: null });
		expect(await link(staff)).toEqual({ customerId: ann, source: 'staff', review: null });
		// History and the change pointer follow the rule's write.
		const rows = await history(auto);
		expect((await booking(auto)).customerLinkChangeId).toBe(rows[rows.length - 1]?._id);
		await owner.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: auto, expectedRevision: (await booking(auto)).revision ?? 0, confirmed: true, reason: 'Guest is coming after all', notifyGuest: false });
		expect(await link(auto)).toEqual({ customerId: ann, source: 'auto', review: null });
	});

	it('a contact edit after the hold deadline leaves no stale auto link', async () => {
		const { t, propertyId, create, link, edit } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		await create('Bob', { phone: '0822222222' });
		const bookingId = await t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Ann', guestPhone: '0812345678', checkIn: '2027-03-01', checkOut: '2027-03-02', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1,
			currency: 'THB', paymentStatus: 'pending', status: 'pending', source: 'web', unpaidHoldExpiresAt: 1, createdAt: 1,
			customerId: ann, customerLink: { source: 'auto', at: 1, by: 'system:web' },
		}));
		await edit(bookingId, { guestPhone: '0822222222' });
		expect(await link(bookingId)).toEqual({ customerId: null, source: null, review: null });
	});

	it('starts the review queue on the earlier stays when nothing checks in today or later', async () => {
		const { t, owner, propertyId } = await setup();
		const past = await t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Past', guestPhone: '0899999999', checkIn: '2020-01-01', checkOut: '2020-01-02', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1,
			currency: 'THB', paymentStatus: 'paid', status: 'completed', createdAt: 1, customerLinkReview: 'pending',
		}));
		const first = await owner.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page(10) });
		expect(first.page.map(row => row._id)).toEqual([past]);
		expect(first.isDone).toBe(true);
	});
});

describe('Round 6 guards', () => {
	it('paginates the review queue exactly once per call: empty, past-only and upcoming queues', async () => {
		const { t, owner, propertyId } = await setup();
		const pages = async () => owner.run(async ctx => {
			const paginateCalls = countPaginate(ctx);
			const result = await handler(linkReviewQueue)(ctx, { today: TODAY, paginationOpts: { numItems: 10, cursor: null } });
			vi.restoreAllMocks();
			return { calls: paginateCalls(), rows: result.page.length };
		});
		expect(await pages()).toEqual({ calls: 1, rows: 0 });
		const pending = (checkIn: string) => t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Guest', guestPhone: '0899999999', checkIn, checkOut: '2031-01-01', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1,
			currency: 'THB', paymentStatus: 'pending', status: 'confirmed', createdAt: 1, customerLinkReview: 'pending',
		}));
		await pending('2020-01-01');
		expect(await pages()).toEqual({ calls: 1, rows: 1 });
		await pending('2030-01-01');
		expect(await pages()).toEqual({ calls: 1, rows: 1 });
	});

	it('confirming a pending stay after a merge keeps it on the kept profile, with no history row', async () => {
		const { owner, create, booking, history } = await setup();
		const source = await create('Dup', { phone: '0812345678' });
		const kept = await create('Kept', { phone: '0899999999' });
		const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'pool-villa', guestName: 'Guest', guestPhone: '0812345678', checkIn: isoInDays(40), checkOut: isoInDays(42), guests: 2, notifyGuest: false });
		expect((await booking(bookingId)).customerId).toBe(source);
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-confirm' });
		await owner.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'confirm', expectedRevision: (await booking(bookingId)).revision ?? 0 });
		expect(await booking(bookingId)).toMatchObject({ status: 'confirmed', customerId: kept, customerLink: { source: 'auto' } });
		expect((await history(bookingId)).map(row => row.kind)).toEqual(['linked', 'merged']);
	});

	it('a payment confirmation reads no customers and writes no link', async () => {
		const { t, create, book, history } = await setup();
		await create('Ann', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		const before = (await history(bookingId)).length;
		const customerReads = await t.run(async (ctx: MutationCtx) => {
			const queries = vi.spyOn(ctx.db, 'query');
			const gets = vi.spyOn(ctx.db, 'get');
			await markBookingPaid(ctx, bookingId, 'admin', { actor: 'owner@example.com', amount: 2000000 });
			const reads = queries.mock.calls.filter(([table]) => table === 'customers').length
				+ gets.mock.calls.filter(args => String(args[args.length - 1]).endsWith('customers')).length;
			vi.restoreAllMocks();
			return reads;
		});
		expect(customerReads).toBe(0);
		expect((await history(bookingId)).length).toBe(before);
	});

	it('Undo refuses system rows, and never puts an auto link or review back on a cancelled stay', async () => {
		const { owner, create, book, booking, link } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		const auto = await book({ guestPhone: '0812345678' });
		// The contact rule's own row (the auto link) is a system row.
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: auto, changeId: (await booking(auto)).customerLinkChangeId! })).rejects.toThrow('can’t be undone');
		// Cancelling clears the auto link with a system row: not undoable either.
		await owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId: auto, expectedRevision: (await booking(auto)).revision ?? 0, reason: 'Guest cancelled', notifyGuest: false });
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: auto, changeId: (await booking(auto)).customerLinkChangeId! })).rejects.toThrow('can’t be undone');
		expect(await link(auto)).toEqual({ customerId: null, source: null, review: null });

		// A staff unlink made before the cancel can't restore an auto link onto the cancelled stay.
		const second = await book({ guestPhone: '0812345678' });
		const { changeId } = await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId: second, expected: st(ann, 'auto') });
		await owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId: second, expectedRevision: (await booking(second)).revision ?? 0, reason: 'Guest cancelled', notifyGuest: false });
		expect((await booking(second)).customerLinkChangeId).toBe(changeId);
		await expect(owner.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId: second, changeId: changeId! })).rejects.toThrow('This stay was cancelled or its hold expired; link it again instead.');
	});
});

describe('Free-text phones', () => {
	it('a pasted number is saved without the marks nobody can see, and finds the guest', async () => {
		const { t, create, book, link } = await setup();
		const ann = await create('Ann', { phone: '\u202a+66\u00a081\u2011234\u20115678\u202c' });
		expect(await t.run(ctx => ctx.db.get(ann))).toMatchObject({ phone: '+66 81-234-5678', phoneDigits: '66812345678', phoneLast4: '5678' });
		expect(await link(await book({ guestPhone: '0812345678' }))).toMatchObject({ customerId: ann, source: 'auto' });
	});

	it('never confirm identity in either direction: such a match goes to review', async () => {
		const { t, create, book, link } = await setup();
		await create('Ann', { phone: '0812345678' });
		expect(await link(await book({ guestPhone: 'Do not use 0812345678' }))).toEqual({ customerId: null, source: null, review: 'pending' });
		// An older profile saved before phone validation, with the number inside free text.
		await t.run(ctx => ctx.db.insert('customers', { name: 'Old profile', phone: 'Do not use 0899999999', phoneDigits: '0899999999', revision: 0, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 }));
		expect(await link(await book({ guestPhone: '0899999999' }))).toEqual({ customerId: null, source: null, review: 'pending' });
	});
});

describe('Checkout approvals', () => {
	it('stay fresh when a stay\'s guest link changes', async () => {
		const { t, owner, create, book } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
		const payload = { kind: 'discount', lineId: 'unused', discount: { type: 'percent', value: 1000 } } as unknown as Parameters<typeof orderFingerprint>[2];
		const before = await t.run(ctx => orderFingerprint(ctx, orderId, payload));
		await owner.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(ann, 'auto') });
		expect(await t.run(ctx => orderFingerprint(ctx, orderId, payload))).toBe(before);
		// The stay itself is still part of the fingerprint.
		await t.run(ctx => ctx.db.patch(bookingId, { guests: 3 }));
		expect(await t.run(ctx => orderFingerprint(ctx, orderId, payload))).not.toBe(before);
	});
});

describe('Merges that move stays', () => {
	it('need company-wide staff when the source has linked stays, and hide stay counts from others', async () => {
		const { owner, manager, create, book } = await setup();
		const withStays = await create('Dup', { phone: '0812345678' });
		const kept = await create('Kept');
		await book({ guestPhone: '0812345678' });
		const args = (sourceId: Id<'customers'>, key: string) => ({ sourceId, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: key });
		await expect(manager.mutation(api.pos.customers.mergeCustomers, args(withStays, 'merge-key-mgr-01'))).rejects.toThrow('This merge needs an owner.');
		const noStays = await create('Other dup');
		await manager.mutation(api.pos.customers.mergeCustomers, args(noStays, 'merge-key-mgr-02'));
		await owner.mutation(api.pos.customers.mergeCustomers, { ...args(withStays, 'merge-key-own-01'), destinationRevision: 1 });
		expect((await owner.query(api.pos.customers.getCustomer, { customerId: withStays }))?.mergeProgress).toMatchObject({ movedBookings: 1 });
		const progress = (await manager.query(api.pos.customers.getCustomer, { customerId: withStays }))?.mergeProgress;
		expect(progress).toMatchObject({ status: 'completed' });
		expect(progress && 'movedBookings' in progress).toBe(false);
		const managerRows = [
			...(await manager.query(api.pos.customers.customerHistory, { customerId: withStays, paginationOpts: page() })).page,
			...(await manager.query(api.settings.recordHistory.list, { entityType: 'customer', entityId: withStays, paginationOpts: page() })).page,
		];
		expect(managerRows.some(row => row.kind === 'merged')).toBe(true);
		expect(JSON.stringify(managerRows)).not.toContain('movedBookings');
		const ownerRows = (await owner.query(api.pos.customers.customerHistory, { customerId: withStays, paginationOpts: page() })).page;
		expect(JSON.stringify(ownerRows)).toContain('movedBookings');
	});
});

describe('Guest link access', () => {
	it('is company-wide staff only, and shared booking endpoints return no link fields', async () => {
		const { t, owner, manager, cashier, create, book } = await setup();
		const customerId = await create('Ann', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		for (const client of [manager, cashier]) {
			await expect(client.query(api.bookings.guestLinks.customerStays, { customerId, range: 'upcoming', today: '2026-01-01', paginationOpts: page() })).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.query(api.bookings.guestLinks.bookingCustomer, { bookingId })).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page() })).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [bookingId] })).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.query(api.bookings.guestLinks.arrivalCustomers, { from: TODAY, to: TODAY })).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: st(customerId, 'auto') })).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.query(api.bookings.guestLinks.linkReviewCount, {})).rejects.toThrow(/company-wide|Not authorized/);
			await expect(client.query(api.bookings.guestLinks.staySuggestions, { customerId })).rejects.toThrow(/company-wide|Not authorized/);
			// Link history goes through the generic history reader too, with or without a booking id.
			for (const entityId of [bookingId, undefined]) await expect(client.query(api.settings.recordHistory.list, { entityType: 'bookingCustomer', entityId, paginationOpts: page() })).rejects.toThrow(/company-wide|Not authorized/);
		}
		await expect(t.query(api.bookings.guestLinks.bookingCustomer, { bookingId })).rejects.toThrow('Not authenticated');
		const detail = await owner.query(api.bookings.admin.getForAdmin, { bookingId });
		expect(Object.keys(detail!).filter(key => key.startsWith('customer'))).toEqual([]);
		expect(await owner.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [bookingId] })).toEqual([{ bookingId, customerId, tier: 'none' }]);
		expect(await owner.query(api.bookings.guestLinks.bookingCustomer, { bookingId })).toMatchObject({ customer: { _id: customerId, contact: { kind: 'phone', last4: '5678' } }, state: st(customerId, 'auto'), candidates: [] });
		expect((await owner.query(api.settings.recordHistory.list, { entityType: 'bookingCustomer', paginationOpts: page() })).page).toHaveLength(1);
	});
});

describe("Today's arrivals", () => {
	it('come with their customer and tier for the days asked: due ones only, two days at most, nobody being erased', async () => {
		const { t, owner, create, book } = await setup();
		const ann = await create('Ann', { phone: '0812345678' }), bee = await create('Bee', { phone: '0822222222' });
		const at = async (checkIn: string, guestPhone: string, more: Partial<Doc<'bookings'>> = {}) => { const id = await book({ guestPhone }); await t.run(ctx => ctx.db.patch(id, { checkIn, checkOut: '2031-01-09', ...more })); return id; };
		const today = await at('2031-01-05', '0812345678'), yesterday = await at('2031-01-04', '0822222222'), nobody = await at('2031-01-05', '0899999999');
		await at('2031-01-05', '0812345678', { stayStatus: 'checked_in' });
		await at('2031-01-05', '0812345678', { status: 'cancelled' });
		await at('2031-01-03', '0812345678');
		await at('2031-01-06', '0812345678');
		const ask = async (from: string) => new Map((await owner.query(api.bookings.guestLinks.arrivalCustomers, { from, to: '2031-01-05' })).map(row => [row.bookingId, [row.customerId, row.tier]]));
		expect(await ask('2031-01-05')).toEqual(new Map([[today, [ann, 'none']], [nobody, [null, null]]]));
		const both = new Map([[today, [ann, 'none']], [nobody, [null, null]], [yesterday, [bee, 'none']]]);
		expect(await ask('2031-01-04')).toEqual(both);
		expect(await ask('2020-01-01')).toEqual(both);
		await t.run(ctx => ctx.db.patch(bee, { erasingAt: 1 }));
		expect((await ask('2031-01-04')).get(yesterday)).toEqual([null, null]);
	});
});

describe('Linking existing bookings', () => {
	it('applies the rule in bounded batches, skips decided bookings, and is safe to rerun', async () => {
		const { t, propertyId, create, booking } = await setup();
		const ann = await create('Ann', { phone: '0812345678' });
		await create('Bee', { phone: '0822222222' });
		await create('Bee Two', { phone: '0822222222' });
		const insert = (guestPhone: string, extra: Record<string, unknown> = {}) => t.run(ctx => insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Old guest', guestPhone, checkIn: '2025-01-01', checkOut: '2025-01-02', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1,
			currency: 'THB', paymentStatus: 'paid', status: 'completed', createdAt: 1, ...extra,
		}));
		const ids: Id<'bookings'>[] = [];
		for (let i = 0; i < 101; i++) ids.push(await insert(i === 0 ? '0812345678' : i === 100 ? '0822222222' : `09${String(i).padStart(8, '0')}`));
		const staffChoice = await insert('0812345678', { customerLink: { source: 'staff', at: 1, by: 'owner@example.com' } });

		const first = await t.mutation(internal.bookings.guestLinks.linkExistingBookings, { cursor: null });
		expect(first).toMatchObject({ checked: 100, linked: 1, review: 0, isDone: false });
		expect((await booking(ids[0])).customerId).toBe(ann);
		const second = await t.mutation(internal.bookings.guestLinks.linkExistingBookings, { cursor: first.continueCursor });
		expect(second).toMatchObject({ linked: 0, review: 1, isDone: true });
		expect((await booking(ids[100])).customerLinkReview).toBe('pending');
		expect((await booking(staffChoice)).customerId).toBeUndefined();
		// A rerun from the start finds every booking decided or still unmatched, and writes nothing.
		vi.useFakeTimers();
		await t.mutation(internal.bookings.guestLinks.linkExistingBookings, { cursor: null, chain: true });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const rows = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'bookingCustomer')).collect());
		expect(rows).toHaveLength(2);
	});
});

describe('Customer merge moves stays', () => {
	it('moves stays after orders, in bounded resumable batches, never counting a stay twice or losing it', async () => {
		const { t, owner, create, book, stays, history } = await setup();
		const source = await create('Dup', { phone: '0812345678' });
		const kept = await create('Kept', { phone: '0899999999' });
		const stayIds = [await book({ guestPhone: '0812345678' }), await book({ guestPhone: '0812345678' })];
		await t.run(async ctx => {
			for (let i = 0; i < 101; i++) await insertFixture(ctx, 'orders', { customerId: source, status: 'paid', hasItems: true, itemCount: 1, total: 100, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: i });
		});
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-stays' });
		// First batch: 100 orders; the stays stay on the source until the orders are done.
		const during = [(await stays(source)).page.length, (await stays(kept)).page.length];
		expect(during).toEqual([2, 0]);
		const jobId = (await owner.query(api.pos.customers.getCustomer, { customerId: source }))!.mergeProgress!._id;
		await t.mutation(internal.pos.customers.continueMerge, { jobId });
		expect((await stays(source)).page).toEqual([]);
		expect((await stays(kept)).page.map(row => row._id).sort()).toEqual([...stayIds].sort());
		const profile = await owner.query(api.pos.customers.getCustomer, { customerId: source });
		expect(profile?.mergeProgress).toMatchObject({ status: 'completed', movedOrders: 101, movedBookings: 2 });
		for (const id of stayIds) expect((await history(id)).map(row => row.kind)).toEqual(['linked', 'merged']);
		// Merged sources are refused for new links.
		await expect(owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: stayIds[0], customerId: source, expected: st(kept, 'auto') })).rejects.toThrow('merged');
	});
});

describe('Checkout payer', () => {
	it('never takes the staying guest as payer: staff choose the payer', async () => {
		const { t, owner, create, book, booking } = await setup();
		const customerId = await create('Ann', { phone: '0812345678' });
		const bookingId = await book({ guestPhone: '0812345678' });
		expect((await booking(bookingId)).customerId).toBe(customerId);
		const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
		await owner.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId });
		expect((await t.run(ctx => ctx.db.get(orderId)))?.customerId).toBeUndefined();
	});
});
