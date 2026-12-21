// @vitest-environment edge-runtime
import { asTestOwner } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import schema from './schema';
import { listResultsRange } from './shared/marketingResults';

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-11-09T10:00:00Z');
const minute = 60_000;
const owner = 'owner@example.com';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: owner, tokenIdentifier: 'owner' });
	const as = async (role: 'manager' | 'marketer' | 'viewer') => {
		await t.run(ctx => ctx.db.insert('marketingGrants', { email: `${role}@example.com`, tokenIdentifier: role, role, createdAt: 1, updatedAt: 1, updatedByEmail: owner }));
		return t.withIdentity({ emailVerified: true, email: `${role}@example.com`, tokenIdentifier: role });
	};
	const propertyId = await t.run(ctx => ctx.db.insert('properties', {
		slug: 'mossbell', name: 'Mossbell', tagline: '', description: '', pricePerNight: 450000, currency: 'THB',
		maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 1500, status: 'active',
	}));
	const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Songkran 2027', source: 'instagram', medium: 'social' });
	const link = { slug: 'ig-bio', name: 'Instagram bio', campaignId, destination: { kind: 'booking' as const }, entry: 'link' as const };
	const history = (entityType: string, entityId: string) => t.run(ctx => ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', entityType).eq('entityId', entityId)).collect());
	return { t, admin, as, propertyId, campaignId, link, history };
}

describe('Create & copy: saveLink publish', () => {
	it('creates the link live in one step with one history entry, and it resolves at once', async () => {
		const s = await setup();
		const linkId = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, publish: true });
		expect(await s.t.run(ctx => ctx.db.get(linkId))).toMatchObject({ status: 'active', slug: 'ig-bio', opens: 0 });
		expect(await s.t.query(api.marketing.public.resolveLink, { slug: 'ig-bio' })).toMatchObject({ status: 'active' });
		const entries = await s.history('marketingLink', linkId);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ kind: 'created', actor: owner, after: { status: 'active', slug: 'ig-bio' } });
	});

	it('refuses publish to roles without the publish right, and saves their draft without it', async () => {
		const s = await setup();
		const marketer = await s.as('marketer');
		await expect(marketer.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, publish: true })).rejects.toThrow('Not authorized');
		expect(await s.t.run(ctx => ctx.db.query('marketingLinks').collect())).toEqual([]);
		const linkId = await marketer.mutation(api.marketing.commands.saveLink.saveLink, s.link);
		expect((await s.t.run(ctx => ctx.db.get(linkId)))?.status).toBe('draft');
		const manager = await s.as('manager');
		const live = await manager.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, slug: 'ig-2', publish: true });
		expect((await s.t.run(ctx => ctx.db.get(live)))?.status).toBe('active');
	});

	it('applies the live checks: a hidden villa is refused, and only a draft can publish on save', async () => {
		const s = await setup();
		await s.t.run(ctx => ctx.db.patch(s.propertyId, { status: 'draft' }));
		const villa = { ...s.link, destination: { kind: 'villa' as const, propertySlug: 'mossbell' } };
		await expect(s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...villa, publish: true })).rejects.toMatchObject({ data: { code: 'villa_not_public' } });
		const draftId = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, villa);
		await s.t.run(ctx => ctx.db.patch(s.propertyId, { status: 'active' }));
		await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...villa, linkId: draftId, publish: true });
		expect((await s.t.run(ctx => ctx.db.get(draftId)))?.status).toBe('active');
		await s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId: draftId, status: 'paused' });
		await expect(s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...villa, linkId: draftId, publish: true })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
	});
});

describe('Undo after Create & copy', () => {
	it('takes a just-created live link back to draft, once', async () => {
		const s = await setup();
		const linkId = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, publish: true });
		vi.setSystemTime(now + 5 * minute);
		await s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId, status: 'draft' });
		expect((await s.t.run(ctx => ctx.db.get(linkId)))?.status).toBe('draft');
		expect(await s.t.query(api.marketing.public.resolveLink, { slug: 'ig-bio' })).toBeNull();
		expect((await s.history('marketingLink', linkId)).map(e => e.kind)).toEqual(['created', 'status_changed']);
	});

	it('refuses once the link was opened, edited, or after ten minutes', async () => {
		const s = await setup();
		const refuse = (linkId: Doc<'marketingLinks'>['_id']) => expect(s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId, status: 'draft' })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
		const opened = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, publish: true });
		await s.t.mutation(api.marketing.public.recordOpen, { slug: 'ig-bio', bot: false });
		await refuse(opened);
		const edited = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, slug: 'ig-2', publish: true });
		await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, slug: 'ig-2', linkId: edited, name: 'Instagram bio, renamed' });
		await refuse(edited);
		const late = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, slug: 'ig-3', publish: true });
		vi.setSystemTime(now + 11 * minute);
		await refuse(late);
	});

	it('keeps the slug of a link published from its menu locked, even straight away', async () => {
		const s = await setup();
		const linkId = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, s.link);
		await s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId, status: 'active' });
		await expect(s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId, status: 'draft' })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
		const paused = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, slug: 'ig-2', publish: true });
		await s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId: paused, status: 'paused' });
		await expect(s.admin.mutation(api.marketing.commands.setLinkStatus.setLinkStatus, { linkId: paused, status: 'draft' })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
	});
});

