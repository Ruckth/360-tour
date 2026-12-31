// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import type { CustomerLens, CustomerViewer } from './shared/customerLens';
import { TAG_CAP_TOTAL, TAGS_PER_CUSTOMER, TAGS_TOTAL, type TagColor } from './shared/customerTags';
import { resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/**
 * A lens override for one test: the real rule otherwise. It stands in for the day branch staff get
 * tagsEdit (PR 6), so each flag is shown to guard exactly its own endpoints.
 */
const lensOverride = vi.hoisted(() => ({ current: null as null | ((viewer: CustomerViewer) => CustomerLens | null) }));
const realLens = vi.hoisted(() => ({ current: null as null | ((viewer: CustomerViewer) => CustomerLens) }));
vi.mock('./shared/customerLens', async importOriginal => {
	const actual = await importOriginal<typeof import('./shared/customerLens')>();
	realLens.current = actual.customerLens;
	return { ...actual, customerLens: (viewer: CustomerViewer) => lensOverride.current?.(viewer) ?? actual.customerLens(viewer) };
});
/** The real rule, for overrides that change one flag. */
const customerLensOf = (viewer: CustomerViewer) => realLens.current!(viewer);

const modules = import.meta.glob('./**/*.ts');
const COMPANY_WIDE = 'Customers is open to company-wide staff only until customers have branches.';
const CAP_CUSTOMER = `A customer can have up to ${TAGS_PER_CUSTOMER} tags. Remove one first.`;
const TODAY = resortTodayIso();

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); lensOverride.current = null; });

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
	const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
	const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier' });
	const branchId = await owner.run(ctx => seedTestBranch(ctx));
	for (const [email, role, client] of [['manager@example.com', 'manager', manager], ['cashier@example.com', 'cashier', cashier]] as const) {
		await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
		await client.mutation(api.auth.staffAccess.claimInvite, {});
	}
	const customer = (name: string) => owner.mutation(api.pos.customers.createCustomer, { name });
	const tag = (name: string, color: TagColor = 'grey') => owner.mutation(api.pos.customerTags.createTag, { name, color });
	const add = (customerId: Id<'customers'>, tagId: Id<'customerTags'>, who = owner) => who.mutation(api.pos.customerTags.addTag, { customerId, tagId });
	const tagsOf = async (customerId: Id<'customers'>) => (await owner.query(api.pos.customerTags.customerTags, { customerId })).tags.map(item => item.name);
	const listed = async (archived?: boolean) => (await owner.query(api.pos.customerTags.listTags, archived === undefined ? {} : { archived })).map(item => [item.name, item.customers]);
	const history = (customerId: Id<'customers'>) => t.run(ctx => ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customer').eq('entityId', customerId)).collect());
	const tagHistory = (tagId: Id<'customerTags'>) => t.run(ctx => ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customerTag').eq('entityId', tagId)).collect());
	const merge = (sourceId: Id<'customers'>, destinationId: Id<'customers'>, who = owner) => who.mutation(api.pos.customers.mergeCustomers, {
		sourceId, destinationId, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: `merge-${sourceId}-${destinationId}`,
	});
	/** Customers inserted directly, for volumes the endpoints would take long to build. */
	const bulkCustomers = (count: number) => t.run(async ctx => {
		const ids: Id<'customers'>[] = [];
		for (let i = 0; i < count; i++) ids.push(await ctx.db.insert('customers', { name: `Guest ${i}`, revision: 0, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 }));
		return ids;
	});
	const link = (customerId: Id<'customers'>, tagId: Id<'customerTags'>) => t.run(async ctx => {
		await ctx.db.insert('customerTagLinks', { customerId, tagId, addedBy: 'owner@example.com', addedAt: Date.now() });
		const row = await ctx.db.get(tagId);
		if (row) await ctx.db.patch(tagId, { customers: row.customers + 1 });
	});
	return { t, owner, manager, cashier, branchId, customer, tag, add, tagsOf, listed, history, tagHistory, merge, bulkCustomers, link };
}

type Setup = Awaited<ReturnType<typeof setup>>;
type Client = Setup['owner'];
type Ids = { customerId: Id<'customers'>; tagId: Id<'customerTags'>; otherId: Id<'customerTags'> };

const READS: [string, (c: Client, ids: Ids) => Promise<unknown>][] = [
	['listTags', c => c.query(api.pos.customerTags.listTags, {})],
	['customerTags', (c, { customerId }) => c.query(api.pos.customerTags.customerTags, { customerId })],
];
const EDITS: [string, (c: Client, ids: Ids) => Promise<unknown>][] = [
	['addTag', (c, { customerId, tagId }) => c.mutation(api.pos.customerTags.addTag, { customerId, tagId })],
	['removeTag', (c, { customerId, tagId }) => c.mutation(api.pos.customerTags.removeTag, { customerId, tagId })],
	['addTagToCustomers', (c, { customerId, tagId }) => c.mutation(api.pos.customerTags.addTagToCustomers, { customerIds: [customerId], tagId })],
	['removeTagFromCustomers', (c, { customerId, tagId }) => c.mutation(api.pos.customerTags.removeTagFromCustomers, { customerIds: [customerId], tagId })],
];
const MANAGES: [string, (c: Client, ids: Ids) => Promise<unknown>][] = [
	['createTag', c => c.mutation(api.pos.customerTags.createTag, { name: 'New one', color: 'blue' })],
	['updateTag', (c, { tagId }) => c.mutation(api.pos.customerTags.updateTag, { tagId, color: 'rose' })],
	['archiveTag', (c, { tagId }) => c.mutation(api.pos.customerTags.archiveTag, { tagId })],
	['restoreTag', (c, { tagId }) => c.mutation(api.pos.customerTags.restoreTag, { tagId })],
	['mergeTags', (c, { tagId, otherId }) => c.mutation(api.pos.customerTags.mergeTags, { fromId: otherId, intoId: tagId })],
];

describe('tag access by lens flag', () => {
	it('lets owners read, edit and manage tags, and front desk (D1, PR 6) read and add or remove them but never shape the list', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const ids = { customerId, tagId: await s.tag('Honeymoon'), otherId: await s.tag('Wedding') };
		for (const who of [s.manager, s.cashier]) {
			for (const [name, call] of [...READS, ...EDITS]) await expect(call(who, ids), name).resolves.not.toThrow();
			for (const [name, call] of MANAGES) await expect(call(who, ids), name).rejects.toThrow(COMPANY_WIDE);
		}
		for (const [name, call] of [...READS, ...EDITS, ...MANAGES]) await expect(call(s.owner, ids), name).resolves.not.toThrow();
		// A cashier's add is a real link with its history row, named for them.
		await s.add(customerId, ids.tagId, s.cashier);
		expect(await s.tagsOf(customerId)).toEqual(['Honeymoon']);
		expect((await s.history(customerId)).filter(row => row.kind === 'tag_added').slice(-1)[0]).toMatchObject({ actor: 'cashier@example.com' });
		// The tag list's own history (who renamed or archived) stays with those who shape it.
		for (const who of [s.manager, s.cashier]) {
			await expect(who.query(api.settings.recordHistory.list, { entityType: 'customerTag', entityId: ids.tagId, paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow(COMPANY_WIDE);
		}
	});

	it('guards each endpoint with its own flag: tagsView reads, tagsEdit adds and removes, tagsManage shapes the list', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const ids = { customerId, tagId: await s.tag('Honeymoon'), otherId: await s.tag('Wedding') };
		const none: CustomerLens = {
			directory: false, contact: false, edit: false, merge: false, stays: false, due: false, money: false, adjustCredit: false, finance: false,
			consent: false, chats: false, tagsView: false, tagsEdit: false, tagsManage: false, quickView: false,
			quickContact: false, quickStays: false, quickDue: false, quickBalances: false, queues: false, wishes: false,
		};
		const cashierLens = (flags: Partial<CustomerLens>) => { lensOverride.current = viewer => viewer.role === 'cashier' ? { ...none, ...flags } : null; };

		// Front desk after D1 (PR 6): reads and adds or removes from the list, never shapes it.
		cashierLens({ tagsView: true, tagsEdit: true });
		for (const [name, call] of [...READS, ...EDITS]) await expect(call(s.cashier, ids), name).resolves.not.toThrow();
		for (const [name, call] of MANAGES) await expect(call(s.cashier, ids), name).rejects.toThrow(COMPANY_WIDE);

		// Seeing tags alone doesn't allow changing them.
		cashierLens({ tagsView: true });
		for (const [name, call] of READS) await expect(call(s.cashier, ids), name).resolves.not.toThrow();
		for (const [name, call] of [...EDITS, ...MANAGES]) await expect(call(s.cashier, ids), name).rejects.toThrow(COMPANY_WIDE);

		// Managing is its own flag: it doesn't let a viewer read or tag a customer.
		cashierLens({ tagsManage: true });
		for (const [name, call] of [...READS, ...EDITS]) await expect(call(s.cashier, ids), name).rejects.toThrow(COMPANY_WIDE);
		await expect(s.cashier.mutation(api.pos.customerTags.createTag, { name: 'Desk made', color: 'teal' })).resolves.toBeTruthy();
		// The directory's rows carry tags only for viewers whose lens shows them.
		lensOverride.current = null;
		await s.add(customerId, ids.tagId);
		lensOverride.current = viewer => viewer.role === 'owner' ? { ...none, directory: true } : null;
		const rows = await s.owner.query(api.pos.customers.listCustomers, { query: '', archived: false, paginationOpts: { numItems: 10, cursor: null } });
		expect(rows.page.find(row => row._id === customerId)?.tags).toEqual([]);
		// Nor does the timeline name the tag: the row says a tag was added, not which.
		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null });
		const added = timeline.events.find(event => event.kind === 'profile' && event.change === 'tag_added');
		expect(added).toBeDefined();
		expect(added).not.toHaveProperty('tags');
	});
});

