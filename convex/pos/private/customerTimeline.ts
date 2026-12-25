import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { inGroups, readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { isCredit } from '../../shared/commerce';
import { isCalendarDate } from '../../shared/dates';
import { formatReceiptNumber, orderTitle, roundMoney } from '../../shared/orderMath';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { keepBranches, nameReader, ownedBenefits, voucherLabel, type Owner } from './customerLedger';
import { budgetedReads, mergedProfiles } from './customerReads';
import { openOrderReturn, readCommerceReceiptStatus, readOrderProjection } from './orderLifecycle';
import { orderLines } from './orderLines';
import { classifyReceipt, type ClassifiedReceipt } from './orderNet';
import { rowsReturned } from './returnPlan';

/**
 * A customer's history in one list, newest first (README Phase 3b): stays, receipts (with voids and
 * refunds), service visits, package and voucher events, stay link changes and profile changes
 * (created, archived, merges), and (Phase 4a) linked chats, for the customer and every
 * profile merged into it.
 *
 * Paging. Every row has a position: its time, then its source (a fixed order of source names), then
 * its `_creationTime` (which Convex appends to every index), newest first. A page's cursor is the
 * position of its last row. Each source is its own index range read just after the cursor, at most a
 * page plus one row (`.take`, never `.paginate`, and no reactive end cursor): rows of a later source
 * at the cursor's time, rows of the cursor's own source at that time with an earlier `_creationTime`,
 * then older rows. A row is shown once every range that stopped early has read past it, so no row is
 * skipped or repeated, however many share one instant. Every read counts against the invocation's
 * read budget; when it runs out the page says it may be missing events.
 */

export const TIMELINE_PAGE = 20;
/** Stays per profile whose link changes are read (latest check-in first); more marks the page partial. */
const LINKED_STAYS = 100;
/** Visits that happened: those finished, and no-shows (SOURCE_NAME accepts these). */
const VISIT_STATUSES = ['completed', 'no_show'] as const;
/** Transactions also show visits still ahead and cancelled ones: money paid for any visit counts toward spend (customerValue). */
const ALL_VISIT_STATUSES = ['booked', 'arrived', 'in_service', 'completed', 'cancelled', 'no_show'] as const;
type VisitStatus = (typeof ALL_VISIT_STATUSES)[number];
/** bookings/private/guestLinks GUEST_LINK_HISTORY: stay link changes in recordChanges. */
const STAY_LINKS = 'bookingCustomer';

/** Where a row sits in the timeline; a cursor is the last shown row's position. */
export type Position = { at: number; source: string; ct: number };

/** Newest first: later time, then source name, then later `_creationTime`. Negative when `a` comes first. */
export function comparePositions(a: Position, b: Position) {
	return b.at - a.at || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0) || b.ct - a.ct;
}

const STALE_CURSOR = 'This page link is out of date. Go back to the first page.';
/** 9999-12-31T23:59:59.999Z: the latest time a resort date can be read from. */
const MAX_TIME = 253_402_300_799_999;
/** Exactly the source names `readTimeline` builds: its kinds (visit ones with a visit status they read), then a document id. */
const sourceName = (statuses: readonly string[], bills: boolean) =>
	new RegExp(`^(?:(?:a-profile|b-stay|${bills ? 'c-bill|' : ''}c-receipt|d-(?:attendee|report):(?:${statuses.join('|')})|e-link|h-chat):[a-z0-9]{1,64}|(?:f-package|g-voucher):[a-z0-9.]{1,32})$`);
const SOURCE_NAME = sourceName(VISIT_STATUSES, false);
/** Transactions also read open bills and visits of every status. */
const TRANSACTION_SOURCE_NAME = sourceName(ALL_VISIT_STATUSES, true);

/** The Transactions filters: one kind of money row. */
export const TRANSACTION_KINDS = ['stays', 'spa', 'bills', 'credit', 'unpaid'] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

