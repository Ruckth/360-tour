// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { addDays } from './shared/dates';
import { DELETION_RESPONSE_DAYS, DELETION_WORDING_VERSION, ENROLLMENT_WORDING_VERSION, GUEST_EXPORT_PAGE, preferenceText, type GuestExportPart } from './shared/guestProfileOptions';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const identity = (name: string, email: string, verified = true, extra: { name?: string } = {}) => ({
	tokenIdentifier: `https://clerk.test|${name}`, subject: name, issuer: 'https://clerk.test', email, emailVerified: verified, ...extra,
});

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
	const stay = (customerId: Id<'customers'>, checkIn: string, adminNotes?: string) => t.run((ctx: MutationCtx) => insertFixture(ctx, 'bookings', {
		propertyId, guestName: 'Guest', guestPhone: '0812345678', guests: 2, nights: 1, subtotal: 400000, discountAmount: 0, total: 400000, currency: 'THB',
		paymentStatus: 'paid', status: 'confirmed', createdAt: 0, confirmationCode: `C-${checkIn}`, checkIn, checkOut: addDays(checkIn, 1),
		customerId, customerLink: { source: 'staff' as const, at: 1, by: 'owner@example.com' }, ...(adminNotes ? { adminNotes } : {}),
	}));
	/** Links a guest to an existing record through the ordinary claim. */
	const linked = async (name: string, email: string, notes?: string) => {
		const customerId = await customer(name, email, notes ? { notes } : {});
		const guest = t.withIdentity(identity(name.toLowerCase(), email));
		expect(await guest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
		return { customerId, guest };
	};
	return { t, owner, customer, stay, linked };
}