describe('tag caps', () => {
	it('holds 20 tags a customer, refusing the 21st with words staff can act on', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const tags = await Promise.all(Array.from({ length: TAGS_PER_CUSTOMER + 1 }, (_, i) => s.tag(`Tag ${i}`)));
		for (const tagId of tags.slice(0, TAGS_PER_CUSTOMER)) await s.add(customerId, tagId);
		await expect(s.add(customerId, tags[TAGS_PER_CUSTOMER])).rejects.toThrow(CAP_CUSTOMER);
		expect(await s.owner.query(api.pos.customerTags.customerTags, { customerId })).toMatchObject({ full: true });
		expect(await s.tagsOf(customerId)).toHaveLength(TAGS_PER_CUSTOMER);
		// Creating and adding at once is refused whole: no tag is left behind.
		await expect(s.owner.mutation(api.pos.customerTags.createTag, { name: 'One more', color: 'grey', customerId })).rejects.toThrow(CAP_CUSTOMER);
		expect((await s.listed()).map(([name]) => name)).not.toContain('One more');
	});

	// convex-test runs these mutations one after another, so this checks the cap logic, not a live race.
	// In production the guard is Convex's optimistic concurrency: each add reads the customer's link range,
	// so two adds racing the cap conflict and one is retried, then sees 20 and is refused.
	it('cap logic: of five adds at 18 tags, two land and three are refused', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const tags = await Promise.all(Array.from({ length: TAGS_PER_CUSTOMER + 3 }, (_, i) => s.tag(`Tag ${i}`)));
		for (const tagId of tags.slice(0, TAGS_PER_CUSTOMER - 2)) await s.add(customerId, tagId);
		const results = await Promise.allSettled(tags.slice(TAGS_PER_CUSTOMER - 2).map(tagId => s.add(customerId, tagId)));
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2);
		expect(results.filter(result => result.status === 'rejected').map(result => String((result as PromiseRejectedResult).reason))).toEqual(Array(3).fill(expect.stringContaining(CAP_CUSTOMER)));
		expect(await s.tagsOf(customerId)).toHaveLength(TAGS_PER_CUSTOMER);
	});

	// As above: sequential in convex-test; in production every create reads the whole tag range, so creates
	// racing the last place conflict and are retried one after the other.
	it('cap logic: 300 tags in all, archived ones included; of three creates for the last place, one lands', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			for (let i = 0; i < TAGS_TOTAL - 1; i++) {
				await ctx.db.insert('customerTags', { name: `Tag ${i}`, nameKey: `tag ${i}`, color: 'grey', customers: 0, createdBy: 'owner@example.com', createdAt: 1, ...(i % 2 ? { archivedAt: 1 } : {}) });
			}
		});
		const results = await Promise.allSettled(['Last A', 'Last B', 'Last C'].map(name => s.tag(name)));
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
		expect(results.filter(result => result.status === 'rejected').map(result => String((result as PromiseRejectedResult).reason))).toEqual(Array(2).fill(expect.stringContaining(TAG_CAP_TOTAL)));
		expect(await s.t.run(async ctx => (await ctx.db.query('customerTags').collect()).length)).toBe(TAGS_TOTAL);
	});
});

