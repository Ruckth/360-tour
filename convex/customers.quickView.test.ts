// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { resolveCommerceSettings } from './commerce/model';
import { readBudget, READ_BUDGET_RANGES } from './lib/readBudget';
import { requireStaff } from './auth/model';
import { staffCustomerLens } from './pos/private/customerAccess';
import { readQuickView } from './pos/private/customerQuickView';
import { resortMidnight, resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/**
 * Checkout's quick view for the front desk (Customers redesign PR 6). The core check walks every
 * field of the response for a cashier and a branch manager and fails on any path not on the allowed
 * list, so a field added to the reader without a decision never reaches the desk.
 */

const modules = import.meta.glob('./**/*.ts');
const DAY = 86_400_000;
const TODAY = resortTodayIso();
const day = (days: number) => resortTodayIso(Date.now() + days * DAY);
const { saleSwitches, paymentsMode, revision: settingsRevision, ...terms } = resolveCommerceSettings(null);
void saleSwitches;
void paymentsMode;
const COMPANY_WIDE = 'Customers is open to company-wide staff only until customers have branches.';

/** Marks every open bill as one Checkout can't take payment on yet (a coupon to review), for one test. */
const blocked = vi.hoisted(() => ({ on: false }));
vi.mock('./pos/private/openBills', async importOriginal => {
	const actual = await importOriginal<typeof import('./pos/private/openBills')>();
	return {
		...actual,
		readUnpaid: async (...args: Parameters<typeof actual.readUnpaid>) => {
			const read = await actual.readUnpaid(...args);
			return blocked.on ? { ...read, bills: read.bills.map(bill => ({ ...bill, state: 'couponReview' as const })) } : read;
		},
	};
});

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); blocked.on = false; });

/**
 * Every path a front-desk viewer may receive (`[]` marks an array item). Money appears only as a
 * bill's `due`, credit's `available`; `sessions` are package units; `start` and `validThrough` are times.
 */
const ALLOWED = new Set([
	'status', '_id', 'name', 'tier', 'contact', 'contact.kind', 'contact.last4', 'contact.masked', 'phone', 'email', 'partial',
	'tags', 'tags[]', 'tags[]._id', 'tags[].name', 'tags[].color',
	'stays', 'stays[]', 'stays[].villa', 'stays[].checkIn', 'stays[].checkOut', 'stays[].status', 'stays[].checkedIn',
	'visits', 'visits[]', 'visits[].service', 'visits[].start', 'visits[].status',
	'bills', 'bills[]', 'bills[]._id', 'bills[].title', 'bills[].due', 'bills[].currency', 'bills[].state',
	'balances', 'balances.credit', 'balances.credit[]', 'balances.credit[].branch', 'balances.credit[].available', 'balances.creditMerging',
	'balances.packages', 'balances.packages[]', 'balances.packages[].name', 'balances.packages[].branch', 'balances.packages[].sessions', 'balances.packages[].validThrough',
]);
/** The only paths that may hold a number. */
const NUMBERS = new Set(['bills[].due', 'balances.credit[].available', 'balances.packages[].sessions', 'visits[].start', 'balances.packages[].validThrough']);

/** Every path in `value`, each with its leaf, failing on a path off the allowed list. */
function walk(value: unknown, path = '', seen: string[] = []) {
	if (Array.isArray(value)) {
		for (const item of value) walk(item, `${path}[]`, seen);
		return seen;
	}
	if (value !== null && typeof value === 'object') {
		for (const [key, child] of Object.entries(value)) {
			const next = path ? `${path}.${key}` : key;
			expect(ALLOWED.has(next), `field ${next} is not on the quick view's allowed list`).toBe(true);
			// A key that is present is never undefined: absent fields leave the object.
			expect(child, `${next} is present but undefined`).not.toBeUndefined();
			seen.push(next);
			walk(child, next, seen);
		}
		return seen;
	}
	if (typeof value === 'number') expect(NUMBERS.has(path), `number at ${path}`).toBe(true);
	return seen;
}

