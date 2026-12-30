import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';
import { staffAbout } from '../shared/notifications/staff';
import { staffNotificationTables } from './staffTables';
import { appId, jobState, jobTry, messageId, notificationConfig } from '../shared/notifications/types';

// Owned by notifications; assembled only by convex/schema.ts.
export const notificationsTables = {
	...staffNotificationTables,
	/** The owner's settings: one row. Without it, or with `on: false`, guests get the emails the app always sent. */
	notificationSettings: defineTable({
		key: v.literal('default'),
		on: v.boolean(),
		/** The last Start. Nothing due before it is ever sent. */
		since: v.number(),
		paused: v.optional(v.object({ at: v.number(), by: v.string() })),
		config: notificationConfig,
		revision: v.number(),
		updatedAt: v.number(),
		updatedBy: v.string(),
	}).index('by_key', ['key']),

	/**
	 * One message about one booking and date, on every app it was tried on. `due` (made, or waiting for the
	 * morning) → `trying` → `sent`, `unsure` (it may have arrived; on the list for staff with a `contactAt`), `failed` (no app
	 * worked; with `reason` `too_late`, it never went in time) or `skipped` (`reason`). `held`: it came due during a pause and waits for staff.
	 * Until an app is asked, one about something that happened to an appointment only means "look at it": what it says,
	 * and whether anything, is decided when it goes.
	 */
	notificationJobs: defineTable({
		/** `<message>:<subject type>:<subject id>:<time id>:<date or revision>`: the same event never makes a second job. */
		key: v.string(),
		message: messageId,
		audience: v.union(v.literal('guest'), v.literal('staff')),
		subjectType: v.union(v.literal('stay'), v.literal('appointment'), v.literal('day')),
		subjectId: v.string(),
		/** The date or revision in the key: a booking that has moved since no longer gets this one. */
		version: v.string(),
		/** Who it is for, for the hours between two messages: the customer's id, else their phone or email. */
		person: v.string(),
		locale: messageLanguage,
		/** When it should go: real time, like every time in this table. */
		due: v.number(),
		/** Of no use after this. */
		last: v.optional(v.number()),
		state: jobState,
		/** Why it was skipped or held: a fixed code. */
		reason: v.optional(v.string()),
		tries: v.array(jobTry),
		/** When the engine looks at it again; for an ended job, when it leaves the lists for staff. */
		nextAt: v.number(),
		/** How often in a row the tick had to start it again, because no step of it finished: `STUCK` and staff see it. */
		restarts: v.optional(v.number()),
		/** No app worked, none can tell, or it could not go in time: when staff should contact them, in daytime for both. */
		contactAt: v.optional(v.number()),
		contacted: v.optional(v.object({ at: v.number(), by: v.string() })),
		/** One My trip link for every app this message goes through. The link itself is a secret, kept only while the job runs. */
		tripGrantId: v.optional(v.id('tripLinkGrants')),
		tripLink: v.optional(v.string()),
		/** The appointments one message lists: the start it names of each, and whom each was for then (`guestMarks`). The job's own may be one of them. */
		covers: v.optional(v.array(v.object({ id: v.id('appointments'), at: v.number(), who: v.optional(v.array(v.string())) }))),
		/** A “booking changed” message: the villa, dates and total the guest last heard, so it can say what changed. */
		was: v.optional(v.object({ propertyId: v.id('properties'), checkIn: v.string(), checkOut: v.string(), total: v.number() })),
		/** A confirmation or change: the stay as the message was written (`stayAsWritten`), so one still waiting is written again once it differs. */
		wrote: v.optional(v.string()),
		/**
		 * What a guest was told through this job of each appointment, for good: that it is on at this start, or off, and
		 * with whom when they are told a name (`with`).
		 * Written when a try (`by`) starts. Without `by` they know it anyway: they booked it before there was a message to
		 * say so, or staff told them. `heard`, when that is not all: true, an earlier copy by the same try may have
		 * arrived, whatever comes of the next; false, no app is asked, and staff still have to tell them.
		 */
		told: v.optional(v.array(v.object({
			id: v.id('appointments'), on: v.boolean(), at: v.number(), with: v.optional(v.string()), who: v.optional(v.array(v.string())), told: v.number(), by: v.optional(v.number()), heard: v.optional(v.boolean()),
		}))),
		/** Its LINE message asked for their flight; `repliedAt`: when they first wrote after it. */
		lineAsked: v.optional(v.object({ repliedAt: v.optional(v.number()) })),
		/** Staff messages: who and what about. */
		staff: v.optional(staffAbout),
		/** A stay's reminder: the guest's other stays on the same dates that it speaks for too (`private/stayGather.ts`). */
		alsoStays: v.optional(v.array(v.id('bookings'))),
		/** On a job ended as `together`: the job whose message lists its stay or appointment instead. */
		carrier: v.optional(v.id('notificationJobs')),
		createdAt: v.number(),
	})
		.index('by_key', ['key'])
		.index('by_state_and_nextAt', ['state', 'nextAt'])
		.index('by_subjectType_and_subjectId', ['subjectType', 'subjectId'])
		.index('by_person_and_due', ['person', 'due'])
		.index('by_audience_and_state', ['audience', 'state', 'createdAt'])
		.index('by_restarts', ['restarts'])
		// Whom staff still have to contact, soonest first: only those jobs have a `contactAt` above 0.
		.index('by_state_and_contacted_and_contactAt', ['state', 'contacted', 'contactAt']),

	/**
	 * Who gets nothing more on an app: a number that wrote STOP (or told WhatsApp so), an email address that no
	 * longer exists. A yes given after `at` ends a stop; another address has no row. `address`: digits for
	 * WhatsApp, or `id:` and WhatsApp's own id for a guest whose number we don't see yet. A number stays when a
	 * customer is erased: someone else may use it. Their email address goes.
	 */
	notificationStops: defineTable({
		app: appId,
		address: v.string(),
		at: v.number(),
		/** `complained`: they marked an email of ours as spam. */
		why: v.union(v.literal('asked'), v.literal('returned'), v.literal('complained')),
		/** When we last confirmed it to them. */
		answeredAt: v.optional(v.number()),
	}).index('by_app_and_address', ['app', 'address']),

	/** Our WhatsApp account at Meta: when its texts were last read, and why that failed since. No row: the owner never asked for approval. */
	whatsappSetup: defineTable({
		account: v.string(),
		/** The last time Meta gave us the whole list. */
		readAt: v.optional(v.number()),
		/** The last try to read or send texts that failed: a fixed code. Empty when it worked. */
		code: v.optional(v.string()),
		/** When the owner last sent the texts to Meta. */
		askedAt: v.optional(v.number()),
		updatedAt: v.number(),
	}).index('by_account', ['account']),

	/** Where each of our texts stands at Meta, one row per name and language it knows. */
	whatsappTexts: defineTable({
		account: v.string(),
		name: v.string(),
		language: v.union(v.literal('en'), v.literal('de'), v.literal('fr'), v.literal('th')),
		state: v.union(v.literal('waiting'), v.literal('approved'), v.literal('refused'), v.literal('changed')),
		/** Meta's reason for a refusal, as a fixed code. */
		code: v.optional(v.string()),
		/** Our own words this was compared with: once they change in the app, it no longer counts. */
		wording: v.string(),
		updatedAt: v.number(),
	})
		.index('by_account_and_name_and_language', ['account', 'name', 'language'])
		.index('by_account_and_state', ['account', 'state']),

	/**
	 * One WhatsApp message on its way, to find its receipts by Meta's id. `queued` → `sending` → `accepted`,
	 * or `ended` when it did not go. What it says is kept only until it is handed over; the row stays a year, for a STOP that comes without the number.
	 */
	whatsappSends: defineTable({
		jobId: v.id('notificationJobs'),
		tryIndex: v.number(),
		/** Digits, as WhatsApp takes them. */
		to: v.string(),
		text: v.string(),
		language: v.union(v.literal('en'), v.literal('de'), v.literal('fr'), v.literal('th')),
		filled: v.optional(v.object({ values: v.record(v.string(), v.string()), suffix: v.optional(v.string()) })),
		state: v.union(v.literal('queued'), v.literal('sending'), v.literal('accepted'), v.literal('ended')),
		providerMessageId: v.optional(v.string()),
		/** How WhatsApp names this guest, from a receipt: its own id, and the number as it writes it. A later STOP may come under either. */
		userId: v.optional(v.string()),
		waId: v.optional(v.string()),
		/** When the guest first wrote back after it. */
		repliedAt: v.optional(v.number()),
		createdAt: v.number(),
	})
		.index('by_jobId', ['jobId'])
		.index('by_providerMessageId', ['providerMessageId'])
		.index('by_userId', ['userId'])
		.index('by_waId', ['waId'])
		.index('by_to', ['to']),
};