describe('first-time enrollment', () => {
	it('creates one record from the verified email after explicit agreement, binds it, and is idempotent', async () => {
		const { t } = await setup();
		const guest = t.withIdentity(identity('new', 'New.Guest@Example.com', true, { name: '  Ploy   Saelim ' }));
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'no_match' });
		expect(await guest.query(api.pos.guestEnrollment.status, {})).toEqual({ status: 'eligible', email: 'new.guest@example.com', suggestedName: 'Ploy Saelim', wording: ENROLLMENT_WORDING_VERSION });

		// No agreement (or an old one) creates nothing.
		await expect(guest.mutation(api.pos.guestEnrollment.enroll, { name: 'Ploy', agreement: '' })).rejects.toThrow(/wording changed/);
		await expect(guest.mutation(api.pos.guestEnrollment.enroll, { name: '   ', agreement: ENROLLMENT_WORDING_VERSION })).rejects.toThrow(/Enter your name/);
		expect(await t.run(ctx => ctx.db.query('customers').collect())).toHaveLength(0);

		expect(await guest.mutation(api.pos.guestEnrollment.enroll, { name: ' Ploy  Saelim ', agreement: ENROLLMENT_WORDING_VERSION })).toEqual({ status: 'linked', created: true });
		expect(await guest.mutation(api.pos.guestEnrollment.enroll, { name: 'Ploy Saelim', agreement: ENROLLMENT_WORDING_VERSION })).toEqual({ status: 'linked', created: false });
		const customers = await t.run(ctx => ctx.db.query('customers').collect());
		expect(customers).toMatchObject([{ name: 'Ploy Saelim', email: 'new.guest@example.com', emailNormalized: 'new.guest@example.com', createdBy: 'guest-account:new.guest@example.com' }]);
		expect(await t.run(ctx => ctx.db.query('guestAccounts').collect())).toMatchObject([{ customerId: customers[0]!._id, tokenIdentifier: 'https://clerk.test|new' }]);
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'linked', name: 'Ploy Saelim' });
		expect(await guest.query(api.pos.guestEnrollment.status, {})).toEqual({ status: 'linked' });
		// The agreement is recorded with the creation.
		const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customer').eq('entityId', customers[0]!._id)).collect());
		expect(history).toMatchObject([{ kind: 'created', reason: 'Guest account sign-up', after: { agreement: ENROLLMENT_WORDING_VERSION, source: 'guest_account' } }]);
	});

	it('never creates a record for an unverified email, an existing, shared, claimed, archived or merged contact', async () => {
		const { t, customer, linked } = await setup();
		const enroll = (who: ReturnType<typeof t.withIdentity>) => who.mutation(api.pos.guestEnrollment.enroll, { name: 'Someone', agreement: ENROLLMENT_WORDING_VERSION });

		expect(await enroll(t.withIdentity(identity('unverified', 'fresh@example.com', false)))).toEqual({ status: 'ineligible', reason: 'email_unverified' });
		await customer('Single', 'single@example.com');
		expect(await enroll(t.withIdentity(identity('single', 'single@example.com')))).toEqual({ status: 'ineligible', reason: 'has_record' });
		await customer('A', 'shared@example.com');
		await customer('B', 'shared@example.com');
		expect(await enroll(t.withIdentity(identity('shared', 'shared@example.com')))).toEqual({ status: 'ineligible', reason: 'has_record' });
		await linked('Held', 'held@example.com');
		expect(await enroll(t.withIdentity(identity('impostor', 'held@example.com')))).toEqual({ status: 'ineligible', reason: 'has_record' });
		await customer('Gone', 'gone@example.com', { archivedAt: 5 });
		expect(await enroll(t.withIdentity(identity('gone', 'gone@example.com')))).toEqual({ status: 'ineligible', reason: 'previous_record' });
		const kept = await customer('Kept', 'kept@example.com');
		await customer('Old', 'old@example.com', { mergedInto: kept });
		expect(await enroll(t.withIdentity(identity('old', 'old@example.com')))).toEqual({ status: 'ineligible', reason: 'previous_record' });

		const count = (await t.run(ctx => ctx.db.query('customers').collect())).length;
		expect(count).toBe(7);
		expect(await t.run(ctx => ctx.db.query('guestAccounts').collect())).toHaveLength(1);
	});

	it('refuses a sign-in whose binding stopped matching, instead of creating a second record', async () => {
		const { t, linked } = await setup();
		const { customerId, guest } = await linked('Moved', 'moved@example.com');
		await t.run(ctx => ctx.db.patch(customerId, { email: 'other@example.com', emailNormalized: 'other@example.com' }));
		expect(await guest.query(api.pos.guestAccount.account, {})).toMatchObject({ status: 'unlinked', reason: 'contact_changed' });
		expect(await guest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'unlinked', reason: 'contact_changed', canClaim: false });

		expect(await guest.mutation(api.pos.guestEnrollment.enroll, { name: 'Moved', agreement: ENROLLMENT_WORDING_VERSION })).toEqual({ status: 'ineligible', reason: 'already_bound' });
		expect(await t.run(ctx => ctx.db.query('customers').collect())).toHaveLength(1);
	});

	it('refuses signed-out callers', async () => {
		const { t } = await setup();
		await expect(t.query(api.pos.guestEnrollment.status, {})).rejects.toThrow('Not authenticated');
		await expect(t.mutation(api.pos.guestEnrollment.enroll, { name: 'X', agreement: ENROLLMENT_WORDING_VERSION })).rejects.toThrow('Not authenticated');
	});
});