async function setup(options: { credit?: boolean } = {}) {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	const stranger = t.withIdentity({ emailVerified: true, email: 'stranger@example.com', tokenIdentifier: 'issuer|stranger' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	const otherBranchId = await owner.run(ctx => seedTestBranch(ctx, 'other'));
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	if (options.credit) {
		await t.run(ctx => ctx.db.insert('commerceSettings', {
			key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts',
			saleSwitches: { products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off', credit: 'everyone' },
		}));
	}
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
		bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: 'Nicha Sutham', phone: '081 234 4821', email: 'nicha@example.com', notes: 'Private note: allergic' });
	const stay = (ctx: MutationCtx, checkIn: string, checkOut: string, fields: Partial<Doc<'bookings'>> = {}) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812344821', checkIn, checkOut, guests: 2, nights: 2, subtotal: 777700, discountAmount: 0, total: 777700,
		currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: 0, customerId, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' }, ...fields,
	});
	const visit = async (ctx: MutationCtx, start: number, fields: Partial<Doc<'appointments'>> = {}) => {
		const serviceId = await ctx.db.insert('services', { slug: `spa-${start}`, name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 333300, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
		const staffId = await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
		return insertFixture(ctx, 'appointments', {
			serviceId, staffId, start, end: start + 3_600_000, blockedUntil: start + 3_600_000, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'booked',
			paymentStatus: 'unpaid', price: 333300, currency: 'THB', confirmationCode: `APPT-${start}`, accessToken: 'test-only', createdAt: 1, serviceNameSnapshot: 'Thai massage', staffNameSnapshot: 'Nok',
			attendeeId: customerId, ...fields,
		});
	};
	const receipt = (ctx: MutationCtx, total: number) => insertFixture(ctx, 'orders', {
		customerId, status: 'paid', hasItems: true, itemCount: 1, total, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1,
	});
	const bill = async (ctx: MutationCtx, amount: number, fields: Partial<Doc<'orders'>> = {}) => {
		const orderId = await insertFixture(ctx, 'orders', { customerId, status: 'draft', hasItems: true, itemCount: 1, total: amount, due: amount, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 2, updatedAt: 2, ...fields });
		await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 1, unitPrice: amount, currency: 'THB', createdAt: 2 });
		return orderId;
	};
	const grant = async (ctx: MutationCtx, left: number, atBranch: Id<'branches'>, name: string, expiresAt = Date.now() + 90 * DAY) => {
		const orderId = await receipt(ctx, 500000);
		const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'package', name, qty: 1, unitPrice: 500000, currency: 'THB', createdAt: 1 });
		const packageId = await ctx.db.insert('packages', { name, status: 'active', sort: 0, revision: 0 });
		const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name, price: 500000, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
		return ctx.db.insert('sessionGrants', {
			ownerId: customerId, packageVersionId, branchId: atBranch, orderId, lineId, contentKey: 'massage', total: 5, used: 5 - left, paidUnits: left, goodwillUnits: 0,
			paidShare: 500000, returnedUnits: 0, expiresAt, issuedTerms: { expiresAt, serviceIds: [], allowTransfer: true }, settingsRevision, terms, revision: 1, grantServiceIds: [],
		});
	};
	const credit = (ctx: MutationCtx, atBranch: Id<'branches'>, paidBalance: number) => ctx.db.insert('vouchers', {
		faceValue: 0, paidBalance, goodwillBalance: 0, issuedExpiresAt: null, effectiveExpiresAt: null, status: 'active',
		branchId: atBranch, customerId, source: { kind: 'credit' }, revision: 0, settingsRevision, terms,
	});
	const quick = (client: typeof owner, id: Id<'customers'> = customerId, today = TODAY) => client.query(api.pos.customers.customerQuickView, { customerId: id, today });
	return { t, owner, manager, cashier, stranger, branchId, otherBranchId, customerId, stay, visit, receipt, bill, grant, credit, quick };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** A customer with something in every section, plus money the desk must never see (spend, stay and visit prices, notes). */
