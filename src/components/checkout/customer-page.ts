import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { Customer, CustomerPage } from "./backend";

const NOTHING_TO_LOAD: CustomerPage<Customer> = { results: [], status: "Exhausted", loadMore: () => {} };

/**
 * Customers matching a name, phone or email, 20 per page (pos.customers.browseCustomers). Cashiers
 * may only search active customers by at least two characters, so nothing loads for them otherwise.
 */
export function useCustomerPage(query: string, archived: boolean): CustomerPage<Customer> {
  const skip = useStaffAccess().role === "cashier" && (archived || query.trim().length < 2);
  const page = usePaginatedQuery(api.pos.customers.browseCustomers, skip ? "skip" : { query: query.trim(), archived }, { initialNumItems: 20 });
  return skip ? NOTHING_TO_LOAD : page;
}