describe('stay preferences', () => {
	it('lets the guest save and clear their own preferences, and shows them to Customers staff', async () => {
		const { owner, linked } = await setup();
		const { customerId, guest } = await linked('Nicha', 'nicha@example.com', 'VIP — staff only');
		expect(await guest.query(api.pos.guestProfileOptions.mine, {})).toEqual({ dietary: null, pillow: null, occasion: null, messageLanguage: null, revision: 0, updatedAt: null });
		expect(await owner.query(api.pos.guestProfileOptions.forCustomer, { customerId })).toMatchObject({ set: false, byGuest: false });

		const saved = await guest.mutation(api.pos.guestProfileOptions.save, { dietary: '  No   shellfish ', pillow: 'firm', occasion: 'Anniversary', messageLanguage: 'th', expectedRevision: 0 });
		expect(saved).toEqual({ revision: 1, changed: true });
		expect(await guest.query(api.pos.guestProfileOptions.mine, {})).toMatchObject({ dietary: 'No shellfish', pillow: 'firm', occasion: 'Anniversary', messageLanguage: 'th', revision: 1 });
		const staff = await owner.query(api.pos.guestProfileOptions.forCustomer, { customerId });
		expect(staff).toMatchObject({ set: true, byGuest: true, preferences: { dietary: 'No shellfish', pillow: 'firm' } });
		expect(JSON.stringify(staff)).not.toContain('VIP');

		// Unchanged is a no-op; a stale revision is refused; clearing works.
		expect(await guest.mutation(api.pos.guestProfileOptions.save, { dietary: 'No shellfish', pillow: 'firm', occasion: 'Anniversary', messageLanguage: 'th', expectedRevision: 1 })).toEqual({ revision: 1, changed: false });
		await expect(guest.mutation(api.pos.guestProfileOptions.save, { dietary: null, pillow: null, occasion: null, messageLanguage: null, expectedRevision: 0 })).rejects.toThrow(/changed since/);
		expect(await guest.mutation(api.pos.guestProfileOptions.save, { dietary: ' ', pillow: null, occasion: null, messageLanguage: null, expectedRevision: 1 })).toEqual({ revision: 2, changed: true });
		expect(await guest.query(api.pos.guestProfileOptions.mine, {})).toMatchObject({ dietary: null, pillow: null, revision: 2 });
	});

	it('validates text, needs a linked account, and keeps staff-only access for the profile view', async () => {
		const { t, owner, linked, customer } = await setup();
		const { customerId, guest } = await linked('Nicha', 'nicha@example.com');
		await expect(guest.mutation(api.pos.guestProfileOptions.save, { dietary: 'x'.repeat(121), pillow: null, occasion: null, messageLanguage: null, expectedRevision: 0 })).rejects.toThrow(/under 120/);
		await expect(guest.mutation(api.pos.guestProfileOptions.save, { dietary: null, pillow: null, occasion: 'a\u0007b', messageLanguage: null, expectedRevision: 0 })).rejects.toThrow(/plain text/);
		await expect(guest.mutation(api.pos.guestProfileOptions.save, { dietary: null, pillow: 'feather' as 'firm', occasion: null, messageLanguage: null, expectedRevision: 0 })).rejects.toThrow();

		await customer('Unclaimed', 'unclaimed@example.com');
		const stranger = t.withIdentity(identity('stranger', 'unclaimed@example.com'));
		expect(await stranger.query(api.pos.guestProfileOptions.mine, {})).toBeNull();
		await expect(stranger.mutation(api.pos.guestProfileOptions.save, { dietary: 'x', pillow: null, occasion: null, messageLanguage: null, expectedRevision: 0 })).rejects.toThrow(/Connect your guest account/);
		// A guest is not staff.
		await expect(guest.query(api.pos.guestProfileOptions.forCustomer, { customerId })).rejects.toThrow();
		expect(await owner.query(api.pos.guestProfileOptions.forCustomer, { customerId })).toMatchObject({ set: false });
	});

	it('shows preferences from a record merged into the guest record', async () => {
		const { t, owner, linked, customer } = await setup();
		const { customerId, guest } = await linked('Kept', 'kept@example.com');
		const old = await customer('Old', 'old@example.com', { mergedInto: customerId });
		await t.run(ctx => ctx.db.insert('guestStayPreferences', { customerId: old, pillow: 'soft', revision: 3, updatedAt: 10, updatedBy: 'guest' }));
		expect(await guest.query(api.pos.guestProfileOptions.mine, {})).toMatchObject({ pillow: 'soft', revision: 0 });
		expect(await owner.query(api.pos.guestProfileOptions.forCustomer, { customerId })).toMatchObject({ set: true, preferences: { pillow: 'soft' } });
		// Saving writes the kept record's own row.
		await guest.mutation(api.pos.guestProfileOptions.save, { dietary: null, pillow: 'firm', occasion: null, messageLanguage: null, expectedRevision: 0 });
		expect(await guest.query(api.pos.guestProfileOptions.mine, {})).toMatchObject({ pillow: 'firm', revision: 1 });
	});

	it('cleans preference text purely', () => {
		expect(preferenceText(null, 5)).toEqual({ value: null });
		expect(preferenceText('  a   b ', 5)).toEqual({ value: 'a b' });
		expect(preferenceText('   ', 5)).toEqual({ value: null });
		expect(preferenceText('abcdef', 5)).toEqual({ error: 'too_long' });
		expect(preferenceText('a\u0000', 5)).toEqual({ error: 'invalid' });
	});
});

