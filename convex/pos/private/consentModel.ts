import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { CONSENT_CHANNELS, CONSENT_WORDING, WITHDRAWAL_WORDING, type ConsentChannel, type StoredConsentSource } from '../../shared/customerConsent';
import { syncChase } from './followUpModel';
import { chaseRow, markChaseStale } from './customerChaseQueue';
import { assertNotErased } from './customerAccess';

/**
 * Marketing consent (Customers Phase 4b, PDPA). `customerConsents` is append-only: each grant or
 * withdrawal is a new event, and a channel's state is its latest event (none yet: Not asked, which
 * is off). Only outreach (review requests, return offers, occasions) needs it; messages about a
 * booking or bill the guest already has don't.
 */

type Event = Doc<'customerConsents'>;

/** The latest event per channel: one indexed read each. */
export async function consentState(ctx: QueryCtx, customerId: Id<'customers'>) {
	const latest = await Promise.all(CONSENT_CHANNELS.map(channel =>
		ctx.db.query('customerConsents').withIndex('by_customerId_and_channel_and_at', q => q.eq('customerId', customerId).eq('channel', channel)).order('desc').first()));
	return CONSENT_CHANNELS.map((channel, i) => ({ channel, event: latest[i] }));
}

/** The channels the guest has agreed to marketing on now. */
export async function activeChannels(ctx: QueryCtx, customerId: Id<'customers'>): Promise<ConsentChannel[]> {
	return (await consentState(ctx, customerId)).filter(entry => entry.event?.granted).map(entry => entry.channel);
}

/** Where a customer's consent is recorded: an open (not merged) profile. */
export function consentCustomer(customer: Doc<'customers'> | null) {
	if (!customer) throw new ConvexError('Customer not found');
	if (customer.mergedInto) throw new ConvexError('This profile was merged. Open the kept customer.');
	assertNotErased(customer);
	return customer;
}

/**
 * Records a grant or withdrawal for each channel, with the source, who recorded it, when, and the
 * version of the wording shown (the consent wording for a grant, the withdrawal wording for a
 * withdrawal; the screen names it, and it is refused once it is not current). A grant on a channel
 * already agreed adds nothing; a withdrawal is always recorded, so a newer grant a merge brings in
 * later can't outrank it. Outreach follows at once: the To chase row takes the new channels (none
 * left: its outreach goes), and a recompute is queued. Returns how many events were recorded.
 */
export async function recordConsent(ctx: MutationCtx, staff: { email: string; name: string }, args: {
	customerId: Id<'customers'>; channels: readonly ConsentChannel[]; granted: boolean; source: StoredConsentSource; wording?: string;
}) {
	const customer = consentCustomer(await ctx.db.get(args.customerId));
	const channels = [...new Set(args.channels)];
	if (!channels.length) throw new ConvexError('Choose at least one channel.');
	const wording = args.granted ? CONSENT_WORDING.version : WITHDRAWAL_WORDING.version;
	if (args.wording !== wording) throw new ConvexError('The consent wording changed. Reopen it.');
	if (args.granted && customer.archivedAt) throw new ConvexError('Restore this customer before recording consent.');
	const before = await consentState(ctx, customer._id);
	const at = Date.now();
	let changed = 0;
	for (const channel of channels) {
		const current = before.find(entry => entry.channel === channel)?.event;
		// A withdrawal is always recorded (even of a channel never agreed to: the guest said no).
		if (args.granted && current?.granted) continue;
		await ctx.db.insert('customerConsents', { customerId: customer._id, channel, granted: args.granted, source: args.source, wording, at, by: staff.email, byName: staff.name });
		changed++;
	}
	if (changed) await consentChanged(ctx, customer._id);
	return changed;
}

/**
 * After a consent change: the To chase row shows the agreed channels now, and with none left its
 * outreach goes at once (however many items there were); the recompute queued works out the rest.
 */
async function consentChanged(ctx: MutationCtx, customerId: Id<'customers'>) {
	const channels = await activeChannels(ctx, customerId);
	const row = await chaseRow(ctx, customerId);
	if (row) await ctx.db.patch(row._id, { channels, ...(channels.length ? {} : { outreachItems: undefined }) });
	await syncChase(ctx, customerId);
	await markChaseStale(ctx, [customerId]);
}

/** History for the Consent card, newest first. */
export async function consentHistory(ctx: QueryCtx, customerId: Id<'customers'>, limit: number) {
	const rows = await ctx.db.query('customerConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', customerId)).order('desc').take(limit + 1);
	return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/**
 * One merge batch: re-points up to `limit` consent events to the kept customer, unchanged otherwise.
 * Each channel's state is then its latest event across both profiles. The shrinking source index is
 * the work queue.
 */
export async function moveConsent(ctx: MutationCtx, job: { sourceId: Id<'customers'>; destinationId: Id<'customers'> }, limit: number) {
	const rows: Event[] = await ctx.db.query('customerConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', job.sourceId)).take(limit + 1);
	for (const row of rows.slice(0, limit)) await ctx.db.patch(row._id, { customerId: job.destinationId });
	return { moved: Math.min(rows.length, limit), done: rows.length <= limit };
}
