import { v, type Infer } from 'convex/values';

/**
 * "Booked through": where the booking itself was made, beside "Heard from" (shared/heardFrom), which is how the guest
 * found us. Optional, told by staff; a stay taken over from another site has its site by itself. No commission comes of it.
 *
 * The order is the order staff see the choices in.
 */
export const BOOKED_THROUGH = ['direct', 'phone', 'line', 'whatsapp', 'airbnb', 'booking_com', 'agoda', 'agent'] as const;

/** Also the sites only a linked calendar brings (shared/siteStays SITES). */
export const bookedThroughValidator = v.union(
	v.literal('direct'), v.literal('phone'), v.literal('line'), v.literal('whatsapp'),
	v.literal('airbnb'), v.literal('booking_com'), v.literal('agoda'), v.literal('agent'),
	v.literal('expedia'), v.literal('trip_com'), v.literal('google')
);
export type BookedThrough = Infer<typeof bookedThroughValidator>;

export const MAX_AGENT_NAME = 60;
/** The agent's name as it is kept: one line, no spaces around it. Only an agent has one. */
export const agentNameOf = (through: BookedThrough | undefined | null, name: string | undefined) =>
	through === 'agent' ? name?.replace(/\s+/g, ' ').trim().slice(0, MAX_AGENT_NAME) || undefined : undefined;

/** What staff read for each; "Direct" is our own website and whoever comes to the desk. */
export const BOOKED_THROUGH_NAMES: Record<BookedThrough, string> = {
	direct: 'Direct', phone: 'Phone', line: 'LINE', whatsapp: 'WhatsApp', airbnb: 'Airbnb', booking_com: 'Booking.com', agoda: 'Agoda', agent: 'Agent',
	expedia: 'Expedia', trip_com: 'Trip.com', google: 'Google Calendar'
};
const isBookedThrough = (value: string): value is BookedThrough => value in BOOKED_THROUGH_NAMES;
/** The answer a stay from another site brings itself. */
export const throughSite = (site: string): BookedThrough | undefined => isBookedThrough(site) ? site : undefined;
/** Its name; an unknown stored value is shown as it is rather than hidden. */
export const bookedThroughName = (value: string) => isBookedThrough(value) ? BOOKED_THROUGH_NAMES[value] : value;
