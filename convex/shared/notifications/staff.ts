import { v, type Infer } from 'convex/values';

/**
 * Staff messages (LINE and email): who they go to, and the one-time codes that link a LINE chat.
 * `staffGrant:<id>` is someone of the team, `staff:<id>` a service person.
 */
export const lineOwnerType = v.union(v.literal('staffGrant'), v.literal('staff'), v.literal('booking'));
export type LineOwnerType = Infer<typeof lineOwnerType>;
export const staffOwnerType = v.union(v.literal('staffGrant'), v.literal('staff'));
/** What a code may do. `guest_link` is for the booking a guest links (part 7). */
export const linkPurpose = v.union(v.literal('staff_link'), v.literal('guest_link'));

export const LINK_CODE_MS = 24 * 60 * 60_000;
/** Letters and digits that are not read for one another. */
export const LINK_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LINK_CODE_LENGTH = 10;
/**
 * Anywhere in a message, so a code with a word around it still never reaches the chat. Only in the form we
 * make it (capitals, our alphabet); after a dash one mistyped by a letter or two is taken too, and refused.
 * After a plain space only the exact length, so that "THE LINK YESTERDAY" stays in the chat.
 */
export const LINK_CODE_PATTERN = new RegExp(`(?<![A-Za-z0-9])LINK(?: (?=[${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH}}(?![A-Za-z0-9]))|[-\\u2010-\\u2015\\u2212\\uFE58\\uFE63\\uFF0D])([${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH - 2},${LINK_CODE_LENGTH + 2}})(?![A-Za-z0-9])`);

/** The LINE chat with our account, the code already typed. */
export const lineCodeUrl = (lineId: string, text: string) => `https://line.me/R/oaMessage/${encodeURIComponent(lineId)}/?${encodeURIComponent(text)}`;

/** What a staff job is about. Ids and times only: the words are written from the records when it is sent. */
export const staffAbout = v.object({
	/** Who gets it. */
	to: v.string(),
	bookingId: v.optional(v.id('bookings')),
	appointmentId: v.optional(v.id('appointments')),
	conversationId: v.optional(v.id('conversations')),
	/** A stay's sent transfer that waits for an answer. */
	checkId: v.optional(v.id('guestTransferChecks')),
	/** A cashier's request that waits for someone who approves. */
	requestId: v.optional(v.id('staffApprovalRequests')),
	/** The therapist a message about an appointment or a day of work is for. */
	staffId: v.optional(v.id('staff')),
	/** A new booking: this person stands for the owner's inbox, so its email is not sent beside theirs. */
	standsIn: v.optional(v.boolean()),
	/** Their own email is that inbox. */
	inbox: v.optional(v.boolean()),
	/** The resort day of "Your work tomorrow". */
	day: v.optional(v.string()),
	/** The month whose pay was sent (`staffId`: to them), or that is ready to close. Never an amount. */
	month: v.optional(v.string()),
	/** The last day of a partners' payout run that closed. */
	run: v.optional(v.string()),
	/** What the therapist knew of the appointment before the first change they have not been told of. */
	known: v.optional(v.object({ mine: v.boolean(), start: v.number(), service: v.string() })),
});
export type StaffAbout = Infer<typeof staffAbout>;
