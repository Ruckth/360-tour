import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import { isCalendarDate } from '../../shared/dates';
import { formatReceiptNumber, orderTitle, roundMoney } from '../../shared/orderMath';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { nameReader, ownedBenefits, voucherLabel, type Owner } from './customerLedger';
import { budgetedReads, mergedProfiles } from './customerReads';
import { classifyReceipt } from './orderNet';

/**
 * A customer's history in one list, newest first (README Phase 3b): stays, receipts (with voids and
 * refunds), service visits, package and voucher events, stay link changes and profile changes
 * (created, archived, merges), for the customer and every profile merged into it.
 *
 * Paging. Each source is its own index range ordered by the event's time, read below the page's
 * cursor, at most a page plus one row each (`.take`, never `.paginate`, and no reactive end cursor).
 * The ranges are merged: an event is shown once every range that stopped early has passed its time,
 * so no event is skipped, and events sharing the last instant stay on one page. Every read counts
 * against the invocation's read budget; when it runs out the page says it is partial.
 */

export const TIMELINE_PAGE = 20;
/** Stays per profile whose link changes are read (latest check-in first); more marks the page partial. */
const LINKED_STAYS = 100;
/** Visits that happened: those finished, and no-shows. */
const VISIT_STATUSES = ['completed', 'no_show'] as const;
/** bookings/private/guestLinks GUEST_LINK_HISTORY: stay link changes in recordChanges. */
const STAY_LINKS = 'bookingCustomer';

/** Events at or before `before` (inclusive), or strictly before it. */
export type Cursor = { before: number; inclusive: boolean };

export function parseCursor(value: string | null): Cursor | null {
	if (value === null) return null;
	const match = /^(\d{1,16}):([01])$/.exec(value);
	if (!match) throw new ConvexError('This page link is out of date. Go back to the first page.');
	return { before: Number(match[1]), inclusive: match[2] === '1' };
}

const cursorText = (cursor: Cursor) => `${cursor.before}:${cursor.inclusive ? 1 : 0}`;

type Pending = { at: number; key: string; build: () => Promise<TimelineEvent | null> };
type Stream = { events: Pending[]; full: boolean; lastAt: number };

/**
 * One page from the sources' ranges. Below the latest point a full range stopped at (`boundary`),
 * an event may still be unread, so only events after it are ready. More than a page ready: the page
 * ends at its last instant, ties included. Otherwise the next page starts at the boundary, inclusive.
 */
export function mergePage(streams: readonly Stream[], cursor: Cursor | null) {
	const boundary = Math.max(-Infinity, ...streams.filter(stream => stream.full).map(stream => stream.lastAt));
	const byKey = new Map<string, Pending>();
	for (const stream of streams) for (const event of stream.events) if (event.at > boundary && (!cursor || event.at < cursor.before || (cursor.inclusive && event.at === cursor.before))) byKey.set(event.key, event);
	const ready = [...byKey.values()].sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	if (ready.length > TIMELINE_PAGE) {
		const cut = ready[TIMELINE_PAGE - 1].at;
		return { page: ready.filter(event => event.at >= cut), next: { before: cut, inclusive: false }, stuck: false };
	}
	if (boundary === -Infinity) return { page: ready, next: null, stuck: false };
	if (ready.length || !cursor?.inclusive || cursor.before !== boundary) return { page: ready, next: { before: boundary, inclusive: true }, stuck: false };
	// More than a page of one source's events at a single instant: show what was read of it and move on.
	const tied = new Map<string, Pending>();
	for (const stream of streams) for (const event of stream.events) if (event.at === boundary) tied.set(event.key, event);
	return { page: [...tied.values()], next: { before: boundary, inclusive: false }, stuck: true };
}

const receiptTitle = (order: Doc<'orders'>) => order.receiptNumber === undefined ? orderTitle(order.orderNumber) : `Receipt ${formatReceiptNumber(order.receiptNumber)}`;
const balance = (value: { paid: number; goodwill: number }) => value.paid + value.goodwill;

