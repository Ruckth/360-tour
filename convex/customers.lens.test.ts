// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import schema from './schema';
import { CUSTOMER_SECTIONS } from './shared/customerLens';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
/** Endpoint sources, to list every requireCustomerSection call site. */
const SOURCES = import.meta.glob<string>(['./*/*.ts', '!./_generated/**'], { query: '?raw', import: 'default', eager: true });

/** Service finance off for the signed-in owner (no real owner lacks it: owners hold Marketing admin). */
const financeSwitch = vi.hoisted(() => ({ off: false }));
vi.mock('./auth/private/marketingAccess', async importOriginal => {
	const actual = await importOriginal<typeof import('./auth/private/marketingAccess')>();
	return {
		...actual,
		marketingAccess: async (ctx: Parameters<typeof actual.marketingAccess>[0]) => {
			const access = await actual.marketingAccess(ctx);
			return financeSwitch.off ? { ...access, capabilities: { ...access.capabilities, serviceFinance: false } } : access;
		},
	};
});
afterEach(() => { financeSwitch.off = false; });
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
	const { bookingId, conversationId, guestAccountId, changeId, tagId, otherTagId } = await t.run(async ctx => {
		const propertyId = await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: 'Pool', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 30, images: ['/villa.jpg'], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
		return {
			bookingId: await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn: TODAY, checkOut: TODAY, guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB', amountPaid: 0, paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'LENS', createdAt: 1 }),
			conversationId: await ctx.db.insert('conversations', { channel: 'web', visitorId: 'lens', createdAt: 1 }),
			guestAccountId: await ctx.db.insert('guestAccounts', { tokenIdentifier: 'issuer|guest', subject: 'guest', customerId, emailNormalized: 'guest@example.com', linkedAt: 1 }),
			changeId: await ctx.db.insert('recordChanges', { entityType: 'bookingCustomer', entityId: 'none', actor: 'owner@example.com', kind: 'linked', recordedAt: 1, effectiveAt: 1 }),
			tagId: await ctx.db.insert('customerTags', { name: 'Honeymoon', nameKey: 'honeymoon', color: 'rose', customers: 0, createdBy: 'owner@example.com', createdAt: 1 }),
			otherTagId: await ctx.db.insert('customerTags', { name: 'Wedding', nameKey: 'wedding', color: 'rose', customers: 0, createdBy: 'owner@example.com', createdAt: 1 }),
		};
	});
	return { t, owner, manager, cashier, stranger, branchId, customerId, bookingId, conversationId, guestAccountId, changeId, tagId, otherTagId };
}

type Setup = Awaited<ReturnType<typeof setup>>;
type Client = Setup['owner'];
type Ids = Pick<Setup, 'branchId' | 'customerId' | 'bookingId' | 'conversationId' | 'guestAccountId' | 'changeId' | 'tagId' | 'otherTagId'>;