/**
 * Which rows a page shows (Customers redesign PR 4). No `only`: today's whole timeline. `transactions`:
 * stays, open bills, receipts, visits, and package, voucher and credit changes, narrowed by `kind`.
 * `activity`: profile changes, stay link changes and chats. Whole sources are left out before any
 * read, so the cursor, the read budget and the partial flag work as for the whole timeline.
 * `money`: when given, each stay, bill, receipt and visit row on the page also gets its money from it.
 * `tags`: whether the viewer's lens shows tags (tagsView); without it, tag rows name no tag.
 * `chats: false` leaves chats out; `scope` leaves out bills, receipts, packages, vouchers and credit
 * of branches the viewer's own list doesn't reach.
 */
export type TimelineView<M = unknown> = { only?: 'transactions' | 'activity'; kind?: TransactionKind | null; money?: TimelineMoney<M>; tags?: boolean; chats?: boolean; scope?: BranchScope };
/** The branches whose sales and balances a viewer with their own list sees. */
export type BranchScope = { order: (order: Doc<'orders'>) => boolean; branch: (id: Id<'branches'>) => boolean };

/** Reads one row's money while the page is built, within the same read budget (customerTransactions). */
export type TimelineMoney<M> = {
	/** One classification per receipt for the page: the receipt row's refunds reuse its money's. */
	classify?: (order: Doc<'orders'>) => Promise<ClassifiedReceipt>;
	stay(booking: Doc<'bookings'>): Promise<M>;
	bill(order: Doc<'orders'>): Promise<M>;
	receipt(order: Doc<'orders'>): Promise<M>;
	visit(visit: Doc<'appointments'>): Promise<M>;
};

type SourceGroup = 'profile' | 'stay' | 'bill' | 'receipt' | 'visit' | 'chat' | 'link' | 'benefit';
const KIND_SOURCES: Record<TransactionKind, readonly SourceGroup[]> = {
	stays: ['stay'], spa: ['visit'], bills: ['bill', 'receipt'], credit: ['benefit'], unpaid: ['bill'],
};

/** Whether a view reads a group of sources. Open bills are Transactions' only. */
export function viewReads(view: Pick<TimelineView, 'only' | 'kind'>, group: SourceGroup) {
	if (view.only === 'activity') return group === 'profile' || group === 'chat' || group === 'link';
	if (view.only === 'transactions') return view.kind ? KIND_SOURCES[view.kind].includes(group) : group !== 'profile' && group !== 'chat' && group !== 'link';
	return group !== 'bill';
}

/**
 * A package's or voucher's source name in a cursor: its creation time in base 36, never its id
 * (Checkout spends a voucher by id, so ids stay off every Customers screen and link). Stable; two
 * instruments of one kind with the same creation time would share a source name (README Risks).
 */
const instrumentKey = (doc: { _creationTime: number }) => doc._creationTime.toString(36);
/** Sources, and merged-in profiles, read side by side: each source is at most two ranges of a page's rows. */
const SOURCES_AT_ONCE = 16;
const PROFILES_AT_ONCE = 3;
/**
 * Rows whose event and money are read side by side, while less than half of the budget is used. After that one by one:
 * a budget that ends in the middle of a group could stop its first row too, and the page would then have no next.
 */
const ROWS_AT_ONCE = 10;
const ROWS_SHARE = 0.5;
/** Finding the page's rows may use this share of the read budget; the rest is kept to show the page. */
const SOURCES_SHARE = 0.75;

/** A cursor this reader made, for this view (Transactions accept their own extra source names). */
export function parseCursor(value: string | null, view: Pick<TimelineView, 'only'> = {}): Position | null {
	if (value === null) return null;
	let parsed: unknown;
	try { parsed = JSON.parse(value); } catch { throw new ConvexError(STALE_CURSOR); }
	if (!Array.isArray(parsed) || parsed.length !== 3) throw new ConvexError(STALE_CURSOR);
	const [at, ct, source] = parsed as unknown[];
	// A time a date can hold (up to the year 9999), and a source name this reader makes.
	const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIME;
	const names = view.only === 'transactions' ? TRANSACTION_SOURCE_NAME : SOURCE_NAME;
	if (!time(at) || !time(ct) || typeof source !== 'string' || !names.test(source)) throw new ConvexError(STALE_CURSOR);
	return { at, ct, source };
}