/** Who a stay link history row's snapshot names (bookings/private/guestLinks `snapshot`). */
function linkSnapshot(value: unknown) {
	const row = value && typeof value === 'object' ? value as Record<string, unknown> : {};
	const source: 'auto' | 'staff' | null = row.source === 'auto' || row.source === 'staff' ? row.source : null;
	return { customerId: typeof row.customerId === 'string' ? row.customerId : null, source };
}

/** The other profile a merge row names, from the names stored on it (no contact details). */
function mergeOther(row: Doc<'recordChanges'>, customerId: Id<'customers'>) {
	const before = row.before && typeof row.before === 'object' ? row.before as Record<string, { name?: unknown } | string | undefined> : {};
	const into = before.destinationId !== customerId;
	const other = into ? before.destination : before.source;
	const id = into ? before.destinationId : before.sourceId;
	return typeof id === 'string' && other && typeof other === 'object' && typeof other.name === 'string' ? { id, name: other.name, into } : null;
}

function movedCounts(row: Doc<'recordChanges'>) {
	const after = row.after && typeof row.after === 'object' ? row.after as Record<string, unknown> : {};
	return { movedOrders: typeof after.movedOrders === 'number' ? after.movedOrders : null, movedStays: typeof after.movedBookings === 'number' ? after.movedBookings : null };
}