describe('personal data export', () => {
	async function download(guest: { query: (ref: typeof api.pos.guestPrivacy.exportPage, args: { part: GuestExportPart; owner: number; cursor: string | null }) => Promise<unknown> }, part: GuestExportPart) {
		const rows: unknown[] = [];
		let next: { owner: number; cursor: string | null } | null = { owner: 0, cursor: null };
		for (let pages = 0; next && pages < 50; pages++) {
			const page = await guest.query(api.pos.guestPrivacy.exportPage, { part, ...next }) as { next: { owner: number; cursor: string | null } | null } & Record<GuestExportPart, unknown[]>;
			rows.push(...page[part]);
			next = page.next;
		}
		return rows;
	}

	it('pages every stay across the guest record and merged records, without staff notes or names', async () => {
		const { t, owner, linked, customer, stay } = await setup();
		const { customerId, guest } = await linked('Nicha', 'nicha@example.com', 'Staff note: difficult');
		const merged = await customer('Old', 'old@example.com', { mergedInto: customerId });
		const today = resortTodayIso();
		for (let index = 0; index < GUEST_EXPORT_PAGE + 5; index++) await stay(customerId, addDays(today, -400 + index), 'admin only');
		await stay(merged, addDays(today, 30));
		await owner.mutation(api.pos.customerConsent.recordConsent, { customerId, channels: ['email'], source: 'in_person', wording: 'v1' });
		await guest.mutation(api.pos.guestProfileOptions.save, { dietary: 'Vegan', pillow: null, occasion: null, messageLanguage: 'en', expectedRevision: 0 });

		const summary = await guest.query(api.pos.guestPrivacy.exportSummary, {});
		expect(summary).toMatchObject({ format: 'guest-account-export-v1', owners: 2, complete: true, profile: { name: 'Nicha', email: 'nicha@example.com' }, preferences: { dietary: 'Vegan' }, requests: [] });
		const stays = await download(guest, 'stays');
		expect(stays).toHaveLength(GUEST_EXPORT_PAGE + 6);
		expect(stays[0]).toMatchObject({ villa: 'Hill Villa', currency: 'THB', total: 400000 });
		const consents = await download(guest, 'consents');
		expect(consents).toEqual([expect.objectContaining({ channel: 'email', granted: true, source: 'in_person', wording: 'v1' })]);
		const text = JSON.stringify({ summary, stays, consents });
		for (const secret of ['difficult', 'admin only', 'Mali', 'owner@example.com']) expect(text).not.toContain(secret);
		expect(await download(guest, 'services')).toEqual([]);
		expect(await download(guest, 'points')).toEqual([]);
		// Out-of-range owner pages are refused rather than read.
		await expect(guest.query(api.pos.guestPrivacy.exportPage, { part: 'points', owner: 1, cursor: null })).rejects.toThrow(/Start the download again/);
		void t;
	});

	it('returns nothing to a sign-in that is not linked', async () => {
		const { t } = await setup();
		const guest = t.withIdentity(identity('nobody', 'nobody@example.com'));
		expect(await guest.query(api.pos.guestPrivacy.exportSummary, {})).toBeNull();
		expect(await guest.query(api.pos.guestPrivacy.exportPage, { part: 'stays', owner: 0, cursor: null })).toBeNull();
	});
});