export const cursorText = (position: Position) => JSON.stringify([position.at, position.ct, position.source]);

type Pending = { key: string; build: () => Promise<FeedEvent | null> };
/** A source's rows before their events are decided: link and visit rows need every profile of the chain, found later. */
type Found = { full: boolean; items: { position: Position; make: () => Pending | null }[] };
/** A row read from a source: its position, and its event (null when the row isn't this customer's to show). */
type Item = { position: Position; event: Pending | null };
type Stream = { items: Item[]; full: boolean };

/**
 * One page from the sources' rows. A full source (it has more rows) may hide rows after its last read
 * one, so only rows before the earliest such row are ready; the page is the first 20 ready rows. A row
 * without an event still takes its place, so a page can show fewer events but always moves on.
 */
export function mergePage(streams: readonly Stream[]) {
	const boundary = streams.filter(stream => stream.full).map(stream => stream.items[stream.items.length - 1].position).sort(comparePositions)[0];
	const ready = streams.flatMap(stream => stream.items).filter(item => !boundary || comparePositions(item.position, boundary) < 0).sort((a, b) => comparePositions(a.position, b.position));
	const page = ready.slice(0, TIMELINE_PAGE);
	const more = ready.length > TIMELINE_PAGE || boundary !== undefined;
	return { page, next: more && page.length ? page[page.length - 1].position : null };
}

/** Index range builders as used here: after the equality fields, bounds on the time field, then on `_creationTime`. */
type Range = { eq(field: string, value: unknown): Range; gte(field: string, value: unknown): Range; lt(field: string, value: unknown): Range; lte(field: string, value: unknown): Range };
type Bound = { op: 'lt' | 'lte'; value: number | string } | { op: 'eq'; value: number | string; ct: number };

/** Bounds an index range on its time field (and, inside one time, on `_creationTime`); `min` excludes rows without the field. */
function within<R>(builder: R, field: string, bound: Bound | null, min?: number): R {
	let range = builder as unknown as Range;
	if (bound?.op === 'eq') return range.eq(field, bound.value).lt('_creationTime', bound.ct) as unknown as R;
	if (min !== undefined) range = range.gte(field, min);
	if (bound) range = bound.op === 'lt' ? range.lt(field, bound.value) : range.lte(field, bound.value);
	return range as unknown as R;
}

/** The ranges a source reads after the cursor, in order: see the file comment. `day`: the source's time field is a resort date. */
function boundsAfter(cursor: Position | null, source: string, day: boolean): (Bound | null)[] {
	if (!cursor) return [null];
	const date = resortTodayIso(cursor.at);
	// A date's time is its resort midnight: rows before a midnight are the days before it, before any other instant also that day.
	const before: Bound = day ? { op: resortMidnight(date) === cursor.at ? 'lt' : 'lte', value: date } : { op: 'lt', value: cursor.at };
	if (source < cursor.source) return [before];
	if (source > cursor.source) return [{ op: 'lte', value: day ? date : cursor.at }];
	return [{ op: 'eq', value: day ? date : cursor.at, ct: cursor.ct }, before];
}

export const receiptTitle = (order: Doc<'orders'>) => order.receiptNumber === undefined ? orderTitle(order.orderNumber) : `Receipt ${formatReceiptNumber(order.receiptNumber)}`;
const balance = (value: { paid: number; goodwill: number }) => value.paid + value.goodwill;

/** Who a stay link history row's snapshot names (bookings/private/guestLinks `snapshot`). */
function linkSnapshot(value: unknown) {
	const row = value && typeof value === 'object' ? value as Record<string, unknown> : {};
	const source: 'auto' | 'staff' | null = row.source === 'auto' || row.source === 'staff' ? row.source : null;
	return { customerId: typeof row.customerId === 'string' ? row.customerId : null, source };
}

