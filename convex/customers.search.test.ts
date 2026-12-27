// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { ENDING_SCAN } from './pos/private/customerModel';
import { addDays } from './shared/dates';
import { FILTER_SCAN, SEARCH_CHECKED } from './shared/customerFilters';
import type { ConsentChannel } from './shared/customerConsent';
import type { DirectoryFilters } from './shared/customerFilters';
import type { CustomerLens, CustomerViewer } from './shared/customerLens';
import type { Tier } from './shared/customerValue';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/** A lens override for one test (the real rule otherwise): stands in for a viewer without money, tags, consent or finance. */
const lensOverride = vi.hoisted(() => ({ current: null as null | ((viewer: CustomerViewer) => CustomerLens | null) }));
vi.mock('./shared/customerLens', async importOriginal => {
	const actual = await importOriginal<typeof import('./shared/customerLens')>();
	return { ...actual, customerLens: (viewer: CustomerViewer) => lensOverride.current?.(viewer) ?? actual.customerLens(viewer) };
});

const modules = import.meta.glob('./**/*.ts');
const TODAY = resortTodayIso();
const page = (numItems = 20, cursor: string | null = null) => ({ numItems, cursor });
const COMPANY_WIDE = 'Customers is open to company-wide staff only until customers have branches.';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); lensOverride.current = null; });

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
	await manager.mutation(api.auth.staffAccess.claimInvite, {});
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [await owner.run(ctx => seedTestBranch(ctx))] });
	await cashier.mutation(api.auth.staffAccess.claimInvite, {});
	const create = (name: string, contact: { phone?: string; email?: string } = {}) => owner.mutation(api.pos.customers.createCustomer, { name, ...contact });
	const suggest = (query: string, who = owner) => who.query(api.pos.customerSearch.customerSuggest, { query });
	const list = (query: string, filters?: DirectoryFilters, archived = false, opts = page()) => owner.query(api.pos.customers.listCustomers, { query, archived, today: TODAY, paginationOpts: opts, ...(filters ? { filters } : {}) });
	const values = (view: 'inHouse' | 'arriving' | 'lapsed' | 'vip' | 'byLastStay' | 'bySpend', filters?: DirectoryFilters, opts = page()) =>
		owner.query(api.pos.customerValue.listCustomerValues, { view, today: TODAY, paginationOpts: opts, ...(filters ? { filters } : {}) });
	const tag = (name: string) => owner.mutation(api.pos.customerTags.createTag, { name, color: 'grey' });
	const browse = (query: string, who = owner, opts: { numItems: number; cursor: string | null; endCursor?: string | null } = page()) =>
		who.query(api.pos.customers.browseCustomers, { query, archived: false, paginationOpts: opts });
	return { t, owner, manager, cashier, create, suggest, list, values, tag, browse };
}

/** Every page of a list, failing on a repeated customer. */
async function allIds(fetch: (cursor: string | null) => Promise<{ page: { _id: Id<'customers'> }[]; isDone: boolean; continueCursor: string }>) {
	const ids: Id<'customers'>[] = [];
	let cursor: string | null = null;
	for (let i = 0; i < 50; i++) {
		const result = await fetch(cursor);
		ids.push(...result.page.map(row => row._id));
		if (result.isDone) {
			expect(new Set(ids).size, 'no customer is listed twice').toBe(ids.length);
			return ids;
		}
		cursor = result.continueCursor;
	}
	throw new Error('Too many pages');
}

const metricsRow = (customerId: Id<'customers'>, fields: Partial<Doc<'customerMetrics'>> = {}): Omit<Doc<'customerMetrics'>, '_id' | '_creationTime'> => ({
	customerId, active: true, stale: false, computedAt: 1, spend: 0, basis: 0, partial: false, otherCurrency: false, tier: 'none', vip: false,
	stays: 0, autoStays: 0, visitDays: 0, checkedIn: false, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0, ...fields,
});

async function setMetrics(ctx: MutationCtx, customerId: Id<'customers'>, fields: Partial<Doc<'customerMetrics'>>) {
	const row = await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
	if (row) await ctx.db.patch(row._id, fields);
	else await ctx.db.insert('customerMetrics', metricsRow(customerId, fields));
}

