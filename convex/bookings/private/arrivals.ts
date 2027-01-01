import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { addDaysIso } from '../../shared/dates';

const LIVE = ['pending', 'confirmed', 'completed'] as const;
/** Arrivals read per booking status. One the answer leaves out is asked about by itself. */
const ARRIVALS_READ = 100;

/**
 * The stays due to arrive from `from` to `to` that nobody has checked in or closed. Today also lists a guest said to be
 * still coming from an earlier day (`stillComingOn`): that one is not here. Two days at most: before 06:00 the arrivals
 * of yesterday are still due.
 */
export async function arrivingStays(ctx: QueryCtx, from: string, to: string): Promise<Doc<'bookings'>[]> {
	const first = from < addDaysIso(to, -1) ? addDaysIso(to, -1) : from;
	const pages = await Promise.all(LIVE.map(status => ctx.db.query('bookings')
		.withIndex('by_status_checkIn', q => q.eq('status', status).gte('checkIn', first).lte('checkIn', to)).take(ARRIVALS_READ)));
	return pages.flat().filter(stay => !stay.stayStatus);
}
