import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";

/** What opening a comparison answers with at once: what `photosQuery` reads. */
export const FIRST_PHOTOS = { kind: "photo" as const, limit: 100 };

/** The newest photos of one customer, as far as this person may see them. Opened first (useOpenedFiles). */
export const photosQuery = (customerId: Id<"customers">) => ({
  query: api.visits.files.list,
  args: { customerId, kind: FIRST_PHOTOS.kind, bin: false, order: "newest" as const, paginationOpts: { numItems: FIRST_PHOTOS.limit, cursor: null } },
});
