// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { FunctionReturnType } from 'convex/server';
import type { Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { addDays } from './shared/dates';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { commerceTermsOf, resolveCommerceSettings } from './commerce/model';
import { resortMidnight } from './shared/time';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const commerceSettings = resolveCommerceSettings(null);
const settingsRevision = commerceSettings.revision;
const terms = commerceTermsOf(commerceSettings);
const today = () => resortTodayIso();
const day = (offset: number) => addDays(today(), offset);

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const guestIdentity = (name: string, email: string, verified = true) => ({ tokenIdentifier: `https://clerk.test|${name}`, subject: name, issuer: 'https://clerk.test', email, emailVerified: verified });

async function setup() {
	const t = convexTest({ schema, modules });
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner', name: 'Mali' });
	await owner.run(ctx => seedTestBranch(ctx));
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'hill-villa', name: 'Hill Villa', tagline: '', description: '', pricePerNight: 1, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const customer = (name: string, email: string | undefined, extra: { notes?: string; archivedAt?: number; mergedInto?: Id<'customers'> } = {}) => t.run(ctx => ctx.db.insert('customers', {
		name, email, emailNormalized: email?.toLowerCase(), revision: 0, createdBy: 'owner@example.com', createdAt: 1_700_000_000_000, updatedAt: 1, ...extra,
	}));
	const stay = (customerId: Id<'customers'> | undefined, fields: { checkIn: string; checkOut: string; adminNotes?: string; status?: 'pending' | 'confirmed' | 'cancelled' | 'completed'; currency?: string }) => t.run((ctx: MutationCtx) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 2, subtotal: 400000, discountAmount: 0, total: 400000, currency: fields.currency ?? 'THB',
		paymentStatus: 'paid', status: fields.status ?? 'confirmed', createdAt: 0, confirmationCode: `C-${fields.checkIn}`, checkIn: fields.checkIn, checkOut: fields.checkOut,
		...(fields.adminNotes ? { adminNotes: fields.adminNotes } : {}),
		...(customerId ? { customerId, customerLink: { source: 'staff' as const, at: 1, by: 'owner@example.com' } } : {}),
	}));
	return { t, owner, propertyId, customer, stay };
}