async function setUnpaidBills(ctx: MutationCtx, customerId: Id<'customers'>, bills: number) {
	const row = await ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
	// As refreshChase writes it: a row with a bill has a due date.
	const fields = { bills, balance: bills * 100000, balanceDue: bills ? TODAY : undefined };
	if (row) await ctx.db.patch(row._id, fields);
	else await ctx.db.insert('customerChase', { customerId, active: true, stale: false, computedAt: 1, partial: false, expiring: 0, followUps: 0, ...fields });
}

const consent = (ctx: MutationCtx, customerId: Id<'customers'>, channel: ConsentChannel, granted: boolean, at: number) =>
	ctx.db.insert('customerConsents', { customerId, channel, granted, source: 'in_person', wording: 'v1', at, by: 'owner@example.com', byName: 'Owner' });

describe('customerSuggest', () => {
	it('finds customers by name, phone ending, full phone and email, each saying why', async () => {
		const { create, suggest } = await setup();
		const emma = await create('Emma Clarke', { phone: '081 234 4821', email: 'emma@example.com' });
		const kenji = await create('Kenji Sato', { phone: '+66 89 111 4821' });
		await create('Nadia Rahman', { phone: '082 555 1234' });

		expect((await suggest('emm')).customers).toEqual([expect.objectContaining({ _id: emma, name: 'Emma Clarke', why: 'name', contact: { kind: 'phone', last4: '4821' } })]);
		// A shared ending lists every customer with it, newest first; more digits narrow it.
		expect((await suggest('4821')).customers.map(hit => [hit._id, hit.why])).toEqual([[kenji, 'phone ends 4821'], [emma, 'phone ends 4821']]);
		expect((await suggest('44821')).customers.map(hit => hit._id)).toEqual([emma]);
		expect((await suggest('14821')).customers.map(hit => hit._id)).toEqual([kenji]);
		expect((await suggest('0812344821')).customers).toEqual([expect.objectContaining({ _id: emma, why: 'phone number' })]);
		expect((await suggest('+66 81 234 4821')).customers).toEqual([expect.objectContaining({ _id: emma, why: 'phone number' })]);
		expect((await suggest('Emma@Example.com')).customers).toEqual([expect.objectContaining({ _id: emma, why: 'email' })]);
		// Under two characters is no search.
		expect(await suggest('e')).toEqual({ customers: [], tags: [], records: [] });
	});

	it('opens the customer of a booking code, a bill number or a receipt number, and offers tags to filter by', async () => {
		const { t, create, suggest, tag } = await setup();
		const emma = await create('Emma Clarke');
		const propertyId = await t.run(ctx => ctx.db.insert('properties', {
			slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
			bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}));
		const { orderNumber } = await t.run(async ctx => {
			await insertFixture(ctx, 'bookings', {
				propertyId, guestName: 'Emma', guestPhone: '0812344821', guests: 2, nights: 2, checkIn: TODAY, checkOut: TODAY, subtotal: 400000, discountAmount: 0, total: 400000,
				currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, confirmationCode: 'CONF-2026-ABC123', customerId: emma, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' },
			});
			const orderId = await insertFixture(ctx, 'orders', { customerId: emma, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1, receiptNumber: 42 });
			return (await ctx.db.get(orderId))!;
		});
		const vegan = await tag('Vegan');
		await tag('Vegetarian');

		expect((await suggest('conf-2026-abc123')).records).toEqual([expect.objectContaining({ kind: 'booking', label: 'CONF-2026-ABC123', customerId: emma, customerName: 'Emma Clarke', why: 'booking CONF-2026-ABC123' })]);
		expect((await suggest(`#${orderNumber}`)).records).toEqual([expect.objectContaining({ kind: 'bill', label: `Bill #${orderNumber}`, customerId: emma, why: `bill #${orderNumber}` })]);
		expect((await suggest('R-000042')).records).toEqual([expect.objectContaining({ kind: 'bill', label: 'Receipt R-000042', customerId: emma, why: 'receipt R-000042' })]);
		expect((await suggest('r42')).records.map(hit => hit.customerId)).toEqual([emma]);
		// "#vegan": a tag to filter by, never a bill; names starting with the text match.
		expect((await suggest('#vegan')).tags).toEqual([expect.objectContaining({ _id: vegan, name: 'Vegan', why: 'tag' })]);
		expect((await suggest('vege')).tags.map(hit => hit.name)).toEqual(['Vegetarian']);
		expect((await suggest('#veg')).tags.map(hit => hit.name)).toEqual(['Vegan', 'Vegetarian']);
		expect((await suggest('#veg')).customers).toEqual([]);
	});

	it('leaves archived and merged profiles out of name and contact hits, and opens a merged booking’s kept profile', async () => {
		const { t, owner, create, suggest } = await setup();
		const kept = await create('Emma Kept', { phone: '081 000 4821' });
		const archived = await create('Emma Archived', { phone: '081 111 4821' });
		const merged = await create('Emma Merged', { phone: '081 222 4821' });
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
		const orderId = await t.run(async ctx => {
			// A bill still on the merged profile (its merge hasn't moved it yet).
			await ctx.db.patch(merged, { mergedInto: kept, archivedAt: 1 });
			return await insertFixture(ctx, 'orders', { customerId: merged, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1 });
		});
		const { orderNumber } = (await t.run(ctx => ctx.db.get(orderId)))!;
		expect((await suggest('emma')).customers.map(hit => hit._id)).toEqual([kept]);
		expect((await suggest('4821')).customers.map(hit => hit._id)).toEqual([kept]);
		expect((await suggest(`#${orderNumber}`)).records).toEqual([expect.objectContaining({ customerId: kept, customerName: 'Emma Kept', archived: false, why: `bill #${orderNumber}, merged into this profile` })]);
		// The archived profile is still found by its ending in the Archived list.
		expect((await owner.query(api.pos.customers.listCustomers, { query: '4821', archived: true, paginationOpts: page() })).page.map(row => row._id).sort()).toEqual([archived, merged].sort());
	});

	it('opens the end of a merge chain for a bill, and says when a booking’s customer is archived', async () => {
		const { t, owner, create, suggest } = await setup();
		const first = await create('Emma First');
		const middle = await create('Emma Middle');
		const kept = await create('Emma Kept');
		const archived = await create('Kenji Archived');
		await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
		const propertyId = await t.run(ctx => ctx.db.insert('properties', {
			slug: 'garden-room', name: 'Garden Room', tagline: 'Quiet stay', description: '', pricePerNight: 500000, currency: 'THB', maxGuests: 2,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		}));
		const { chainBill, archivedBill } = await t.run(async ctx => {
			// first → middle → kept: a bill still on the first profile opens the last one.
			await ctx.db.patch(first, { mergedInto: middle, archivedAt: 1 });
			await ctx.db.patch(middle, { mergedInto: kept, archivedAt: 2 });
			const bill = (customerId: Id<'customers'>) => insertFixture(ctx, 'orders', { customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1 });
			await insertFixture(ctx, 'bookings', {
				propertyId, guestName: 'Kenji', guestPhone: '0819998888', guests: 1, nights: 1, checkIn: TODAY, checkOut: TODAY, subtotal: 500000, discountAmount: 0, total: 500000,
				currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, confirmationCode: 'CONF-2026-XYZ789', customerId: archived, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' },
			});
			return { chainBill: (await ctx.db.get(await bill(first)))!.orderNumber, archivedBill: (await ctx.db.get(await bill(archived)))!.orderNumber };
		});
		expect((await suggest(`#${chainBill}`)).records).toEqual([expect.objectContaining({ customerId: kept, customerName: 'Emma Kept', archived: false, why: `bill #${chainBill}, merged into this profile` })]);
		// Archived customers are left out of name hits, but a booking or bill still opens them, marked archived.
		expect((await suggest('kenji')).customers).toEqual([]);
		expect((await suggest('conf-2026-xyz789')).records).toEqual([expect.objectContaining({ kind: 'booking', customerId: archived, customerName: 'Kenji Archived', archived: true, why: 'booking CONF-2026-XYZ789' })]);
		expect((await suggest(`#${archivedBill}`)).records).toEqual([expect.objectContaining({ kind: 'bill', customerId: archived, archived: true, why: `bill #${archivedBill}` })]);
	});

	it('is company-wide only, and leaves bookings and tags out for a lens without stays or tags', async () => {
		const { manager, suggest, tag, create } = await setup();
		await create('Emma');
		await tag('Vegan');
		await expect(suggest('emma', manager)).rejects.toThrow(COMPANY_WIDE);
		lensOverride.current = viewer => viewer.role === 'owner' ? { ...ownerLens(), tagsView: false, stays: false } : null;
		expect((await suggest('vegan')).tags).toEqual([]);
	});
});

