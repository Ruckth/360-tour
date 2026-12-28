import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';
import { jobState, jobTry, messageId, notificationConfig } from '../shared/notifications/types';

// Owned by notifications; assembled only by convex/schema.ts.
export const notificationsTables = {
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
	 * morning) → `trying` → `sent`, `unsure` (it may have arrived), `failed` (no app worked; with `reason`
	 * `too_late`, it never went in time) or `skipped` (`reason`). `held`: it came due during a pause and waits for staff.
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
		/** No app worked, or it could not go in time: when staff should contact them, in daytime for both. */
		contactAt: v.optional(v.number()),
		contacted: v.optional(v.object({ at: v.number(), by: v.string() })),
		/** One My trip link for every app this message goes through. The link itself is a secret, kept only while the job runs. */
		tripGrantId: v.optional(v.id('tripLinkGrants')),
		tripLink: v.optional(v.string()),
		/** The appointments one message lists: the start it names of each, and whom each was for then (`guestMarks`). The job's own may be one of them. */
		covers: v.optional(v.array(v.object({ id: v.id('appointments'), at: v.number(), who: v.optional(v.array(v.string())) }))),
		/**
		 * What a guest was told through this job of each appointment, for good: that it is on at this start, or off.
		 * Written when a try (`by`) starts. Without `by` they know it anyway: they booked it before there was a message to
		 * say so, or staff told them. `heard`, when that is not all: true, an earlier copy by the same try may have
		 * arrived, whatever comes of the next; false, no app is asked, and staff still have to tell them.
		 */
		told: v.optional(v.array(v.object({
			id: v.id('appointments'), on: v.boolean(), at: v.number(), who: v.optional(v.array(v.string())), told: v.number(), by: v.optional(v.number()), heard: v.optional(v.boolean()),
		}))),
		/** On a job ended as `together`: the job whose message lists its appointment instead. */
		carrier: v.optional(v.id('notificationJobs')),
		createdAt: v.number(),
	})
		.index('by_key', ['key'])
		.index('by_state_and_nextAt', ['state', 'nextAt'])
		.index('by_subjectType_and_subjectId', ['subjectType', 'subjectId'])
		.index('by_person_and_due', ['person', 'due'])
		.index('by_restarts', ['restarts'])
		// Whom staff still have to contact, soonest first: only those jobs have a `contactAt` above 0.
		.index('by_state_and_contacted_and_contactAt', ['state', 'contacted', 'contactAt']),
};
