import { api } from "convex/_generated/api";
import { useMemo, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { jobCount, requestsToApproveHref } from "@/components/stock/job-links";
import type { AppHref } from "@/platform/href";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useStaffAccess } from "./staff-access";
import { useStockBranch } from "./use-stock-branch";

/** The same words and number as Today's "requests to approve". */
function RequestsText({ count, more }: { count: number; more: boolean }) {
  const t = useTranslations("Commerce.stock.today");
  return <>{t("requestsToApprove", jobCount({ count, more }))}</>;
}

/**
 * Purchase requests waiting for this approver at the working branch, for the approvals bell; null when there are none.
 * A failed read leaves the bell as it was.
 */
export function useRequestsWaiting(): { href: AppHref; label: ReactNode } | null {
  const access = useStaffAccess();
  const { branch } = useStockBranch();
  const { data } = useQueryStatus(api.commerce.stockToday.requestsWaiting, branch && access.capabilities.approve ? { branchId: branch.id } : "skip");
  const count = data?.count ?? 0;
  const more = data?.more ?? false;
  return useMemo(() => (count ? { href: requestsToApproveHref(), label: <RequestsText count={count} more={more} /> } : null), [count, more]);
}
