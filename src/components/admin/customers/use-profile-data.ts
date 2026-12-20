import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerLens } from "convex/shared/customerLens";
import { useResortBusinessDate } from "@/shared/format/dates";

/**
 * What the profile's strip, alert lines and tab counts read, once for the page or the quick view.
 * Every read is asked for only when the lens shows it, so a viewer without money never fetches money.
 * `undefined` is loading (or not asked for); the lens decides what is drawn at all.
 */
export function useProfileData(customerId: Id<"customers">, lens: CustomerLens | null, enabled: boolean) {
  const today = useResortBusinessDate();
  const on = enabled && lens !== null;
  const money = useQuery(api.pos.customers.customerMoney, on && lens.money ? { customerId } : "skip");
  const value = useQuery(api.pos.customerValue.customerValue, on && lens.directory ? { customerId, today } : "skip");
  const unpaid = useQuery(api.pos.customerHistory.customerUnpaid, on && (lens.due || lens.money) ? { customerId, today } : "skip");
  const balances = useQuery(api.pos.customerHistory.customerBalances, on && lens.due ? { customerId, today } : "skip");
  const chase = useQuery(api.pos.customerFollowUps.customerChase, on && lens.due ? { customerId, today } : "skip");
  return { today, money, value, unpaid, balances, chase };
}
export type ProfileData = ReturnType<typeof useProfileData>;
