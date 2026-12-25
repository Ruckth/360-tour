import { api } from "convex/_generated/api";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useQueryStatus } from "@/shared/convex/use-query-status";

/** The next customer this person can help (visits/day:next), asked again when the resort day turns. */
export function useNextVisit(after?: string) {
  return useQueryStatus(api.visits.day.next, useForToday(after ? { after } : {}));
}
