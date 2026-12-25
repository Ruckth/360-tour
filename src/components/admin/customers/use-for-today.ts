import { useStaffAccess } from "@/components/admin/staff-access";
import { useResortBusinessDate } from "@/shared/format/dates";

/**
 * The arguments of a read that depends on who has a visit today, with the resort day they are for:
 *
 *   const profile = useQuery(api.pos.customers.getCustomer, useForToday({ customerId }));
 *
 * Nothing in the database changes at midnight, so a read already on screen would keep yesterday's answer.
 * With the day in its arguments it becomes a new read at Bangkok midnight, and when someone comes back to
 * the tab or wakes the computer: the old names go at once and the server decides again. Every query of the
 * customer pages takes `seenOn` (customerQuery and deskCustomerQuery, convex/auth/model). A page only needs
 * it on the read everything else hangs under. Local state about today's customers takes `useResortBusinessDate`
 * as its key.
 */
export function useForToday<Args extends object>(args: Args): Args & { seenOn: string };
export function useForToday<Args extends object>(args: Args | "skip"): (Args & { seenOn: string }) | "skip";
export function useForToday<Args extends object>(args: Args | "skip") {
  const seenOn = useResortBusinessDate();
  return args === "skip" ? args : { ...args, seenOn };
}

/**
 * useForToday for the hotel's calendars, sheets and histories, where only the guest's phone, email and notes
 * depend on the day, and only for someone with their own list. For everyone else the read stays the one it
 * was, so nothing loads again at midnight under an open form.
 */
export function useForReach<Args extends object>(args: Args): Args & { seenOn?: string };
export function useForReach<Args extends object>(args: Args | "skip"): (Args & { seenOn?: string }) | "skip";
export function useForReach<Args extends object>(args: Args | "skip") {
  const dated = useForToday(args);
  return useStaffAccess().ownList ? dated : args;
}