describe('Create & start: saveCampaign start', () => {
	const fields = { name: 'Facebook · Always on', source: 'facebook', medium: 'social' };

	it('creates an active campaign with one history entry, needs Start rights, and is new-only', async () => {
		const s = await setup();
		const campaignId = await s.admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { ...fields, start: true });
		expect(await s.t.run(ctx => ctx.db.get(campaignId))).toMatchObject({ status: 'active' });
		const entries = await s.history('marketingCampaign', campaignId);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ kind: 'created', after: { status: 'active', name: fields.name } });
		const marketer = await s.as('marketer');
		await expect(marketer.mutation(api.marketing.commands.saveCampaign.saveCampaign, { ...fields, name: 'Other', start: true })).rejects.toThrow('Not authorized');
		await expect(s.admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { ...fields, campaignId: s.campaignId, start: true })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
	});

	it('undoes Create & start, and a menu Start while it is the last change', async () => {
		const s = await setup();
		const endpoint = api.marketing.commands.setCampaignStatus.setCampaignStatus;
		const created = await s.admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { ...fields, start: true });
		await s.admin.mutation(endpoint, { campaignId: created, status: 'draft' });
		expect((await s.t.run(ctx => ctx.db.get(created)))?.status).toBe('draft');

		const draft = (await s.t.run(ctx => ctx.db.get(s.campaignId)))!;
		const started = await s.admin.mutation(endpoint, { campaignId: s.campaignId, status: 'active', expectedUpdatedAt: draft.updatedAt });
		if (started === null) throw new Error('Expected the start version');
		vi.setSystemTime(now + 2 * minute);
		// Undo names the version it reverses; a bare "draft" keeps the lifecycle moving forward only.
		await expect(s.admin.mutation(endpoint, { campaignId: s.campaignId, status: 'draft' })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
		expect(await s.admin.mutation(endpoint, { campaignId: s.campaignId, status: 'draft', expectedUpdatedAt: started })).toBeGreaterThan(started);
		expect((await s.t.run(ctx => ctx.db.get(s.campaignId)))?.status).toBe('draft');
	});

	it('keeps active → draft closed after a pause and resume, or after ten minutes', async () => {
		const s = await setup();
		const endpoint = api.marketing.commands.setCampaignStatus.setCampaignStatus;
		const resumed = await s.admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { ...fields, start: true });
		await s.admin.mutation(endpoint, { campaignId: resumed, status: 'paused' });
		await s.admin.mutation(endpoint, { campaignId: resumed, status: 'active' });
		await expect(s.admin.mutation(endpoint, { campaignId: resumed, status: 'draft' })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
		const late = await s.admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { ...fields, name: 'Late', start: true });
		vi.setSystemTime(now + 11 * minute);
		await expect(s.admin.mutation(endpoint, { campaignId: late, status: 'draft' })).rejects.toMatchObject({ data: { code: 'invalid_transition' } });
	});
});

describe('listResults: Bookings · Net · 30 d', () => {
	it('credits paid web stays to their last link and campaign, by sale date, with no guest detail', async () => {
		const s = await setup();
		const linkId = await s.admin.mutation(api.marketing.commands.saveLink.saveLink, { ...s.link, publish: true });
		const last = { linkId, campaignId: s.campaignId, slug: 'ig-bio', campaignName: 'Songkran 2027', source: 'instagram', medium: 'social', entry: 'link' as const };
		const day = 86_400_000;
		const stay = (createdAt: number, patch: Partial<Doc<'bookings'>> = {}) => s.t.run(async ctx => {
			const id = await insertFixture(ctx, 'bookings', { propertyId: s.propertyId, guestName: 'Private Guest', guestPhone: '+66811112222', checkIn: '2026-11-20', checkOut: '2026-11-22', guests: 2, nights: 2, subtotal: 900000, discountAmount: 0, total: 900000, currency: 'THB', paymentStatus: 'paid', paidAt: createdAt, status: 'confirmed', source: 'web', createdAt, marketingAttribution: { model: 'last_touch_30d@1', evidence: 'tracked', last, capturedAt: createdAt }, ...patch });
			await ctx.db.insert('bookingPayments', { bookingId: id, origin: 'manual', method: 'cash', currency: 'THB', amount: 900000, effectiveAt: createdAt, recordedAt: createdAt, recordedBy: owner, status: 'recorded', refunded: 0 });
			return id;
		});
		await stay(now - 2 * day);
		await stay(now - 3 * day);
		await stay(now - 40 * day); // before the 30 days
		await stay(now - 2 * day, { source: 'admin' }); // staff-entered: never credited to a link
		const range = listResultsRange('2026-11-09');
		expect(range).toEqual({ from: '2026-10-10', to: '2026-11-08' });
		const viewer = await s.as('viewer');
		const results = await viewer.query(api.marketing.listResults.listResults, range);
		expect(results).toEqual({ ...range, truncated: false, campaigns: [{ id: s.campaignId, bookings: 2, net: 1800000 }], links: [{ id: linkId, bookings: 2, net: 1800000 }] });
		expect(JSON.stringify(results)).not.toContain('Private Guest');
	});

	it('needs marketing access and a range of at most 31 days', async () => {
		const s = await setup();
		await expect(s.t.query(api.marketing.listResults.listResults, { from: '2026-10-10', to: '2026-11-08' })).rejects.toThrow('Not authenticated');
		await expect(s.admin.query(api.marketing.listResults.listResults, { from: '2026-09-01', to: '2026-11-08' })).rejects.toMatchObject({ data: { code: 'invalid_range' } });
		await expect(s.admin.query(api.marketing.listResults.listResults, { from: '2026-11-08', to: '2026-11-01' })).rejects.toMatchObject({ data: { code: 'invalid_range' } });
	});
});
