import { api } from "convex/_generated/api";
import type { CustomerLens } from "convex/shared/customerLens";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";

/**
 * Which parts of a customer the signed-in person may see (pos.customers.customerLens, the same lens
 * the server checks). `lens` is null while it loads or if the read failed: show nothing it gates.
 */
export function useCustomerLens(): { lens: CustomerLens | null; status: "pending" | "success" | "error" } {
  const { data, status } = useKeptQueryStatus(api.pos.customers.customerLens, {});
  return { lens: data ?? null, status };
}
