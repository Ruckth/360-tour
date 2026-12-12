import { useSelectedLayoutSegment } from "@/platform/navigation";
import type { ReactNode } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { useMarketingAccess } from "./MarketingAccess";
import { ADMIN_MARKETING_PAGES, adminMarketingPath } from "../admin-routes";

/**
 * The Marketing pages as an underlined row of links (same look as the staff section tabs),
 * so phones, where the sidebar is behind Menu, can switch between them. When they don't fit,
 * the row scrolls with an edge fade and a More pages button, and the current page stays in view.
 */
export function MarketingSectionNav({ children }: { children: ReactNode }) {
  const access = useMarketingAccess();
  const segment = useSelectedLayoutSegment("/admin/marketing");
  // Access moved to Settings › Team; its old address redirects there.
  const sections = ADMIN_MARKETING_PAGES
    .filter(({ id }) => id !== "access" && (id !== "profitability" || access.capabilities.spend))
    .map(({ id, label }) => ({ value: id, label, href: adminMarketingPath(id) }));
  return (
    <>
      <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6">
        <SegmentedTabs as="nav" label="Marketing pages" tabs={sections} value={segment} />
      </div>
      {children}
    </>
  );
}