async function fullCustomer(s: Setup) {
	const tagId = await s.owner.mutation(api.pos.customerTags.createTag, { name: 'Honeymoon', color: 'rose' });
	await s.owner.mutation(api.pos.customerTags.addTag, { customerId: s.customerId, tagId });
	await s.t.run(async ctx => {
		await s.stay(ctx, day(-1), day(1), { stayStatus: 'checked_in' });
		await s.stay(ctx, day(10), day(12));
		await s.stay(ctx, day(20), day(22), { status: 'cancelled' });
		await s.stay(ctx, day(-9), day(-7), { stayStatus: 'checked_out' });
		await s.visit(ctx, Date.now() + DAY);
		await s.visit(ctx, Date.now() + 2 * DAY, { status: 'cancelled' });
		await s.receipt(ctx, 999_999_00);
		await s.bill(ctx, 1000);
		await s.bill(ctx, 2000, { stockBranchId: s.otherBranchId });
		await s.grant(ctx, 3, s.branchId, 'Spa 5');
		await s.grant(ctx, 2, s.otherBranchId, 'Far spa');
		await s.credit(ctx, s.branchId, 45000);
		await s.credit(ctx, s.otherBranchId, 66600);
	});
	await s.t.mutation(internal.pos.customerValue.refreshOne, { customerId: s.customerId });
}

describe('pos.customers.customerQuickView: allowed fields only', () => {
	it.each(['cashier', 'manager'] as const)('gives a %s only the allowed fields, and no money beyond what is due and usable', async role => {
		const s = await setup({ credit: true });
		await fullCustomer(s);
		const view = await s.quick(s[role]);
		const paths = walk(view);
		// Every section is there for front desk.
		for (const section of ['tier', 'contact', 'tags', 'stays', 'visits', 'bills', 'balances']) expect(paths, section).toContain(section);
		const text = JSON.stringify(view);
		// Lifetime spend, stay and visit prices and notes never reach the desk.
		for (const hidden of ['99999900', '777700', '333300', 'Private note', 'allergic', 'revision', 'createdBy', 'mergeProgress']) expect(text, hidden).not.toContain(hidden);
		expect(view).toMatchObject({ status: 'active', name: 'Nicha Sutham', contact: { kind: 'phone', last4: '4821' }, tags: [{ name: 'Honeymoon', color: 'rose' }], partial: false });
		if (view?.status !== 'active') throw new Error('expected an active view');
		// Contact as Checkout search gives each role: full for managers, masked for cashiers.
		if (role === 'cashier') {
			expect('phone' in view || 'email' in view).toBe(false);
			expect(text).not.toContain('nicha@example.com');
			expect(text).not.toContain('081 234');
		} else expect(view).toMatchObject({ phone: '081 234 4821', email: 'nicha@example.com' });
		// Current stay first, then upcoming; the cancelled and checked-out ones are left out.
		expect(view.stays).toEqual([
			{ villa: 'Pool Villa', checkIn: day(-1), checkOut: day(1), status: 'confirmed', checkedIn: true },
			{ villa: 'Pool Villa', checkIn: day(10), checkOut: day(12), status: 'confirmed', checkedIn: false },
		]);
		expect(view.visits).toEqual([expect.objectContaining({ service: 'Thai massage', status: 'booked' })]);
		// Open bills at this till's branch only, priced live.
		expect(view.bills).toEqual([expect.objectContaining({ due: 1000, currency: 'THB', state: 'due' })]);
		// Credit and packages at the viewer's branch only.
		expect(view.balances).toEqual({ credit: [{ branch: expect.any(String), available: 45000 }], creditMerging: false, packages: [expect.objectContaining({ name: 'Spa 5', sessions: 3 })] });
		expect(text).not.toContain('Far spa');
		expect(text).not.toContain('66600');
	});

	it('shows the owner every branch, as company scope covers them', async () => {
		const s = await setup({ credit: true });
		await fullCustomer(s);
		const view = await s.quick(s.owner);
		if (view?.status !== 'active') throw new Error('expected an active view');
		walk(view);
		expect(view.bills?.map(bill => bill.due).sort()).toEqual([1000, 2000]);
		expect(view.balances?.credit?.map(item => item.available).sort()).toEqual([45000, 66600]);
		expect(view.balances?.packages.map(item => item.name).sort()).toEqual(['Far spa', 'Spa 5']);
	});

	it('leaves credit out (null) while credit is switched off for the till, and says when lists were cut', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			await s.credit(ctx, s.branchId, 45000);
			for (let i = 0; i < 6; i++) await s.stay(ctx, day(10 + i * 3), day(11 + i * 3));
		});
		const view = await s.quick(s.cashier);
		if (view?.status !== 'active') throw new Error('expected an active view');
		walk(view);
		expect(view.balances?.credit).toBeNull();
		expect(view.stays).toHaveLength(5);
		expect(view.partial).toBe(true);
		expect(JSON.stringify(view)).not.toContain('45000');
	});

	it('names the bill only, without an amount, while Checkout could not take payment on it', async () => {
		const s = await setup();
		await s.t.run(ctx => s.bill(ctx, 1500));
		expect(await s.quick(s.cashier)).toMatchObject({ bills: [{ due: 1500, state: 'due' }] });
		blocked.on = true;
		const view = await s.quick(s.cashier);
		walk(view);
		expect(view).toMatchObject({ bills: [{ due: null, state: 'couponReview' }] });
		expect(JSON.stringify(view)).not.toContain('1500');
	});
});