describe('phone endings in the directory list', () => {
	it('lists customers sharing an ending, narrows by more digits, and keeps the exact full-phone search', async () => {
		const { create, list } = await setup();
		const emma = await create('Emma', { phone: '081 234 4821' });
		const kenji = await create('Kenji', { phone: '+66 89 111 4821' });
		await create('Nadia', { phone: '082 555 1234' });
		expect((await list('4821')).page.map(row => row._id)).toEqual([kenji, emma]);
		expect((await list('48 21')).page.map(row => row._id)).toEqual([kenji, emma]);
		expect((await list('344821')).page.map(row => row._id)).toEqual([emma]);
		expect((await list('0812344821')).page.map(row => row._id)).toEqual([emma]);
		expect((await list('9999')).page).toEqual([]);
	});

	it('pages a shared ending with working cursors', async () => {
		const { t, list } = await setup();
		const ids = await t.run(async ctx => {
			const out: Id<'customers'>[] = [];
			for (let i = 0; i < 7; i++) out.push(await ctx.db.insert('customers', { name: `Guest ${i}`, phone: `08100${i}4821`, phoneDigits: `08100${i}4821`, phoneLast4: '4821', createdBy: 'seed', createdAt: i, updatedAt: i }));
			return out;
		});
		expect(await allIds(cursor => list('4821', undefined, false, page(3, cursor)))).toEqual([...ids].reverse());
		expect(await allIds(cursor => list('04821', undefined, false, page(2, cursor)))).toEqual([ids[0]]);
	});
});

