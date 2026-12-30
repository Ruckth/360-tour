import { createContext, useContext } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerLens } from "convex/shared/customerLens";
import { useMyPermissions } from "@/components/admin/customer-visit/use-my-permissions";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useResortBusinessDate } from "@/shared/format/dates";
import { moneyText } from "./customer-transactions";
import type { ProfileTab } from "./customer-ui";
import { useKeptQuery } from "@/shared/convex/kept-queries";

/** The visit page's Profile tab keeps to some of the profile's tabs; its Money tab holds the rest. Null elsewhere. */
export const ProfileTabsOnly = createContext<readonly ProfileTab[] | null>(null);

/**
 * What the profile's strip, alert lines and tab counts read, once for the page or the quick view.
 * Every read is asked for only when the lens shows it, with the switch the server asks for: one refused
 * read would take the whole profile down.
 * `undefined` is loading (or not asked for); the lens decides what is drawn at all.
 */
export function useProfileData(customerId: Id<"customers">, lens: CustomerLens | null, enabled: boolean) {
  const today = useResortBusinessDate();
  const on = enabled && lens !== null;
  const value = useKeptQuery(api.pos.customerValue.customerValue, on && lens.money ? { customerId, today } : "skip");
  const unpaid = useKeptQuery(api.pos.customerHistory.customerUnpaid, on && (lens.due || lens.money) ? { customerId, today } : "skip");
  const balances = useKeptQuery(api.pos.customerHistory.customerBalances, on && lens.due ? { customerId, today } : "skip");
  const chase = useKeptQuery(api.pos.customerFollowUps.customerChase, on && lens.queues ? { customerId, today } : "skip");
  const toPay = useToPay(customerId, on, today);
  return { today, value, unpaid, balances, chase, toPay };
}
/**
 * What they still owe, on the visit page only, so it says the same as the Money tab (pos/customerMoney.unpaid):
 * bills, stays and visits. `undefined`: not the visit page, where the profile keeps its own open bills.
 * Null: no figure, without `money` or until it is there.
 */
function useToPay(customerId: Id<"customers">, on: boolean, today: string) {
  const visitPage = useContext(ProfileTabsOnly) !== null;
  const money = useMyPermissions().includes("money") && on && visitPage;
  const { data } = useQueryStatus(api.pos.customerMoney.unpaid, money ? { customerId, today } : "skip");
  if (!visitPage) return undefined;
  if (!money || !data) return null;
  if (data.totals.length) return { owed: true, value: `${data.mayBeMore ? "At least " : ""}${data.totals.map((total) => moneyText(total.amount, total.currency)).join(" + ")}` };
  const something = data.mayBeMore || data.items.length > 0 || data.bills.length > 0 || data.otherBills.length > 0;
  return { owed: something, value: something ? "To check" : "Nothing" };
}
export type ProfileData = ReturnType<typeof useProfileData>;
