import { v, type Infer } from 'convex/values';

// ---------------------------------------------------------------------------------------------
// What a booking or appointment keeps about the guest, so later messages reach them.

/** The wording a guest ticked. A new wording gets a new id. */
export const WHATSAPP_WORDING_VERSION = 'whatsapp-updates-v1';

/** A yes to booking updates on WhatsApp: when, to which wording, and by whom (`guest` or the staff email). Not a marketing consent. */
export const whatsappUpdates = v.object({ at: v.number(), wording: v.string(), by: v.string() });
export type WhatsappUpdates = Infer<typeof whatsappUpdates>;

/** Optional fields on `bookings` and `appointments`. `guestTimeZone` is an IANA name that `zones.ts` knows. */
export const notificationBookingFields = {
	guestTimeZone: v.optional(v.string()),
	whatsappUpdates: v.optional(whatsappUpdates),
};
