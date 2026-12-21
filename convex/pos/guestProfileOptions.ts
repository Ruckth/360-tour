import { ConvexError, v } from 'convex/values';
import { authenticatedMutation, authenticatedQuery, staffQuery } from '../auth/model';
import {
	DIETARY_MAX, OCCASION_MAX, preferenceText, stayPreferencesInput, stayPreferencesView,
} from '../shared/guestProfileOptions';
import { requireCustomerSection } from './private/customerAccess';
import { ownPreferencesRow, readPreferences } from './private/guestPreferences';
import { guestActor, linkedGuest, requireLinkedGuest } from './private/guestSession';
import { appendRecordHistory } from '../audit/model';

/**
 * Guest-stated stay preferences: dietary needs, pillow, an occasion and the language for messages.
 * The signed-in guest reads and edits their own (no customer id is ever taken from the browser);
 * company-wide Customers staff read them on the profile. They are guest-visible by design, so they
 * never hold staff notes, and staff notes never appear here.
 */

/** The signed-in guest's own preferences; null until the account is linked. */
export const mine = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), stayPreferencesView),
	handler: async ctx => {
		const guest = await linkedGuest(ctx);
		return guest ? (await readPreferences(ctx, guest.customer._id)).preferences : null;
	},
});

const fieldError = (field: 'dietary' | 'occasion', max: number, error: 'too_long' | 'invalid') =>
	new ConvexError({ code: 'INVALID_PREFERENCE', field, message: error === 'too_long' ? `Keep it under ${max} characters.` : 'Use plain text only.' });

/** The guest saves their preferences against the revision they loaded (`STALE` when it changed). */
export const save = authenticatedMutation({
	args: { ...stayPreferencesInput, expectedRevision: v.number() },
	returns: v.object({ revision: v.number(), changed: v.boolean() }),
	handler: async (ctx, args) => {
		const guest = await requireLinkedGuest(ctx);
		const dietary = preferenceText(args.dietary, DIETARY_MAX);
		if ('error' in dietary) throw fieldError('dietary', DIETARY_MAX, dietary.error);
		const occasion = preferenceText(args.occasion, OCCASION_MAX);
		if ('error' in occasion) throw fieldError('occasion', OCCASION_MAX, occasion.error);
		const customerId = guest.customer._id;
		const row = await ownPreferencesRow(ctx, customerId);
		const revision = row?.revision ?? 0;
		if (args.expectedRevision !== revision) throw new ConvexError({ code: 'STALE', message: 'Your preferences changed since you opened them. Review them again.' });
		const next = { dietary: dietary.value, pillow: args.pillow, occasion: occasion.value, messageLanguage: args.messageLanguage };
		const before = row ? { dietary: row.dietary ?? null, pillow: row.pillow ?? null, occasion: row.occasion ?? null, messageLanguage: row.messageLanguage ?? null } : null;
		if (before && before.dietary === next.dietary && before.pillow === next.pillow && before.occasion === next.occasion && before.messageLanguage === next.messageLanguage) {
			return { revision, changed: false };
		}
		const fields = {
			dietary: next.dietary ?? undefined, pillow: next.pillow ?? undefined, occasion: next.occasion ?? undefined, messageLanguage: next.messageLanguage ?? undefined,
			revision: revision + 1, updatedAt: Date.now(), updatedBy: 'guest',
		};
		if (row) await ctx.db.replace(row._id, { customerId, ...fields });
		else await ctx.db.insert('guestStayPreferences', { customerId, ...fields });
		await appendRecordHistory(ctx, { entityType: 'customerPreferences', entityId: customerId, actor: guestActor(guest), kind: 'edited', reason: 'Guest account', before, after: next });
		return { revision: revision + 1, changed: true };
	},
});

/** What the guest told the resort, on the staff profile (company-wide Customers staff). Read-only for staff. */
export const forCustomer = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	returns: v.object({ preferences: stayPreferencesView, set: v.boolean(), byGuest: v.boolean() }),
	handler: async (ctx, { customerId }) => {
		requireCustomerSection(ctx.staff, 'directory');
		const read = await readPreferences(ctx, customerId);
		return { preferences: read.preferences, set: read.set, byGuest: read.by === 'guest' };
	},
});
