import { v, type Infer } from 'convex/values';

/**
 * "Heard from": what a desk or phone guest told staff about how they found us. Staff-reported, so it
 * is never a tracked link: reports keep these sales in their own "Told staff" row and never add them
 * to tracked-link figures, Tracked net or ROAS. A booking credited to a tracked link has no answer.
 *
 * The order is the order staff see the choices in.
 */
export const HEARD_FROM = ['walk_in', 'phone', 'line', 'facebook', 'instagram', 'google', 'friend', 'partner'] as const;

export const heardFromValidator = v.union(
	v.literal('walk_in'), v.literal('phone'), v.literal('line'), v.literal('facebook'),
	v.literal('instagram'), v.literal('google'), v.literal('friend'), v.literal('partner')
);

export type HeardFrom = Infer<typeof heardFromValidator>;

/** A booking whose source is a tracked link keeps it: staff can't record another answer over it. */
export const hasTrackedLink = (booking: { marketingAttribution?: { last?: unknown } | null }) => Boolean(booking.marketingAttribution?.last);
