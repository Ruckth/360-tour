import type { Id } from "convex/_generated/dataModel";
import type { StaffAccessView } from "@/components/admin/admin-access";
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

/**
 * Whether this person reads costs at a branch (canReadStockCost), known before the server says so: the owner, or someone
 * whose only stock branch it is and whose account says they read costs somewhere. A hint, as `useMayReadStock`.
 */
export function useMayReadCosts(branchId: Id<"branches"> | undefined) {
  return mayReadCosts(useStaffAccess(), branchId);
}
export const mayReadCosts = ({ role, capabilities, stockBranchIds }: Pick<StaffAccessView, "role" | "capabilities" | "stockBranchIds">, branchId: Id<"branches"> | undefined) =>
  Boolean(branchId && (role === "owner" || (capabilities.stockCosts && stockBranchIds?.length === 1 && stockBranchIds[0] === branchId)));
