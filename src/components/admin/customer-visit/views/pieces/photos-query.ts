import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";

/** The newest photos of one customer, as far as this person may see them. Opened first (useOpenedFiles). */
export const photosQuery = (customerId: Id<"customers">) => ({
  query: api.visits.files.list,
  args: { customerId, kind: "photo" as const, bin: false, order: "newest" as const, paginationOpts: { numItems: 100, cursor: null } },
});