describe('pos.customers.customerQuickView: dates and branches the server decides', () => {
	it('uses the server date even if the till is only a day out', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			await s.stay(ctx, day(-30), day(-28));
			await s.visit(ctx, resortMidnight(TODAY) - 2 * 3_600_000);
			await s.stay(ctx, day(-2), TODAY);
			// Ended a few hours ago: usable at resort midnight, not now.
			await s.grant(ctx, 2, s.branchId, 'Ended spa', Date.now() - 60_000);
			await s.stay(ctx, day(3), day(5));
		});
		const honest = await s.quick(s.cashier);
		for (const tampered of [day(-1), day(1), day(-29), '2000-01-01', day(400)]) {
			const view = await s.quick(s.cashier, s.customerId, tampered);
			expect(view, tampered).toEqual(honest);
		}
		expect(honest).toMatchObject({ stays: [{ checkIn: day(-2) }, { checkIn: day(3) }], visits: [], balances: { packages: [] } });
	});

	it('keeps overdue checked-in guests visible behind more recent cancellations and flags a capped scan', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			await s.stay(ctx, day(-10), day(-8), { stayStatus: 'checked_in' });
			for (let i = 0; i < 6; i++) await s.stay(ctx, day(-i), day(1), { status: 'cancelled' });
		});
		expect(await s.quick(s.cashier)).toMatchObject({ stays: [{ checkIn: day(-10), checkedIn: true }] });
		await s.t.run(async ctx => {
			for (let i = 0; i < 50; i++) await s.stay(ctx, TODAY, day(1), { status: 'cancelled' });
		});
		expect(await s.quick(s.cashier)).toMatchObject({ partial: true });
	});

	it('stops visit and package reads when the merged-profile lookup spends the remaining budget', async () => {
		const s = await setup();
		await s.cashier.run(async ctx => {
			const staff = await requireStaff(ctx, 'checkout');
			const customer = (await ctx.db.get(s.customerId))!;
			readBudget(ctx).ranges = READ_BUDGET_RANGES - 2;
			const view = await readQuickView(ctx, customer, staff, staffCustomerLens(staff), TODAY, Date.now());
			expect(view).toMatchObject({ partial: true, visits: null, balances: null });
			expect(readBudget(ctx).ranges).toBeLessThanOrEqual(READ_BUDGET_RANGES + 1);
		});
	});

	it("leaves out a bill held only by another branch's credit, as Checkout won't open it at this till", async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			await s.bill(ctx, 1000);
			await s.bill(ctx, 3000, { creditBranchId: s.otherBranchId });
			await s.bill(ctx, 4000, { creditBranchId: s.branchId });
		});
		const view = await s.quick(s.cashier);
		walk(view);
		expect(view).toMatchObject({ status: 'active' });
		if (view?.status !== 'active') return;
		expect(view.bills?.map(bill => bill.due).sort()).toEqual([1000, 4000]);
		const owner = await s.quick(s.owner);
		if (owner?.status !== 'active') throw new Error('expected an active view');
		expect(owner.bills?.map(bill => bill.due).sort()).toEqual([1000, 3000, 4000]);
	});
});