describe('phone endings in Checkout', () => {
	it('shows a cashier who shares an ending with a masked contact, and keeps full details for full numbers, emails and names', async () => {
		const { cashier, manager, create, browse } = await setup();
		const emma = await create('Emma Clarke', { phone: '081 234 4821', email: 'emma@example.com' });
		const kenji = await create('Kenji Sato', { phone: '+66 89 111 4821', email: 'kenji@example.com' });
		const masked = (await browse('4821', cashier)).page;
		expect(masked.map(card => card._id)).toEqual([kenji, emma]);
		for (const card of masked) {
			expect(card).not.toHaveProperty('phone');
			expect(card).not.toHaveProperty('email');
		}
		expect(masked[1]).toMatchObject({ name: 'Emma Clarke', contact: { kind: 'phone', last4: '4821' } });
		expect((await browse('344821', cashier)).page).toEqual([expect.objectContaining({ _id: emma, contact: { kind: 'phone', last4: '4821' } })]);
		// A full number, an email or a name is the cashier's own lookup: full contact, as before.
		expect((await browse('0812344821', cashier)).page).toEqual([expect.objectContaining({ _id: emma, phone: '081 234 4821', email: 'emma@example.com' })]);
		expect((await browse('emma@example.com', cashier)).page).toEqual([expect.objectContaining({ _id: emma, phone: '081 234 4821' })]);
		expect((await browse('kenji', cashier)).page).toEqual([expect.objectContaining({ _id: kenji, phone: '+66 89 111 4821', email: 'kenji@example.com' })]);
		expect((await browse('kenji', cashier)).page[0]).not.toHaveProperty('contact');
		// Managers and owners keep full details on an ending search.
		expect((await browse('4821', manager)).page.map(card => card.phone)).toEqual(['+66 89 111 4821', '081 234 4821']);
		expect((await browse('4821')).page[0]).not.toHaveProperty('contact');
	});

	it('pages a 5- or 6-digit ending past the row limit, and keeps a reactive page’s range with its end cursor', async () => {
		const { t, browse } = await setup();
		const insert = (ctx: MutationCtx, i: number, digits: string) => ctx.db.insert('customers', { name: `Guest ${i}`, phone: digits, phoneDigits: digits, phoneLast4: digits.slice(-4), revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i });
		const matching = await t.run(async ctx => {
			// The two matches are the oldest, behind more than a page's limit of rows sharing the last 4 digits.
			const out = [await insert(ctx, 0, '0810054821'), await insert(ctx, 1, '0810154821')];
			for (let i = 0; i < ENDING_SCAN + 30; i++) await insert(ctx, 10 + i, `08${String(i).padStart(4, '0')}94821`);
			return out;
		});
		const first = await browse('54821', undefined, page(20));
		expect(first).toMatchObject({ page: [], isDone: false, pageStatus: 'SplitRequired' });
		expect(await allIds(cursor => browse('54821', undefined, page(20, cursor)))).toEqual([...matching].reverse());

		// usePaginatedQuery reruns a loaded page with its end cursor: a customer added inside the range joins it, nothing is skipped.
		const newer = await t.run(async ctx => [await insert(ctx, 900, '0819954821'), await insert(ctx, 901, '0819854821')]);
		const loaded = await browse('54821', undefined, page(1));
		expect(loaded.page.map(card => card._id)).toEqual([newer[1]]);
		await t.run(ctx => insert(ctx, 902, '0819754821'));
		const rerun = await browse('54821', undefined, { numItems: 1, cursor: null, endCursor: loaded.continueCursor });
		expect(rerun.page.map(card => card.name)).toEqual(['Guest 902', 'Guest 901']);
		expect(rerun.continueCursor).toBe(loaded.continueCursor);
	});
});