/** Every endpoint that checked requireCompanyScope (or requireAdjuster) before the lens, with valid arguments. */
type Endpoint = [string, (client: Client, ids: Ids) => Promise<unknown>];
const ENDPOINTS: Endpoint[] = [
	// pos/customers
	['pos/customers:listCustomers', c => c.query(api.pos.customers.listCustomers, { query: '', archived: false, paginationOpts: page })],
	['pos/customers:customerMoney', (c, { customerId }) => c.query(api.pos.customers.customerMoney, { customerId })],
	['pos/customers:customerOpenBills', (c, { customerId }) => c.query(api.pos.customers.customerOpenBills, { customerId, paginationOpts: page })],
	['pos/customers:contactMatches', c => c.query(api.pos.customers.contactMatches, { phone: '0812344821', email: '' })],
	// pos/customerSearch (Customers redesign PR 3): the directory's suggestions, behind the same access as listCustomers.
	['pos/customerSearch:customerSuggest', c => c.query(api.pos.customerSearch.customerSuggest, { query: 'emma' })],
	// pos/customerValue
	['pos/customerValue:customerValueAccess', c => c.query(api.pos.customerValue.customerValueAccess, {})],
	['pos/customerValue:customerValue', (c, { customerId }) => c.query(api.pos.customerValue.customerValue, { customerId, today: TODAY })],
	['pos/customerValue:listCustomerValues', c => c.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page })],
	// pos/customerHistory
	['pos/customerHistory:customerTimeline', (c, { customerId }) => c.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null })],
	['pos/customerHistory:customerBalances', (c, { customerId }) => c.query(api.pos.customerHistory.customerBalances, { customerId, today: TODAY })],
	['pos/customerHistory:customerUnpaid', (c, { customerId }) => c.query(api.pos.customerHistory.customerUnpaid, { customerId, today: TODAY })],
	['pos/customerHistory:customerTransactions', (c, { customerId }) => c.query(api.pos.customerHistory.customerTransactions, { customerId, cursor: null, kind: null, today: TODAY })],
	['pos/customerHistory:customerTransactionPayments', (c, { customerId, bookingId }) => c.query(api.pos.customerHistory.customerTransactionPayments, { customerId, kind: 'stay', id: bookingId })],
	// pos/customerFollowUps
	['pos/customerFollowUps:chaseQueue', c => c.query(api.pos.customerFollowUps.chaseQueue, { filter: 'all', today: TODAY, paginationOpts: page })],
	['pos/customerFollowUps:customerChase', (c, { customerId }) => c.query(api.pos.customerFollowUps.customerChase, { customerId, today: TODAY })],
	['pos/customerFollowUps:chaseDueCount', c => c.query(api.pos.customerFollowUps.chaseDueCount, { today: TODAY })],
	['pos/customerFollowUps:updateChaseItem', (c, { customerId }) => c.mutation(api.pos.customerFollowUps.updateChaseItem, { customerId, item: { kind: 'balance' }, expected: null, action: { type: 'claim' } })],
	['pos/customerFollowUps:addFollowUp', (c, { customerId }) => c.mutation(api.pos.customerFollowUps.addFollowUp, { customerId, title: 'Call back', due: TODAY, assignToMe: true })],
	// pos/customerLinks (chats)
	['pos/customerLinks:customerConversations', (c, { customerId }) => c.query(api.pos.customerLinks.customerConversations, { customerId })],
	['pos/customerLinks:conversationChoices', (c, { customerId }) => c.query(api.pos.customerLinks.conversationChoices, { customerId })],
	['pos/customerLinks:conversationCustomer', (c, { conversationId }) => c.query(api.pos.customerLinks.conversationCustomer, { conversationId })],
	['pos/customerLinks:chatSuggestions', (c, { customerId }) => c.query(api.pos.customerLinks.chatSuggestions, { customerId })],
	['pos/customerLinks:linkConversation', (c, { conversationId, customerId }) => c.mutation(api.pos.customerLinks.linkConversation, { conversationId, customerId, expected: { customerId: null, source: null } })],
	['pos/customerLinks:confirmChatSuggestion', (c, { conversationId, customerId }) => c.mutation(api.pos.customerLinks.confirmChatSuggestion, { conversationId, customerId })],
	['pos/customerLinks:unlinkConversation', (c, { conversationId }) => c.mutation(api.pos.customerLinks.unlinkConversation, { conversationId, expected: { customerId: null, source: null } })],
	// pos/customerConsent (consent and occasions)
	['pos/customerConsent:customerConsent', (c, { customerId }) => c.query(api.pos.customerConsent.customerConsent, { customerId })],
	['pos/customerConsent:recordConsent', (c, { customerId }) => c.mutation(api.pos.customerConsent.recordConsent, { customerId, channels: ['email'], source: 'in_person', wording: 'May we email you offers?' })],
	['pos/customerConsent:withdrawConsent', (c, { customerId }) => c.mutation(api.pos.customerConsent.withdrawConsent, { customerId, channel: 'email', source: 'in_person', wording: 'Stop emails' })],
	['pos/customerConsent:customerOccasions', (c, { customerId }) => c.query(api.pos.customerConsent.customerOccasions, { customerId })],
	['pos/customerConsent:setOccasions', (c, { customerId }) => c.mutation(api.pos.customerConsent.setOccasions, { customerId, expectedRevision: 0, birthday: null, anniversary: null })],
	// pos/customerCredit (adjustCredit)
	['pos/customerCredit:creditOptions', (c, { customerId }) => c.query(api.pos.customerCredit.creditOptions, { customerId })],
	['pos/customerCredit:adjustCredit', (c, { customerId, branchId }) => c.mutation(api.pos.customerCredit.adjustCredit, { customerId, branchId, change: 'add', amount: 100, reasonCode: 'serviceRecovery', reasonText: 'Late', clientKey: 'lens' })],
	// guest account, privacy, profile options, memberships
	['pos/guestAccount:linkStatus', (c, { customerId }) => c.query(api.pos.guestAccount.linkStatus, { customerId })],
	['pos/guestAccount:removeLink', (c, { customerId, guestAccountId }) => c.mutation(api.pos.guestAccount.removeLink, { customerId, expectedBinding: guestAccountId })],
	['pos/guestPrivacy:requestsForCustomer', (c, { customerId }) => c.query(api.pos.guestPrivacy.requestsForCustomer, { customerId })],
	['pos/guestProfileOptions:forCustomer', (c, { customerId }) => c.query(api.pos.guestProfileOptions.forCustomer, { customerId })],
	['pos/memberships:customerMembership', (c, { customerId }) => c.query(api.pos.memberships.customerMembership, { customerId })],
	// bookings/guestLinks (through pos/model)
	['bookings/guestLinks:customerStays', (c, { customerId }) => c.query(api.bookings.guestLinks.customerStays, { customerId, range: 'upcoming', today: TODAY, paginationOpts: page })],
	['bookings/guestLinks:staySuggestions', (c, { customerId }) => c.query(api.bookings.guestLinks.staySuggestions, { customerId })],
	['bookings/guestLinks:bookingCustomer', (c, { bookingId }) => c.query(api.bookings.guestLinks.bookingCustomer, { bookingId })],
	['bookings/guestLinks:linkReviewQueue', c => c.query(api.bookings.guestLinks.linkReviewQueue, { today: TODAY, paginationOpts: page })],
	['bookings/guestLinks:linkReviewCount', c => c.query(api.bookings.guestLinks.linkReviewCount, {})],
	['bookings/guestLinks:todayCustomerLinks', (c, { bookingId }) => c.query(api.bookings.guestLinks.todayCustomerLinks, { bookingIds: [bookingId] })],
	['bookings/guestLinks:linkGuestCustomer', (c, { bookingId, customerId }) => c.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId, customerId, expected: { customerId: null, source: null, review: false } })],
	['bookings/guestLinks:unlinkGuestCustomer', (c, { bookingId }) => c.mutation(api.bookings.guestLinks.unlinkGuestCustomer, { bookingId, expected: { customerId: null, source: null, review: false } })],
	['bookings/guestLinks:undoGuestLinkChange', (c, { bookingId, changeId }) => c.mutation(api.bookings.guestLinks.undoGuestLinkChange, { bookingId, changeId })],
	// settings/recordHistory: Customers entity histories
	...(['bookingCustomer', 'customerFollowUp', 'conversationCustomer', 'customerOccasions'] as const).map(entityType =>
		[`settings/recordHistory:list (${entityType})`, (c: Client, { customerId }: Ids) => c.query(api.settings.recordHistory.list, { entityType, entityId: customerId, paginationOpts: page })] satisfies Endpoint),
];

