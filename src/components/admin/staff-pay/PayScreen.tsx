import { PAY_SECTIONS, PAY_SECTION_LABELS, adminStaffPayPath, paySection } from "@/components/admin/admin-routes";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { PayGroupsTab } from "./PayGroupsTab";
import { PayLevelsTab } from "./PayLevelsTab";
import { PayMonthTab } from "./PayMonthTab";
import { PayRulesTab } from "./PayRulesTab";

const TABS = PAY_SECTIONS.map((section) => ({ value: section, label: PAY_SECTION_LABELS[section] }));

/** Staff bookings › Pay: the month, levels, commission groups and level-up rules. Owner only (StaffPayGate). */
export function PayScreen() {
  const router = useRouter();
  // The section lives in the URL (?section=levels), so links can open it; this page's own URL while another loads.
  const section = paySection(usePageSearchParams().get("section"));
  return (
    <div className="grid gap-4">
      <PaneHeader
        level="page"
        title="Pay"
        badge={<StatusBadge plain tone="muted" label="Owner only" />}
        description="Salary, commission and levels for the spa team. Staff see only their own."
      />
      <SegmentedTabs
        id="staff-pay"
        label="Pay sections"
        tabs={TABS}
        value={section}
        // No history entry per section; an editor's unsaved-changes guard still asks first.
        onValueChange={(next) => router.replace(adminStaffPayPath(next), { scroll: false })}
      />
      <div {...tabPanelProps("staff-pay", section)}>
        {section === "month" ? <PayMonthTab /> : section === "levels" ? <PayLevelsTab /> : section === "groups" ? <PayGroupsTab /> : <PayRulesTab />}
      </div>
    </div>
  );
}
