import type { ReactNode } from "react";
import { ADMIN_STAFF_TABS, ADMIN_STAFF_TAB_LABELS, adminStaffTabPath, type AdminStaffTab } from "@/components/admin/admin-routes";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useStaffAccess } from "@/components/admin/staff-access";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { DISCARD_CHANGES, hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { cn } from "@/lib/utils";
import { useRouter, useSelectedLayoutSegment } from "@/platform/navigation";

// Its own module, so the /admin/staff layout loads the tab strip and no tab's screen.
const TABS = ADMIN_STAFF_TABS.map((tab) => ({ value: tab, label: ADMIN_STAFF_TAB_LABELS[tab], href: adminStaffTabPath(tab) }));
// Pay shows only to the owner while staff pay is switched on.
const TABS_WITHOUT_PAY = TABS.filter((tab) => tab.value !== "pay");

/**
 * The Staff bookings tab strip and panel. It lives in the staff layout, so it stays mounted
 * (and keeps keyboard focus) while each tab is its own route.
 */
export function AdminStaffTabs({ children }: { children: ReactNode }) {
  const router = useRouter();
  const segment = useSelectedLayoutSegment("/admin/staff");
  const confirm = useConfirm();
  const tabs = useStaffAccess().capabilities.staffPay ? TABS : TABS_WITHOUT_PAY;
  // The selected tab is always one on the strip (a hidden Pay selects none, so the first stays
  // focusable); a staff profile sits under Therapists.
  const tab = tabs.find(({ value }) => value === (segment === "profile" ? "staff" : segment))?.value ?? null;

  async function openTab(key: AdminStaffTab) {
    // From a profile, Therapists still opens the list.
    if (key === segment) return;
    if (hasDirtyUnsavedGuard()) {
      const discard = await confirm({
        ...DISCARD_CHANGES,
        // The programmatic dialog has no trigger. Restore focus after its trap closes.
        returnFocusTo: () => document.getElementById(`staff-tab-${key}`),
      });
      if (!discard) return;
    } else {
      document.getElementById(`staff-tab-${key}`)?.focus();
    }
    // Asked above, with focus kept on the tabs, so the leave guard doesn't ask again.
    router.push(adminStaffTabPath(key), { ignoreBlocker: true });
  }

  return (
    // The calendar fills the viewport from tablet up (the admin has no top bar); the other tabs scroll the page.
    <div
      className={cn(
        "mx-auto flex w-full max-w-7xl flex-col px-4 py-4 sm:px-6",
        tab === "calendar" && "md:h-[calc(100dvh-var(--admin-top))] md:min-h-[40rem]",
      )}
    >
      <div className="mb-4 shrink-0">
        <SegmentedTabs id="staff" controls="staff-tabpanel" label="Staff bookings sections"
          activation="manual" verticalArrowKeys={false} tabs={tabs} value={tab} onValueChange={openTab} />
      </div>
      <div
        role="tabpanel"
        id="staff-tabpanel"
        aria-labelledby={tab ? `staff-tab-${tab}` : undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
        {children}
      </div>
    </div>
  );
}
