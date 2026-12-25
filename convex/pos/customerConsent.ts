import { ConvexError, v } from 'convex/values';
import { deskCustomerMutation, deskCustomerQuery } from '../auth/model';
import { consentChannel, consentSource, CONSENT_WORDING, CONSENT_WORDINGS, isMonthDay, WITHDRAWAL_WORDING } from '../shared/customerConsent';
import { openCustomer } from './private/customerScope';
import { staffName } from './private/customerChase';
import { consentCustomer, consentHistory, consentState, recordConsent as writeConsent } from './private/consentModel';
import { markChaseStale } from './private/customerChaseQueue';
import { appendRecordHistory } from '../audit/model';

/**
 * Marketing consent and occasions on the customer profile (Customers Phase 4b). Company-wide staff
 * with the customers capability only, as the rest of Customers; Checkout's shared customer endpoints
 * never return either. Staff record consent; there is no guest-facing capture yet. Someone with their
 * own list needs `book`, for the customers they may open.
 */

/** Consent events the profile's history lists, newest first. */
const HISTORY = 20;

/**
 * The Consent card: each channel's state (its latest event, or Not asked), how and when it was
 * recorded and by whom, the latest 20 events, and the wording staff show before recording.
 */
export const customerConsent = deskCustomerQuery({
	capability: 'customers',
	permission: 'book',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		await openCustomer(ctx, ctx.staff, 'consent', customerId);
		const [state, history] = await Promise.all([consentState(ctx, customerId), consentHistory(ctx, customerId, HISTORY)]);
		const view = (event: NonNullable<(typeof state)[number]['event']>) => ({ granted: event.granted, source: event.source, at: event.at, by: event.byName, wording: event.wording });
		return {
			channels: state.map(entry => ({ channel: entry.channel, ...(entry.event ? view(entry.event) : { granted: null, source: null, at: null, by: null, wording: null }) })),
			history: history.rows.map(event => ({ key: `${event.at}:${event.channel}`, channel: event.channel, ...view(event), wordingText: CONSENT_WORDINGS[event.wording] ?? null })),
			more: history.more,
			wording: { version: CONSENT_WORDING.version, text: CONSENT_WORDING.text },
			withdrawal: { version: WITHDRAWAL_WORDING.version, text: WITHDRAWAL_WORDING.text },
		};
	}
});

/**
 * The guest agreed to marketing on these channels, after being shown the wording `wording` names (the
 * version the screen showed); refused when that is no longer the current wording.
 */
export const recordConsent = deskCustomerMutation({
	capability: 'customers',
	permission: 'book',
	args: { customerId: v.id('customers'), channels: v.array(consentChannel), source: consentSource, wording: v.string() },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'consent', args.customerId);
		return { changed: await writeConsent(ctx, await staffName(ctx, ctx.staff.email), { ...args, granted: true }) };
	}
});

/** The guest withdrew consent for one channel. Recorded, never deleted; with no channel left, the customer's outreach goes at once. */
export const withdrawConsent = deskCustomerMutation({
	capability: 'customers',
	permission: 'book',
	args: { customerId: v.id('customers'), channel: consentChannel, source: consentSource, wording: v.string() },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'consent', args.customerId);
		return { changed: await writeConsent(ctx, await staffName(ctx, ctx.staff.email), { customerId: args.customerId, channels: [args.channel], granted: false, source: args.source, wording: args.wording }) };
	}
});

/** Birthday and anniversary as month and day (`MM-DD`), or null when not known, with their revision for the edit form. */
export const customerOccasions = deskCustomerQuery({
	capability: 'customers',
	permission: 'book',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		await openCustomer(ctx, ctx.staff, 'directory', customerId);
		const customer = await ctx.db.get(customerId);
		return customer ? { birthday: customer.birthday ?? null, anniversary: customer.anniversary ?? null, revision: customer.occasionsRevision ?? 0 } : null;
	}
});

const occasionArg = v.union(v.string(), v.null());

/**
 * Sets or clears the occasions (month and day only, never a year), checked against the revision the
 * form opened on, so two edits never overwrite each other. Kept off `updateCustomer`, which Checkout
 * shares with staff outside Customers, and off the revision Checkout's edits check. Audited as
 * `customerOccasions`; the customer's outreach is recomputed.
 */
export const setOccasions = deskCustomerMutation({
	capability: 'customers',
	permission: 'book',
	args: { customerId: v.id('customers'), expectedRevision: v.number(), birthday: occasionArg, anniversary: occasionArg },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'directory', args.customerId);
		const customer = consentCustomer(await ctx.db.get(args.customerId));
		const revision = customer.occasionsRevision ?? 0;
		if (args.expectedRevision !== revision) throw new ConvexError('Someone changed this. Review it again.');
		for (const value of [args.birthday, args.anniversary]) if (value !== null && !isMonthDay(value)) throw new ConvexError('Choose a month and a day that exists.');
		const before = { birthday: customer.birthday ?? null, anniversary: customer.anniversary ?? null };
		const after = { birthday: args.birthday, anniversary: args.anniversary };
		if (before.birthday === after.birthday && before.anniversary === after.anniversary) return { revision };
		await ctx.db.patch(customer._id, { birthday: args.birthday ?? undefined, anniversary: args.anniversary ?? undefined, occasionsRevision: revision + 1 });
		await appendRecordHistory(ctx, { entityType: 'customerOccasions', entityId: customer._id, actor: ctx.staff.email, kind: 'edited', before, after });
		await markChaseStale(ctx, [customer._id]);
		return { revision: revision + 1 };
	}
});
