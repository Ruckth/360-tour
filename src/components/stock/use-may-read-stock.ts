import type { Id } from "convex/_generated/dataModel";
import { useStaffAccess } from "@/components/admin/staff-access";

/**
 * Whether this person may read stock at a branch, known before `stock.access` answers: their account already names
 * the branches they hold a stock role at (the same rule as `access.read`), so a page can ask for its list alongside
 * `access` instead of after it. A hint about what to ask for, never permission: every read checks the role itself.
 * Without the hint the page waits for `access`, as it always did.
 */
export function useMayReadStock(branchId: Id<"branches"> | undefined, access: { read: boolean } | undefined) {
  const { stockBranchIds } = useStaffAccess();
  return access ? access.read : Boolean(branchId && stockBranchIds?.includes(branchId));
}