describe('guest identity', () => {
	it('requires a verified email and never links an unverified one', async () => {
		const { t, customer } = await setup();
		await customer('Nicha', 'nicha@example.com');
		const guest = t.withIdentity(guestIdentity('nicha', 'nicha@example.com', false));
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'email_unverified', canClaim: false });
		expect(await guest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'email_unverified' });
		expect(await guest.query(api.pos.guestAccount.overview, { today: today() })).toBeNull();
		expect(await t.run(ctx => ctx.db.query('guestAccounts').collect())).toHaveLength(0);
	});

	it('refuses signed-out callers', async () => {
		const { t } = await setup();
		await expect(t.query(api.pos.guestAccount.account, {})).rejects.toThrow('Not authenticated');
		await expect(t.query(api.pos.guestAccount.bookings, { today: today() })).rejects.toThrow('Not authenticated');
	});

	it('links exactly one active record with the verified email, case-insensitively, and only once', async () => {
		const { t, customer } = await setup();
		const id = await customer('Nicha Sutham', 'Nicha@Example.com');
		const guest = t.withIdentity(guestIdentity('nicha', 'NICHA@example.com '));
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'not_claimed', canClaim: true });
		expect(await guest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked', name: 'Nicha Sutham', email: 'nicha@example.com' });
		expect(await guest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
		const bindings = await t.run(ctx => ctx.db.query('guestAccounts').collect());
		expect(bindings).toMatchObject([{ customerId: id, subject: 'nicha', tokenIdentifier: 'https://clerk.test|nicha' }]);
		// A second Clerk user with the same verified email cannot take the record.
		const other = t.withIdentity(guestIdentity('impostor', 'nicha@example.com'));
		expect(await other.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'claimed_elsewhere' });
		expect(await other.query(api.pos.guestAccount.profile, {})).toBeNull();
	});

	it('never links a shared email, an archived or merged record, or a missing one', async () => {
		const { t, customer } = await setup();
		await customer('Parent', 'family@example.com');
		await customer('Child', 'family@example.com');
		const family = t.withIdentity(guestIdentity('family', 'family@example.com'));
		expect(await family.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'ambiguous', canClaim: false });

		await customer('Gone', 'gone@example.com', { archivedAt: 5 });
		expect(await t.withIdentity(guestIdentity('gone', 'gone@example.com')).mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'no_match' });
		const kept = await customer('Kept', 'kept@example.com');
		await customer('Old', 'old@example.com', { mergedInto: kept });
		expect(await t.withIdentity(guestIdentity('old', 'old@example.com')).mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'no_match' });
		expect(await t.withIdentity(guestIdentity('nobody', 'nobody@example.com')).mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'no_match' });
		expect(await t.run(ctx => ctx.db.query('guestAccounts').collect())).toHaveLength(0);
	});

	it('stops serving data when staff change the record email, and staff can remove the link', async () => {
		const { t, owner, customer } = await setup();
		const id = await customer('Nicha', 'nicha@example.com');
		const guest = t.withIdentity(guestIdentity('nicha', 'nicha@example.com'));
		await guest.mutation(api.pos.guestAccount.claim, {});
		await t.run(ctx => ctx.db.patch(id, { email: 'someone@example.com', emailNormalized: 'someone@example.com' }));
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'contact_changed' });
		expect(await guest.query(api.pos.guestAccount.profile, {})).toBeNull();
		await expect(guest.mutation(api.pos.guestAccount.updateName, { name: 'X', expectedRevision: 0 })).rejects.toThrow('Connect your guest account first.');
		await t.run(ctx => ctx.db.patch(id, { email: 'nicha@example.com', emailNormalized: 'nicha@example.com' }));
		const binding = await owner.query(api.pos.guestAccount.linkStatus, { customerId: id });
		expect(binding).toMatchObject({ email: 'nicha@example.com' });
		expect(await owner.mutation(api.pos.guestAccount.removeLink, { customerId: id, expectedBinding: binding!.id })).toEqual({ removed: true });
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'not_claimed' });
		// The guest cannot call the staff endpoints.
		await expect(guest.mutation(api.pos.guestAccount.removeLink, { customerId: id, expectedBinding: binding!.id })).rejects.toThrow();
	});

	it('follows a merge to the kept record when it carries the same email', async () => {
		const { t, owner, customer, stay } = await setup();
		const source = await customer('Nicha', 'nicha@example.com');
		const guest = t.withIdentity(guestIdentity('nicha', 'nicha@example.com'));
		await guest.mutation(api.pos.guestAccount.claim, {});
		await stay(source, { checkIn: day(10), checkOut: day(12) });
		const kept = await customer('Nicha Sutham', 'nicha@example.com');
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'ambiguous' });
		await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-guest-account' });
		const holder = await owner.query(api.pos.guestAccount.linkStatus, { customerId: kept });
		expect(holder?.email).toBe('nicha@example.com');
		const secondLogin = t.withIdentity(guestIdentity('another-login', 'nicha@example.com'));
		expect(await secondLogin.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'claimed_elsewhere' });
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'linked', name: 'Nicha Sutham' });
		// The stay left on the merged record is still the guest's.
		expect((await guest.query(api.pos.guestAccount.bookings, { today: today() }))?.current).toHaveLength(1);
	});
});