describe('writePhoneEndings', () => {
	it('fills every profile in batches until done, and is safe to run again', async () => {
		const { t, owner } = await setup();
		const ids = await t.run(async ctx => {
			const out: Id<'customers'>[] = [];
			for (let i = 0; i < 230; i++) {
				const phone = i % 10 === 0 ? undefined : `08${String(i).padStart(8, '0')}`;
				out.push(await ctx.db.insert('customers', { name: `Old ${i}`, phone, phoneDigits: phone, revision: 3, createdBy: 'seed', createdAt: i, updatedAt: i }));
			}
			return out;
		});
		const first = await t.mutation(internal.pos.customerSearch.writePhoneEndings, {});
		expect(first).toEqual({ checked: 200, written: 180, isDone: false });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		const rows = await t.run(async ctx => Promise.all(ids.map(id => ctx.db.get(id))));
		for (const row of rows) {
			expect(row!.phoneLast4).toBe(row!.phoneDigits?.slice(-4));
			// Only the search field: Checkout's reviewed revision and the edit time stay.
			expect(row!.revision).toBe(3);
		}
		expect(await t.mutation(internal.pos.customerSearch.writePhoneEndings, { cursor: null })).toEqual({ checked: 200, written: 0, isDone: false });
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		// A profile saved now gets its ending at once.
		const fresh = await owner.mutation(api.pos.customers.createCustomer, { name: 'Fresh', phone: '081 999 7777' });
		expect((await t.run(ctx => ctx.db.get(fresh)))!.phoneLast4).toBe('7777');
		await owner.mutation(api.pos.customers.updateCustomer, { customerId: fresh, expectedRevision: 0, name: 'Fresh', phone: '081 999 1212' });
		expect((await t.run(ctx => ctx.db.get(fresh)))!.phoneLast4).toBe('1212');
		await owner.mutation(api.pos.customers.updateCustomer, { customerId: fresh, expectedRevision: 1, name: 'Fresh' });
		expect((await t.run(ctx => ctx.db.get(fresh)))!.phoneLast4).toBeUndefined();
	});
});

const ownerLens = (): CustomerLens => ({
	directory: true, contact: true, edit: true, merge: true, stays: true, due: true, money: true, adjustCredit: true, finance: true,
	consent: true, chats: true, tagsView: true, tagsEdit: true, tagsManage: true, quickView: true,
	quickContact: true, quickStays: true, quickDue: true, quickBalances: true, queues: true, wishes: true,
});

/** A small deterministic generator, so a failing case can be replayed. */
function random(seed: number) {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) % 2147483648;
		return state / 2147483648;
	};
}