/**
 * Front desk (PR 6, D1 and D2): endpoints behind the Checkout capability that the lens opens to every
 * desk role: tags to read and to add or remove, and Checkout's quick view.
 */
const DESK_OPEN: Endpoint[] = [
	['pos/customerTags:listTags', c => c.query(api.pos.customerTags.listTags, {})],
	['pos/customerTags:customerTags', (c, { customerId }) => c.query(api.pos.customerTags.customerTags, { customerId })],
	['pos/customerTags:addTag', (c, { customerId, tagId }) => c.mutation(api.pos.customerTags.addTag, { customerId, tagId })],
	['pos/customerTags:removeTag', (c, { customerId, tagId }) => c.mutation(api.pos.customerTags.removeTag, { customerId, tagId })],
	['pos/customers:customerQuickView', (c, { customerId }) => c.query(api.pos.customers.customerQuickView, { customerId, today: TODAY })],
];

/**
 * Shaping the tag list (PR 2) behind the Checkout capability, where the lens alone decides: still
 * company-wide staff only (D1: front desk picks from the list, never creates).
 */
const LENS_ONLY: Endpoint[] = [
	['pos/customerTags:createTag', c => c.mutation(api.pos.customerTags.createTag, { name: 'Lens check', color: 'teal' })],
	['pos/customerTags:updateTag', (c, { tagId }) => c.mutation(api.pos.customerTags.updateTag, { tagId, color: 'blue' })],
	['pos/customerTags:archiveTag', (c, { tagId }) => c.mutation(api.pos.customerTags.archiveTag, { tagId })],
	['pos/customerTags:restoreTag', (c, { tagId }) => c.mutation(api.pos.customerTags.restoreTag, { tagId })],
	['pos/customerTags:mergeTags', (c, { tagId, otherTagId }) => c.mutation(api.pos.customerTags.mergeTags, { fromId: otherTagId, intoId: tagId })],
	['settings/recordHistory:list (customerTag)', (c, { tagId }) => c.query(api.settings.recordHistory.list, { entityType: 'customerTag', entityId: tagId, paginationOpts: page })],
];

