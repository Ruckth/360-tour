import { useAdminBranch } from "./branch/branch-context";
import { useStaffAccess } from "./staff-access";

/**
 * The working branch of someone who may hold a stock role (owner, manager, or a cashier with a stock grant), else
 * null, so nobody else sends a stock read. The server checks the branch role on every one of them.
 */
export function useStockBranch() {
  const access = useStaffAccess();
  const { current } = useAdminBranch();
  const eligible = access.capabilities.operations || access.capabilities.stock === true;
  return { branch: eligible ? current : null, email: access.email ?? "" };
}