describe('tag names', () => {
	it('treats case and spaces as the same tag, on create and on rename, and names an archived twin', async () => {
		const s = await setup();
		const seaView = await s.tag('  Sea   view ');
		expect(await s.listed()).toEqual([['Sea view', 0]]);
		for (const name of ['sea view', 'SEA VIEW', ' Sea  View']) await expect(s.tag(name)).rejects.toThrow('“Sea view” already exists. Pick it from the list.');
		const pool = await s.tag('Pool');
		await expect(s.owner.mutation(api.pos.customerTags.updateTag, { tagId: pool, name: 'sea VIEW' })).rejects.toThrow('“Sea view” already exists');
		// Renaming a tag to its own name in other case is fine.
		await s.owner.mutation(api.pos.customerTags.updateTag, { tagId: seaView, name: 'Sea View' });
		await s.owner.mutation(api.pos.customerTags.archiveTag, { tagId: seaView });
		await expect(s.tag('sea view')).rejects.toThrow('“Sea View” already exists and is archived. Restore it on Manage tags.');
		await expect(s.tag('   ')).rejects.toThrow('Enter a tag name.');
		await expect(s.tag('\u200B\u200D\uFEFF')).rejects.toThrow('Enter a tag name.');
		// Hidden characters don't make a second "Pool".
		await expect(s.tag('Po\u200Bol')).rejects.toThrow('“Pool” already exists.');
		await expect(s.tag('x'.repeat(33))).rejects.toThrow('Keep tag names to 32 characters.');
		await expect(s.tag('x'.repeat(32))).resolves.toBeTruthy();
	});

	it('records a rename or recolour once, and nothing for an unchanged save', async () => {
		const s = await setup();
		const tagId = await s.tag('Vegan', 'green');
		await s.owner.mutation(api.pos.customerTags.updateTag, { tagId, name: 'Vegan diet', color: 'teal' });
		await s.owner.mutation(api.pos.customerTags.updateTag, { tagId, name: 'Vegan diet', color: 'teal' });
		expect((await s.tagHistory(tagId)).map(row => [row.kind, row.before, row.after])).toEqual([
			['created', undefined, { name: 'Vegan', color: 'green' }],
			['edited', { name: 'Vegan', color: 'green' }, { name: 'Vegan diet', color: 'teal' }],
		]);
	});
});

