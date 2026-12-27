import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { GuideId } from "convex/shared/guides";
import { ADMIN_STOCK_PAGES, adminStockPath, type AdminStockPage } from "@/components/admin/admin-routes";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { BranchChoices } from "@/components/admin/branch/BranchScreens";
import { HowTo } from "@/components/admin/how-to/HowTo";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { OpenHoldBadge } from "./open-hold-count";
import { StockModeChip } from "./StockModeChip";
import { StockGoLiveEntry } from "./StockGoLiveEntry";
import { StockKeyGuard } from "./scan/StockKeyGuard";
import { cameraScanFormats } from "./scan/camera-support";
import { useScanTarget } from "./scan/use-scan-target";
import { setBarcodeQuantityLine } from "./stock-format";
import { useSelectedLayoutSegment } from "@/platform/navigation";

/** The Stock pages as links; on phones "Transfers & Lots" reads "Lots" (its full name stays for screen readers). */
const STOCK_SECTIONS = ADMIN_STOCK_PAGES.map(({ id, label }) => ({
  value: id,
  href: adminStockPath(id),
  label: id === "expansion"
    ? <><span className="max-sm:sr-only sm:mr-1">Transfers &amp; </span>Lots</>
    : id === "purchasing" ? <>{label}<OpenHoldBadge compact /></> : label,
}));

/** Each page's guide. The type only: the guides themselves arrive when somebody presses How to. */
const STOCK_GUIDES: Record<AdminStockPage, GuideId> = {
  balances: "stock.write_off",
  counts: "stock.count",
  activity: "stock.trace_change",
  valuation: "stock.set_cost",
  products: "stock.add_product",
  purchasing: "stock.receive_delivery",
  expansion: "stock.send_transfer",
};

/** The local links are visible wherever the sidebar does not already show Stock pages. */
export function StockSectionShell({ children }: { children: ReactNode }) {
  const segment = useSelectedLayoutSegment("/admin/stock");
  const { current: branch, branches } = useAdminBranch();
  // No guide on an address that is not one of these pages.
  const guide: GuideId | undefined = STOCK_GUIDES[segment as AdminStockPage];
  // The quantity rule is shared and has no language of its own.
  const looksLikeBarcode = useTranslations("Commerce.stock.scan")("looksLikeBarcode");
  useLayoutEffect(() => setBarcodeQuantityLine(looksLikeBarcode), [looksLikeBarcode]);
  // Listens on every Stock page, so a scan into a number box is taken out even where nothing looks codes up.
  useScanTarget({});
  // Asked early, so a camera button doesn't turn up late in a sheet's Tab order.
  useEffect(() => { void cameraScanFormats(); }, []);

  return (
    <StockKeyGuard>
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="xl:group-has-[[data-stock-pages]]/sidebar-wrapper:hidden">
        <div className="mx-auto w-full max-w-7xl px-4 pt-2 sm:px-6">
          {/* One row that scrolls sideways on phones, with an edge fade and More pages: seven pages don't fit, and a
              second row would push the page down. Links stay 44 px tall with any pointer; each item is positioned so
              the row clips the absolute sr-only "Transfers &" instead of widening the page. */}
          <SegmentedTabs as="nav" label="Stock pages" tabs={STOCK_SECTIONS} value={segment} className="[&>li]:relative [&_a]:min-h-11 [&_a]:min-w-11" />
        </div>
      </div>

      {!branch ? (
        <section aria-labelledby="stock-choose-branch" className="mx-auto grid w-full max-w-7xl gap-2 px-4 py-5 sm:px-6">
          <h2 id="stock-choose-branch" className="text-lg font-semibold">Select a working branch</h2>
          {branches.length ? <div className="max-w-md"><BranchChoices /></div> : (
            <p className="text-sm text-muted-foreground">Ask a company owner to assign you a branch to use Stock.</p>
          )}
        </section>
      ) : (
        <div className="mx-auto w-full max-w-7xl flex-1 px-4 pt-3 pb-5 sm:px-6 sm:pt-5">
          <div className="mb-3 flex flex-wrap items-center gap-2 empty:hidden">
            {/* The chip sits outside each page's own error screen: if it fails, it goes, not the page. */}
            <InlineErrorBoundary message="" resetKey={branch.id} renderFallback={() => null}>
              <StockModeChip />
            </InlineErrorBoundary>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2 empty:hidden">
              <StockGoLiveEntry />
              {guide ? <HowTo key={guide} guide={guide} /> : null}
            </div>
          </div>
          {children}
        </div>
      )}
    </div>
    </StockKeyGuard>
  );
}
