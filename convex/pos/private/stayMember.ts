import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { activeMemberships } from './membershipStanding';

/**
 * The stay's own guest, when Checkout charges its spa at their member price: all of these visits are theirs
 * and a membership of theirs is active. Taking payment from the stay puts them on the bill (openStayCheckout)
 * and "Balance due" is counted with it (bookings/private/stayDue), so the two never differ. A leaf: no
 * commerce import, so pos/model can export it; the caller checks that memberships are switched on.
 */
export async function stayMember(ctx: QueryCtx | MutationCtx, booking: Doc<'bookings'>, visits: readonly Pick<Doc<'appointments'>, 'attendeeId' | 'reportCustomerId'>[]) {
	const customerId = booking.customerId;
	if (!customerId || !visits.length || visits.some(visit => (visit.attendeeId ?? visit.reportCustomerId) !== customerId)) return null;
	const customer = await ctx.db.get(customerId);
	if (!customer || customer.archivedAt !== undefined || customer.erasedAt !== undefined || customer.erasingAt !== undefined || customer.mergedInto) return null;
	const memberships = await activeMemberships(ctx, customerId);
	return memberships.length ? { customerId, memberships } : null;
}