describe('adding and removing tags', () => {
	it('adds once however often it is asked, removes, and writes one history row each, shown on the timeline', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const tagId = await s.tag('Honeymoon', 'rose');
		await s.add(customerId, tagId);
		await s.add(customerId, tagId);
		expect(await s.tagsOf(customerId)).toEqual(['Honeymoon']);
		expect(await s.listed()).toEqual([['Honeymoon', 1]]);
		await s.owner.mutation(api.pos.customerTags.removeTag, { customerId, tagId });
		await s.owner.mutation(api.pos.customerTags.removeTag, { customerId, tagId });
		expect(await s.tagsOf(customerId)).toEqual([]);
		expect(await s.listed()).toEqual([['Honeymoon', 0]]);
		const rows = (await s.history(customerId)).filter(row => row.kind.startsWith('tag'));
		expect(rows.map(row => [row.kind, row.actor, row.before, row.after])).toEqual([
			['tag_added', 'owner@example.com', undefined, { tagId, tag: 'Honeymoon' }],
			['tag_removed', 'owner@example.com', { tagId, tag: 'Honeymoon' }, undefined],
		]);
		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId, cursor: null });
		expect(timeline.events.filter(event => event.kind === 'profile' && event.change.startsWith('tag'))).toEqual([
			expect.objectContaining({ change: 'tag_removed', tags: ['Honeymoon'] }),
			expect.objectContaining({ change: 'tag_added', tags: ['Honeymoon'] }),
		]);
	});

	it("refuses merged and archived customers in today's words", async () => {
		const s = await setup();
		const [kept, old, archived] = [await s.customer('Mia'), await s.customer('Mia old'), await s.customer('Mia gone')];
		const tagId = await s.tag('Honeymoon');
		await s.merge(old, kept);
		await s.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
		await expect(s.add(old, tagId)).rejects.toThrow('This profile was merged. Open the kept customer to change its tags.');
		await expect(s.add(archived, tagId)).rejects.toThrow('Restore this customer before changing its tags.');
		await expect(s.owner.mutation(api.pos.customerTags.removeTag, { customerId: archived, tagId })).rejects.toThrow('Restore this customer before changing its tags.');
		await expect(s.owner.mutation(api.pos.customerTags.createTag, { name: 'New', color: 'grey', customerId: archived })).rejects.toThrow('Restore this customer before changing its tags.');
	});

	it('shows active tags on directory rows (search and value views), oldest first', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const [a, b, c] = [await s.tag('Honeymoon', 'rose'), await s.tag('Sea view', 'blue'), await s.tag('Vegan', 'green')];
		for (const tagId of [b, a, c]) { await s.add(customerId, tagId); vi.setSystemTime(Date.now() + 1000); }
		await s.owner.mutation(api.pos.customerTags.archiveTag, { tagId: c });
		const search = await s.owner.query(api.pos.customers.listCustomers, { query: '', archived: false, paginationOpts: { numItems: 10, cursor: null } });
		expect(search.page[0].tags).toEqual([{ _id: b, name: 'Sea view', color: 'blue' }, { _id: a, name: 'Honeymoon', color: 'rose' }]);
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		const sorted = await s.owner.query(api.pos.customerValue.listCustomerValues, { view: 'bySpend', today: TODAY, paginationOpts: { numItems: 10, cursor: null } });
		expect(sorted.page[0].tags.map(item => item.name)).toEqual(['Sea view', 'Honeymoon']);
	});
});

