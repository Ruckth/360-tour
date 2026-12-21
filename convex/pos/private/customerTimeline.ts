import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { isCredit } from '../../shared/commerce';
import { isCalendarDate } from '../../shared/dates';
import { formatReceiptNumber, orderTitle, roundMoney } from '../../shared/orderMath';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { nameReader, ownedBenefits, voucherLabel, type Owner } from './customerLedger';
import { budgetedReads, mergedProfiles } from './customerReads';
import { openOrderReturn, readCommerceReceiptStatus, readOrderProjection } from './orderLifecycle';
import { orderLines } from './orderLines';
import { classifyReceipt } from './orderNet';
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
const SOURCE_NAME = new RegExp(`^(?:(?:a-profile|b-stay|c-receipt|d-(?:attendee|report):(?:${VISIT_STATUSES.join('|')})|e-link|h-chat):[a-z0-9]{1,64}|(?:f-package|g-voucher):[a-z0-9.]{1,32})$`);

/**
 * A package's or voucher's source name in a cursor: its creation time in base 36, never its id
 * (Checkout spends a voucher by id, so ids stay off every Customers screen and link). Stable; two
 * instruments of one kind with the same creation time would share a source name (README Risks).
 */
const instrumentKey = (doc: { _creationTime: number }) => doc._creationTime.toString(36);
/** Finding the page's rows may use this share of the read budget; the rest is kept to show the page. */
const SOURCES_SHARE = 0.75;

export function parseCursor(value: string | null): Position | null {
	if (value === null) return null;
	let parsed: unknown;
	try { parsed = JSON.parse(value); } catch { throw new ConvexError(STALE_CURSOR); }
	if (!Array.isArray(parsed) || parsed.length !== 3) throw new ConvexError(STALE_CURSOR);
	const [at, ct, source] = parsed as unknown[];
	// A time a date can hold (up to the year 9999), and a source name this reader makes.
	const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TIME;
	if (!time(at) || !time(ct) || typeof source !== 'string' || !SOURCE_NAME.test(source)) throw new ConvexError(STALE_CURSOR);
	return { at, ct, source };
}

export const cursorText = (position: Position) => JSON.stringify([position.at, position.ct, position.source]);

type Pending = { key: string; build: () => Promise<TimelineEvent | null> };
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

const receiptTitle = (order: Doc<'orders'>) => order.receiptNumber === undefined ? orderTitle(order.orderNumber) : `Receipt ${formatReceiptNumber(order.receiptNumber)}`;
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

