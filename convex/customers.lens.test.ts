// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { CUSTOMER_SECTIONS } from './shared/customerLens';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const COMPANY_WIDE = 'Customers is open to company-wide staff only until customers have branches.';
const TODAY = resortTodayIso();
const page = { numItems: 10, cursor: null };

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	const stranger = t.withIdentity({ emailVerified: true, email: 'stranger@example.com', tokenIdentifier: 'issuer|stranger' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: 'Nicha Sutham', phone: '081 234 4821' });
	const { bookingId, conversationId } = await t.run(async ctx => {
		const propertyId = await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: 'Pool', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 30, images: ['/villa.jpg'], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
		return {
			bookingId: await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn: TODAY, checkOut: TODAY, guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB', amountPaid: 0, paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'LENS', createdAt: 1 }),
			conversationId: await ctx.db.insert('conversations', { channel: 'web', visitorId: 'lens', createdAt: 1 }),
		};
	});
	return { t, owner, manager, cashier, stranger, branchId, customerId, bookingId, conversationId };
}

type Setup = Awaited<ReturnType<typeof setup>>;
type Client = Setup['owner'];
type Ids = Pick<Setup, 'branchId' | 'customerId' | 'bookingId' | 'conversationId'>;

/** Every endpoint that checked requireCompanyScope (or requireAdjuster) before the lens, with valid arguments. */
const ENDPOINTS: [string, (client: Client, ids: Ids) => Promise<unknown>][] = [
	// pos/customers
	['listCustomers', c => c.query(api.pos.customers.listCustomers, { query: '', archived: false, paginationOpts: page })],
	['customerMoney', (c, { customerId }) => c.query(api.pos.customers.customerMoney, { customerId })],
	['customerOpenBills', (c, { customerId }) => c.query(api.pos.customers.customerOpenBills, { customerId, paginationOpts: page })],
	['contactMatches', c => c.query(api.pos.customers.contactMatches, { phone: '0812344821', email: '' })],
	// pos/customerValue
	['customerValueAccess', c => c.query(api.pos.customerValue.customerValueAccess, {})],
	['customerValue', (c, { customerId }) => c.query(api.pos.customerValue.customerValue, { customerId, today: TODAY })],
	['listCustomerValues', c => c.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page })],
	// pos/customerHistory
	['customerTimeline', (c, { customerId }) => c.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null })],
	['customerBalances', (c, { customerId }) => c.query(api.pos.customerHistory.customerBalances, { customerId, today: TODAY })],
	['customerUnpaid', (c, { customerId }) => c.query(api.pos.customerHistory.customerUnpaid, { customerId, today: TODAY })],
	// pos/customerFollowUps
	['chaseQueue', c => c.query(api.pos.customerFollowUps.chaseQueue, { filter: 'all', today: TODAY, paginationOpts: page })],
	['customerChase', (c, { customerId }) => c.query(api.pos.customerFollowUps.customerChase, { customerId, today: TODAY })],
	['chaseDueCount', c => c.query(api.pos.customerFollowUps.chaseDueCount, { today: TODAY })],
	['addFollowUp', (c, { customerId }) => c.mutation(api.pos.customerFollowUps.addFollowUp, { customerId, title: 'Call back', due: TODAY, assignToMe: true })],
	// pos/customerLinks (chats)
	['customerConversations', (c, { customerId }) => c.query(api.pos.customerLinks.customerConversations, { customerId })],
	['conversationChoices', (c, { customerId }) => c.query(api.pos.customerLinks.conversationChoices, { customerId })],
	['conversationCustomer', (c, { conversationId }) => c.query(api.pos.customerLinks.conversationCustomer, { conversationId })],
	['chatSuggestions', (c, { customerId }) => c.query(api.pos.customerLinks.chatSuggestions, { customerId })],
	['linkConversation', (c, { conversationId, customerId }) => c.mutation(api.pos.customerLinks.linkConversation, { conversationId, customerId, expected: { customerId: null, source: null } })],
	['confirmChatSuggestion', (c, { conversationId, customerId }) => c.mutation(api.pos.customerLinks.confirmChatSuggestion, { conversationId, customerId })],
	['unlinkConversation', (c, { conversationId }) => c.mutation(api.pos.customerLinks.unlinkConversation, { conversationId, expected: { customerId: null, source: null } })],
	// pos/customerConsent (consent and occasions)
	['customerConsent', (c, { customerId }) => c.query(api.pos.customerConsent.customerConsent, { customerId })],
	['recordConsent', (c, { customerId }) => c.mutation(api.pos.customerConsent.recordConsent, { customerId, channels: ['email'], source: 'in_person', wording: 'May we email you offers?' })],
	['withdrawConsent', (c, { customerId }) => c.mutation(api.pos.customerConsent.withdrawConsent, { customerId, channel: 'email', source: 'in_person', wording: 'Stop emails' })],
	['customerOccasions', (c, { customerId }) => c.query(api.pos.customerConsent.customerOccasions, { customerId })],
	['setOccasions', (c, { customerId }) => c.mutation(api.pos.customerConsent.setOccasions, { customerId, expectedRevision: 0, birthday: null, anniversary: null })],
	// pos/customerCredit (adjustCredit)
	['creditOptions', (c, { customerId }) => c.query(api.pos.customerCredit.creditOptions, { customerId })],
	['adjustCredit', (c, { customerId, branchId }) => c.mutation(api.pos.customerCredit.adjustCredit, { customerId, branchId, change: 'add', amount: 100, reasonCode: 'serviceRecovery', reasonText: 'Late', clientKey: 'lens' })],
	// guest account, privacy, profile options, memberships
	['linkStatus', (c, { customerId }) => c.query(api.pos.guestAccount.linkStatus, { customerId })],
	['requestsForCustomer', (c, { customerId }) => c.query(api.pos.guestPrivacy.requestsForCustomer, { customerId })],
	['forCustomer', (c, { customerId }) => c.query(api.pos.guestProfileOptions.forCustomer, { customerId })],
	['customerMembership', (c, { customerId }) => c.query(api.pos.memberships.customerMembership, { customerId })],
	// bookings/guestLinks (through pos/model)
	['customerStays', (c, { customerId }) => c.query(api.bookings.guestLinks.customerStays, { customerId, range: 'upcoming', today: TODAY, paginationOpts: page })],
	['staySuggestions', (c, { customerId }) => c.query(api.bookings.guestLinks.staySuggestions, { customerId })],
	['bookingCustomer', (c, { bookingId }) => c.query(api.bookings.guestLinks.bookingCustomer, { bookingId })],
	['linkReviewQueue', c => c.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page })],
	['linkReviewCount', c => c.query(api.bookings.guestLinks.linkReviewCount, {})],
	['todayCustomerLinks', (c, { bookingId }) => c.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [bookingId] })],
	['linkGuestCustomer', (c, { bookingId, customerId }) => c.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId, expected: { customerId: null, source: null, review: false } })],
	['unlinkGuestCustomer', (c, { bookingId }) => c.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: { customerId: null, source: null, review: false } })],
	// settings/recordHistory: Customers entity histories
	['recordHistory (customerFollowUp)', (c, { customerId }) => c.query(api.settings.recordHistory.list, { entityType: 'customerFollowUp', entityId: customerId, paginationOpts: page })],
];

