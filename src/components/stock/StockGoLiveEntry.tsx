import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { lazySheet } from "@/components/admin/lazy-sheet";
import { useStaffAccess } from "@/components/admin/staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";

const GoLiveSheet = lazySheet(() => import("./StockGoLive").then((m) => m.StockGoLiveSheet));
const preload = { onPointerEnter: GoLiveSheet.preload, onFocus: GoLiveSheet.preload, onTouchStart: GoLiveSheet.preload };

/**
 * The owner's go-live entry in the Stock header: "Set up stock selling" until stock selling is live,
 * then a plain "Setup tips" link. Neither waits on the checks, which load only while the sheet is open:
 * the button shows while access loads and if its read fails.
 */
export function StockGoLiveEntry() {
  const { capabilities } = useStaffAccess();
  const g = useTranslations("Commerce.stock.goLive");
  const [open, setOpen] = useState(false);
  if (!capabilities.manageTeam) return null;
  const setupButton = <Button type="button" size="sm" {...preload} onClick={() => setOpen(true)}>{g("open")}</Button>;
  return (
    <>
      <InlineErrorBoundary message="" renderFallback={() => setupButton}>
        <GoLiveEntryState setupButton={setupButton} onOpen={() => setOpen(true)} />
      </InlineErrorBoundary>
      {open ? <GoLiveSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function GoLiveEntryState({ setupButton, onOpen }: { setupButton: ReactNode; onOpen: () => void }) {
  const { current: branch } = useAdminBranch();
  const g = useTranslations("Commerce.stock.goLive");
  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  if (!access?.stockGoLive) return setupButton;
  return <Button type="button" variant="ghost" size="sm" {...preload} onClick={onOpen}>{g("setupTips")}</Button>;
}