/** A page of a customer's timeline after `cursor` (null: the latest page). */
/** `tags`: whether the viewer's lens shows tags (tagsView); without it, tag rows name no tag. */
export async function readTimeline(ctx: QueryCtx, customer: Doc<'customers'>, cursor: Position | null, view: { tags: boolean }) {
	let partial = false;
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
		const read_: T[] = [];
		for (const bound of boundsAfter(cursor, name, day)) {
			if (read_.length > TIMELINE_PAGE) break;
			reserve();
			read_.push(...await read.rows(query(bound), TIMELINE_PAGE + 1));
		}
		const rows = read_.slice(0, TIMELINE_PAGE + 1);
		found.push({
			full: rows.length > TIMELINE_PAGE,
			items: rows.map(row => ({ position: { at: at(row), source: name, ct: row._creationTime }, make: () => {
				const build = event(row);
				return build ? { key: row._id, build } : null;
			} })),
		});
	};
	/** Stops finding rows once they used their share of the budget, so the page found so far can still be shown. */
	const budget = readBudget(ctx);
	const reserve = () => {
		if (budget.documents > budget.maxDocuments * SOURCES_SHARE || budget.ranges > budget.maxRanges * SOURCES_SHARE || budget.bytes > budget.maxBytes * SOURCES_SHARE) throw new ReadBudgetExceeded();
	};
	const stayAt = (booking: Doc<'bookings'>) => isCalendarDate(booking.checkIn) ? resortMidnight(booking.checkIn) : booking._creationTime;

	/** Alias and instrument discovery stop at the same share of the budget, keeping what they found. */
	const discovery = { ...read, next: reserve };
	const people = new Set<string>([customer._id]);
	const mergedName = new Map<string, string>();

	/** One profile's rows: profile changes, stays, receipts, visits, stay links, then its packages and vouchers. */
	const profileSources = async (owner: Owner) => {
		const from = owner.merged ? owner.name : null;
		// Profile changes. A merge is written to both profiles; on a merged-in profile its row as the
		// merged one is left out, since the profile it went into is in this chain and has its own row.
		await source(`a-profile:${owner._id}`, bound => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q =>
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
		});

		await source(`b-stay:${owner._id}`, bound => ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q =>
			within(q.eq('customerId', owner._id), 'checkIn', bound)).order('desc').take(TIMELINE_PAGE + 1), stayAt, booking => async () => ({
			kind: 'stay' as const, key: booking._id, at: stayAt(booking), from, bookingId: booking._id, property: await property(booking.propertyId),
			checkIn: booking.checkIn, checkOut: booking.checkOut, nights: booking.nights, status: booking.status, stayStatus: booking.stayStatus ?? null,
		}), true);

		await source(`c-receipt:${owner._id}`, bound => ctx.db.query('orders').withIndex('by_customerId_and_paidAt', q =>
			within(q.eq('customerId', owner._id), 'paidAt', bound, 0)).order('desc').take(TIMELINE_PAGE + 1), order => order.paidAt ?? 0,
		order => order.status !== 'paid' && order.status !== 'void' ? null : async () => ({
			kind: 'receipt' as const, key: order._id, at: order.paidAt ?? 0, from, orderId: order._id, title: receiptTitle(order), total: order.total, currency: order.currency,
			refunded: order.status === 'void' ? 0 : await receiptRefunded(ctx, order, () => { partial = true; }), voided: order.status === 'void', noMoneyReceived: order.voidUnreceived === true,
		}));

		// A visit is `attendeeId ?? reportCustomerId`'s: the attendee range shows those with an attendee,
		// the report range those without, so each visit has exactly one source.
		const visit = (row: Doc<'appointments'>) => !people.has((row.attendeeId ?? row.reportCustomerId) as string) ? null : async () => ({
			kind: 'visit' as const, key: row._id, at: row.end, from: mergedName.get((row.attendeeId ?? row.reportCustomerId) as string) ?? null,
			service: row.serviceNameSnapshot, staff: row.staffNameSnapshot, status: row.status,
		});
		for (const status of VISIT_STATUSES) {
			await source(`d-attendee:${status}:${owner._id}`, bound => ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q =>
				within(q.eq('attendeeId', owner._id).eq('status', status), 'end', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.end, visit);
			await source(`d-report:${status}:${owner._id}`, bound => ctx.db.query('appointments').withIndex('by_reportCustomerId_and_status_and_end', q =>
				within(q.eq('reportCustomerId', owner._id).eq('status', status), 'end', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.end, row => row.attendeeId ? null : visit(row));
		}

		// Linked chats, when they started (Phase 4a); the chat itself shows its messages.
		await source(`h-chat:${owner._id}`, bound => ctx.db.query('conversations').withIndex('by_customerId_and_createdAt', q =>
			within(q.eq('customerId', owner._id), 'createdAt', bound)).order('desc').take(TIMELINE_PAGE + 1), chat => chat.createdAt, chat => async () => ({
			kind: 'chat' as const, key: chat._id, at: chat.createdAt, from, conversationId: chat._id, channel: chat.channel,
			name: chat.visitorName?.trim() || null, source: chat.customerLink?.source ?? null,
		}));

		// Link changes are kept per stay, so they are read for the profile's latest stays.
		reserve();
		for (const booking of await read.rows(ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', owner._id)).order('desc').take(LINKED_STAYS + 1), LINKED_STAYS)) {
			await source(`e-link:${booking._id}`, bound => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q =>
				within(q.eq('entityType', STAY_LINKS).eq('entityId', booking._id), 'recordedAt', bound)).order('desc').take(TIMELINE_PAGE + 1), row => row.recordedAt, row => {
				const before = linkSnapshot(row.before), after = linkSnapshot(row.after);
				if (!people.has(before.customerId ?? '') && !people.has(after.customerId ?? '')) return null;
				const linkedHere = people.has(after.customerId ?? '');
				return async () => ({
					kind: 'link' as const, key: row._id, at: row.recordedAt, from, change: row.kind, linkedHere, source: linkedHere ? after.source : before.source,
					bookingId: booking._id, property: await property(booking.propertyId), checkIn: booking.checkIn, checkOut: booking.checkOut,
				});
			});
		}
		// Its packages and vouchers: every one, live or ended (no `now` splits them here; the latest end first).
		const owned = await ownedBenefits(ctx, [owner], discovery, Number.MAX_SAFE_INTEGER);
		if (owned.historyCut || owned.liveCut) partial = true;
		for (const { grant } of owned.grants) {
			await source(`f-package:${instrumentKey(grant)}`, bound => ctx.db.query('sessionUses').withIndex('by_grantId_and_createdAt', q =>
				within(q.eq('grantId', grant._id), 'createdAt', bound)).order('desc').take(TIMELINE_PAGE + 1), use => use.createdAt, use => async () => ({
				kind: 'package' as const, key: use._id, at: use.createdAt, from, change: use.kind,
				label: await names(grant.packageVersionId) ?? 'Package', before: balance(use.before), after: balance(use.after),
			}));
		}
		for (const { voucher } of owned.vouchers) {
			await source(`g-voucher:${instrumentKey(voucher)}`, bound => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q =>
				within(q.eq('voucherId', voucher._id), 'createdAt', bound)).order('desc').take(TIMELINE_PAGE + 1), entry => entry.createdAt, entry => async () => ({
				...isCredit(voucher)
					// Prepaid credit (Phase 4c): named by its branch, with an adjustment's reason.
					? { kind: 'credit' as const, label: `Credit · ${await names(voucher.branchId) ?? 'Branch'}`, reason: entry.reasonText ?? null }
					: { kind: 'voucher' as const, label: await voucherLabel(ctx, voucher).catch(error => { if (error instanceof ReadBudgetExceeded) return voucher.name ?? 'Gift voucher'; throw error; }) },
				key: entry._id, at: entry.createdAt, from, change: entry.kind, before: balance(entry.before), after: balance(entry.after),
			}));
		}
	};

	try {
		// The kept profile's own rows first, so a long merge chain can't crowd them out.
		await profileSources({ _id: customer._id, name: customer.name, merged: false });
		// Then the profiles merged into it, as far as discovery's share of the budget reaches.
		const aliases: Doc<'customers'>[] = [];
		try {
			await mergedProfiles(ctx, customer._id, discovery, aliases);
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			partial = true;
		}
		for (const alias of aliases) {
			people.add(alias._id);
			mergedName.set(alias._id, alias.name);
		}
		for (const alias of aliases) await profileSources({ _id: alias._id, name: alias.name, merged: true });
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		// Out of budget: show what the sources read so far gave, and say the page may miss events.
		partial = true;
	}

	// Rows' events are decided now that every profile of the chain is known (visit and link rows name them).
	const streams: Stream[] = found.map(source_ => ({ full: source_.full, items: source_.items.map(item => ({ position: item.position, event: item.make() })) }));
	const { page, next } = mergePage(streams);
	const events: TimelineEvent[] = [];
	for (const item of page) {
		if (!item.event) continue;
		try {
			// The budget is half of Convex's limits: one page's own reads (at most 20 receipts' records and names) fit after it.
			const built = await item.event.build();
			if (built) events.push(built);
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			// Some readers refuse once the budget is spent: stop here, and start the next page at this row.
			partial = true;
			const shown = page.indexOf(item);
			return { events, next: shown > 0 ? cursorText(page[shown - 1].position) : null, partial };
		}
	}
	return { events, next: next ? cursorText(next) : null, partial };
}

/**
 * What a receipt gave back: its refunds by the one receipt classification (money paid in less what is
 * still paid), with a commerce receipt's returns at their recorded value in place of the cash they
 * paid out (`returnedTotal`): finished returns from their rows (returnPlan rowsReturned, voucher
 * credits included) and an unfinished return's payouts already given. Null when those records
 * couldn't all be read (a capped read, or the budget): the receipt still shows, with its refunds unknown.
 */
async function receiptRefunded(ctx: QueryCtx, order: Doc<'orders'>, incomplete: () => void): Promise<number | null> {
	try {
		const money = await classifyReceipt(ctx, order);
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