describe('guest data', () => {
	async function twoGuests() {
		const base = await setup();
		const a = await base.customer('Nicha', 'nicha@example.com', { notes: 'STAFF-ONLY prefers sea view; slow payer' });
		const b = await base.customer('Somchai', 'somchai@example.com');
		const nicha = base.t.withIdentity(guestIdentity('nicha', 'nicha@example.com'));
		const somchai = base.t.withIdentity(guestIdentity('somchai', 'somchai@example.com'));
		await nicha.mutation(api.pos.guestAccount.claim, {});
		await somchai.mutation(api.pos.guestAccount.claim, {});
		return { ...base, a, b, nicha, somchai };
	}

	it('lists only the guest’s own bookings, without staff notes, and hides others’ bookings by key', async () => {
		const { nicha, somchai, a, b, stay } = await twoGuests();
		await stay(a, { checkIn: day(5), checkOut: day(7), adminNotes: 'STAFF-ONLY vip upsell' });
		await stay(a, { checkIn: day(-20), checkOut: day(-17) });
		await stay(a, { checkIn: day(-40), checkOut: day(-38), status: 'cancelled' });
		const theirs = await stay(b, { checkIn: day(3), checkOut: day(4) });
		const list = await nicha.query(api.pos.guestAccount.bookings, { today: today() });
		expect(list?.current.map(row => [row.status, row.from])).toEqual([['upcoming', day(5)]]);
		expect(list?.past.map(row => row.status)).toEqual(['completed', 'cancelled']);
		expect(JSON.stringify(list)).not.toContain('STAFF-ONLY');
		const detail = await nicha.query(api.pos.guestAccount.booking, { key: list!.current[0].key });
		expect(detail).toMatchObject({ row: { title: 'Hill Villa', status: 'upcoming' }, nights: 2, money: { currency: 'THB', total: 400000, paid: 400000, owed: 0 } });
		expect(JSON.stringify(detail)).not.toContain('STAFF-ONLY');
		expect(JSON.stringify(detail)).not.toContain('accessToken');
		expect(await nicha.query(api.pos.guestAccount.booking, { key: `stay:${theirs}` })).toBeNull();
		expect(await nicha.query(api.pos.guestAccount.booking, { key: 'stay:not-an-id' })).toBeNull();
		expect(await nicha.query(api.pos.guestAccount.booking, { key: 'order:x' })).toBeNull();
		expect((await somchai.query(api.pos.guestAccount.bookings, { today: today() }))?.current.map(row => row.from)).toEqual([day(3)]);
	});

	it('returns range-offer cancellation policy on both stay and service booking details', async () => {
		const { t, nicha, a, stay } = await twoGuests();
		const stayId = await stay(a, { checkIn: day(8), checkOut: day(10) });
		const serviceId = await t.run(async ctx => {
			await ctx.db.patch(stayId, {
				rangeOffer: {
					version: 'v1', propertyName: 'Hill Villa', propertySlug: 'hill-villa', checkIn: day(8), checkOut: day(10), nights: 2,
					currency: 'THB', minimum: 150000, maximum: 250000, deposit: 100000, minimumTotal: 300000, maximumTotal: 500000,
					dueNow: 100000, conditions: 'Seasonal rate', termsVersion: 'v1', cancellationPolicy: 'Stay range policy text', directDiscountPercent: 0,
				},
			});
			const svcId = await ctx.db.insert('services', { slug: 'yacht', name: 'Yacht', description: '', category: 'Sea', durationMin: 120, bufferMin: 0, price: 800000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
			const staffId = await ctx.db.insert('staff', { name: 'Captain', role: 'Skipper', color: '#123', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
			const start = Date.now() + 5 * 86_400_000;
			return insertFixture(ctx, 'appointments', {
				serviceId: svcId, staffId, attendeeId: a, start, end: start + 7_200_000, blockedUntil: start + 7_200_000,
				guestName: 'Nicha', guestPhone: '0812345678', source: 'web', status: 'booked', paymentStatus: 'unpaid',
				price: 800000, currency: 'THB', confirmationCode: 'SVC-RANGE', accessToken: 'tok', createdAt: 1,
				rangeOffer: {
					version: 'v1', serviceId: svcId, serviceSlug: 'yacht', serviceName: 'Yacht', durationMin: 120, start,
					currency: 'THB', minimum: 700000, maximum: 900000, deposit: 200000, dueNow: 200000, conditions: 'Weather dependent',
					cancellationPolicy: 'Service range policy text',
				},
			});
		});
		expect((await nicha.query(api.pos.guestAccount.booking, { key: `stay:${stayId}` }))?.cancellationPolicy).toBe('Stay range policy text');
		expect((await nicha.query(api.pos.guestAccount.booking, { key: `service:${serviceId}` }))?.cancellationPolicy).toBe('Service range policy text');
	});

	it('shows the policy saved on a chat or desk stay, in the order the pay page and staff use', async () => {
		const { t, nicha, a, stay } = await twoGuests();
		const saved = await stay(a, { checkIn: day(8), checkOut: day(10) });
		const blank = await stay(a, { checkIn: day(12), checkOut: day(14) });
		const ranged = await stay(a, { checkIn: day(16), checkOut: day(18) });
		const unsaved = await stay(a, { checkIn: day(20), checkOut: day(22) });
		const snapshot = (cancellationText: string | null) => ({ policyRevision: 1, cancellationText, checkInLocal: '14:00', checkOutLocal: '11:00', at: 1 });
		await t.run(async ctx => {
			await ctx.db.patch(saved, { policySnapshot: snapshot('Full refund up to 7 days before arrival.') });
			await ctx.db.patch(blank, { policySnapshot: snapshot(null) });
			await ctx.db.patch(ranged, {
				termsAcceptance: { version: 'v1', termsVersion: 'v1', locale: 'en', cancellationPolicy: 'Agreed on the booking form', acceptedAt: 1, via: 'booking_form' },
				rangeOffer: {
					version: 'v2', propertyName: 'Hill Villa', propertySlug: 'hill-villa', checkIn: day(16), checkOut: day(18), nights: 2,
					currency: 'THB', minimum: 150000, maximum: 250000, deposit: 100000, minimumTotal: 300000, maximumTotal: 500000,
					dueNow: 100000, conditions: 'Seasonal rate', termsVersion: 'v1', cancellationPolicy: 'Re-quoted offer policy', directDiscountPercent: 0,
				},
			});
		});
		const policy = async (id: Id<'bookings'>) => (await nicha.query(api.pos.guestAccount.booking, { key: `stay:${id}` }))?.cancellationPolicy;
		expect(await policy(saved)).toBe('Full refund up to 7 days before arrival.');
		// A saved blank policy ('': none was set) differs from a stay saved before snapshots (null: not recorded).
		expect(await policy(blank)).toBe('');
		expect(await policy(unsaved)).toBeNull();
		expect(await policy(ranged)).toBe('Re-quoted offer policy');
	});

	it('keeps the nearest stay on the overview and pages every reservation for this guest', async () => {
		const { nicha, a, b, stay } = await twoGuests();
		for (let offset = 1; offset <= 55; offset++) {
			await stay(a, { checkIn: day(offset), checkOut: day(offset + 1) });
		}
		const past = await stay(a, { checkIn: day(-5), checkOut: day(-4), status: 'pending' });
		const other = await stay(b, { checkIn: day(90), checkOut: day(91) });
		expect((await nicha.query(api.pos.guestAccount.overview, { today: today() }))?.bookings).toMatchObject({ more: true, next: { from: day(1) } });
		const rows = new Set<string>();
		let cursor: string | null = null;
		do {
			const batch: FunctionReturnType<typeof api.pos.guestAccount.bookingHistory> = await nicha.query(api.pos.guestAccount.bookingHistory, { kind: 'stay', paginationOpts: { numItems: 10, cursor } });
			for (const row of batch.page) {
				expect(rows.has(row.key)).toBe(false);
				rows.add(row.key);
				if (row.key === `stay:${past}`) expect(row.status).toBe('ended');
			}
			cursor = batch.isDone ? null : batch.continueCursor;
		} while (cursor !== null);
		expect(rows.size).toBe(56);
		expect(rows.has(`stay:${other}`)).toBe(false);
	});

	it('shows the overview with a real empty state and no staff notes', async () => {
		const { nicha } = await twoGuests();
		const overview = await nicha.query(api.pos.guestAccount.overview, { today: today() });
		expect(overview).toMatchObject({ name: 'Nicha', membership: null, bookings: { active: 0, current: null, next: null }, points: { program: 'none', balance: 0, expiresOn: null } });
		expect(JSON.stringify(await nicha.query(api.pos.guestAccount.profile, {}))).not.toContain('STAFF-ONLY');
		expect(await nicha.query(api.pos.guestAccount.wallet, { today: today() })).toEqual({ membership: null, items: [], partial: false });
		expect(await nicha.query(api.pos.guestAccount.bills, { today: today() })).toEqual({ bills: [], totals: [], pendingReview: 0, more: false });
		await expect(nicha.query(api.pos.guestAccount.overview, { today: 'yesterday' })).rejects.toThrow('Invalid date');
	});

	it('prices open bills per currency and never totals across currencies', async () => {
		const { t, nicha, somchai, a } = await twoGuests();
		await t.run(async ctx => {
			// Products are on sale: a bill with one is priced only while Checkout would take payment for it.
			await ctx.db.insert('commerceSettings', { key: 'default', ...commerceSettings, saleSwitches: { ...commerceSettings.saleSwitches, products: 'everyone' } });
			const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
			const productId = await ctx.db.insert('products', { categoryId, name: 'Spa oil', status: 'active', vatProfile: 'standard', options: [], minPrice: 50000, maxPrice: 50000, variantCount: 1, sort: 0, revision: 0 });
			const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Spa oil', price: 50000, status: 'active', revision: 0 });
			for (const [currency, amount] of [['USD', 12000], ['THB', 50000]] as const) {
				const orderId = await insertFixture(ctx, 'orders', { customerId: a, status: 'draft', hasItems: true, itemCount: 1, total: amount, due: amount, currency, revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
				// Products sell in baht; a bill in another currency holds typed-in extras.
				await insertFixture(ctx, 'orderLines', { orderId, name: 'Spa oil', qty: 1, unitPrice: amount, currency, createdAt: 1, ...(currency === 'THB' ? { kind: 'product', catalogUnitPrice: amount, variantId } : { kind: 'extra' }) });
			}
		});
		const result = await nicha.query(api.pos.guestAccount.bills, { today: today() });
		expect(result?.bills.map(bill => [bill.currency, bill.state, bill.due]).sort()).toEqual([['THB', 'due', 50000], ['USD', 'due', 12000]]);
		expect(result?.totals.sort((x, y) => x.currency.localeCompare(y.currency))).toEqual([{ currency: 'THB', due: 50000, count: 1 }, { currency: 'USD', due: 12000, count: 1 }]);
		expect(JSON.stringify(result)).not.toMatch(/STAFF-ONLY|orderId|_id/);
		expect(await somchai.query(api.pos.guestAccount.bills, { today: today() })).toMatchObject({ bills: [], totals: [] });
	});

	it('shows the wallet without codes or instrument ids, and only the guest’s own', async () => {
		const { t, nicha, somchai, a } = await twoGuests();
		const voucherId = await t.run(async ctx => {
			const branchId = (await ctx.db.query('branches').first())!._id;
			const orderId = await insertFixture(ctx, 'orders', { customerId: a, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1 });
			const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'voucher', name: 'Spa gift', qty: 1, unitPrice: 100000, currency: 'THB', createdAt: 1 });
			const end = resortMidnight(day(60));
			const id = await ctx.db.insert('vouchers', {
				faceValue: 100000, paidBalance: 40000, goodwillBalance: 0, status: 'active', branchId, customerId: a, name: 'Spa gift',
				source: { kind: 'sale', orderId, lineId }, issuedExpiresAt: end, effectiveExpiresAt: end, revision: 1, settingsRevision, terms,
			});
			const codeId = await ctx.db.insert('voucherCodes', { voucherId: id, code: 'SECRET-CODE-1234', mask: '••••1234', status: 'active' });
			await ctx.db.patch(id, { activeCodeId: codeId });
			return id;
		});
		const wallet = await nicha.query(api.pos.guestAccount.wallet, { today: today() });
		expect(wallet).toMatchObject({ membership: null, partial: false, items: [{ kind: 'voucher', label: 'Spa gift', balance: 40000, total: 100000, unit: 'satang', currency: 'THB', state: 'active' }] });
		expect(JSON.stringify(wallet)).not.toContain('SECRET-CODE');
		expect(JSON.stringify(wallet)).not.toContain(voucherId);
		await t.run(async ctx => {
			const voucher = (await ctx.db.get(voucherId))!;
			const end = resortMidnight(day(5));
			await ctx.db.insert('vouchers', {
				faceValue: 100000, paidBalance: 100000, goodwillBalance: 0, status: 'active', branchId: voucher.branchId,
				customerId: a, name: 'New gift', source: voucher.source, issuedExpiresAt: end, effectiveExpiresAt: end,
				revision: 1, settingsRevision, terms,
			});
		});
		const reordered = await nicha.query(api.pos.guestAccount.wallet, { today: today() });
		expect(reordered?.items.map(item => item.label)).toEqual(['New gift', 'Spa gift']);
		expect(reordered?.items[1]?.key).toBe(wallet?.items[0]?.key);
		expect(reordered?.items[0]?.key).not.toBe(wallet?.items[0]?.key);
		expect((await somchai.query(api.pos.guestAccount.wallet, { today: today() }))?.items).toEqual([]);
		const noon = resortMidnight(today()) + 12 * 3_600_000;
		vi.spyOn(Date, 'now').mockReturnValue(noon);
		await t.run(ctx => ctx.db.patch(voucherId, { effectiveExpiresAt: noon - 1 }));
		expect(await nicha.query(api.pos.guestAccount.wallet, { today: today() })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ label: 'Spa gift', state: 'expired' })]) });
		// A pause stops the clock: past its old last day it still waits for the guest, with the day it ends if it goes on today.
		await t.run(ctx => ctx.db.patch(voucherId, { pause: { startedAt: noon - 3 * 86_400_000 } }));
		expect(await nicha.query(api.pos.guestAccount.wallet, { today: today() })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ label: 'Spa gift', state: 'paused', expiresAt: noon - 1 + 3 * 86_400_000 })]) });
	});

	it('changes the phone to the Clerk-verified number only, and refuses an unlinked start', async () => {
		const { t, nicha, a } = await twoGuests();
		const stranger = t.withIdentity(guestIdentity('stranger', 'stranger@example.com'));
		await expect(stranger.mutation(api.pos.guestContacts.start, { kind: 'phone' })).rejects.toThrow('Connect your guest account first.');
		const { id: expectedChangeId } = await nicha.mutation(api.pos.guestContacts.start, { kind: 'phone' });
		expect(await nicha.query(api.pos.guestContacts.pending, {})).toMatchObject({ kind: 'phone', target: null });
		const verified = t.withIdentity({ ...guestIdentity('nicha', 'nicha@example.com'), phoneNumber: '+66 81 999 0000', phoneNumberVerified: true });
		expect(await verified.query(api.pos.guestContacts.pending, {})).toMatchObject({ target: '+66 81 999 0000' });
		await expect(verified.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: '+66 81 000 0000' })).rejects.toThrow('Verify the new contact');
		expect(await verified.mutation(api.pos.guestContacts.confirm, { expectedChangeId, expectedTarget: '+66 81 999 0000' })).toEqual({ revision: 1 });
		expect(await t.run(ctx => ctx.db.get(a))).toMatchObject({ phone: '+66 81 999 0000', phoneDigits: '66819990000', notes: 'STAFF-ONLY prefers sea view; slow payer' });
		expect(await verified.query(api.pos.guestContacts.pending, {})).toBeNull();
		expect(await verified.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'linked' });
	});

	it('edits the name and occasions against the loaded revision, with history', async () => {
		const { t, nicha, a } = await twoGuests();
		expect(await nicha.mutation(api.pos.guestAccount.updateName, { name: '  Nicha   Sutham ', expectedRevision: 0 })).toEqual({ revision: 1 });
		await expect(nicha.mutation(api.pos.guestAccount.updateName, { name: 'Again', expectedRevision: 0 })).rejects.toThrow('Your details changed');
		await expect(nicha.mutation(api.pos.guestAccount.updateName, { name: '   ', expectedRevision: 1 })).rejects.toThrow('Enter your name');
		expect(await nicha.mutation(api.pos.guestAccount.setOccasions, { birthday: '02-29', anniversary: null, expectedRevision: 0 })).toEqual({ revision: 1 });
		await expect(nicha.mutation(api.pos.guestAccount.setOccasions, { birthday: '02-30', anniversary: null, expectedRevision: 1 })).rejects.toThrow('Choose a month');
		expect(await nicha.query(api.pos.guestAccount.profile, {})).toMatchObject({ name: 'Nicha Sutham', email: 'nicha@example.com', birthday: '02-29', revision: 1, occasionsRevision: 1 });
		const history = await t.run(ctx => ctx.db.query('recordChanges').collect());
		expect(history.filter(row => row.entityId === a).map(row => [row.entityType, row.actor])).toEqual([
			['customer', 'guest-account:nicha@example.com'], ['customerOccasions', 'guest-account:nicha@example.com'],
		]);
	});

	it('records consent changes in the staff log with the guest-account source', async () => {
		const { t, owner, nicha, a } = await twoGuests();
		await expect(nicha.mutation(api.pos.guestAccount.setConsent, { channel: 'email', granted: true, wording: 'v0' })).rejects.toThrow('wording changed');
		expect(await nicha.mutation(api.pos.guestAccount.setConsent, { channel: 'email', granted: true, wording: 'v1' })).toEqual({ changed: 1 });
		expect(await nicha.mutation(api.pos.guestAccount.setConsent, { channel: 'line', granted: true, wording: 'v1' })).toEqual({ changed: 1 });
		const view = await nicha.query(api.pos.guestAccount.consent, {});
		expect(view?.channels.filter(channel => channel.granted)).toMatchObject([{ channel: 'email', byGuest: true }, { channel: 'line', byGuest: true }]);
		expect(await nicha.mutation(api.pos.guestAccount.withdrawAll, { wording: 'withdrawal-v1' })).toEqual({ changed: 2 });
		expect(await nicha.mutation(api.pos.guestAccount.withdrawAll, { wording: 'withdrawal-v1' })).toEqual({ changed: 0 });
		const staffView = await owner.query(api.pos.customerConsent.customerConsent, { customerId: a });
		expect(staffView.channels.find(channel => channel.channel === 'email')).toMatchObject({ granted: false, source: 'guest_account' });
		expect((await t.run(ctx => ctx.db.query('customerConsents').collect())).every(event => event.customerId === a && event.source === 'guest_account')).toBe(true);
		// Staff cannot record a change as if the guest made it.
		await expect(owner.mutation(api.pos.customerConsent.recordConsent, { customerId: a, channels: ['email'], source: 'guest_account' as 'in_person', wording: 'v1' })).rejects.toThrow();
	});
});