/** The profiles a merge row names: `sourceId` merged into `destinationId`, with their stored names (no contact details). */
function mergeRow(row: Doc<'recordChanges'>) {
	const before = row.before && typeof row.before === 'object' ? row.before as Record<string, { name?: unknown } | string | undefined> : {};
	const name = (side: unknown) => side && typeof side === 'object' && 'name' in side && typeof side.name === 'string' ? side.name : null;
	return { sourceId: before.sourceId, destinationId: before.destinationId, sourceName: name(before.source), destinationName: name(before.destination) };
}

function mergeOther(row: Doc<'recordChanges'>, profileId: Id<'customers'>) {
	const merge = mergeRow(row);
	const into = merge.destinationId !== profileId;
	const id = into ? merge.destinationId : merge.sourceId;
	const name = into ? merge.destinationName : merge.sourceName;
	return typeof id === 'string' && name !== null ? { id, name, into } : null;
}

/** The tag names a tag row names: the one added or removed, or those a merge couldn't move (customerTagModel). */
function tagNames(row: Doc<'recordChanges'>): string[] | undefined {
	if (row.kind !== 'tag_added' && row.kind !== 'tag_removed' && row.kind !== 'tags_not_moved') return undefined;
	const value = (row.kind === 'tag_removed' ? row.before : row.after) as Record<string, unknown> | undefined;
	const name = (item: unknown) => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' ? item.name : null;
	const names = row.kind === 'tags_not_moved' ? (Array.isArray(value?.tags) ? value.tags.map(name) : []) : [typeof value?.tag === 'string' ? value.tag : null];
	return names.filter(item => item !== null);
}

function movedCounts(row: Doc<'recordChanges'>) {
	const after = row.after && typeof row.after === 'object' ? row.after as Record<string, unknown> : {};
	return { movedOrders: typeof after.movedOrders === 'number' ? after.movedOrders : null, movedStays: typeof after.movedBookings === 'number' ? after.movedBookings : null };
}

/**
 * A page of a customer's timeline after `cursor` (null: the latest page), for `view` (the whole
 * timeline when empty). `money` holds each money row's money, by row key, when `view.money` is given.
 */
