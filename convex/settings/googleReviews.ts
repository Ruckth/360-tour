import { v } from 'convex/values';
import { adminQuery, publicQuery, staffMutation, staffQuery } from '../auth/model';
import { cleanGoogleReviewSettings, GOOGLE_REVIEW_DEFAULTS, googleReviewLinks, googleReviewSettings, googleReviewWriteLink } from '../shared/googleReviews';
import { getSiteSettingsRow } from './model';
import { googleReviewLinksResult } from './validators';
import { refuse } from '../shared/refuse';
import { appendRecordHistory } from '../audit/model';

// Our Google place ID and review links (W9). Nothing from Google is stored or read here.

/** The links a guest page may show, only while the owner has switched them on. */
export const publicLinks = publicQuery({
	returns: googleReviewLinksResult,
	reason: 'Anonymous read of the owner-entered Google review links; null while the googleReviewLink switch is off.',
	args: {},
	handler: async (ctx) => googleReviewLinks((await getSiteSettingsRow(ctx))?.googleReviews)
});

/**
 * The "Review us on Google" form link for staff to send a guest from Chats or To chase; null until
 * the owner saves one in Settings › Website. Desk staff read it; it never includes the place ID.
 */
export const reviewRequestLink = staffQuery({
	capability: 'operations',
	args: {},
	returns: v.union(v.string(), v.null()),
	handler: async (ctx) => googleReviewWriteLink((await getSiteSettingsRow(ctx))?.googleReviews)
});

/** The saved values for the settings form (read like Settings; only owners save), with the Settings revision. */
export const get = adminQuery({
	args: {},
	returns: v.object({ ...googleReviewSettings.fields, revision: v.number() }),
	handler: async (ctx) => {
		const row = await getSiteSettingsRow(ctx);
		return { ...GOOGLE_REVIEW_DEFAULTS, ...row?.googleReviews, revision: row?.revision ?? 0 };
	}
});

/** Saves the place ID, the two links and the switch as a new Settings revision, with history. */
export const save = staffMutation({
	capability: 'manageTeam',
	args: { expectedRevision: v.number(), ...googleReviewSettings.fields },
	returns: v.null(),
	handler: async (ctx, { expectedRevision, ...input }) => {
		const { value, error } = cleanGoogleReviewSettings(input);
		if (error !== null) refuse('refused', error);
		const row = await getSiteSettingsRow(ctx);
		if (expectedRevision !== (row?.revision ?? 0)) refuse('refused', 'Settings changed. Review the latest configuration and try again.');
		const before = { ...GOOGLE_REVIEW_DEFAULTS, ...row?.googleReviews };
		const fields = { googleReviews: value, revision: (row?.revision ?? 0) + 1, updatedAt: Date.now(), updatedByEmail: ctx.staff.email };
		if (row) await ctx.db.patch(row._id, fields);
		else await ctx.db.insert('siteSettings', { key: 'default', ...fields });
		await appendRecordHistory(ctx, { entityType: 'googleReviews', entityId: 'default', actor: ctx.staff.email, kind: 'updated', before, after: value });
		return null;
	}
});
