import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import type { VisitData } from "../../types";

export type PastVisit = FunctionReturnType<typeof api.visits.care.history>["visits"][number];

/** The visits before this one with the same activity, newest first; for a past visit, itself too. Undefined while loading. */
export function useEarlier(visit: Pick<VisitData, "key" | "activityKey" | "today">, customerId: Id<"customers"> | null, permissions: readonly CustomerPermission[]) {
  const allowed = permissions.includes("care") || permissions.includes("treat");
  return useQuery(api.visits.care.history, customerId && allowed ? { customerId, activityKey: visit.activityKey, before: visit.today ? visit.key : undefined, limit: 20 } : "skip");
}

/** What was last marked, chosen and written. Each may come from a different visit. */
export function lastOf(visits: readonly PastVisit[]) {
  return {
    map: visits.find((item) => item.map?.mapped),
    note: visits.find((item) => item.note),
    pressure: visits.find((item) => item.map?.pressure)?.map?.pressure ?? null,
    scent: visits.find((item) => item.map?.scent)?.map?.scent ?? null,
  };
}
