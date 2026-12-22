import type { ListResults } from "convex/shared/marketingResults";

// The 30-day list figures are one report read. Links, Campaigns and Coupons share it: one read per
// person, role and range serves all three lists for five minutes, so moving between them doesn't read again.

/** How long one read of the list figures is reused. */
export const LIST_RESULTS_TTL_MS = 5 * 60_000;

type Entry = { at: number; read: Promise<ListResults>; value?: ListResults };
const cache = new Map<string, Entry>();

/** The read for `key`, shared while it is under five minutes old. A failed read is forgotten, so the next visit tries again. */
export function sharedListResults(key: string, read: () => Promise<ListResults>, now = Date.now()): Promise<ListResults> {
  const hit = cache.get(key);
  if (hit && now - hit.at < LIST_RESULTS_TTL_MS) return hit.read;
  const entry: Entry = { at: now, read: read() };
  cache.set(key, entry);
  entry.read.then(
    (value) => {
      entry.value = value;
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  return entry.read;
}

/** Figures already read for `key` and still fresh, so a list can show them on its first render. */
export function cachedListResults(key: string, now = Date.now()): ListResults | undefined {
  const hit = cache.get(key);
  return hit && now - hit.at < LIST_RESULTS_TTL_MS ? hit.value : undefined;
}

/** For tests. */
export function clearListResultsCache() {
  cache.clear();
}
