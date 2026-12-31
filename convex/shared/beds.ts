import type { Range } from './schedule';
import { resortTime24 } from './time';

/**
 * Beds. A massage uses one from its start until its turnaround is over (`blockedUntil`), unless its service
 * is marked as not using one. This file is the only place that counts them: for the calendar, the times
 * offered and the save.
 */

/** What happens when a place needs more beds than there are. */
export const WHEN_BEDS_FULL = ['warn', 'warn_hide_online', 'never'] as const;
export type WhenBedsFull = (typeof WHEN_BEDS_FULL)[number];

/** `have` 0: nobody set the number of beds, so none are counted. */
export type BedRule = { have: number; whenFull: WhenBedsFull };

/** Beds in use between two moments. Steps never overlap and are in time order. */
export type BedStep = { from: number; to: number; count: number };

/** More beds are needed than there are: how many at the worst moment, and the stretch around it. */
export type BedsShort = { needed: number; have: number; from: number; to: number };

/** A service uses a bed unless somebody switched that off. */
export type BedUser = { usesBed?: boolean };
export const usesBed = (service: BedUser) => service.usesBed !== false;

/** How many beds are in use when: one per range, none where no range is. */
export function bedSteps(ranges: readonly Range[]): BedStep[] {
	const change = new Map<number, number>();
	for (const [from, to] of ranges) {
		if (to <= from) continue;
		change.set(from, (change.get(from) ?? 0) + 1);
		change.set(to, (change.get(to) ?? 0) - 1);
	}
	const steps: BedStep[] = [];
	let count = 0;
	let since = 0;
	for (const [at, by] of [...change].sort((a, b) => a[0] - b[0])) {
		if (!by) continue;
		if (count) steps.push({ from: since, to: at, count });
		count += by;
		since = at;
	}
	return steps;
}

/** The most beds in use at any moment between these two. */
export const bedsWithin = (inUse: readonly BedStep[], from: number, to: number) =>
	inUse.reduce((most, step) => step.from < to && step.to > from ? Math.max(most, step.count) : most, 0);

/**
 * Whether `wanted` (one range per massage that uses a bed) needs more beds than there are, next to those
 * `inUse` by everybody else. `held` is what the same bookings use already, when they are moved or changed:
 * a moment they held before is no worse for it, so only added beds are measured.
 */
export function bedsShort(have: number, inUse: readonly BedStep[], wanted: readonly Range[], held: readonly Range[] = []): BedsShort | null {
	if (!have || !wanted.length) return null;
	const edges = [...new Set([...wanted.flat(), ...held.flat(), ...inUse.flatMap(step => [step.from, step.to])])].sort((a, b) => a - b);
	const at = (ranges: readonly Range[], moment: number) => ranges.filter(([from, to]) => from <= moment && moment < to).length;
	const stretches: BedsShort[] = [];
	let open = false;
	for (let i = 0; i + 1 < edges.length; i++) {
		const [from, to] = [edges[i], edges[i + 1]];
		const own = at(wanted, from);
		const needed = own + (inUse.find(step => step.from <= from && from < step.to)?.count ?? 0);
		const short = own > at(held, from) && needed > have;
		const last = stretches[stretches.length - 1];
		if (short && open) stretches[stretches.length - 1] = { ...last, to, needed: Math.max(last.needed, needed) };
		else if (short) stretches.push({ needed, have, from, to });
		open = short;
	}
	return stretches.sort((a, b) => b.needed - a.needed || a.from - b.from)[0] ?? null;
}

/** Whether a place that is short of beds is kept from this person: from everybody with `never`, from guests with `warn_hide_online`. */
export const bedsClosed = (rule: BedRule, guest: boolean) => rule.have > 0 && (rule.whenFull === 'never' || (guest && rule.whenFull === 'warn_hide_online'));

/** The one sentence about it: "3 beds needed, you have 2 (14:00 to 14:30)." */
export const bedsShortText = ({ needed, have, from, to }: BedsShort) => `${needed} beds needed, you have ${have} (${resortTime24(from)} to ${resortTime24(to)}).`;