describe('combined filters', () => {
	/** `merged`: archived into another profile, its value moved there. `noRow`: a customer whose value row isn't written yet. */
	type Fact = { id: Id<'customers'>; archived: boolean; merged: boolean; noRow: boolean; tier: Tier; vip: boolean; bills: number; birthday?: string; consent: Set<ConsentChannel>; tags: Set<Id<'customerTags'>>; lastStay?: string; quietFrom?: string; spend: number };
	type Scope = 'all' | 'archived' | 'vip' | 'byLastStay' | 'lapsed' | 'bySpend';

	async function population(seed: number) {
		const s = await setup();
		const tags = [await s.tag('Honeymoon'), await s.tag('Sea view'), await s.tag('Vegan')];
		const next = random(seed);
		const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
		// Built in the test's own memory (a run returns Convex values only).
		const facts: Fact[] = [];
		await s.t.run(async ctx => {
			const out = facts;
			for (let i = 0; i < 48; i++) {
				const merged = i > 0 && i % 9 === 4;
				const archived = merged || next() < 0.15;
				const noRow = !merged && i % 8 === 3;
				const fact: Fact = {
					id: await ctx.db.insert('customers', { name: `Guest ${i}`, revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i, ...(archived ? { archivedAt: i + 1 } : {}), ...(merged ? { mergedInto: out[0].id } : {}) }),
					archived, merged, noRow, tier: pick(['none', 'bronze', 'silver', 'gold', 'platinum'] as const), vip: next() < 0.3, bills: next() < 0.3 ? 1 + Math.floor(next() * 3) : 0,
					birthday: next() < 0.5 ? `${pick(['01', '05', '12'])}-1${Math.floor(next() * 9)}` : undefined,
					consent: new Set((['email', 'whatsapp'] as const).filter(() => next() < 0.4)), tags: new Set(tags.filter(() => next() < 0.35)),
					lastStay: next() < 0.6 ? `2026-0${1 + Math.floor(next() * 9)}-1${Math.floor(next() * 9)}` : undefined,
					// Quiet for over a year (Lapsed), recently, or never stayed.
					quietFrom: pick([addDays(TODAY, -400 - i), addDays(TODAY, -30), undefined]),
					spend: Math.floor(next() * 50) * 10000,
				};
				if (fact.birthday) await ctx.db.patch(fact.id, { birthday: fact.birthday });
				// A merged profile keeps an inactive row with a tier of its own: the filters must not read it.
				if (!noRow) await setMetrics(ctx, fact.id, { tier: fact.tier, vip: fact.vip, active: !archived, spend: fact.spend, ...(fact.lastStay ? { lastStay: fact.lastStay } : {}), ...(fact.quietFrom ? { quietFrom: fact.quietFrom } : {}) });
				if (fact.bills) await setUnpaidBills(ctx, fact.id, fact.bills);
				for (const channel of ['email', 'whatsapp'] as const) {
					// A withdrawn grant counts as no consent: the latest event decides.
					if (fact.consent.has(channel)) await consent(ctx, fact.id, channel, true, 10 + i);
					else if (next() < 0.3) { await consent(ctx, fact.id, channel, true, 10 + i); await consent(ctx, fact.id, channel, false, 20 + i); }
				}
				let at = 1000 + i * 10;
				for (const tagId of fact.tags) await ctx.db.insert('customerTagLinks', { customerId: fact.id, tagId, addedBy: 'seed', addedAt: at++ });
				out.push(fact);
			}
		});
		return { ...s, tags, facts };
	}

	/** The reference: the same rules in plain JS over the facts. */
	function reference(facts: Fact[], scope: Scope, f: DirectoryFilters) {
		return facts.filter(fact => {
			if (scope === 'all' && fact.archived) return false;
			if (scope === 'archived' && !fact.archived) return false;
			// The value views list active value rows: none for archived profiles or customers without a row.
			if (scope !== 'all' && scope !== 'archived' && (fact.archived || fact.noRow)) return false;
			if (scope === 'vip' && !fact.vip) return false;
			if (scope === 'lapsed' && !(fact.quietFrom && fact.quietFrom < addDays(TODAY, -365))) return false;
			if (f.tags?.length && !(f.tagMode === 'all' ? f.tags.every(tag => fact.tags.has(tag)) : f.tags.some(tag => fact.tags.has(tag)))) return false;
			// A tier is read from the customer's own value row: none without one, and none for a merged profile.
			if (f.tiers?.length && (fact.merged || fact.noRow || !f.tiers.includes(fact.tier))) return false;
			if (f.unpaid && !fact.bills) return false;
			if (f.birthdayMonth !== undefined && fact.birthday?.slice(0, 2) !== String(f.birthdayMonth).padStart(2, '0')) return false;
			if (f.consent?.length && !f.consent.every(channel => fact.consent.has(channel))) return false;
			return true;
		}).map(fact => fact.id).sort();
	}

	it('matches a plain-JS reference for every combination, in All, Archived, VIP, Lapsed and the sorted views', async () => {
		const { list, values, tags, facts } = await population(7);
		const [honeymoon, sea, vegan] = tags;
		const cases: DirectoryFilters[] = [
			{ tags: [honeymoon] },
			{ tags: [honeymoon, sea] },
			{ tags: [honeymoon, sea], tagMode: 'all' },
			{ tags: [honeymoon, sea, vegan], tagMode: 'all' },
			{ tiers: ['gold', 'platinum'] },
			{ unpaid: true },
			{ birthdayMonth: 5 },
			{ consent: ['email'] },
			{ consent: ['email', 'whatsapp'] },
			{ tags: [sea, vegan], tiers: ['none', 'bronze', 'silver'], unpaid: true },
			{ tags: [vegan], birthdayMonth: 1, consent: ['whatsapp'] },
			{ tiers: ['silver'], unpaid: true, birthdayMonth: 12 },
		];
		// The cases must mean something: most of them match some customers, none match everyone.
		expect(cases.filter(f => reference(facts, 'all', f).length > 0).length).toBeGreaterThanOrEqual(9);
		expect(cases.every(f => reference(facts, 'all', f).length < facts.length)).toBe(true);
		// The population holds what the rules treat specially: merged profiles (with a tier of their own), customers without a value row, lapsed ones.
		expect(facts.filter(fact => fact.merged).length).toBeGreaterThanOrEqual(4);
		expect(facts.filter(fact => fact.noRow && !fact.archived).length).toBeGreaterThanOrEqual(3);
		expect(reference(facts, 'lapsed', {}).length).toBeGreaterThanOrEqual(5);
		expect(reference(facts, 'archived', {}).length).toBeGreaterThan(reference(facts, 'archived', { tiers: ['none', 'bronze', 'silver', 'gold', 'platinum'] }).length);
		for (const f of cases) {
			const label = JSON.stringify(f);
			expect((await allIds(cursor => list('', f, false, page(5, cursor)))).sort(), `all ${label}`).toEqual(reference(facts, 'all', f));
			expect((await allIds(cursor => list('', f, true, page(5, cursor)))).sort(), `archived ${label}`).toEqual(reference(facts, 'archived', f));
			for (const view of ['vip', 'byLastStay', 'lapsed', 'bySpend'] as const) {
				expect((await allIds(cursor => values(view, f, page(5, cursor)))).sort(), `${view} ${label}`).toEqual(reference(facts, view, f));
			}
		}
	});

	it('keeps a sorted view in its own order, and lists a tag filter on All most recently tagged first', async () => {
		const { list, values, tags, facts } = await population(11);
		const [honeymoon, sea] = tags;
		const f: DirectoryFilters = { tags: [honeymoon, sea] };
		const sorted = await allIds(cursor => values('byLastStay', f, page(4, cursor)));
		const lastStay = new Map(facts.map(fact => [fact.id, fact.lastStay ?? '']));
		expect(sorted.map(id => lastStay.get(id))).toEqual([...sorted.map(id => lastStay.get(id))].sort().reverse());
		const bySpend = await allIds(cursor => values('bySpend', f, page(4, cursor)));
		const spend = new Map(facts.map(fact => [fact.id, fact.spend]));
		expect(bySpend.length).toBeGreaterThan(3);
		expect(bySpend.map(id => spend.get(id))).toEqual([...bySpend.map(id => spend.get(id)!)].sort((a, b) => b - a));
		// Customers were tagged in the order they were added, so most recently tagged is newest first.
		const tagged = await allIds(cursor => list('', f, false, page(4, cursor)));
		const order = new Map(facts.map((fact, index) => [fact.id, index]));
		expect(tagged.map(id => order.get(id))).toEqual([...tagged.map(id => order.get(id)!)].sort((a, b) => b - a));
	});

	it('applies a single tag to both name and phone search hits', async () => {
		const { owner, create, list, tag } = await setup();
		const customerId = await create('Emma Clarke', { phone: '081 234 4821' });
		await create('Emma Chen', { phone: '089 111 4821' });
		const tagId = await tag('Vegan');
		await owner.mutation(api.pos.customerTags.addTag, { customerId, tagId });
		for (const query of ['Emma', '4821']) {
			expect((await list(query)).page).toHaveLength(2);
			expect((await list(query, { tags: [tagId] })).page.map(row => row._id)).toEqual([customerId]);
		}
	});

	it('checks the first 50 search hits against the filters and says when there were more', async () => {
		const { t, list } = await setup();
		await t.run(async ctx => {
			for (let i = 0; i < SEARCH_CHECKED + 5; i++) {
				const id = await ctx.db.insert('customers', { name: `Somchai ${i}`, revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i, ...(i % 2 ? { birthday: '05-01' } : {}) });
				await setMetrics(ctx, id, {});
			}
		});
		const result = await list('somchai', { birthdayMonth: 5 });
		expect(result).toMatchObject({ isDone: true, searchLimited: true, capped: false });
		expect(result.page.length).toBeLessThanOrEqual(SEARCH_CHECKED);
		expect(result.page.length).toBeGreaterThan(20);
		const few = await list('somchai 3', { birthdayMonth: 5 });
		expect(few.page.length).toBeGreaterThan(0);
	});
});