/** The access refusal a call ends in, or null when it got past access (a business refusal still counts as through). */
async function accessRefusal(call: Promise<unknown>) {
	try {
		await call;
		return null;
	} catch (error) {
		const text = String(error instanceof Error ? error.message : error);
		const known = [COMPANY_WIDE, 'Not authorized', 'Not authenticated'].find(message => text.includes(message));
		return known ?? null;
	}
}

describe('customer endpoints after the lens', () => {
	it.each(ENDPOINTS)('%s refuses exactly as before', async (_name, call) => {
		const { t, owner, manager, cashier, ...ids } = await setup();
		// Branch managers hold the customers capability, so the builder lets them in and the lens refuses.
		await expect(call(manager, ids)).rejects.toThrow(COMPANY_WIDE);
		// Cashiers lack the customers capability: the builder refuses before the lens.
		expect(await accessRefusal(call(cashier, ids))).toBe('Not authorized');
		expect(await accessRefusal(call(t, ids))).toBe('Not authenticated');
		// Owners (company scope) get past access on every endpoint.
		expect(await accessRefusal(call(owner, ids))).toBeNull();
	});

	it('covers each endpoint once', () => {
		expect(new Set(ENDPOINTS.map(([name]) => name)).size).toBe(ENDPOINTS.length);
	});
});

describe('pos.customers.customerLens', () => {
	it('gives an owner every section, finance included, and agrees with customerValueAccess', async () => {
		const { owner } = await setup();
		const lens = await owner.query(api.pos.customers.customerLens, {});
		expect(Object.keys(lens).sort()).toEqual([...CUSTOMER_SECTIONS].sort());
		expect(Object.values(lens).every(open => open === true)).toBe(true);
		expect(await owner.query(api.pos.customerValue.customerValueAccess, {})).toEqual({ finance: lens.finance });
	});

	it('gives branch managers and cashiers their own flags, all closed, and no customer data', async () => {
		const { manager, cashier } = await setup();
		for (const client of [manager, cashier]) {
			const lens = await client.query(api.pos.customers.customerLens, {});
			expect(Object.keys(lens).sort()).toEqual([...CUSTOMER_SECTIONS].sort());
			expect(Object.values(lens).some(open => open !== false)).toBe(false);
		}
	});

	it('is for signed-in staff only', async () => {
		const { t, stranger } = await setup();
		await expect(stranger.query(api.pos.customers.customerLens, {})).rejects.toThrow('Not authorized');
		await expect(t.query(api.pos.customers.customerLens, {})).rejects.toThrow('Not authenticated');
	});

	it('keeps stay counts in merge history for owners only, as canSeeCustomerStays did', async () => {
		const { t, owner, manager, customerId } = await setup();
		await t.run(ctx => ctx.db.insert('recordChanges', {
			entityType: 'customer', entityId: customerId, actor: 'owner@example.com', kind: 'merged', recordedAt: 1, effectiveAt: 1,
			after: { movedBookings: 2, stage: 'stays', note: 'kept' },
		}));
		const read = async (client: Client) => (await client.query(api.pos.customers.customerHistory, { customerId, paginationOpts: page })).page.find(row => row.kind === 'merged');
		expect((await read(owner))?.after).toEqual({ movedBookings: 2, stage: 'stays', note: 'kept' });
		expect((await read(manager))?.after).toEqual({ note: 'kept' });
	});
});
