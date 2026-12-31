import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffAccess } from '../../auth/model';
import { readOnce } from '../../lib/readBudget';
import { reachReader, withoutErasing } from '../../pos/model';
import { stayAttachProblem } from './stays';

/** Stays an appointment on one day can be linked to. */
const FOUND = 20;
/** Stays leaving on that day or later that one search goes through. */
const SCANNED = 512;

/**
 * Stays that cover `date`, the soonest to leave first: all of them for an empty search, else by guest, villa or
 * code, and by phone or email for someone who may read those. The caller has checked access to the resort desk.
 */
export async function staysCovering(ctx: QueryCtx, staff: StaffAccess, { query, date }: { query: string; date: string }) {
	const text = query.trim().toLowerCase(), digits = text.replace(/\D/g, '');
	const villa = readOnce(async (id: Id<'properties'>) => (await ctx.db.get(id))?.name);
	const project = async (booking: Doc<'bookings'>) => ({ booking, villaName: await villa(booking.propertyId) ?? 'Villa unavailable' });
	const exact = text ? (await ctx.db.query('bookings').withIndex('by_confirmationCode', q => q.eq('confirmationCode', text.toUpperCase())).take(5)).filter(booking => !stayAttachProblem(booking, date)) : [];
	if (exact.length) return { stays: await Promise.all((await withoutErasing(ctx, exact, row => row.customerId)).map(project)), limited: false };
	const reach = reachReader(ctx, staff);
	const matches = async (booking: Doc<'bookings'>) => !text || booking.guestName.toLowerCase().includes(text) || booking.confirmationCode?.toLowerCase().includes(text)
		|| (await villa(booking.propertyId))?.toLowerCase().includes(text)
		|| (booking.guestEmail?.toLowerCase().includes(text) || digits.length >= 3 && booking.guestPhone.replace(/\D/g, '').includes(digits)) && await reach.guestContact(booking);
	const found: Doc<'bookings'>[] = [];
	let scanned = 0, limited = false;
	for await (const booking of ctx.db.query('bookings').withIndex('by_checkOut', q => q.gte('checkOut', date))) {
		if (++scanned > SCANNED) {
			limited = true;
			break;
		}
		if (stayAttachProblem(booking, date) || !await matches(booking)) continue;
		if (found.length === FOUND) {
			limited = true;
			break;
		}
		found.push(booking);
	}
	return { stays: await Promise.all((await withoutErasing(ctx, found, row => row.customerId)).map(project)), limited };
}