describe('tag names in history for viewers without tags', () => {
	it("shows a viewer whose lens hides tags that a tag changed, never which, in Checkout's history and the history list", async () => {
		const s = await setup();
		const [kept, old] = [await s.customer('Mia'), await s.customer('Mia old')];
		const tags = await Promise.all(Array.from({ length: TAGS_PER_CUSTOMER + 1 }, (_, i) => s.tag(`Secret ${i}`)));
		for (const tagId of tags.slice(0, TAGS_PER_CUSTOMER)) await s.add(kept, tagId);
		await s.owner.mutation(api.pos.customerTags.removeTag, { customerId: kept, tagId: tags[0] });
		await s.add(old, tags[0]);
		await s.add(old, tags[TAGS_PER_CUSTOMER]);
		await s.merge(old, kept);
		const paginationOpts = { numItems: 50, cursor: null };
		// Branch managers see tags since PR 6, so they read the names in Checkout's history.
		expect(JSON.stringify((await s.manager.query(api.pos.customers.customerHistory, { customerId: kept, paginationOpts })).page)).toContain('Secret 0');
		lensOverride.current = viewer => viewer.role === 'manager' ? { ...customerLensOf(viewer), tagsView: false } : null;
		const rows = [
			...(await s.manager.query(api.pos.customers.customerHistory, { customerId: kept, paginationOpts })).page,
			...(await s.manager.query(api.settings.recordHistory.list, { entityType: 'customer', entityId: kept, paginationOpts })).page,
			...(await s.manager.query(api.settings.recordHistory.list, { entityType: 'customer', paginationOpts })).page,
		];
		expect(new Set(rows.map(row => row.kind))).toEqual(new Set(['created', 'merge_started', 'merged', 'tag_added', 'tag_removed', 'tags_not_moved']));
		expect(JSON.stringify(rows)).not.toContain('Secret');
		// Owners still read them in full.
		const owned = await s.owner.query(api.pos.customers.customerHistory, { customerId: kept, paginationOpts });
		expect(JSON.stringify(owned.page)).toContain('Secret 0');
	});
});

describe('archive and restore', () => {
	it('takes an archived tag out of the list and the picker but keeps it on customers, and Restore puts it back', async () => {
		const s = await setup();
		const customerId = await s.customer('Mia');
		const other = await s.customer('Kenji');
		const tagId = await s.tag('Allergy', 'amber');
		await s.add(customerId, tagId);
		await s.owner.mutation(api.pos.customerTags.archiveTag, { tagId });
		await s.owner.mutation(api.pos.customerTags.archiveTag, { tagId });
		expect(await s.listed()).toEqual([]);
		expect(await s.listed(true)).toEqual([['Allergy', 1]]);
		expect((await s.owner.query(api.pos.customerTags.customerTags, { customerId })).tags).toEqual([expect.objectContaining({ name: 'Allergy', archived: true })]);
		await expect(s.add(other, tagId)).rejects.toThrow('“Allergy” is archived. Restore it on Manage tags first.');
		// Staff can still take an archived tag off.
		await s.owner.mutation(api.pos.customerTags.restoreTag, { tagId });
		expect(await s.listed()).toEqual([['Allergy', 1]]);
		await s.add(other, tagId);
		expect(await s.listed()).toEqual([['Allergy', 2]]);
		expect((await s.tagHistory(tagId)).map(row => row.kind)).toEqual(['created', 'archived', 'restored']);
	});
});

describe('merging tags', () => {
	it('moves every customer onto the kept tag once, then deletes the merged tag and records it', async () => {
		const s = await setup();
		const [c1, c2, c3] = [await s.customer('One'), await s.customer('Two'), await s.customer('Three')];
		const [from, into] = [await s.tag('Sea-view'), await s.tag('Sea view')];
		await s.add(c1, from);
		await s.add(c2, from);
		await s.add(c2, into);
		await s.add(c3, into);
		await s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: from, intoId: into });
		for (const id of [c1, c2, c3]) expect(await s.tagsOf(id)).toEqual(['Sea view']);
		expect(await s.listed()).toEqual([['Sea view', 3]]);
		expect(await s.t.run(ctx => ctx.db.get(from))).toBeNull();
		expect((await s.tagHistory(into)).map(row => [row.kind, row.before?.name, row.after?.name])).toEqual([['created', undefined, 'Sea view'], ['merged', 'Sea-view', 'Sea view']]);
		expect((await s.tagHistory(from)).map(row => row.kind)).toEqual(['created', 'merge_started', 'merged']);
		// A merged tag frees its place: the name can be used again.
		await expect(s.tag('Sea-view')).resolves.toBeTruthy();
	});

	it('moves links 100 at a time through scheduled batches, hiding the merging tag; asking again resumes only a stopped chain', async () => {
		const s = await setup();
		const customers = await s.bulkCustomers(250);
		const [from, into] = [await s.tag('Corp'), await s.tag('Corporate')];
		for (const id of customers) await s.link(id, from);
		await s.link(customers[0], into);
		await s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: from, intoId: into });
		// First batch ran inline: 100 links handled, the rest wait for the scheduler.
		expect(await s.t.run(async ctx => (await ctx.db.query('customerTagLinks').withIndex('by_tagId_and_addedAt', q => q.eq('tagId', from)).collect()).length)).toBe(150);
		expect((await s.owner.query(api.pos.customerTags.listTags, {})).find(item => item.name === 'Corp')).toMatchObject({ mergingInto: 'Corporate', customers: 150 });
		await expect(s.add(customers[0], from)).rejects.toThrow('This tag is being merged into another.');
		await expect(s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: into, intoId: from })).rejects.toThrow('“Corp” is being merged into another tag. Pick that one instead.');
		// The next batch is scheduled, so asking again starts no second chain.
		await s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: from, intoId: into });
		const remaining = () => s.t.run(async ctx => (await ctx.db.query('customerTagLinks').withIndex('by_tagId_and_addedAt', q => q.eq('tagId', from)).collect()).length);
		expect(await remaining()).toBe(150);
		// A chain that stopped (here: its batch cancelled) is resumed by asking again.
		await s.t.run(async ctx => {
			const batch = (await ctx.db.get(from))?.mergeBatch;
			if (batch) await ctx.scheduler.cancel(batch);
		});
		await s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: from, intoId: into });
		expect(await remaining()).toBe(50);
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name.includes('continueTagMerge') && job.state.kind === 'success').length)).toBe(1);
		expect(await s.t.run(ctx => ctx.db.get(from))).toBeNull();
		const links = await s.t.run(ctx => ctx.db.query('customerTagLinks').withIndex('by_tagId_and_addedAt', q => q.eq('tagId', into)).collect());
		expect(links).toHaveLength(250);
		expect(new Set(links.map(row => row.customerId)).size).toBe(250);
		expect(await s.listed()).toEqual([['Corporate', 250]]);
	});

	it('refuses merging a tag into itself, into an archived tag, or a tag others are merging into', async () => {
		const s = await setup();
		const [a, b, c] = [await s.tag('A'), await s.tag('B'), await s.tag('C')];
		const customers = await s.bulkCustomers(150);
		for (const id of customers) await s.link(id, c);
		await expect(s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: a, intoId: a })).rejects.toThrow('Choose two different tags.');
		await s.owner.mutation(api.pos.customerTags.archiveTag, { tagId: b });
		await expect(s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: a, intoId: b })).rejects.toThrow('Restore “B” before merging into it.');
		await s.owner.mutation(api.pos.customerTags.restoreTag, { tagId: b });
		await s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: c, intoId: a });
		await expect(s.owner.mutation(api.pos.customerTags.mergeTags, { fromId: a, intoId: b })).rejects.toThrow('Another tag is being merged into “A”. Wait for it to finish.');
		await expect(s.owner.mutation(api.pos.customerTags.archiveTag, { tagId: c })).rejects.toThrow('This tag is being merged into another. Wait for it to finish.');
		// Nor can the tag being merged into be archived while links still move onto it.
		await expect(s.owner.mutation(api.pos.customerTags.archiveTag, { tagId: a })).rejects.toThrow('Another tag is being merged into “A”. Wait for it to finish.');
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.listed()).toEqual([['A', 150], ['B', 0]]);
	});
});

