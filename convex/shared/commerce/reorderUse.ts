/** Suggested reorder points: what an item's real use says its point should be. A person still accepts each one. */

/** How far back use is read. */
export const USE_DAYS = 30;
/** Use the point should cover while more is ordered and delivered. Delivery times aren't recorded, so it is the same for every item. */
export const COVER_DAYS = 14;
/** With less history than this, one busy day would read as a habit. */
const MIN_DAYS = 7;

/**
 * Units used (sold or taken for services and rooms, less what came back) over `days` days. `busy`: it moves so often
 * that only its newest movements were read, so `days` is short although the item isn't new.
 */
export type ItemUse = { used: number; days: number; busy?: true };

/** The point that covers two weeks of use at the item's own pace, or null when its history says nothing yet. */
export function suggestReorderPoint({ used, days, busy }: ItemUse): number | null {
  return (busy || days >= MIN_DAYS) && used > 0 ? Math.ceil(used / days * COVER_DAYS) : null;
}

/** A point that is missing while the item is used, or under half or over twice what its use suggests. */
export function reorderPointFarOff(point: number | undefined, use: ItemUse) {
  const suggested = suggestReorderPoint(use);
  if (suggested === null) return false;
  return point === undefined || point * 2 < suggested || point > suggested * 2;
}
