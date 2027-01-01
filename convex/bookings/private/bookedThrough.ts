import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget, readRangeWithinBudget } from '../../lib/readBudget';
import { throughSite, type BookedThrough } from '../../shared/bookedThrough';
import { addDays, nightsBetween } from '../../shared/dates';
import { isItsStay } from '../../shared/siteGuest';
import { LONGEST_STAY, mayBeGuest } from '../../shared/siteStays';
import { stayMoney } from '../../shared/stayMoney';

/** Agents offered while one is typed: as many as a person looks through. */
const MOST_AGENTS = 60;

/** Every agent named before, each once, A to Z: one row is read for each name. */
export async function agentNames(ctx: QueryCtx): Promise<string[]> {
	const names = new Map<string, string>();
	let last = '';
	while (names.size < MOST_AGENTS && readBudget(ctx).range()) {
		const next = await ctx.db.query('bookings').withIndex('by_agentName', q => q.gt('agentName', last)).first();
		if (!next?.agentName) break;
		last = next.agentName;
		if (!names.has(last.toLowerCase())) names.set(last.toLowerCase(), last);
	}
	return [...names.values()].sort((a, b) => a.localeCompare(b, 'en'));
}

/** Where a booking was made: what staff said, else what its own record says for certain. Null for "Not noted". */
export function madeThrough({ bookedThrough, source }: Pick<Doc<'bookings'>, 'bookedThrough' | 'source'>): BookedThrough | null {
	if (bookedThrough) return bookedThrough;
	return source === 'web' ? 'direct' : source === 'line' || source === 'whatsapp' ? source : null;
}

export type WayRow = { through: BookedThrough | null; agent?: string; stays: number; nights: number; received: number };

/**
 * Stays arriving from `from` to `to` (both included), by where they were booked: how many, their nights, and what was
 * received for them less refunds. Only baht is added up; `otherMoney` counts the stays paid in another currency.
 * Another site's guest nobody has named yet counts for that site, once.
 */
export async function staysByWay(ctx: QueryCtx, { from, to, propertyId }: { from: string; to: string; propertyId?: Id<'properties'> }, { agents }: { agents: boolean }): Promise<{ rows: WayRow[]; otherMoney: number }> {
	const rows = new Map<string, WayRow>();
	const add = (through: BookedThrough | null, agent: string | undefined, nights: number, received: number) => {
		if (!agents) agent = undefined;
		const key = `${through ?? ''} ${agent?.toLowerCase() ?? ''}`, row = rows.get(key) ?? { through, ...(agent ? { agent } : {}), stays: 0, nights: 0, received: 0 };
		rows.set(key, { ...row, stays: row.stays + 1, nights: row.nights + nights, received: row.received + received });
	};
	const all = (await Promise.all((['confirmed', 'completed'] as const).map(status => readRangeWithinBudget(ctx,
		ctx.db.query('bookings').withIndex('by_status_checkIn', q => q.eq('status', status).gte('checkIn', from).lte('checkIn', to)))))).flat();
	const arriving = propertyId ? all.filter(booking => booking.propertyId === propertyId) : all;
	let otherMoney = 0;
	for (const booking of arriving) {
		const money = stayMoney(booking), baht = money.currency === 'THB';
		if (!baht && money.net > 0) otherMoney++;
		add(madeThrough(booking), booking.agentName, booking.nights, baht ? money.net : 0);
	}
	const villas = propertyId ? [propertyId] : (await readRangeWithinBudget(ctx, ctx.db.query('properties'))).map(villa => villa._id);
	for (const villa of villas) {
		const listed = await readRangeWithinBudget(ctx, ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', villa).gt('end', from).lte('end', addDays(to, LONGEST_STAY))));
		for (const stay of listed) {
			if (stay.goneAt || stay.open || stay.start < from || stay.start > to || !mayBeGuest(stay.site, stay)) continue;
			// Counted with its booking, also once that moved to another villa.
			const named = all.some(booking => isItsStay(booking.siteStay, stay));
			const nights = nightsBetween(stay.start, stay.end) - (stay.ours ?? []).reduce((sum, range) => sum + nightsBetween(range.start, range.end), 0);
			if (!named && nights > 0) add(throughSite(stay.site) ?? null, undefined, nights, 0);
		}
	}
	return { rows: [...rows.values()], otherMoney };
}
