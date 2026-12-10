import { useQueries } from "convex/react";
import { makeUseQueryWithStatus } from "convex-helpers/react";

/**
 * `useQuery` that hands a failed read back instead of throwing it: `{ status, data, error }`, where
 * `status` is "pending" while loading or skipped ("skip"). Args are compared by value, so an inline
 * args object is fine. For several reads at once, use `useQueries` with a stable request object.
 */
type UseQueryStatus = ReturnType<typeof makeUseQueryWithStatus>;
let hook: UseQueryStatus | undefined;
// Built on first call, so a module that imports this still loads under a `convex/react` mock without `useQueries`.
export const useQueryStatus: UseQueryStatus = (query, ...args) => (hook ??= makeUseQueryWithStatus(useQueries))(query, ...args);