/** The access refusal a call ends in, or null when it got past access (a business refusal still counts as through). */
async function accessRefusal(call: Promise<unknown>) {
	try {
		await call;
		return null;
	} catch (error) {
		const text = String(error instanceof Error ? error.message : error);
		// Every refusal the lens or the builders give, so an owner wrongly kept out of a section fails too.
		const known = [COMPANY_WIDE, 'Not authorized', 'Not authenticated', "can't open this part of a customer", 'needs a manager'].find(message => text.includes(message));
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

	it.each(DESK_OPEN)('%s: open to every desk role, still for signed-in staff only', async (_name, call) => {
		const { t, owner, manager, cashier, stranger, ...ids } = await setup();
		for (const client of [owner, manager, cashier]) expect(await accessRefusal(call(client, ids))).toBeNull();
		expect(await accessRefusal(call(stranger, ids))).toBe('Not authorized');
		expect(await accessRefusal(call(t, ids))).toBe('Not authenticated');
	});

	it.each(LENS_ONLY)('%s: the lens refuses everyone but company-wide staff', async (_name, call) => {
		const { t, owner, manager, cashier, ...ids } = await setup();
		await expect(call(manager, ids)).rejects.toThrow(COMPANY_WIDE);
		await expect(call(cashier, ids)).rejects.toThrow(COMPANY_WIDE);
		expect(await accessRefusal(call(t, ids))).toBe('Not authenticated');
		expect(await accessRefusal(call(owner, ids))).toBeNull();
	});

	it('covers each endpoint once, and every endpoint that asks the lens for everyone', () => {
		const names = [...ENDPOINTS, ...DESK_OPEN, ...LENS_ONLY].map(([name]) => name);
		expect(new Set(names).size).toBe(names.length);
		// Each call that asks the lens, named by the endpoint registration it sits in. A line behind
		// `hasOwnList` is only for people with their own list (visits/permissions.test.ts).
		const callers = new Set<string>();
		for (const [path, source] of Object.entries(SOURCES)) {
			if (path.endsWith('.test.ts') || path.includes('/private/')) continue;
			let endpoint: string | null = null;
			for (const line of source.split('\n')) {
				endpoint = /^export const (\w+) = \w+\(/.exec(line)?.[1] ?? endpoint;
				if (/(requireCustomerSection|openCustomerSection|openCustomer)\(/.test(line) && !/^(import|export \{)|hasOwnList\(/.test(line)) callers.add(`${path.slice(2, -3)}:${endpoint}`);
			}
		}
		expect(callers.size).toBeGreaterThan(30);
		expect([...new Set(names.map(name => name.replace(/ \(.*\)$/, '')))].sort()).toEqual([...callers].sort());
		// recordHistory checks four Customers entity types in one branch; each is tested.
		expect(SOURCES['./settings/recordHistory.ts']).toContain("['bookingCustomer', 'customerFollowUp', 'conversationCustomer', 'customerOccasions'].includes(args.entityType)) requireCustomerSection");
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

	it('gives branch managers and cashiers the front desk only (PR 6), and no customer data', async () => {
		const { manager, cashier } = await setup();
		const desk = ['quickBalances', 'quickDue', 'quickStays', 'quickView', 'tagsEdit', 'tagsView'];
		for (const [client, open] of [[manager, [...desk, 'quickContact'].sort()], [cashier, desk]] as const) {
			const lens = await client.query(api.pos.customers.customerLens, {});
			expect(Object.keys(lens).sort()).toEqual([...CUSTOMER_SECTIONS].sort());
			expect(Object.entries(lens).filter(([, on]) => on).map(([section]) => section).sort()).toEqual(open);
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

	it('without service finance: the lens and customerValue drop finance, and the VIP view refuses', async () => {
		const { t, owner, customerId } = await setup();
		await t.mutation(internal.pos.customerValue.refreshOne, { customerId });
		expect((await owner.query(api.pos.customerValue.customerValue, { customerId, today: TODAY }))?.finance).not.toBeNull();
		financeSwitch.off = true;
		const lens = await owner.query(api.pos.customers.customerLens, {});
		expect(lens).toMatchObject({ directory: true, money: true, adjustCredit: true, finance: false });
		expect(await owner.query(api.pos.customerValue.customerValueAccess, {})).toEqual({ finance: false });
		expect(await owner.query(api.pos.customerValue.customerValue, { customerId, today: TODAY })).toMatchObject({ counted: true, finance: null });
		await expect(owner.query(api.pos.customerValue.listCustomerValues, { view: 'vip', today: TODAY, paginationOpts: page })).rejects.toThrow('The VIP view needs finance access.');
		expect((await owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: page })).page).toBeDefined();
	});
});