export async function readTimeline<M = never>(ctx: QueryCtx, customer: Doc<'customers'>, cursor: Position | null, view: TimelineView<M> = {}) {
	let partial = false;
	const money = new Map<string, M>();
	/** Builds a row's event, then (Transactions) its money, so a budget stop cuts the page at that row. */
	const withMoney = <E extends FeedEvent>(event: () => Promise<E>, read?: () => Promise<M>) => async () => {
		// Both are waited for, so a budget stop in one leaves nothing running.
		const [built, value] = await Promise.allSettled([event(), read?.()]);
		if (built.status === 'rejected') throw built.reason;
		if (value.status === 'rejected') throw value.reason;
		if (read) money.set(built.value.key, value.value as M);
		return built.value;
	};
	const reads = (group: SourceGroup) => viewReads(view, group) && !(group === 'chat' && view.chats === false);
	const inScope = (order: Doc<'orders'>) => view.scope?.order(order) ?? true;
	const read = budgetedReads(ctx, () => { partial = true; });
	const found: Found[] = [];
	const names = nameReader(ctx, read);
	const properties = new Map<Id<'properties'>, Promise<string>>();
	const property = (id: Id<'properties'>) => {
		let name = properties.get(id);
		if (!name) {
			name = read.get(ctx.db.get(id)).then(doc => doc?.name ?? 'Villa');
			properties.set(id, name);
		}
		return name;
	};
	/** One source: up to a page plus one row after the cursor, in its index order (newest first). */
	const source = async <T extends { _id: string; _creationTime: number }>(name: string, query: (bound: Bound | null) => Promise<T[]>, at: (row: T) => number,
		event: (row: T) => Pending['build'] | null, day = false) => {
		// Its place is taken before it reads, so sources read side by side keep their order.
		const place: Found = { full: false, items: [] };
		found.push(place);
		const read_: T[] = [];
		for (const bound of boundsAfter(cursor, name, day)) {
			if (read_.length > TIMELINE_PAGE) break;
			reserve();
			read_.push(...await read.rows(query(bound), TIMELINE_PAGE + 1));
		}
		const rows = read_.slice(0, TIMELINE_PAGE + 1);
		place.full = rows.length > TIMELINE_PAGE;
		place.items = rows.map(row => ({ position: { at: at(row), source: name, ct: row._creationTime }, make: () => {
			const build = event(row);
			return build ? { key: row._id, build } : null;
		} }));
	};
	/** Stops finding rows once they used their share of the budget, so the page found so far can still be shown. */
	const budget = readBudget(ctx);
	const used = (share: number) => budget.documents > budget.maxDocuments * share || budget.ranges > budget.maxRanges * share || budget.bytes > budget.maxBytes * share;
	const reserve = () => { if (used(SOURCES_SHARE)) throw new ReadBudgetExceeded(); };
	const stayAt = (booking: Doc<'bookings'>) => isCalendarDate(booking.checkIn) ? resortMidnight(booking.checkIn) : booking._creationTime;

	/** Alias and instrument discovery stop at the same share of the budget, keeping what they found. */
	const discovery = { ...read, next: reserve };
	const people = new Set<string>([customer._id]);
	const mergedName = new Map<string, string>();

	/** One profile's rows: profile changes, stays, receipts, visits, stay links, then its packages and vouchers. */
	const profileSources = async (owner: Owner) => {
		const from = owner.merged ? owner.name : null;
		const pricing = view.money;
		const sources: (() => Promise<void>)[] = [];
		// Profile changes. A merge is written to both profiles; on a merged-in profile its row as the
		// merged one is left out, since the profile it went into is in this chain and has its own row.
		if (reads('profile')) sources.push(() => source(`a-profile:${owner._id}`, bound => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q =>
			within(q.eq('entityType', 'customer').eq('entityId', owner._id), 'recordedAt', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.recordedAt, row => {
			const merge = row.kind === 'merge_started' || row.kind === 'merged';
			if (owner.merged && merge && mergeRow(row).sourceId === owner._id) return null;
			const tags = view.tags ? tagNames(row) : undefined;
			return async () => ({
				kind: 'profile' as const, key: row._id, at: row.recordedAt, from, change: row.kind,
				other: merge ? mergeOther(row, owner._id) : null,
				...(row.kind === 'merged' ? movedCounts(row) : { movedOrders: null, movedStays: null }),
				...(tags ? { tags } : {}),
			});
		}));

		if (reads('stay')) sources.push(() => source(`b-stay:${owner._id}`, bound => ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q =>
			within(q.eq('customerId', owner._id), 'checkIn', bound)).order('desc').take(TIMELINE_PAGE + 1), stayAt, booking => withMoney(async () => ({
			kind: 'stay' as const, key: booking._id, at: stayAt(booking), from, bookingId: booking._id, property: await property(booking.propertyId),
			checkIn: booking.checkIn, checkOut: booking.checkOut, nights: booking.nights, status: booking.status, stayStatus: booking.stayStatus ?? null,
		}), pricing && (() => pricing.stay(booking))), true));

		// Open bills (Transactions only): the kept profile's, as Unpaid reads them (openBills readUnpaid), newest first.
		// Their index ends at `_creationTime`, which is also their time here.
		if (reads('bill') && !owner.merged) sources.push(() => source(`c-bill:${owner._id}`, bound => ctx.db.query('orders').withIndex('by_customerId_and_status_and_hasItems', q => {
			const open = q.eq('customerId', owner._id).eq('status', 'draft').eq('hasItems', true);
			if (!bound) return open;
			const at = bound.value as number;
			return bound.op === 'eq' ? open.gte('_creationTime', at).lt('_creationTime', bound.ct) : bound.op === 'lt' ? open.lt('_creationTime', at) : open.lte('_creationTime', at);
		}).order('desc').take(TIMELINE_PAGE + 1), order => order._creationTime, order => !inScope(order) ? null : withMoney(async () => ({
			kind: 'bill' as const, key: order._id, at: order._creationTime, from, orderId: order._id, title: orderTitle(order.orderNumber), currency: order.currency,
		}), pricing && (() => pricing.bill(order)))));

		if (reads('receipt')) sources.push(() => source(`c-receipt:${owner._id}`, bound => ctx.db.query('orders').withIndex('by_customerId_and_paidAt', q =>
			within(q.eq('customerId', owner._id), 'paidAt', bound, 0)).order('desc').take(TIMELINE_PAGE + 1), order => order.paidAt ?? 0,
		order => (order.status !== 'paid' && order.status !== 'void') || !inScope(order) ? null : withMoney(async () => ({
			kind: 'receipt' as const, key: order._id, at: order.paidAt ?? 0, from, orderId: order._id, title: receiptTitle(order), total: order.total, currency: order.currency,
			refunded: order.status === 'void' ? 0 : await receiptRefunded(ctx, order, () => { partial = true; }, pricing?.classify), voided: order.status === 'void', noMoneyReceived: order.voidUnreceived === true,
		}), pricing && (() => pricing.receipt(order)))));

		// A visit is `attendeeId ?? reportCustomerId`'s: the attendee range shows those with an attendee,
		// the report range those without, so each visit has exactly one source.
		const visit = (row: Doc<'appointments'>) => !people.has((row.attendeeId ?? row.reportCustomerId) as string) ? null : withMoney(async () => ({
			kind: 'visit' as const, key: row._id, at: row.end, from: mergedName.get((row.attendeeId ?? row.reportCustomerId) as string) ?? null,
			service: row.serviceNameSnapshot, staff: row.staffNameSnapshot, status: row.status,
		}), pricing && (() => pricing.visit(row)));
		// Transactions show every visit (upcoming and cancelled ones too); the whole timeline those that happened.
		const statuses: readonly VisitStatus[] = !reads('visit') ? [] : view.only === 'transactions' ? ALL_VISIT_STATUSES : VISIT_STATUSES;
		for (const status of statuses) {
			sources.push(() => source(`d-attendee:${status}:${owner._id}`, bound => ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q =>
				within(q.eq('attendeeId', owner._id).eq('status', status), 'end', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.end, visit));
			sources.push(() => source(`d-report:${status}:${owner._id}`, bound => ctx.db.query('appointments').withIndex('by_reportCustomerId_and_status_and_end', q =>
				within(q.eq('reportCustomerId', owner._id).eq('status', status), 'end', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.end, row => row.attendeeId ? null : visit(row)));
		}

		// Linked chats, when they started (Phase 4a); the chat itself shows its messages.
		if (reads('chat')) sources.push(() => source(`h-chat:${owner._id}`, bound => ctx.db.query('conversations').withIndex('by_customerId_and_createdAt', q =>
			within(q.eq('customerId', owner._id), 'createdAt', bound)).order('desc').take(TIMELINE_PAGE + 1), chat => chat.createdAt, chat => async () => ({
			kind: 'chat' as const, key: chat._id, at: chat.createdAt, from, conversationId: chat._id, channel: chat.channel,
			name: chat.visitorName?.trim() || null, source: chat.customerLink?.source ?? null,
		})));

		// Link changes are kept per stay, so they are read for the profile's latest stays.
		if (reads('link')) sources.push(async () => {
			reserve();
			const stays = await read.rows(ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', owner._id)).order('desc').take(LINKED_STAYS + 1), LINKED_STAYS);
			await inGroups(stays.map(booking => () => source(`e-link:${booking._id}`, bound => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q =>
				within(q.eq('entityType', STAY_LINKS).eq('entityId', booking._id), 'recordedAt', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.recordedAt, row => {
				const before = linkSnapshot(row.before), after = linkSnapshot(row.after);
				if (!people.has(before.customerId ?? '') && !people.has(after.customerId ?? '')) return null;
				const linkedHere = people.has(after.customerId ?? '');
				return async () => ({
					kind: 'link' as const, key: row._id, at: row.recordedAt, from, change: row.kind, linkedHere, source: linkedHere ? after.source : before.source,
					bookingId: booking._id, property: await property(booking.propertyId), checkIn: booking.checkIn, checkOut: booking.checkOut,
				});
			})), SOURCES_AT_ONCE);
		});
		// Its packages and vouchers: every one, live or ended (no `now` splits them here; the latest end first).
		if (reads('benefit')) sources.push(async () => {
			const owned = await ownedBenefits(ctx, [owner], discovery, Number.MAX_SAFE_INTEGER);
			if (owned.historyCut || owned.liveCut) partial = true;
			if (view.scope) keepBranches(owned, view.scope.branch);
			await inGroups([
				...owned.grants.map(({ grant }) => () => source(`f-package:${instrumentKey(grant)}`, bound => ctx.db.query('sessionUses').withIndex('by_grantId_and_createdAt', q =>
					within(q.eq('grantId', grant._id), 'createdAt', bound)).order('desc').take(TIMELINE_PAGE + 1), use => use.createdAt, use => async () => ({
					kind: 'package' as const, key: use._id, at: use.createdAt, from, change: use.kind,
					label: await names(grant.packageVersionId) ?? 'Package', before: balance(use.before), after: balance(use.after),
				}))),
				...owned.vouchers.map(({ voucher }) => () => source(`g-voucher:${instrumentKey(voucher)}`, bound => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q =>
					within(q.eq('voucherId', voucher._id), 'createdAt', bound)).order('desc').take(TIMELINE_PAGE + 1), entry => entry.createdAt, entry => async () => ({
					...isCredit(voucher)
						// Prepaid credit (Phase 4c): named by its branch, with an adjustment's reason.
						? { kind: 'credit' as const, label: `Credit · ${await names(voucher.branchId) ?? 'Branch'}`, reason: entry.reasonText ?? null }
						: { kind: 'voucher' as const, label: await voucherLabel(ctx, voucher).catch(error => { if (error instanceof ReadBudgetExceeded) return voucher.name ?? 'Gift voucher'; throw error; }) },
					key: entry._id, at: entry.createdAt, from, change: entry.kind, before: balance(entry.before), after: balance(entry.after),
				}))),
			], SOURCES_AT_ONCE);
		});
		await inGroups(sources, SOURCES_AT_ONCE);
	};

	try {
		// The kept profile's own rows first, so a long merge chain can't crowd them out. Meanwhile the profiles merged
		// into it are found, as far as discovery's share of the budget reaches.
		const aliases: Doc<'customers'>[] = [];
		const [own, chain] = await Promise.allSettled([
			profileSources({ _id: customer._id, name: customer.name, merged: false }), mergedProfiles(ctx, customer._id, discovery, aliases),
		]);
		if (own.status === 'rejected') throw own.reason;
		if (chain.status === 'rejected') {
			if (!(chain.reason instanceof ReadBudgetExceeded)) throw chain.reason;
			partial = true;
		}
		for (const alias of aliases) {
			people.add(alias._id);
			mergedName.set(alias._id, alias.name);
		}
		await inGroups(aliases.map(alias => () => profileSources({ _id: alias._id, name: alias.name, merged: true })), PROFILES_AT_ONCE);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		// Out of budget: show what the sources read so far gave, and say the page may miss events.
		partial = true;
	}

	// Rows' events are decided now that every profile of the chain is known (visit and link rows name them).
	const streams: Stream[] = found.map(source_ => ({ full: source_.full, items: source_.items.map(item => ({ position: item.position, event: item.make() })) }));
	const { page, next } = mergePage(streams);
	const events: FeedEvent[] = [];
	for (let from = 0, size = 0; from < page.length; from += size) {
		size = used(ROWS_SHARE) ? 1 : ROWS_AT_ONCE;
		// The budget is half of Convex's limits: one page's own reads (at most 20 receipts' records and names) fit after it.
		const group = await Promise.allSettled(page.slice(from, from + size).map(async item => item.event && await item.event.build()));
		for (const [index, built] of group.entries()) {
			if (built.status === 'fulfilled') {
				if (built.value) events.push(built.value);
				continue;
			}
			if (!(built.reason instanceof ReadBudgetExceeded)) throw built.reason;
			// Some readers refuse once the budget is spent: stop here, and start the next page at this row.
			partial = true;
			const shown = from + index;
			return { events, money, next: shown > 0 ? cursorText(page[shown - 1].position) : null, partial };
		}
	}
	return { events, money, next: next ? cursorText(next) : null, partial };
}

/**
 * What a receipt gave back: its refunds by the one receipt classification (money paid in less what is
 * still paid), with a commerce receipt's returns at their recorded value in place of the cash they
 * paid out (`returnedTotal`): finished returns from their rows (returnPlan rowsReturned, voucher
 * credits included) and an unfinished return's payouts already given. Null when those records
 * couldn't all be read (a capped read, or the budget): the receipt still shows, with its refunds unknown.
 */
async function receiptRefunded(ctx: QueryCtx, order: Doc<'orders'>, incomplete: () => void, classify = (receipt: Doc<'orders'>) => classifyReceipt(ctx, receipt)): Promise<number | null> {
	try {
		const money = await classify(order);
		// A capped read may have missed a refund: say the refunds couldn't be read rather than show a figure too low.
		if (!money.complete) {
			incomplete();
			return null;
		}
		const refunds = [...money.stays.values(), money.unlinkedRoom, money.nonRoom].reduce((sum, bucket) => sum + bucket.gross - bucket.net, 0);
		const lines = await readOrderProjection(ctx, () => orderLines(ctx, order._id));
		if (!await readCommerceReceiptStatus(ctx, order, lines)) return roundMoney(refunds);
		// A split return's payouts update `returnedTotal` as each is given; its rows only once all are.
		const open = await openOrderReturn(ctx, order._id);
		const given = open ? open.claims.reduce((sum, claim) => sum + (claim.state === 'given' ? claim.amount : 0), 0) : 0;
		return roundMoney(refunds - (order.returnedTotal ?? 0) + rowsReturned(lines) + given);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		incomplete();
		return null;
	}
}

export type TimelineEvent =
	| { kind: 'profile'; key: string; at: number; from: string | null; change: string; other: { id: string; name: string; into: boolean } | null; movedOrders: number | null; movedStays: number | null; tags?: string[] }
	| { kind: 'stay'; key: string; at: number; from: string | null; bookingId: Id<'bookings'>; property: string; checkIn: string; checkOut: string; nights: number; status: Doc<'bookings'>['status']; stayStatus: NonNullable<Doc<'bookings'>['stayStatus']> | null }
	| { kind: 'receipt'; key: string; at: number; from: string | null; orderId: Id<'orders'>; title: string; total: number; currency: string; refunded: number | null; voided: boolean; noMoneyReceived: boolean }
	| { kind: 'visit'; key: string; at: number; from: string | null; service: string; staff: string; status: Doc<'appointments'>['status'] }
	| { kind: 'package' | 'voucher'; key: string; at: number; from: string | null; change: string; label: string; before: number; after: number }
	| { kind: 'credit'; key: string; at: number; from: string | null; change: string; label: string; before: number; after: number; reason: string | null }
	| { kind: 'link'; key: string; at: number; from: string | null; change: string; linkedHere: boolean; source: 'auto' | 'staff' | null; bookingId: Id<'bookings'>; property: string; checkIn: string; checkOut: string }
	| { kind: 'chat'; key: string; at: number; from: string | null; conversationId: Id<'conversations'>; channel: Doc<'conversations'>['channel']; name: string | null; source: 'staff' | null };

/** An open bill (Transactions only): its money comes from Checkout's live pricing, never `order.due`. */
export type BillEvent = { kind: 'bill'; key: string; at: number; from: string | null; orderId: Id<'orders'>; title: string; currency: string };
export type FeedEvent = TimelineEvent | BillEvent;
/** The whole timeline and Activity never read open bills. */
export const isTimelineEvent = (event: FeedEvent): event is TimelineEvent => event.kind !== 'bill';
