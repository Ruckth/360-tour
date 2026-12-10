import { api } from "convex/_generated/api";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { useQueryStatus } from "@/shared/convex/use-query-status";

/** A failed or inaccessible purchasing count must leave navigation and POS approvals usable. */
export function useOpenHoldLabel() {
  const { current } = useAdminBranch();
  const branchId = current?.id;
  const { data: holds } = useQueryStatus(api.commerce.purchasing.openHoldCount, branchId ? { branchId } : "skip");
  if (!holds || !(holds.count > 0)) return null;
  return `${holds.count}${holds.capped ? "+" : ""} open ${holds.count === 1 && !holds.capped ? "hold" : "holds"}`;
}

export function OpenHoldBadge({ compact = false }: { compact?: boolean }) {
  const label = useOpenHoldLabel();
  if (!label) return null;
  return (
    <span title={label} className="ml-1 text-xs font-medium text-gold-text">
      {compact ? <><span aria-hidden>{label.split(" ")[0]}</span><span className="sr-only"> {label}</span></> : label}
    </span>
  );
}
