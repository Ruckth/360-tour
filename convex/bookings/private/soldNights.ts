import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { addDays, nightsBetween } from '../../shared/dates';
import { occupancy, type NightCount } from '../../shared/occupancy';
import { mayBeGuest } from '../../shared/siteStays';
import { isOurs, MAX_ROWS_PER_NIGHT } from './stayOverlap';

/** A site's closed range longer than this is a season, not a guest (shared/siteStays); so no guest ends later than this after the nights asked for. */
const LONGEST_SITE_STAY = 90;

/**
 * Nights a villa sold in days that passed, from its night rows alone: they stay as history, a cancelled stay leaves
 * none, and nothing longer than the days asked for is read. Null when it has no rows then, or more than one read takes.
 */
export async function nightsSoldIn(ctx: QueryCtx, propertyId: Id<'properties'>, { from, to }: { from: string; to: string }): Promise<NightCount | null> {
	const budget = readBudget(ctx), most = nightsBetween(from, to) * MAX_ROWS_PER_NIGHT;
	if (!budget.range()) return null;
	const rows = (await ctx.db.query('availability').withIndex('by_property_date', q => q.eq('propertyId', propertyId).gte('date', from).lt('date', to)).take(most + 1))
		.filter(row => budget.document(row) && row.status !== 'available');
	if (!rows.length || rows.length > most || budget.exhausted) return null;
	const night = (date: string) => ({ start: date, end: addDays(date) });
	const ours = rows.filter(row => row.bookingId), blocks = rows.filter(row => row.source === 'manual' && !row.bookingId);
	const taken = new Set([...ours, ...blocks].map(row => row.date));
	const imported = rows.filter(row => row.icalSourceId && !row.bookingId && !(isOurs(row) && taken.has(row.date)));
	const stays = imported.length && budget.range()
		? (await ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', propertyId).gt('end', from).lte('end', addDays(to, LONGEST_SITE_STAY))).take(200)).filter(stay => budget.document(stay) && !stay.goneAt)
		: [];
	return occupancy({
		from, to, stays: ours.map(row => ({ ...night(row.date), status: 'confirmed' })), blocks: blocks.map(row => night(row.date)),
		imported: imported.map(({ date, icalSourceId }) => {
			const stay = stays.find(item => item.sourceId === icalSourceId && item.start <= date && date < item.end);
			return { date, closed: Boolean(stay && !mayBeGuest(stay.site, stay)) };
		})
	});
}
