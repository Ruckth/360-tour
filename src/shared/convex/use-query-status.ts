import { useQueries } from "convex/react";
import { makeUseQueryWithStatus } from "convex-helpers/react";

/**
 * `useQuery` that hands a failed read back instead of throwing it: `{ status, data, error }`, where
 * `status` is "pending" while loading or skipped ("skip"). Args are compared by value, so an inline
 * args object is fine. For several reads at once, use `useQueries` with a stable request object.
 */
export const useQueryStatus = makeUseQueryWithStatus(useQueries);
