/** Most extra guests staff may allow above a villa's maximum (babies, an extra bed). */
export const MAX_DESK_EXTRA_GUESTS = 20;

type CapacityFields = { maxGuests: number; deskExtraGuests?: number };

/** Extra guests only staff bookings may add; unset or invalid stored values (outside 0–20, fractions) count as none. */
function deskExtraGuests(property: CapacityFields): number {
	const extra = property.deskExtraGuests ?? 0;
	return Number.isInteger(extra) && extra > 0 && extra <= MAX_DESK_EXTRA_GUESTS ? extra : 0;
}

/**
 * The most guests a booking may hold. The website and chat stay at `maxGuests`;
 * staff bookings (admin create, edit and quotes) may add the villa's desk allowance.
 */
export function capacityFor(property: CapacityFields, { staff }: { staff: boolean }): number {
	return property.maxGuests + (staff ? deskExtraGuests(property) : 0);
}

/** "4" or "4 + 1 extra" for the staff guest-count label. */
export function staffCapacityLabel(property: CapacityFields): string {
	const extra = deskExtraGuests(property);
	return extra ? `${property.maxGuests} + ${extra} extra` : String(property.maxGuests);
}

/** Refusal text for a guest count above the capacity that applies. */
export function capacityRefusal(property: CapacityFields, { staff }: { staff: boolean }): string {
	const extra = staff ? deskExtraGuests(property) : 0;
	return extra
		? `Guest count exceeds max capacity (${property.maxGuests} + ${extra} extra staff can add = ${capacityFor(property, { staff })})`
		: `Guest count exceeds max capacity (${property.maxGuests})`;
}