/** A page of a customer's timeline below `cursor` (null: the latest page). */
export async function readTimeline(ctx: QueryCtx, customer: Doc<'customers'>, cursor: Cursor | null) {
	let partial = false;
	const read = budgetedReads(ctx, () => { partial = true; });
	const streams: Stream[] = [];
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
	/** One source: up to a page plus one row below the cursor, newest first. */
	const range = async <T>(rows: Promise<T[]>, at: (row: T) => number, events: (row: T) => Pending[]) => {
		read.next();
		const found = await read.rows(rows, TIMELINE_PAGE + 1);
		streams.push({ events: found.flatMap(events), full: found.length > TIMELINE_PAGE, lastAt: found.length ? at(found[found.length - 1]) : -Infinity });
	};
	// A stay's time is the resort midnight of its check-in; below a cursor that is itself a midnight, that day is excluded.
	const day = cursor ? resortTodayIso(cursor.before) : null;
	const beforeDay = cursor !== null && !cursor.inclusive && resortMidnight(day!) === cursor.before;
	const stayAt = (booking: Doc<'bookings'>) => isCalendarDate(booking.checkIn) ? resortMidnight(booking.checkIn) : booking._creationTime;

	try {
		const owners: Owner[] = [{ _id: customer._id, name: customer.name, merged: false },
			...(await mergedProfiles(ctx, customer._id, read)).map(alias => ({ _id: alias._id, name: alias.name, merged: true }))];
		const people = new Set<string>(owners.map(owner => owner._id));
		const mergedName = new Map<string, string>(owners.filter(owner => owner.merged).map(owner => [owner._id, owner.name]));

		await range(ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => {
			const r = q.eq('entityType', 'customer').eq('entityId', customer._id);
			return !cursor ? r : cursor.inclusive ? r.lte('recordedAt', cursor.before) : r.lt('recordedAt', cursor.before);
		}).order('desc').take(TIMELINE_PAGE + 1), row => row.recordedAt, row => [{
			at: row.recordedAt, key: row._id, build: async () => ({
				kind: 'profile' as const, key: row._id, at: row.recordedAt, from: null, change: row.kind,
				other: row.kind === 'merge_started' || row.kind === 'merged' ? mergeOther(row, customer._id) : null,
				...(row.kind === 'merged' ? movedCounts(row) : { movedOrders: null, movedStays: null }),
			}),
		}]);

		for (const owner of owners) {
			const from = owner.merged ? owner.name : null;
			await range(ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => {
				const r = q.eq('customerId', owner._id);
				return !day ? r : beforeDay ? r.lt('checkIn', day) : r.lte('checkIn', day);
			}).order('desc').take(TIMELINE_PAGE + 1), stayAt, booking => [{
				at: stayAt(booking), key: booking._id, build: async () => ({
					kind: 'stay' as const, key: booking._id, at: stayAt(booking), from, bookingId: booking._id, property: await property(booking.propertyId),
					checkIn: booking.checkIn, checkOut: booking.checkOut, nights: booking.nights, status: booking.status, stayStatus: booking.stayStatus ?? null,
				}),
			}]);

			await range(ctx.db.query('orders').withIndex('by_customerId_and_paidAt', q => {
				const r = q.eq('customerId', owner._id).gte('paidAt', 0);
				return !cursor ? r : cursor.inclusive ? r.lte('paidAt', cursor.before) : r.lt('paidAt', cursor.before);
			}).order('desc').take(TIMELINE_PAGE + 1), order => order.paidAt ?? 0, order => order.status !== 'paid' && order.status !== 'void' ? [] : [{
				at: order.paidAt ?? 0, key: order._id, build: async () => {
					const voided = order.status === 'void';
					// Refunds from the one receipt classification (orderNet): money paid in, less what is still paid.
					const money = voided ? null : await classifyReceipt(ctx, order);
					if (money && !money.complete) partial = true;
					const buckets = money ? [...money.stays.values(), money.unlinkedRoom, money.nonRoom] : [];
					return {
						kind: 'receipt' as const, key: order._id, at: order.paidAt ?? 0, from, orderId: order._id, title: receiptTitle(order), total: order.total, currency: order.currency,
						refunded: roundMoney(buckets.reduce((sum, bucket) => sum + bucket.gross - bucket.net, 0)), voided, noMoneyReceived: order.voidUnreceived === true,
					};
				},
			}]);

			// A visit belongs to `attendeeId ?? reportCustomerId`; it can show up in both ranges, and counts once.
			const visit = (row: Doc<'appointments'>): Pending[] => !people.has((row.attendeeId ?? row.reportCustomerId) as string) ? [] : [{
				at: row.end, key: row._id, build: async () => ({
					kind: 'visit' as const, key: row._id, at: row.end, from: mergedName.get((row.attendeeId ?? row.reportCustomerId) as string) ?? null,
					service: row.serviceNameSnapshot, staff: row.staffNameSnapshot, status: row.status,
				}),
			}];
			for (const status of VISIT_STATUSES) {
				await range(ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q => {
					const r = q.eq('attendeeId', owner._id).eq('status', status);
					return !cursor ? r : cursor.inclusive ? r.lte('end', cursor.before) : r.lt('end', cursor.before);
				}).order('desc').take(TIMELINE_PAGE + 1), row => row.end, visit);
				await range(ctx.db.query('appointments').withIndex('by_reportCustomerId_and_status_and_end', q => {
					const r = q.eq('reportCustomerId', owner._id).eq('status', status);
					return !cursor ? r : cursor.inclusive ? r.lte('end', cursor.before) : r.lt('end', cursor.before);
				}).order('desc').take(TIMELINE_PAGE + 1), row => row.end, visit);
			}

			// Link changes are kept per stay, so they are read for the profile's latest stays.
			read.next();
			for (const booking of await read.rows(ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', owner._id)).order('desc').take(LINKED_STAYS + 1), LINKED_STAYS)) {
				await range(ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => {
					const r = q.eq('entityType', STAY_LINKS).eq('entityId', booking._id);
					return !cursor ? r : cursor.inclusive ? r.lte('recordedAt', cursor.before) : r.lt('recordedAt', cursor.before);
				}).order('desc').take(TIMELINE_PAGE + 1), row => row.recordedAt, row => {
					const before = linkSnapshot(row.before), after = linkSnapshot(row.after);
					if (!people.has(before.customerId ?? '') && !people.has(after.customerId ?? '')) return [];
					const linkedHere = people.has(after.customerId ?? '');
					return [{
						at: row.recordedAt, key: row._id, build: async () => ({
							kind: 'link' as const, key: row._id, at: row.recordedAt, from, change: row.kind, linkedHere, source: linkedHere ? after.source : before.source,
							bookingId: booking._id, property: await property(booking.propertyId), checkIn: booking.checkIn, checkOut: booking.checkOut,
						}),
					}];
				});
			}
		}

		const owned = await ownedBenefits(ctx, owners, read);
		for (const { grant, owner } of owned.grants) {
			await range(ctx.db.query('sessionUses').withIndex('by_grantId_and_createdAt', q => {
				const r = q.eq('grantId', grant._id);
				return !cursor ? r : cursor.inclusive ? r.lte('createdAt', cursor.before) : r.lt('createdAt', cursor.before);
			}).order('desc').take(TIMELINE_PAGE + 1), use => use.createdAt, use => [{
				at: use.createdAt, key: use._id, build: async () => ({
					kind: 'package' as const, key: use._id, at: use.createdAt, from: owner.merged ? owner.name : null, change: use.kind,
					label: await names(grant.packageVersionId) ?? 'Package', before: balance(use.before), after: balance(use.after),
				}),
			}]);
		}
		for (const { voucher, owner } of owned.vouchers) {
			await range(ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q => {
				const r = q.eq('voucherId', voucher._id);
				return !cursor ? r : cursor.inclusive ? r.lte('createdAt', cursor.before) : r.lt('createdAt', cursor.before);
			}).order('desc').take(TIMELINE_PAGE + 1), entry => entry.createdAt, entry => [{
				at: entry.createdAt, key: entry._id, build: async () => ({
					kind: 'voucher' as const, key: entry._id, at: entry.createdAt, from: owner.merged ? owner.name : null, change: entry.kind,
					label: await voucherLabel(ctx, voucher), before: balance(entry.before), after: balance(entry.after),
				}),
			}]);
		}
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		// Out of budget: show what the sources read so far gave, and say the page may miss events.
		partial = true;
	}

	const { page, next, stuck } = mergePage(streams, cursor);
	if (stuck) partial = true;
	const events: TimelineEvent[] = [];
	try {
		for (const [index, event] of page.entries()) {
			// The budget is half of Convex's limits: one page's own reads (at most 20 receipts' records and
			// names) always fit, even after the sources ran it out. Ties past a page are checked.
			if (index >= TIMELINE_PAGE) read.next();
			const built = await event.build();
			if (built) events.push(built);
		}
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		partial = true;
		const last = events[events.length - 1];
		return { events, next: last ? cursorText({ before: last.at, inclusive: false }) : null, partial };
	}
	return { events, next: next ? cursorText(next) : null, partial };
}

export type TimelineEvent =
	| { kind: 'profile'; key: string; at: number; from: null; change: string; other: { id: string; name: string; into: boolean } | null; movedOrders: number | null; movedStays: number | null }
	| { kind: 'stay'; key: string; at: number; from: string | null; bookingId: Id<'bookings'>; property: string; checkIn: string; checkOut: string; nights: number; status: Doc<'bookings'>['status']; stayStatus: NonNullable<Doc<'bookings'>['stayStatus']> | null }
	| { kind: 'receipt'; key: string; at: number; from: string | null; orderId: Id<'orders'>; title: string; total: number; currency: string; refunded: number; voided: boolean; noMoneyReceived: boolean }
	| { kind: 'visit'; key: string; at: number; from: string | null; service: string; staff: string; status: Doc<'appointments'>['status'] }
	| { kind: 'package' | 'voucher'; key: string; at: number; from: string | null; change: string; label: string; before: number; after: number }
	| { kind: 'link'; key: string; at: number; from: string | null; change: string; linkedHere: boolean; source: 'auto' | 'staff' | null; bookingId: Id<'bookings'>; property: string; checkIn: string; checkOut: string };
