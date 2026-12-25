import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { BrowsedCustomer, CustomerPage } from "./types";

const NOTHING_TO_LOAD: CustomerPage<BrowsedCustomer> = { results: [], status: "Exhausted", loadMore: () => {} };

/**
 * Customers matching a name, phone or email, 20 per page (pos.customers.browseCustomers). Cashiers
 * may only search active customers by at least two characters, so nothing loads for them otherwise,
 * and see a phone-ending search ("4821") with masked contacts.
 */
export function useCustomerPage(query: string, archived: boolean): CustomerPage<BrowsedCustomer> {
  const skip = useStaffAccess().role === "cashier" && (archived || query.trim().length < 2);
  const page = usePaginatedQuery(api.pos.customers.browseCustomers, useForToday(skip ? "skip" : { query: query.trim(), archived }), { initialNumItems: 20 });
  return skip ? NOTHING_TO_LOAD : page;
}