describe('read ceiling', () => {
	it('stops a page at the row ceiling, says it is capped, and the next pages still find the rest', async () => {
		const { t, list } = await setup();
		const matching = await t.run(async ctx => {
			// The matches are the oldest, behind more than a page's ceiling of rows that don't match.
			const out: Id<'customers'>[] = [];
			for (let i = 0; i < 3; i++) out.push(await ctx.db.insert('customers', { name: `Match ${i}`, birthday: '05-02', revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i }));
			for (let i = 0; i < FILTER_SCAN + 20; i++) await ctx.db.insert('customers', { name: `Other ${i}`, revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i });
			return out;
		});
		const first = await list('', { birthdayMonth: 5 });
		expect(first).toMatchObject({ page: [], isDone: false, capped: true });
		expect(await allIds(cursor => list('', { birthdayMonth: 5 }, false, page(20, cursor)))).toEqual([...matching].reverse());
	});

	it('caps a "has any" tag page over the merged tag links too, and lists each match once across pages', async () => {
		const { t, list, tag } = await setup();
		const [sea, vegan] = [await tag('Sea view'), await tag('Vegan')];
		const matching = await t.run(async ctx => {
			// The matches were tagged first (the oldest links), one of them with both tags; then more than a page's ceiling of other links.
			let at = 0;
			const link = (customerId: Id<'customers'>, tagId: Id<'customerTags'>) => ctx.db.insert('customerTagLinks', { customerId, tagId, addedBy: 'seed', addedAt: at++ });
			const out: Id<'customers'>[] = [];
			for (let i = 0; i < 3; i++) out.push(await ctx.db.insert('customers', { name: `Match ${i}`, birthday: '05-02', revision: 0, createdBy: 'seed', createdAt: i, updatedAt: i }));
			await link(out[0], sea);
			await link(out[1], vegan);
			await link(out[2], sea);
			await link(out[2], vegan);
			for (let i = 0; i < FILTER_SCAN + 20; i++) await link(await ctx.db.insert('customers', { name: `Other ${i}`, revision: 0, createdBy: 'seed', createdAt: 10 + i, updatedAt: 10 + i }), i % 2 ? sea : vegan);
			return out;
		});
		const f: DirectoryFilters = { tags: [sea, vegan], birthdayMonth: 5 };
		expect(await list('', f)).toMatchObject({ page: [], isDone: false, capped: true });
		// Most recently tagged first: Match 2 at its later (Vegan) link only.
		expect(await allIds(cursor => list('', f, false, page(20, cursor)))).toEqual([matching[2], matching[1], matching[0]]);
	});
});

