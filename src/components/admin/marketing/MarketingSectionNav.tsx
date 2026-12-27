import { useSelectedLayoutSegment } from "@/platform/navigation";
import type { ReactNode } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { HowTo } from "../how-to/HowTo";
import { useMarketingAccess } from "./MarketingAccess";
import { CountBadge, useNeedsDecision } from "./affiliates/ReviewCountBadge";
import { ADMIN_MARKETING_PAGES, adminMarketingPath } from "../admin-routes";

const AFFILIATES_REVIEW = "/admin/marketing/affiliates?tab=review";

/**
 * The Marketing pages as an underlined row of links (same look as the staff section tabs),
 * so phones, where the sidebar is behind Menu, can switch between them. When they don't fit,
 * the row scrolls with an edge fade and a More pages button, and the current page stays in view.
 * Affiliates carries the count of referrals waiting for a decision, for staff who decide them.
 */
export function MarketingSectionNav({ children }: { children: ReactNode }) {
  const access = useMarketingAccess();
  const segment = useSelectedLayoutSegment("/admin/marketing");
  // Referrals waiting for a decision, for the staff who decide them.
  const decisions = useNeedsDecision(access.capabilities.reviewCredits);
  // Access moved to Settings › Team; its old address redirects there.
  const sections = ADMIN_MARKETING_PAGES
    .filter(({ id }) => id !== "access" && (id !== "profitability" || access.capabilities.spend) && (access.capabilities.sales || id !== "dashboard" && id !== "affiliates"))
    .map(({ id, label }) => ({
      value: id,
      label: id === "affiliates" && decisions ? <>{label}<CountBadge count={decisions.count} more={decisions.more} /></> : label,
      // With referrals to decide, Affiliates opens on Review, at the first one.
      href: id === "affiliates" && decisions ? AFFILIATES_REVIEW : adminMarketingPath(id),
    }));
  return (
    <>
      <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6">
        <SegmentedTabs as="nav" label="Marketing pages" tabs={sections} value={segment} />
        <div className="flex justify-end pt-2 empty:hidden">{segment ? <HowTo page={`/admin/marketing/${segment}`} /> : null}</div>
      </div>
      {children}
    </>
  );
}
