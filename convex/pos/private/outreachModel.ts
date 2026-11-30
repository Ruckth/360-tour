import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { isMonthDay, nextOccasion, OUTREACH_DAYS, RETURN_OFFER_DAYS, type ConsentChannel } from '../../shared/customerConsent';
import { stayState, valueToday } from '../../shared/customerValue';
import { addDays } from '../../shared/dates';
import { activeChannels } from './consentModel';
import { outreachTask, type OutreachItem } from './followUpModel';
import { valueRow } from './customerValueQueue';

/**
 * Outreach (Customers Phase 4b), worked out from the source records each time a customer's To chase
 * row is recomputed, as 4a works out balances and expiries. Nothing is ever sent. A customer with at
 * least one channel agreed to marketing has, keyed by what each is about:
 * - a review request for each stay completed in the last 14 days (`review:<stay>`, through 14 days after check-out);
 * - a return offer for the first 30 days of being Lapsed (`return:<lapse start>`);
 * - a birthday or anniversary from 14 days before the day (`occasion:<birthday|anniversary>:<year>`).
 * Staff state (claim, snooze, outcome, done) is kept on a follow-up against the key; a done key never
 * comes back. Nothing is due while a merge into the customer runs, or while it is archived.
 */

/** Recent started stays read for review requests, newest first. */
const STAYS = 10;
/** Stays still to come read for the next booked check-out (past a few cancelled ones). */
const UPCOMING = 5;

/**
 * The key staff state is kept under. A return offer's stored key names the record behind the last
 * visit (a stay or a receipt), which stays on the server: the screen addresses it as `return`.
 */
export const clientKey = (item: Pick<OutreachItem, 'key' | 'trigger'>) => (item.trigger === 'return_offer' ? 'return' : item.key);

export type Outreach = {
	items: OutreachItem[];
	channels: ConsentChannel[];
	/** The next day what is due changes by date alone (a window opens or ends); undefined when none. */
	refreshOn?: string;
	/** A merge into this customer is still running. */
	merging: boolean;
};

/** Whether a merge into this customer is still moving records. */
export async function mergingInto(ctx: QueryCtx, customerId: Id<'customers'>) {
	return Boolean(await ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', customerId).eq('status', 'running')).first());
}

/** The customer's outreach due on `today`, with the agreed channels. Bounded: about 20 reads. */
export async function deriveOutreach(ctx: QueryCtx, customer: Doc<'customers'>, today: string): Promise<Outreach> {
	const [channels, merging] = await Promise.all([activeChannels(ctx, customer._id), mergingInto(ctx, customer._id)]);
	if (!channels.length || merging || customer.archivedAt || customer.mergedInto) return { items: [], channels, merging };
	const candidates: OutreachItem[] = [];
	const changes: string[] = [];

	// Review requests: stays started by today, newest first; a completed one in the last 14 days is due.
	const stays = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customer._id).lte('checkIn', today)).order('desc').take(STAYS);
	// The next stay still to come: its review is due the day after its booked check-out, recorded or not.
	const upcoming = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customer._id).gt('checkIn', today)).take(UPCOMING);
	const next = upcoming.find(stay => stayState(stay, today) === 'upcoming');
	if (next) changes.push(addDays(next.checkOut));
	for (const stay of stays) {
		const state = stayState(stay, today);
		// A stay in house or arriving today is due the day after its booked check-out (a recorded check-out queues the customer sooner).
		if (state === 'in_house' || state === 'arriving') changes.push(addDays(stay.checkOut > today ? stay.checkOut : today));
		if (state !== 'completed') continue;
		const until = addDays(stay.checkOut, OUTREACH_DAYS);
		if (until < today) continue;
		const property = await ctx.db.get(stay.propertyId);
		candidates.push({ key: `review:${stay._id}`, trigger: 'review_request', ...(property ? { label: property.name } : {}), aboutDate: stay.checkOut, from: stay.checkOut < today ? stay.checkOut : today, until });
		changes.push(addDays(until));
	}

	// A return offer: the first 30 days (inclusive) of being Lapsed (3a lifecycle: last visit 366 days ago).
	const metrics = await valueRow(ctx, customer._id);
	if (metrics && metrics.computedAt > 0) {
		const now = valueToday(metrics, today);
		if (now.lastVisit && now.stayStatus === 'none') {
			const start = addDays(now.lastVisit, 366);
			const last = addDays(start, RETURN_OFFER_DAYS - 1);
			// Keyed by the record behind the last visit, so correcting that stay's dates keeps the same offer.
			// A row computed before it was kept has none: no offer until its next recompute.
			if (now.lifecycle === 'lapsed' && start <= today && today <= last && metrics.lastVisitRef) {
				candidates.push({ key: `return:${metrics.lastVisitRef}`, trigger: 'return_offer', aboutDate: start, from: start, until: last });
				changes.push(addDays(last));
			} else if (today < start) changes.push(start);
		}
	}

	// Occasions: from 14 days before the day through the day itself.
	for (const field of ['birthday', 'anniversary'] as const) {
		const value = customer[field];
		if (!value || !isMonthDay(value)) continue;
		const date = nextOccasion(value, today);
		const from = addDays(date, -OUTREACH_DAYS);
		if (from > today) { changes.push(from); continue; }
		candidates.push({ key: `occasion:${field}:${date.slice(0, 4)}`, trigger: field, aboutDate: date, from, until: date });
		changes.push(addDays(date));
	}

	// A done key never comes back.
	const open = [];
	for (const item of candidates) if (!(await outreachTask(ctx, customer._id, item.key)).done) open.push(item);
	// Not capped: the source reads are (10 stays, one value row, two occasions).
	return { items: open.sort((a, b) => a.from.localeCompare(b.from)), channels, merging, refreshOn: changes.sort()[0] };
}