describe('filter access', () => {
	it('refuses filters the viewer’s lens forbids, and anyone without the Customers pages', async () => {
		const { manager, list, values, tag } = await setup();
		const tagId = await tag('Vegan');
		await expect(manager.query(api.pos.customers.listCustomers, { query: '', archived: false, filters: { unpaid: true }, paginationOpts: page() })).rejects.toThrow(COMPANY_WIDE);
		lensOverride.current = viewer => viewer.role === 'owner' ? { ...ownerLens(), money: false, tagsView: false, consent: false, finance: false } : null;
		await expect(list('', { unpaid: true })).rejects.toThrow('The Has unpaid filter needs access to customer money.');
		await expect(list('', { tags: [tagId] })).rejects.toThrow('Filtering by tag needs access to customer tags.');
		await expect(list('', { consent: ['email'] })).rejects.toThrow('Filtering by consent needs access to customer consent.');
		await expect(values('bySpend')).rejects.toThrow('Sorting by spend needs access to customer money.');
		await expect(values('vip', { tiers: ['gold'] })).rejects.toThrow('The VIP view needs finance access.');
		// What the lens allows still works.
		expect(await list('', { tiers: ['gold'], birthdayMonth: 3 })).toMatchObject({ page: [], isDone: true });
		lensOverride.current = null;
		await expect(list('', { birthdayMonth: 13 })).rejects.toThrow('Choose a birthday month from 1 to 12.');
		await expect(list('', { tags: [tagId, tagId] })).rejects.toThrow('Choose each tag once.');
		await expect(list('', { tiers: ['gold', 'silver', 'gold'] })).rejects.toThrow('Choose each tier once.');
		await expect(values('byLastStay', { consent: ['email', 'email'] })).rejects.toThrow('Choose each consent channel once.');
	});
});