describe('deletion requests', () => {
	it('opens one staff follow-up, is idempotent while open, and shows the guest when staff handle it', async () => {
		const { t, owner, linked } = await setup();
		const { customerId, guest } = await linked('Nicha', 'nicha@example.com');
		expect(await guest.query(api.pos.guestPrivacy.deletionRequest, {})).toBeNull();
		await expect(guest.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: 'old' })).rejects.toThrow(/wording changed/);

		const first = await guest.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: DELETION_WORDING_VERSION });
		const respondBy = addDays(resortTodayIso(), DELETION_RESPONSE_DAYS);
		expect(first).toMatchObject({ state: 'requested', request: { status: 'received', respondBy, handledAt: null } });
		const again = await guest.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: DELETION_WORDING_VERSION });
		expect(again).toMatchObject({ state: 'already_requested', request: { requestedAt: first.request.requestedAt } });

		const tasks = await t.run(ctx => ctx.db.query('followUps').withIndex('by_customerId_and_status', q => q.eq('customerId', customerId)).collect());
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({ kind: 'manual', status: 'open', due: resortTodayIso() });
		expect(tasks[0]!.title).toContain('Data deletion request from guest account');
		// Staff see it in To chase and on the profile.
		const chase = await owner.query(api.pos.customerFollowUps.customerChase, { customerId, today: resortTodayIso() });
		expect(JSON.stringify(chase)).toContain('Data deletion request');
		expect(await owner.query(api.pos.guestPrivacy.requestsForCustomer, { customerId })).toMatchObject([{ kind: 'deletion', status: 'received', respondBy }]);
		await expect(guest.query(api.pos.guestPrivacy.requestsForCustomer, { customerId })).rejects.toThrow();
		// No customer data is deleted by the request itself.
		expect(await t.run(ctx => ctx.db.get(customerId))).toMatchObject({ name: 'Nicha' });

		await owner.mutation(api.pos.customerFollowUps.updateChaseItem, {
			customerId, item: { kind: 'manual', followUpId: tasks[0]!._id }, expected: { taskId: tasks[0]!._id, revision: 0 }, action: { type: 'done' },
		});
		expect(await guest.query(api.pos.guestPrivacy.deletionRequest, {})).toMatchObject({ status: 'handled', handledAt: expect.any(Number) });
		expect(await owner.query(api.pos.guestPrivacy.requestsForCustomer, { customerId })).toMatchObject([{ status: 'handled' }]);

		// A new request after the previous one was handled opens a new task.
		expect(await guest.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: DELETION_WORDING_VERSION })).toMatchObject({ state: 'requested' });
		expect(await t.run(ctx => ctx.db.query('followUps').withIndex('by_customerId_and_status', q => q.eq('customerId', customerId).eq('status', 'open')).collect())).toHaveLength(1);
		expect((await guest.query(api.pos.guestPrivacy.exportSummary, {}))!.requests).toHaveLength(2);
	});

	it('needs a linked account', async () => {
		const { t } = await setup();
		const guest = t.withIdentity(identity('nobody', 'nobody@example.com'));
		expect(await guest.query(api.pos.guestPrivacy.deletionRequest, {})).toBeNull();
		await expect(guest.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: DELETION_WORDING_VERSION })).rejects.toThrow(/Connect your guest account/);
		await expect(t.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: DELETION_WORDING_VERSION })).rejects.toThrow('Not authenticated');
	});

	it('keeps merged deletion requests visible on the kept staff profile and blocks branch-scoped merges of guest-account data', async () => {
		const { t, owner, linked, customer } = await setup();
		const branchId = await t.run(async ctx => (await ctx.db.query('branches').first())!._id);
		const manager = t.withIdentity({ emailVerified: true, email: 'branch-manager@example.com', tokenIdentifier: 'issuer|branch-manager' });
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'branch-manager@example.com', role: 'manager', branchIds: [branchId] });
		await manager.mutation(api.auth.staffAccess.claimInvite, {});

		const { customerId: sourceId, guest } = await linked('Nicha Old', 'nicha@example.com');
		const keptId = await customer('Nicha Kept', 'nicha.kept@example.com');
		await guest.mutation(api.pos.guestPrivacy.requestDeletion, { confirmation: DELETION_WORDING_VERSION });

		// A branch-scoped manager cannot merge a customer holding a guest account / deletion request.
		const mergeArgs = { sourceId, destinationId: keptId, sourceRevision: 0, destinationRevision: 0, reason: 'Duplicate guest', idempotencyKey: `merge-${sourceId}` };
		await expect(manager.mutation(api.pos.customers.mergeCustomers, mergeArgs)).rejects.toThrow('needs an owner');

		// An owner can merge it, and staff viewing the kept profile still see the open deletion request.
		await owner.mutation(api.pos.customers.mergeCustomers, mergeArgs);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await owner.query(api.pos.guestPrivacy.requestsForCustomer, { customerId: keptId })).toMatchObject([{ kind: 'deletion', status: 'received' }]);

		// A branch-scoped manager also cannot re-merge the kept profile that now inherits the alias's deletion request.
		const thirdId = await customer('Nicha Third', 'nicha.third@example.com');
		await expect(manager.mutation(api.pos.customers.mergeCustomers, {
			sourceId: keptId, destinationId: thirdId, sourceRevision: 1, destinationRevision: 0, reason: 'Another merge', idempotencyKey: `merge-${keptId}`,
		})).rejects.toThrow('needs an owner');
	});
});