describe('customer merge and tags', () => {
	it("joins the merged profile's tags to the kept customer's without duplicates", async () => {
		const s = await setup();
		const [kept, old] = [await s.customer('Mia'), await s.customer('Mia old')];
		const [a, b, c] = [await s.tag('Honeymoon'), await s.tag('Sea view'), await s.tag('Vegan')];
		await s.add(old, a);
		await s.add(old, b);
		await s.add(kept, b);
		await s.add(kept, c);
		await s.merge(old, kept);
		expect((await s.tagsOf(kept)).sort()).toEqual(['Honeymoon', 'Sea view', 'Vegan']);
		expect(await s.tagsOf(old)).toEqual([]);
		expect(await s.listed()).toEqual([['Honeymoon', 1], ['Sea view', 1], ['Vegan', 1]]);
		expect((await s.history(kept)).some(row => row.kind === 'tags_not_moved')).toBe(false);
		expect(await s.t.run(ctx => ctx.db.query('customerMergeJobs').first())).toMatchObject({ status: 'completed' });
	});

	it('keeps the 20 cap: tags that do not fit are named in the merge history, never dropped silently', async () => {
		const s = await setup();
		const [kept, old] = [await s.customer('Mia'), await s.customer('Mia old')];
		const tags = await Promise.all(Array.from({ length: TAGS_PER_CUSTOMER + 2 }, (_, i) => s.tag(`Tag ${String(i).padStart(2, '0')}`)));
		for (const tagId of tags.slice(0, TAGS_PER_CUSTOMER - 1)) await s.add(kept, tagId);
		// One overlap (Tag 00), and three new tags for one free place.
		for (const tagId of [tags[0], ...tags.slice(TAGS_PER_CUSTOMER - 1)]) await s.add(old, tagId);
		await s.merge(old, kept);
		expect(await s.tagsOf(kept)).toHaveLength(TAGS_PER_CUSTOMER);
		expect(await s.tagsOf(old)).toEqual([]);
		const [row] = (await s.history(kept)).filter(item => item.kind === 'tags_not_moved');
		expect(row).toMatchObject({ actor: 'owner@example.com', reason: 'Same guest', after: { sourceId: old, destinationId: kept } });
		expect(row.after.tags).toHaveLength(2);
		const kept20 = new Set(await s.tagsOf(kept));
		for (const item of row.after.tags as { name: string }[]) expect(kept20.has(item.name)).toBe(false);
		const timeline = await s.owner.query(api.pos.customerHistory.customerTimeline, { customerId: kept, cursor: null });
		expect(timeline.events.find(event => event.kind === 'profile' && event.change === 'tags_not_moved')).toMatchObject({ tags: (row.after.tags as { name: string }[]).map(item => item.name) });
		// Counts follow: every tag is on exactly the customers that carry it.
		const counts = (await s.owner.query(api.pos.customerTags.listTags, {})).map(item => item.customers);
		expect(counts.reduce((sum: number, count) => sum + (count ?? 0), 0)).toBe(TAGS_PER_CUSTOMER);
	});

	it('resumes the tags stage in a later batch against the shrinking source index', async () => {
		const s = await setup();
		const [kept, old] = [await s.customer('Mia'), await s.customer('Mia old')];
		const tags = await Promise.all(Array.from({ length: 5 }, (_, i) => s.tag(`Tag ${i}`)));
		for (const tagId of tags) await s.add(old, tagId);
		// 99 receipts use all but one of the first batch, so the tags stage starts with one move left.
		await s.t.run(async ctx => {
			for (let i = 0; i < 99; i++) await insertFixture(ctx, 'orders', { customerId: old, status: 'paid', hasItems: true, itemCount: 1, total: 100, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1, paidAt: 1 });
		});
		await s.merge(old, kept);
		const job = await s.t.run(ctx => ctx.db.query('customerMergeJobs').first());
		expect(job).toMatchObject({ status: 'running', stage: 'tags', movedOrders: 99 });
		expect(await s.tagsOf(old)).toHaveLength(4);
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.t.run(ctx => ctx.db.query('customerMergeJobs').first())).toMatchObject({ status: 'completed' });
		expect((await s.tagsOf(kept)).sort()).toEqual(['Tag 0', 'Tag 1', 'Tag 2', 'Tag 3', 'Tag 4']);
		expect(await s.tagsOf(old)).toEqual([]);
	});

	it('lets a branch manager merge a profile holding tags now that they see tags (PR 6), and refuses a viewer whose lens hides them', async () => {
		const s = await setup();
		const [kept, tagged, hidden] = [await s.customer('Mia'), await s.customer('Mia old'), await s.customer('Mia spare')];
		await s.add(tagged, await s.tag('Honeymoon'));
		await s.add(hidden, await s.tag('Wedding'));
		// Without tagsView, tags still need an owner, as other Customers data does.
		lensOverride.current = viewer => viewer.role === 'manager' ? { ...customerLensOf(viewer), tagsView: false } : null;
		await expect(s.merge(hidden, kept, s.manager)).rejects.toThrow('This merge needs an owner.');
		expect(await s.tagsOf(hidden)).toEqual(['Wedding']);
		lensOverride.current = null;
		await expect(s.merge(tagged, kept, s.manager)).resolves.toMatchObject({ replayed: false });
		await s.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(await s.tagsOf(kept)).toEqual(['Honeymoon']);
		// Other Customers data keeps its rule: a profile with a birthday still needs an owner, tags or not.
		const [born, other] = [await s.customer('Mia born'), await s.customer('Mia other')];
		await s.t.run(ctx => ctx.db.patch(born, { birthday: '01-24' }));
		await expect(s.merge(born, other, s.manager)).rejects.toThrow('This merge needs an owner.');
		await s.add(born, await s.tag('Anniversary'));
		await expect(s.merge(born, other, s.manager)).rejects.toThrow('This merge needs an owner.');
		expect(await s.tagsOf(born)).toEqual(['Anniversary']);
	});
});

