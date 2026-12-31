import { addDays, isIsoDate, nightsBetween, stayDates } from './dates';
import { blocksNewBookings } from './overlap';

/** What became of a villa's nights. `sellable`: those that could be sold; blocked ones could not, so they count as neither. */
export type NightCount = { sold: number; sellable: number; blocked: number };
type Range = { start: string; end: string };
/** One night another site closed; `closed`: that site says itself it is no guest. */
export type ImportedNight = { date: string; closed?: boolean };

/**
 * Nights sold out of the nights that could be sold in [from, to), for one villa. A night is sold when a confirmed stay
 * or another site's guest has it, once, however many say so. One only held, or whose hold ran out, is not sold yet.
 */
export function occupancy({ from, to, stays, blocks, imported }: {
	from: string; to: string;
	stays: readonly (Range & { status: string })[]; blocks: readonly Range[]; imported: readonly ImportedNight[];
}): NightCount {
	const shown = new Set(stayDates(from, to)), sold = new Set<string>(), blocked = new Set<string>();
	const add = (nights: Set<string>, start: string, end: string) => {
		for (const night of stayDates(start < from ? from : start, end > to ? to : end)) nights.add(night);
	};
	for (const stay of stays) if (blocksNewBookings(stay)) add(sold, stay.start, stay.end);
	for (const { date, closed } of imported) if (shown.has(date)) (closed ? blocked : sold).add(date);
	for (const block of blocks) add(blocked, block.start, block.end);
	for (const night of sold) blocked.delete(night);
	return { sold: sold.size, sellable: shown.size - blocked.size, blocked: blocked.size };
}

export const addNights = (counts: readonly NightCount[]): NightCount => counts.reduce<NightCount>(
	(sum, one) => ({ sold: sum.sold + one.sold, sellable: sum.sellable + one.sellable, blocked: sum.blocked + one.blocked }), { sold: 0, sellable: 0, blocked: 0 });

/** As many nights from the same date a year earlier; 29 February has 28 February beside it. */
export function yearBefore({ from, to }: { from: string; to: string }) {
	const same = `${String(Number(from.slice(0, 4)) - 1).padStart(4, '0')}${from.slice(4)}`;
	const start = isIsoDate(same) ? same : addDays(from, -366);
	return { from: start, to: addDays(start, nightsBetween(from, to)) };
}