describe('pos.customers.customerQuickView: access', () => {
	it('is for desk staff only: no grant and signed out are refused, and getCustomer stays closed to cashiers', async () => {
		const s = await setup();
		await expect(s.quick(s.stranger)).rejects.toThrow('Not authorized');
		await expect(s.t.query(api.pos.customers.customerQuickView, { customerId: s.customerId, today: TODAY })).rejects.toThrow('Not authenticated');
		await expect(s.cashier.query(api.pos.customers.getCustomer, { customerId: s.customerId })).rejects.toThrow('Not authorized');
		await expect(s.cashier.query(api.pos.customers.customerQuickView, { customerId: s.customerId, today: 'soon' })).rejects.toThrow('Invalid date');
	});

	it('returns null for a customer that no longer exists', async () => {
		const s = await setup();
		await s.t.run(ctx => ctx.db.delete(s.customerId));
		expect(await s.quick(s.cashier)).toBeNull();
	});

	it('gives an archived profile its name only', async () => {
		const s = await setup();
		await fullCustomer(s);
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: s.customerId, archived: true, expectedRevision: 0 });
		for (const client of [s.cashier, s.manager]) expect(await s.quick(client)).toEqual({ status: 'archived', name: 'Nicha Sutham' });
	});

	it('gives a merged profile its name and the kept profile, only while the kept one is a live customer', async () => {
		const s = await setup();
		const keptId = await s.owner.mutation(api.pos.customers.createCustomer, { name: 'Nicha S.' });
		await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: s.customerId, destinationId: keptId, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'quick-merge' });
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.quick(s.cashier)).toEqual({ status: 'merged', name: 'Nicha Sutham', keptId });
		const kept = await s.t.run(ctx => ctx.db.get(keptId));
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: keptId, archived: true, expectedRevision: kept!.revision ?? 0 });
		expect(await s.quick(s.cashier)).toEqual({ status: 'merged', name: 'Nicha Sutham', keptId: null });
	});
});

describe('front desk tags (D1)', () => {
	it('lets a cashier add and remove a tag from the list, shown in the quick view, but never create one', async () => {
		const s = await setup();
		const tagId = await s.owner.mutation(api.pos.customerTags.createTag, { name: 'Late check-out', color: 'blue' });
		await s.cashier.mutation(api.pos.customerTags.addTag, { customerId: s.customerId, tagId });
		const view = await s.quick(s.cashier);
		expect(view).toMatchObject({ tags: [{ _id: tagId, name: 'Late check-out', color: 'blue' }] });
		await s.cashier.mutation(api.pos.customerTags.removeTag, { customerId: s.customerId, tagId });
		expect(await s.quick(s.cashier)).toMatchObject({ tags: [] });
		await expect(s.cashier.mutation(api.pos.customerTags.createTag, { name: 'Desk made', color: 'teal' })).rejects.toThrow(COMPANY_WIDE);
		await expect(s.cashier.mutation(api.pos.customerTags.createTag, { name: 'Desk made', color: 'teal', customerId: s.customerId })).rejects.toThrow(COMPANY_WIDE);
	});

	it('gives front desk the active list without customer counts, and refuses them the archived list', async () => {
		const s = await setup();
		const tagId = await s.owner.mutation(api.pos.customerTags.createTag, { name: 'Late check-out', color: 'blue' });
		await s.owner.mutation(api.pos.customerTags.addTag, { customerId: s.customerId, tagId });
		for (const client of [s.cashier, s.manager]) {
			const listed = await client.query(api.pos.customerTags.listTags, {});
			expect(listed).toEqual([{ _id: tagId, name: 'Late check-out', color: 'blue', archived: false, mergingInto: null }]);
			await expect(client.query(api.pos.customerTags.listTags, { archived: true })).rejects.toThrow(COMPANY_WIDE);
		}
		expect(await s.owner.query(api.pos.customerTags.listTags, {})).toEqual([expect.objectContaining({ _id: tagId, customers: 1 })]);
		expect(await s.owner.query(api.pos.customerTags.listTags, { archived: true })).toEqual([]);
	});
});
