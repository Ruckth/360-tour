import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { useResortBusinessDate } from "@/shared/format/dates";

/** Who waits for a place, from today on. `asked`: somebody opened the menu or the list; the calendar itself doesn't ask for it. */
export function useWaitingList(asked: boolean) {
  const today = useResortBusinessDate();
  return useQuery(api.services.waiting.waitingList, useForReach(asked ? { today } : "skip"));
}
/** "3 waiting". */
export const waitingWords = (count: number) => count ? `${count} waiting` : "Nobody is waiting";
