import { percentageOf } from './money';

export type PriceQuote = {
	pricePerNight: number;
	nights: number;
	subtotal: number;
	discountPercent: number;
	discountAmount: number;
	directTotal: number;
	currency: string;
};

export function calculateDirectQuote(
	property: { pricePerNight: number; directDiscountPercent: number; currency: string },
	nights: number
): PriceQuote {
	// Empty/reversed date input shows a zero-night quote in the browser.
	nights = Math.max(0, nights);
	const subtotal = property.pricePerNight * nights;
	const discountPercent = property.directDiscountPercent;
	const discountAmount = percentageOf(subtotal, discountPercent);
	const directTotal = subtotal - discountAmount;

	return {
		pricePerNight: property.pricePerNight,
		nights,
		subtotal,
		discountPercent,
		discountAmount,
		directTotal,
		currency: property.currency
	};
}

/** The one price every page and the till show for a villa: the direct price, with the full one to strike through only when it is higher. */
export function shownPrice(property: Parameters<typeof calculateDirectQuote>[0], nights = 1): { price: number; fullPrice?: number } {
	const { directTotal, subtotal, discountAmount } = calculateDirectQuote(property, nights);
	return { price: directTotal, ...(discountAmount > 0 ? { fullPrice: subtotal } : {}) };
}

/** Nights priced together: what they cost at the nightly rate, and the discount taken off them. */
export type NightPrice = { nights: number; subtotal: number; discount: number };

type PricedStay = { nights: number; subtotal: number; total: number; nightPrices?: readonly NightPrice[] };

/** `discount` spread over the groups by what each costs, so they always add up to it. */
export function spreadDiscount(groups: readonly NightPrice[], discount: number): NightPrice[] {
	let before = 0, given = 0;
	const subtotal = groups.reduce((sum, group) => sum + group.subtotal, 0);
	return groups.map(group => {
		before += group.subtotal;
		const upTo = subtotal > 0 ? Math.round(discount * (before / subtotal)) : 0;
		const share = upTo - given;
		given = upTo;
		return { nights: group.nights, subtotal: group.subtotal, discount: share };
	});
}

/** The stay's nights in the groups they were priced in; one group when they were never priced apart. */
export function bookedNights(stay: PricedStay): NightPrice[] {
	const discount = stay.subtotal - stay.total;
	const saved = stay.nightPrices ?? [];
	// Any later change of price or nights that didn't write its own groups makes the saved ones old.
	const fits = saved.length > 0 && saved.reduce((sum, group) => sum + group.nights, 0) === stay.nights
		&& saved.reduce((sum, group) => sum + group.subtotal, 0) === stay.subtotal;
	if (!fits) return [{ nights: stay.nights, subtotal: stay.subtotal, discount }];
	return saved.reduce((sum, group) => sum + group.discount, 0) === discount ? [...saved] : spreadDiscount(saved, discount);
}

/**
 * The price of a stay in the same villa for `nights` nights: nights already booked keep their price,
 * whatever dates they move to, and only the nights on top of them take today's. A shorter stay gives
 * back the nights added last, so taking an extra night off again leaves the price as it was.
 */
export function keepBookedNights(stay: PricedStay, property: Parameters<typeof calculateDirectQuote>[0], nights: number) {
	const groups: NightPrice[] = [];
	let left = nights;
	for (const group of bookedNights(stay)) {
		if (left <= 0) break;
		const kept = Math.min(left, group.nights);
		groups.push(kept === group.nights ? group : {
			nights: kept, subtotal: Math.round(group.subtotal * kept / group.nights), discount: Math.round(group.discount * kept / group.nights),
		});
		left -= kept;
	}
	const added = Math.max(0, left);
	if (added > 0) {
		const quote = calculateDirectQuote(property, added);
		groups.push({ nights: added, subtotal: quote.subtotal, discount: quote.discountAmount });
	}
	return { groups, added, subtotal: groups.reduce((sum, group) => sum + group.subtotal, 0), discount: groups.reduce((sum, group) => sum + group.discount, 0) };
}

export function maxSavings(directTotal: number, otaTotals: number[]): number {
	if (otaTotals.length === 0) return 0;
	return Math.max(...otaTotals) - directTotal;
}
