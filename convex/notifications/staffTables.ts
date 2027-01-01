import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';
import { lineCardValidator } from '../shared/notifications/lineCard';
import { lineOwnerType, linkPurpose } from '../shared/notifications/staff';

// Owned by notifications; assembled through tables.ts.
export const staffNotificationTables = {
	/** Whose LINE chat is whose. `lineUserId` is LINE's id of the person for our account. Ended, never edited. */
	lineLinks: defineTable({
		ownerType: lineOwnerType,
		ownerId: v.string(),
		lineUserId: v.string(),
		/** The LINE account that heard the code: pushes go through the same one. */
		accountId: v.optional(v.string()),
		/** The language of their LINE, when it is one we write to staff in. */
		language: v.optional(v.union(v.literal('en'), v.literal('th'))),
		linkedAt: v.number(),
		endedAt: v.optional(v.number()),
		/** A guest's: hash of the booking's name, email and phone when the code was made, and the language of that page. */
		contact: v.optional(v.string()),
		locale: v.optional(messageLanguage),
		/** A guest's: when the LINE this link replaced was told that updates moved. */
		movedNoticeAt: v.optional(v.number()),
	}).index('by_owner', ['ownerType', 'ownerId', 'endedAt']).index('by_lineUserId', ['lineUserId', 'endedAt']),

	/** One-time codes, stored as hashes only. */
	lineLinkCodes: defineTable({
		codeHash: v.string(),
		purpose: linkPurpose,
		ownerType: lineOwnerType,
		ownerId: v.string(),
		createdBy: v.string(),
		createdAt: v.number(),
		expiresAt: v.number(),
		usedAt: v.optional(v.number()),
		contact: v.optional(v.string()),
		locale: v.optional(messageLanguage),
	}).index('by_codeHash', ['codeHash']).index('by_owner', ['ownerType', 'ownerId']),

	/** One staff message on its way, by LINE or email, or a guest's on LINE. Its words are kept only until the try ends. */
	staffSends: defineTable({
		jobId: v.id('notificationJobs'),
		tryIndex: v.number(),
		app: v.union(v.literal('line'), v.literal('email')),
		/** The LINE user id or the email address it was written for. */
		to: v.string(),
		accountId: v.optional(v.string()),
		subject: v.optional(v.string()),
		text: v.string(),
		html: v.optional(v.string()),
		/** The same message as a picture card, when it can be one. `text` stands in where it can't show. */
		card: v.optional(lineCardValidator),
		/** LINE's retry key: the same one on every attempt, so a lost answer never sends twice. */
		retryKey: v.string(),
		state: v.union(v.literal('queued'), v.literal('sending')),
		attempts: v.number(),
		createdAt: v.number(),
	}).index('by_jobId', ['jobId']),
};