describe('tagging ticked customers together (366)', () => {
	const bulk = (s: Setup, customerIds: Id<'customers'>[], tagId: Id<'customerTags'>, who = s.owner) => who.mutation(api.pos.customerTags.addTagToCustomers, { customerIds, tagId });
	const unbulk = (s: Setup, customerIds: Id<'customers'>[], tagId: Id<'customerTags'>, who = s.owner) => who.mutation(api.pos.customerTags.removeTagFromCustomers, { customerIds, tagId });

	it('adds only where it is missing, says where, writes the same history as one, and Undo takes away only that', async () => {
		const s = await setup();
		const [a, b, c] = [await s.customer('Mia'), await s.customer('Ben'), await s.customer('Lek')];
		const tagId = await s.tag('Honeymoon');
		await s.add(b, tagId);
		const added = await bulk(s, [a, b, c, a], tagId);
		expect(added).toEqual([a, c]);
		for (const id of [a, b, c]) expect(await s.tagsOf(id)).toEqual(['Honeymoon']);
		expect(await s.listed()).toEqual([['Honeymoon', 3]]);
		for (const id of [a, b, c]) expect((await s.history(id)).filter(row => row.kind === 'tag_added')).toHaveLength(1);
		await unbulk(s, added, tagId);
		expect([await s.tagsOf(a), await s.tagsOf(b), await s.tagsOf(c)]).toEqual([[], ['Honeymoon'], []]);
		expect(await s.listed()).toEqual([['Honeymoon', 1]]);
		expect((await s.history(a)).map(row => row.kind).slice(-2)).toEqual(['tag_added', 'tag_removed']);
	});

	it('changes nothing and names the customer when one is archived or has no room, and takes at most 100', async () => {
		const s = await setup();
		const ok = await s.customer('Mia'), old = await s.customer('Ben'), packed = await s.customer('Lek');
		const tagId = await s.tag('Honeymoon');
		await s.t.run(ctx => ctx.db.patch(old, { archivedAt: 5 }));
		await expect(bulk(s, [ok, old], tagId)).rejects.toThrow('Nobody was tagged: “Ben” is archived.');
		for (let i = 0; i < TAGS_PER_CUSTOMER; i++) await s.link(packed, await s.tag(`Tag ${i}`));
		await expect(bulk(s, [ok, packed], tagId)).rejects.toThrow(`Nobody was tagged: “Lek” already has ${TAGS_PER_CUSTOMER} tags, the most allowed.`);
		// All of them at once, so one press can leave them out; someone being erased has no name any more.
		const leaving = await s.customer('Som');
		await s.t.run(ctx => ctx.db.patch(leaving, { erasingAt: 5 }));
		const refusal = await bulk(s, [ok, old, packed, leaving], tagId).catch((error: { data: unknown }) => error.data);
		expect(refusal).toEqual({ code: 'tag_bulk_closed', customers: [old, leaving, packed], message: `Nobody was tagged: “Ben” is archived, “Lek” already has ${TAGS_PER_CUSTOMER} tags, the most allowed, one is being erased.` });
		expect(await s.tagsOf(ok)).toEqual([]);
		const many = await s.bulkCustomers(101);
		await expect(bulk(s, many, tagId)).rejects.toThrow('Tick 1 to 100 customers.');
		expect(await bulk(s, many.slice(0, 100), tagId)).toHaveLength(100);
		await expect(bulk(s, [], tagId)).rejects.toThrow('Tick 1 to 100 customers.');
	});

	it('Undo takes the tag off everyone it still can, and says who keeps it', async () => {
		const s = await setup();
		const [a, b, c] = [await s.customer('Mia'), await s.customer('Ben'), await s.customer('Lek')];
		const tagId = await s.tag('Wrong');
		const added = await bulk(s, [a, b, c], tagId);
		await s.t.run(ctx => ctx.db.patch(b, { archivedAt: 5 }));
		expect(await unbulk(s, added, tagId)).toBe('Taken off 2 customers. It stays on the rest: “Ben” is archived.');
		expect([await s.tagsOf(a), await s.tagsOf(b), await s.tagsOf(c)]).toEqual([[], ['Wrong'], []]);
		await expect(unbulk(s, [b], tagId)).rejects.toThrow('The tag stays: “Ben” is archived.');
		expect(await unbulk(s, [a, c], tagId)).toBeNull();
	});

	it('refuses a customer this person cannot open, without their name, and Undo leaves them as they are', async () => {
		// Its own list of rights counts only with the customer page's switch on.
		vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
		const s = await setup();
		const here = await s.customer('Mia'), away = await s.customer('Ben'), closed = await s.customer('Lek');
		const tagId = await s.tag('Honeymoon');
		await s.t.run(async ctx => {
			const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'cashier@example.com')).unique();
			await ctx.db.patch(grant!._id, { customerAccess: ['book'] });
			await ctx.db.patch(closed, { archivedAt: 5 });
			const propertyId = await ctx.db.insert('properties', { name: 'Villa Sala', slug: 'sala', tagline: '', description: '', area: 120, pricePerNight: 1000, currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, images: [], directDiscountPercent: 0, amenities: [], tourRoomIds: [], status: 'active' });
			await insertFixture(ctx, 'bookings', { propertyId, customerId: here, guestName: 'Mia', guestPhone: '+66811112222', checkIn: TODAY, checkOut: TODAY, guests: 2, nights: 1, subtotal: 1000, discountAmount: 0, total: 1000, currency: 'THB', paymentStatus: 'pending', status: 'confirmed', source: 'admin', createdAt: 1 } as never);
		});
		await expect(s.add(here, tagId, s.cashier)).resolves.toBeNull();
		await s.t.run(async ctx => { for (const link of await ctx.db.query('customerTagLinks').collect()) await ctx.db.delete(link._id); });
		const said = await bulk(s, [here, away, closed], tagId, s.cashier).catch((error: { data: unknown }) => error.data);
		expect(said).toEqual({ code: 'tag_bulk_closed', customers: [away, closed], message: 'Nobody was tagged: 2 aren’t open to you now.' });
		expect(await s.tagsOf(here)).toEqual([]);
		expect(await bulk(s, [here], tagId, s.cashier)).toEqual([here]);
		await s.link(away, tagId);
		expect(await unbulk(s, [here, away], tagId, s.cashier)).toBe('Taken off 1 customer. It stays on the rest: one isn’t open to you now.');
		expect([await s.tagsOf(here), await s.tagsOf(away)]).toEqual([[], ['Honeymoon']]);
		await expect(unbulk(s, [away], tagId, s.cashier)).rejects.toThrow('The tag stays: one isn’t open to you now.');
	});
});
